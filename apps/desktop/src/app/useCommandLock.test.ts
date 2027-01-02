import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCommandLock } from "./useCommandLock";

const executeCommand = vi.hoisted(() => vi.fn());

vi.mock("../features/terminal/terminalClient", () => ({
  executeCommand,
}));

describe("useCommandLock", () => {
  beforeEach(() => {
    executeCommand.mockReset();
  });

  it("locks and unlocks a session around both resolved and rejected work", async () => {
    const { result } = renderHook(() => useCommandLock());

    let seenLocked = false;
    await act(async () => {
      await result.current.withSessionLock("s1", async () => {
        seenLocked = result.current.busySessionsRef.current.has("s1");
      });
    });
    expect(seenLocked).toBe(true);
    expect(result.current.busySessionsRef.current.has("s1")).toBe(false);
    expect(result.current.busySessions.has("s1")).toBe(false);

    await act(async () => {
      await expect(
        result.current.withSessionLock("s1", async () => {
          expect(result.current.busySessionsRef.current.has("s1")).toBe(true);
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
    });
    expect(result.current.busySessionsRef.current.has("s1")).toBe(false);
  });

  it("blocks dispatch when the session is already running", async () => {
    const { result } = renderHook(() => useCommandLock());
    const onBusy = vi.fn();
    const prepareHistory = vi.fn();
    const onRejected = vi.fn();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.dispatchLockedExecution({
        sessionId: "s1",
        command: "echo hi",
        source: "raw",
        isSessionRunning: () => true,
        onBusy,
        prepareHistory,
        onRejected,
      });
    });

    expect(outcome).toEqual({ dispatched: false });
    expect(onBusy).toHaveBeenCalledTimes(1);
    expect(prepareHistory).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
    expect(onRejected).not.toHaveBeenCalled();
    expect(result.current.inFlightExecRef.current.has("s1")).toBe(false);
  });

  it("tracks in-flight execution and calls onRejected before releasing on failure", async () => {
    const { result } = renderHook(() => useCommandLock());
    const onBusy = vi.fn();
    const onRejected = vi.fn();
    let inFlightDuringExecute = false;

    executeCommand.mockImplementation(async () => {
      inFlightDuringExecute = result.current.inFlightExecRef.current.has("s1");
      throw new Error("rejected by shell");
    });

    await act(async () => {
      await expect(
        result.current.dispatchLockedExecution({
          sessionId: "s1",
          executionId: "exec-1",
          command: "echo fail",
          source: "raw",
          isSessionRunning: () => false,
          onBusy,
          prepareHistory: () => "hist-1",
          onRejected,
        }),
      ).rejects.toThrow("rejected by shell");
    });

    expect(inFlightDuringExecute).toBe(true);
    expect(onRejected).toHaveBeenCalledWith("hist-1", expect.any(Error));
    expect(result.current.inFlightExecRef.current.has("s1")).toBe(false);
  });

  it("clears both in-flight tracking and lock state via clearSessionLock", () => {
    const { result } = renderHook(() => useCommandLock());
    act(() => {
      result.current.lockSession("s2");
      result.current.inFlightExecRef.current.add("s2");
    });
    expect(result.current.busySessions.has("s2")).toBe(true);
    expect(result.current.inFlightExecRef.current.has("s2")).toBe(true);

    act(() => {
      result.current.clearSessionLock("s2");
    });
    expect(result.current.busySessions.has("s2")).toBe(false);
    expect(result.current.inFlightExecRef.current.has("s2")).toBe(false);
  });
});
