import type * as THREE from "three";
import type { Accessories } from "../avatar/types";
import type { Emotion } from "../types";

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
  /** Elapsed time and frame delta in seconds. */
  time: number;
  dt: number;
}

export interface CharacterRig {
  root: THREE.Group;
  update(state: MotionState): void;
  setAccessories(accessories: Accessories): void;
  dispose(): void;
}
