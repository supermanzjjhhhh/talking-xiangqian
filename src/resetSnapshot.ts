import type { UiMessage } from "./types";

export const RESET_UNDO_TIMEOUT_MS = 8000;

export const DEFAULT_RESET_STATE = {
  mood: 65,
  blockRisk: 15,
  lastRejectedMsg: "前姨在干嘛呢？",
} as const;

export interface ResettableState {
  mood: number;
  blockRisk: number;
  lastRejectedMsg: string;
  messages: UiMessage[];
}

export interface ResetSnapshot {
  mood: number;
  blockRisk: number;
  lastRejectedMsg: string;
  messages: UiMessage[];
}

export function createResetSnapshot(state: Readonly<ResettableState>): ResetSnapshot {
  return {
    mood: state.mood,
    blockRisk: state.blockRisk,
    lastRejectedMsg: state.lastRejectedMsg,
    messages: state.messages.slice(),
  };
}

export function applyResetToState(state: ResettableState): void {
  state.mood = DEFAULT_RESET_STATE.mood;
  state.blockRisk = DEFAULT_RESET_STATE.blockRisk;
  state.lastRejectedMsg = DEFAULT_RESET_STATE.lastRejectedMsg;
  state.messages = [];
}

export function restoreResetSnapshot(state: ResettableState, snapshot: Readonly<ResetSnapshot>): void {
  state.mood = snapshot.mood;
  state.blockRisk = snapshot.blockRisk;
  state.lastRejectedMsg = snapshot.lastRejectedMsg;
  state.messages = snapshot.messages.slice();
}

export interface ResetUndoController {
  arm(snapshot: ResetSnapshot, onExpire?: () => void): void;
  consume(): ResetSnapshot | null;
  clear(): boolean;
  isActive(): boolean;
  peek(): ResetSnapshot | null;
}

export function createResetUndoController(
  timeoutMs: number = RESET_UNDO_TIMEOUT_MS,
): ResetUndoController {
  let activeSnapshot: ResetSnapshot | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    arm(snapshot: ResetSnapshot, onExpire?: () => void): void {
      clearTimer();
      activeSnapshot = createResetSnapshot(snapshot);
      timer = setTimeout(() => {
        timer = null;
        activeSnapshot = null;
        onExpire?.();
      }, timeoutMs);
    },
    consume(): ResetSnapshot | null {
      clearTimer();
      const snapshot = activeSnapshot;
      activeSnapshot = null;
      return snapshot;
    },
    clear(): boolean {
      const hadActive = activeSnapshot !== null || timer !== null;
      clearTimer();
      activeSnapshot = null;
      return hadActive;
    },
    isActive(): boolean {
      return activeSnapshot !== null;
    },
    peek(): ResetSnapshot | null {
      return activeSnapshot;
    },
  };
}
