import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@commandui/domain";
import { useComposerStore, useFocusStore } from "@commandui/state";
import type { PlanRunGate } from "../components/PlanPanel";
import type { ShortcutDef } from "../lib/shortcuts";
import { useShellOverlays, type UseShellOverlaysParams } from "./useShellOverlays";

const capturedShortcuts = vi.hoisted(() => ({ defs: [] as ShortcutDef[] }));

vi.mock("../hooks/useShortcuts", () => ({
  useShortcuts: (defs: ShortcutDef[]) => {
    capturedShortcuts.defs = defs;
  },
}));

function makeParams(overrides: Partial<UseShellOverlaysParams> = {}): UseShellOverlaysParams {
  const sessions: SessionSummary[] = [
    { id: "s1", label: "Session 1", cwd: "/a", shell: "bash", status: "active", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z" },
    { id: "s2", label: "Session 2", cwd: "/b", shell: "bash", status: "active", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z" },
  ];
  return {
    sessions,
    activeSessionId: "s1",
    browserPreview: false,
    hasPlan: true,
    editorOpen: false,
    isRunning: true,
    activeExecState: "desynced",
    activeExited: false,
    activeBootStalled: true,
    activeForegroundStuck: true,
    planGateRef: { current: { command: "echo approved", confirmed: true } as PlanRunGate },
    approvePlanRef: { current: vi.fn() },
    onCloseEditor: vi.fn(),
    onFocusComposer: vi.fn(),
    onFocusResultLine: vi.fn(),
    onClearTerminalView: vi.fn(),
    onCreateSession: vi.fn(),
    onSelectSession: vi.fn(),
    onRequestCloseSession: vi.fn(),
    onRejectPlan: vi.fn(),
    onInterrupt: vi.fn(),
    onResync: vi.fn(),
    ...overrides,
  };
}

describe("useShellOverlays", () => {
  beforeEach(() => {
    capturedShortcuts.defs = [];
    useComposerStore.setState({ inputValue: "", inputMode: "command" });
    useFocusStore.setState({ currentZone: "composer", previousZone: null });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
  });

  it("switches, toggles, and closes overlays and welcome state", () => {
    const params = makeParams();
    const { result, rerender } = renderHook((p: UseShellOverlaysParams) => useShellOverlays(p), {
      initialProps: params,
    });

    for (const name of ["history", "workflow", "memory", "settings", "palette", "help", "output"] as const) {
      act(() => result.current.toggleOverlay(name));
      expect(result.current[`${name}Open` as const]).toBe(true);
      act(() => result.current.toggleOverlay(name));
      expect(result.current[`${name}Open` as const]).toBe(false);
    }

    act(() => result.current.setOverlay("palette"));
    expect(result.current.paletteOpen).toBe(true);
    act(() => result.current.closeAllOverlays());
    expect(result.current.paletteOpen).toBe(false);
    expect(params.onFocusComposer).toHaveBeenCalled();

    // When editorOpen is true, closeAllOverlays delegates to onCloseEditor
    rerender({ ...params, editorOpen: true });
    act(() => result.current.closeAllOverlays());
    expect(params.onCloseEditor).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.changeShowWelcome(false);
      result.current.closeWelcome();
    });
    expect(result.current.showWelcomeAtStartup).toBe(false);
    expect(result.current.welcomeOpen).toBe(false);
  });

  it("registers and executes all keyboard shortcuts and palette actions", () => {
    const params = makeParams();
    const { result } = renderHook(() => useShellOverlays(params));

    const planTextarea = document.createElement("textarea");
    planTextarea.className = "plan-command-input";
    document.body.appendChild(planTextarea);
    const focusSpy = vi.spyOn(planTextarea, "focus");

    // Execute every registered shortcut action and `when` guard
    for (const def of capturedShortcuts.defs) {
      if (def.when) expect(def.when()).toBe(true);
      act(() => def.action());
    }

    expect(params.onFocusComposer).toHaveBeenCalled();
    expect(params.onClearTerminalView).toHaveBeenCalled();
    expect(params.onCreateSession).toHaveBeenCalled();
    expect(params.onFocusResultLine).toHaveBeenCalled();
    expect(params.approvePlanRef.current).toHaveBeenCalledWith("echo approved");
    expect(params.onRejectPlan).toHaveBeenCalled();
    expect(params.onSelectSession).toHaveBeenCalledWith("s1");
    expect(params.onSelectSession).toHaveBeenCalledWith("s2");
    expect(params.onRequestCloseSession).toHaveBeenCalledWith("s1");
    expect(focusSpy).toHaveBeenCalled();
    expect(useComposerStore.getState().inputMode).toBe("ask");

    // Toggle mode back to command
    const toggleMode = capturedShortcuts.defs.find((d) => d.id === "toggle-mode");
    act(() => toggleMode?.action());
    expect(useComposerStore.getState().inputMode).toBe("command");

    // Execute every palette action including conditional interrupt / resync / close-stuck-session
    for (const action of result.current.paletteActions) {
      act(() => action.action());
    }
    expect(params.onInterrupt).toHaveBeenCalledTimes(1);
    expect(params.onResync).toHaveBeenCalledTimes(1);
    expect(params.onRequestCloseSession).toHaveBeenCalledWith("s1");

    planTextarea.remove();
  });

  it("omits desktop close-session shortcuts in browserPreview mode and handles null activeSessionId", () => {
    const previewParams = makeParams({
      browserPreview: true,
      activeSessionId: null,
      isRunning: false,
      activeExecState: "ready",
      activeBootStalled: false,
      activeForegroundStuck: false,
    });
    const { result } = renderHook(() => useShellOverlays(previewParams));
    expect(capturedShortcuts.defs.some((d) => d.id === "close-session")).toBe(false);
    expect(result.current.paletteActions.some((a) => a.id === "interrupt")).toBe(false);
    expect(result.current.paletteActions.some((a) => a.id === "resync")).toBe(false);
    expect(result.current.paletteActions.some((a) => a.id === "close-stuck-session")).toBe(false);
  });
});
