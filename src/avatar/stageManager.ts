import type { Emotion } from "../types";
import type { Accessories, AvatarAdapter, AvatarCallbacks, CameraPreset, ReactionCue } from "./types";

// A mounting adapter already owns the host, but receives state only when ready.
export class StageManager {
  private owner?: AvatarAdapter;
  private active?: AvatarAdapter;
  private generation = 0;
  private emotion: Emotion = "idle";
  private speaking = false;
  private mouth: [boolean, number?] = [false, 0];
  private repeating = false;
  private blocked = false;
  private accessories: Accessories = { hat: true, glasses: true, bag: true };

  constructor(private readonly host: HTMLElement, private readonly callbacks: AvatarCallbacks) {}

  get kind() { return this.active?.kind; }
  get capabilities() { return this.active?.capabilities; }
  get isSpeaking() { return this.speaking; }
  get currentEmotion(): Emotion { return this.blocked ? "annoyed" : this.emotion; }

  async activate(next: AvatarAdapter): Promise<boolean> {
    if (this.active === next) return true;
    this.dispose();
    const generation = this.generation;
    this.owner = next;
    try {
      await next.mount(this.host, {
        onTouchZone: (...args) => {
          if (generation === this.generation && this.active === next) this.callbacks.onTouchZone(...args);
        },
        onContextLost: () => {
          if (generation === this.generation) this.callbacks.onContextLost();
        },
      });
      if (generation !== this.generation) return false;
      next.setEmotion(this.emotion);
      next.setBlocked(this.blocked);
      next.setTomRepeating(this.repeating);
      next.setSpeaking(this.speaking);
      next.setMouthPulse(...this.mouth);
      next.setAccessories?.(this.accessories);
      this.active = next;
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      this.dispose();
      throw error;
    }
  }

  setEmotion(value: Emotion) {
    this.emotion = value;
    this.host.dataset.emotion = value;
    this.active?.setEmotion(value);
  }
  setSpeaking(value: boolean) {
    this.speaking = value;
    this.host.classList.toggle("is-speaking", value);
    this.active?.setSpeaking(value);
  }
  setMouthPulse(open: boolean, level?: number) {
    this.mouth = [open, level];
    this.active?.setMouthPulse(open, level);
  }
  setTomRepeating(value: boolean) {
    this.repeating = value;
    this.host.classList.toggle("is-tom-repeating", value);
    this.active?.setTomRepeating(value);
  }
  setBlocked(value: boolean) {
    this.blocked = value;
    this.host.classList.toggle("is-blocked", value);
    this.active?.setBlocked(value);
  }
  setAccessories(values: Accessories) {
    this.accessories = values;
    this.active?.setAccessories?.(values);
  }
  setCameraPreset(preset: CameraPreset) { this.active?.setCameraPreset?.(preset); }
  resetOrbit() { this.active?.resetOrbit?.(); }
  triggerTapBounce() { this.active?.triggerTapBounce(); }
  triggerReaction(cue: ReactionCue) { this.active?.triggerReaction?.(cue); }
  captureFrame(): CanvasImageSource | null {
    try {
      return this.active?.captureFrame?.() ?? null;
    } catch {
      return null;
    }
  }

  dispose() {
    this.generation++;
    const previous = this.owner;
    this.active = this.owner = undefined;
    previous?.dispose();
  }
}
