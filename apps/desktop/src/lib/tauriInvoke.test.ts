import { afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_CODES } from "./commandError";
import { resetMockBridge } from "./mockBridge";
import { isTauriRuntime, tauriInvoke } from "./tauriInvoke";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  invoke,
}));

describe("tauriInvoke", () => {
  afterEach(() => {
    resetMockBridge();
    invoke.mockReset();
    vi.useRealTimers();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("uses the mock bridge when the window is not running inside Tauri", async () => {
    expect(isTauriRuntime()).toBe(false);
    const listed = await tauriInvoke<{ sessions: unknown[] }>("session_list");
    expect(listed.sessions).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  function asTauri() {
    (window as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {};
  }

  it.each(ERROR_CODES)("rejects %s with the Rust message and that code", async (code) => {
    asTauri();
    invoke.mockRejectedValue({ code, message: `rust message for ${code}`, details: null });
    const error = await tauriInvoke("terminal_execute", {}).then(
      () => {
        throw new Error("expected a rejection");
      },
      (rejected: unknown) => rejected,
    );
    expect(error).toMatchObject({ code, message: `rust message for ${code}` });
    expect((error as Error).message).not.toContain("[object Object]");
    expect((error as Error).message).not.toContain("Command '");
  });

  it("says what to do when a call does not answer", async () => {
    asTauri();
    vi.useFakeTimers();
    invoke.mockReturnValue(new Promise(() => {}));
    const pending = tauriInvoke("session_list", {});
    const rejected = pending.then(
      () => {
        throw new Error("expected a rejection");
      },
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await rejected;
    expect(error).toMatchObject({
      code: "UNKNOWN_ERROR",
      message: "CommandUI did not answer in time. Try again. If it keeps happening, restart CommandUI.",
    });
    expect((error as Error).message).not.toMatch(/backend/i);
  });

  it("deduplicates concurrent @tauri-apps/api/core dynamic imports on parallel invokes", async () => {
    asTauri();
    invoke.mockImplementation(async (command: string) => ({ ok: command }));

    const results = await Promise.all([
      tauriInvoke<{ ok: string }>("settings_get", {}),
      tauriInvoke<{ ok: string }>("session_list", {}),
      tauriInvoke<{ ok: string }>("history_list", { request: { limit: 100 } }),
      tauriInvoke<{ ok: string }>("memory_list", {}),
      tauriInvoke<{ ok: string }>("memory_list_resolved_suggestions", {}),
      tauriInvoke<{ ok: string }>("workflow_list", {}),
    ]);

    expect(results.map((r) => r.ok)).toEqual([
      "settings_get",
      "session_list",
      "history_list",
      "memory_list",
      "memory_list_resolved_suggestions",
      "workflow_list",
    ]);
    expect(invoke).toHaveBeenCalledTimes(6);
  });

  it("waits as long as a call asks, and says what that call's timeout means", async () => {
    asTauri();
    vi.useFakeTimers();
    invoke.mockReturnValue(new Promise(() => {}));
    let settled: unknown = "pending";
    const pending = tauriInvoke("planner_generate_plan", {}, {
      timeoutMs: 100_000,
      timeoutMessage: "The model did not answer in time.",
    }).then(
      () => "resolved",
      (error: unknown) => (settled = error),
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect(settled).toBe("pending");
    await vi.advanceTimersByTimeAsync(85_000);
    await pending;
    expect(settled).toMatchObject({ code: "UNKNOWN_ERROR", message: "The model did not answer in time." });
  });

  it("resets the cached core module promise when dynamic import rejects so retries succeed", async () => {
    asTauri();
    vi.resetModules();
    vi.doMock("@tauri-apps/api/core", () => {
      throw new Error("core load failed");
    });

    const fresh = await import("./tauriInvoke");
    await expect(fresh.tauriInvoke("session_list", {})).rejects.toMatchObject({
      code: "UNKNOWN_ERROR",
    });

    const retryInvoke = vi.fn().mockResolvedValue({ sessions: ["retried"] });
    vi.doMock("@tauri-apps/api/core", () => ({ invoke: retryInvoke }));
    const res = await fresh.tauriInvoke<{ sessions: string[] }>("session_list", {});
    expect(res.sessions).toEqual(["retried"]);
    expect(retryInvoke).toHaveBeenCalledTimes(1);
    vi.doUnmock("@tauri-apps/api/core");
  });
});
