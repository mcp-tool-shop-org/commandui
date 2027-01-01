import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
