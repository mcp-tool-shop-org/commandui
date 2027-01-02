import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandPlan, HistoryItem, SessionSummary, Workflow } from "@commandui/domain";
import {
  useExecutionStore,
  useHistoryStore,
  useMemoryStore,
  useWorkflowRunStore,
  useWorkflowStore,
} from "@commandui/state";
import { CommandError } from "../lib/commandError";
import { useWorkflowActions, type UseWorkflowActionsParams } from "./useWorkflowActions";

const mocks = vi.hoisted(() => ({
  memoryAcceptSuggestion: vi.fn(),
  historyAppend: vi.fn(),
  workflowAdd: vi.fn(),
  workflowDelete: vi.fn(),
  waitForTerminalStatus: vi.fn(),
}));

vi.mock("../features/memory/memoryClient", () => ({
  memoryAcceptSuggestion: mocks.memoryAcceptSuggestion,
}));

vi.mock("../features/persistence/persistenceClient", () => ({
  historyAppend: mocks.historyAppend,
  workflowAdd: mocks.workflowAdd,
  workflowDelete: mocks.workflowDelete,
}));

vi.mock("./workflowStepWait", () => ({
  waitForTerminalStatus: mocks.waitForTerminalStatus,
}));

const baseSession: SessionSummary = {
  id: "s1",
  label: "Session 1",
  cwd: "/repo",
  shell: "bash",
  status: "active",
  createdAt: "2027-01-01T00:00:00Z",
  lastActiveAt: "2027-01-01T00:00:00Z",
};

const basePlan: CommandPlan = {
  id: "p1",
  sessionId: "s1",
  source: "semantic",
  userIntent: "Run tests",
  command: "npm test",
  explanation: "Runs tests",
  assumptions: [],
  confidence: 0.9,
  risk: "low",
  destructive: false,
  requiresConfirmation: false,
  touchesFiles: false,
  touchesNetwork: false,
  escalatesPrivileges: false,
  generatedAt: "2027-01-01T00:00:00Z",
  cwd: "/repo",
};

function makeParams(overrides: Partial<UseWorkflowActionsParams> = {}): UseWorkflowActionsParams {
  return {
    session: baseSession,
    plan: { plan: basePlan },
    busySessionsRef: { current: new Set<string>() },
    executionToHistoryRef: { current: {} },
    sessionIsRunning: vi.fn().mockReturnValue(false),
    sessionNotReady: vi.fn().mockReturnValue(false),
    notReadyMessage: vi.fn().mockReturnValue("Session is not ready"),
    clearSessionRunning: vi.fn(),
    withSessionLock: vi.fn(async (_sid, fn) => fn()),
    dispatchLockedExecution: vi.fn(async (p) => {
      const execId = "exec-" + Math.random().toString(36).slice(2, 7);
      const historyId = p.prepareHistory(execId);
      return { dispatched: true as const, executionId: execId, historyId };
    }),
    failRejectedExecution: vi.fn(),
    appendAppNote: vi.fn(),
    askConfirm: vi.fn().mockResolvedValue(true),
    armUndo: vi.fn(),
    onCloseWorkflowDrawer: vi.fn(),
    onCloseHistoryDrawer: vi.fn(),
    onOpenWorkflowDrawer: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
}

describe("useWorkflowActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useHistoryStore.setState({ items: [] });
    useWorkflowStore.setState({ items: [] });
    useWorkflowRunStore.setState({ activeRun: null });
    useMemoryStore.setState({ items: [], suggestions: [] });
    useExecutionStore.setState({ sessionExecStates: { s1: "ready" } });
    mocks.historyAppend.mockResolvedValue({ ok: true });
    mocks.workflowAdd.mockResolvedValue({ ok: true });
    mocks.workflowDelete.mockResolvedValue({ ok: true });
  });

  it("saves workflows from plan, history, selection, new/edit editors, and deletes with undo", async () => {
    const armed: Array<{ restore: () => void; commit: () => void }> = [];
    const params = makeParams({
      armUndo: vi.fn((req) => {
        armed.push(req);
      }),
    });
    const { result } = renderHook(() => useWorkflowActions(params));

    // Save from plan (success + error)
    await act(async () => {
      await result.current.handleSaveWorkflow("npm test");
    });
    expect(useWorkflowStore.getState().items).toHaveLength(1);
    expect(params.appendAppNote).toHaveBeenCalledWith("s1", expect.stringContaining("Saved workflow"));

    mocks.workflowAdd.mockRejectedValueOnce(new Error("save failed"));
    await act(async () => {
      await result.current.handleSaveWorkflow("npm test");
    });
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("save failed"));

    // Save from history (no command no-op, success, error)
    const histItem: HistoryItem = {
      id: "h1",
      sessionId: "s1",
      source: "semantic",
      userInput: "build app",
      executedCommand: "npm run build",
      status: "success",
      createdAt: "2027-01-01T00:00:00Z",
    };
    await act(async () => {
      await result.current.handleSaveWorkflowFromHistory({ ...histItem, executedCommand: undefined });
      await result.current.handleSaveWorkflowFromHistory(histItem);
    });
    expect(params.onCloseHistoryDrawer).toHaveBeenCalledTimes(1);

    mocks.workflowAdd.mockRejectedValueOnce(new Error("hist save err"));
    await act(async () => {
      await result.current.handleSaveWorkflowFromHistory(histItem);
    });
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("hist save err"));

    // New / Edit / SaveSelected / Cancel editor flows
    act(() => result.current.handleNewWorkflow());
    expect(result.current.workflowEditorData?.mode).toBe("create");

    const wf = useWorkflowStore.getState().items[0];
    act(() => result.current.handleEditWorkflow(wf));
    expect(result.current.workflowEditorData?.mode).toBe("edit");

    act(() => result.current.handleEditWorkflow({ ...wf, steps: undefined, command: "" }));
    expect(result.current.workflowEditorData?.steps).toEqual([""]);

    act(() => result.current.handleSaveSelectedWorkflows([histItem]));
    expect(result.current.workflowEditorData?.label).toBe("build app");
    act(() => result.current.handleSaveSelectedWorkflows([]));
    act(() => result.current.handleWorkflowEditorCancel());
    expect(result.current.workflowEditorData).toBeNull();

    // Confirm workflow editor: create normal, create from suggestion (ok, not-found, error), workflowAdd error
    act(() => result.current.handleNewWorkflow());
    await act(async () => {
      await result.current.handleWorkflowEditorConfirm("Custom WF", ["echo 1"]);
    });
    expect(params.onOpenWorkflowDrawer).toHaveBeenCalledTimes(1);

    useMemoryStore.setState({
      suggestions: [
        {
          id: "s-prom",
          scope: "project",
          kind: "workflow_pattern",
          label: "Promoted",
          proposedKey: "Promoted",
          proposedValue: '["echo 1"]',
          confidence: 0.9,
          derivedFromHistoryIds: [],
          status: "pending",
          createdAt: "2027-01-01T00:00:00Z",
        },
      ],
    });
    act(() => {
      result.current.setWorkflowEditorData({
        workflowId: "wf-prom",
        suggestionId: "s-prom",
        label: "Promoted",
        steps: ["echo 1"],
        mode: "create",
      });
    });
    mocks.memoryAcceptSuggestion.mockResolvedValueOnce({ createdItem: { id: "mi-1", scope: "project", kind: "preferred_test_command", key: "k", value: "v", confidence: 1, source: "accepted", createdAt: "2027-01-01T00:00:00Z", updatedAt: "2027-01-01T00:00:00Z" } });
    await act(async () => {
      await result.current.handleWorkflowEditorConfirm("Promoted", ["echo 1"]);
    });
    expect(useMemoryStore.getState().items).toHaveLength(1);

    // Suggestion accept error + not-found
    act(() => {
      result.current.setWorkflowEditorData({
        workflowId: "wf-prom2",
        suggestionId: "s-prom",
        label: "Promoted 2",
        steps: ["echo 2"],
        mode: "edit",
      });
    });
    mocks.memoryAcceptSuggestion.mockRejectedValueOnce(new Error("accept fail"));
    await act(async () => {
      await result.current.handleWorkflowEditorConfirm("Promoted 2", ["echo 2"]);
    });
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("accept fail"));

    act(() => {
      result.current.setWorkflowEditorData({
        workflowId: "wf-prom3",
        suggestionId: "s-prom",
        label: "Promoted 3",
        steps: ["echo 3"],
        mode: "create",
      });
    });
    mocks.memoryAcceptSuggestion.mockRejectedValueOnce(new CommandError("NOT_FOUND", "not found"));
    await act(async () => {
      await result.current.handleWorkflowEditorConfirm("Promoted 3", ["echo 3"]);
    });

    // Delete workflow with undo restore + commit error rollback + not-found swallow
    const targetId = useWorkflowStore.getState().items[0].id;
    await act(async () => {
      await result.current.handleDeleteWorkflow("missing-id");
    });
    vi.mocked(params.askConfirm).mockResolvedValueOnce(false);
    await act(async () => {
      await result.current.handleDeleteWorkflow(targetId);
    });
    vi.mocked(params.askConfirm).mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.handleDeleteWorkflow(targetId);
    });
    expect(armed).toHaveLength(1);
    act(() => armed[0].restore());
    expect(useWorkflowStore.getState().items.some((i) => i.id === targetId)).toBe(true);

    mocks.workflowDelete.mockRejectedValueOnce(new Error("del failed"));
    vi.mocked(params.askConfirm).mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.handleDeleteWorkflow(targetId);
      armed[1].commit();
      await Promise.resolve();
    });
    expect(params.onError).toHaveBeenCalledWith("del failed");

    mocks.workflowDelete.mockRejectedValueOnce(new CommandError("NOT_FOUND", "not found"));
    vi.mocked(params.askConfirm).mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.handleDeleteWorkflow(targetId);
      armed[2].commit();
      await Promise.resolve();
    });
  });

  it("runs multi-step workflows through success, failure, interruption, timeout, busy, invalid, and cross-project gates", async () => {
    const wf: Workflow = {
      id: "wf-run",
      label: "Deploy",
      source: "raw",
      command: "echo 1 && echo 2",
      steps: [{ command: "echo 1" }, { command: "echo 2" }],
      projectRoot: "/repo",
      createdAt: "2027-01-01T00:00:00Z",
    };

    // Guard rails: busy, notReady, bad command, cross-project cancel
    const busyParams = makeParams({ sessionIsRunning: vi.fn().mockReturnValue(true) });
    const { result: rBusy } = renderHook(() => useWorkflowActions(busyParams));
    await act(async () => rBusy.current.handleRunWorkflow(wf));
    expect(busyParams.onError).toHaveBeenCalled();

    const notReadyParams = makeParams({ sessionNotReady: vi.fn().mockReturnValue(true) });
    const { result: rNotReady } = renderHook(() => useWorkflowActions(notReadyParams));
    await act(async () => rNotReady.current.handleRunWorkflow(wf));
    expect(notReadyParams.onError).toHaveBeenCalledWith("Session is not ready");

    const params = makeParams();
    const { result, unmount } = renderHook(() => useWorkflowActions(params));

    // Invalid command (newline control char)
    await act(async () =>
      result.current.handleRunWorkflow({ ...wf, steps: [{ command: "echo hi\necho evil" }] }),
    );
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("was not started"));

    // Cross-project cancel
    vi.mocked(params.askConfirm).mockResolvedValueOnce(false);
    await act(async () => result.current.handleRunWorkflow({ ...wf, projectRoot: "/other" }));
    expect(params.withSessionLock).not.toHaveBeenCalled();

    // Multi-step full success
    mocks.waitForTerminalStatus
      .mockResolvedValueOnce({ ok: true, item: { status: "success" } })
      .mockResolvedValueOnce({ ok: true, item: { status: "success" } });
    await act(async () => result.current.handleRunWorkflow(wf));
    expect(useWorkflowRunStore.getState().activeRun).toBeNull();
    expect(params.appendAppNote).toHaveBeenCalledWith("s1", expect.stringContaining("Finished workflow"));

    // Step 1 fails -> Step 2 skipped + failed summary
    mocks.waitForTerminalStatus.mockResolvedValueOnce({ ok: true, item: { status: "failure" } });
    await act(async () => result.current.handleRunWorkflow(wf));
    expect(params.appendAppNote).toHaveBeenCalledWith("s1", expect.stringContaining("stopped."));

    // Step 1 interrupted -> Step 2 skipped + interrupted summary
    mocks.waitForTerminalStatus.mockResolvedValueOnce({ ok: true, item: { status: "interrupted" } });
    await act(async () => result.current.handleRunWorkflow(wf));
    expect(params.appendAppNote).toHaveBeenCalledWith("s1", expect.stringContaining("was stopped during step"));

    // Timeout while busy retries, then idle timeout fails and clears running
    useExecutionStore.setState({ sessionExecStates: { s1: "running" } });
    mocks.waitForTerminalStatus
      .mockImplementationOnce(async () => {
        useExecutionStore.setState({ sessionExecStates: { s1: "ready" } });
        return { ok: false, reason: "timeout" };
      })
      .mockResolvedValueOnce({ ok: false, reason: "timeout" });
    await act(async () => result.current.handleRunWorkflow(wf));
    expect(params.clearSessionRunning).toHaveBeenCalledWith("s1");
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("never reported a result"));

    // Dispatch rejected exception caught cleanly
    vi.mocked(params.dispatchLockedExecution).mockRejectedValueOnce(new Error("dispatch crash"));
    await act(async () => result.current.handleRunWorkflow(wf));
    expect(params.onError).toHaveBeenCalledWith("dispatch crash");

    // Dispatch onBusy path
    vi.mocked(params.dispatchLockedExecution).mockImplementationOnce(async (p) => {
      p.onBusy();
      return { dispatched: false };
    });
    await act(async () => result.current.handleRunWorkflow(wf));
    expect(useWorkflowRunStore.getState().activeRun).toBeNull();

    act(() => result.current.abortWorkflowForSession("s1"));
    unmount();
  });
});
