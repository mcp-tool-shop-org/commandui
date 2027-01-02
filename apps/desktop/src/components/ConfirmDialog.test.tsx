import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useModalDialog } from "../lib/useModalDialog";
import { ConfirmDialog } from "./ConfirmDialog";

it("traps Tab, prefers Cancel, and restores the opener on close", async () => {
  const user = userEvent.setup();
  render(<button>Open</button>);
  const opener = screen.getByText("Open");
  opener.focus();
  const cancel = vi.fn();
  const confirm = vi.fn();
  const view = render(<ConfirmDialog title="Review" message="Proceed?" confirmLabel="Continue"
    onCancel={cancel} onConfirm={confirm} />);
  const dialog = screen.getByRole("dialog", { name: "Review" });
  expect(dialog).toHaveAttribute("aria-describedby", "confirm-message");
  expect(dialog).toHaveAccessibleDescription("Proceed?");
  expect(screen.getByText("Cancel")).toHaveFocus();
  await user.tab({ shift: true });
  expect(screen.getByText("Continue")).toHaveFocus();
  await user.tab();
  expect(screen.getByText("Cancel")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(cancel).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  view.unmount();
  expect(opener).toHaveFocus();
});

it("cycles Tab and Shift+Tab across all multi-button undo bar controls above a drawer", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();

  function DrawerWithUndoBar() {
    const ref = useModalDialog<HTMLDivElement>(true, onClose, "drawer");
    return (
      <>
        <div className="undo-bar">
          <span role="status" aria-atomic="true">Deleted workflow.</span>
          <button type="button">Undo</button>
          <button type="button">Keep open</button>
          <button type="button">Dismiss</button>
        </div>
        <div ref={ref} role="dialog" aria-modal="true">
          <button type="button">First</button>
          <button type="button">Last</button>
        </div>
      </>
    );
  }

  render(<DrawerWithUndoBar />);
  const first = screen.getByRole("button", { name: "First" });
  const last = screen.getByRole("button", { name: "Last" });
  const undo = screen.getByRole("button", { name: "Undo" });
  const keepOpen = screen.getByRole("button", { name: "Keep open" });
  const dismiss = screen.getByRole("button", { name: "Dismiss" });

  expect(first).toHaveFocus();
  // Forward from last drawer button traverses all 3 undo-bar controls and wraps to First
  last.focus();
  await user.tab();
  expect(undo).toHaveFocus();
  await user.tab();
  expect(keepOpen).toHaveFocus();
  await user.tab();
  expect(dismiss).toHaveFocus();
  await user.tab();
  expect(first).toHaveFocus();

  // Backward from first drawer button traverses undo-bar controls in reverse and wraps to Last
  await user.tab({ shift: true });
  expect(dismiss).toHaveFocus();
  await user.tab({ shift: true });
  expect(keepOpen).toHaveFocus();
  await user.tab({ shift: true });
  expect(undo).toHaveFocus();
  await user.tab({ shift: true });
  expect(last).toHaveFocus();
});
