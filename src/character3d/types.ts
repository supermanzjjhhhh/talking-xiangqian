import type * as THREE from "three";
import type { Accessories, Accessory, ReactionCue } from "../avatar/types";
import type { Emotion } from "../types";

export interface ReactionMotion {
  cue: ReactionCue;
  /** Seconds elapsed since the reaction cue started. */
  elapsed: number;
}

export interface MotionState {
  emotion: Emotion;
  mouthOpen: number;
  blink: number;
  lookX: number;
  lookY: number;
  isSpeaking: boolean;
  isTomRepeating: boolean;
  isBlocked: boolean;
  tapImpulse: number;
  /** Optional active comic reaction cue and elapsed time since trigger. */
  reaction?: ReactionMotion | null;
  /** Elapsed time and frame delta in seconds. */
  time: number;
  dt: number;
}

export interface CharacterRig {
  root: THREE.Group;
  readonly availableAccessories: readonly Accessory[];
  update(state: MotionState): void;
  setAccessories(accessories: Accessories): void;
  dispose(): void;
}
