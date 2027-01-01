import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { SessionSummary } from "@commandui/domain";
import type { SessionExecState } from "@commandui/api-contract";
import {
  useExecutionStore,
  useHistoryStore,
  useSessionStore,
} from "@commandui/state";
import { historyUpdate } from "../features/persistence/persistenceClient";
import {
  closeSession,
  createSession,
  interruptTerminal,
  listSessions,
  resyncTerminal,
} from "../features/terminal/terminalClient";
import { errorText, isSessionExitedError } from "../lib/commandError";
import { escapeForTerminal } from "../lib/displaySafe";
import { persistInBackground } from "../lib/persistInBackground";
import { busyMessageFor, execIsBusy, execIsForeground, execOwnsBadge } from "./execState";
import {
  EXEC_STATES,
  SESSION_EXITED_MESSAGE,
  SESSION_NOT_READY_MESSAGE,
  SESSION_WATCH_MS,
  bootStallDue,
  capNotes,
  foregroundStuckDue,
} from "./sessionWatch";
import type { ConfirmRequest } from "./useConfirmAndUndo";

export type SessionSummaryWithState = SessionSummary & { execState?: string | null };
export type SessionBadgeStatus = "idle" | "running" | "success" | "failure";

export function execStateOf(sessionId: string): SessionExecState | undefined {
  return useExecutionStore.getState().sessionExecStates[sessionId];
}

export function busyMessage(sessionId: string): string {
  return busyMessageFor(execStateOf(sessionId));
}

export interface UseSessionLifecycleParams {
  browserPreview: boolean;
  activeSessionId: string | null;
  activeSessionIdRef: MutableRefObject<string | null>;
  inFlightExecRef: MutableRefObject<Set<string>>;
  askConfirm: (choice: Omit<ConfirmRequest, "onConfirm">) => Promise<boolean>;
  onError: (message: string) => void;
  onClearTerminalIoFailure: (sessionId: string) => void;
  onForgetTerminalSession: (sessionId: string) => void;
  onAbortWorkflow: (sessionId: string) => void;
  onClearSessionLock: (sessionId: string) => void;
}

export function useSessionLifecycle(params: UseSessionLifecycleParams) {
  const {
    browserPreview,
    activeSessionId,
    activeSessionIdRef,
    inFlightExecRef,
    askConfirm,
  } = params;
  const callbacksRef = useRef(params);
  callbacksRef.current = params;

  const { sessions, addSession, removeSession, setActiveSessionId } = useSessionStore();
  const { setExecutionStatus, sessionExecStates, setSessionExecState } = useExecutionStore();
  const { updateHistoryItem } = useHistoryStore();

  const [sessionBadge, setSessionBadge] = useState<Record<string, SessionBadgeStatus>>({});
  const [exitedSessions, setExitedSessions] = useState<ReadonlySet<string>>(new Set());
  const [appNotes, setAppNotes] = useState<Record<string, string[]>>({});
  const [stalledBoot, setStalledBoot] = useState<ReadonlySet<string>>(new Set());
  const [stuckForeground, setStuckForeground] = useState<ReadonlySet<string>>(new Set());

  const sessionBadgeRef = useRef<Record<string, SessionBadgeStatus>>({});
  const exitedSessionsRef = useRef(new Set<string>());
  const execSinceRef = useRef<Record<string, { state: SessionExecState; at: number }>>({});
  const stalledBootRef = useRef<ReadonlySet<string>>(new Set());
  const stuckForegroundRef = useRef<ReadonlySet<string>>(new Set());

  stalledBootRef.current = stalledBoot;
  stuckForegroundRef.current = stuckForeground;

  const publishBadge = useCallback(
    (sessionId: string, status: SessionBadgeStatus) => {
      const next = { ...sessionBadgeRef.current, [sessionId]: status };
      sessionBadgeRef.current = next;
      setSessionBadge(next);
      if (sessionId === activeSessionIdRef.current) {
        setExecutionStatus(status);
      }
    },
    [activeSessionIdRef, setExecutionStatus],
  );

  const sessionIsRunning = useCallback(
    (sessionId: string | null | undefined): boolean => {
      if (!sessionId) return false;
      if (inFlightExecRef.current.has(sessionId)) return true;
      if (sessionBadgeRef.current[sessionId] === "running") return true;
      return execIsBusy(execStateOf(sessionId));
    },
    [inFlightExecRef],
  );

  const clearSessionRunning = useCallback(
    (sessionId: string) => {
      publishBadge(sessionId, "idle");
      const exec = useExecutionStore.getState().sessionExecStates[sessionId];
      if (exec === "running" || exec === "interrupting") {
        setSessionExecState(sessionId, "ready");
      }
    },
    [publishBadge, setSessionExecState],
  );

  const sessionNotReady = useCallback((sessionId: string): boolean => {
    if (exitedSessionsRef.current.has(sessionId)) return true;
    const exec = execStateOf(sessionId) ?? "booting";
    return exec === "booting" || exec === "desynced";
  }, []);

  const notReadyMessage = useCallback((sessionId: string): string => {
    return exitedSessionsRef.current.has(sessionId)
      ? SESSION_EXITED_MESSAGE
      : SESSION_NOT_READY_MESSAGE;
  }, []);

  const markSessionExited = useCallback((sessionId: string) => {
    if (exitedSessionsRef.current.has(sessionId)) return;
    const next = new Set(exitedSessionsRef.current);
    next.add(sessionId);
    exitedSessionsRef.current = next;
    setExitedSessions(next);
  }, []);

  const clearAppNotes = useCallback((sessionId: string) => {
    setAppNotes((prev) => {
      if (!(sessionId in prev)) return prev;
      const { [sessionId]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);

  const appendAppNote = useCallback((sessionId: string, text: string) => {
    const line = text.replace(/[\r\n]+$/, "");
    if (line.length === 0) return;
    setAppNotes((prev) => {
      const list = [...(prev[sessionId] ?? []), line];
      return { ...prev, [sessionId]: capNotes(list) };
    });
  }, []);

  const forgetSession = useCallback(
    (sessionId: string) => {
      callbacksRef.current.onForgetTerminalSession(sessionId);
      delete execSinceRef.current[sessionId];
      clearAppNotes(sessionId);
      setStalledBoot((prev) => {
        if (!prev.has(sessionId)) return prev;
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
      setStuckForeground((prev) => {
        if (!prev.has(sessionId)) return prev;
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
      if (!exitedSessionsRef.current.has(sessionId)) return;
      const next = new Set(exitedSessionsRef.current);
      next.delete(sessionId);
      exitedSessionsRef.current = next;
      setExitedSessions(next);
    },
    [clearAppNotes],
  );

  /** Re-read session_list so exited shells surface accurately and refresh failures are never dropped. */
  const refreshSessionStatuses = useCallback(async () => {
    try {
      const res = await listSessions();
      for (const s of res.sessions ?? []) {
        if ((s.status as string) === "exited") markSessionExited(s.id);
      }
    } catch (e: unknown) {
      const msg = errorText(e);
      console.warn("[AppShell] Session status refresh failed:", msg);
      callbacksRef.current.onError(`Could not refresh session status (${msg}).`);
    }
  }, [markSessionExited]);

  const noteExecState = useCallback(
    (sessionId: string, state: SessionExecState) => {
      setSessionExecState(sessionId, state);
      if (
        !execOwnsBadge(state) &&
        sessionBadgeRef.current[sessionId] === "running" &&
        !inFlightExecRef.current.has(sessionId)
      ) {
        publishBadge(sessionId, "idle");
      }
      if (state !== "booting") {
        setStalledBoot((prev) => {
          if (!prev.has(sessionId)) return prev;
          const next = new Set(prev);
          next.delete(sessionId);
          return next;
        });
      }
      if (state === "ready" || state === "running" || state === "userRunning") {
        callbacksRef.current.onClearTerminalIoFailure(sessionId);
      }
      if (state === "desynced") {
        void refreshSessionStatuses();
      }
    },
    [inFlightExecRef, publishBadge, refreshSessionStatuses, setSessionExecState],
  );

  const seedSessionState = useCallback(
    (s: SessionSummaryWithState) => {
      if ((s.status as string) === "exited") {
        markSessionExited(s.id);
        setSessionExecState(s.id, "desynced");
        return;
      }
      const exec = EXEC_STATES.find((e) => e === s.execState);
      if (exec) {
        setSessionExecState(s.id, exec);
        if (execOwnsBadge(exec)) publishBadge(s.id, "running");
      } else if (!browserPreview) {
        setSessionExecState(s.id, "desynced");
      }
    },
    [browserPreview, markSessionExited, publishBadge, setSessionExecState],
  );

  /** Adopt session state from listSessions for sessions still booting or finishing typed commands. */
  const reconcileSessionStates = useCallback(async () => {
    try {
      const res = await listSessions();
      for (const s of res.sessions ?? []) {
        if ((s.status as string) === "exited") {
          markSessionExited(s.id);
          continue;
        }
        const exec = EXEC_STATES.find((e) => e === (s as SessionSummaryWithState).execState);
        const current = execStateOf(s.id);
        if (!exec || exec === "booting") continue;
        if (current === undefined || current === "booting") {
          setSessionExecState(s.id, exec);
          if (execOwnsBadge(exec)) publishBadge(s.id, "running");
        } else if (current === "userRunning" && exec !== "userRunning") {
          noteExecState(s.id, exec);
        }
      }
    } catch (e: unknown) {
      const msg = errorText(e);
      console.warn("[AppShell] Session state refresh failed:", msg);
      callbacksRef.current.onError(
        `CommandUI could not check this session (${msg}). Choose Resync if a session looks stuck.`,
      );
    }
  }, [markSessionExited, noteExecState, publishBadge, setSessionExecState]);

  // --- Note when every session entered its current state ---
  useEffect(() => {
    const since = execSinceRef.current;
    const live = new Set<string>();
    for (const s of sessions) {
      live.add(s.id);
      const state = sessionExecStates[s.id] ?? "booting";
      const known = since[s.id];
      if (known?.state === state) continue;
      since[s.id] = { state, at: Date.now() };
      if (!execIsForeground(state)) {
        setStuckForeground((prev) => {
          if (!prev.has(s.id)) return prev;
          const next = new Set(prev);
          next.delete(s.id);
          return next;
        });
      }
    }
    for (const sid of Object.keys(since)) {
      if (!live.has(sid)) delete since[sid];
    }
  }, [sessions, sessionExecStates]);

  // --- Session stall watcher ---
  useEffect(() => {
    if (browserPreview) return;
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [sid, { state, at }] of Object.entries(execSinceRef.current)) {
        if (exitedSessionsRef.current.has(sid)) continue;
        if (state === "booting" && bootStallDue(now - at, stalledBootRef.current.has(sid))) {
          void reconcileSessionStates().then(() => {
            if ((execStateOf(sid) ?? "booting") !== "booting") return;
            setStalledBoot((prev) => (prev.has(sid) ? prev : new Set(prev).add(sid)));
          });
        } else if (
          execIsForeground(state) &&
          foregroundStuckDue(now - at, stuckForegroundRef.current.has(sid))
        ) {
          setStuckForeground((prev) => (prev.has(sid) ? prev : new Set(prev).add(sid)));
        }
      }
    }, SESSION_WATCH_MS);
    return () => clearInterval(timer);
  }, [browserPreview, reconcileSessionStates]);

  const handleInterrupt = useCallback(async () => {
    const sessionId = useSessionStore.getState().activeSessionId;
    if (!sessionId || !sessionIsRunning(sessionId)) return;
    if (execStateOf(sessionId) === "interrupting") return;
    try {
      await interruptTerminal({ sessionId });
    } catch (e: unknown) {
      const msg = errorText(e);
      if (/no command is currently running/i.test(msg)) return;
      callbacksRef.current.onError(msg);
    }
  }, [sessionIsRunning]);

  const handleResync = useCallback(async () => {
    if (!activeSessionId) return;
    setStalledBoot((prev) => {
      if (!prev.has(activeSessionId)) return prev;
      const next = new Set(prev);
      next.delete(activeSessionId);
      return next;
    });
    const known = execSinceRef.current[activeSessionId];
    if (known) execSinceRef.current[activeSessionId] = { state: known.state, at: Date.now() };
    try {
      await resyncTerminal({ sessionId: activeSessionId });
    } catch (e: unknown) {
      if (isSessionExitedError(e)) {
        markSessionExited(activeSessionId);
        return;
      }
      callbacksRef.current.onError(errorText(e));
    }
  }, [activeSessionId, markSessionExited]);

  const handleCreateSession = useCallback(async () => {
    try {
      const label = `Session ${useSessionStore.getState().sessions.length + 1}`;
      const res = await createSession({ label });
      addSession(res.session);
      setActiveSessionId(res.session.id);
      void reconcileSessionStates();
      appendAppNote(res.session.id, `Opened ${escapeForTerminal(res.session.label)}.\r\n`);
    } catch (e: unknown) {
      callbacksRef.current.onError(errorText(e));
    }
  }, [addSession, appendAppNote, reconcileSessionStates, setActiveSessionId]);

  const handleCloseSession = useCallback(
    async (sessionId: string) => {
      const inFlightRows = sessionIsRunning(sessionId)
        ? useHistoryStore
            .getState()
            .items.filter(
              (h) =>
                h.sessionId === sessionId &&
                h.status === "planned" &&
                h.executedCommand !== undefined,
            )
        : [];
      try {
        await closeSession({ sessionId });
        const finishedAt = new Date().toISOString();
        for (const row of inFlightRows) {
          updateHistoryItem(row.id, { status: "interrupted", finishedAt });
          persistInBackground(
            "history update",
            historyUpdate({ historyId: row.id, status: "interrupted", finishedAt }),
          );
        }
        forgetSession(sessionId);
        callbacksRef.current.onAbortWorkflow(sessionId);
        removeSession(sessionId);
        clearSessionRunning(sessionId);
        callbacksRef.current.onClearSessionLock(sessionId);
      } catch (e: unknown) {
        callbacksRef.current.onError(errorText(e));
      }
    },
    [clearSessionRunning, forgetSession, removeSession, sessionIsRunning, updateHistoryItem],
  );

  const requestCloseSession = useCallback(
    async (sessionId: string) => {
      if (sessionIsRunning(sessionId)) {
        const accepted = await askConfirm({
          title: "Close this session?",
          message: "A command is still running in this session. Close it and stop the command?",
          confirmLabel: "Close session",
        });
        if (!accepted) return;
      }
      void handleCloseSession(sessionId);
    },
    [askConfirm, handleCloseSession, sessionIsRunning],
  );

  return {
    sessionBadge,
    exitedSessions,
    exitedSessionsRef,
    appNotes,
    stalledBoot,
    stuckForeground,
    publishBadge,
    sessionIsRunning,
    clearSessionRunning,
    sessionNotReady,
    notReadyMessage,
    markSessionExited,
    clearAppNotes,
    appendAppNote,
    forgetSession,
    refreshSessionStatuses,
    noteExecState,
    seedSessionState,
    reconcileSessionStates,
    handleInterrupt,
    handleResync,
    handleCreateSession,
    requestCloseSession,
    handleCloseSession,
  };
}
