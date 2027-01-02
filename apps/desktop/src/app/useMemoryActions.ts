import { useCallback, useRef } from "react";
import type { MemorySuggestion } from "@commandui/domain";
import { runDetectors } from "@commandui/domain";
import {
  useHistoryStore,
  useMemoryStore,
  useSessionStore,
} from "@commandui/state";
import {
  memoryAcceptSuggestion,
  memoryDelete,
  memoryDismissSuggestion,
  memoryStoreSuggestion,
} from "../features/memory/memoryClient";
import { errorText, isNotFoundError } from "../lib/commandError";
import type { ConfirmRequest, UndoRequest } from "./useConfirmAndUndo";
import type { WorkflowEditorState } from "./useWorkflowActions";

export interface UseMemoryActionsParams {
  askConfirm: (choice: Omit<ConfirmRequest, "onConfirm">) => Promise<boolean>;
  armUndo: (next: UndoRequest) => void;
  onOpenWorkflowEditor: (data: WorkflowEditorState) => void;
  onError: (message: string) => void;
}

export function useMemoryActions(params: UseMemoryActionsParams) {
  const { askConfirm, armUndo, onOpenWorkflowEditor, onError } = params;
  const { setMemorySuggestions, addMemoryItem, removeMemoryItem } = useMemoryStore();

  /** Suggestion ids already settled in storage (accepted or dismissed). */
  const settledSuggestionIdsRef = useRef(new Set<string>());

  const handleAcceptSuggestion = useCallback(
    async (suggestionId: string) => {
      const suggestion = useMemoryStore
        .getState()
        .suggestions.find((s) => s.id === suggestionId);

      if (suggestion?.kind === "workflow_pattern") {
        try {
          const parsed: unknown = JSON.parse(suggestion.proposedValue);
          if (!Array.isArray(parsed) || parsed.some((step) => typeof step !== "string")) {
            throw new Error("workflow pattern is not a list of commands");
          }
          const steps = parsed as string[];
          onOpenWorkflowEditor({
            workflowId: crypto.randomUUID(),
            suggestionId,
            label: suggestion.proposedKey,
            steps,
            projectRoot: suggestion.projectRoot,
            mode: "create",
          });
          return;
        } catch (error: unknown) {
          const detail = error instanceof Error ? error.message : "invalid workflow pattern";
          onError(
            `Could not read that workflow pattern (${detail}). Accepting it as a memory item instead.`,
          );
        }
      }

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
      } catch (e: unknown) {
        if (isNotFoundError(e)) {
          setMemorySuggestions((prev) =>
            prev.map((s) =>
              s.id === suggestionId ? { ...s, status: "dismissed" as const } : s,
            ),
          );
          onError(
            "That suggestion was already handled, so nothing new was saved and it was taken off the list.",
          );
          return;
        }
        onError(errorText(e));
      }
    },
    [addMemoryItem, onError, onOpenWorkflowEditor, setMemorySuggestions],
  );

  const handleDismissSuggestion = useCallback(
    async (suggestionId: string) => {
      try {
        await memoryDismissSuggestion({ suggestionId });
      } catch (e: unknown) {
        if (!isNotFoundError(e)) {
          onError(errorText(e));
          return;
        }
      }
      setMemorySuggestions((prev) =>
        prev.map((s) =>
          s.id === suggestionId ? { ...s, status: "dismissed" as const } : s,
        ),
      );
    },
    [onError, setMemorySuggestions],
  );

  const handleDeleteMemory = useCallback(
    async (memoryId: string) => {
      const item = useMemoryStore.getState().items.find((entry) => entry.id === memoryId);
      if (!item) return;
      const accepted = await askConfirm({
        title: "Delete this memory?",
        message: `Delete "${item.key}"? You can bring it back for 10 seconds.`,
        confirmLabel: "Delete memory",
      });
      if (!accepted) return;
      removeMemoryItem(memoryId);
      armUndo({
        token: `memory:${memoryId}`,
        message: `Deleted ${item.key}.`,
        restore: () => addMemoryItem(item),
        commit: () => {
          void memoryDelete({ memoryId }).catch((e: unknown) => {
            if (isNotFoundError(e)) return;
            addMemoryItem(item);
            onError(errorText(e));
          });
        },
      });
    },
    [addMemoryItem, armUndo, askConfirm, onError, removeMemoryItem],
  );

  const generateSuggestions = useCallback(async () => {
    const history = useHistoryStore.getState().items;
    const { items: mem, suggestions: sug } = useMemoryStore.getState();
    const { sessions: liveSessions, activeSessionId: liveActiveId } = useSessionStore.getState();
    const session = liveSessions.find((s) => s.id === liveActiveId);

    const candidates = runDetectors({
      history,
      existingSuggestions: sug,
      existingMemory: mem,
      projectRoot: session?.cwd,
    });

    const stored: MemorySuggestion[] = [];
    for (const candidate of candidates) {
      if (settledSuggestionIdsRef.current.has(candidate.id)) continue;
      try {
        const res = (await memoryStoreSuggestion({ suggestion: candidate })) as {
          ok?: boolean;
          inserted?: boolean;
        };
        if (res?.inserted === false) {
          settledSuggestionIdsRef.current.add(candidate.id);
          continue;
        }
        stored.push(candidate);
      } catch (e: unknown) {
        console.warn("[memory] suggestion store failed:", e instanceof Error ? e.message : e);
      }
    }

    if (stored.length > 0) {
      setMemorySuggestions((prev) => [...prev, ...stored]);
    }
  }, [setMemorySuggestions]);

  return {
    settledSuggestionIdsRef,
    handleAcceptSuggestion,
    handleDismissSuggestion,
    handleDeleteMemory,
    generateSuggestions,
  };
}
