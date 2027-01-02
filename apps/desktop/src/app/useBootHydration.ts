import { useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { SessionSummary } from "@commandui/domain";
import {
  useHistoryStore,
  useMemoryStore,
  useSessionStore,
  useSettingsStore,
  useWorkflowStore,
} from "@commandui/state";
import {
  memoryList,
  memoryListResolvedSuggestions,
} from "../features/memory/memoryClient";
import {
  historyList,
  settingsGet,
  settingsUpdate,
  workflowList,
} from "../features/persistence/persistenceClient";
import { createSession, listSessions } from "../features/terminal/terminalClient";
import { errorText } from "../lib/commandError";
import { escapeForTerminal } from "../lib/displaySafe";
import { persistInBackground } from "../lib/persistInBackground";

type SessionSummaryWithState = SessionSummary & { execState?: string | null };

export interface UseBootHydrationParams {
  browserPreview: boolean;
  settledSuggestionIdsRef: MutableRefObject<Set<string>>;
  onSeedSessionState: (session: SessionSummaryWithState) => void;
  onAppendAppNote: (sessionId: string, text: string) => void;
  onReconcileSessionStates: () => Promise<void>;
  onGenerateSuggestions: () => Promise<void>;
  onError: (message: string) => void;
}

/**
 * Hydrates desktop state on launch and surfaces non-fatal load failures to both
 * logs and the user instead of dropping them in empty catch blocks.
 */
export function useBootHydration(params: UseBootHydrationParams) {
  const { browserPreview, settledSuggestionIdsRef } = params;
  const callbacksRef = useRef(params);
  callbacksRef.current = params;

  const [bootPhase, setBootPhase] = useState<"booting" | "ready" | "failed">("booting");
  const [bootError, setBootError] = useState<string | null>(null);
  const bootedRef = useRef(false);
  const settingsHydratedRef = useRef(false);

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

  useEffect(() => {
    async function boot() {
      if (bootedRef.current) return;
      bootedRef.current = true;

      const failedSteps: string[] = [];

      async function runOptionalStep<T>(label: string, step: () => Promise<T>): Promise<T | null> {
        try {
          return await step();
        } catch (err: unknown) {
          const msg = errorText(err);
          console.warn(`[AppShell] Startup could not load ${label}:`, msg);
          failedSteps.push(label);
          return null;
        }
      }

      try {
        // Fetch independent boot state in parallel rather than serially.
        const [settingsRes, sessionsRes, histRes, memRes, resolved, wfRes] = await Promise.all([
          runOptionalStep("saved settings", () => settingsGet()),
          runOptionalStep("existing sessions", () => listSessions()),
          runOptionalStep("command history", () => historyList({ limit: 100 })),
          runOptionalStep("saved memory", () => memoryList()),
          runOptionalStep("previous suggestions", () => memoryListResolvedSuggestions()),
          runOptionalStep("saved workflows", () => workflowList()),
        ]);

        // Settings — do not mark hydrated if loading fails, or a later write
        // would overwrite saved preferences with defaults.
        const settingsLoaded = settingsRes !== null;
        if (settingsRes?.settings) {
          const s = settingsRes.settings as Record<string, unknown>;
          if (typeof s.productMode === "string") setProductMode(s.productMode as "classic" | "guided");
          if (typeof s.defaultInputMode === "string") setDefaultInputMode(s.defaultInputMode as "command" | "ask");
          if (typeof s.fontSize === "string" && s.fontSize.trim()) setFontSize(s.fontSize);
          if (typeof s.simplifiedSummaries === "boolean") setSimplifiedSummaries(s.simplifiedSummaries);
          if (typeof s.plannerModel === "string" && s.plannerModel.trim()) setPlannerModel(s.plannerModel);
          if (typeof s.plannerEndpoint === "string" && s.plannerEndpoint.trim()) setPlannerEndpoint(s.plannerEndpoint);
        }

        // Sessions
        const sessionStore = useSessionStore.getState();
        if (sessionsRes?.sessions?.length) {
          sessionStore.setSessions(sessionsRes.sessions);
          sessionStore.setActiveSessionId(sessionsRes.sessions[0].id);
          for (const adopted of sessionsRes.sessions) {
            callbacksRef.current.onSeedSessionState(adopted);
          }
        } else {
          const res = await createSession({ label: "Session 1" });
          sessionStore.addSession(res.session);
          callbacksRef.current.onAppendAppNote(
            res.session.id,
            `Welcome to CommandUI — ${escapeForTerminal(res.session.label)}\r\n`,
          );
          void callbacksRef.current.onReconcileSessionStates();
        }

        // History
        if (histRes?.items?.length) {
          useHistoryStore.getState().loadHistory(histRes.items);
        }

        // Memory
        if (memRes) {
          const memStore = useMemoryStore.getState();
          memStore.setMemoryItems(memRes.items ?? []);
          memStore.setMemorySuggestions(memRes.suggestions ?? []);
          const settled = memRes as typeof memRes & {
            dismissedSuggestionIds?: string[];
            acceptedSuggestionIds?: string[];
          };
          for (const id of [
            ...(settled.dismissedSuggestionIds ?? []),
            ...(settled.acceptedSuggestionIds ?? []),
          ]) {
            settledSuggestionIdsRef.current.add(id);
          }
        }

        // Settled suggestion ids (dedicated command is the source of truth)
        if (resolved) {
          for (const r of resolved.resolved ?? []) {
            settledSuggestionIdsRef.current.add(r.id);
          }
        }

        // Workflows
        if (wfRes) {
          useWorkflowStore.getState().setWorkflows(wfRes.workflows ?? []);
        }

        // Pattern detectors on boot (depends on loaded history & settled suggestions)
        await runOptionalStep("new suggestions", () => callbacksRef.current.onGenerateSuggestions());

        if (settingsLoaded) {
          settingsHydratedRef.current = true;
        }
        setBootPhase("ready");

        if (failedSteps.length > 0) {
          callbacksRef.current.onError(
            `Some startup data could not be loaded (${failedSteps.join(", ")}). CommandUI started with defaults for those items.`,
          );
        }
      } catch (e: unknown) {
        const msg = errorText(e);
        setBootError(msg);
        setBootPhase("failed");
        callbacksRef.current.onError(`CommandUI did not start. ${msg}`);
      }
    }
    void boot();
    // Runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Settings persistence ---
  useEffect(() => {
    if (browserPreview) return;
    if (!settingsHydratedRef.current) return;
    persistInBackground(
      "settings update",
      settingsUpdate({
        settings: {
          productMode,
          fontSize,
          simplifiedSummaries,
          plannerModel,
          plannerEndpoint,
          defaultInputMode,
        },
      }),
    );
  }, [browserPreview, productMode, fontSize, simplifiedSummaries, plannerModel, plannerEndpoint, defaultInputMode]);

  // --- Background persistence failure banner ---
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        what: string;
        message: string;
      };
      callbacksRef.current.onError(
        `CommandUI could not save your latest change: ${detail.message}. Try again. If this keeps happening, the change may be lost when you close the window.`,
      );
    };
    window.addEventListener("commandui:persist-failed", handler);
    return () => window.removeEventListener("commandui:persist-failed", handler);
  }, []);

  return {
    bootPhase,
    bootError,
  };
}
