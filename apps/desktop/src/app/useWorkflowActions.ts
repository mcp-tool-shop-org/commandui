import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type {
  CommandPlan,
  HistoryItem,
  SessionSummary,
  Workflow,
  WorkflowRun,
  WorkflowStepRun,
} from "@commandui/domain";
import {
  useHistoryStore,
  useMemoryStore,
  useWorkflowRunStore,
  useWorkflowStore,
} from "@commandui/state";
import { memoryAcceptSuggestion } from "../features/memory/memoryClient";
import {
  historyAppend,
  workflowAdd,
  workflowDelete,
} from "../features/persistence/persistenceClient";
import { errorText, isNotFoundError } from "../lib/commandError";
import { displayPath } from "../lib/displayPath";
import { commandProblem, escapeForTerminal } from "../lib/displaySafe";
import { persistInBackground } from "../lib/persistInBackground";
import { execIsBusy } from "./execState";
import type {
  DispatchLockedExecutionParams,
  DispatchLockedExecutionResult,
} from "./useCommandLock";
import type { ConfirmRequest, UndoRequest } from "./useConfirmAndUndo";
import { busyMessage, execStateOf } from "./useSessionLifecycle";
import { waitForTerminalStatus } from "./workflowStepWait";

export type WorkflowEditorState = {
  workflowId: string;
  suggestionId?: string;
  label: string;
  steps: string[];
  projectRoot?: string;
  createdAt?: string;
  source?: Workflow["source"];
  originalIntent?: string;
  mode: "create" | "edit";
};

function formatRunDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function waitForStepCompletion(executionId: string, signal: AbortSignal) {
  return waitForTerminalStatus(
    () => useHistoryStore.getState().items.find((h) => h.id === executionId),
    (item) => item.status !== "planned",
    signal,
  );
}

export interface UseWorkflowActionsParams {
  session: SessionSummary | null;
  plan: { plan: CommandPlan } | null;
  busySessionsRef: MutableRefObject<Set<string>>;
  executionToHistoryRef: MutableRefObject<Record<string, string>>;
  sessionIsRunning: (sessionId: string | null | undefined) => boolean;
  sessionNotReady: (sessionId: string) => boolean;
  notReadyMessage: (sessionId: string) => string;
  clearSessionRunning: (sessionId: string) => void;
  withSessionLock: <T>(sessionId: string, fn: () => Promise<T>) => Promise<T>;
  dispatchLockedExecution: (
    params: DispatchLockedExecutionParams,
  ) => Promise<DispatchLockedExecutionResult>;
  failRejectedExecution: (historyId: string, err: unknown) => void;
  appendAppNote: (sessionId: string, text: string) => void;
  askConfirm: (choice: Omit<ConfirmRequest, "onConfirm">) => Promise<boolean>;
  armUndo: (next: UndoRequest) => void;
  onCloseWorkflowDrawer: () => void;
  onCloseHistoryDrawer: () => void;
  onOpenWorkflowDrawer: () => void;
  onError: (message: string) => void;
}

export function useWorkflowActions(params: UseWorkflowActionsParams) {
  const {
    session,
    plan,
    busySessionsRef,
    executionToHistoryRef,
    sessionIsRunning,
    sessionNotReady,
    notReadyMessage,
    clearSessionRunning,
    withSessionLock,
    dispatchLockedExecution,
    failRejectedExecution,
    appendAppNote,
    askConfirm,
    armUndo,
    onCloseWorkflowDrawer,
    onCloseHistoryDrawer,
    onOpenWorkflowDrawer,
    onError,
  } = params;

  const { appendHistoryItem } = useHistoryStore();
  const { addWorkflow, removeWorkflow } = useWorkflowStore();
  const { setActiveRun, updateActiveRunStep, completeActiveRun } = useWorkflowRunStore();
  const { addMemoryItem, setMemorySuggestions } = useMemoryStore();

  const [workflowEditorData, setWorkflowEditorData] = useState<WorkflowEditorState | null>(null);
  const workflowAbortBySessionRef = useRef(new Map<string, AbortController>());
  const confirmingRef = useRef(false);

  // Drop in-flight workflow polls if this shell unmounts (including StrictMode's remount).
  useEffect(() => {
    const controllers = workflowAbortBySessionRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, []);

  const abortWorkflowForSession = useCallback((sessionId: string) => {
    workflowAbortBySessionRef.current.get(sessionId)?.abort();
  }, []);

  const writeRunSummary = useCallback(
    (sessionId: string, run: WorkflowRun, finalStatus: "success" | "failed" | "interrupted") => {
      const succeeded = run.steps.filter((s) => s.status === "success").length;
      const total = run.steps.length;
      const duration = run.finishedAt ? formatRunDuration(run.finishedAt - run.startedAt) : "";
      const durSuffix = duration ? ` (${duration})` : "";

      if (finalStatus === "success") {
        appendAppNote(
          sessionId,
          `Finished workflow ${escapeForTerminal(run.workflowName)}. ${succeeded} of ${total} steps worked${durSuffix}.\r\n`,
        );
      } else if (finalStatus === "failed") {
        const failedStep = run.steps.find((s) => s.status === "failed");
        appendAppNote(
          sessionId,
          `Workflow ${escapeForTerminal(run.workflowName)} stopped. ${succeeded} of ${total} steps worked, and step ${(failedStep?.index ?? 0) + 1} did not${durSuffix}.\r\n`,
        );
      } else {
        const skipped = run.steps.filter((s) => s.status === "skipped").length;
        const interruptedStep = run.steps.find((s) => s.status === "interrupted");
        appendAppNote(
          sessionId,
          `Workflow ${escapeForTerminal(run.workflowName)} was stopped during step ${(interruptedStep?.index ?? 0) + 1}. ${skipped} steps were skipped${durSuffix}.\r\n`,
        );
      }
    },
    [appendAppNote],
  );

  const handleSaveWorkflow = useCallback(
    async (command: string) => {
      if (!session || !plan) return;
      const workflow: Workflow = {
        id: crypto.randomUUID(),
        label: plan.plan.userIntent.slice(0, 48),
        source: "semantic",
        originalIntent: plan.plan.userIntent,
        command,
        steps: [{ command }],
        projectRoot: session.cwd,
        createdAt: new Date().toISOString(),
      };
      try {
        await workflowAdd({ workflow });
      } catch (e: unknown) {
        onError(`Could not save the workflow: ${errorText(e)}`);
        return;
      }
      addWorkflow(workflow);
      appendAppNote(session.id, `Saved workflow ${escapeForTerminal(workflow.label)}.\r\n`);
    },
    [addWorkflow, appendAppNote, onError, plan, session],
  );

  const handleSaveWorkflowFromHistory = useCallback(
    async (item: HistoryItem) => {
      if (!session) return;
      const command = item.executedCommand ?? item.generatedCommand;
      if (!command) return;

      const workflow: Workflow = {
        id: crypto.randomUUID(),
        label: item.userInput.slice(0, 48),
        source: item.source,
        originalIntent: item.source === "semantic" ? item.userInput : undefined,
        command,
        steps: [{ command }],
        projectRoot: session.cwd,
        createdAt: new Date().toISOString(),
      };

      try {
        await workflowAdd({ workflow });
      } catch (e: unknown) {
        onError(`Could not save the workflow: ${errorText(e)}`);
        return;
      }
      addWorkflow(workflow);
      appendAppNote(session.id, `Saved workflow ${escapeForTerminal(workflow.label)}.\r\n`);
      onCloseHistoryDrawer();
    },
    [addWorkflow, appendAppNote, onCloseHistoryDrawer, onError, session],
  );

  const handleNewWorkflow = useCallback(() => {
    setWorkflowEditorData({
      workflowId: crypto.randomUUID(),
      label: "",
      steps: [""],
      projectRoot: session?.cwd,
      mode: "create",
    });
  }, [session?.cwd]);

  const handleEditWorkflow = useCallback((workflow: Workflow) => {
    const steps =
      workflow.steps && workflow.steps.length > 0
        ? workflow.steps.map((step) => step.command)
        : workflow.command
          ? [workflow.command]
          : [""];
    setWorkflowEditorData({
      workflowId: workflow.id,
      label: workflow.label,
      steps,
      projectRoot: workflow.projectRoot,
      createdAt: workflow.createdAt,
      source: workflow.source,
      originalIntent: workflow.originalIntent,
      mode: "edit",
    });
  }, []);

  const handleSaveSelectedWorkflows = useCallback(
    (items: HistoryItem[]) => {
      const chosen = items.filter((item) => item.executedCommand ?? item.generatedCommand);
      if (chosen.length === 0) return;
      const only = chosen.length === 1 ? chosen[0] : undefined;
      setWorkflowEditorData({
        workflowId: crypto.randomUUID(),
        label: only ? only.userInput.slice(0, 48) : "",
        steps: chosen.map((item) => item.executedCommand ?? item.generatedCommand ?? ""),
        projectRoot: session?.cwd,
        mode: "create",
      });
    },
    [session?.cwd],
  );

  const handleRunWorkflow = useCallback(
    async (workflow: Workflow) => {
      if (!session) return;
      const runSessionId = session.id;
      if (sessionIsRunning(runSessionId) || busySessionsRef.current.has(runSessionId)) {
        onError(busyMessage(runSessionId));
        return;
      }
      if (sessionNotReady(runSessionId)) {
        onError(notReadyMessage(runSessionId));
        return;
      }
      const stepCommands = workflow.steps?.map((s) => s.command) ?? [workflow.command];
      for (const stepCommand of stepCommands) {
        const problem = commandProblem(stepCommand);
        if (problem) {
          onError(`Workflow "${workflow.label}" was not started. ${problem}`);
          return;
        }
      }
      if (workflow.projectRoot && workflow.projectRoot !== session.cwd) {
        const accepted = await askConfirm({
          title: "Run this workflow here?",
          message: `Run "${escapeForTerminal(workflow.label)}" in "${session.label}" (${displayPath(session.cwd)})? It was saved for ${displayPath(workflow.projectRoot)}.\n\n${stepCommands.map(escapeForTerminal).join("\n")}`,
          confirmLabel: "Run workflow",
        });
        if (!accepted) return;
      }

      await withSessionLock(runSessionId, async () => {
        const controller = new AbortController();
        workflowAbortBySessionRef.current.set(runSessionId, controller);
        onCloseWorkflowDrawer();

        const runId = crypto.randomUUID();
        const commands = workflow.steps?.map((s) => s.command) ?? [workflow.command];
        const historySource: "raw" | "semantic" = workflow.source === "semantic" ? "semantic" : "raw";

        const runSteps: WorkflowStepRun[] = commands.map((cmd, i) => ({
          index: i,
          command: cmd,
          label: workflow.steps?.[i]?.label,
          status: "pending" as const,
        }));

        const run: WorkflowRun = {
          id: runId,
          workflowId: workflow.id,
          workflowName: workflow.label,
          startedAt: Date.now(),
          status: "running",
          currentStepIndex: 0,
          steps: runSteps,
        };
        setActiveRun(run);

        try {
          for (let i = 0; i < commands.length; i++) {
            const cmd = commands[i];
            const stepLabel = commands.length > 1 ? ` [${i + 1}/${commands.length}]` : "";

            updateActiveRunStep(i, { status: "running", startedAt: Date.now() });

            const dispatched = await dispatchLockedExecution({
              sessionId: runSessionId,
              command: cmd,
              source: historySource,
              isSessionRunning: sessionIsRunning,
              onBusy: () => {
                updateActiveRunStep(i, { status: "failed", finishedAt: Date.now() });
                for (let j = i + 1; j < commands.length; j++) {
                  updateActiveRunStep(j, { status: "skipped" });
                }
                const latestRun = useWorkflowRunStore.getState().activeRun;
                completeActiveRun("failed");
                if (latestRun) {
                  writeRunSummary(runSessionId, { ...latestRun, finishedAt: Date.now() }, "failed");
                }
                onError(busyMessage(runSessionId));
              },
              prepareHistory: (executionId) => {
                const historyItem: HistoryItem = {
                  id: executionId,
                  sessionId: runSessionId,
                  source: historySource,
                  userInput: `${workflow.label}${stepLabel}`,
                  executedCommand: cmd,
                  status: "planned",
                  createdAt: new Date().toISOString(),
                  cwd: session.cwd,
                  workflowRunId: runId,
                };
                appendHistoryItem(historyItem);
                executionToHistoryRef.current[executionId] = executionId;
                persistInBackground("history append", historyAppend({ item: historyItem }));
                return executionId;
              },
              onRejected: failRejectedExecution,
            });
            if (!dispatched.dispatched) return;

            const { executionId } = dispatched;
            let waited = await waitForStepCompletion(executionId, controller.signal);
            while (
              !waited.ok &&
              waited.reason === "timeout" &&
              execIsBusy(execStateOf(runSessionId))
            ) {
              appendAppNote(
                runSessionId,
                `Step ${i + 1} of ${commands.length} is still running. Choose Stop to end it.`,
              );
              waited = await waitForStepCompletion(executionId, controller.signal);
            }
            if (!waited.ok) {
              updateActiveRunStep(i, {
                status: "failed",
                finishedAt: Date.now(),
                historyItemId: executionId,
              });
              for (let j = i + 1; j < commands.length; j++) {
                updateActiveRunStep(j, { status: "skipped" });
              }
              const latestRun = useWorkflowRunStore.getState().activeRun;
              completeActiveRun("failed");
              if (latestRun) {
                writeRunSummary(runSessionId, { ...latestRun, finishedAt: Date.now() }, "failed");
              }
              clearSessionRunning(runSessionId);
              if (waited.reason === "timeout") {
                onError(
                  "A workflow step never reported a result, but the terminal is idle. The run was stopped; check the terminal output.",
                );
              }
              return;
            }
            const finished = waited.item;
            const stepStatus = finished.status as "success" | "failure" | "interrupted";
            const mappedStatus = stepStatus === "failure" ? "failed" : stepStatus;

            updateActiveRunStep(i, {
              status: mappedStatus,
              finishedAt: Date.now(),
              historyItemId: executionId,
            });

            if (mappedStatus !== "success") {
              for (let j = i + 1; j < commands.length; j++) {
                updateActiveRunStep(j, { status: "skipped" });
              }
              const latestRun = useWorkflowRunStore.getState().activeRun;
              const finalStatus = mappedStatus === "interrupted" ? "interrupted" : "failed";
              completeActiveRun(finalStatus);
              if (latestRun) {
                writeRunSummary(runSessionId, { ...latestRun, finishedAt: Date.now() }, finalStatus);
              }
              return;
            }
          }

          const latestRun = useWorkflowRunStore.getState().activeRun;
          completeActiveRun("success");
          if (latestRun) {
            writeRunSummary(runSessionId, { ...latestRun, finishedAt: Date.now() }, "success");
          }
        } catch (e: unknown) {
          const latestRun = useWorkflowRunStore.getState().activeRun;
          if (latestRun) {
            for (const step of latestRun.steps) {
              if (step.status === "pending" || step.status === "running") {
                updateActiveRunStep(step.index, { status: "skipped" });
              }
            }
          }
          completeActiveRun("failed");
          onError(errorText(e));
        } finally {
          if (workflowAbortBySessionRef.current.get(runSessionId) === controller) {
            workflowAbortBySessionRef.current.delete(runSessionId);
          }
        }
      });
    },
    [
      appendAppNote,
      appendHistoryItem,
      askConfirm,
      busySessionsRef,
      clearSessionRunning,
      completeActiveRun,
      dispatchLockedExecution,
      executionToHistoryRef,
      failRejectedExecution,
      notReadyMessage,
      onCloseWorkflowDrawer,
      onError,
      session,
      sessionIsRunning,
      sessionNotReady,
      setActiveRun,
      updateActiveRunStep,
      withSessionLock,
      writeRunSummary,
    ],
  );

  const handleDeleteWorkflow = useCallback(
    async (workflowId: string) => {
      const workflow = useWorkflowStore.getState().items.find((item) => item.id === workflowId);
      if (!workflow) return;
      const accepted = await askConfirm({
        title: "Delete this workflow?",
        message: `Delete "${workflow.label}"? You can bring it back for 10 seconds.`,
        confirmLabel: "Delete workflow",
      });
      if (!accepted) return;
      removeWorkflow(workflowId);
      armUndo({
        token: `workflow:${workflowId}`,
        message: `Deleted ${workflow.label}.`,
        restore: () => addWorkflow(workflow),
        commit: () => {
          void workflowDelete({ id: workflowId }).catch((e: unknown) => {
            if (isNotFoundError(e)) return;
            addWorkflow(workflow);
            onError(errorText(e));
          });
        },
      });
    },
    [addWorkflow, armUndo, askConfirm, onError, removeWorkflow],
  );

  const handleWorkflowEditorConfirm = useCallback(
    async (label: string, steps: string[]) => {
      if (!workflowEditorData || confirmingRef.current) return;
      confirmingRef.current = true;
      const data = workflowEditorData;
      const existing = useWorkflowStore.getState().items.find((item) => item.id === data.workflowId);

      try {
        const workflow: Workflow = {
          id: data.workflowId,
          label,
          source: data.suggestionId ? "promoted" : (data.source ?? existing?.source ?? "raw"),
          originalIntent: data.originalIntent ?? existing?.originalIntent,
          command: steps.join(" && "),
          steps: steps.map((cmd) => ({ command: cmd })),
          projectRoot: data.projectRoot ?? existing?.projectRoot,
          createdAt: data.createdAt ?? existing?.createdAt ?? new Date().toISOString(),
        };
        await workflowAdd({ workflow });
        addWorkflow(workflow);
        setWorkflowEditorData(null);
        if (session) {
          const verb = data.mode === "edit" ? "Updated workflow" : "Saved workflow";
          appendAppNote(session.id, `${verb} ${escapeForTerminal(workflow.label)}.\r\n`);
        }
        if (!data.suggestionId) {
          onOpenWorkflowDrawer();
          return;
        }

        const suggestionId = data.suggestionId;
        try {
          const res = await memoryAcceptSuggestion({ suggestionId });
          if (res.createdItem) {
            addMemoryItem(res.createdItem);
          }
          setMemorySuggestions((prev) =>
            prev.map((s) =>
              s.id === suggestionId ? { ...s, status: "accepted" as const } : s,
            ),
          );
        } catch (acceptErr: unknown) {
          if (isNotFoundError(acceptErr)) {
            setMemorySuggestions((prev) =>
              prev.map((s) =>
                s.id === suggestionId ? { ...s, status: "accepted" as const } : s,
              ),
            );
          } else {
            onError(
              `Workflow saved, but the suggestion could not be marked accepted: ${errorText(acceptErr)}`,
            );
          }
        }
      } catch (e: unknown) {
        onError(errorText(e));
      } finally {
        confirmingRef.current = false;
      }
    },
    [
      addMemoryItem,
      addWorkflow,
      appendAppNote,
      onError,
      onOpenWorkflowDrawer,
      session,
      setMemorySuggestions,
      workflowEditorData,
    ],
  );

  const handleWorkflowEditorCancel = useCallback(() => {
    setWorkflowEditorData(null);
  }, []);

  return {
    workflowEditorData,
    setWorkflowEditorData,
    abortWorkflowForSession,
    handleSaveWorkflow,
    handleSaveWorkflowFromHistory,
    handleNewWorkflow,
    handleEditWorkflow,
    handleSaveSelectedWorkflows,
    handleRunWorkflow,
    handleDeleteWorkflow,
    handleWorkflowEditorConfirm,
    handleWorkflowEditorCancel,
  };
}
