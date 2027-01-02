import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryItem, MemorySuggestion } from "@commandui/domain";
import {
  useHistoryStore,
  useMemoryStore,
  useSessionStore,
} from "@commandui/state";
import { CommandError } from "../lib/commandError";
import { useMemoryActions } from "./useMemoryActions";

const mocks = vi.hoisted(() => ({
  memoryAcceptSuggestion: vi.fn(),
  memoryDelete: vi.fn(),
  memoryDismissSuggestion: vi.fn(),
  memoryStoreSuggestion: vi.fn(),
  runDetectors: vi.fn(),
}));

vi.mock("../features/memory/memoryClient", () => ({
  memoryAcceptSuggestion: mocks.memoryAcceptSuggestion,
  memoryDelete: mocks.memoryDelete,
  memoryDismissSuggestion: mocks.memoryDismissSuggestion,
  memoryStoreSuggestion: mocks.memoryStoreSuggestion,
}));

vi.mock("@commandui/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@commandui/domain")>();
  return {
    ...actual,
    runDetectors: mocks.runDetectors,
  };
});

function makeSuggestion(overrides: Partial<MemorySuggestion> = {}): MemorySuggestion {
  return {
    id: "sug-1",
    scope: "project",
    kind: "preferred_test_command",
    label: "Test command",
    proposedKey: "test-cmd",
    proposedValue: "npm test",
    confidence: 0.9,
    derivedFromHistoryIds: [],
    status: "pending",
    createdAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeItem(overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: "mem-1",
    scope: "project",
    kind: "preferred_test_command",
    key: "test-cmd",
    value: "npm test",
    confidence: 0.9,
    source: "accepted",
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("useMemoryActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useMemoryStore.setState({ items: [], suggestions: [] });
    useHistoryStore.setState({ items: [] });
    useSessionStore.setState({ sessions: [], activeSessionId: null });
  });

  it("handles workflow_pattern suggestions (valid + invalid JSON) and regular accept paths", async () => {
    const onOpenWorkflowEditor = vi.fn();
    const onError = vi.fn();
    const askConfirm = vi.fn();
    const armUndo = vi.fn();

    useMemoryStore.setState({
      suggestions: [
        makeSuggestion({
          id: "wf-ok",
          kind: "workflow_pattern",
          proposedKey: "Build & Test",
          proposedValue: JSON.stringify(["npm run build", "npm test"]),
          projectRoot: "/repo",
        }),
        makeSuggestion({
          id: "wf-bad",
          kind: "workflow_pattern",
          proposedKey: "Broken",
          proposedValue: "{not-json",
        }),
        makeSuggestion({
          id: "wf-nonstring",
          kind: "workflow_pattern",
          proposedKey: "Bad types",
          proposedValue: JSON.stringify([123]),
        }),
        makeSuggestion({ id: "sug-notfound" }),
        makeSuggestion({ id: "sug-fail" }),
      ],
    });

    const { result } = renderHook(() =>
      useMemoryActions({ askConfirm, armUndo, onOpenWorkflowEditor, onError }),
    );

    // Valid workflow pattern opens the workflow editor
    await act(async () => {
      await result.current.handleAcceptSuggestion("wf-ok");
    });
    expect(onOpenWorkflowEditor).toHaveBeenCalledWith(
      expect.objectContaining({
        suggestionId: "wf-ok",
        label: "Build & Test",
        steps: ["npm run build", "npm test"],
        projectRoot: "/repo",
        mode: "create",
      }),
    );
    expect(mocks.memoryAcceptSuggestion).not.toHaveBeenCalled();

    // Malformed JSON falls back to memoryAcceptSuggestion and reports error
    const created = makeItem({ id: "mem-created" });
    mocks.memoryAcceptSuggestion.mockResolvedValueOnce({ createdItem: created });
    await act(async () => {
      await result.current.handleAcceptSuggestion("wf-bad");
    });
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("Could not read that workflow pattern"));
    expect(useMemoryStore.getState().items).toContainEqual(created);
    expect(useMemoryStore.getState().suggestions.find((s) => s.id === "wf-bad")?.status).toBe("accepted");

    // Non-string array triggers invalid workflow pattern fallback
    mocks.memoryAcceptSuggestion.mockResolvedValueOnce({ createdItem: null });
    await act(async () => {
      await result.current.handleAcceptSuggestion("wf-nonstring");
    });
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("not a list of commands"));

    // Not-found error marks dismissed and informs user
    mocks.memoryAcceptSuggestion.mockRejectedValueOnce(new CommandError("NOT_FOUND", "already gone"));
    await act(async () => {
      await result.current.handleAcceptSuggestion("sug-notfound");
    });
    expect(useMemoryStore.getState().suggestions.find((s) => s.id === "sug-notfound")?.status).toBe("dismissed");
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("already handled"));

    // Generic error surfaces message
    mocks.memoryAcceptSuggestion.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => {
      await result.current.handleAcceptSuggestion("sug-fail");
    });
    expect(onError).toHaveBeenCalledWith("disk full");
  });

  it("handles dismissing suggestions across success, not-found, and error cases", async () => {
    const onError = vi.fn();
    useMemoryStore.setState({
      suggestions: [
        makeSuggestion({ id: "d-ok", proposedKey: "k-ok" }),
        makeSuggestion({ id: "d-nf", proposedKey: "k-nf" }),
        makeSuggestion({ id: "d-err", proposedKey: "k-err" }),
      ],
    });
    const { result } = renderHook(() =>
      useMemoryActions({
        askConfirm: vi.fn(),
        armUndo: vi.fn(),
        onOpenWorkflowEditor: vi.fn(),
        onError,
      }),
    );

    mocks.memoryDismissSuggestion.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      await result.current.handleDismissSuggestion("d-ok");
    });
    expect(useMemoryStore.getState().suggestions.find((s) => s.id === "d-ok")?.status).toBe("dismissed");

    mocks.memoryDismissSuggestion.mockRejectedValueOnce(new CommandError("NOT_FOUND", "not found"));
    await act(async () => {
      await result.current.handleDismissSuggestion("d-nf");
    });
    expect(useMemoryStore.getState().suggestions.find((s) => s.id === "d-nf")?.status).toBe("dismissed");

    mocks.memoryDismissSuggestion.mockRejectedValueOnce(new Error("db locked"));
    await act(async () => {
      await result.current.handleDismissSuggestion("d-err");
    });
    expect(useMemoryStore.getState().suggestions.find((s) => s.id === "d-err")?.status).toBe("pending");
    expect(onError).toHaveBeenCalledWith("db locked");
  });

  it("handles delete memory confirmation, undo restore, commit rollback, and not-found swallow", async () => {
    const onError = vi.fn();
    const askConfirm = vi.fn();
    const armed: Array<{ restore: () => void; commit: () => void }> = [];
    const armUndo = vi.fn((req) => {
      armed.push(req);
    });
    const item = makeItem({ id: "m1", key: "preferred-shell" });
    useMemoryStore.setState({ items: [item] });

    const { result } = renderHook(() =>
      useMemoryActions({ askConfirm, armUndo, onOpenWorkflowEditor: vi.fn(), onError }),
    );

    // Missing id is a no-op
    await act(async () => {
      await result.current.handleDeleteMemory("missing");
    });
    expect(askConfirm).not.toHaveBeenCalled();

    // Cancelled confirmation keeps item
    askConfirm.mockResolvedValueOnce(false);
    await act(async () => {
      await result.current.handleDeleteMemory("m1");
    });
    expect(useMemoryStore.getState().items).toHaveLength(1);

    // Accepted confirmation removes item and arms undo
    askConfirm.mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.handleDeleteMemory("m1");
    });
    expect(useMemoryStore.getState().items).toHaveLength(0);
    expect(armed).toHaveLength(1);

    // Restore brings it back
    act(() => {
      armed[0].restore();
    });
    expect(useMemoryStore.getState().items).toHaveLength(1);

    // Commit failure re-adds item and reports error
    mocks.memoryDelete.mockRejectedValueOnce(new Error("delete blocked"));
    askConfirm.mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.handleDeleteMemory("m1");
      armed[1].commit();
      await Promise.resolve();
    });
    expect(useMemoryStore.getState().items).toHaveLength(1);
    expect(onError).toHaveBeenCalledWith("delete blocked");

    // Not-found on commit does not re-add or error
    onError.mockClear();
    mocks.memoryDelete.mockRejectedValueOnce(new CommandError("NOT_FOUND", "not found"));
    askConfirm.mockResolvedValueOnce(true);
    await act(async () => {
      await result.current.handleDeleteMemory("m1");
      armed[2].commit();
      await Promise.resolve();
    });
    expect(useMemoryStore.getState().items).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it("generates suggestions, remembers settled ids, and warns on store failures", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    useSessionStore.setState({
      sessions: [{ id: "s1", label: "S1", cwd: "/repo", shell: "bash", status: "active", createdAt: "2027-01-01T00:00:00Z", lastActiveAt: "2027-01-01T00:00:00Z" }],
      activeSessionId: "s1",
    });
    const c1 = makeSuggestion({ id: "c1" });
    const c2 = makeSuggestion({ id: "c2" });
    const c3 = makeSuggestion({ id: "c3" });
    mocks.runDetectors.mockReturnValue([c1, c2, c3]);
    mocks.memoryStoreSuggestion
      .mockResolvedValueOnce({ ok: true, inserted: true })
      .mockResolvedValueOnce({ ok: true, inserted: false })
      .mockRejectedValueOnce(new Error("store down"));

    const { result } = renderHook(() =>
      useMemoryActions({
        askConfirm: vi.fn(),
        armUndo: vi.fn(),
        onOpenWorkflowEditor: vi.fn(),
        onError: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.generateSuggestions();
    });
    expect(useMemoryStore.getState().suggestions).toEqual([c1]);
    expect(result.current.settledSuggestionIdsRef.current.has("c2")).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith("[memory] suggestion store failed:", "store down");

    // Subsequent call skips c2 because it is settled
    mocks.memoryStoreSuggestion.mockClear();
    mocks.runDetectors.mockReturnValue([c2]);
    await act(async () => {
      await result.current.generateSuggestions();
    });
    expect(mocks.memoryStoreSuggestion).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
