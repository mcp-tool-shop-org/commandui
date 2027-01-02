import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useHistoryStore,
  useMemoryStore,
  useSessionStore,
  useSettingsStore,
  useWorkflowStore,
} from "@commandui/state";
import { useBootHydration, type UseBootHydrationParams } from "./useBootHydration";

const mocks = vi.hoisted(() => ({
  settingsGet: vi.fn(),
  settingsUpdate: vi.fn(),
  listSessions: vi.fn(),
  createSession: vi.fn(),
  historyList: vi.fn(),
  memoryList: vi.fn(),
  memoryListResolvedSuggestions: vi.fn(),
  workflowList: vi.fn(),
}));

vi.mock("../features/persistence/persistenceClient", () => ({
  settingsGet: mocks.settingsGet,
  settingsUpdate: mocks.settingsUpdate,
  historyList: mocks.historyList,
  workflowList: mocks.workflowList,
}));

vi.mock("../features/terminal/terminalClient", () => ({
  listSessions: mocks.listSessions,
  createSession: mocks.createSession,
}));

vi.mock("../features/memory/memoryClient", () => ({
  memoryList: mocks.memoryList,
  memoryListResolvedSuggestions: mocks.memoryListResolvedSuggestions,
}));

function makeParams(overrides: Partial<UseBootHydrationParams> = {}): UseBootHydrationParams {
  return {
    browserPreview: false,
    settledSuggestionIdsRef: { current: new Set<string>() },
    onSeedSessionState: vi.fn(),
    onAppendAppNote: vi.fn(),
    onReconcileSessionStates: vi.fn().mockResolvedValue(undefined),
    onGenerateSuggestions: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
    ...overrides,
  };
}

describe("useBootHydration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ sessions: [], activeSessionId: null });
    useHistoryStore.setState({ items: [] });
    useMemoryStore.setState({ items: [], suggestions: [] });
    useWorkflowStore.setState({ items: [] });
    useSettingsStore.setState({
      productMode: "classic",
      fontSize: "md",
      simplifiedSummaries: false,
      plannerModel: "",
      plannerEndpoint: "",
      defaultInputMode: "command",
    });
    mocks.settingsUpdate.mockResolvedValue({ ok: true });
  });

  it("hydrates settings, adopts existing sessions, loads stores, persists settings changes, and listens for persist-failed events", async () => {
    mocks.settingsGet.mockResolvedValue({
      settings: {
        productMode: "guided",
        defaultInputMode: "ask",
        fontSize: "lg",
        simplifiedSummaries: true,
        plannerModel: "llama3",
        plannerEndpoint: "http://127.0.0.1:11434",
      },
    });
    const adopted = { id: "s-existing", label: "Existing", cwd: "/work", status: "active" as const };
    mocks.listSessions.mockResolvedValue({ sessions: [adopted] });
    mocks.historyList.mockResolvedValue({
      items: [{ id: "h1", sessionId: "s-existing", source: "raw", userInput: "ls", status: "success", createdAt: "2027-01-01T00:00:00Z" }],
    });
    mocks.memoryList.mockResolvedValue({
      items: [{ id: "m1", kind: "fact", key: "k", value: "v", confidence: 1, source: "confirmed", createdAt: "2027-01-01T00:00:00Z", updatedAt: "2027-01-01T00:00:00Z" }],
      suggestions: [],
      dismissedSuggestionIds: ["d1"],
      acceptedSuggestionIds: ["a1"],
    });
    mocks.memoryListResolvedSuggestions.mockResolvedValue({ resolved: [{ id: "r1" }] });
    mocks.workflowList.mockResolvedValue({
      workflows: [{ id: "w1", label: "Build", source: "raw", command: "npm run build", createdAt: "2027-01-01T00:00:00Z" }],
    });

    const params = makeParams();
    const { result } = renderHook(() => useBootHydration(params));

    await waitFor(() => expect(result.current.bootPhase).toBe("ready"));
    expect(useSettingsStore.getState().productMode).toBe("guided");
    expect(useSettingsStore.getState().defaultInputMode).toBe("ask");
    expect(useSettingsStore.getState().fontSize).toBe("lg");
    expect(useSettingsStore.getState().simplifiedSummaries).toBe(true);
    expect(useSettingsStore.getState().plannerModel).toBe("llama3");
    expect(useSettingsStore.getState().plannerEndpoint).toBe("http://127.0.0.1:11434");
    expect(useSessionStore.getState().activeSessionId).toBe("s-existing");
    expect(params.onSeedSessionState).toHaveBeenCalledWith(adopted);
    expect(useHistoryStore.getState().items).toHaveLength(1);
    expect(useMemoryStore.getState().items).toHaveLength(1);
    expect(useWorkflowStore.getState().items).toHaveLength(1);
    expect(params.settledSuggestionIdsRef.current.has("d1")).toBe(true);
    expect(params.settledSuggestionIdsRef.current.has("a1")).toBe(true);
    expect(params.settledSuggestionIdsRef.current.has("r1")).toBe(true);
    expect(params.onError).not.toHaveBeenCalled();

    // Subsequent settings change persists via settingsUpdate
    act(() => {
      useSettingsStore.getState().setFontSize("xl");
    });
    await waitFor(() => expect(mocks.settingsUpdate).toHaveBeenCalled());

    // Persistence failure event surfaces a clear user error
    act(() => {
      window.dispatchEvent(
        new CustomEvent("commandui:persist-failed", {
          detail: { what: "settings update", message: "disk full" },
        }),
      );
    });
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });

  it("creates Session 1 when none exist, warns on optional load failures, and fails cleanly when createSession throws", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.settingsGet.mockRejectedValue(new Error("settings offline"));
    mocks.listSessions.mockResolvedValue({ sessions: [] });
    mocks.createSession.mockResolvedValue({
      session: { id: "s1", label: "Session 1", cwd: "/home", status: "active" },
    });
    mocks.historyList.mockRejectedValue(new Error("history offline"));
    mocks.memoryList.mockResolvedValue({ items: [], suggestions: [] });
    mocks.memoryListResolvedSuggestions.mockResolvedValue({ resolved: [] });
    mocks.workflowList.mockResolvedValue({ workflows: [] });

    const params = makeParams();
    const { result } = renderHook(() => useBootHydration(params));

    await waitFor(() => expect(result.current.bootPhase).toBe("ready"));
    expect(params.onAppendAppNote).toHaveBeenCalledWith("s1", expect.stringContaining("Welcome to CommandUI"));
    expect(params.onReconcileSessionStates).toHaveBeenCalled();
    expect(params.onError).toHaveBeenCalledWith(expect.stringContaining("saved settings, command history"));
    expect(warnSpy).toHaveBeenCalled();

    // Fatal createSession error enters failed boot phase
    mocks.createSession.mockRejectedValueOnce(new Error("pty spawn failed"));
    const params2 = makeParams({ browserPreview: true });
    const { result: res2 } = renderHook(() => useBootHydration(params2));
    await waitFor(() => expect(res2.current.bootPhase).toBe("failed"));
    expect(res2.current.bootError).toBe("pty spawn failed");
    expect(params2.onError).toHaveBeenCalledWith(expect.stringContaining("pty spawn failed"));
    warnSpy.mockRestore();
  });
});
