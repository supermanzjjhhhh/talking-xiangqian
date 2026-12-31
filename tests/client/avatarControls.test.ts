// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarAdapter, AvatarCallbacks } from "../../src/avatar/types";
import {
  flushMicrotasks,
  installJsdomPolyfills,
  mountAppDom,
  trackGlobalListeners,
} from "./helpers";

const mockStage3DInstances: Array<{ dispose: ReturnType<typeof vi.fn>; url: string }> = [];

let mockAvailableAccessories: readonly ("hat" | "glasses" | "bag")[] | undefined;

vi.mock("../../src/character3d/stage3d", () => {
  class FakeCharacterStage3D implements AvatarAdapter {
    readonly kind = "3d-private" as const;
    get capabilities() {
      return {
        orbitCamera: true,
        accessories: true,
        ...(mockAvailableAccessories ? { availableAccessories: mockAvailableAccessories } : {}),
        customUpload: false,
      };
    }
    dispose = vi.fn();
    constructor(public readonly url: string) {
      mockStage3DInstances.push({ dispose: this.dispose, url });
    }
    async mount(_host: HTMLElement, _callbacks: AvatarCallbacks) {}
    setEmotion() {}
    setSpeaking() {}
    setMouthPulse() {}
    setTomRepeating() {}
    setBlocked() {}
    triggerTapBounce() {}
    triggerReaction() {}
    setAccessories() {}
    setCameraPreset() {}
    resetOrbit() {}
  }
  return { CharacterStage3D: FakeCharacterStage3D };
});

import { setupStage } from "../../src/avatar/controls";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("avatar controls (#avatar-dialog, unlock errors, and 2D fallback)", () => {
  let cleanupListeners: (() => void) | null = null;

  beforeEach(() => {
    installJsdomPolyfills();
    mountAppDom();
    mockStage3DInstances.length = 0;
    mockAvailableAccessories = undefined;
    window.history.replaceState(null, "", "/");
    cleanupListeners = trackGlobalListeners();
  });

  afterEach(() => {
    cleanupListeners?.();
    cleanupListeners = null;
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("keeps #avatar-dialog closed and #stage-3d-toolbar hidden on public boot", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ unlocked: false }));
    vi.stubGlobal("fetch", fetchMock);

    const stage = document.getElementById("stage")!;
    const notify = vi.fn();
    const save = vi.fn();
    const manager = setupStage(stage, vi.fn(), notify, { hat: true, glasses: true, bag: true }, save);
    await flushMicrotasks();

    const dialog = document.getElementById("avatar-dialog") as HTMLDialogElement;
    const toolbar = document.getElementById("stage-3d-toolbar")!;

    expect(dialog.open).toBe(false);
    expect(toolbar.classList.contains("hidden")).toBe(true);
    expect(manager.kind).toBe("2d-sprite");
    expect(stage.classList.contains("is-3d-mode")).toBe(false);
  });

  it("opens #avatar-dialog on Ctrl+Alt+P and surfaces error messages on rejected unlock calls", async () => {
    let unlockMode: "unauthorized" | "rate-limited" | "network" = "unauthorized";

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/private-avatar/status")) {
        return jsonResponse({ unlocked: false });
      }
      if (url.endsWith("/api/private-avatar/unlock")) {
        if (unlockMode === "unauthorized") return jsonResponse({ error: "invalid" }, 401);
        if (unlockMode === "rate-limited") return jsonResponse({ error: "too_many" }, 429);
        throw new Error("network_down");
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const stage = document.getElementById("stage")!;
    setupStage(stage, vi.fn(), vi.fn(), { hat: true, glasses: true, bag: true }, vi.fn());
    await flushMicrotasks();

    const dialog = document.getElementById("avatar-dialog") as HTMLDialogElement;
    const form = dialog.querySelector("form")!;
    const input = form.querySelector<HTMLInputElement>("input")!;
    const alertEl = form.querySelector<HTMLElement>("[role=alert]")!;

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "p", ctrlKey: true, altKey: true, cancelable: true }),
    );
    await flushMicrotasks();
    expect(dialog.open).toBe(true);

    // 401 rejected passcode
    input.value = "wrong-passcode";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    expect(dialog.open).toBe(true);
    expect(alertEl.textContent).toBe("未能解锁，请检查口令或服务配置");
    expect(input.value).toBe("");

    // 429 rate limited
    unlockMode = "rate-limited";
    input.value = "wrong-passcode-2";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    expect(alertEl.textContent).toBe("尝试次数过多，请稍后再试");

    // Network failure
    unlockMode = "network";
    input.value = "wrong-passcode-3";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    expect(alertEl.textContent).toBe("暂时无法连接，请稍后再试");
  });

  it("unlocks 3D mode and falls back to 2D on logout", async () => {
    let unlockedOnServer = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/private-avatar/status")) {
        return jsonResponse(
          unlockedOnServer
            ? { unlocked: true, manifestUrl: "/models/private/manifest.json" }
            : { unlocked: false },
        );
      }
      if (url.endsWith("/api/private-avatar/unlock")) {
        unlockedOnServer = true;
        return jsonResponse({ ok: true });
      }
      if (url.endsWith("/models/private/manifest.json")) {
        return jsonResponse({
          schemaVersion: 1,
          model: "character.glb",
          files: ["character.glb"],
        });
      }
      if (url.endsWith("/api/private-avatar/logout")) {
        unlockedOnServer = false;
        return jsonResponse({ ok: true });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const stage = document.getElementById("stage")!;
    const notify = vi.fn();
    const manager = setupStage(stage, vi.fn(), notify, { hat: true, glasses: true, bag: true }, vi.fn());
    await flushMicrotasks();

    const dialog = document.getElementById("avatar-dialog") as HTMLDialogElement;
    const form = dialog.querySelector("form")!;
    const input = form.querySelector<HTMLInputElement>("input")!;
    const toolbar = document.getElementById("stage-3d-toolbar")!;
    const modeBtn = document.getElementById("stage-mode") as HTMLButtonElement;
    const lockBtn = document.getElementById("stage-lock") as HTMLButtonElement;

    // Open via #avatar hash and submit valid passcode
    window.location.hash = "#avatar";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await flushMicrotasks();
    expect(dialog.open).toBe(true);

    input.value = "valid-passcode";
    form.dispatchEvent(new Event("submit", { cancelable: true }));

    await vi.waitFor(() => {
      expect(dialog.open).toBe(false);
    });
    expect(toolbar.classList.contains("hidden")).toBe(false);
    expect(notify).toHaveBeenCalledWith("已解锁，可在舞台下方切换形象");

    // Enter 3D mode
    modeBtn.click();
    await vi.waitFor(() => {
      expect(manager.kind).toBe("3d-private");
    });
    expect(stage.classList.contains("is-3d-mode")).toBe(true);
    expect(modeBtn.textContent).toBe("返回 2D");

    // Click lock -> logout -> fallback to 2D and hide toolbar
    lockBtn.click();
    await vi.waitFor(() => {
      expect(toolbar.classList.contains("hidden")).toBe(true);
    });
    expect(manager.kind).toBe("2d-sprite");
    expect(stage.classList.contains("is-3d-mode")).toBe(false);
    expect(notify).toHaveBeenCalledWith("已锁定");
    expect(mockStage3DInstances[0].dispose).toHaveBeenCalled();
  });

  it("falls back to 2D and notifies when session expires on visibilitychange", async () => {
    let unlockedOnServer = true;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/private-avatar/status")) {
        return jsonResponse(
          unlockedOnServer
            ? { unlocked: true, manifestUrl: "/models/private/manifest.json" }
            : { unlocked: false },
        );
      }
      if (url.endsWith("/models/private/manifest.json")) {
        return jsonResponse({
          schemaVersion: 1,
          model: "character.glb",
          files: ["character.glb"],
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const stage = document.getElementById("stage")!;
    const notify = vi.fn();
    const manager = setupStage(stage, vi.fn(), notify, { hat: true, glasses: true, bag: true }, vi.fn());
    await vi.waitFor(() => {
      expect(document.getElementById("stage-3d-toolbar")!.classList.contains("hidden")).toBe(false);
    });

    // Enter 3D mode while unlocked
    document.getElementById("stage-mode")!.click();
    await vi.waitFor(() => {
      expect(manager.kind).toBe("3d-private");
    });

    // Simulate server session expiration and tab becoming visible again
    unlockedOnServer = false;
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(manager.kind).toBe("2d-sprite");
    });

    expect(stage.classList.contains("is-3d-mode")).toBe(false);
    expect(document.getElementById("stage-3d-toolbar")!.classList.contains("hidden")).toBe(true);
    expect(notify).toHaveBeenCalledWith("会话已失效，已切回 2D");
  });

  it("hides bag toolbar toggle on legacy models and shows it when bag_ meshes are present", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/private-avatar/status")) {
        return jsonResponse({ unlocked: true, manifestUrl: "/models/private/manifest.json" });
      }
      if (url.endsWith("/models/private/manifest.json")) {
        return jsonResponse({ schemaVersion: 1, model: "character.glb", files: ["character.glb"] });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Legacy model: only hat and glasses
    mockAvailableAccessories = ["hat", "glasses"];
    const stage = document.getElementById("stage")!;
    const save = vi.fn();
    const manager = setupStage(stage, vi.fn(), vi.fn(), { hat: true, glasses: true, bag: true }, save);
    await vi.waitFor(() => {
      expect(document.getElementById("stage-3d-toolbar")!.classList.contains("hidden")).toBe(false);
    });
    document.getElementById("stage-mode")!.click();
    await vi.waitFor(() => expect(manager.kind).toBe("3d-private"));

    const bagBtn = document.querySelector<HTMLButtonElement>('[data-accessory="bag"]')!;
    expect(bagBtn.classList.contains("hidden")).toBe(true);

    // Re-enter with v2 model that includes bag_
    document.getElementById("stage-mode")!.click();
    mockAvailableAccessories = ["hat", "glasses", "bag"];
    document.getElementById("stage-mode")!.click();
    await vi.waitFor(() => expect(manager.kind).toBe("3d-private"));

    expect(bagBtn.classList.contains("hidden")).toBe(false);
    expect(bagBtn.getAttribute("aria-pressed")).toBe("true");
    bagBtn.click();
    expect(bagBtn.getAttribute("aria-pressed")).toBe("false");
    expect(save).toHaveBeenCalledWith({ hat: true, glasses: true, bag: false });
  });

  it("syncs [data-stage-hint] text by mode and marks #stage as .has-tapped-zone after tapping a hit zone", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/private-avatar/status")) {
        return jsonResponse({ unlocked: true, manifestUrl: "/models/private/manifest.json" });
      }
      if (url.endsWith("/models/private/manifest.json")) {
        return jsonResponse({
          schemaVersion: 1,
          model: "character.glb",
          files: ["character.glb"],
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const stage = document.getElementById("stage")!;
    const onTouchZone = vi.fn();
    const manager = setupStage(stage, onTouchZone, vi.fn(), { hat: true, glasses: true, bag: true }, vi.fn());
    await vi.waitFor(() => {
      expect(document.getElementById("stage-3d-toolbar")!.classList.contains("hidden")).toBe(false);
    });

    const hints = Array.from(document.querySelectorAll<HTMLElement>("[data-stage-hint]"));
    expect(hints.length).toBeGreaterThanOrEqual(2);
    for (const hint of hints) {
      expect(hint.textContent).not.toContain("拖拽");
      expect(hint.textContent).not.toContain("缩放");
    }

    // Tapping a 2D hit-zone marks #stage with .has-tapped-zone
    expect(stage.classList.contains("has-tapped-zone")).toBe(false);
    stage.querySelector<HTMLButtonElement>(".hit-zone[data-zone='head']")!.click();
    expect(stage.classList.contains("has-tapped-zone")).toBe(true);
    expect(onTouchZone).toHaveBeenCalledWith("head", expect.any(Number), expect.any(Number));

    // Entering 3D mode updates all [data-stage-hint] elements to include 3D controls
    const modeBtn = document.getElementById("stage-mode") as HTMLButtonElement;
    modeBtn.click();
    await vi.waitFor(() => {
      expect(manager.kind).toBe("3d-private");
    });
    for (const hint of hints) {
      expect(hint.textContent).toContain("拖拽");
      expect(hint.textContent).toContain("缩放");
    }

    // Returning to 2D restores 2D tap-only hint text
    modeBtn.click();
    await vi.waitFor(() => {
      expect(manager.kind).toBe("2d-sprite");
    });
    for (const hint of hints) {
      expect(hint.textContent).not.toContain("拖拽");
      expect(hint.textContent).not.toContain("缩放");
    }
  });
});
