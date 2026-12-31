// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import personaClientPack from "../../src/data/persona_client_pack.json";
import {
  flushMicrotasks,
  installJsdomPolyfills,
  mountAppDom,
  trackGlobalListeners,
} from "./helpers";

const STORAGE_KEY = "talking-xiangqian:v1";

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

describe("client main state, persistence, codex, voice, and block recovery", () => {
  let cleanupListeners: (() => void) | null = null;
  let fetchMock: ReturnType<typeof createDefaultFetchMock>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    installJsdomPolyfills();
    window.localStorage.clear();
    mountAppDom();
    cleanupListeners = trackGlobalListeners();
    fetchMock = createDefaultFetchMock();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanupListeners?.();
    cleanupListeners = null;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    window.localStorage.clear();
  });

  async function bootApp(): Promise<void> {
    await import("../../src/main");
    await flushMicrotasks();
  }

  it("loads defaults on empty or corrupt localStorage and persists initial greeting", async () => {
    window.localStorage.setItem(STORAGE_KEY, "{not-valid-json");
    await bootApp();

    expect(document.getElementById("mood-display-desktop")!.textContent).toBe("😊 65");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("15%");
    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(true);

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.mood).toBe(65);
    expect(saved.blockRisk).toBe(15);
    expect(saved.messages).toHaveLength(2);
    expect(saved.messages[1].content).toBe("别烦我，有话快说。");
  });

  it("clamps loaded mood/blockRisk, slices messages to 40, and restores persisted UI state", async () => {
    const manyMessages = Array.from({ length: 45 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `消息 ${i}`,
      timestamp: 1700000000000 + i * 1000,
    }));

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 180,
        blockRisk: -10,
        messages: manyMessages,
        muted: true,
        voiceURI: "neural:zh-TW-HsiaoYuNeural",
        tomMode: true,
        drawerCollapsed: true,
        lastRejectedMsg: "自定义拒收消息",
        accessories: { hat: false, glasses: true },
      }),
    );

    await bootApp();

    expect(document.getElementById("mood-display-desktop")!.textContent).toBe("😆 100");
    expect(document.getElementById("mood-bar-role")!.getAttribute("aria-valuenow")).toBe("100");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("0%");
    expect(document.getElementById("risk-bar-role")!.getAttribute("aria-valuenow")).toBe("0");
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");
    expect(document.getElementById("tom-status-desktop")!.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("app")!.classList.contains("drawer-collapsed")).toBe(true);
    expect(document.getElementById("chat-list")!.children).toHaveLength(40);
    expect(document.getElementById("speech-text")!.textContent).toBe("消息 43");
  });

  it("updates mood/block risk, locks non-recovery controls at 100% risk, and recovers via #btn-unblock", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 50,
        blockRisk: 85,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        accessories: { hat: true, glasses: true },
      }),
    );

    await bootApp();

    const blockOverlay = document.getElementById("block-overlay")!;
    expect(blockOverlay.classList.contains("hidden")).toBe(true);

    // Triggering "叫前姨" pushes risk from 85% to 100% and activates #block-overlay
    const qianyiBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="qianyi"]')!;
    qianyiBtn.click();

    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("100%");
    expect(document.getElementById("risk-display-mobile")!.textContent).toBe("100%");
    expect(document.getElementById("mood-display-desktop")!.textContent).toContain("🚫");
    expect(blockOverlay.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("stage")!.classList.contains("is-blocked")).toBe(true);

    // Non-recovery controls in both desktop grid and mobile strip are disabled with aria-disabled="true"
    for (const containerId of ["action-grid-desktop", "action-strip-mobile"]) {
      for (const action of ["fortune", "quote", "qianyi", "tom", "codex"]) {
        const btn = document.querySelector<HTMLButtonElement>(`#${containerId} [data-action="${action}"]`)!;
        expect(btn.disabled).toBe(true);
        expect(btn.getAttribute("aria-disabled")).toBe("true");
      }
      const milkteaBtn = document.querySelector<HTMLButtonElement>(`#${containerId} [data-action="milktea"]`)!;
      expect(milkteaBtn.disabled).toBe(false);
      expect(milkteaBtn.hasAttribute("aria-disabled")).toBe(false);
      expect(milkteaBtn.classList.contains("is-recovery")).toBe(true);
    }

    // Starter chips and composer controls are disabled, and placeholder explains recovery
    const starterChips = Array.from(document.querySelectorAll<HTMLButtonElement>("#starter-row .starter-chip"));
    expect(starterChips.length).toBeGreaterThan(0);
    for (const chip of starterChips) {
      expect(chip.disabled).toBe(true);
      expect(chip.getAttribute("aria-disabled")).toBe("true");
    }

    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const btnSend = document.getElementById("btn-send") as HTMLButtonElement;
    const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;
    expect(chatInput.disabled).toBe(true);
    expect(chatInput.getAttribute("aria-disabled")).toBe("true");
    expect(chatInput.placeholder).toContain("已拉黑");
    expect(btnSend.disabled).toBe(true);
    expect(btnSend.getAttribute("aria-disabled")).toBe("true");
    expect(btnMic.disabled).toBe(true);
    expect(btnMic.getAttribute("aria-disabled")).toBe("true");
    expect(chatForm.classList.contains("is-blocked")).toBe(true);

    // Programmatic form submit while blocked does not append rejected messages or call /api/chat
    const msgCountBeforeSubmit = document.getElementById("chat-list")!.children.length;
    chatInput.value = "前姐我错了";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();

    expect(document.getElementById("chat-list")!.children.length).toBe(msgCountBeforeSubmit);
    expect(document.getElementById("block-last-msg")!.textContent).toBe("前姨在干嘛呢？");
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/api/chat")),
    ).toBe(false);

    // Utility controls remain enabled while blocked
    expect((document.getElementById("btn-mute-desktop") as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById("btn-voice-desktop") as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById("btn-drawer-desktop") as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById("btn-mute-mobile") as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById("btn-voice-mobile") as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById("btn-drawer-mobile") as HTMLButtonElement).disabled).toBe(false);

    // Clicking #btn-unblock recovers with milk tea: risk drops to 20%, mood increases, overlay hides, controls re-enable
    const savedBeforeUnblock = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    document.getElementById("btn-unblock")!.click();

    const savedAfterUnblock = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(savedAfterUnblock.blockRisk).toBe(20);
    expect(savedAfterUnblock.mood).toBeGreaterThan(savedBeforeUnblock.mood);
    expect(blockOverlay.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("stage")!.classList.contains("is-blocked")).toBe(false);
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("20%");
    expect(qianyiBtn.disabled).toBe(false);
    expect(qianyiBtn.hasAttribute("aria-disabled")).toBe(false);
    expect(document.querySelector('#action-grid-desktop [data-action="milktea"]')!.classList.contains("is-recovery")).toBe(false);
    expect(chatInput.disabled).toBe(false);
    expect(chatInput.placeholder).toBe("跟向前说点啥，或者点左边麦说话…");
    expect(btnSend.disabled).toBe(false);
    expect(btnMic.disabled).toBe(false);
    expect(chatForm.classList.contains("is-blocked")).toBe(false);
    for (const chip of starterChips) {
      expect(chip.disabled).toBe(false);
    }
  });

  it("routes 送奶茶 to handleUnblock when blocked and restores normal milktea behavior after unblock", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 10,
        blockRisk: 100,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        accessories: { hat: true, glasses: true },
      }),
    );

    await bootApp();

    const blockOverlay = document.getElementById("block-overlay")!;
    const milkteaBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="milktea"]')!;
    expect(blockOverlay.classList.contains("hidden")).toBe(false);
    expect(milkteaBtn.disabled).toBe(false);
    expect(milkteaBtn.classList.contains("is-recovery")).toBe(true);

    // Click 送奶茶 while blocked -> executes handleUnblock
    milkteaBtn.click();

    expect(blockOverlay.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("20%");
    expect(milkteaBtn.classList.contains("is-recovery")).toBe(false);
    expect(document.getElementById("chat-list")!.textContent).toContain("你递了一杯20块奶茶认错，向前把你放出来了");

    // Subsequent click on 送奶茶 executes normal milktea action
    milkteaBtn.click();
    expect(document.getElementById("chat-list")!.textContent).toContain("你转了 ￥20.00 请向前喝奶茶");
  });

  it("closes #codex-modal and cleanly cancels active mic recording when entering blocked state", async () => {
    const cancelSpy = vi.fn();
    const stopSpy = vi.fn();
    const { AudioEngine } = await import("../../src/audio");
    vi.spyOn(AudioEngine.prototype, "startRecording").mockResolvedValue({
      stop: stopSpy,
      cancel: cancelSpy,
    });

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 50,
        blockRisk: 85,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        accessories: { hat: true, glasses: true },
      }),
    );

    await bootApp();

    // Start recording and open codex modal before hitting 100% block risk
    const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
    btnMic.click();
    await flushMicrotasks();
    expect(btnMic.classList.contains("is-recording")).toBe(true);

    const codexBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="codex"]')!;
    const codexModal = document.getElementById("codex-modal")!;
    codexBtn.click();
    expect(codexModal.classList.contains("hidden")).toBe(false);

    // Trigger 100% block risk via 叫前姨
    const qianyiBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="qianyi"]')!;
    qianyiBtn.click();

    expect(codexModal.classList.contains("hidden")).toBe(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).not.toHaveBeenCalled();
    expect(btnMic.classList.contains("is-recording")).toBe(false);
    expect(btnMic.disabled).toBe(true);
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes("/api/stt")),
    ).toBe(false);
  });

  it("resets mood, block risk, messages, and localStorage via #btn-reset", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 10,
        blockRisk: 100,
        messages: [
          { id: "old-1", role: "user", content: "旧消息", timestamp: 1700000000000 },
        ],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "被拉黑了",
        accessories: { hat: true, glasses: true },
      }),
    );

    await bootApp();
    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(false);

    document.getElementById("btn-reset")!.click();

    expect(document.getElementById("mood-display-desktop")!.textContent).toBe("😊 65");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("15%");
    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("speech-text")!.textContent).toBe("又重新开始了。你就是太闲。");

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.mood).toBe(65);
    expect(saved.blockRisk).toBe(15);
    expect(saved.lastRejectedMsg).toBe("前姨在干嘛呢？");
    expect(saved.messages).toHaveLength(2);
    expect(saved.messages[0].content).toBe("状态与对话已重置");
  });

  it("filters #codex-modal quotes by category tab and search input", async () => {
    await bootApp();

    const codexModal = document.getElementById("codex-modal")!;
    const codexCount = document.getElementById("codex-count")!;
    const codexTabs = document.getElementById("codex-tabs")!;
    const codexGrid = document.getElementById("codex-grid")!;
    const codexSearch = document.getElementById("codex-search") as HTMLInputElement;

    expect(codexModal.classList.contains("hidden")).toBe(true);

    document.querySelector<HTMLButtonElement>('[data-action="codex"]')!.click();
    expect(codexModal.classList.contains("hidden")).toBe(false);

    const totalQuotes = personaClientPack.iconicQuotes.length;
    expect(codexCount.textContent).toBe(`(${totalQuotes})`);
    expect(codexGrid.querySelectorAll(".quote-card")).toHaveLength(totalQuotes);

    // Filter by category tab
    const firstCategory = personaClientPack.iconicQuotes[0].category;
    const expectedInCategory = personaClientPack.iconicQuotes.filter(
      (q) => q.category === firstCategory,
    ).length;
    const categoryTab = Array.from(codexTabs.querySelectorAll<HTMLButtonElement>(".codex-tab")).find(
      (btn) => btn.textContent === firstCategory,
    )!;
    categoryTab.click();

    const activeCategoryTab = Array.from(
      codexTabs.querySelectorAll<HTMLButtonElement>(".codex-tab"),
    ).find((btn) => btn.textContent === firstCategory)!;
    expect(activeCategoryTab.getAttribute("aria-selected")).toBe("true");
    expect(codexGrid.querySelectorAll(".quote-card")).toHaveLength(expectedInCategory);
    expect(codexCount.textContent).toBe(`(${expectedInCategory} / ${totalQuotes})`);

    // Reset to "全部" and filter by keyword search
    const allTab = Array.from(codexTabs.querySelectorAll<HTMLButtonElement>(".codex-tab")).find(
      (btn) => btn.textContent === "全部",
    )!;
    allTab.click();

    codexSearch.value = "奶茶";
    codexSearch.dispatchEvent(new Event("input"));
    const cardsAfterSearch = codexGrid.querySelectorAll(".quote-card");
    expect(cardsAfterSearch.length).toBeGreaterThan(0);
    expect(cardsAfterSearch.length).toBeLessThan(totalQuotes);

    // Non-matching search shows empty state
    codexSearch.value = "不可能存在的关键词xyz";
    codexSearch.dispatchEvent(new Event("input"));
    expect(codexGrid.querySelectorAll(".quote-card")).toHaveLength(0);
    expect(codexGrid.querySelector(".codex-empty")!.textContent).toContain("没搜到相关名场面");

    // Clicking a matching quote closes modal and updates speech bubble
    codexSearch.value = "";
    codexSearch.dispatchEvent(new Event("input"));
    codexGrid.querySelector<HTMLButtonElement>(".quote-card")!.click();
    expect(codexModal.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("speech-text")!.textContent).toBe(
      personaClientPack.iconicQuotes[0].text,
    );
  });

  it("persists #voice-popover selection, mute toggle, and repeat (tom) toggle", async () => {
    await bootApp();

    // Voice popover open, select neural voice, save
    const voicePopover = document.getElementById("voice-popover")!;
    const voiceSelect = document.getElementById("voice-select") as HTMLSelectElement;
    document.getElementById("btn-voice-desktop")!.click();
    expect(voicePopover.classList.contains("hidden")).toBe(false);
    expect(voiceSelect.options.length).toBeGreaterThan(1);

    voiceSelect.value = "neural:zh-CN-XiaoxiaoNeural";
    document.getElementById("btn-save-voice")!.click();
    expect(voicePopover.classList.contains("hidden")).toBe(true);

    let saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.voiceURI).toBe("neural:zh-CN-XiaoxiaoNeural");

    // Mute toggle
    document.getElementById("btn-mute-desktop")!.click();
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");
    expect(
      document.querySelector("#btn-mute-desktop .icon-sound-on")!.classList.contains("hidden"),
    ).toBe(true);
    expect(
      document.querySelector("#btn-mute-desktop .icon-sound-off")!.classList.contains("hidden"),
    ).toBe(false);

    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.muted).toBe(true);

    // Repeat (Talking Tom) toggle
    const tomBtn = document.querySelector<HTMLButtonElement>('[data-action="tom"]')!;
    tomBtn.click();
    expect(tomBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.getElementById("tom-status-desktop")!.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("tom-stage-pill")!.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("btn-mic")!.classList.contains("is-tom")).toBe(true);

    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.tomMode).toBe(true);

    // Toggle repeat back off
    tomBtn.click();
    expect(tomBtn.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById("tom-status-desktop")!.classList.contains("hidden")).toBe(true);
    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.tomMode).toBe(false);
  });
});
