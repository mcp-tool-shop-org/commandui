import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function focusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute("disabled") && el.tabIndex !== -1,
  );
}

/** The undo bar sits above a dialog. Tab must be able to reach its controls. */
function undoButtons(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".undo-bar button:not([disabled])"));
}

export type ModalDialogOptions = {
  /**
   * When set to false (e.g. a palette action explicitly moves focus elsewhere),
   * skips trapping outgoing focus during action execution and avoids clobbering
   * the new focus target on close.
   */
  restoreFocusRef?: MutableRefObject<boolean>;
};

/**
 * Makes an open panel a modal dialog: focus moves in, Tab stays inside,
 * Escape closes it, and focus returns to whatever opened it.
 * A dialog rendered later in the document is treated as on top, so a confirm
 * can sit over a drawer without the drawer stealing Escape or focus.
 */
export function useModalDialog<T extends HTMLElement = HTMLDivElement>(
  open: boolean,
  onClose: () => void,
  mode: "drawer" | "strict" | "welcome" = "drawer",
  options?: ModalDialogOptions,
) {
  const ref = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const restoreFocusRef = options?.restoreFocusRef;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = ref.current;

    const isTop = () => {
      if (!root) return false;
      const dialogs = document.querySelectorAll("[role='dialog'][aria-modal='true']");
      return dialogs.length === 0 || dialogs[dialogs.length - 1] === root;
    };

    const focusFirst = () => {
      if (!root) return;
      const preferred = root.querySelector<HTMLElement>("[data-autofocus]");
      (preferred ?? focusable(root)[0])?.focus();
    };

    const onKey = (event: KeyboardEvent) => {
      if (!root || !isTop()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (mode === "welcome" && event.key === "Enter" &&
          !(event.target instanceof HTMLInputElement && event.target.type === "checkbox")) {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (mode !== "drawer" && (!(event.target instanceof Node) || !root.contains(event.target))) {
        event.preventDefault();
        event.stopPropagation();
        focusFirst();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable(root);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const undoControls = mode === "drawer" ? undoButtons() : [];
      const active = document.activeElement as HTMLElement | null;
      const undoIndex = active ? undoControls.indexOf(active) : -1;
      if (undoIndex !== -1) {
        event.preventDefault();
        if (!event.shiftKey) {
          const nextUndo = undoControls[undoIndex + 1];
          (nextUndo ?? items[0])?.focus();
        } else {
          const prevUndo = undoControls[undoIndex - 1];
          (prevUndo ?? items[items.length - 1])?.focus();
        }
        return;
      }
      const index = items.indexOf(active as HTMLElement);
      if (index === -1) {
        event.preventDefault();
        items[0]?.focus();
        return;
      }
      const leavingForward = !event.shiftKey && index === items.length - 1;
      const leavingBackward = event.shiftKey && index === 0;
      if (leavingForward || leavingBackward) {
        event.preventDefault();
        if (undoControls.length > 0) {
          (leavingBackward ? undoControls[undoControls.length - 1] : undoControls[0]).focus();
          return;
        }
        items[leavingBackward ? items.length - 1 : 0].focus();
      }
    };

    const onFocus = (event: FocusEvent) => {
      if (!root || !isTop()) return;
      if (restoreFocusRef?.current === false) return;
      if (event.target instanceof Node && root.contains(event.target)) return;
      if (mode === "drawer" && event.target instanceof Element && event.target.closest(".undo-bar")) return;
      focusFirst();
    };

    focusFirst();
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus, true);
      if (restoreFocusRef?.current === false) {
        requestAnimationFrame(() => {
          if (
            previous &&
            previous.isConnected &&
            (!document.activeElement || document.activeElement === document.body)
          ) {
            previous.focus();
          }
        });
        return;
      }
      previous?.focus();
    };
  }, [open, mode, restoreFocusRef]);

  return ref;
}
