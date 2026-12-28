import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { Accessories, AvatarAdapter, AvatarCallbacks, CameraPreset } from "../avatar/types";
import type { Emotion, TouchZone } from "../types";
import { loadRefit } from "./refit";
import type { CharacterRig } from "./types";

interface StageView {
  host: HTMLElement;
  container: HTMLElement;
  bubble: HTMLElement | null;
  lowerOverlays: HTMLElement[];
  renderer: THREE.WebGLRenderer;
}

export class CharacterStage3D implements AvatarAdapter {
  readonly kind = "3d-private";
  readonly capabilities = { orbitCamera: true, accessories: true, customUpload: false };

  private readonly events = new AbortController();
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.05, 30);
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private view?: StageView;
  private environment?: THREE.WebGLRenderTarget;
  private resizeObserver?: ResizeObserver;
  private rig?: CharacterRig;
  private cameraPreset: CameraPreset = "half";
  private accessories: Accessories = { hat: true, glasses: true };
  private emotion: Emotion = "idle";
  private isSpeaking = false;
  private isTomRepeating = false;
  private isBlocked = false;
  private targetMouthOpen = 0;
  private smoothedMouthOpen = 0;
  private tapImpulse = 0;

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
    const key = new THREE.DirectionalLight(0xfff5e8, 0.94);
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

    // Gentle cool fill to preserve natural cheek/nose dimensionality
    const fill = new THREE.DirectionalLight(0xe6effc, 0.32);
    fill.position.set(-1.6, 1.45, 1.5);
    this.scene.add(fill);

    // Subtle warm crimson-gold rim from the iconic red fortune wall behind her
    const rim = new THREE.DirectionalLight(0xffad7a, 0.36);
    rim.position.set(0.15, 1.85, -2.0);
    this.scene.add(rim);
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

  private updateCamera(dt: number): void {
    const k = 1 - Math.exp(-9.0 * dt);
    this.orbitYaw = THREE.MathUtils.lerp(this.orbitYaw, this.targetOrbitYaw, k);
    this.orbitPitch = THREE.MathUtils.lerp(this.orbitPitch, this.targetOrbitPitch, k);
    this.zoomFactor = THREE.MathUtils.lerp(this.zoomFactor, this.targetZoomFactor, k);

    const close = this.cameraPreset === "closeup";
    const full = this.cameraPreset === "full";
    const targetY = close ? 1.433 : full ? 0.817 : 1.22;
    const dist = (close ? 2.1 : full ? 4.8 : 3.3) * this.zoomFactor;
    const horizontal = Math.cos(this.orbitPitch) * dist;
    this.camera.position.set(
      Math.sin(this.orbitYaw) * horizontal,
      targetY + Math.sin(this.orbitPitch) * dist,
      Math.cos(this.orbitYaw) * horizontal,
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

      this.updateCamera(dt);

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
