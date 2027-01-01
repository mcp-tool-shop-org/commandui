import { useEffect } from "react";
import { useFocusStore } from "@commandui/state";
import type { ShortcutDef } from "../lib/shortcuts";
import { resolveShortcut } from "../lib/shortcuts";

/**
 * Attach a single window keydown listener that dispatches to the shortcut registry.
 * Reads current focus zone from Zustand to determine context.
 * resolveShortcut ignores bare keys while focus is in a text field.
 */
export function useShortcuts(shortcuts: ShortcutDef[]): void {
  const currentZone = useFocusStore((s) => s.currentZone);

  useEffect(() => {
    function handler(event: KeyboardEvent) {
      const match = resolveShortcut(shortcuts, event, currentZone);
      if (match?.context.includes("plan")) {
        // A zone can be stale during a focus transition or panel unmount.
        const panel = document.activeElement?.closest(".plan-panel");
        if (!panel || (event.target instanceof Element && !panel.contains(event.target))) return;
      }
      if (match && match.id.startsWith("plan-") &&
          document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (match) {
        event.preventDefault();
        event.stopPropagation();
        match.action();
      }
    }

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [shortcuts, currentZone]);
}
