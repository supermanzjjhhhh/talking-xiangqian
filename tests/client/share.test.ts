// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushMicrotasks,
  installJsdomPolyfills,
  mountAppDom,
  trackGlobalListeners,
} from "./helpers";

import { LEGACY_STORAGE_KEY, STORAGE_KEY } from "../../src/memoryProfile";

function createDefaultFetchMock() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/private-avatar/status")) {
      return new Response(JSON.stringify({ unlocked: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(null, { status: 404 });
  });
}

function installCanvasMock(): void {
  const grad = { addColorStop: vi.fn() };
  const fakeCtx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    arcTo: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: vi.fn(() => grad),
    createRadialGradient: vi.fn(() => grad),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 24 })),
  } as unknown as CanvasRenderingContext2D;

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fakeCtx);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
    cb(new Blob(["fake-png"], { type: "image/png" }));
  });
}

describe("分享卡片客户端集成：互动统计持久化与多触点预览弹窗", () => {
  let cleanupListeners: (() => void) | null = null;
  let objectUrlSeq = 0;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    installJsdomPolyfills();
    installCanvasMock();
    objectUrlSeq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:share-card-${++objectUrlSeq}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    // 避免 jsdom 中 Image 加载外部路径等待 4s 超时
    vi.stubGlobal(
      "Image",
      class MockImage {
        crossOrigin = "";
        naturalWidth = 0;
        naturalHeight = 0;
        onerror: (() => void) | null = null;
        onload: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onerror?.());
        }
      },
    );

    window.localStorage.clear();
    mountAppDom();
    cleanupListeners = trackGlobalListeners();
    vi.stubGlobal("fetch", createDefaultFetchMock());
  });

  afterEach(() => {
    cleanupListeners?.();
    cleanupListeners = null;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    window.localStorage.clear();
  });

  async function bootApp(): Promise<void> {
    await import("../../src/main");
    await flushMicrotasks();
  }

  it("向后兼容旧版无 stats 存档，并在互动与拉黑/解封时递增持久化统计", async () => {
    window.localStorage.setItem(
      LEGACY_STORAGE_KEY,
      JSON.stringify({
        mood: 50,
        blockRisk: 85,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
      }),
    );

    await bootApp();

    // 发大财、送奶茶、名场面均应递增对应计数
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="fortune"]')!.click();
    vi.advanceTimersByTime(400);
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="milktea"]')!.click();
    vi.advanceTimersByTime(400);
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="quote"]')!.click();
    vi.advanceTimersByTime(400);

    let saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.stats.fortuneCount).toBe(1);
    expect(saved.stats.milkTeaCount).toBe(1);
    expect(saved.stats.quoteCount).toBe(1);
    expect(saved.stats.totalInteractions).toBeGreaterThanOrEqual(3);

    // 连续叫前姨触发 100% 拉黑 -> blockCount + 1
    for (let i = 0; i < 4; i++) {
      const btn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="qianyi"]')!;
      if (btn.disabled) break;
      btn.click();
      vi.advanceTimersByTime(400);
    }

    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.blockRisk).toBe(100);
    expect(saved.stats.blockCount).toBe(1);

    // 递奶茶解封 -> milkTeaCount 再 + 1，且与 profile 计数保持一致
    document.getElementById("btn-unblock")!.click();
    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.stats.milkTeaCount).toBe(2);
    expect(saved.profile.milkteaCount).toBe(2);
    expect(saved.profile.blockedCount).toBe(1);

    // 聊天重置不应误清长期 stats 与 profile 计数
    const interactionsBeforeReset = saved.stats.totalInteractions;
    document.getElementById("btn-reset")!.click();
    document.getElementById("btn-reset-confirm")!.click();
    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.stats.blockCount).toBe(1);
    expect(saved.stats.milkTeaCount).toBe(2);
    expect(saved.stats.fortuneCount).toBe(1);
    expect(saved.stats.quoteCount).toBe(1);
    expect(saved.stats.totalInteractions).toBe(interactionsBeforeReset);
    expect(saved.profile.blockedCount).toBe(1);
    expect(saved.profile.milkteaCount).toBe(2);
  });

  it("支持从工具栏、拉黑弹窗与图鉴卡片打开预览弹窗，切换模板与关闭时及时释放 ObjectURL", async () => {
    vi.useRealTimers();
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 30,
        blockRisk: 100,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨明天喝啥",
      }),
    );

    await bootApp();

    const shareModal = document.getElementById("share-modal")!;
    const previewImg = document.getElementById("share-preview-img") as HTMLImageElement;
    expect(shareModal.classList.contains("hidden")).toBe(true);

    // 1. 从拉黑弹窗点击「晒拉黑通知单」-> 默认选中 block 模板
    document.getElementById("btn-share-block")!.click();
    await vi.waitFor(() => {
      expect(shareModal.classList.contains("hidden")).toBe(false);
      expect(previewImg.src).toContain("blob:share-card-1");
    });

    expect(
      document.querySelector('#share-template-tabs [data-share-template="block"]')!.getAttribute("aria-selected"),
    ).toBe("true");

    // 2. 切换至「2026年度毒舌报告」-> 生成新 URL 并释放旧 URL
    document
      .querySelector<HTMLButtonElement>('#share-template-tabs [data-share-template="report"]')!
      .click();
    await vi.waitFor(() => {
      expect(previewImg.src).toContain("blob:share-card-2");
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:share-card-1");

    // 3. 按 Escape 关闭弹窗 -> 释放当前 URL
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(shareModal.classList.contains("hidden")).toBe(true);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:share-card-2");

    // 4. 解封后打开图鉴，点击卡片上的分享按钮 -> 打开金句海报模板
    document.getElementById("btn-unblock")!.click();
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="codex"]')!.click();
    const firstShareBtn = document.querySelector<HTMLButtonElement>("#codex-grid .quote-share-btn")!;
    expect(firstShareBtn).toBeTruthy();
    firstShareBtn.click();
    await vi.waitFor(() => {
      expect(shareModal.classList.contains("hidden")).toBe(false);
      expect(previewImg.src).toContain("blob:share-card-3");
    });

    expect(document.getElementById("codex-modal")!.classList.contains("hidden")).toBe(true);
    expect(
      document.querySelector('#share-template-tabs [data-share-template="quote"]')!.getAttribute("aria-selected"),
    ).toBe("true");
  });
});
