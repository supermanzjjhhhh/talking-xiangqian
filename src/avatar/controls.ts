import { Sprite2DAdapter } from "./sprite2d";
import { StageManager } from "./stageManager";
import type { Accessories, Accessory, AvatarCallbacks, CameraPreset } from "./types";

const api = "/api/private-avatar/";

export function getStageHintText(orbitCamera: boolean): string {
  return orbitCamera
    ? "拖拽可 360° 旋转、滚轮缩放；点帽子、眼镜、T恤或小白鞋都有彩蛋。"
    : "点帽子、眼镜、T恤或小白鞋都有彩蛋。";
}

async function session(signal: AbortSignal): Promise<URL | null> {
  const response = await fetch(api + "status", { cache: "no-store", signal });
  if (!response.ok) return null;
  const status = await response.json();
  if (status.unlocked !== true || typeof status.manifestUrl !== "string") return null;
  const url = new URL(status.manifestUrl, location.origin);
  return url.origin === location.origin ? url : null;
}

async function loadAdapter(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("无法读取形象清单");
  const { model, files, schemaVersion } = await response.json();
  if (schemaVersion !== 1 || typeof model !== "string" || !/^[\w-]+\.glb$/i.test(model) ||
      !Array.isArray(files) || !files.includes(model)) throw new Error("形象清单无效");
  const { CharacterStage3D } = await import("../character3d/stage3d");
  signal.throwIfAborted();
  return new CharacterStage3D(new URL(model, url).href);
}

export function setupStage(
  stage: HTMLElement, onTouchZone: AvatarCallbacks["onTouchZone"], notify: (message: string) => void,
  initial: Accessories, save: (values: Accessories) => void,
) {
  const toolbar = stage.querySelector<HTMLElement>("#stage-3d-toolbar")!;
  const mode = toolbar.querySelector<HTMLButtonElement>("#stage-mode")!;
  const lock = toolbar.querySelector<HTMLButtonElement>("#stage-lock")!;
  const reset = toolbar.querySelector<HTMLButtonElement>("#btn-reset-orbit")!;
  const camera = toolbar.querySelector<HTMLElement>("#toolbar-cam")!;
  const items = toolbar.querySelector<HTMLElement>("#toolbar-accessories")!;
  const container = stage.querySelector<HTMLElement>("#stage-3d-host")!;
  const spinner = stage.querySelector<HTMLElement>("#stage-loading")!;
  const dialog = document.querySelector<HTMLDialogElement>("#avatar-dialog")!;
  const form = dialog.querySelector("form")!;
  const input = form.querySelector("input")!;
  const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const error = form.querySelector<HTMLElement>("[role=alert]")!;
  let accessories = initial;
  let preset: CameraPreset = "half";
  let unlocked = false;
  let pending: AbortController | undefined;
  let checking: AbortController | undefined;
  const manager = new StageManager(stage, {
    onTouchZone(zone, clientX, clientY) {
      stage.classList.add("has-tapped-zone");
      onTouchZone(zone, clientX, clientY);
    },
    onContextLost() { fallback("图形上下文已丢失，已切回 2D"); },
  });
  manager.setAccessories(initial);

  function render() {
    const active = manager.kind === "3d-private";
    const capabilities = manager.capabilities;
    const hintText = getStageHintText(Boolean(capabilities?.orbitCamera));
    for (const hint of document.querySelectorAll<HTMLElement>("[data-stage-hint]")) {
      hint.textContent = hintText;
    }
    stage.classList.toggle("is-3d-mode", active);
    container.classList.toggle("is-hidden-3d", !active);
    container.setAttribute("aria-busy", String(!!pending));
    spinner.classList.toggle("hidden", !pending);
    toolbar.classList.toggle("hidden", !unlocked);
    mode.textContent = pending ? "取消加载" : active ? "返回 2D" : "切换 3D";
    camera.classList.toggle("hidden", !capabilities?.orbitCamera);
    reset.classList.toggle("hidden", !capabilities?.orbitCamera);
    items.classList.toggle("hidden", !capabilities?.accessories);
    const available = capabilities?.availableAccessories;
    for (const button of items.querySelectorAll("button")) {
      const key = button.dataset.accessory as Accessory;
      const supported = available ? available.includes(key) : key !== "bag";
      button.classList.toggle("hidden", !supported);
      button.setAttribute("aria-pressed", String(accessories[key]));
      const action = accessories[key] ? "摘下" : key === "bag" ? "背上" : "戴上";
      button.title = action + button.getAttribute("aria-label");
    }
    for (const button of camera.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.cameraPreset === preset));
    }
  }

  function fallback(message?: string) {
    pending?.abort();
    pending = undefined;
    if (manager.kind !== "2d-sprite") void manager.activate(new Sprite2DAdapter());
    render();
    if (message) notify(message);
  }

  async function enter() {
    const operation = pending = new AbortController();
    const timeout = window.setTimeout(() => {
      if (pending === operation) fallback("加载超时，已切回 2D");
    }, 60000);
    render();
    try {
      const url = await session(operation.signal);
      if (operation.signal.aborted) return;
      if (!url) {
        unlocked = false;
        fallback("会话已失效，请重新解锁");
        return;
      }
      const adapter = await loadAdapter(url, operation.signal);
      if (operation.signal.aborted) { adapter.dispose(); return; }
      const activated = await manager.activate(adapter);
      if (operation.signal.aborted) { if (manager.kind !== "3d-private") adapter.dispose(); return; }
      if (!activated) return;
      pending = undefined;
      preset = "half";
      manager.setCameraPreset(preset);
      render();
    } catch {
      if (!operation.signal.aborted) {
        fallback("无法加载形象，已切回 2D");
        void refresh();
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  async function refresh() {
    checking?.abort();
    const request = checking = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 10000);
    const url = await session(request.signal).catch(() => null);
    clearTimeout(timeout);
    if (checking !== request) return false;
    checking = undefined;
    if (request.signal.aborted) return false;
    unlocked = !!url;
    if (!unlocked && (pending || manager.kind === "3d-private")) fallback("会话已失效，已切回 2D");
    else render();
    return unlocked;
  }

  function promptUnlock() {
    if (!checking) void refresh();
    if (!unlocked && !dialog.open) {
      error.textContent = "";
      dialog.showModal();
    }
  }
  function handleHash() {
    if (location.hash !== "#avatar") return;
    history.replaceState(history.state, "", location.pathname + location.search);
    promptUnlock();
  }
  window.addEventListener("hashchange", handleHash);
  window.addEventListener("keydown", event => {
    if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      promptUnlock();
    }
  });
  dialog.addEventListener("close", () => form.reset());
  form.querySelector("[type=button]")!.addEventListener("click", () => dialog.close());
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    error.textContent = "";
    const body = JSON.stringify({ passcode: input.value });
    input.value = "";
    try {
      const response = await fetch(api + "unlock", {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok && await refresh()) {
        dialog.close();
        notify("已解锁，可在舞台下方切换形象");
      } else {
        error.textContent = response.status === 429 ? "尝试次数过多，请稍后再试" : "未能解锁，请检查口令或服务配置";
      }
    } catch {
      error.textContent = "暂时无法连接，请稍后再试";
    } finally {
      submit.disabled = false;
      if (dialog.open) input.focus();
    }
  });
  lock.addEventListener("click", async () => {
    checking?.abort();
    checking = undefined;
    lock.disabled = mode.disabled = true;
    fallback();
    try {
      const response = await fetch(api + "logout", { method: "POST", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error();
      unlocked = false;
      render();
      notify("已锁定");
    } catch {
      notify("未能退出会话，请联网后再次锁定");
    } finally {
      lock.disabled = mode.disabled = false;
    }
  });
  mode.addEventListener("click", () => {
    if (pending || manager.kind === "3d-private") fallback();
    else if (unlocked) void enter();
  });
  for (const button of items.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      const key = button.dataset.accessory as Accessory;
      accessories = { ...accessories, [key]: !accessories[key] };
      manager.setAccessories(accessories);
      save(accessories);
      render();
    });
  }
  for (const button of camera.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      preset = button.dataset.cameraPreset as CameraPreset;
      manager.setCameraPreset(preset);
      render();
    });
  }
  reset.addEventListener("click", () => manager.resetOrbit());
  window.addEventListener("pagehide", () => { fallback(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && unlocked && !lock.disabled) void refresh();
  });
  fallback();
  void refresh().then(handleHash);
  return manager;
}
