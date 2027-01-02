import { useCallback, useEffect, useRef, useState } from "react";

/** How long a delete can be undone, in milliseconds. */
const UNDO_MS = 10_000;

export type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
};

export type UndoRequest = {
  token: string;
  message: string;
  restore: () => void;
  commit: () => void;
};

export function useConfirmAndUndo() {
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmRequest | null>(null);
  const confirmResolveRef = useRef<((accepted: boolean) => void) | null>(null);
  const pendingUndoRef = useRef<UndoRequest | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const [undoMessage, setUndoMessage] = useState<string | null>(null);
  const [undoPaused, setUndoPaused] = useState(false);

  const cancelConfirm = useCallback(() => {
    const resolve = confirmResolveRef.current;
    confirmResolveRef.current = null;
    setPendingConfirm(null);
    resolve?.(false);
  }, []);

  const askConfirm = useCallback(
    (choice: Omit<ConfirmRequest, "onConfirm">): Promise<boolean> => {
      cancelConfirm();
      return new Promise((resolve) => {
        confirmResolveRef.current = resolve;
        setPendingConfirm({
          ...choice,
          onConfirm: () => {
            confirmResolveRef.current = null;
            setPendingConfirm(null);
            resolve(true);
          },
        });
      });
    },
    [cancelConfirm],
  );

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const armUndo = useCallback(
    (next: UndoRequest) => {
      const previous = pendingUndoRef.current;
      if (previous && previous.token !== next.token) previous.commit();
      pendingUndoRef.current = next;
      setUndoMessage(next.message);
      setUndoPaused(false);
      clearUndoTimer();
      undoTimerRef.current = window.setTimeout(() => {
        if (pendingUndoRef.current?.token !== next.token) return;
        pendingUndoRef.current = null;
        undoTimerRef.current = null;
        setUndoMessage(null);
        setUndoPaused(false);
        next.commit();
      }, UNDO_MS);
    },
    [clearUndoTimer],
  );

  const pauseUndo = useCallback(() => {
    if (!pendingUndoRef.current) return;
    clearUndoTimer();
    setUndoPaused(true);
  }, [clearUndoTimer]);

  const dismissUndo = useCallback(() => {
    const current = pendingUndoRef.current;
    if (!current) return;
    pendingUndoRef.current = null;
    clearUndoTimer();
    setUndoMessage(null);
    setUndoPaused(false);
    current.commit();
  }, [clearUndoTimer]);

  const undoPending = useCallback(() => {
    const current = pendingUndoRef.current;
    if (!current) return;
    pendingUndoRef.current = null;
    clearUndoTimer();
    setUndoMessage(null);
    setUndoPaused(false);
    current.restore();
  }, [clearUndoTimer]);

  useEffect(() => {
    return () => {
      clearUndoTimer();
      const current = pendingUndoRef.current;
      pendingUndoRef.current = null;
      current?.commit();
    };
  }, [clearUndoTimer]);

  return {
    pendingConfirm,
    askConfirm,
    cancelConfirm,
    undoMessage,
    undoPaused,
    armUndo,
    pauseUndo,
    dismissUndo,
    undoPending,
  };
}
