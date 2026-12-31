import type { Emotion, TouchZone } from "../types";
import type { AvatarAdapter, AvatarCallbacks } from "./types";

export class Sprite2DAdapter implements AvatarAdapter {
  readonly kind = "2d-sprite";
  readonly capabilities = { orbitCamera: false, accessories: false, customUpload: false };
  private events?: AbortController;
  private box?: HTMLElement;
  private sprites: HTMLImageElement[] = [];
  private emotion: Emotion = "idle";
  private blocked = false;
  private speaking = false;
  private repeating = false;
  private open = false;

  async mount(host: HTMLElement, callbacks: AvatarCallbacks) {
    this.events = new AbortController();
    this.box = host.querySelector<HTMLElement>("#char-sprite-box")!;
    this.sprites = Array.from(host.querySelectorAll<HTMLImageElement>(".char-sprite"));
    host.querySelectorAll<HTMLButtonElement>(".hit-zone[data-zone]").forEach(button => {
      button.addEventListener("click", event => {
        callbacks.onTouchZone(button.dataset.zone as TouchZone, event.clientX, event.clientY);
      }, { signal: this.events!.signal });
    });
  }

  private render() {
    let pose = this.emotion;
    if (this.blocked) pose = "annoyed";
    else if (this.repeating) pose = this.open ? "talk" : "laugh";
    else if (this.speaking && (pose === "idle" || pose === "talk")) pose = this.open ? "talk" : "idle";
    for (const image of this.sprites) image.classList.toggle("is-active", image.dataset.sprite === pose);
  }

  setEmotion(value: Emotion) { this.emotion = value; this.render(); }
  setSpeaking(value: boolean) { this.speaking = value; this.render(); }
  setMouthPulse(value: boolean) { this.open = value; this.render(); }
  setTomRepeating(value: boolean) { this.repeating = value; this.render(); }
  setBlocked(value: boolean) { this.blocked = value; this.render(); }
  triggerTapBounce() {
    if (!this.box) return;
    this.box.classList.remove("tap-bounce");
    void this.box.offsetWidth;
    this.box.classList.add("tap-bounce");
  }
  captureFrame(): CanvasImageSource | null {
    const active =
      this.sprites.find(img => img.classList.contains("is-active")) ??
      this.sprites.find(img => img.dataset.sprite === (this.blocked ? "annoyed" : this.emotion)) ??
      this.sprites[0];
    if (!active || !active.complete || active.naturalWidth <= 0) return null;
    return active;
  }
  dispose() {
    this.events?.abort();
    this.box?.classList.remove("tap-bounce");
    this.box = undefined;
    this.sprites = [];
  }
}
