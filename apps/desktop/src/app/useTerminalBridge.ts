import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject, RefObject } from "react";
import type {
  SessionExecState,
  TerminalExecutionFinishedEvent,
  TerminalExecutionStartedEvent,
} from "@commandui/api-contract";
import { useExecutionStore } from "@commandui/state";
import type { TerminalPaneHandle } from "../components/TerminalPane";
import { resizeTerminal, writeTerminal } from "../features/terminal/terminalClient";
import {
  subscribeToExecStateChanged,
  subscribeToExecutionFinished,
  subscribeToExecutionStarted,
  subscribeToSessionCwdChanged,
  subscribeToSessionReady,
  subscribeToTerminalLines,
} from "../features/terminal/terminalEvents";
import { errorText } from "../lib/commandError";
import { onMockEvent } from "../lib/mockBridge";
import { appendReplayChunk, privateModePrefix, type ReplaySession } from "./terminalReplay";

export interface UseTerminalBridgeParams {
  browserPreview: boolean;
  activeSessionId: string | null;
  activeSessionIdRef: MutableRefObject<string | null>;
  terminalPaneRef: RefObject<TerminalPaneHandle | null>;
  exitedSessionsRef: MutableRefObject<Set<string>>;
  onError: (message: string) => void;
  onClearAppNotes: (sessionId: string) => void;
  onExecutionStarted: (event: TerminalExecutionStartedEvent) => void;
  onExecutionFinished: (event: TerminalExecutionFinishedEvent) => void;
  onExecStateChanged: (sessionId: string, state: SessionExecState) => void;
  onSessionCwdChanged: (sessionId: string, cwd: string) => void;
  onReconcileSessionStates: () => Promise<void>;
}

export function useTerminalBridge(params: UseTerminalBridgeParams) {
  const {
    browserPreview,
    activeSessionId,
    activeSessionIdRef,
    terminalPaneRef,
    exitedSessionsRef,
    onError,
    onClearAppNotes,
  } = params;

  const callbacksRef = useRef(params);
  callbacksRef.current = params;

  // Background buffer for session-switch replay. Kept in refs so PTY chunks
  // do not re-render the shell; xterm keeps the live scrollback.
  const terminalLinesBySessionRef = useRef<Record<string, string[]>>({});
  const executionToHistoryRef = useRef<Record<string, string>>({});
  const outputByExecRef = useRef<Record<string, string>>({});
  const commandByExecRef = useRef<Record<string, string>>({});
  const runningExecBySessionRef = useRef<Record<string, string>>({});
  const terminalIoFailedRef = useRef(new Set<string>());
  const replayCharsRef = useRef<Record<string, number>>({});
  const altScreenRef = useRef<Record<string, boolean>>({});
  const altTailRef = useRef<Record<string, string>>({});
  const privateModesRef = useRef<Record<string, Record<number, boolean>>>({});
  const privateModeTailRef = useRef<Record<string, string>>({});
  /** Per-session tail of the keystroke chain, so writes reach the shell in the order typed. */
  const terminalWriteChainRef = useRef<Record<string, Promise<unknown>>>({});

  const appendTerminalLine = useCallback(
    (sessionId: string, line: string) => {
      const runningExec = runningExecBySessionRef.current[sessionId];
      if (runningExec) {
        const combined = (outputByExecRef.current[runningExec] ?? "") + line;
        // Cap per-execution buffered output (512 KiB tail) so verbose commands
        // cannot grow heap memory without bound on the UI thread.
        const MAX_EXEC_OUTPUT_CHARS = 512 * 1024;
        outputByExecRef.current[runningExec] =
          combined.length > MAX_EXEC_OUTPUT_CHARS
            ? combined.slice(combined.length - MAX_EXEC_OUTPUT_CHARS)
            : combined;
      }
      const buffers = terminalLinesBySessionRef.current;
      const current: ReplaySession = {
        buffer: buffers[sessionId] ?? [],
        chars: replayCharsRef.current[sessionId] ?? 0,
        altScreen: altScreenRef.current[sessionId] ?? false,
        altTail: altTailRef.current[sessionId] ?? "",
        privateModes: privateModesRef.current[sessionId] ?? {},
        privateModeTail: privateModeTailRef.current[sessionId] ?? "",
      };
      const next = appendReplayChunk(current, line);
      buffers[sessionId] = next.buffer;
      replayCharsRef.current[sessionId] = next.chars;
      altScreenRef.current[sessionId] = next.altScreen;
      altTailRef.current[sessionId] = next.altTail;
      privateModesRef.current[sessionId] = next.privateModes;
      privateModeTailRef.current[sessionId] = next.privateModeTail;

      if (sessionId === activeSessionIdRef.current) {
        terminalPaneRef.current?.write(line);
      }
    },
    [activeSessionIdRef, terminalPaneRef],
  );

  const clearTerminalView = useCallback(() => {
    const sid = activeSessionIdRef.current;
    if (sid) {
      delete terminalLinesBySessionRef.current[sid];
      delete replayCharsRef.current[sid];
      delete altScreenRef.current[sid];
      delete altTailRef.current[sid];
      onClearAppNotes(sid);
    }
    terminalPaneRef.current?.clear();
  }, [activeSessionIdRef, onClearAppNotes, terminalPaneRef]);

  const forgetTerminalSession = useCallback((sessionId: string) => {
    terminalIoFailedRef.current.delete(sessionId);
    delete terminalLinesBySessionRef.current[sessionId];
    delete replayCharsRef.current[sessionId];
    delete altScreenRef.current[sessionId];
    delete altTailRef.current[sessionId];
    delete privateModesRef.current[sessionId];
    delete privateModeTailRef.current[sessionId];
    delete terminalWriteChainRef.current[sessionId];
  }, []);

  const clearTerminalIoFailure = useCallback((sessionId: string) => {
    terminalIoFailedRef.current.delete(sessionId);
  }, []);

  // A dead or not-ready session rejects every write and resize. Log once per
  // session and surface a single banner instead of one unhandled rejection per keystroke.
  const reportTerminalIoFailure = useCallback(
    (sessionId: string, write: Promise<unknown>, kind: "write" | "resize") => {
      write.then(
        () => {
          if (kind === "write") terminalIoFailedRef.current.delete(sessionId);
        },
        (e: unknown) => {
          const msg = errorText(e);
          if (kind === "resize") {
            console.warn("[terminal] resize failed:", msg);
            return;
          }
          if (terminalIoFailedRef.current.has(sessionId)) return;
          terminalIoFailedRef.current.add(sessionId);
          console.warn("[terminal] write failed:", msg);
          if (exitedSessionsRef.current.has(sessionId)) return;
          onError(`This terminal session has ended or is not accepting input (${msg}).`);
        },
      );
    },
    [exitedSessionsRef, onError],
  );

  const handleTerminalData = useCallback(
    (data: string) => {
      if (!activeSessionId) return;
      const chain = terminalWriteChainRef.current;
      const send = (chain[activeSessionId] ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => writeTerminal({ sessionId: activeSessionId, data }));
      chain[activeSessionId] = send;
      reportTerminalIoFailure(activeSessionId, send, "write");
    },
    [activeSessionId, reportTerminalIoFailure],
  );

  const handleTerminalResize = useCallback(
    (cols: number, rows: number) => {
      if (!activeSessionId) return;
      reportTerminalIoFailure(
        activeSessionId,
        resizeTerminal({ sessionId: activeSessionId, cols, rows }),
        "resize",
      );
    },
    [activeSessionId, reportTerminalIoFailure],
  );

  // --- Terminal event subscriptions ---
  useEffect(() => {
    let disposed = false;
    const pending: Array<Promise<() => void>> = [];

    const remember = (subscription: Promise<() => void>) => {
      const tracked = subscription.then(
        (unlisten) => {
          if (disposed) {
            unlisten();
            return () => {};
          }
          return unlisten;
        },
        () => () => {},
      );
      pending.push(tracked);
    };

    if (browserPreview) {
      const unlisteners = [
        onMockEvent<{ sessionId: string; executionId?: string; text: string }>(
          "terminal:line",
          (event) => appendTerminalLine(event.sessionId, event.text),
        ),
        onMockEvent<TerminalExecutionStartedEvent>(
          "terminal:execution_started",
          (event) => callbacksRef.current.onExecutionStarted(event),
        ),
        onMockEvent<TerminalExecutionFinishedEvent>(
          "terminal:execution_finished",
          (event) => callbacksRef.current.onExecutionFinished(event),
        ),
        onMockEvent<{ sessionId: string; cwd: string }>(
          "session:ready",
          (event) => {
            callbacksRef.current.onExecStateChanged(event.sessionId, "ready");
          },
        ),
        onMockEvent<{ sessionId: string; execState: SessionExecState }>(
          "session:exec_state_changed",
          (event) => {
            callbacksRef.current.onExecStateChanged(event.sessionId, event.execState);
          },
        ),
      ];
      return () => {
        disposed = true;
        for (const unlisten of unlisteners) unlisten();
      };
    }

    remember(
      subscribeToTerminalLines((event) => {
        appendTerminalLine(event.sessionId, event.text);
      }),
    );
    remember(
      subscribeToExecutionStarted((event) => {
        callbacksRef.current.onExecutionStarted(event);
      }),
    );
    remember(
      subscribeToExecutionFinished((event) => {
        callbacksRef.current.onExecutionFinished(event);
      }),
    );
    remember(
      subscribeToSessionCwdChanged((event) => {
        callbacksRef.current.onSessionCwdChanged(event.sessionId, event.cwd);
      }),
    );
    remember(
      subscribeToSessionReady((event) => {
        callbacksRef.current.onExecStateChanged(event.sessionId, "ready");
      }),
    );
    remember(
      subscribeToExecStateChanged((event) => {
        callbacksRef.current.onExecStateChanged(event.sessionId, event.execState);
      }),
    );

    void Promise.all(pending)
      .then(() => {
        if (!disposed) void callbacksRef.current.onReconcileSessionStates();
      })
      .catch((e: unknown) => {
        const msg = errorText(e);
        console.error("[AppShell] Listener setup failed:", msg);
        callbacksRef.current.onError(
          `CommandUI could not finish starting. ${msg} Some parts may not work until you close the window and open CommandUI again.`,
        );
      });

    return () => {
      disposed = true;
      for (const subscription of pending) {
        void subscription
          .then((unlisten) => {
            unlisten();
          })
          .catch((e: unknown) => {
            const msg = errorText(e);
            console.warn("[AppShell] Unsubscribe failed:", msg);
          });
      }
    };
    // Subscriptions live for the whole shell; callbacksRef keeps handlers fresh without re-subscribing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Replay buffer on session switch ---
  useEffect(() => {
    if (!activeSessionId) return;
    const pane = terminalPaneRef.current;
    if (!pane) return;

    const stored = terminalLinesBySessionRef.current[activeSessionId] ?? [];
    const modes = privateModePrefix(privateModesRef.current[activeSessionId]);
    pane.replay(modes ? [modes, ...stored] : stored);
    if (useExecutionStore.getState().sessionExecStates[activeSessionId] === "userRunning") {
      void callbacksRef.current.onReconcileSessionStates();
    }
  }, [activeSessionId, terminalPaneRef]);

  return {
    executionToHistoryRef,
    outputByExecRef,
    commandByExecRef,
    runningExecBySessionRef,
    appendTerminalLine,
    clearTerminalView,
    forgetTerminalSession,
    clearTerminalIoFailure,
    handleTerminalData,
    handleTerminalResize,
  };
}
