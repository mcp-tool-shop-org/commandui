import { useRef } from "react";
import type { KeyboardEvent } from "react";
import type { SessionSummary } from "@commandui/domain";

type Props = {
  sessions: SessionSummary[];
  activeSessionId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onClose: (id: string) => void;
  /** Sessions whose shell has exited; their tab is marked. */
  exitedSessionIds?: ReadonlySet<string>;
};

export function SessionTabs({
  sessions,
  activeSessionId,
  onSelect,
  onCreate,
  onClose,
  exitedSessionIds,
}: Props) {
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const tabIds = sessions.map((session) => `session-tab-${session.id}`).join(" ");
  const activeIndex = sessions.findIndex((session) => session.id === activeSessionId);
  const rovingIndex = activeIndex >= 0 ? activeIndex : 0;

  function moveFocusTo(index: number) {
    const target = sessions[index];
    if (!target) return;
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (sessions.length === 0) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveFocusTo((index + 1) % sessions.length);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveFocusTo((index - 1 + sessions.length) % sessions.length);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      moveFocusTo(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      moveFocusTo(sessions.length - 1);
    }
  }

  return (
    <div className="session-tabs">
      <div className="session-tab-list">
        <div role="tablist" aria-label="Sessions" aria-owns={tabIds || undefined} className="visually-hidden" />
        {sessions.map((session, index) => {
          const exited = exitedSessionIds?.has(session.id) ?? false;
          const selected = session.id === activeSessionId;
          const name = session.label || "Session";
          return (
            <div
              key={session.id}
              className={`session-tab ${selected ? "active" : ""}${exited ? " exited" : ""}`}
            >
              <button
                ref={(el) => {
                  if (el) {
                    tabRefs.current.set(session.id, el);
                  } else {
                    tabRefs.current.delete(session.id);
                  }
                }}
                type="button"
                id={`session-tab-${session.id}`}
                role="tab"
                className="session-tab-label"
                aria-selected={selected}
                tabIndex={index === rovingIndex ? 0 : -1}
                onClick={() => onSelect(session.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                {session.label}
                {exited ? " (exited)" : ""}
              </button>
              <button
                type="button"
                className="session-close"
                onClick={() => onClose(session.id)}
                aria-label={`Close ${name}`}
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
          );
        })}
      </div>
      <button type="button" className="session-new" onClick={onCreate} aria-label="New session">
        <span aria-hidden="true">+</span> New Session
      </button>
    </div>
  );
}
