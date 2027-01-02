import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  useComposerStore,
  useExecutionStore,
  useFocusStore,
  useHistoryStore,
  useMemoryStore,
  useSessionStore,
  useSettingsStore,
  useWorkflowRunStore,
  useWorkflowStore,
} from "@commandui/state";
import { mockInvoke, onMockEvent, resetMockBridge } from "../lib/mockBridge";
import { AppShell } from "./AppShell";

const runtime = vi.hoisted(() => ({
  failCommands: new Set<string>(),
  failSessionListAfter: Number.POSITIVE_INFINITY,
  sessionListCalls: 0,
  failExecuteOnce: false,
  settingsUpdates: 0,
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    textarea = document.createElement("textarea");
    loadAddon() {}
    open() {}
    write(_data: string, callback?: () => void) {
      callback?.();
    }
    clear() {}
    reset() {}
    focus() {}
    dispose() {}
    onData() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler() {}
    replay() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

function mockTauriInvoke(command: string, args?: Record<string, unknown>) {
  if (command === "settings_update") {
    runtime.settingsUpdates += 1;
  }
  if (command === "session_list") {
    runtime.sessionListCalls += 1;
    if (runtime.sessionListCalls > runtime.failSessionListAfter) {
      return Promise.reject(new Error("session list offline"));
    }
  }
  if (command === "terminal_execute" && runtime.failExecuteOnce) {
    runtime.failExecuteOnce = false;
    return Promise.reject(new Error("shell busy refusal"));
  }
  if (runtime.failCommands.has(command)) {
    return Promise.reject(new Error(`${command} unavailable`));
  }
  return mockInvoke(command, args);
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: Record<string, unknown>) => mockTauriInvoke(command, args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (emitted: { payload: unknown }) => void) => {
    const stop = onMockEvent(event, (payload: unknown) => handler({ payload }));
    return Promise.resolve(stop);
  },
}));

function resetStores() {
  useComposerStore.setState({ inputValue: "", inputMode: "command" });
  useExecutionStore.setState({
    activeExecutionId: null,
    lastExecutionId: null,
    executionStatus: "idle",
    sessionExecStates: {},
  });
  useHistoryStore.setState({ items: [] });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  useMemoryStore.setState({ items: [], suggestions: [] });
  useSettingsStore.setState({
    productMode: "classic",
    fontSize: "md",
    simplifiedSummaries: false,
    plannerModel: "qwen2.5:14b",
    plannerEndpoint: "http://localhost:11434",
    defaultInputMode: "command",
  });
  useWorkflowStore.setState({ items: [] });
  useWorkflowRunStore.setState({ activeRun: null, lastRunByWorkflowId: {} });
  useFocusStore.setState({ currentZone: null, previousZone: null });
}

describe("AppShell boot hydration and session refresh error visibility", () => {
  beforeEach(() => {
    runtime.failCommands.clear();
    runtime.failSessionListAfter = Number.POSITIVE_INFINITY;
    runtime.sessionListCalls = 0;
    runtime.failExecuteOnce = false;
    runtime.settingsUpdates = 0;
    (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {
      invoke: mockTauriInvoke,
    };
    localStorage.setItem("commandui.welcome.showAtStartup", "false");
    resetStores();
    resetMockBridge();
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    cleanup();
    resetMockBridge();
    localStorage.clear();
    delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it("logs and surfaces non-fatal boot hydration failures while protecting saved settings", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    runtime.failCommands.add("settings_get");
    runtime.failCommands.add("history_list");
    runtime.failCommands.add("memory_list");
    runtime.failCommands.add("memory_list_resolved_suggestions");
    runtime.failCommands.add("workflow_list");

    render(<AppShell />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Some startup data could not be loaded/);
    expect(alert).toHaveTextContent(/saved settings/);
    expect(alert).toHaveTextContent(/command history/);
    expect(alert).toHaveTextContent(/saved memory/);
    expect(alert).toHaveTextContent(/previous suggestions/);
    expect(alert).toHaveTextContent(/saved workflows/);
    expect(warnSpy).toHaveBeenCalledWith(
      "[AppShell] Startup could not load saved settings:",
      expect.stringContaining("settings_get unavailable"),
    );

    // Because settings_get failed, changing local settings must not overwrite persisted settings.
    act(() => {
      useSettingsStore.getState().setProductMode("guided");
    });
    expect(runtime.settingsUpdates).toBe(0);
  });

  it("logs and surfaces session status refresh failures instead of swallowing them", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<AppShell />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Describe what you want to do…")).toBeEnabled();
    });

    const activeSessionId = useSessionStore.getState().activeSessionId;
    expect(activeSessionId).toBeTruthy();

    runtime.failSessionListAfter = runtime.sessionListCalls;
    act(() => {
      window.dispatchEvent(
        new CustomEvent("mock:session:exec_state_changed", {
          detail: {
            sessionId: activeSessionId,
            execState: "desynced",
            changedAt: new Date().toISOString(),
          },
        }),
      );
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not refresh session status/);
    expect(warnSpy).toHaveBeenCalledWith(
      "[AppShell] Session status refresh failed:",
      expect.stringContaining("session list offline"),
    );
  });

  it("releases the command lock and marks history failed when executeCommand rejects", async () => {
    const user = userEvent.setup({ delay: null });
    render(<AppShell />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Describe what you want to do…")).toBeEnabled();
    });

    await user.click(screen.getByRole("button", { name: "Command" }));
    const box = screen.getByPlaceholderText("Type a command…");

    runtime.failExecuteOnce = true;
    await user.type(box, "echo first{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/shell busy refusal/);
    await waitFor(() => {
      const failed = useHistoryStore.getState().items.find((item) => item.executedCommand === "echo first");
      expect(failed?.status).toBe("failure");
    });

    // Lock must be released so a subsequent command runs cleanly.
    await user.clear(box);
    await user.type(box, "echo second{Enter}");
    await waitFor(() => {
      const ok = useHistoryStore.getState().items.find((item) => item.executedCommand === "echo second");
      expect(ok?.status).toBe("success");
    });
  });
});
