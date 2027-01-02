import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandPalette } from "./CommandPalette";

function setup(labels = ["Alpha", "Beta", "Gamma"]) {
  const fns = labels.map(() => vi.fn());
  const onClose = vi.fn();
  const actions = labels.map((label, i) => ({ id: label, label, action: fns[i] }));
  render(<CommandPalette isOpen onClose={onClose} actions={actions} />);
  const input = screen.getByPlaceholderText(/type a command/i);
  return { fns, onClose, input };
}

const selectedLabel = () =>
  screen.getAllByRole("option").find((o) => o.getAttribute("aria-selected") === "true")
    ?.textContent;

describe("CommandPalette keyboard handling", () => {
  it("exposes combobox ARIA bindings and tracks aria-activedescendant across navigation and empty filters", async () => {
    const { input } = setup();
    const listbox = screen.getByRole("listbox", { name: "Matching commands" });
    expect(input).toHaveAttribute("role", "combobox");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", listbox.id);

    const options = screen.getAllByRole("option");
    expect(options[0].id).toBeTruthy();
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[1].id);
    expect(options[1]).toHaveClass("palette-item-selected");

    await userEvent.type(input, "zzz");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  it("does not clobber focus moved by an executed command while still restoring focus on Escape", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open palette
          </button>
          <input aria-label="Composer target" />
          <CommandPalette
            isOpen={open}
            onClose={() => setOpen(false)}
            actions={[
              {
                id: "focus-composer",
                label: "Focus Composer",
                action: () => {
                  screen.getByLabelText("Composer target").focus();
                },
              },
            ]}
          />
        </>
      );
    }

    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open palette" });
    const composer = screen.getByLabelText("Composer target");

    // Escape closes and restores focus to the opener.
    opener.focus();
    await user.click(opener);
    expect(screen.getByRole("combobox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    // Executing Focus Composer keeps focus on the composer instead of returning to opener.
    await user.click(opener);
    const combobox = screen.getByRole("combobox");
    fireEvent.keyDown(combobox, { key: "Enter" });
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(composer).toHaveFocus();
  });

  it("does nothing on arrows or Enter when the filter matches nothing", async () => {
    const { fns, onClose, input } = setup();
    await userEvent.type(input, "zzz");
    expect(screen.getByText(/no matching commands/i)).toBeInTheDocument();

    expect(() => {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "ArrowUp" });
      fireEvent.keyDown(input, { key: "Enter" });
    }).not.toThrow();
    for (const fn of fns) expect(fn).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Selection did not become NaN: clearing the filter selects a real row.
    await userEvent.clear(input);
    expect(selectedLabel()).toBe("Alpha");
  });

  it("runs the first action once after the query is cleared", async () => {
    const { fns, onClose, input } = setup();
    await userEvent.type(input, "zzz");
    await userEvent.clear(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fns[0]).toHaveBeenCalledTimes(1);
    expect(fns[1]).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("runs the surviving row when the filter narrows below the selection", async () => {
    const { fns, input } = setup();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedLabel()).toBe("Gamma");

    await userEvent.type(input, "alp");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fns[0]).toHaveBeenCalledTimes(1);
    expect(fns[1]).not.toHaveBeenCalled();
    expect(fns[2]).not.toHaveBeenCalled();
  });

  it("wraps ArrowDown from the last row to the first and ArrowUp back", () => {
    const { input } = setup();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedLabel()).toBe("Gamma");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedLabel()).toBe("Alpha");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(selectedLabel()).toBe("Gamma");
  });
});
