import type { Emotion, TouchZone } from "../types";

export type AvatarKind = "2d-sprite" | "2d-builder" | "3d-stylized" | "3d-import" | "3d-private";
export type Accessory = "hat" | "glasses" | "bag";
export type Accessories = Record<Accessory, boolean>;
export type CameraPreset = "full" | "half" | "closeup";
export type ReactionCue =
  | "callQianyi"
  | "blocked"
  | "milktea"
  | "fortune"
  | "pokeLeft"
  | "pokeRight";

export interface AvatarCallbacks {
  onTouchZone(zone: TouchZone, clientX: number, clientY: number): void;
  onContextLost(): void;
}

export interface AvatarCapabilities {
  orbitCamera: boolean;
  accessories: boolean;
  availableAccessories?: readonly Accessory[];
  customUpload: boolean;
}

export interface AvatarAdapter {
  readonly kind: AvatarKind;
  readonly capabilities: AvatarCapabilities;
  mount(host: HTMLElement, callbacks: AvatarCallbacks): Promise<void>;
  setEmotion(emotion: Emotion): void;
  setSpeaking(active: boolean): void;
  setMouthPulse(open: boolean, level?: number): void;
  setTomRepeating(active: boolean): void;
  setBlocked(blocked: boolean): void;
  triggerTapBounce(): void;
  triggerReaction?(cue: ReactionCue): void;
  setAccessories?(values: Accessories): void;
  setCameraPreset?(preset: CameraPreset): void;
  resetOrbit?(): void;
  /** 捕获当前 2D/3D 舞台角色画面，供分享卡片引擎合成；不可用或失败时返回 null */
  captureFrame?(): CanvasImageSource | null;
  dispose(): void;
}
