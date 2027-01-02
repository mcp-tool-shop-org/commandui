import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useExecutionStore,
  useHistoryStore,
  useSessionStore,
} from "@commandui/state";
import { CommandError } from "../lib/commandError";
import {
  busyMessage,
  execStateOf,
  useSessionLifecycle,
  type UseSessionLifecycleParams,
} from "./useSessionLifecycle";

const mocks = vi.hoisted(() => ({
  closeSession: vi.fn(),
  createSession: vi.fn(),
  interruptTerminal: vi.fn(),
  listSessions: vi.fn(),
  resyncTerminal: vi.fn(),
  historyUpdate: vi.fn(),
}));

vi.mock("../features/terminal/terminalClient", () => ({
  closeSession: mocks.closeSession,
  createSession: mocks.createSession,
  interruptTerminal: mocks.interruptTerminal,
  listSessions: mocks.listSessions,
  resyncTerminal: mocks.resyncTerminal,
}));

vi.mock("../features/persistence/persistenceClient", () => ({
  historyUpdate: mocks.historyUpdate,
}));

function makeParams(overrides: Partial<UseSessionLifecycleParams> = {}): UseSessionLifecycleParams {
  return {
    browserPreview: false,
    activeSessionId: "s1",
    activeSessionIdRef: { current: "s1" },
    inFlightExecRef: { current: new Set<string>() },
    askConfirm: vi.fn().mockResolvedValue(true),
    onError: vi.fn(),
    onClearTerminalIoFailure: vi.fn(),
    onForgetTerminalSession: vi.fn(),
    onAbortWorkflow: vi.fn(),
    onClearSessionLock: vi.fn(),
    ...overrides,
  };
}

describe("useSessionLifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({
      sessions: [{ id: "s1", label: "Session 1", cwd: "/repo", shell: "bash", status: "active", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z" }],
      activeSessionId: "s1",
    });
    useExecutionStore.setState({
      activeExecutionId: null,
      lastExecutionId: null,
      executionStatus: "idle",
      sessionExecStates: {},
    });
    useHistoryStore.setState({ items: [] });
    mocks.historyUpdate.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("manages badges, exec states, notes, seeding, reconciliation, and status refresh errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const params = makeParams();
    const { result } = renderHook(() => useSessionLifecycle(params));

    expect(result.current.sessionIsRunning(null)).toBe(false);
    expect(result.current.sessionNotReady("s1")).toBe(true);
    expect(result.current.notReadyMessage("s1")).toBeTruthy();

    act(() => {
      result.current.publishBadge("s1", "running");
      result.current.appendAppNote("s1", "Hello note\r\n");
      result.current.appendAppNote("s1", "\r\n");
    });
    expect(useExecutionStore.getState().executionStatus).toBe("running");
    expect(result.current.sessionIsRunning("s1")).toBe(true);
    expect(result.current.appNotes.s1).toEqual(["Hello note"]);

    act(() => {
      result.current.clearAppNotes("s1");
      result.current.clearAppNotes("s1");
      result.current.clearSessionRunning("s1");
    });
    expect(result.current.appNotes.s1).toBeUndefined();
    expect(result.current.sessionIsRunning("s1")).toBe(false);

    // seedSessionState handles valid, unknown, and exited sessions
    act(() => {
      result.current.seedSessionState({ id: "s1", label: "S1", cwd: "/r", shell: "bash", status: "active", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z", execState: "running" });
      result.current.seedSessionState({ id: "s2", label: "S2", cwd: "/r", shell: "bash", status: "active", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z", execState: "unknown" });
      result.current.seedSessionState({ id: "s3", label: "S3", cwd: "/r", shell: "bash", status: "exited", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z" });
    });
    expect(execStateOf("s1")).toBe("running");
    expect(busyMessage("s1")).toBeTruthy();
    expect(execStateOf("s2")).toBe("desynced");
    expect(result.current.exitedSessions.has("s3")).toBe(true);
    expect(result.current.sessionNotReady("s3")).toBe(true);
    expect(result.current.notReadyMessage("s3")).toContain("exited");

    // noteExecState clears IO failures on ready and triggers refresh on desynced
    mocks.listSessions.mockResolvedValueOnce({
      sessions: [{ id: "s2", label: "S2", cwd: "/r", status: "exited" }],
    });
    await act(async () => {
      result.current.noteExecState("s1", "ready");
      result.current.noteExecState("s2", "desynced");
      await Promise.resolve();
    });
    expect(params.onClearTerminalIoFailure).toHaveBeenCalledWith("s1");
    expect(result.current.exitedSessions.has("s2")).toBe(true);

    // refreshSessionStatuses reports error rather than swallowing
    mocks.listSessions.mockRejectedValueOnce(new Error("rpc timeout"));
    await act(async () => {
      await result.current.refreshSessionStatuses();
    });
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("rpc timeout"));

    // reconcileSessionStates transitions booting -> running and userRunning -> ready
    useExecutionStore.setState({ sessionExecStates: { s4: "booting", s5: "userRunning" } });
    mocks.listSessions.mockResolvedValueOnce({
      sessions: [
        { id: "s4", label: "S4", cwd: "/r", status: "active", execState: "running" },
        { id: "s5", label: "S5", cwd: "/r", status: "active", execState: "ready" },
        { id: "s6", label: "S6", cwd: "/r", status: "exited" },
      ],
    });
    await act(async () => {
      await result.current.reconcileSessionStates();
    });
    expect(execStateOf("s4")).toBe("running");
    expect(execStateOf("s5")).toBe("ready");
    expect(result.current.exitedSessions.has("s6")).toBe(true);

    // reconcileSessionStates error path
    mocks.listSessions.mockRejectedValueOnce(new Error("list broken"));
    await act(async () => {
      await result.current.reconcileSessionStates();
    });
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("list broken"));

    // forgetSession cleans up exited set & notes
    act(() => {
      result.current.forgetSession("s3");
      result.current.forgetSession("s1");
    });
    expect(result.current.exitedSessions.has("s3")).toBe(false);
    expect(params.onForgetTerminalSession).toHaveBeenCalledWith("s3");
    warnSpy.mockRestore();
  });

  it("handles interrupt, resync, createSession, closeSession (with in-flight history), and stall timers", async () => {
    vi.useFakeTimers();
    mocks.listSessions.mockResolvedValue({
      sessions: [{ id: "s1", label: "Session 1", cwd: "/repo", status: "active", execState: "booting" }],
    });

    const params = makeParams();
    const { result } = renderHook(() => useSessionLifecycle(params));

    // Advance timers enough to trigger bootStallDue
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(result.current.stalledBoot.has("s1")).toBe(true);

    // Switch s1 to userRunning and advance timers to trigger foregroundStuckDue
    act(() => {
      useExecutionStore.getState().setSessionExecState("s1", "userRunning");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(130_000);
    });
    expect(result.current.stuckForeground.has("s1")).toBe(true);

    // handleInterrupt: running -> calls interruptTerminal; ignores "no command is currently running"; reports other errors
    act(() => {
      result.current.publishBadge("s1", "running");
    });
    mocks.interruptTerminal.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      await result.current.handleInterrupt();
    });
    expect(mocks.interruptTerminal).toHaveBeenCalledWith({ sessionId: "s1" });

    mocks.interruptTerminal.mockRejectedValueOnce(new Error("No command is currently running"));
    await act(async () => {
      await result.current.handleInterrupt();
    });

    mocks.interruptTerminal.mockRejectedValueOnce(new Error("signal failed"));
    await act(async () => {
      await result.current.handleInterrupt();
    });
    expect(params.onError).toHaveBeenCalledWith("signal failed");

    // handleResync: success, exited error, generic error
    mocks.resyncTerminal.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      await result.current.handleResync();
    });
    mocks.resyncTerminal.mockRejectedValueOnce(new CommandError("SESSION_EXITED", "session exited"));
    await act(async () => {
      await result.current.handleResync();
    });
    expect(result.current.exitedSessions.has("s1")).toBe(true);
    mocks.resyncTerminal.mockRejectedValueOnce(new Error("resync refused"));
    await act(async () => {
      await result.current.handleResync();
    });
    expect(params.onError).toHaveBeenCalledWith("resync refused");

    // handleCreateSession: success + error
    mocks.createSession.mockResolvedValueOnce({
      session: { id: "s2", label: "Session 2", cwd: "/repo", status: "active" },
    });
    await act(async () => {
      await result.current.handleCreateSession();
    });
    expect(useSessionStore.getState().activeSessionId).toBe("s2");

    mocks.createSession.mockRejectedValueOnce(new Error("too many sessions"));
    await act(async () => {
      await result.current.handleCreateSession();
    });
    expect(params.onError).toHaveBeenCalledWith("too many sessions");

    // requestCloseSession while running: cancelled confirm aborts; confirmed closes & marks in-flight history interrupted
    useHistoryStore.setState({
      items: [
        {
          id: "h-running",
          sessionId: "s1",
          source: "raw",
          userInput: "sleep 10",
          executedCommand: "sleep 10",
          status: "planned",
          createdAt: "2027-01-01T00:00:00Z",
        },
      ],
    });
    vi.mocked(params.askConfirm).mockResolvedValueOnce(false);
    await act(async () => {
      await result.current.requestCloseSession("s1");
    });
    expect(mocks.closeSession).not.toHaveBeenCalled();

    vi.mocked(params.askConfirm).mockResolvedValueOnce(true);
    mocks.closeSession.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      await result.current.requestCloseSession("s1");
    });
    expect(useHistoryStore.getState().items[0].status).toBe("interrupted");
    expect(params.onAbortWorkflow).toHaveBeenCalledWith("s1");
    expect(params.onClearSessionLock).toHaveBeenCalledWith("s1");

    // handleCloseSession error path
    mocks.closeSession.mockRejectedValueOnce(new Error("close failed"));
    await act(async () => {
      await result.current.handleCloseSession("s2");
    });
    expect(params.onError).toHaveBeenCalledWith("close failed");
  });
});
