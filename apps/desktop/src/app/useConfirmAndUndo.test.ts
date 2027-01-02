import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfirmAndUndo } from "./useConfirmAndUndo";

describe("useConfirmAndUndo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves askConfirm true on confirm, false on cancel, and cancels prior pending confirm", async () => {
    const { result } = renderHook(() => useConfirmAndUndo());

    let firstPromise!: Promise<boolean>;
    act(() => {
      firstPromise = result.current.askConfirm({
        title: "First",
        message: "Confirm first?",
        confirmLabel: "Yes",
      });
    });
    expect(result.current.pendingConfirm?.title).toBe("First");

    // Opening a second confirm cancels the first
    let secondPromise!: Promise<boolean>;
    act(() => {
      secondPromise = result.current.askConfirm({
        title: "Second",
        message: "Confirm second?",
        confirmLabel: "Proceed",
      });
    });
    await expect(firstPromise).resolves.toBe(false);
    expect(result.current.pendingConfirm?.title).toBe("Second");

    act(() => {
      result.current.pendingConfirm?.onConfirm();
    });
    await expect(secondPromise).resolves.toBe(true);
    expect(result.current.pendingConfirm).toBeNull();

    // Explicit cancelConfirm resolves false
    let thirdPromise!: Promise<boolean>;
    act(() => {
      thirdPromise = result.current.askConfirm({
        title: "Third",
        message: "Cancel me?",
        confirmLabel: "Delete",
      });
    });
    act(() => {
      result.current.cancelConfirm();
    });
    await expect(thirdPromise).resolves.toBe(false);
    expect(result.current.pendingConfirm).toBeNull();
  });

  it("restores on undoPending and commits when timer expires, replaced, or unmounted", () => {
    const { result, unmount } = renderHook(() => useConfirmAndUndo());

    // Calling undoPending when nothing is armed is a safe no-op
    act(() => {
      result.current.undoPending();
    });
    expect(result.current.undoMessage).toBeNull();

    // Arm + undo restores and cancels timer
    const restore1 = vi.fn();
    const commit1 = vi.fn();
    act(() => {
      result.current.armUndo({
        token: "item:1",
        message: "Deleted 1",
        restore: restore1,
        commit: commit1,
      });
    });
    expect(result.current.undoMessage).toBe("Deleted 1");
    act(() => {
      result.current.undoPending();
    });
    expect(restore1).toHaveBeenCalledTimes(1);
    expect(commit1).not.toHaveBeenCalled();
    expect(result.current.undoMessage).toBeNull();

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(commit1).not.toHaveBeenCalled();

    // Replacing a different token commits the previous immediately
    const commit2 = vi.fn();
    const commit3 = vi.fn();
    act(() => {
      result.current.armUndo({
        token: "item:2",
        message: "Deleted 2",
        restore: vi.fn(),
        commit: commit2,
      });
    });
    act(() => {
      result.current.armUndo({
        token: "item:3",
        message: "Deleted 3",
        restore: vi.fn(),
        commit: commit3,
      });
    });
    expect(commit2).toHaveBeenCalledTimes(1);
    expect(commit3).not.toHaveBeenCalled();

    // Timer commits item:3 after 10s
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(commit3).toHaveBeenCalledTimes(1);
    expect(result.current.undoMessage).toBeNull();

    // Unmount commits any remaining pending undo
    const commit4 = vi.fn();
    act(() => {
      result.current.armUndo({
        token: "item:4",
        message: "Deleted 4",
        restore: vi.fn(),
        commit: commit4,
      });
    });
    unmount();
    expect(commit4).toHaveBeenCalledTimes(1);
  });

  it("allows pausing the undo timer indefinitely (WCAG 2.2.1) and committing via dismissUndo", () => {
    const { result } = renderHook(() => useConfirmAndUndo());
    const restore = vi.fn();
    const commit = vi.fn();

    // Calling pauseUndo / dismissUndo when nothing is armed is a safe no-op
    act(() => {
      result.current.pauseUndo();
      result.current.dismissUndo();
    });
    expect(result.current.undoPaused).toBe(false);
    expect(commit).not.toHaveBeenCalled();

    act(() => {
      result.current.armUndo({
        token: "item:wcag",
        message: "Deleted workflow",
        restore,
        commit,
      });
    });
    expect(result.current.undoPaused).toBe(false);

    act(() => {
      result.current.pauseUndo();
    });
    expect(result.current.undoPaused).toBe(true);

    // Well past the 10s default window: paused undo must NOT auto-commit
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(commit).not.toHaveBeenCalled();
    expect(result.current.undoMessage).toBe("Deleted workflow");

    // Explicit dismiss commits immediately and clears the bar
    act(() => {
      result.current.dismissUndo();
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(result.current.undoMessage).toBeNull();
    expect(result.current.undoPaused).toBe(false);
  });
});
