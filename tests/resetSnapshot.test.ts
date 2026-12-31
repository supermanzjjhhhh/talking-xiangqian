import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyResetToState,
  createResetSnapshot,
  createResetUndoController,
  DEFAULT_RESET_STATE,
  RESET_UNDO_TIMEOUT_MS,
  restoreResetSnapshot,
  type ResettableState,
} from "../src/resetSnapshot";

describe("resetSnapshot helpers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("creates a shallow copy of messages and restores pre-reset state accurately", () => {
    const state: ResettableState = {
      mood: 22,
      blockRisk: 95,
      lastRejectedMsg: "别拉黑我",
      messages: [
        { id: "m-1", role: "user", content: "前姨在干嘛", timestamp: 1700000001000 },
        { id: "m-2", role: "assistant", content: "谁是你前姨？", emotion: "annoyed", timestamp: 1700000002000 },
      ],
    };

    const snapshot = createResetSnapshot(state);
    expect(snapshot.messages).not.toBe(state.messages);
    expect(snapshot.messages).toEqual(state.messages);

    applyResetToState(state);
    expect(state.mood).toBe(DEFAULT_RESET_STATE.mood);
    expect(state.blockRisk).toBe(DEFAULT_RESET_STATE.blockRisk);
    expect(state.lastRejectedMsg).toBe(DEFAULT_RESET_STATE.lastRejectedMsg);
    expect(state.messages).toEqual([]);

    // Mutating state.messages after reset does not affect snapshot
    state.messages.push({ id: "m-reset", role: "system", content: "状态与对话已重置", timestamp: 1700000003000 });
    expect(snapshot.messages).toHaveLength(2);

    restoreResetSnapshot(state, snapshot);
    expect(state.mood).toBe(22);
    expect(state.blockRisk).toBe(95);
    expect(state.lastRejectedMsg).toBe("别拉黑我");
    expect(state.messages).toHaveLength(2);
    expect(state.messages[0].content).toBe("前姨在干嘛");
    expect(state.messages).not.toBe(snapshot.messages);
  });

  it("arms, consumes, and expires undo snapshots after 8 seconds", () => {
    const controller = createResetUndoController(RESET_UNDO_TIMEOUT_MS);
    const onExpire = vi.fn();

    const snapshot = createResetSnapshot({
      mood: 40,
      blockRisk: 70,
      lastRejectedMsg: "自定义消息",
      messages: [{ id: "m-1", role: "user", content: "你好", timestamp: 1700000000000 }],
    });

    expect(controller.isActive()).toBe(false);

    controller.arm(snapshot, onExpire);
    expect(controller.isActive()).toBe(true);

    // Still active just before 8s
    vi.advanceTimersByTime(RESET_UNDO_TIMEOUT_MS - 1);
    expect(controller.isActive()).toBe(true);
    expect(onExpire).not.toHaveBeenCalled();

    // Expires at 8s
    vi.advanceTimersByTime(1);
    expect(controller.isActive()).toBe(false);
    expect(controller.consume()).toBeNull();
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("consumes active snapshot once and cancels pending expiry timer", () => {
    const controller = createResetUndoController(RESET_UNDO_TIMEOUT_MS);
    const onExpire = vi.fn();

    const snapshot = createResetSnapshot({
      mood: 88,
      blockRisk: 5,
      lastRejectedMsg: "前姨在干嘛呢？",
      messages: [{ id: "m-1", role: "assistant", content: "祝你发财", timestamp: 1700000000000 }],
    });

    controller.arm(snapshot, onExpire);
    const consumed = controller.consume();
    expect(consumed).toEqual(snapshot);
    expect(controller.isActive()).toBe(false);
    expect(controller.consume()).toBeNull();

    vi.advanceTimersByTime(RESET_UNDO_TIMEOUT_MS + 1000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("clears active snapshot and cancels expiry timer on clear()", () => {
    const controller = createResetUndoController(RESET_UNDO_TIMEOUT_MS);
    const onExpire = vi.fn();

    expect(controller.clear()).toBe(false);

    controller.arm(
      createResetSnapshot({
        mood: 30,
        blockRisk: 80,
        lastRejectedMsg: "测试",
        messages: [],
      }),
      onExpire,
    );
    expect(controller.isActive()).toBe(true);
    expect(controller.clear()).toBe(true);
    expect(controller.isActive()).toBe(false);
    expect(controller.consume()).toBeNull();

    vi.advanceTimersByTime(RESET_UNDO_TIMEOUT_MS + 1000);
    expect(onExpire).not.toHaveBeenCalled();
  });
});
