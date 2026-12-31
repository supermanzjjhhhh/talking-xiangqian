// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import personaClientPack from "../../src/data/persona_client_pack.json";
import {
  flushMicrotasks,
  installJsdomPolyfills,
  mountAppDom,
  trackGlobalListeners,
} from "./helpers";

const STORAGE_KEY = "talking-xiangqian:v2";
const LEGACY_STORAGE_KEY = "talking-xiangqian:v1";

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
    vi.setSystemTime(new Date("2026-06-15T12:00:00+08:00"));
    window.history.replaceState({}, "", "/");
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
    expect(saved.version).toBe(2);
    expect(saved.mood).toBe(65);
    expect(saved.blockRisk).toBe(15);
    expect(saved.messages).toHaveLength(2);
    const allTimeGreetingTexts = Object.values(personaClientPack.timeGreetings)
      .flat()
      .map((item) => item.text);
    expect(allTimeGreetingTexts).toContain(saved.messages[1].content);
    expect(saved.profile.streakDays).toBe(1);
    expect(saved.profile.totalVisitDays).toBe(1);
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

  it("requires inline confirmation for #btn-reset, supports undo restore within 8s, and handles dismiss/invalidation edge cases", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 10,
        blockRisk: 100,
        messages: [
          { id: "old-1", role: "user", content: "旧消息", timestamp: 1700000000000 },
          { id: "old-2", role: "assistant", content: "别烦我了", emotion: "annoyed", timestamp: 1700000001000 },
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
    const btnReset = document.getElementById("btn-reset")!;
    const resetBar = document.getElementById("chat-reset-bar")!;
    const confirmView = document.getElementById("chat-reset-confirm-view")!;
    const undoView = document.getElementById("chat-reset-undo-view")!;
    const btnCancel = document.getElementById("btn-reset-cancel")!;
    const btnConfirm = document.getElementById("btn-reset-confirm")!;
    const btnUndo = document.getElementById("btn-reset-undo")!;

    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(false);
    expect(resetBar.classList.contains("hidden")).toBe(true);

    // 1. Clicking #btn-reset opens inline confirm bar without wiping state
    btnReset.click();
    expect(resetBar.classList.contains("hidden")).toBe(false);
    expect(resetBar.dataset.mode).toBe("confirm");
    expect(confirmView.classList.contains("hidden")).toBe(false);
    expect(undoView.classList.contains("hidden")).toBe(true);
    expect(btnReset.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("100%");

    // 2. Clicking #btn-reset again collapses confirm bar without resetting
    btnReset.click();
    expect(resetBar.classList.contains("hidden")).toBe(true);
    expect(btnReset.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("100%");

    // 3. Pressing Escape collapses confirm bar
    btnReset.click();
    expect(resetBar.classList.contains("hidden")).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(resetBar.classList.contains("hidden")).toBe(true);

    // 4. Closing drawer collapses confirm bar
    btnReset.click();
    expect(resetBar.classList.contains("hidden")).toBe(false);
    document.getElementById("btn-close-drawer")!.click();
    expect(resetBar.classList.contains("hidden")).toBe(true);
    // Reopen drawer on desktop
    document.getElementById("btn-drawer-desktop")!.click();

    // 5. Clicking 取消 collapses confirm bar
    btnReset.click();
    btnCancel.click();
    expect(resetBar.classList.contains("hidden")).toBe(true);

    // 6. Confirming reset clears state and displays 8s undo bar
    btnReset.click();
    btnConfirm.click();

    expect(document.getElementById("mood-display-desktop")!.textContent).toBe("😊 65");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("15%");
    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("speech-text")!.textContent).toBe("又重新开始了。你就是太闲。");
    expect(resetBar.classList.contains("hidden")).toBe(false);
    expect(resetBar.dataset.mode).toBe("undo");
    expect(undoView.classList.contains("hidden")).toBe(false);

    let saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.mood).toBe(65);
    expect(saved.blockRisk).toBe(15);
    expect(saved.lastRejectedMsg).toBe("前姨在干嘛呢？");
    expect(saved.messages).toHaveLength(2);
    expect(saved.messages[0].content).toBe("状态与对话已重置");

    // 7. Clicking 撤销 restores previous snapshot, meters, messages, speech bubble, and localStorage
    btnUndo.click();
    expect(resetBar.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("mood-display-desktop")!.textContent).toContain("10");
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("100%");
    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("speech-text")!.textContent).toBe("别烦我了");
    expect(document.getElementById("chat-list")!.textContent).toContain("旧消息");

    saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.mood).toBe(10);
    expect(saved.blockRisk).toBe(100);
    expect(saved.lastRejectedMsg).toBe("被拉黑了");
    expect(saved.messages).toHaveLength(2);
    expect(saved.messages[0].content).toBe("旧消息");

    // 8. Appending a new message while undo is active immediately clears undo bar
    btnReset.click();
    btnConfirm.click();
    expect(resetBar.classList.contains("hidden")).toBe(false);
    expect(resetBar.dataset.mode).toBe("undo");

    document.querySelector<HTMLButtonElement>('[data-action="fortune"]')!.click();
    expect(resetBar.classList.contains("hidden")).toBe(true);

    // 9. Undo bar automatically expires after 8 seconds
    btnReset.click();
    btnConfirm.click();
    expect(resetBar.classList.contains("hidden")).toBe(false);
    vi.advanceTimersByTime(8000);
    expect(resetBar.classList.contains("hidden")).toBe(true);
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

  it("tracks 1.8s combo window, spawns floating meme text with x3/x5, triggers 5-hit rage, and resets after timeout", async () => {
    await bootApp();
    // Mute audio so SFX/TTS run cleanly in jsdom while floating meme text still renders
    document.getElementById("btn-mute-desktop")!.click();

    const fxLayer = document.getElementById("fx-layer")!;
    const dangerFlash = document.getElementById("danger-flash")!;
    const headZone = document.querySelector<HTMLButtonElement>(".hit-zone.zone-head")!;

    // 4 taps spaced 360ms apart (passes 350ms cooldown & stays well within 1.8s combo window)
    for (let i = 1; i <= 4; i++) {
      headZone.click();
      vi.advanceTimersByTime(360);
    }
    const memesBeforeRage = Array.from(fxLayer.querySelectorAll<HTMLElement>(".fx-meme-text"));
    expect(memesBeforeRage.length).toBeGreaterThanOrEqual(2);
    expect(memesBeforeRage.some((el) => el.textContent?.includes("x3") || el.textContent?.includes("x4"))).toBe(true);
    expect(memesBeforeRage.some((el) => el.classList.contains("is-rage"))).toBe(false);

    // 5th tap within 1.8s -> triggers 5-hit Red-Hot Rage (红温暴走)
    headZone.click();
    expect(dangerFlash.classList.contains("is-flashing")).toBe(true);
    const rageNode = fxLayer.querySelector<HTMLElement>(".fx-meme-text.is-rage");
    expect(rageNode).not.toBeNull();
    expect(rageNode!.textContent).toContain("x5");
    expect(document.getElementById("speech-meta")!.textContent).toContain("红温暴走");

    // Wait > 3.2s cooldown & > 1.8s window -> next tap resets combo to 1 (no rage)
    vi.advanceTimersByTime(4000);
    const fortuneBtn = document.querySelector<HTMLButtonElement>('[data-action="fortune"]')!;
    fortuneBtn.click();
    const latestMeme = Array.from(fxLayer.querySelectorAll<HTMLElement>(".fx-meme-text")).at(-1);
    expect(latestMeme).toBeDefined();
    expect(latestMeme!.dataset.combo).toBe("1");
    expect(latestMeme!.classList.contains("is-rage")).toBe(false);

    // Waiting > 1.8s again keeps combo reset at 1
    vi.advanceTimersByTime(2000);
    fortuneBtn.click();
    const afterTimeoutMeme = Array.from(fxLayer.querySelectorAll<HTMLElement>(".fx-meme-text")).at(-1);
    expect(afterTimeoutMeme).toBeDefined();
    expect(afterTimeoutMeme!.dataset.combo).toBe("1");
  });

  it("caps concurrent floating meme text DOM nodes in #fx-layer at 18", async () => {
    await bootApp();
    document.getElementById("btn-mute-desktop")!.click();

    const fxLayer = document.getElementById("fx-layer")!;
    const { spawnFloatingMemeText } = await import("../../src/particles");

    for (let i = 0; i < 25; i++) {
      spawnFloatingMemeText(fxLayer, 120, 120, `梗${i}`, { comboCount: (i % 5) + 1 });
    }
    expect(fxLayer.querySelectorAll(".fx-meme-text").length).toBeLessThanOrEqual(18);
  });

  it("supports quick-Q&A phone mode with zero /api/chat or /api/tts requests, tomMode exclusivity, and clean teardown", async () => {
    await bootApp();

    const tomBtn = document.querySelector<HTMLButtonElement>('[data-action="tom"]')!;
    const callBtn = document.querySelector<HTMLButtonElement>('[data-action="call"]')!;
    const callPill = document.getElementById("call-stage-pill")!;
    const tomPill = document.getElementById("tom-stage-pill")!;
    const hangupBtn = document.getElementById("btn-call-hangup")!;

    // Turn on tomMode first, then enter phone mode -> tomMode automatically turns off
    tomBtn.click();
    expect(tomPill.classList.contains("hidden")).toBe(false);

    callBtn.click();
    expect(callPill.classList.contains("hidden")).toBe(false);
    expect(tomPill.classList.contains("hidden")).toBe(true);
    expect(tomBtn.getAttribute("aria-pressed")).toBe("false");
    expect(callBtn.getAttribute("aria-pressed")).toBe("true");

    // Verify phone mode is session-only and not persisted to localStorage
    const savedDuringCall = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(savedDuringCall.callMode).toBeUndefined();
    expect(savedDuringCall.comboCount).toBeUndefined();

    // Run 5 consecutive quick-call Q&A rounds via quick chips and chat input
    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;
    const starterChips = document.querySelectorAll<HTMLButtonElement>("#starter-row .starter-chip");
    expect(starterChips.length).toBeGreaterThanOrEqual(4);

    starterChips[0].click();
    starterChips[1].click();
    for (let i = 0; i < 3; i++) {
      chatInput.value = `快问问题 ${i + 1}`;
      chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    }
    await flushMicrotasks();

    // Zero /api/chat and zero /api/tts requests during phone mode
    const apiChatCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/chat"));
    const apiTtsCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/tts"));
    expect(apiChatCalls).toHaveLength(0);
    expect(apiTtsCalls).toHaveLength(0);

    // Hangup button exits call mode and shows hangup line
    hangupBtn.click();
    expect(callPill.classList.contains("hidden")).toBe(true);
    expect(callBtn.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById("speech-meta")!.textContent).toContain("已挂断");

    // Re-enter call mode, then turn on tomMode -> call mode exits automatically
    callBtn.click();
    expect(callPill.classList.contains("hidden")).toBe(false);
    tomBtn.click();
    expect(callPill.classList.contains("hidden")).toBe(true);
    expect(tomPill.classList.contains("hidden")).toBe(false);

    // Re-enter call mode, trigger 100% block -> call mode hangs up & floating memes clear
    callBtn.click();
    expect(callPill.classList.contains("hidden")).toBe(false);
    const qianyiBtn = document.querySelector<HTMLButtonElement>('[data-action="qianyi"]')!;
    for (let i = 0; i < 5; i++) {
      qianyiBtn.click();
      vi.advanceTimersByTime(360);
    }
    expect(document.getElementById("block-overlay")!.classList.contains("hidden")).toBe(false);
    expect(callPill.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("fx-layer")!.querySelectorAll(".fx-meme-text")).toHaveLength(0);

    // Reset clears everything cleanly (via inline confirmation)
    document.getElementById("btn-reset")!.click();
    document.getElementById("btn-reset-confirm")!.click();
    expect(callPill.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("fx-layer")!.querySelectorAll(".fx-meme-text")).toHaveLength(0);
  });

  it("locks mutating controls during /api/chat while keeping non-mutating utilities usable", async () => {
    let resolveChat!: (res: Response) => void;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/chat")) {
        return await new Promise<Response>((resolve) => {
          resolveChat = resolve;
        });
      }
      return new Response(null, { status: 404 });
    });

    await bootApp();

    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;
    const btnSend = document.getElementById("btn-send") as HTMLButtonElement;
    const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
    const fortuneBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="fortune"]')!;
    const codexBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="codex"]')!;
    const starterChip = document.querySelector<HTMLButtonElement>("#starter-row .starter-chip")!;
    const headZone = document.querySelector<HTMLButtonElement>('#char-rig .hit-zone[data-zone="head"]')!;

    chatInput.value = "今天行情怎么样";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();

    // Busy phase: chatting
    expect(document.getElementById("app")!.dataset.interactionPhase).toBe("chatting");
    expect(document.getElementById("speech-typing")!.classList.contains("hidden")).toBe(false);
    expect(btnSend.disabled).toBe(true);
    expect(btnMic.disabled).toBe(true);
    expect(fortuneBtn.disabled).toBe(true);
    expect(fortuneBtn.getAttribute("aria-disabled")).toBe("true");
    expect(starterChip.disabled).toBe(true);
    expect(starterChip.getAttribute("aria-disabled")).toBe("true");
    expect(headZone.disabled).toBe(true);
    expect(headZone.getAttribute("aria-disabled")).toBe("true");

    // Non-mutating utilities remain enabled during busy state
    expect(codexBtn.disabled).toBe(false);
    document.getElementById("btn-mute-desktop")!.click();
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");

    document.getElementById("btn-drawer-desktop")!.click();
    expect(document.getElementById("app")!.classList.contains("drawer-collapsed")).toBe(true);
    document.getElementById("btn-drawer-desktop")!.click();
    expect(document.getElementById("app")!.classList.contains("drawer-collapsed")).toBe(false);

    // Codex modal can be opened and searched while busy, but quote cards are disabled
    codexBtn.click();
    expect(document.getElementById("codex-modal")!.classList.contains("hidden")).toBe(false);
    const quoteCard = document.querySelector<HTMLButtonElement>("#codex-grid .quote-card")!;
    expect(quoteCard.disabled).toBe(true);
    expect(quoteCard.getAttribute("aria-disabled")).toBe("true");
    quoteCard.click();
    expect(document.getElementById("speech-typing")!.classList.contains("hidden")).toBe(false);
    document.getElementById("btn-close-codex")!.click();

    // Attempting prop or touch clicks while busy does not change mood/risk or typing bubble
    fortuneBtn.click();
    headZone.click();
    expect(document.getElementById("mood-bar-role")!.getAttribute("aria-valuenow")).toBe("65");
    expect(document.getElementById("risk-bar-role")!.getAttribute("aria-valuenow")).toBe("15");
    expect(document.getElementById("speech-typing")!.classList.contains("hidden")).toBe(false);

    // Resolve chat response -> returns to idle and re-enables controls
    resolveChat(
      new Response(
        JSON.stringify({
          ok: true,
          reply: "别问，问就是吃面。",
          emotion: "annoyed",
          moodDelta: -2,
          blockRiskDelta: 0,
          fallback: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    await flushMicrotasks();
    await flushMicrotasks();

    expect(document.getElementById("app")!.dataset.interactionPhase).toBe("idle");
    expect(btnSend.disabled).toBe(false);
    expect(btnMic.disabled).toBe(false);
    expect(fortuneBtn.disabled).toBe(false);
    expect(starterChip.disabled).toBe(false);
    expect(headZone.disabled).toBe(false);
    expect(document.getElementById("speech-text")!.textContent).toBe("别问，问就是吃面。");
  });

  it("marks failed chat messages, restores draft, filters history, and retries in place without duplication", async () => {
    const chatRequests: Array<{ message: string; history: Array<{ role: string; content: string }> }> = [];
    let attempt = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/chat")) {
        attempt += 1;
        const payload = JSON.parse(String(init?.body ?? "{}")) as {
          message: string;
          history: Array<{ role: string; content: string }>;
        };
        chatRequests.push(payload);
        if (attempt === 1) {
          return new Response(JSON.stringify({ ok: false, error: "upstream_timeout" }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            reply: `收到：${payload.message}`,
            emotion: "talk",
            moodDelta: 2,
            blockRiskDelta: 0,
            fallback: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    await bootApp();

    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;

    // 1. Send free-text message that fails (must not match a local starter prompt)
    chatInput.value = "今天大盘红了还是绿了？";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    await flushMicrotasks();

    // Draft restored to empty chatInput, failed row & retry button rendered
    expect(chatInput.value).toBe("今天大盘红了还是绿了？");
    const failedRow = document.querySelector<HTMLDivElement>("#chat-list .msg-row.user.is-failed")!;
    expect(failedRow).not.toBeNull();
    expect(failedRow.querySelector(".wx-excl-failed")).not.toBeNull();
    expect(failedRow.querySelector(".msg-failed-hint")!.textContent).toBe("发送失败，未计入对话");
    const retryBtn = failedRow.querySelector<HTMLButtonElement>(".msg-retry-btn")!;
    expect(retryBtn.textContent).toBe("重发");

    // Clicking failed bubble restores text even if input was changed
    chatInput.value = "别的草稿";
    failedRow.querySelector<HTMLDivElement>(".msg-bubble")!.click();
    expect(chatInput.value).toBe("今天大盘红了还是绿了？");

    // 2. Sending another message excludes the failed message from API history
    chatInput.value = "换个话题聊聊";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    await flushMicrotasks();

    expect(chatRequests).toHaveLength(2);
    expect(chatRequests[1].message).toBe("换个话题聊聊");
    expect(chatRequests[1].history.some((m) => m.content === "今天大盘红了还是绿了？")).toBe(false);

    // 3. Click inline retry on the failed message -> retries in place without duplicating user entry
    const retryBtnAfter = document.querySelector<HTMLButtonElement>(
      "#chat-list .msg-row.user.is-failed .msg-retry-btn",
    )!;
    retryBtnAfter.click();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(chatRequests).toHaveLength(3);
    expect(chatRequests[2].message).toBe("今天大盘红了还是绿了？");
    expect(chatRequests[2].history.some((m) => m.content === "今天大盘红了还是绿了？")).toBe(false);
    expect(document.querySelectorAll("#chat-list .msg-row.user.is-failed")).toHaveLength(0);

    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    const matchingUserMsgs = saved.messages.filter(
      (m: { role: string; content: string }) => m.role === "user" && m.content === "今天大盘红了还是绿了？",
    );
    expect(matchingUserMsgs).toHaveLength(1);
    expect(matchingUserMsgs[0].status).toBe("sent");
  });

  it("enforces 350ms cooldown on handleAction and handleTouchZone and caps fxLayer particles", async () => {
    await bootApp();

    const fortuneBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="fortune"]')!;
    const fxLayer = document.getElementById("fx-layer")!;
    const headZone = document.querySelector<HTMLButtonElement>('#char-rig .hit-zone[data-zone="head"]')!;

    // Rapid clicks within 350ms only trigger once
    const initialMsgCount = document.getElementById("chat-list")!.children.length;
    for (let i = 0; i < 5; i++) {
      fortuneBtn.click();
    }
    const afterBurstCount = document.getElementById("chat-list")!.children.length;
    // 1 system log + 1 assistant reply = +2
    expect(afterBurstCount - initialMsgCount).toBe(2);
    expect(fxLayer.childElementCount).toBeLessThanOrEqual(48);

    // After 360ms cooldown expires, next click fires again
    vi.advanceTimersByTime(360);
    fortuneBtn.click();
    expect(document.getElementById("chat-list")!.children.length - afterBurstCount).toBe(2);
    expect(fxLayer.childElementCount).toBeLessThanOrEqual(48);

    // Rapid touch zone clicks within 350ms only trigger once
    const beforeTouchCount = document.getElementById("chat-list")!.children.length;
    headZone.click();
    headZone.click();
    headZone.click();
    expect(document.getElementById("chat-list")!.children.length - beforeTouchCount).toBe(1);

    vi.advanceTimersByTime(360);
    headZone.click();
    expect(document.getElementById("chat-list")!.children.length - beforeTouchCount).toBe(2);
  });

  it("locks controls during Talking Tom playback and unlocks when playback finishes", async () => {
    const audioModule = await import("../../src/audio");
    let finishPlayback!: () => void;

    vi.spyOn(audioModule.AudioEngine.prototype, "startRecording").mockResolvedValue({
      stop: async () => ({
        wavBlob: new Blob(["wav"], { type: "audio/wav" }),
        audioBuffer: { duration: 1.2 } as AudioBuffer,
      }),
      cancel: () => {},
    });
    vi.spyOn(audioModule.AudioEngine.prototype, "playTalkingTomRepeat").mockImplementation(
      (_buffer, _onPulse, onEnd) => {
        finishPlayback = onEnd;
      },
    );

    await bootApp();

    // Enable Talking Tom mode
    const tomBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="tom"]')!;
    const fortuneBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="fortune"]')!;
    const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
    const btnSend = document.getElementById("btn-send") as HTMLButtonElement;

    tomBtn.click();
    // Start recording
    btnMic.click();
    await flushMicrotasks();
    // Stop recording -> starts Talking Tom playback
    btnMic.click();
    await flushMicrotasks();

    expect(document.getElementById("app")!.dataset.interactionPhase).toBe("tom_playback");
    expect(btnSend.disabled).toBe(true);
    expect(btnMic.disabled).toBe(true);
    expect(fortuneBtn.disabled).toBe(true);
    expect(document.getElementById("speech-text")!.textContent).toBe("（学舌复读中…）");

    // Clicking prop during playback does not overwrite bubble
    fortuneBtn.click();
    expect(document.getElementById("speech-text")!.textContent).toBe("（学舌复读中…）");

    // Complete playback -> returns to idle
    finishPlayback();
    await flushMicrotasks();

    expect(document.getElementById("app")!.dataset.interactionPhase).toBe("idle");
    expect(btnSend.disabled).toBe(false);
    expect(btnMic.disabled).toBe(false);
    expect(fortuneBtn.disabled).toBe(false);
  });

  it("updates #voice-popover-desc accurately from /api/health models.tts", async () => {
    // Without zipvoice-distill-int8-live
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            name: "向前",
            models: { chat: [], stt: [], tts: ["zipvoice-distill-static", "edge-neural-v2"] },
            quotesCount: 48,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    await bootApp();
    document.getElementById("btn-voice-desktop")!.click();
    const descWithoutLive = document.getElementById("voice-popover-desc")!.textContent!;
    expect(descWithoutLive).toContain("未开启实时真声克隆");
    expect(descWithoutLive).toContain("云端晓雨自动兜底");

    // /api/health is only requested once
    const healthCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/health"));
    expect(healthCalls).toHaveLength(1);
  });

  it("rolls back previewed voice and preserves mute state on #btn-close-voice and Escape", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mood: 65,
        blockRisk: 15,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        accessories: { hat: true, glasses: true },
      }),
    );

    const ttsBodies: Array<{ voice?: string }> = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/tts")) {
        if (init?.body) ttsBodies.push(JSON.parse(String(init.body)));
        return new Response(null, { status: 500 });
      }
      if (url.includes("/api/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            name: "向前",
            models: { chat: [], stt: [], tts: ["zipvoice-distill-static", "edge-neural-v2"] },
            quotesCount: 48,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    await bootApp();
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");

    // Open popover, pick another voice, click preview while muted, then close via #btn-close-voice
    document.getElementById("btn-voice-desktop")!.click();
    const voiceSelect = document.getElementById("voice-select") as HTMLSelectElement;
    voiceSelect.value = "neural:zh-CN-XiaoxiaoNeural";
    document.getElementById("btn-test-voice")!.click();
    await flushMicrotasks();

    expect(ttsBodies[0]?.voice).toBe("zh-CN-XiaoxiaoNeural");
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");

    document.getElementById("btn-close-voice")!.click();
    expect(document.getElementById("voice-popover")!.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");

    // Reopen -> selection must still be "auto"
    document.getElementById("btn-voice-desktop")!.click();
    expect(voiceSelect.value).toBe("auto");

    // Switch again, preview, and dismiss via Escape
    voiceSelect.value = "neural:zh-CN-XiaoyiNeural";
    document.getElementById("btn-test-voice")!.click();
    await flushMicrotasks();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(document.getElementById("voice-popover")!.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("mute-label-desktop")!.textContent).toBe("静音");
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.muted).toBe(true);
    expect(saved.voiceURI).toBe("auto");
  });

  it("shows inline loading and fallback/silent status in #speech-meta and guards against stale speakSeq", async () => {
    vi.useRealTimers();
    let resolveFirstTts!: (res: Response) => void;
    const firstTtsPromise = new Promise<Response>((resolve) => {
      resolveFirstTts = resolve;
    });

    let ttsCall = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/chat")) {
        return new Response(
          JSON.stringify({
            ok: true,
            reply: "第一条未预蒸馏自由测试回复。",
            emotion: "talk",
            moodDelta: 0,
            blockRiskDelta: 0,
            fallback: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/tts")) {
        ttsCall += 1;
        return ttsCall === 1 ? firstTtsPromise : new Response(null, { status: 500 });
      }
      if (url.includes("/api/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            name: "向前",
            models: { chat: [], stt: [], tts: ["zipvoice-distill-static", "edge-neural-v2"] },
            quotesCount: 48,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    await bootApp();

    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;
    const speechMeta = document.getElementById("speech-meta")!;

    chatInput.value = "测试语音加载状态";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));

    // While /api/tts is pending, #speech-meta displays loading status
    await vi.waitFor(() => {
      expect(speechMeta.classList.contains("hidden")).toBe(false);
      expect(speechMeta.textContent).toContain("语音合成中");
      expect(speechMeta.dataset.ttsState).toBe("loading");
    });

    // Fail /api/tts -> jsdom has no speechSynthesis -> silent visual-only mode
    resolveFirstTts(new Response(null, { status: 500 }));
    await vi.waitFor(() => {
      expect(speechMeta.classList.contains("hidden")).toBe(false);
      expect(speechMeta.textContent).toContain("无声口型模式");
      expect(speechMeta.dataset.ttsState).toBe("silent");
    });

    // Reset (with inline confirmation) clears bubble & increments speakSeq so stale callbacks cannot overwrite new state
    document.getElementById("btn-reset")!.click();
    document.getElementById("btn-reset-confirm")!.click();
    expect(speechMeta.classList.contains("hidden")).toBe(true);
    expect(speechMeta.dataset.ttsState).toBeUndefined();
  });

  it("activates New Year 2027 seasonal pack on 2026-12-31 with greeting, starter chips, firework fx, and local instant reply", async () => {
    vi.setSystemTime(new Date("2026-12-31T10:00:00+08:00"));
    await bootApp();

    expect(document.getElementById("app")!.dataset.seasonalPack).toBe("new-year-2027");
    const greeting = document.getElementById("speech-text")!.textContent ?? "";
    expect(greeting).not.toBe("别烦我，有话快说。");

    const chips = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#starter-row .starter-chip"),
    );
    expect(chips.slice(0, 3).map((c) => c.textContent)).toEqual([
      "帮我列个年底拉黑清人名单",
      "抽一支2027毒舌年度签",
      "跨年倒计时祝我发大财",
    ]);
    expect(chips[0].classList.contains("is-seasonal")).toBe(true);

    // 点击「抽一支2027毒舌年度签」本地秒回并触发烟花特效，不请求 /api/chat
    chips[1].click();
    vi.advanceTimersByTime(160);
    await flushMicrotasks();

    const apiChatCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/chat"));
    expect(apiChatCalls).toHaveLength(0);
    expect(document.getElementById("fx-layer")!.querySelectorAll(".fx-firework").length).toBeGreaterThan(0);
    expect(document.getElementById("speech-meta")!.textContent).toContain("2027 毒舌年度签");
  });

  it("activates Spring Festival 2027 pack on 2027-02-10 with coin+redpacket fx and seasonal block egg notes", async () => {
    window.history.replaceState({}, "", "/?seasonalDate=2027-02-10");
    await bootApp();

    expect(document.getElementById("app")!.dataset.seasonalPack).toBe("spring-festival-2027");
    const chips = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#starter-row .starter-chip"),
    );
    expect(chips.slice(0, 3).map((c) => c.textContent)).toEqual([
      "大年初五赛博迎财神",
      "亲戚催婚帮我怼回去",
      "2027羊年怎么薅羊毛",
    ]);

    // 点击「大年初五赛博迎财神」同步触发金币雨 + 红包雨
    chips[0].click();
    vi.advanceTimersByTime(160);
    await flushMicrotasks();

    const fxLayer = document.getElementById("fx-layer")!;
    expect(fxLayer.querySelectorAll(".fx-coin").length).toBeGreaterThan(0);
    expect(fxLayer.querySelectorAll(".fx-redpacket").length).toBeGreaterThan(0);
    expect(fxLayer.querySelectorAll(".fx-coin").length + fxLayer.querySelectorAll(".fx-redpacket").length).toBeLessThanOrEqual(30);

    // 触发拉黑后显示春节专属拒收文案
    const qianyiBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="qianyi"]')!;
    for (let i = 0; i < 6; i++) {
      qianyiBtn.click();
      vi.advanceTimersByTime(360);
    }
    const blockNote = document.getElementById("block-egg-note")!.textContent ?? "";
    expect(blockNote).toMatch(/春节|过年|初五|羊年/);
  });

  it("falls back cleanly to default greeting and starter prompts on non-holiday date 2027-01-05", async () => {
    window.history.replaceState({}, "", "/?seasonalDate=2027-01-05");
    await bootApp();

    expect(document.getElementById("app")!.dataset.seasonalPack).toBeUndefined();
    const allTimeGreetingTexts = Object.values(personaClientPack.timeGreetings)
      .flat()
      .map((item) => item.text);
    expect(allTimeGreetingTexts).toContain(document.getElementById("speech-text")!.textContent);
    const chips = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#starter-row .starter-chip"),
    );
    expect(chips.some((c) => c.classList.contains("is-seasonal"))).toBe(false);
    expect(chips[0].textContent).toBe(personaClientPack.starterPrompts[0]);
  });

  it("displays subtle voice source badges for 预克隆真声, 实时真声, and 兜底音色 in #speech-meta", async () => {
    vi.useRealTimers();
    const audioModule = await import("../../src/audio");

    const speakSpy = vi
      .spyOn(audioModule.AudioEngine.prototype, "speak")
      .mockImplementationOnce((_text, callbacks) => {
        callbacks?.onStateChange?.("playing", "static-clip");
      })
      .mockImplementationOnce((_text, callbacks) => {
        callbacks?.onStateChange?.("playing", "external-clone-hook");
      })
      .mockImplementationOnce((_text, callbacks) => {
        callbacks?.onStateChange?.("playing", "edge-neural:zh-TW-HsiaoYuNeural");
      });

    let chatReplyIndex = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/chat")) {
        chatReplyIndex += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            reply: `自由回复第 ${chatReplyIndex} 句。`,
            emotion: "talk",
            moodDelta: 0,
            blockRiskDelta: 0,
            fallback: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            name: "向前",
            models: { chat: [], stt: [], tts: ["zipvoice-distill-static", "zipvoice-distill-int8-live", "edge-neural-v2"] },
            quotesCount: 48,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    await bootApp();
    const speechMeta = document.getElementById("speech-meta")!;
    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;

    // 1. 预克隆真声（点击名场面）
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="quote"]')!.click();
    expect(speechMeta.classList.contains("hidden")).toBe(false);
    expect(speechMeta.dataset.voiceSource).toBe("precloned");
    expect(speechMeta.querySelector(".speech-voice-source")!.textContent).toBe("预克隆真声");
    expect(speechMeta.querySelector(".speech-voice-source")!.getAttribute("aria-label")).toContain(
      "预克隆真声",
    );

    // 2. 实时真声（自由聊天返回 external-clone-hook）
    chatInput.value = "测试实时真声来源";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => {
      expect(speechMeta.dataset.voiceSource).toBe("live-clone");
      expect(speechMeta.querySelector(".speech-voice-source")!.textContent).toBe("实时真声");
    });

    // 3. 兜底音色（自由聊天返回 edge-neural）
    chatInput.value = "测试兜底音色来源";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => {
      expect(speechMeta.dataset.voiceSource).toBe("fallback");
      expect(speechMeta.querySelector(".speech-voice-source")!.textContent).toBe("兜底音色");
    });

    speakSpy.mockRestore();
  });

  it("handles /api/chat 429 cooldown, duplicate submit debounce, and /api/stt 429 with friendly Chinese toasts", async () => {
    const audioModule = await import("../../src/audio");
    let chatCalls = 0;
    let sttCalls = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/chat")) {
        chatCalls += 1;
        return new Response(
          JSON.stringify({ ok: false, error: "你发得太快啦，先歇几秒再聊。", retryAfterSec: 8 }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": "8",
            },
          },
        );
      }
      if (url.includes("/api/stt")) {
        sttCalls += 1;
        return new Response(
          JSON.stringify({ ok: false, error: "语音识别请求太频繁，稍等几秒再试。", retryAfterSec: 6 }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": "6",
            },
          },
        );
      }
      if (url.includes("/api/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            name: "向前",
            models: { chat: [], stt: [], tts: ["zipvoice-distill-static", "edge-neural-v2"] },
            quotesCount: 48,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    vi.spyOn(audioModule.AudioEngine.prototype, "startRecording").mockResolvedValue({
      stop: async () => ({
        wavBlob: new Blob(["wav-bytes"], { type: "audio/wav" }),
        audioBuffer: { duration: 1.0 } as AudioBuffer,
      }),
      cancel: () => {},
    });

    await bootApp();

    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    const chatForm = document.getElementById("chat-form") as HTMLFormElement;
    const toast = document.getElementById("toast")!;

    // 1. /api/chat 返回 429 -> 展示友好中文提示并进入冷却期
    chatInput.value = "触发限流测试消息一";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    await flushMicrotasks();

    expect(chatCalls).toBe(1);
    expect(toast.textContent).toContain("你发得太快啦");
    expect(document.getElementById("speech-text")!.textContent).toContain("歇 8 秒");

    // 冷却期内再次发送不同消息 -> 被前端节流拦下，不再请求 /api/chat
    chatInput.value = "冷却期内的第二条消息";
    chatForm.dispatchEvent(new Event("submit", { cancelable: true }));
    await flushMicrotasks();
    expect(chatCalls).toBe(1);
    expect(toast.textContent).toContain("秒后再聊");

    // 2. /api/stt 返回 429 -> 展示友好中文提示，冷却期内再次录音不重复请求 /api/stt
    const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
    btnMic.click();
    await flushMicrotasks();
    btnMic.click();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(sttCalls).toBe(1);
    expect(toast.textContent).toContain("语音识别请求太频繁");

    // 冷却期内再次录音停止 -> 被前端 STT 节流拦截
    btnMic.click();
    await flushMicrotasks();
    btnMic.click();
    await flushMicrotasks();
    expect(sttCalls).toBe(1);
    expect(toast.textContent).toContain("语音识别太频繁");

    // 3. 音色试听连点保护
    document.getElementById("btn-voice-desktop")!.click();
    const previewBtn = document.getElementById("btn-test-voice") as HTMLButtonElement;
    previewBtn.click();
    previewBtn.click();
    expect(toast.textContent).toContain("试听点太快啦");
  });

  it("migrates legacy talking-xiangqian:v1 localStorage to v2 while preserving all fields", async () => {
    window.localStorage.setItem(
      LEGACY_STORAGE_KEY,
      JSON.stringify({
        mood: 78,
        blockRisk: 30,
        messages: [
          { id: "v1-1", role: "assistant", content: "旧版历史消息。", timestamp: 1700000000000 },
        ],
        muted: true,
        voiceURI: "neural:zh-CN-XiaoxiaoNeural",
        tomMode: false,
        drawerCollapsed: true,
        lastRejectedMsg: "旧版拒收",
        accessories: { hat: false, glasses: false, bag: true },
      }),
    );

    await bootApp();

    const migrated = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(migrated.version).toBe(2);
    expect(migrated.mood).toBe(78);
    expect(migrated.blockRisk).toBe(30);
    expect(migrated.muted).toBe(true);
    expect(migrated.voiceURI).toBe("neural:zh-CN-XiaoxiaoNeural");
    expect(migrated.drawerCollapsed).toBe(true);
    expect(migrated.accessories).toEqual({ hat: false, glasses: false, bag: true });
    expect(migrated.messages).toHaveLength(1);
    expect(migrated.profile).toMatchObject({
      streakDays: 1,
      totalVisitDays: 1,
      blockedCount: 0,
      milkteaCount: 0,
      unlockedQuoteIds: [],
    });
    expect(document.getElementById("speech-text")!.textContent).toBe("旧版历史消息。");
  });

  it("shows period-specific Beijing greetings for trading, lunch, after_hours, and late_night", async () => {
    const cases = [
      { iso: "2026-04-15T09:30:00+08:00", period: "trading" as const, label: "盘中盯盘" },
      { iso: "2026-04-15T12:15:00+08:00", period: "lunch" as const, label: "午休干饭" },
      { iso: "2026-04-15T15:30:00+08:00", period: "after_hours" as const, label: "收盘摸鱼" },
      { iso: "2026-04-16T01:30:00+08:00", period: "late_night" as const, label: "深夜熬夜" },
    ];

    for (const c of cases) {
      cleanupListeners?.();
      vi.resetModules();
      window.localStorage.clear();
      mountAppDom();
      cleanupListeners = trackGlobalListeners();
      vi.setSystemTime(new Date(c.iso));

      await bootApp();

      const poolTexts = personaClientPack.timeGreetings[c.period].map((item) => item.text);
      const bubbleText = document.getElementById("speech-text")!.textContent!;
      expect(poolTexts).toContain(bubbleText);
      expect(document.getElementById("beijing-period-pill")!.textContent).toBe(c.label);
    }
  });

  it("tracks milktea, block+unblock, and quote unlocks in profile, preserves profile on chat reset, and sends context to /api/chat", async () => {
    vi.setSystemTime(new Date("2026-04-15T10:00:00+08:00"));
    const chatBodies: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/private-avatar/status")) {
        return new Response(JSON.stringify({ unlocked: false }), { status: 200 });
      }
      if (url.includes("/api/chat")) {
        chatBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({
            ok: true,
            reply: "行吧，看盘呢。",
            emotion: "talk",
            blockRiskDelta: 0,
            moodDelta: 2,
            quotedCatchphrase: null,
            modelUsed: "mock",
            fallback: false,
            requestId: "req-profile-1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 2,
        mood: 60,
        blockRisk: 85,
        messages: [],
        muted: true,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        accessories: { hat: true, glasses: true, bag: true },
        profile: {
          firstVisitAt: 1700000000000,
          lastVisitDate: "2026-04-15",
          lastVisitPeriod: "trading",
          streakDays: 2,
          totalVisitDays: 2,
          blockedCount: 0,
          milkteaCount: 0,
          unlockedQuoteIds: [],
        },
      }),
    );

    await bootApp();

    // 1. Send milk tea -> milkteaCount becomes 1
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="milktea"]')!.click();
    vi.advanceTimersByTime(400);

    // 2. Trigger random quote -> unlockedQuoteIds length becomes 1
    document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="quote"]')!.click();
    vi.advanceTimersByTime(400);

    // 3. Push to block 100% -> blockedCount becomes 1
    const qianyiBtn = document.querySelector<HTMLButtonElement>('#action-grid-desktop [data-action="qianyi"]')!;
    qianyiBtn.click();
    vi.advanceTimersByTime(400);
    if (Number(document.getElementById("risk-bar-role")!.getAttribute("aria-valuenow")) < 100) {
      qianyiBtn.click();
      vi.advanceTimersByTime(400);
    }
    expect(document.getElementById("risk-display-desktop")!.textContent).toBe("100%");

    // 4. Unblock with milk tea -> milkteaCount becomes 2
    document.getElementById("btn-unblock")!.click();

    // Open Impression Profile modal and verify displayed stats
    document.getElementById("btn-profile-desktop")!.click();
    expect(document.getElementById("profile-modal")!.classList.contains("hidden")).toBe(false);
    expect(document.getElementById("profile-stat-blocked")!.textContent).toBe("1 次");
    expect(document.getElementById("profile-stat-milktea")!.textContent).toBe("2 杯");
    expect(document.getElementById("profile-stat-quotes")!.textContent).toBe(
      `1 / ${personaClientPack.iconicQuotes.length}`,
    );
    document.getElementById("btn-close-profile")!.click();

    // Send a free chat message and verify /api/chat receives timeContext & userProfileSummary
    const chatInput = document.getElementById("chat-input") as HTMLInputElement;
    chatInput.value = "今天大盘怎么样";
    document.getElementById("chat-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => {
      expect(chatBodies).toHaveLength(1);
    });
    expect(chatBodies[0].timeContext).toEqual({ beijingPeriod: "trading", isWeekend: false });
    expect(chatBodies[0].userProfileSummary).toEqual({
      streakDays: 2,
      blockedCount: 1,
      milkteaCount: 2,
      unlockedQuotesCount: 1,
    });

    // Chat reset clears messages/mood/risk but preserves long-term profile
    document.getElementById("btn-reset")!.click();
    document.getElementById("btn-reset-confirm")!.click();
    const afterReset = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(afterReset.mood).toBe(65);
    expect(afterReset.blockRisk).toBe(15);
    expect(afterReset.profile.blockedCount).toBe(1);
    expect(afterReset.profile.milkteaCount).toBe(2);
    expect(afterReset.profile.unlockedQuoteIds).toHaveLength(1);

    // Explicit clear long-term profile in #profile-modal resets profile counts
    document.getElementById("btn-profile-desktop")!.click();
    document.getElementById("btn-clear-profile")!.click();
    document.getElementById("btn-clear-profile-confirm")!.click();
    const afterClearProfile = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
    expect(afterClearProfile.profile.blockedCount).toBe(0);
    expect(afterClearProfile.profile.milkteaCount).toBe(0);
    expect(afterClearProfile.profile.unlockedQuoteIds).toEqual([]);
  });
});
