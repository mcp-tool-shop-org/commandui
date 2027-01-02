import { useEffect, useId, useRef, useState } from "react";
import { useModalDialog } from "../lib/useModalDialog";

export type PaletteAction = {
  id: string;
  label: string;
  shortcut?: string;
  action: () => void;
};

type Props = {
  isOpen: boolean;
  onClose: () => void;
  actions: PaletteAction[];
};

export function CommandPalette({ isOpen, onClose, actions }: Props) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef(true);
  const idBase = useId();
  const listboxId = `${idBase}-listbox`;
  const optionId = (index: number) => `${idBase}-option-${index}`;
  const dialogRef = useModalDialog(isOpen, onClose, "drawer", { restoreFocusRef });

  const filtered = query
    ? actions.filter((a) =>
        a.label.toLowerCase().includes(query.toLowerCase()),
      )
    : actions;

  const activeIndex =
    filtered.length > 0 ? Math.min(Math.max(0, selectedIndex), filtered.length - 1) : -1;

  // Reset state on open
  useEffect(() => {
    if (isOpen) {
      restoreFocusRef.current = true;
      setQuery("");
      setSelectedIndex(0);
      // Focus after paint so overlay is mounted
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen]);

  // Clamp selection when filter changes
  useEffect(() => {
    setSelectedIndex((i) => Math.min(i, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  if (!isOpen) return null;

  function runAction(action: PaletteAction) {
    // Allow commands that move focus (composer, result line, another drawer)
    // to keep their target without useModalDialog restoring the opener on close.
    restoreFocusRef.current = false;
    action.action();
    onClose();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length === 0) return;
      setSelectedIndex((i) => (Math.min(i, filtered.length - 1) + 1) % filtered.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length === 0) return;
      setSelectedIndex(
        (i) => (Math.min(i, filtered.length - 1) - 1 + filtered.length) % filtered.length,
      );
      return;
    }
    if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      runAction(filtered[activeIndex]);
      return;
    }
  }

  return (
    <div className="palette-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        className="palette-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <input
          ref={inputRef}
          className="palette-search"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-label="Search commands"
          data-autofocus
          placeholder="Type a command…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div id={listboxId} className="palette-list" role="listbox" aria-label="Matching commands">
          {filtered.map((action, i) => (
            <div
              key={action.id}
              id={optionId(i)}
              className={`palette-item${i === activeIndex ? " palette-item-selected" : ""}`}
              role="option"
              aria-selected={i === activeIndex}
              onMouseEnter={() => setSelectedIndex(i)}
              onClick={() => runAction(action)}
            >
              <span className="palette-item-label">{action.label}</span>
              {action.shortcut && (
                <span className="palette-item-shortcut">{action.shortcut}</span>
              )}
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="palette-empty">No matching commands</div>
          )}
        </div>
      </div>
    </div>
  );
}
