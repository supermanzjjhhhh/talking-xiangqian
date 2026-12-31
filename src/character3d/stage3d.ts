import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type {
  Accessories,
  AvatarAdapter,
  AvatarCallbacks,
  AvatarCapabilities,
  CameraPreset,
  ReactionCue,
} from "../avatar/types";
import type { Emotion, TouchZone } from "../types";
import { loadRefit } from "./refit";
import { REACTION_DURATIONS } from "./refitMotion";
import type { CharacterRig } from "./types";

const BASE_RIM_COLOR = new THREE.Color(0xffad7a);
const ALERT_RIM_COLOR = new THREE.Color(0xff1e2a);
const GOLD_RIM_COLOR = new THREE.Color(0xffdf78);
const BASE_RIM_INTENSITY = 0.36;
const BASE_KEY_INTENSITY = 0.94;

interface StageView {
  host: HTMLElement;
  container: HTMLElement;
  bubble: HTMLElement | null;
  lowerOverlays: HTMLElement[];
  renderer: THREE.WebGLRenderer;
}

export class CharacterStage3D implements AvatarAdapter {
  readonly kind = "3d-private";
  capabilities: AvatarCapabilities = {
    orbitCamera: true,
    accessories: true,
    availableAccessories: ["hat", "glasses"],
    customUpload: false,
  };

  private readonly events = new AbortController();
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.05, 30);
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private view?: StageView;
  private environment?: THREE.WebGLRenderTarget;
  private resizeObserver?: ResizeObserver;
  private keyLight?: THREE.DirectionalLight;
  private rimLight?: THREE.DirectionalLight;
  private rig?: CharacterRig;
  private cameraPreset: CameraPreset = "half";
  private accessories: Accessories = { hat: true, glasses: true, bag: true };
  private emotion: Emotion = "idle";
  private isSpeaking = false;
  private isTomRepeating = false;
  private isBlocked = false;
  private targetMouthOpen = 0;
  private smoothedMouthOpen = 0;
  private tapImpulse = 0;

  // Timed comic reaction cue & non-preempting camera/light offsets
  private activeReaction: { cue: ReactionCue; startedAt: number; duration: number; cameraYielded: boolean } | null = null;
  private camOffsetDist = 0;
  private camOffsetY = 0;
  private camOffsetYaw = 0;
  private targetCamOffsetDist = 0;
  private targetCamOffsetY = 0;
  private targetCamOffsetYaw = 0;
  private rimAlertStrength = 0;
  private rimGoldStrength = 0;
  private elapsedTime = 0;

  // Interactive camera orbit state
  private orbitYaw = 0;
  private orbitPitch = 0;
  private targetOrbitYaw = 0;
  private targetOrbitPitch = 0;
  private zoomFactor = 1.0;
  private targetZoomFactor = 1.0;
  private lookX = 0;
  private lookY = 0;
  private targetLookX = 0;
  private targetLookY = 0;

  // Drag vs click distinction
  private dragging = false;
  private dragMoved = false;
  private downX = 0;
  private downY = 0;
  private lastDragX = 0;
  private lastDragY = 0;

  // Animation loop
  private rafId: number | null = null;
  private startTime = 0;
  private lastFrameTime = 0;
  private nextBlinkAt = 2.6;
  private blinkProgress = 0;

  constructor(private readonly modelUrl: string) {}

  async mount(host: HTMLElement, callbacks: AvatarCallbacks): Promise<void> {
    const { signal } = this.events;
    signal.throwIfAborted();
    if (this.view) throw new Error("3D 舞台已挂载");
    try {
      const container = host.querySelector<HTMLElement>("#stage-3d-host");
      if (!container) throw new Error("缺少 3D 舞台容器");
      const bubble = host.querySelector<HTMLElement>(".speech-bubble-wrap");
      const lowerOverlays = Array.from(host.querySelectorAll<HTMLElement>(".stage-3d-toolbar, .tom-stage-pill"));
      const renderer = this.createRenderer();
      this.view = { host, container, bubble, lowerOverlays, renderer };
      const canvas = renderer.domElement;
      canvas.className = "stage-3d-canvas";
      canvas.addEventListener("webglcontextlost", event => {
        event.preventDefault();
        this.dispose();
        callbacks.onContextLost();
      }, { signal });
      container.appendChild(canvas);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.60;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      this.handleResize();
      this.setupEnvironment(renderer);
      signal.throwIfAborted();
      this.setupLighting();
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(container);
      if (bubble) this.resizeObserver.observe(bubble);
      for (const el of lowerOverlays) this.resizeObserver.observe(el);

      // Decoders may still resolve after an abort. Never attach a late rig.
      const ready = loadRefit(this.modelUrl, signal).then(rig => {
        if (signal.aborted) {
          rig.dispose();
          return;
        }
        this.rig = rig;
        this.capabilities = {
          ...this.capabilities,
          availableAccessories: rig.availableAccessories,
        };
        rig.setAccessories(this.accessories);
        this.scene.add(rig.root);
      });
      await Promise.race([ready, new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })]);
      signal.throwIfAborted();
      this.bindPointerEvents(canvas, callbacks);
      this.startLoop(renderer);
      signal.throwIfAborted();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private createRenderer(): THREE.WebGLRenderer {
    // Keep ownership of the context even if Three throws during initialization.
    const canvas = document.createElement("canvas");
    const options = { antialias: true, alpha: true, powerPreference: "high-performance" } as const;
    const context = canvas.getContext("webgl2", options) as WebGL2RenderingContext | null;
    if (!context) throw new Error("无法创建 WebGL 2 上下文");
    try {
      return new THREE.WebGLRenderer({ canvas, context, ...options });
    } catch (error) {
      context.getExtension("WEBGL_lose_context")?.loseContext();
      throw error;
    }
  }

  private setupEnvironment(renderer: THREE.WebGLRenderer): void {
    const pmrem = new THREE.PMREMGenerator(renderer);
    try {
      const room = new RoomEnvironment();
      try {
        this.environment = pmrem.fromScene(room, 0.04);
        this.scene.environment = this.environment.texture;
        this.scene.environmentIntensity = 0.48;
      } finally {
        room.dispose();
      }
    } finally {
      pmrem.dispose();
    }
  }

  private setupLighting(): void {
    // Balanced studio lighting so warm olive skin, rich rust-brown hat, and white cotton folds never blow out
    const hemi = new THREE.HemisphereLight(0xfff6ec, 0x6b3a30, 0.42);
    this.scene.add(hemi);

    // Main angled soft key light to sculpt facial contours & fabric wrinkles
    const key = new THREE.DirectionalLight(0xfff5e8, BASE_KEY_INTENSITY);
    key.position.set(1.35, 2.25, 1.95);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.00015;
    key.shadow.normalBias = 0.0012;
    key.shadow.radius = 3;
    key.shadow.intensity = 0.68;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 8;
    key.target.position.set(0, 0.88, 0);
    this.scene.add(key.target);
    const d = 1;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    this.scene.add(key);
    this.keyLight = key;

    // Gentle cool fill to preserve natural cheek/nose dimensionality
    const fill = new THREE.DirectionalLight(0xe6effc, 0.32);
    fill.position.set(-1.6, 1.45, 1.5);
    this.scene.add(fill);

    // Subtle warm crimson-gold rim from the iconic red fortune wall behind her
    const rim = new THREE.DirectionalLight(BASE_RIM_COLOR.getHex(), BASE_RIM_INTENSITY);
    rim.position.set(0.15, 1.85, -2.0);
    this.scene.add(rim);
    this.rimLight = rim;
  }

  private handleResize(): void {
    if (!this.view) return;
    const { host, container, bubble, lowerOverlays, renderer } = this.view;
    host.classList.toggle("refit-full", this.cameraPreset === "full");
    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    // Align the subject with the free space between text and controls. The
    // canvas still covers the stage, so a close-up continues behind the bar.
    const top = bubble ? bubble.offsetTop + bubble.offsetHeight : 0;
    let bottom = h;
    for (const el of lowerOverlays) if (el.offsetHeight) bottom = Math.min(bottom, el.offsetTop);
    const room = Math.max(bottom - top, h * 0.32);
    const close = this.cameraPreset === "closeup";
    const full = this.cameraPreset === "full";
    const heightM = close ? 0.454 : full ? 1.82 : 0.91;
    const widthM = close ? 0.36 : full ? 0.8 : 0.60;
    const distance = close ? 2.1 : full ? 4.8 : 3.3;
    const visibleHeight = Math.max(heightM / room, widthM / w) * h;
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(visibleHeight / (2 * distance)));
    this.camera.setViewOffset(w, h, 0, (h - top - bottom) / 2, w, h);
    const size = renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) renderer.setSize(w, h, false);
  }

  setAccessories(values: Accessories): void {
    this.accessories = { ...values };
    this.rig?.setAccessories(this.accessories);
  }

  setCameraPreset(preset: CameraPreset): void {
    this.cameraPreset = preset;
    this.resetOrbit();
    this.handleResize();
  }

  resetOrbit(): void {
    this.targetOrbitYaw = 0;
    this.targetOrbitPitch = 0;
    this.targetZoomFactor = 1.0;
    this.yieldReactionCamera();
  }

  private yieldReactionCamera(): void {
    this.targetCamOffsetDist = 0;
    this.targetCamOffsetY = 0;
    this.targetCamOffsetYaw = 0;
    if (this.activeReaction) this.activeReaction.cameraYielded = true;
  }

  setEmotion(emotion: Emotion): void {
    this.emotion = emotion;
  }

  setSpeaking(active: boolean): void {
    this.isSpeaking = active;
    if (!active) {
      this.targetMouthOpen = 0;
    }
  }

  setTomRepeating(active: boolean): void {
    this.isTomRepeating = active;
  }

  setBlocked(blocked: boolean): void {
    this.isBlocked = blocked;
  }

  setMouthPulse(open: boolean, level?: number): void {
    if (typeof level === "number" && Number.isFinite(level)) {
      this.targetMouthOpen = THREE.MathUtils.clamp(level, 0, 1);
    } else {
      this.targetMouthOpen = open ? 0.72 : 0.08;
    }
  }

  triggerTapBounce(): void {
    this.tapImpulse = 1.0;
  }

  /**
   * 同步渲染一帧并立即拷贝到离屏 2D 画布。
   * 不常开 preserveDrawingBuffer 以节省移动端显存开销；上下文丢失或异常时返回 null 触发 2D 降级。
   */
  captureFrame(): CanvasImageSource | null {
    if (!this.view || !this.rig) return null;
    try {
      const { renderer } = this.view;
      const gl = renderer.getContext();
      if (gl && typeof gl.isContextLost === "function" && gl.isContextLost()) {
        return null;
      }
      renderer.render(this.scene, this.camera);
      const src = renderer.domElement;
      if (!src || src.width <= 0 || src.height <= 0) return null;

      const offscreen = document.createElement("canvas");
      offscreen.width = src.width;
      offscreen.height = src.height;
      const ctx = offscreen.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(src, 0, 0);
      return offscreen;
    } catch {
      return null;
    }
  }

  triggerReaction(cue: ReactionCue): void {
    const duration = REACTION_DURATIONS[cue];
    this.activeReaction = {
      cue,
      startedAt: this.elapsedTime,
      duration,
      cameraYielded: false,
    };
    this.tapImpulse = Math.max(this.tapImpulse, 0.65);

    if (cue === "callQianyi") {
      this.rimAlertStrength = 1.0;
    } else if (cue === "blocked") {
      this.rimAlertStrength = 1.25;
    } else if (cue === "milktea" || cue === "fortune") {
      this.rimGoldStrength = cue === "fortune" ? 1.0 : 0.7;
    }
  }

  private bindPointerEvents(dom: HTMLCanvasElement, callbacks: AvatarCallbacks): void {
    const onPointerDown = (ev: PointerEvent) => {
      this.dragging = true;
      this.dragMoved = false;
      this.downX = ev.clientX;
      this.downY = ev.clientY;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;
      dom.setPointerCapture?.(ev.pointerId);
    };

    const onPointerMove = (ev: PointerEvent) => {
      const rect = dom.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
        this.targetLookX = THREE.MathUtils.clamp(nx, -1, 1);
        this.targetLookY = THREE.MathUtils.clamp(ny, -1, 1);
      }

      if (!this.dragging) return;
      const dx = ev.clientX - this.lastDragX;
      const dy = ev.clientY - this.lastDragY;
      this.lastDragX = ev.clientX;
      this.lastDragY = ev.clientY;

      if (Math.hypot(ev.clientX - this.downX, ev.clientY - this.downY) > 6) {
        this.dragMoved = true;
      }
      if (this.dragMoved) {
        this.yieldReactionCamera();
        this.targetOrbitYaw += dx * 0.0085;
        this.targetOrbitPitch = THREE.MathUtils.clamp(this.targetOrbitPitch + dy * 0.006, -0.45, 0.55);
      }
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      dom.releasePointerCapture?.(ev.pointerId);

      if (!this.dragMoved) {
        this.handleTapRaycast(dom, callbacks, ev.clientX, ev.clientY);
      }
    };

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      this.yieldReactionCamera();
      this.targetZoomFactor = THREE.MathUtils.clamp(
        this.targetZoomFactor * (1 + ev.deltaY * 0.0008),
        0.55,
        1.55,
      );
    };

    const { signal } = this.events;
    dom.addEventListener("pointerdown", onPointerDown, { signal });
    dom.addEventListener("pointermove", onPointerMove, { passive: true, signal });
    dom.addEventListener("pointerup", onPointerUp, { signal });
    dom.addEventListener("pointercancel", () => { this.dragging = false; }, { signal });
    dom.addEventListener("pointerleave", () => {
      this.targetLookX = this.targetLookY = 0;
    }, { signal });
    dom.addEventListener("wheel", onWheel, { passive: false, signal });
  }

  private handleTapRaycast(dom: HTMLCanvasElement, callbacks: AvatarCallbacks, clientX: number, clientY: number): void {
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -(((clientY - rect.top) / rect.height) * 2 - 1);

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets: THREE.Object3D[] = [];
    this.scene.traverseVisible(obj => {
      if (obj instanceof THREE.Mesh && obj.userData.hitZone) targets.push(obj);
    });
    const hits = this.raycaster.intersectObjects(targets, false);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        const zone = cur.userData?.hitZone as TouchZone | undefined;
        if (zone) {
          this.triggerTapBounce();
          callbacks.onTouchZone(zone, clientX, clientY);
          return;
        }
        cur = cur.parent;
      }
    }
  }

  private updateReactionTargets(): void {
    const active = this.activeReaction;
    if (!active || active.cameraYielded) {
      this.targetCamOffsetDist = 0;
      this.targetCamOffsetY = 0;
      this.targetCamOffsetYaw = 0;
      return;
    }
    const elapsed = this.elapsedTime - active.startedAt;
    if (elapsed >= active.duration) {
      this.activeReaction = null;
      this.targetCamOffsetDist = 0;
      this.targetCamOffsetY = 0;
      this.targetCamOffsetYaw = 0;
      return;
    }
    // Smooth pulse peaking early and returning to 0 before the reaction ends
    const t = elapsed / active.duration;
    const pulse = Math.sin(Math.min(1, t) * Math.PI) * (1 - 0.35 * t);
    const scale = this.cameraPreset === "full" ? 1.25 : this.cameraPreset === "closeup" ? 0.55 : 1.0;

    switch (active.cue) {
      case "callQianyi":
        this.targetCamOffsetDist = -0.34 * pulse * scale;
        this.targetCamOffsetY = 0.075 * pulse;
        this.targetCamOffsetYaw = 0;
        break;
      case "blocked":
        this.targetCamOffsetDist = -0.42 * pulse * scale;
        this.targetCamOffsetY = 0.085 * pulse;
        this.targetCamOffsetYaw = 0;
        break;
      case "milktea":
        this.targetCamOffsetDist = -0.15 * pulse * scale;
        this.targetCamOffsetY = 0.025 * pulse;
        this.targetCamOffsetYaw = 0;
        break;
      case "fortune":
        this.targetCamOffsetDist = 0.14 * pulse * scale;
        this.targetCamOffsetY = 0.04 * pulse;
        this.targetCamOffsetYaw = 0;
        break;
      case "pokeLeft":
      case "pokeRight": {
        const dir = active.cue === "pokeLeft" ? 1 : -1;
        this.targetCamOffsetDist = -0.11 * pulse * scale;
        this.targetCamOffsetY = 0.02 * pulse;
        this.targetCamOffsetYaw = dir * 0.045 * pulse;
        break;
      }
    }
  }

  private updateLighting(dt: number): void {
    if (this.rimAlertStrength > 0) {
      this.rimAlertStrength = Math.max(0, this.rimAlertStrength - dt * 1.45);
    }
    if (this.rimGoldStrength > 0) {
      this.rimGoldStrength = Math.max(0, this.rimGoldStrength - dt * 1.5);
    }
    if (!this.rimLight) return;

    const alert = Math.max(this.rimAlertStrength, this.isBlocked ? 0.35 : 0);
    const gold = alert > 0.05 ? 0 : this.rimGoldStrength;
    if (alert > 0) {
      const mix = THREE.MathUtils.clamp(alert, 0, 1);
      this.rimLight.color.copy(BASE_RIM_COLOR).lerp(ALERT_RIM_COLOR, mix);
      this.rimLight.intensity = BASE_RIM_INTENSITY + 0.85 * Math.min(alert, 1.25);
      if (this.keyLight) {
        this.keyLight.intensity = BASE_KEY_INTENSITY * (1 - 0.12 * mix);
      }
    } else if (gold > 0) {
      const mix = THREE.MathUtils.clamp(gold, 0, 1);
      this.rimLight.color.copy(BASE_RIM_COLOR).lerp(GOLD_RIM_COLOR, mix);
      this.rimLight.intensity = BASE_RIM_INTENSITY + 0.38 * mix;
      if (this.keyLight) this.keyLight.intensity = BASE_KEY_INTENSITY;
    } else {
      this.rimLight.color.copy(BASE_RIM_COLOR);
      this.rimLight.intensity = BASE_RIM_INTENSITY;
      if (this.keyLight) this.keyLight.intensity = BASE_KEY_INTENSITY;
    }
  }

  private updateCamera(dt: number): void {
    const k = 1 - Math.exp(-9.0 * dt);
    this.orbitYaw = THREE.MathUtils.lerp(this.orbitYaw, this.targetOrbitYaw, k);
    this.orbitPitch = THREE.MathUtils.lerp(this.orbitPitch, this.targetOrbitPitch, k);
    this.zoomFactor = THREE.MathUtils.lerp(this.zoomFactor, this.targetZoomFactor, k);

    const rk = 1 - Math.exp(-11.0 * dt);
    this.camOffsetDist = THREE.MathUtils.lerp(this.camOffsetDist, this.targetCamOffsetDist, rk);
    this.camOffsetY = THREE.MathUtils.lerp(this.camOffsetY, this.targetCamOffsetY, rk);
    this.camOffsetYaw = THREE.MathUtils.lerp(this.camOffsetYaw, this.targetCamOffsetYaw, rk);

    const close = this.cameraPreset === "closeup";
    const full = this.cameraPreset === "full";
    const targetY = (close ? 1.433 : full ? 0.817 : 1.22) + this.camOffsetY;
    const baseDist = (close ? 2.1 : full ? 4.8 : 3.3) * this.zoomFactor;
    const dist = Math.max(1.25, baseDist + this.camOffsetDist);
    const effectiveYaw = this.orbitYaw + this.camOffsetYaw;
    const horizontal = Math.cos(this.orbitPitch) * dist;
    this.camera.position.set(
      Math.sin(effectiveYaw) * horizontal,
      targetY + Math.sin(this.orbitPitch) * dist,
      Math.cos(effectiveYaw) * horizontal,
    );
    this.camera.lookAt(0, targetY, 0);
  }

  private startLoop(renderer: THREE.WebGLRenderer): void {
    this.startTime = this.lastFrameTime = performance.now();
    const tick = (now: number) => {
      if (!this.rig) return;
      this.rafId = window.requestAnimationFrame(tick);
      if (document.hidden) return;

      const dt = THREE.MathUtils.clamp((now - this.lastFrameTime) / 1000, 0, 0.05);
      this.lastFrameTime = now;
      const elapsed = (now - this.startTime) / 1000;
      this.elapsedTime = elapsed;

      // Natural randomized blinking every 2.4–5.4s
      if (elapsed >= this.nextBlinkAt) {
        this.blinkProgress += dt * 13.0;
        if (this.blinkProgress >= Math.PI) {
          this.blinkProgress = 0;
          this.nextBlinkAt = elapsed + 2.4 + Math.random() * 3.0;
        }
      }
      const blink = Math.sin(this.blinkProgress);

      // Smooth gaze & mouth openness
      const lookLerp = 1 - Math.exp(-5.5 * dt);
      this.lookX = THREE.MathUtils.lerp(this.lookX, this.targetLookX, lookLerp);
      this.lookY = THREE.MathUtils.lerp(this.lookY, this.targetLookY, lookLerp);

      this.smoothedMouthOpen = THREE.MathUtils.lerp(
        this.smoothedMouthOpen,
        this.targetMouthOpen,
        1 - Math.exp(-20.0 * dt),
      );

      // Tap bounce decay
      if (this.tapImpulse > 0) {
        this.tapImpulse = Math.max(0, this.tapImpulse - dt * 2.8);
      }

      this.updateReactionTargets();
      this.updateLighting(dt);
      this.updateCamera(dt);

      const reaction = this.activeReaction
        ? { cue: this.activeReaction.cue, elapsed: Math.max(0, elapsed - this.activeReaction.startedAt) }
        : null;

      this.rig.update({
        emotion: this.emotion,
        mouthOpen: this.smoothedMouthOpen,
        blink,
        lookX: this.lookX,
        lookY: this.lookY,
        isSpeaking: this.isSpeaking,
        isTomRepeating: this.isTomRepeating,
        isBlocked: this.isBlocked,
        tapImpulse: this.tapImpulse,
        reaction,
        time: elapsed,
        dt,
      });
      renderer.render(this.scene, this.camera);
    };

    // Include the first render in mount so initialization failures reject it.
    tick(this.startTime);
  }

  dispose(): void {
    if (this.events.signal.aborted) return;
    this.events.abort();
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    const view = this.view;
    this.view = undefined;
    if (!view) return;
    const { host, renderer } = view;
    host.classList.remove("refit-full");
    try {
      renderer.domElement.remove();
      this.rig?.dispose();
      this.rig = undefined;
      this.keyLight = undefined;
      this.rimLight = undefined;
      // DirectionalLight.dispose also releases its shadow render targets.
      for (const light of this.scene.children) {
        if (light instanceof THREE.Light) light.dispose();
      }
      this.scene.clear();
      this.scene.environment = null;
      this.environment?.dispose();
      this.environment = undefined;
    } finally {
      try {
        renderer.dispose();
      } finally {
        renderer.forceContextLoss();
      }
    }
  }
}
