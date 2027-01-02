import { useCallback, useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { SessionSummary } from "@commandui/domain";
import type { SessionExecState } from "@commandui/api-contract";
import { useComposerStore, useFocusStore } from "@commandui/state";
import type { PaletteAction } from "../components/CommandPalette";
import type { PlanRunGate } from "../components/PlanPanel";
import { useShortcuts } from "../hooks/useShortcuts";
import type { ShortcutContext, ShortcutDef } from "../lib/shortcuts";
import { readShowWelcome, writeShowWelcome } from "../lib/welcomePref";

export type OverlayName =
  | "history"
  | "workflow"
  | "memory"
  | "settings"
  | "palette"
  | "help"
  | "output";

export interface UseShellOverlaysParams {
  sessions: SessionSummary[];
  activeSessionId: string | null;
  browserPreview: boolean;
  hasPlan: boolean;
  editorOpen: boolean;
  isRunning: boolean;
  activeExecState: SessionExecState;
  activeExited: boolean;
  activeBootStalled: boolean;
  activeForegroundStuck: boolean;
  planGateRef: MutableRefObject<PlanRunGate>;
  approvePlanRef: MutableRefObject<(command: string) => void>;
  onCloseEditor: () => void;
  onFocusComposer: () => void;
  onFocusResultLine: () => void;
  onClearTerminalView: () => void;
  onCreateSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onRequestCloseSession: (sessionId: string) => void;
  onRejectPlan: () => void;
  onInterrupt: () => void;
  onResync: () => void;
}

export function useShellOverlays(params: UseShellOverlaysParams) {
  const {
    sessions,
    activeSessionId,
    browserPreview,
    hasPlan,
    editorOpen,
    isRunning,
    activeExecState,
    activeExited,
    activeBootStalled,
    activeForegroundStuck,
    planGateRef,
    approvePlanRef,
  } = params;

  const callbacksRef = useRef(params);
  callbacksRef.current = params;

  const { setInputMode } = useComposerStore();
  const { restorePreviousZone } = useFocusStore();

  const [historyOpen, setHistoryOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [expandedRunWorkflowId, setExpandedRunWorkflowId] = useState<string | null>(null);
  const [historyInitialExpandedId, setHistoryInitialExpandedId] = useState<string | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const [showWelcomeAtStartup, setShowWelcomeAtStartup] = useState(() => readShowWelcome());
  const [welcomeOpen, setWelcomeOpen] = useState(showWelcomeAtStartup);

  const overlayRef = useRef({
    historyOpen: false,
    workflowOpen: false,
    memoryOpen: false,
    settingsOpen: false,
    paletteOpen: false,
    helpOpen: false,
    outputOpen: false,
    editorOpen: false,
    planOpen: false,
  });
  overlayRef.current = {
    historyOpen,
    workflowOpen,
    memoryOpen,
    settingsOpen,
    paletteOpen,
    helpOpen,
    outputOpen,
    editorOpen,
    planOpen: hasPlan,
  };

  const setOverlay = useCallback((name: OverlayName | null) => {
    setHistoryOpen(name === "history");
    setWorkflowOpen(name === "workflow");
    setMemoryOpen(name === "memory");
    setSettingsOpen(name === "settings");
    setPaletteOpen(name === "palette");
    setHelpOpen(name === "help");
    setOutputOpen(name === "output");
  }, []);

  const toggleOverlay = useCallback(
    (name: OverlayName) => {
      const overlay = overlayRef.current;
      const open =
        (name === "history" && overlay.historyOpen) ||
        (name === "workflow" && overlay.workflowOpen) ||
        (name === "memory" && overlay.memoryOpen) ||
        (name === "settings" && overlay.settingsOpen) ||
        (name === "palette" && overlay.paletteOpen) ||
        (name === "help" && overlay.helpOpen) ||
        (name === "output" && overlay.outputOpen);
      setOverlay(open ? null : name);
    },
    [setOverlay],
  );

  const closeAllOverlays = useCallback(() => {
    const overlay = overlayRef.current;
    if (overlay.editorOpen) {
      callbacksRef.current.onCloseEditor();
      return;
    }
    if (
      overlay.paletteOpen ||
      overlay.helpOpen ||
      overlay.outputOpen ||
      overlay.historyOpen ||
      overlay.workflowOpen ||
      overlay.memoryOpen ||
      overlay.settingsOpen
    ) {
      setOverlay(null);
      requestAnimationFrame(() => {
        restorePreviousZone();
        callbacksRef.current.onFocusComposer();
      });
    }
  }, [restorePreviousZone, setOverlay]);

  const closeWelcome = useCallback(() => {
    setWelcomeOpen(false);
    requestAnimationFrame(() => callbacksRef.current.onFocusComposer());
  }, []);

  const changeShowWelcome = useCallback((show: boolean) => {
    setShowWelcomeAtStartup(show);
    writeShowWelcome(show);
  }, []);

  const shortcuts = useMemo<ShortcutDef[]>(() => {
    const defs: ShortcutDef[] = [
      { id: "palette", combo: "ctrl+k", context: ["global"], action: () => setOverlay("palette") },
      { id: "palette-term", combo: "ctrl+shift+k", context: ["global"], action: () => setOverlay("palette") },
      { id: "focus-composer-term", combo: "ctrl+shift+j", context: ["global"], action: () => callbacksRef.current.onFocusComposer() },
      { id: "clear-terminal-term", combo: "ctrl+shift+l", context: ["global"], action: () => callbacksRef.current.onClearTerminalView() },
      { id: "new-session-term", combo: "ctrl+shift+t", context: ["global"], action: () => callbacksRef.current.onCreateSession() },
      { id: "history-term", combo: "ctrl+shift+h", context: ["global"], action: () => toggleOverlay("history") },
      { id: "memory-term", combo: "ctrl+shift+m", context: ["global"], action: () => toggleOverlay("memory") },
      { id: "focus-composer", combo: "ctrl+j", context: ["global"], action: () => callbacksRef.current.onFocusComposer() },
      { id: "clear-terminal", combo: "ctrl+l", context: ["global"], action: () => callbacksRef.current.onClearTerminalView() },
      { id: "new-session", combo: "ctrl+t", context: ["global"], action: () => callbacksRef.current.onCreateSession() },
      { id: "history", combo: "ctrl+h", context: ["global"], action: () => toggleOverlay("history") },
      { id: "workflows", combo: "ctrl+shift+w", context: ["global"], action: () => toggleOverlay("workflow") },
      { id: "memory", combo: "ctrl+m", context: ["global"], action: () => toggleOverlay("memory") },
      { id: "settings", combo: "ctrl+,", context: ["global"], action: () => toggleOverlay("settings") },
      { id: "help", combo: "f1", context: ["global"], action: () => toggleOverlay("help") },
      { id: "output", combo: "ctrl+shift+o", context: ["global"], action: () => toggleOverlay("output") },
      { id: "focus-result", combo: "ctrl+shift+r", context: ["global"], action: () => callbacksRef.current.onFocusResultLine() },
      {
        id: "toggle-mode",
        combo: "ctrl+shift+a",
        context: ["global"],
        action: () => {
          const mode = useComposerStore.getState().inputMode;
          setInputMode(mode === "command" ? "ask" : "command");
        },
      },
      { id: "escape", combo: "escape", context: ["global"], action: closeAllOverlays },
      {
        id: "plan-approve",
        combo: "a",
        context: ["plan"],
        when: () => hasPlan,
        action: () => approvePlanRef.current(planGateRef.current.command),
      },
      {
        id: "plan-approve-global",
        combo: "ctrl+enter",
        context: ["global"],
        when: () => hasPlan && useFocusStore.getState().currentZone !== "terminal",
        action: () => approvePlanRef.current(planGateRef.current.command),
      },
      {
        id: "plan-reject",
        combo: "r",
        context: ["plan"],
        when: () => hasPlan,
        action: () => callbacksRef.current.onRejectPlan(),
      },
      {
        id: "plan-edit",
        combo: "e",
        context: ["plan"],
        when: () => hasPlan,
        action: () => {
          const el = document.querySelector(".plan-command-input") as HTMLTextAreaElement | null;
          el?.focus();
        },
      },
      ...sessions.slice(0, 9).map((s, i) => ({
        id: `session-${i + 1}`,
        combo: `ctrl+${i + 1}`,
        context: ["global"] as ShortcutContext[],
        action: () => callbacksRef.current.onSelectSession(s.id),
      })),
    ];

    if (!browserPreview) {
      const closeActive = () => {
        if (!activeSessionId) return;
        callbacksRef.current.onRequestCloseSession(activeSessionId);
      };
      defs.push(
        { id: "close-session", combo: "ctrl+w", context: ["global"], action: closeActive },
        { id: "close-session-term", combo: "ctrl+shift+x", context: ["global"], action: closeActive },
      );
    }

    return defs;
  }, [
    activeSessionId,
    approvePlanRef,
    browserPreview,
    closeAllOverlays,
    hasPlan,
    planGateRef,
    sessions,
    setInputMode,
    setOverlay,
    toggleOverlay,
  ]);

  useShortcuts(shortcuts);

  const paletteActions = useMemo<PaletteAction[]>(() => {
    const actions: PaletteAction[] = [
      { id: "new-session", label: "New Session", shortcut: "Ctrl+T", action: () => callbacksRef.current.onCreateSession() },
      { id: "focus-composer", label: "Focus Composer", shortcut: "Ctrl+J", action: () => callbacksRef.current.onFocusComposer() },
      { id: "clear-terminal", label: "Clear Terminal", shortcut: "Ctrl+L", action: () => callbacksRef.current.onClearTerminalView() },
      { id: "open-history", label: "Open History", shortcut: "Ctrl+H", action: () => setOverlay("history") },
      { id: "open-workflows", label: "Open Workflows", shortcut: "Ctrl+Shift+W", action: () => setOverlay("workflow") },
      { id: "open-memory", label: "Open Memory", shortcut: "Ctrl+M", action: () => setOverlay("memory") },
      { id: "open-settings", label: "Open Settings", shortcut: "Ctrl+,", action: () => setOverlay("settings") },
      { id: "open-output", label: "Open Output", shortcut: "Ctrl+Shift+O", action: () => setOverlay("output") },
      { id: "focus-result", label: "Focus the result", shortcut: "Ctrl+Shift+R", action: () => callbacksRef.current.onFocusResultLine() },
      { id: "open-help", label: "Keyboard help", shortcut: "F1", action: () => setOverlay("help") },
      ...sessions.map((s, i) => ({
        id: `switch-session-${s.id}`,
        label: `Switch to ${s.label ?? `Session ${i + 1}`}`,
        shortcut: i < 9 ? `Ctrl+${i + 1}` : undefined,
        action: () => callbacksRef.current.onSelectSession(s.id),
      })),
    ];

    if (isRunning) {
      actions.push({ id: "interrupt", label: "Stop the command", action: () => callbacksRef.current.onInterrupt() });
    }
    if ((activeExecState === "desynced" || activeBootStalled) && !activeExited) {
      actions.push({ id: "resync", label: "Resync Terminal", action: () => callbacksRef.current.onResync() });
    }
    if ((activeBootStalled || activeForegroundStuck) && activeSessionId) {
      const stuckId = activeSessionId;
      actions.push({
        id: "close-stuck-session",
        label: "Close Session",
        action: () => callbacksRef.current.onRequestCloseSession(stuckId),
      });
    }

    return actions;
  }, [
    activeBootStalled,
    activeExecState,
    activeExited,
    activeForegroundStuck,
    activeSessionId,
    isRunning,
    sessions,
    setOverlay,
  ]);

  return {
    historyOpen,
    setHistoryOpen,
    workflowOpen,
    setWorkflowOpen,
    expandedRunWorkflowId,
    setExpandedRunWorkflowId,
    historyInitialExpandedId,
    setHistoryInitialExpandedId,
    memoryOpen,
    setMemoryOpen,
    settingsOpen,
    setSettingsOpen,
    paletteOpen,
    setPaletteOpen,
    helpOpen,
    setHelpOpen,
    outputOpen,
    setOutputOpen,
    showWelcomeAtStartup,
    welcomeOpen,
    setOverlay,
    toggleOverlay,
    closeAllOverlays,
    closeWelcome,
    changeShowWelcome,
    paletteActions,
  };
}
