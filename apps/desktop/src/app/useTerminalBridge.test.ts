import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionExecState } from "@commandui/api-contract";
import { useExecutionStore } from "@commandui/state";
import type { TerminalPaneHandle } from "../components/TerminalPane";
import { useTerminalBridge, type UseTerminalBridgeParams } from "./useTerminalBridge";

const mocks = vi.hoisted(() => ({
  writeTerminal: vi.fn(),
  resizeTerminal: vi.fn(),
  handlers: new Map<string, (event: unknown) => void>(),
  mockHandlers: new Map<string, (event: unknown) => void>(),
  failSubscribe: false,
}));

vi.mock("../features/terminal/terminalClient", () => ({
  writeTerminal: mocks.writeTerminal,
  resizeTerminal: mocks.resizeTerminal,
}));

vi.mock("../features/terminal/terminalEvents", () => {
  const makeSub = (name: string) => (cb: (event: unknown) => void) => {
    if (mocks.failSubscribe && name === "terminal:line") {
      return Promise.reject(new Error("sub failed"));
    }
    mocks.handlers.set(name, cb);
    return Promise.resolve(() => {
      mocks.handlers.delete(name);
    });
  };
  return {
    subscribeToTerminalLines: makeSub("terminal:line"),
    subscribeToExecutionStarted: makeSub("terminal:execution_started"),
    subscribeToExecutionFinished: makeSub("terminal:execution_finished"),
    subscribeToSessionCwdChanged: makeSub("session:cwd_changed"),
    subscribeToSessionReady: makeSub("session:ready"),
    subscribeToExecStateChanged: makeSub("session:exec_state_changed"),
  };
});

vi.mock("../lib/mockBridge", () => ({
  onMockEvent: (name: string, cb: (event: unknown) => void) => {
    mocks.mockHandlers.set(name, cb);
    return () => {
      mocks.mockHandlers.delete(name);
    };
  },
}));

function makePane(): TerminalPaneHandle {
  return {
    write: vi.fn(),
    clear: vi.fn(),
    replay: vi.fn(),
    focus: vi.fn(),
  };
}

function makeParams(
  pane: TerminalPaneHandle,
  overrides: Partial<UseTerminalBridgeParams> = {},
): UseTerminalBridgeParams {
  return {
    browserPreview: false,
    activeSessionId: "s1",
    activeSessionIdRef: { current: "s1" },
    terminalPaneRef: { current: pane },
    exitedSessionsRef: { current: new Set<string>() },
    onError: vi.fn(),
    onClearAppNotes: vi.fn(),
    onExecutionStarted: vi.fn(),
    onExecutionFinished: vi.fn(),
    onExecStateChanged: vi.fn(),
    onSessionCwdChanged: vi.fn(),
    onReconcileSessionStates: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("useTerminalBridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.mockHandlers.clear();
    mocks.failSubscribe = false;
    useExecutionStore.setState({ sessionExecStates: {} });
  });

  it("streams terminal lines, replays on session switch, clears view, and forgets sessions", async () => {
    const pane = makePane();
    const params = makeParams(pane);
    const { result, rerender, unmount } = renderHook(
      (p: UseTerminalBridgeParams) => useTerminalBridge(p),
      { initialProps: params },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(params.onReconcileSessionStates).toHaveBeenCalled();

    // Active running exec accumulates output and writes to active pane
    result.current.runningExecBySessionRef.current.s1 = "exec-1";
    act(() => {
      mocks.handlers.get("terminal:line")?.({ sessionId: "s1", text: "hello\r\n" });
      mocks.handlers.get("terminal:line")?.({ sessionId: "s2", text: "bg-line\r\n" });
      mocks.handlers.get("terminal:execution_started")?.({ sessionId: "s1", executionId: "exec-1" });
      mocks.handlers.get("terminal:execution_finished")?.({ sessionId: "s1", executionId: "exec-1", exitCode: 0 });
      mocks.handlers.get("session:cwd_changed")?.({ sessionId: "s1", cwd: "/new" });
      mocks.handlers.get("session:ready")?.({ sessionId: "s1" });
      mocks.handlers.get("session:exec_state_changed")?.({ sessionId: "s1", execState: "running" as SessionExecState });
    });

    expect(result.current.outputByExecRef.current["exec-1"]).toBe("hello\r\n");
    expect(pane.write).toHaveBeenCalledWith("hello\r\n");
    expect(pane.write).not.toHaveBeenCalledWith("bg-line\r\n");
    expect(params.onExecutionStarted).toHaveBeenCalled();
    expect(params.onExecutionFinished).toHaveBeenCalled();
    expect(params.onSessionCwdChanged).toHaveBeenCalledWith("s1", "/new");
    expect(params.onExecStateChanged).toHaveBeenCalledWith("s1", "ready");
    expect(params.onExecStateChanged).toHaveBeenCalledWith("s1", "running");

    // Switching to s2 replays s2's buffered lines and reconciles if userRunning
    useExecutionStore.setState({ sessionExecStates: { s2: "userRunning" } });
    params.activeSessionIdRef.current = "s2";
    rerender({ ...params, activeSessionId: "s2" });
    expect(pane.replay).toHaveBeenCalledWith(["bg-line\r\n"]);
    expect(params.onReconcileSessionStates).toHaveBeenCalledTimes(2);

    // Clearing view clears app notes + pane
    act(() => {
      result.current.clearTerminalView();
    });
    expect(params.onClearAppNotes).toHaveBeenCalledWith("s2");
    expect(pane.clear).toHaveBeenCalled();

    // Forget session removes buffers
    act(() => {
      result.current.forgetTerminalSession("s1");
    });

    unmount();
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("chains terminal writes, reports write/resize errors once per session, and respects exited sessions", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pane = makePane();
    const params = makeParams(pane);
    const { result } = renderHook(() => useTerminalBridge(params));

    mocks.writeTerminal.mockRejectedValueOnce(new Error("pty closed")).mockRejectedValueOnce(new Error("pty closed"));
    mocks.resizeTerminal.mockRejectedValueOnce(new Error("resize failed"));

    await act(async () => {
      result.current.handleTerminalData("a");
      result.current.handleTerminalData("b");
      result.current.handleTerminalResize(120, 40);
      await new Promise((r) => setTimeout(r, 10));
    });

    // Only one error banner despite two consecutive write failures
    expect(params.onError).toHaveBeenCalledTimes(1);
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("pty closed"));
    expect(warnSpy).toHaveBeenCalledWith("[terminal] resize failed:", "resize failed");

    // Clearing IO failure + succeeding write resets gate
    mocks.writeTerminal.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      result.current.clearTerminalIoFailure("s1");
      result.current.handleTerminalData("c");
      await new Promise((r) => setTimeout(r, 10));
    });

    // Exited session suppresses write error banner
    params.exitedSessionsRef.current.add("s1");
    mocks.writeTerminal.mockRejectedValueOnce(new Error("already exited"));
    await act(async () => {
      result.current.handleTerminalData("d");
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(params.onError).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("wires browserPreview mock events cleanly and cleans up on unmount", () => {
    const pane = makePane();
    const params = makeParams(pane, { browserPreview: true });
    const { unmount } = renderHook(() => useTerminalBridge(params));

    act(() => {
      mocks.mockHandlers.get("terminal:line")?.({ sessionId: "s1", text: "mock-out" });
      mocks.mockHandlers.get("terminal:execution_started")?.({ sessionId: "s1", executionId: "e1" });
      mocks.mockHandlers.get("terminal:execution_finished")?.({ sessionId: "s1", executionId: "e1", exitCode: 0 });
      mocks.mockHandlers.get("session:ready")?.({ sessionId: "s1", cwd: "/" });
      mocks.mockHandlers.get("session:exec_state_changed")?.({ sessionId: "s1", execState: "ready" });
    });

    expect(pane.write).toHaveBeenCalledWith("mock-out");
    expect(params.onExecutionStarted).toHaveBeenCalled();
    expect(params.onExecutionFinished).toHaveBeenCalled();
    expect(params.onExecStateChanged).toHaveBeenCalledWith("s1", "ready");
    unmount();
    expect(mocks.mockHandlers.size).toBe(0);
  });

  it("caps per-execution buffered output to the latest 512 KiB tail", () => {
    const pane = makePane();
    const params = makeParams(pane, { browserPreview: true });
    const { result } = renderHook(() => useTerminalBridge(params));

    result.current.runningExecBySessionRef.current.s1 = "exec-big";
    const chunkA = "A".repeat(300 * 1024);
    const chunkB = "B".repeat(300 * 1024);
    act(() => {
      mocks.mockHandlers.get("terminal:line")?.({ sessionId: "s1", text: chunkA });
      mocks.mockHandlers.get("terminal:line")?.({ sessionId: "s1", text: chunkB });
    });

    const buffered = result.current.outputByExecRef.current["exec-big"];
    expect(buffered.length).toBe(512 * 1024);
    expect(buffered.endsWith(chunkB)).toBe(true);
    expect(buffered.startsWith("A")).toBe(true);
  });
});
