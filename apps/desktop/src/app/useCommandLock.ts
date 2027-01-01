import { useCallback, useRef, useState } from "react";
import { executeCommand } from "../features/terminal/terminalClient";

export interface DispatchLockedExecutionParams {
  sessionId: string;
  command: string;
  source: "raw" | "semantic";
  linkedPlanId?: string;
  executionId?: string;
  isSessionRunning: (sessionId: string) => boolean;
  onBusy: () => void;
  prepareHistory: (executionId: string) => string;
  onRejected: (historyId: string, err: unknown) => void;
}

export type DispatchLockedExecutionResult =
  | { dispatched: false }
  | { dispatched: true; executionId: string; historyId: string };

/**
 * Owns per-session command locking and in-flight execution tracking so every
 * command entrypoint (raw submit, plan approval, history rerun, workflow step)
 * shares one atomic lock and rejection lifecycle.
 */
export function useCommandLock() {
  const [busySessions, setBusySessions] = useState<ReadonlySet<string>>(new Set());
  const busySessionsRef = useRef(new Set<string>());
  const inFlightExecRef = useRef(new Set<string>());

  const lockSession = useCallback((sessionId: string) => {
    const next = new Set(busySessionsRef.current);
    next.add(sessionId);
    busySessionsRef.current = next;
    setBusySessions(next);
  }, []);

  const unlockSession = useCallback((sessionId: string) => {
    if (!busySessionsRef.current.has(sessionId)) return;
    const next = new Set(busySessionsRef.current);
    next.delete(sessionId);
    busySessionsRef.current = next;
    setBusySessions(next);
  }, []);

  const clearSessionLock = useCallback(
    (sessionId: string) => {
      inFlightExecRef.current.delete(sessionId);
      unlockSession(sessionId);
    },
    [unlockSession],
  );

  const withSessionLock = useCallback(
    async <T,>(sessionId: string, fn: () => Promise<T>): Promise<T> => {
      lockSession(sessionId);
      try {
        return await fn();
      } finally {
        unlockSession(sessionId);
      }
    },
    [lockSession, unlockSession],
  );

  const dispatchLockedExecution = useCallback(
    async (params: DispatchLockedExecutionParams): Promise<DispatchLockedExecutionResult> => {
      const {
        sessionId,
        command,
        source,
        linkedPlanId,
        isSessionRunning,
        onBusy,
        prepareHistory,
        onRejected,
      } = params;

      if (isSessionRunning(sessionId)) {
        onBusy();
        return { dispatched: false };
      }

      const executionId = params.executionId ?? crypto.randomUUID();
      inFlightExecRef.current.add(sessionId);
      let historyId: string | null = null;

      try {
        historyId = prepareHistory(executionId);
        await executeCommand({
          executionId,
          sessionId,
          command,
          source,
          linkedPlanId,
        });
        return { dispatched: true, executionId, historyId };
      } catch (err) {
        if (historyId !== null) {
          onRejected(historyId, err);
        }
        throw err;
      } finally {
        inFlightExecRef.current.delete(sessionId);
      }
    },
    [],
  );

  return {
    busySessions,
    busySessionsRef,
    inFlightExecRef,
    lockSession,
    unlockSession,
    clearSessionLock,
    withSessionLock,
    dispatchLockedExecution,
  };
}
