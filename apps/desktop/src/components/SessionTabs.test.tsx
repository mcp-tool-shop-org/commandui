import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SessionSummary } from "@commandui/domain";
import { SessionTabs } from "./SessionTabs";

const sessions = [
  { id: "s1", label: "Session 1", cwd: "/", shell: "pwsh", status: "active", createdAt: "", lastActiveAt: "" },
  { id: "s2", label: "Session 2", cwd: "/", shell: "pwsh", status: "active", createdAt: "", lastActiveAt: "" },
  { id: "s3", label: "Session 3", cwd: "/", shell: "pwsh", status: "active", createdAt: "", lastActiveAt: "" },
] as SessionSummary[];

describe("SessionTabs", () => {
  it("selects, creates, and closes a session, and marks one that has exited", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onCreate = vi.fn();
    const onClose = vi.fn();
    render(
      <SessionTabs
        sessions={sessions.slice(0, 2)}
        activeSessionId="s1"
        onSelect={onSelect}
        onCreate={onCreate}
        onClose={onClose}
        exitedSessionIds={new Set(["s2"])}
      />,
    );

    expect(screen.getByRole("tab", { name: "Session 2 (exited)" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Session 2 (exited)" }));
    expect(onSelect).toHaveBeenCalledWith("s2");

    await user.click(screen.getByRole("button", { name: "Close Session 1" }));
    expect(onClose).toHaveBeenCalledWith("s1");

    await user.click(screen.getByRole("button", { name: "New session" }));
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it("uses roving tabindex and ArrowLeft/ArrowRight/Home/End keyboard navigation", () => {
    function ControlledTabs() {
      const [active, setActive] = useState("s1");
      return (
        <SessionTabs
          sessions={sessions}
          activeSessionId={active}
          onSelect={setActive}
          onCreate={() => {}}
          onClose={() => {}}
        />
      );
    }

    render(<ControlledTabs />);
    const tab1 = screen.getByRole("tab", { name: "Session 1" });
    const tab2 = screen.getByRole("tab", { name: "Session 2" });
    const tab3 = screen.getByRole("tab", { name: "Session 3" });

    expect(tab1).toHaveAttribute("tabindex", "0");
    expect(tab2).toHaveAttribute("tabindex", "-1");
    expect(tab3).toHaveAttribute("tabindex", "-1");

    tab1.focus();
    fireEvent.keyDown(tab1, { key: "ArrowRight" });
    expect(tab2).toHaveFocus();
    expect(tab2).toHaveAttribute("aria-selected", "true");
    expect(tab2).toHaveAttribute("tabindex", "0");
    expect(tab1).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(tab2, { key: "End" });
    expect(tab3).toHaveFocus();
    expect(tab3).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tab3, { key: "ArrowRight" });
    expect(tab1).toHaveFocus();
    expect(tab1).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tab1, { key: "ArrowLeft" });
    expect(tab3).toHaveFocus();
    expect(tab3).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tab3, { key: "Home" });
    expect(tab1).toHaveFocus();
    expect(tab1).toHaveAttribute("aria-selected", "true");
  });
});
