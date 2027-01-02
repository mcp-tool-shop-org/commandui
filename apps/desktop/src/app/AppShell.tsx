import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type {
  CommandPlan,
  HistoryItem,
  MemorySuggestion,
} from "@commandui/domain";
import type {
  PlannerGeneratePlanResponse,
  PlannerStatus,
  SessionExecState,
  TerminalExecutionFinishedEvent,
  TerminalExecutionStartedEvent,
} from "@commandui/api-contract";
import {
  useComposerStore,
  useExecutionStore,
  useHistoryStore,
  useMemoryStore,
  useSessionStore,
  useSettingsStore,
  useWorkflowRunStore,
  useWorkflowStore,
} from "@commandui/state";
import { buildPlannerContext } from "../lib/buildPlannerContext";
import { persistInBackground } from "../lib/persistInBackground";
import { generatePlan } from "../features/planner/plannerClient";
import {
  historyAppend,
  historyUpdate,
  planStore,
} from "../features/persistence/persistenceClient";
import { memoryStoreSuggestion } from "../features/memory/memoryClient";
import { InputComposer } from "../components/InputComposer";
import type { InputComposerHandle } from "../components/InputComposer";
import { PlanPanel, planCanRun, reviewRisk } from "../components/PlanPanel";
import type { PlanRunGate } from "../components/PlanPanel";
import { PlannerStatusCard } from "../components/PlannerStatusCard";
import { commandProblem, escapeForNote, escapeForTerminal } from "../lib/displaySafe";
import { layoutIsNarrow, layoutWidth } from "../lib/layoutWidth";
import {
  askFixPrompt,
  collapseRedraws,
  countOutputLines,
  describeResult,
  looksLikeRequest,
  resultText,
} from "../lib/commandResult";
import type { CommandResult, ResultAction } from "../lib/commandResult";
import { TerminalPane } from "../components/TerminalPane";
import type { TerminalPaneHandle } from "../components/TerminalPane";
import { ResultLine } from "../components/ResultLine";
import { CommandPalette } from "../components/CommandPalette";
import { HistoryDrawer } from "../components/HistoryDrawer";
import { SessionTabs } from "../components/SessionTabs";
import { SettingsDrawer } from "../components/SettingsDrawer";
import { FoldPanel } from "../components/FoldPanel";
import { MemorySuggestions } from "../components/MemorySuggestions";
import { MemoryDrawer } from "../components/MemoryDrawer";
import { WorkflowDrawer } from "../components/WorkflowDrawer";
import { WorkflowEditor } from "../components/WorkflowEditor";
import { HelpDialog } from "../components/HelpDialog";
import { OutputView } from "../components/OutputView";
import type { OutputBlock } from "../components/OutputView";
import { WorkflowRunBanner } from "../components/WorkflowRunBanner";
import { isTauriRuntime } from "../lib/tauriInvoke";
import { errorText } from "../lib/commandError";
import { recordedPlannerSource } from "../lib/plannerSource";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { displayPath } from "../lib/displayPath";
import { fontScale } from "../lib/fontScale";
import { WelcomeScreen } from "../components/WelcomeScreen";
import { composerDisabled, execIsForeground } from "./execState";
import {
  APP_NOTES_SHOWN,
  APP_VERSION,
  detectOS,
  simplifyText,
} from "./sessionWatch";
import { useBootHydration } from "./useBootHydration";
import { useCommandLock } from "./useCommandLock";
import { useConfirmAndUndo } from "./useConfirmAndUndo";
import { useMemoryActions } from "./useMemoryActions";
import {
  busyMessage,
  useSessionLifecycle,
  type SessionBadgeStatus,
} from "./useSessionLifecycle";
import { useShellOverlays } from "./useShellOverlays";
import { useTerminalBridge } from "./useTerminalBridge";
import { useWorkflowActions, type WorkflowEditorState } from "./useWorkflowActions";

type SessionResult = {
  command: string;
  view: CommandResult;
  output: string;
  outputOpen: boolean;
  exitCode: number | null;
  exitKnown: boolean;
};

export function AppShell() {
  // --- Stores ---
  const { inputMode, setInputMode, setInputValue } = useComposerStore();
  const {
    setActiveExecution,
    setLastExecutionId,
    sessionExecStates,
    setSessionExecState,
  } = useExecutionStore();
  const { items: historyItems, appendHistoryItem, updateHistoryItem } =
    useHistoryStore();
  const { sessions, activeSessionId, setActiveSessionId, updateSession } =
    useSessionStore();
  const {
    items: memoryItems,
    suggestions: memorySuggestions,
    setMemorySuggestions,
  } = useMemoryStore();
  const {
    productMode,
    fontSize,
    simplifiedSummaries,
    plannerModel,
    plannerEndpoint,
    defaultInputMode,
    setProductMode,
    setFontSize,
    setSimplifiedSummaries,
    setPlannerModel,
    setPlannerEndpoint,
    setDefaultInputMode,
  } = useSettingsStore();
  const { items: workflows } = useWorkflowStore();
  const lastRunByWorkflowId = useWorkflowRunStore((s) => s.lastRunByWorkflowId);

  // --- Shell UI state ---
  const [browserPreview] = useState(() => !isTauriRuntime());
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<{
    plan: CommandPlan;
    review: NonNullable<PlannerGeneratePlanResponse["review"]>;
    status: PlannerStatus;
  } | null>(null);
  const [plannerStatus, setPlannerStatus] = useState<PlannerStatus | null>(null);
  const [planNonce, setPlanNonce] = useState(0);
  const [currentPlanHistoryId, setCurrentPlanHistoryId] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  const [outputBlocksBySession, setOutputBlocksBySession] = useState<Record<string, OutputBlock[]>>({});
  const [liveMessage, setLiveMessage] = useState("");
  const [resultsBySession, setResultsBySession] = useState<Record<string, SessionResult>>({});
  const [requestOffers, setRequestOffers] = useState<Record<string, string>>({});
  const [narrowLayout, setNarrowLayout] = useState(false);

  const terminalPaneRef = useRef<TerminalPaneHandle>(null);
  const composerRef = useRef<InputComposerHandle>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const planGateRef = useRef<PlanRunGate>({ command: "", confirmed: false });
  const approvePlanRef = useRef<(command: string) => void>(() => {});
  const planNonceSeenRef = useRef(0);
  const approveInFlightRef = useRef(false);

  // Indirections for hooks wired in a cycle (resolved synchronously on render before any effect/handler runs).
  const terminalHooksRef = useRef<{
    forgetTerminalSession: (sessionId: string) => void;
    clearTerminalIoFailure: (sessionId: string) => void;
    abortWorkflowForSession: (sessionId: string) => void;
    openWorkflowEditor: (data: WorkflowEditorState) => void;
    setOverlay: (name: "history" | "workflow" | "memory" | "settings" | "palette" | "help" | "output" | null) => void;
    setHistoryOpen: (open: boolean) => void;
    setWorkflowOpen: (open: boolean) => void;
  }>({
    forgetTerminalSession: () => {},
    clearTerminalIoFailure: () => {},
    abortWorkflowForSession: () => {},
    openWorkflowEditor: () => {},
    setOverlay: () => {},
    setHistoryOpen: () => {},
    setWorkflowOpen: () => {},
  });

  const acceptPlanRunGate = useCallback((gate: PlanRunGate) => {
    planGateRef.current = gate;
  }, []);

  activeSessionIdRef.current = activeSessionId;

  // A new plan (including a reopen of the same command) starts unconfirmed.
  if (planNonceSeenRef.current !== planNonce || plan === null) {
    planNonceSeenRef.current = planNonce;
    planGateRef.current = { command: "", confirmed: false };
  }

  // --- Composed hooks ---
  const commandLock = useCommandLock();
  const confirmUndo = useConfirmAndUndo();

  const lifecycle = useSessionLifecycle({
    browserPreview,
    activeSessionId,
    activeSessionIdRef,
    inFlightExecRef: commandLock.inFlightExecRef,
    askConfirm: confirmUndo.askConfirm,
    onError: setError,
    onClearTerminalIoFailure: (sid) => terminalHooksRef.current.clearTerminalIoFailure(sid),
    onForgetTerminalSession: (sid) => terminalHooksRef.current.forgetTerminalSession(sid),
    onAbortWorkflow: (sid) => terminalHooksRef.current.abortWorkflowForSession(sid),
    onClearSessionLock: commandLock.clearSessionLock,
  });

  const memory = useMemoryActions({
    askConfirm: confirmUndo.askConfirm,
    armUndo: confirmUndo.armUndo,
    onOpenWorkflowEditor: (data) => terminalHooksRef.current.openWorkflowEditor(data),
    onError: setError,
  });

  const noteExecutionStarted = useCallback(
    (event: TerminalExecutionStartedEvent) => {
      const sessionId = event.execution.sessionId;
      if (!sessionId) return;
      const executionId = event.execution.id;
      terminalBridge.commandByExecRef.current[executionId] = event.execution.command ?? "";
      terminalBridge.outputByExecRef.current[executionId] = "";
      terminalBridge.runningExecBySessionRef.current[sessionId] = executionId;
      setRequestOffers((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      lifecycle.publishBadge(sessionId, "running");
      lifecycle.noteExecState(sessionId, "running");
      if (sessionId === activeSessionIdRef.current) {
        setActiveExecution(executionId);
      }
    },
    // terminalBridge is initialized on the next line; this callback only runs inside event handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lifecycle.noteExecState, lifecycle.publishBadge, setActiveExecution],
  );

  const noteExecutionFinished = useCallback(
    (event: TerminalExecutionFinishedEvent) => {
      const status = event.status;
      const badge: SessionBadgeStatus =
        status === "failure" ? "failure" : status === "success" ? "success" : "idle";
      const output = terminalBridge.outputByExecRef.current[event.executionId] ?? "";
      const command =
        terminalBridge.commandByExecRef.current[event.executionId] ??
        useHistoryStore.getState().items.find((item) => item.id === event.executionId)?.executedCommand ??
        "";
      delete terminalBridge.outputByExecRef.current[event.executionId];
      delete terminalBridge.commandByExecRef.current[event.executionId];
      if (
        event.sessionId &&
        terminalBridge.runningExecBySessionRef.current[event.sessionId] === event.executionId
      ) {
        delete terminalBridge.runningExecBySessionRef.current[event.sessionId];
      }
      const exitKnown =
        event.exitKnown !== false &&
        event.status !== "unknown" &&
        event.reason !== "exit_unknown" &&
        event.reason !== "shell_exited" &&
        event.reason !== "input_not_accepted";
      const phase =
        event.status === "success"
          ? "success"
          : event.status === "interrupted"
            ? "interrupted"
            : event.status === "unknown" || event.reason === "exit_unknown"
              ? "unknown"
              : "failure";
      const visible = collapseRedraws(output, command);
      const view = describeResult({
        phase,
        exitCode: event.exitCode,
        exitKnown: event.exitKnown,
        reason: event.reason,
        outputText: visible,
        outputLines: countOutputLines(visible),
        command,
      });
      if (event.sessionId) {
        lifecycle.publishBadge(event.sessionId, badge);
        const exec = useExecutionStore.getState().sessionExecStates[event.sessionId];
        if (exec === "running" || exec === "interrupting") {
          setSessionExecState(event.sessionId, "ready");
        }
        if (event.sessionId === activeSessionIdRef.current) {
          setActiveExecution(null);
        }
        const sessionId = event.sessionId;
        setResultsBySession((prev) => ({
          ...prev,
          [sessionId]: {
            command,
            view,
            output: visible,
            outputOpen: false,
            exitCode: exitKnown ? event.exitCode : null,
            exitKnown,
          },
        }));
        setOutputBlocksBySession((prev) => {
          const list = prev[sessionId] ?? [];
          const block: OutputBlock = {
            id: event.executionId,
            command,
            headline: resultText(view),
            output: visible,
          };
          const without = list.filter((item) => item.id !== block.id);
          return { ...prev, [sessionId]: [...without, block].slice(-40) };
        });
      }
      setLastExecutionId(event.executionId);

      const historyId =
        terminalBridge.executionToHistoryRef.current[event.executionId] ?? event.executionId;
      const finishedAt = new Date().toISOString();
      const historyItem = useHistoryStore.getState().items.find((h) => h.id === historyId);
      const durationMs = historyItem
        ? Date.now() - new Date(historyItem.createdAt).getTime()
        : undefined;

      updateHistoryItem(historyId, {
        status,
        exitCode: exitKnown ? event.exitCode : undefined,
        finishedAt,
        durationMs,
      });
      persistInBackground(
        "history update",
        historyUpdate({
          historyId,
          status,
          exitCode: exitKnown ? event.exitCode : undefined,
          finishedAt,
          durationMs,
        }),
      );
      void memory.generateSuggestions();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      lifecycle.publishBadge,
      memory.generateSuggestions,
      setActiveExecution,
      setLastExecutionId,
      setSessionExecState,
      updateHistoryItem,
    ],
  );

  const terminalBridge = useTerminalBridge({
    browserPreview,
    activeSessionId,
    activeSessionIdRef,
    terminalPaneRef,
    exitedSessionsRef: lifecycle.exitedSessionsRef,
    onError: setError,
    onClearAppNotes: lifecycle.clearAppNotes,
    onExecutionStarted: noteExecutionStarted,
    onExecutionFinished: noteExecutionFinished,
    onExecStateChanged: lifecycle.noteExecState,
    onSessionCwdChanged: (sid, cwd) => updateSession(sid, { cwd }),
    onReconcileSessionStates: lifecycle.reconcileSessionStates,
  });

  const { bootPhase, bootError } = useBootHydration({
    browserPreview,
    settledSuggestionIdsRef: memory.settledSuggestionIdsRef,
    onSeedSessionState: lifecycle.seedSessionState,
    onAppendAppNote: lifecycle.appendAppNote,
    onReconcileSessionStates: lifecycle.reconcileSessionStates,
    onGenerateSuggestions: memory.generateSuggestions,
    onError: setError,
  });

  // --- Sync input mode with settings ---
  useEffect(() => {
    setInputMode(defaultInputMode);
  }, [defaultInputMode, setInputMode]);

  const session = sessions.find((s) => s.id === activeSessionId) ?? null;
  const activeExecState: SessionExecState =
    (activeSessionId ? sessionExecStates[activeSessionId] : undefined) ?? "booting";
  const activeBootStalled =
    activeExecState === "booting" &&
    activeSessionId !== null &&
    lifecycle.stalledBoot.has(activeSessionId);
  const activeForegroundStuck =
    execIsForeground(activeExecState) &&
    activeSessionId !== null &&
    lifecycle.stuckForeground.has(activeSessionId);
  const activeNotes = activeSessionId ? lifecycle.appNotes[activeSessionId] ?? [] : [];
  const activeExited = activeSessionId ? lifecycle.exitedSessions.has(activeSessionId) : false;
  const activeBadge: SessionBadgeStatus =
    (activeSessionId && lifecycle.sessionBadge[activeSessionId]) || "idle";
  const isRunning =
    activeBadge === "running" ||
    activeExecState === "running" ||
    activeExecState === "interrupting" ||
    activeExecState === "userRunning";
  const visibleExecutionStatus: "idle" | "running" | "success" | "failure" | "interrupted" =
    isRunning ? "running" : activeBadge;
  const composerBusy = activeSessionId ? commandLock.busySessions.has(activeSessionId) : false;
  const visibleHistoryItems = activeSessionId
    ? historyItems.filter((h) => h.sessionId === activeSessionId)
    : historyItems;

  // execute() rejected before any ExecutionFinished event: close the row out.
  const failRejectedExecution = useCallback(
    (historyId: string, err: unknown) => {
      const finishedAt = new Date().toISOString();
      updateHistoryItem(historyId, { status: "failure", finishedAt });
      persistInBackground(
        "history update",
        historyUpdate({ historyId, status: "failure", finishedAt }),
      );
      void err;
    },
    [updateHistoryItem],
  );

  const workflowActions = useWorkflowActions({
    session,
    plan,
    busySessionsRef: commandLock.busySessionsRef,
    executionToHistoryRef: terminalBridge.executionToHistoryRef,
    sessionIsRunning: lifecycle.sessionIsRunning,
    sessionNotReady: lifecycle.sessionNotReady,
    notReadyMessage: lifecycle.notReadyMessage,
    clearSessionRunning: lifecycle.clearSessionRunning,
    withSessionLock: commandLock.withSessionLock,
    dispatchLockedExecution: commandLock.dispatchLockedExecution,
    failRejectedExecution,
    appendAppNote: lifecycle.appendAppNote,
    askConfirm: confirmUndo.askConfirm,
    armUndo: confirmUndo.armUndo,
    onCloseWorkflowDrawer: () => terminalHooksRef.current.setWorkflowOpen(false),
    onCloseHistoryDrawer: () => terminalHooksRef.current.setHistoryOpen(false),
    onOpenWorkflowDrawer: () => terminalHooksRef.current.setOverlay("workflow"),
    onError: setError,
  });

  function focusComposer() {
    composerRef.current?.focus();
    if (shellRef.current?.querySelector("main")?.hasAttribute("inert")) {
      requestAnimationFrame(() => composerRef.current?.focus());
    }
  }

  function focusResultLine() {
    const resultLine = document.getElementById("result-line");
    resultLine?.focus();
    if (resultLine?.closest("[inert]")) {
      requestAnimationFrame(() => document.getElementById("result-line")?.focus());
    }
  }

  function handleRejectPlan() {
    const planSessionId = plan?.plan.sessionId;
    if (approveInFlightRef.current) return;
    if (planSessionId && commandLock.busySessionsRef.current.has(planSessionId)) return;

    if (currentPlanHistoryId) {
      updateHistoryItem(currentPlanHistoryId, { status: "rejected" });
      persistInBackground(
        "history update",
        historyUpdate({
          historyId: currentPlanHistoryId,
          status: "rejected",
        }),
      );
    }

    const noteSessionId =
      planSessionId && sessions.some((s) => s.id === planSessionId) ? planSessionId : session?.id;
    if (noteSessionId) lifecycle.appendAppNote(noteSessionId, "Rejected the draft.\r\n");
    setPlan(null);
    setPlanNotice(null);
    setCurrentPlanHistoryId(null);
  }

  const overlays = useShellOverlays({
    sessions,
    activeSessionId,
    browserPreview,
    hasPlan: plan !== null,
    editorOpen: workflowActions.workflowEditorData !== null,
    isRunning,
    activeExecState,
    activeExited,
    activeBootStalled,
    activeForegroundStuck,
    planGateRef,
    approvePlanRef,
    onCloseEditor: () => workflowActions.setWorkflowEditorData(null),
    onFocusComposer: focusComposer,
    onFocusResultLine: focusResultLine,
    onClearTerminalView: terminalBridge.clearTerminalView,
    onCreateSession: () => void lifecycle.handleCreateSession(),
    onSelectSession: setActiveSessionId,
    onRequestCloseSession: (sid) => void lifecycle.requestCloseSession(sid),
    onRejectPlan: handleRejectPlan,
    onInterrupt: () => void lifecycle.handleInterrupt(),
    onResync: () => void lifecycle.handleResync(),
  });

  terminalHooksRef.current = {
    forgetTerminalSession: terminalBridge.forgetTerminalSession,
    clearTerminalIoFailure: terminalBridge.clearTerminalIoFailure,
    abortWorkflowForSession: workflowActions.abortWorkflowForSession,
    openWorkflowEditor: workflowActions.setWorkflowEditorData,
    setOverlay: overlays.setOverlay,
    setHistoryOpen: overlays.setHistoryOpen,
    setWorkflowOpen: overlays.setWorkflowOpen,
  };

  // --- Submit handler ---
  async function handleSubmit(value: string, modeOverride?: "command" | "ask"): Promise<boolean> {
    const mode = modeOverride ?? inputMode;
    if (!session) return false;
    if (commandLock.busySessionsRef.current.has(session.id)) return false;
    if (mode === "command" && lifecycle.sessionIsRunning(session.id)) {
      setError(busyMessage(session.id));
      return false;
    }
    const sessionId = session.id;
    if (mode === "command" && lifecycle.sessionNotReady(sessionId)) {
      setError(lifecycle.notReadyMessage(sessionId));
      return false;
    }
    if (mode === "command") {
      const problem = commandProblem(value);
      if (problem) {
        setError(problem);
        return false;
      }
      if (looksLikeRequest(value)) {
        setRequestOffers((prev) => ({ ...prev, [sessionId]: value }));
        setError(null);
        return false;
      }
    }
    setRequestOffers((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });

    let accepted = true;
    setError(null);

    await commandLock.withSessionLock(sessionId, async () => {
      try {
        if (mode === "command") {
          const result = await commandLock.dispatchLockedExecution({
            sessionId,
            command: value,
            source: "raw",
            isSessionRunning: lifecycle.sessionIsRunning,
            onBusy: () => {
              setError(busyMessage(sessionId));
              accepted = false;
            },
            prepareHistory: (executionId) => {
              const historyItem: HistoryItem = {
                id: executionId,
                sessionId,
                source: "raw",
                userInput: value,
                executedCommand: value,
                status: "planned",
                createdAt: new Date().toISOString(),
                cwd: session.cwd,
              };
              appendHistoryItem(historyItem);
              terminalBridge.executionToHistoryRef.current[executionId] = executionId;
              persistInBackground("history append", historyAppend({ item: historyItem }));
              return executionId;
            },
            onRejected: failRejectedExecution,
          });
          if (!result.dispatched) accepted = false;
        } else {
          const historyId = crypto.randomUUID();
          const context = buildPlannerContext({
            sessionId: session.id,
            cwd: session.cwd ?? ".",
            shell: session.shell ?? "unknown",
            os: detectOS(),
            memoryItems,
            workflows,
            lastRunByWorkflowId,
            recentHistory: visibleHistoryItems,
          });

          const res = await generatePlan({
            sessionId: session.id,
            userIntent: value,
            context,
            model: plannerModel,
            endpoint: plannerEndpoint,
          });

          if (activeSessionIdRef.current !== sessionId) return;

          setPlannerStatus(res.status);
          if (!res.plan || !res.review) {
            setPlan(null);
            setPlanNotice(null);
            return;
          }

          planGateRef.current = { command: "", confirmed: false };
          setPlanNotice(null);
          setPlan({
            plan: { ...res.plan, cwd: session.cwd ?? "." },
            review: res.review,
            status: res.status,
          });
          setPlanNonce((n) => n + 1);
          setCurrentPlanHistoryId(historyId);

          const historyItem: HistoryItem = {
            id: historyId,
            sessionId: session.id,
            source: "semantic",
            userInput: value,
            generatedCommand: res.plan.command,
            linkedPlanId: res.plan.id,
            status: "planned",
            createdAt: new Date().toISOString(),
            cwd: session.cwd,
            plannerSource: recordedPlannerSource(String(res.plan.source)),
          };
          appendHistoryItem(historyItem);

          persistInBackground("history append", historyAppend({ item: historyItem }));
          persistInBackground("plan store", planStore({ plan: res.plan }));

          lifecycle.appendAppNote(session.id, `? ${escapeForNote(value)}\n`);
          lifecycle.appendAppNote(session.id, `Drafted: ${escapeForTerminal(res.plan.command)}\r\n`);
        }
      } catch (e: unknown) {
        setError(errorText(e));
        accepted = false;
      }
    });

    return accepted;
  }

  // --- Plan actions ---
  async function handleApprovePlan(approvedCommand: string) {
    if (!plan) return;
    const planSessionId = plan.plan.sessionId;
    const targetSession = useSessionStore.getState().sessions.find((s) => s.id === planSessionId) ?? null;
    if (!targetSession) {
      setError("The session this plan was made for is closed. Run it in the current session instead, or reject the plan.");
      return;
    }
    if (planSessionId !== activeSessionIdRef.current) {
      setError(`This plan runs in "${targetSession.label}", which is not the session you are viewing. Go to that session, or run the plan here instead.`);
      return;
    }
    if (approveInFlightRef.current) return;
    if (lifecycle.sessionIsRunning(targetSession.id) || commandLock.busySessionsRef.current.has(targetSession.id)) {
      setError(busyMessage(targetSession.id));
      return;
    }
    if (lifecycle.sessionNotReady(targetSession.id)) {
      setError(lifecycle.notReadyMessage(targetSession.id));
      return;
    }
    const trimmed = approvedCommand.trim();
    const gate = planGateRef.current;
    if (trimmed.length === 0 || trimmed !== gate.command) return;
    if (gate.cwd !== targetSession.cwd) {
      setError("The working folder changed. Review the plan again.");
      return;
    }
    if (
      !planCanRun({
        command: trimmed,
        risk: reviewRisk(plan.plan.risk, plan.plan.command, trimmed, plan.plan.cwd, targetSession.cwd),
        confirmed: gate.confirmed,
        flags: plan.plan,
      })
    ) {
      return;
    }
    const problem = commandProblem(trimmed);
    if (problem) {
      setError(problem);
      return;
    }

    const sessionId = targetSession.id;
    approveInFlightRef.current = true;
    try {
      await commandLock.withSessionLock(sessionId, async () => {
        try {
          let createdRunRow = false;
          let pendingSuggestion: MemorySuggestion | null = null;

          const dispatched = await commandLock.dispatchLockedExecution({
            sessionId,
            command: trimmed,
            source: "semantic",
            linkedPlanId: plan.plan.id,
            isSessionRunning: lifecycle.sessionIsRunning,
            onBusy: () => setError(busyMessage(sessionId)),
            prepareHistory: (executionId) => {
              const planRow = currentPlanHistoryId
                ? useHistoryStore.getState().items.find((h) => h.id === currentPlanHistoryId)
                : undefined;
              let runHistoryId: string;
              if (currentPlanHistoryId && (!planRow || planRow.sessionId === sessionId)) {
                runHistoryId = currentPlanHistoryId;
                updateHistoryItem(runHistoryId, { executedCommand: trimmed });
              } else {
                runHistoryId = executionId;
                createdRunRow = true;
                const newRow: HistoryItem = {
                  id: runHistoryId,
                  sessionId,
                  source: "semantic",
                  userInput: plan.plan.userIntent,
                  generatedCommand: plan.plan.command,
                  executedCommand: trimmed,
                  linkedPlanId: plan.plan.id,
                  status: "planned",
                  createdAt: new Date().toISOString(),
                  cwd: targetSession.cwd,
                };
                appendHistoryItem(newRow);
                persistInBackground("history append", historyAppend({ item: newRow }));
              }
              terminalBridge.executionToHistoryRef.current[executionId] = runHistoryId;

              if (trimmed !== plan.plan.command && targetSession.cwd) {
                const existing = memorySuggestions.find(
                  (s) =>
                    s.kind === "accepted_substitution" &&
                    s.proposedValue === trimmed &&
                    s.projectRoot === targetSession.cwd,
                );
                if (!existing) {
                  pendingSuggestion = {
                    id: crypto.randomUUID(),
                    scope: "project",
                    projectRoot: targetSession.cwd,
                    kind: "accepted_substitution",
                    label: `Use "${trimmed}" instead of "${plan.plan.command}"`,
                    proposedKey: plan.plan.command,
                    proposedValue: trimmed,
                    confidence: 0.72,
                    derivedFromHistoryIds: [runHistoryId],
                    status: "pending",
                    createdAt: new Date().toISOString(),
                  };
                }
              }

              lifecycle.appendAppNote(targetSession.id, `Approved: ${escapeForTerminal(trimmed)}\r\n`);
              return runHistoryId;
            },
            onRejected: (runHistoryId, err) => {
              if (createdRunRow) {
                failRejectedExecution(runHistoryId, err);
              } else {
                const finishedAt = new Date().toISOString();
                updateHistoryItem(runHistoryId, {
                  status: "failure",
                  executedCommand: undefined,
                  finishedAt,
                });
                persistInBackground(
                  "history update",
                  historyUpdate({ historyId: runHistoryId, status: "failure", finishedAt }),
                );
              }
            },
          });

          if (!dispatched.dispatched) return;

          if (!createdRunRow) {
            persistInBackground(
              "history update",
              historyUpdate({ historyId: dispatched.historyId, executedCommand: trimmed }),
            );
          }

          if (pendingSuggestion) {
            const toStore: MemorySuggestion = pendingSuggestion;
            try {
              await memoryStoreSuggestion({ suggestion: toStore });
              setMemorySuggestions((prev) => [toStore, ...prev]);
            } catch (storeErr) {
              setError(`Could not save the memory suggestion: ${errorText(storeErr)}`);
            }
          }

          setPlan(null);
          setPlanNotice(null);
          setCurrentPlanHistoryId(null);
        } catch (e: unknown) {
          setError(errorText(e));
        }
      });
    } finally {
      approveInFlightRef.current = false;
    }
  }

  approvePlanRef.current = (command: string) => {
    void handleApprovePlan(command);
  };

  function handleRetargetPlan() {
    if (!plan) return;
    const target = useSessionStore.getState().activeSessionId;
    if (!target || lifecycle.exitedSessionsRef.current.has(target)) return;
    setPlan({ ...plan, plan: { ...plan.plan, sessionId: target } });
    setPlanNotice(null);
  }

  function handleGoToPlanSession() {
    if (!plan) return;
    if (sessions.some((s) => s.id === plan.plan.sessionId)) {
      setActiveSessionId(plan.plan.sessionId);
    }
  }

  // --- History action handlers ---
  async function handleRerunHistoryItem(item: HistoryItem) {
    if (!session) return;
    const command = item.executedCommand ?? item.generatedCommand;
    if (!command) return;
    if (item.status === "rejected") {
      setError("That plan was rejected. Use View Plan to review it and run it through the risk check.");
      return;
    }
    if (lifecycle.sessionIsRunning(session.id) || commandLock.busySessionsRef.current.has(session.id)) {
      setError(busyMessage(session.id));
      return;
    }
    if (lifecycle.sessionNotReady(session.id)) {
      setError(lifecycle.notReadyMessage(session.id));
      return;
    }
    const problem = commandProblem(command);
    if (problem) {
      setError(problem);
      return;
    }
    const cwdDiffers = item.cwd !== undefined && item.cwd !== session.cwd;
    if (cwdDiffers || item.source === "semantic") {
      const accepted = await confirmUndo.askConfirm({
        title: "Run this again?",
        message:
          `Run again in "${session.label}" (${displayPath(session.cwd)})?\n\n${escapeForTerminal(command)}` +
          (cwdDiffers ? `\n\nIt first ran in ${displayPath(item.cwd)}.` : ""),
        confirmLabel: "Run again",
      });
      if (!accepted) return;
    }

    const sessionId = session.id;
    await commandLock.withSessionLock(sessionId, async () => {
      try {
        const dispatched = await commandLock.dispatchLockedExecution({
          sessionId,
          command,
          source: item.source,
          linkedPlanId: item.linkedPlanId,
          isSessionRunning: lifecycle.sessionIsRunning,
          onBusy: () => setError(busyMessage(sessionId)),
          prepareHistory: (executionId) => {
            const historyItem: HistoryItem = {
              id: executionId,
              sessionId: session.id,
              source: item.source,
              userInput: item.userInput,
              executedCommand: command,
              linkedPlanId: item.linkedPlanId,
              status: "planned",
              createdAt: new Date().toISOString(),
              cwd: session.cwd,
              plannerSource: item.plannerSource,
            };
            appendHistoryItem(historyItem);
            terminalBridge.executionToHistoryRef.current[executionId] = executionId;
            persistInBackground("history append", historyAppend({ item: historyItem }));
            return executionId;
          },
          onRejected: failRejectedExecution,
        });
        if (dispatched.dispatched) {
          overlays.setHistoryOpen(false);
        }
      } catch (e: unknown) {
        setError(errorText(e));
      }
    });
  }

  function handleReopenPlan(item: HistoryItem) {
    if (!item.generatedCommand) return;
    const live = sessions.find((s) => s.id === activeSessionIdRef.current) ?? null;
    const targetSessionId = live?.id ?? item.sessionId;
    if (!live) {
      setPlanNotice("No session is open, so this plan is read-only. Open a new session to run it.");
    } else if (item.sessionId !== live.id) {
      const original = sessions.some((s) => s.id === item.sessionId)
        ? "was made in another session"
        : "was made in a session that is closed";
      setPlanNotice(`This plan ${original}. It will run in "${live.label}" (${displayPath(live.cwd)}) instead.`);
    } else {
      setPlanNotice(null);
    }

    const syntheticPlan: CommandPlan = {
      id: item.linkedPlanId ?? crypto.randomUUID(),
      sessionId: targetSessionId,
      source: "semantic",
      userIntent: item.userInput,
      command: item.generatedCommand,
      explanation: "Reopened from history without a stored risk, so confirmation is required.",
      assumptions: [],
      confidence: 0.9,
      risk: "high",
      destructive: false,
      requiresConfirmation: true,
      touchesFiles: false,
      touchesNetwork: false,
      escalatesPrivileges: false,
      generatedAt: item.createdAt,
    };

    planGateRef.current = { command: "", confirmed: false };
    setPlan({
      plan: syntheticPlan,
      review: {
        planId: syntheticPlan.id,
        ambiguityFlags: [],
        safetyFlags: [],
        memoryUsed: [],
        retrievedContext: [],
      },
      status: {
        state: "ready",
        model: plannerModel,
        endpoint: plannerEndpoint,
        headline: "Ready.",
        fix: `Ask can draft a command with ${plannerModel}.`,
        link: "https://ollama.com/library",
        linkLabel: "Model library",
      },
    });
    setPlanNonce((n) => n + 1);
    setCurrentPlanHistoryId(null);
    overlays.setHistoryOpen(false);
  }

  // --- Cross-drawer navigation ---
  function handleViewWorkflowRun(workflowRunId: string) {
    const entry = Object.entries(lastRunByWorkflowId).find(([, run]) => run.id === workflowRunId);
    if (!entry) return;
    const [workflowId] = entry;
    overlays.setOverlay("workflow");
    overlays.setExpandedRunWorkflowId(workflowId);
  }

  function handleRetryFailedStep(command: string) {
    setInputValue(command);
    overlays.setWorkflowOpen(false);
    overlays.setExpandedRunWorkflowId(null);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function handleViewHistoryItemFromRun(historyItemId: string) {
    overlays.setExpandedRunWorkflowId(null);
    overlays.setHistoryInitialExpandedId(historyItemId);
    overlays.setOverlay("history");
  }

  // --- Plan & result display ---
  const planTarget = plan ? sessions.find((s) => s.id === plan.plan.sessionId) ?? null : null;
  let planBlockedReason: string | undefined;
  if (plan) {
    if (!planTarget) {
      planBlockedReason = activeSessionId
        ? "The session this plan was made for is closed."
        : "No session is open. Open a new session to run this plan.";
    } else if (lifecycle.exitedSessions.has(planTarget.id)) {
      planBlockedReason = `The shell in "${planTarget.label}" has exited.`;
    } else if (planTarget.id !== activeSessionId) {
      planBlockedReason = `This plan runs in "${planTarget.label}", but you are viewing another session.`;
    }
  }

  const offerText = activeSessionId ? requestOffers[activeSessionId] : undefined;
  const sessionResult = activeSessionId ? resultsBySession[activeSessionId] : undefined;
  const shownResult = offerText
    ? describeResult({ phase: "request", command: offerText })
    : isRunning
      ? describeResult({ phase: "running", command: sessionResult?.command })
      : sessionResult?.view ?? null;

  function onResultAction(action: ResultAction) {
    if (!activeSessionId) return;
    if (action === "stop") {
      void lifecycle.handleInterrupt();
      return;
    }
    if (action === "show-output") {
      const sessionId = activeSessionId;
      setResultsBySession((prev) => {
        const current = prev[sessionId];
        if (!current) return prev;
        return { ...prev, [sessionId]: { ...current, outputOpen: !current.outputOpen } };
      });
      return;
    }
    if (action === "ask-instead") {
      const text = requestOffers[activeSessionId];
      if (!text) return;
      const sessionId = activeSessionId;
      setRequestOffers((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      setInputMode("ask");
      composerRef.current?.setValue(text);
      composerRef.current?.focus();
      return;
    }
    const current = resultsBySession[activeSessionId];
    if (!current) return;
    if (action === "ask-fix") {
      const prompt = askFixPrompt({
        command: current.command,
        exitCode: current.exitCode,
        exitKnown: current.exitKnown,
        outputText: current.output,
        cause: current.view.cause,
      });
      setInputMode("ask");
      composerRef.current?.setValue(prompt);
      void handleSubmit(prompt, "ask").then((ok) => {
        if (ok) composerRef.current?.setValue("");
      });
      return;
    }
    if (action === "run-again" && current.command) {
      const command = current.command;
      composerRef.current?.setValue(command);
      void handleSubmit(command, "command").then((ok) => {
        if (ok) composerRef.current?.setValue("");
      });
    }
  }

  async function refreshPlannerStatus() {
    const active = sessions.find((item) => item.id === activeSessionId) ?? sessions[0];
    try {
      const res = await generatePlan({
        sessionId: active?.id ?? "none",
        userIntent: "",
        probeOnly: true,
        model: plannerModel,
        endpoint: plannerEndpoint,
        context: buildPlannerContext({
          sessionId: active?.id ?? "none",
          cwd: active?.cwd ?? ".",
          shell: active?.shell ?? "unknown",
          os: detectOS(),
          memoryItems,
          workflows,
          lastRunByWorkflowId,
          recentHistory: historyItems,
        }),
      });
      setPlannerStatus(res.status);
    } catch (e: unknown) {
      console.warn("[AppShell] Model status check failed:", errorText(e));
      setPlannerStatus({
        state: "unavailable",
        model: plannerModel,
        endpoint: plannerEndpoint,
        headline: "CommandUI could not check the model.",
        fix: "Choose Check again in a moment.",
        link: "https://ollama.com/download",
        linkLabel: "Download Ollama",
      });
    }
  }

  const showPlanColumn =
    productMode === "guided" ||
    plan !== null ||
    (plannerStatus !== null && plannerStatus.state !== "ready");

  const displayExplanation =
    plan && simplifiedSummaries
      ? simplifyText(plan.plan.explanation)
      : plan?.plan.explanation ?? "";

  const planIntent = plan?.plan.userIntent ?? "";
  const hasPlan = plan !== null;
  const finishedText = shownResult && shownResult.announce ? resultText(shownResult) : "";
  const resultToken = finishedText
    ? `${activeSessionId ?? ""}:${finishedText}:${sessionResult?.exitKnown ?? ""}:${sessionResult?.exitCode ?? ""}`
    : "";

  useEffect(() => {
    if (!hasPlan) return;
    const text = `A plan is ready to review. ${planIntent}`;
    const timer = window.setTimeout(() => {
      setLiveMessage((prev) => (prev === text ? `${text}\u200b` : text));
    }, 150);
    document.querySelector<HTMLElement>(".plan-panel")?.focus();
    return () => window.clearTimeout(timer);
  }, [hasPlan, planNonce, planIntent]);

  useEffect(() => {
    if (!finishedText) return;
    const text = finishedText;
    const timer = window.setTimeout(() => {
      setLiveMessage((prev) => (prev === text ? `${text}\u200b` : text));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [resultToken, finishedText]);

  useEffect(() => {
    if (!overlays.settingsOpen) return;
    void refreshPlannerStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlays.settingsOpen]);

  const shellStyle = { "--ui-scale": String(fontScale(fontSize)) } as CSSProperties;
  const strictModalOpen = overlays.welcomeOpen || confirmUndo.pendingConfirm !== null;
  const backgroundInert =
    strictModalOpen ||
    overlays.historyOpen ||
    overlays.workflowOpen ||
    overlays.memoryOpen ||
    overlays.paletteOpen ||
    overlays.settingsOpen ||
    overlays.helpOpen ||
    overlays.outputOpen ||
    workflowActions.workflowEditorData !== null;
  const shellClass = narrowLayout ? "app-shell layout-narrow" : "app-shell";

  useLayoutEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const apply = () => {
      setNarrowLayout(layoutIsNarrow(layoutWidth(el.clientWidth, el.getBoundingClientRect().width)));
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fontSize, bootPhase]);

  // --- Boot failure screen ---
  if (bootPhase === "failed") {
    return (
      <div ref={shellRef} className={shellClass} style={shellStyle}>
        <header className="topbar" inert={overlays.helpOpen}>
          <div className="topbar-title">
            <strong>CommandUI</strong>
          </div>
          <div className="topbar-actions">
            <button type="button" onClick={() => overlays.toggleOverlay("help")}>
              Keyboard help
            </button>
          </div>
        </header>
        <div className="boot-failure" inert={overlays.helpOpen}>
          <h2>CommandUI could not start</h2>
          <p className="muted">{bootError}</p>
          <div className="boot-failure-actions">
            <button type="button" onClick={() => window.location.reload()}>
              Retry
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(bootError ?? "Unknown error");
              }}
            >
              Copy Error
            </button>
          </div>
          <p className="muted boot-failure-hint">
            If this keeps happening, choose Retry. If CommandUI still does not start, choose Copy Error and include that text when you ask for help.
          </p>
        </div>
        {overlays.helpOpen && <HelpDialog onClose={() => overlays.setHelpOpen(false)} />}
      </div>
    );
  }

  // --- Render ---
  return (
    <div ref={shellRef} className={shellClass} style={shellStyle}>
      <header className="topbar" inert={backgroundInert}>
        <h1 className="visually-hidden">CommandUI</h1>
        <div className="visually-hidden" role="status" aria-atomic="true">
          {liveMessage}
        </div>
        <div className="topbar-title">
          <strong>CommandUI</strong>
          <span className="muted"> v{APP_VERSION}</span>
          {session && (
            <span className="muted" title={session.cwd ?? undefined}>
              {" "}— {session.cwd ? displayPath(session.cwd) : session.label}
            </span>
          )}
        </div>
        <div className="topbar-actions">
          <button type="button" onClick={() => overlays.setOverlay("output")}>
            Output
          </button>
          <button type="button" onClick={() => overlays.setOverlay("history")}>
            History
          </button>
          <button type="button" onClick={() => overlays.setOverlay("workflow")}>
            Workflows
          </button>
          <button type="button" onClick={() => overlays.setOverlay("memory")}>
            Memory
          </button>
          <button type="button" onClick={() => overlays.setOverlay("settings")}>
            Settings
          </button>
          <button type="button" onClick={() => overlays.toggleOverlay("help")}>
            Keyboard help
          </button>
        </div>
      </header>

      {confirmUndo.undoMessage && (
        <div
          className="undo-bar"
          inert={strictModalOpen}
          onFocus={confirmUndo.pauseUndo}
        >
          <span role="status" aria-atomic="true">
            {confirmUndo.undoMessage}
          </span>
          <button type="button" onClick={confirmUndo.undoPending}>
            Undo
          </button>
          <button
            type="button"
            aria-pressed={confirmUndo.undoPaused}
            onClick={confirmUndo.pauseUndo}
          >
            {confirmUndo.undoPaused ? "Kept open" : "Keep open"}
          </button>
          <button type="button" onClick={confirmUndo.dismissUndo}>
            Dismiss
          </button>
        </div>
      )}

      {browserPreview && (
        <div className="preview-banner" inert={backgroundInert}>
          You are looking at CommandUI in a browser. Commands do not run here. Open the CommandUI application to use your terminal.
        </div>
      )}

      <main
        inert={backgroundInert}
        className={`main-layout ${!showPlanColumn ? "classic-no-plan" : ""}`}
      >
        <section className="terminal-column">
          <SessionTabs
            sessions={sessions}
            activeSessionId={activeSessionId}
            onSelect={setActiveSessionId}
            onCreate={lifecycle.handleCreateSession}
            onClose={lifecycle.requestCloseSession}
            exitedSessionIds={lifecycle.exitedSessions}
          />

          {activeExited && (
            <div className="exit-banner" role="status">
              <span>Shell exited. Open a new session to continue.</span>
              <button type="button" onClick={lifecycle.handleCreateSession}>
                New Session
              </button>
            </div>
          )}

          {activeExecState === "desynced" && !activeExited && (
            <div className="session-banner">
              <span>The terminal lost track of this session. Choose Resync to connect it again.</span>
              <button type="button" onClick={lifecycle.handleResync}>
                Resync
              </button>
            </div>
          )}

          {activeBootStalled && !activeExited && activeSessionId && (
            <div className="session-banner" role="status">
              <span>
                This session has not finished starting. A startup script may have stopped the shell.
                Choose Resync, or close the session and open a new one.
              </span>
              <button type="button" onClick={lifecycle.handleResync}>
                Resync
              </button>
              <button type="button" onClick={() => lifecycle.requestCloseSession(activeSessionId)}>
                Close Session
              </button>
            </div>
          )}

          {activeForegroundStuck && !activeExited && activeSessionId && (
            <div className="session-banner" role="status">
              <span>
                {activeExecState === "interrupting"
                  ? "Stop has not ended the command."
                  : "A command you typed has held this session for a while."}{" "}
                A program you started, such as another shell or a remote login, stays open until you type exit in the terminal.
                Resync is not offered here because it would type into that program.
              </span>
              <button type="button" onClick={() => lifecycle.requestCloseSession(activeSessionId)}>
                Close Session
              </button>
            </div>
          )}

          <WorkflowRunBanner />

          {bootPhase === "booting" && (
            <div className="boot-loading">Starting CommandUI...</div>
          )}

          <ResultLine
            result={shownResult}
            outputOpen={sessionResult?.outputOpen ?? false}
            outputText={sessionResult?.output ?? ""}
            onAction={onResultAction}
          />

          <TerminalPane
            ref={terminalPaneRef}
            sessionId={activeSessionId}
            executionStatus={visibleExecutionStatus}
            onResize={terminalBridge.handleTerminalResize}
            onData={terminalBridge.handleTerminalData}
            autoFocus
          />

          {activeNotes.length > 0 && (
            <FoldPanel hideLabel="Hide activity" showLabel="Show activity">
              <div className="app-notes" role="log" aria-label="CommandUI activity" tabIndex={0}>
                {activeNotes.slice(-APP_NOTES_SHOWN).map((note, i) => (
                  <div key={activeNotes.length - APP_NOTES_SHOWN + i} className="app-note">
                    {note}
                  </div>
                ))}
                <button type="button" className="link-btn" onClick={terminalBridge.clearTerminalView}>
                  Clear
                </button>
              </div>
            </FoldPanel>
          )}

          {error && (
            <div className="error-box" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          )}

          <MemorySuggestions
            suggestions={memorySuggestions.filter((s) => s.status === "pending")}
            onAccept={memory.handleAcceptSuggestion}
            onDismiss={memory.handleDismissSuggestion}
          />

          <InputComposer
            ref={composerRef}
            mode={inputMode}
            onModeChange={setInputMode}
            onSubmit={handleSubmit}
            busy={composerBusy}
            isRunning={isRunning}
            onInterrupt={lifecycle.handleInterrupt}
            disabled={composerDisabled(activeExecState, activeExited)}
            disabledReason={
              activeExited
                ? "The shell exited. Open a new session to continue."
                : activeExecState === "desynced"
                  ? "The terminal lost track of this session. Choose Resync."
                  : activeBootStalled
                    ? "The terminal has not finished starting. Choose Resync, or close the session."
                    : activeExecState === "booting"
                      ? "The terminal is still starting."
                      : activeExecState === "userRunning"
                        ? "A command you typed is running. Wait for the prompt."
                        : undefined
            }
          />
        </section>

        {showPlanColumn && (
          <aside className="plan-column">
            {plan ? (
              <PlanPanel
                key={planNonce}
                sessionId={plan.plan.sessionId}
                intent={plan.plan.userIntent}
                command={plan.plan.command}
                risk={plan.plan.risk}
                plannedCwd={plan.plan.cwd}
                explanation={displayExplanation}
                contextSources={plan.review.retrievedContext}
                plannerSource={plan.plan.source}
                flags={plan.plan}
                safetyFlags={plan.review.safetyFlags}
                ambiguityFlags={plan.review.ambiguityFlags}
                target={
                  planTarget ? { label: planTarget.label, cwd: planTarget.cwd } : undefined
                }
                blockedReason={planBlockedReason}
                notice={planNotice ?? undefined}
                onGoToTarget={
                  planTarget && !lifecycle.exitedSessions.has(planTarget.id) && planTarget.id !== activeSessionId
                    ? handleGoToPlanSession
                    : undefined
                }
                onRetarget={
                  planBlockedReason && activeSessionId && !activeExited && planTarget?.id !== activeSessionId
                    ? handleRetargetPlan
                    : undefined
                }
                onRunGate={acceptPlanRunGate}
                onApprove={handleApprovePlan}
                onReject={handleRejectPlan}
                onSaveWorkflow={workflowActions.handleSaveWorkflow}
              />
            ) : plannerStatus && plannerStatus.state !== "ready" ? (
              <div className="plan-panel" tabIndex={0} aria-label="Model status">
                <PlannerStatusCard
                  status={plannerStatus}
                  onCheckAgain={() => void refreshPlannerStatus()}
                />
              </div>
            ) : (
              <div className="plan-panel">
                <p className="muted">
                  Switch to <strong>Ask</strong> and describe a task. Its plan shows up here
                  for you to review before anything runs.
                </p>
              </div>
            )}
          </aside>
        )}
      </main>

      {overlays.welcomeOpen && (
        <WelcomeScreen
          onStart={overlays.closeWelcome}
          showAtStartup={overlays.showWelcomeAtStartup}
          onShowAtStartupChange={overlays.changeShowWelcome}
          plannerModel={plannerModel}
        />
      )}

      <HistoryDrawer
        isOpen={overlays.historyOpen}
        items={visibleHistoryItems}
        allItems={historyItems}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onClose={() => {
          overlays.setHistoryOpen(false);
          overlays.setHistoryInitialExpandedId(null);
        }}
        onRerun={handleRerunHistoryItem}
        onReopenPlan={handleReopenPlan}
        onSaveWorkflow={workflowActions.handleSaveWorkflowFromHistory}
        onSaveSelected={workflowActions.handleSaveSelectedWorkflows}
        onCopyCommand={(cmd) => {
          void navigator.clipboard.writeText(cmd);
        }}
        onViewWorkflowRun={handleViewWorkflowRun}
        initialExpandedId={overlays.historyInitialExpandedId}
        loading={bootPhase === "booting"}
      />

      <WorkflowDrawer
        isOpen={overlays.workflowOpen}
        workflows={workflows}
        lastRunByWorkflowId={lastRunByWorkflowId}
        expandedRunWorkflowId={overlays.expandedRunWorkflowId}
        onClose={() => {
          overlays.setWorkflowOpen(false);
          overlays.setExpandedRunWorkflowId(null);
        }}
        onRun={workflowActions.handleRunWorkflow}
        onDelete={workflowActions.handleDeleteWorkflow}
        onNew={workflowActions.handleNewWorkflow}
        onEdit={workflowActions.handleEditWorkflow}
        onExpandRun={overlays.setExpandedRunWorkflowId}
        onRetryStep={handleRetryFailedStep}
        onCopyCommand={(cmd) => void navigator.clipboard.writeText(cmd)}
        onViewHistoryItem={handleViewHistoryItemFromRun}
        loading={bootPhase === "booting"}
      />

      <MemoryDrawer
        isOpen={overlays.memoryOpen}
        items={memoryItems}
        onClose={() => {
          overlays.setMemoryOpen(false);
        }}
        onDelete={memory.handleDeleteMemory}
        loading={bootPhase === "booting"}
      />

      <CommandPalette
        isOpen={overlays.paletteOpen}
        onClose={() => {
          overlays.setPaletteOpen(false);
        }}
        actions={overlays.paletteActions}
      />

      <SettingsDrawer
        isOpen={overlays.settingsOpen}
        onClose={() => {
          overlays.setSettingsOpen(false);
        }}
        productMode={productMode}
        onProductModeChange={setProductMode}
        defaultInputMode={defaultInputMode}
        onDefaultInputModeChange={setDefaultInputMode}
        fontSize={fontSize}
        onFontSizeChange={setFontSize}
        simplifiedSummaries={simplifiedSummaries}
        onSimplifiedSummariesChange={setSimplifiedSummaries}
        plannerModel={plannerModel}
        onPlannerModelChange={setPlannerModel}
        plannerEndpoint={plannerEndpoint}
        onPlannerEndpointChange={setPlannerEndpoint}
        plannerStatus={plannerStatus}
        onCheckPlanner={() => void refreshPlannerStatus()}
      />

      {overlays.helpOpen && <HelpDialog onClose={() => overlays.setHelpOpen(false)} />}
      {overlays.outputOpen && (
        <OutputView
          blocks={activeSessionId ? (outputBlocksBySession[activeSessionId] ?? []) : []}
          onClose={() => overlays.setOutputOpen(false)}
        />
      )}

      {workflowActions.workflowEditorData && (
        <WorkflowEditor
          initialLabel={workflowActions.workflowEditorData.label}
          initialSteps={workflowActions.workflowEditorData.steps}
          projectRoot={workflowActions.workflowEditorData.projectRoot}
          mode={workflowActions.workflowEditorData.mode}
          onConfirm={workflowActions.handleWorkflowEditorConfirm}
          onCancel={workflowActions.handleWorkflowEditorCancel}
        />
      )}

      {confirmUndo.pendingConfirm && (
        <ConfirmDialog
          title={confirmUndo.pendingConfirm.title}
          message={confirmUndo.pendingConfirm.message}
          confirmLabel={confirmUndo.pendingConfirm.confirmLabel}
          onConfirm={confirmUndo.pendingConfirm.onConfirm}
          onCancel={confirmUndo.cancelConfirm}
        />
      )}
    </div>
  );
}
