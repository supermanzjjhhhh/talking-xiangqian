import { expect, test } from "@playwright/test";
import { attachErrorCollectors, isLiveMode } from "./helpers/testUtils";

test.describe("P1: Audio / Voice pipeline & controls", () => {
  test("pre-cloned quotes hit local /audio/* static clip without calling /api/tts", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    const audioRequests: Array<{ url: string; status: number }> = [];
    let ttsRequestCount = 0;

    await page.route("**/api/tts", async (route) => {
      ttsRequestCount += 1;
      await route.fulfill({ status: 204, body: "" });
    });

    page.on("response", (res) => {
      if (res.url().includes("/audio/")) {
        audioRequests.push({ url: res.url(), status: res.status() });
      }
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // Open Codex and click the first pre-cloned quote ("别烦我，等下我又拉黑。")
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    await expect(page.locator("#codex-modal")).toBeVisible();
    await page.locator("#codex-grid .quote-card").first().click();

    await expect
      .poll(() => audioRequests.length, { timeout: 5_000 })
      .toBeGreaterThan(0);

    expect(audioRequests[0].url).toMatch(/\/audio\/.+\.mp3$/);
    expect(audioRequests[0].status).toBe(200);
    expect(ttsRequestCount).toBe(0);

    errors.assertNoErrors();
  });

  test("free chat calls /api/tts and keeps UI responsive when /api/tts fails with 500", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip mocked /api/chat and /api/tts 500 test in read-only live mode");

    const errors = attachErrorCollectors(page, {
      allowConsoleError: /status of 500/i,
    });
    const ttsPayloads: Array<{ text?: string; emotion?: string }> = [];

    await page.route("**/api/chat", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          ok: true,
          reply: "这是一条未预蒸馏的自由测试回复。",
          emotion: "talk",
          moodDelta: 1,
          blockRiskDelta: 0,
          fallback: false,
        }),
      });
    });

    await page.route("**/api/tts", async (route) => {
      const data = route.request().postDataJSON() as { text?: string; emotion?: string } | null;
      if (data) ttsPayloads.push(data);
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "Simulated TTS failure" }),
      });
    });

    await page.goto("/", { waitUntil: "networkidle" });

    await page.locator("#chat-input").fill("聊聊今天行情");
    await page.locator("#btn-send").click();

    await expect(page.locator("#speech-text")).toHaveText("这是一条未预蒸馏的自由测试回复。");
    await expect.poll(() => ttsPayloads.length, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(ttsPayloads[0].text).toContain("这是一条未预蒸馏的自由测试回复");

    // UI must remain interactive (send button enabled, props clickable) after TTS 500
    await expect(page.locator("#btn-send")).toBeEnabled();
    await page.locator('#action-grid-desktop [data-action="fortune"]').click();
    await expect(page.locator("#fx-layer .fx-coin").first()).toBeVisible();

    errors.assertNoErrors();
  });

  test("supports mute toggle, #voice-popover switch/preview/save, and repeater mode toggle", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    const previewVoices: string[] = [];

    await page.route("**/api/tts", async (route) => {
      const data = route.request().postDataJSON() as { voice?: string } | null;
      if (data?.voice) previewVoices.push(data.voice);
      await route.fulfill({ status: 204, body: "" });
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // 1. Mute toggle
    const muteBtn = page.locator("#btn-mute-desktop");
    const muteLabel = page.locator("#mute-label-desktop");
    await expect(muteLabel).toHaveText("有声");
    await muteBtn.click();
    await expect(muteLabel).toHaveText("静音");

    // 2. Voice popover: open, verify accurate /api/health copy, transactional preview & cancel rollback, then save
    await page.locator("#btn-voice-desktop").click();
    const popover = page.locator("#voice-popover");
    await expect(popover).toBeVisible();
    await expect(page.locator("#voice-popover-desc")).toContainText("云端晓雨自动兜底");

    const voiceSelect = page.locator("#voice-select");
    await voiceSelect.selectOption("neural:zh-CN-XiaoxiaoNeural");
    await page.locator("#btn-test-voice").click();

    await expect.poll(() => previewVoices.length, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(previewVoices[0]).toBe("zh-CN-XiaoxiaoNeural");
    // Preview must NOT unmute the user
    await expect(muteLabel).toHaveText("静音");

    // Closing via #btn-close-voice rolls back to original voice & preserves mute state
    await page.locator("#btn-close-voice").click();
    await expect(popover).toBeHidden();
    await expect(muteLabel).toHaveText("静音");

    // Reopen, confirm original selection restored, then switch and save
    await page.locator("#btn-voice-desktop").click();
    await expect(voiceSelect).toHaveValue("auto");
    await voiceSelect.selectOption("neural:zh-CN-XiaoxiaoNeural");
    await page.locator("#btn-save-voice").click();
    await expect(popover).toBeHidden();
    await expect(page.locator("#toast")).toContainText("声线设置已保存");
    await expect(muteLabel).toHaveText("静音");

    const savedState = await page.evaluate(() => {
      const raw = window.localStorage.getItem("talking-xiangqian:v1");
      return raw ? JSON.parse(raw) : null;
    });
    expect(savedState?.voiceURI).toBe("neural:zh-CN-XiaoxiaoNeural");
    expect(savedState?.muted).toBe(true);

    // 3. Repeater mode (Talking Tom) toggle UI state
    const tomBtn = page.locator('#action-grid-desktop [data-action="tom"]');
    await expect(tomBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#tom-status-desktop")).toBeHidden();
    await expect(page.locator("#tom-stage-pill")).toBeHidden();

    await tomBtn.click();
    await expect(tomBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#tom-status-desktop")).toBeVisible();
    await expect(page.locator("#tom-stage-pill")).toBeVisible();
    await expect(page.locator("#btn-mic")).toHaveClass(/is-tom/);

    await tomBtn.click();
    await expect(tomBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#tom-stage-pill")).toBeHidden();

    errors.assertNoErrors();
  });

  test("/api/stt contract rejects invalid payloads with HTTP 400", async ({ request }) => {
    test.skip(isLiveMode, "Skip /api/stt POST contract tests in read-only live smoke mode");

    // Invalid JSON payload
    const badJson = await request.post("/api/stt", {
      headers: { "Content-Type": "application/json" },
      data: "not-valid-json",
    });
    expect(badJson.status()).toBe(400);
    const badJsonBody = (await badJson.json()) as { ok?: boolean; error?: string };
    expect(badJsonBody.ok).toBe(false);

    // Unsupported Content-Type
    const badType = await request.post("/api/stt", {
      headers: { "Content-Type": "text/plain" },
      data: "hello",
    });
    expect(badType.status()).toBe(400);
    const badTypeBody = (await badType.json()) as { ok?: boolean; error?: string };
    expect(badTypeBody.ok).toBe(false);

    // Empty audio/wav body
    const emptyWav = await request.post("/api/stt", {
      headers: { "Content-Type": "audio/wav" },
      data: Buffer.alloc(0),
    });
    expect(emptyWav.status()).toBe(400);
    const emptyWavBody = (await emptyWav.json()) as { ok?: boolean; error?: string };
    expect(emptyWavBody.ok).toBe(false);
  });

  test("shows subtle voice source badges (预克隆真声 / 实时真声 / 兜底音色) and friendly 429 feedback", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip mocked voice-source and 429 E2E test in read-only live mode");

    const errors = attachErrorCollectors(page, {
      allowConsoleError: /status of 429/i,
    });

    // 构造极简合法静音 WAV，确保 Chromium Web Audio / HTMLAudioElement 都能正常触发 playing
    const makeTinyWavBuffer = () => {
      const numSamples = 1600;
      const buf = Buffer.alloc(44 + numSamples * 2);
      buf.write("RIFF", 0);
      buf.writeUInt32LE(36 + numSamples * 2, 4);
      buf.write("WAVE", 8);
      buf.write("fmt ", 12);
      buf.writeUInt32LE(16, 16);
      buf.writeUInt16LE(1, 20);
      buf.writeUInt16LE(1, 22);
      buf.writeUInt32LE(8000, 24);
      buf.writeUInt32LE(16000, 28);
      buf.writeUInt16LE(2, 32);
      buf.writeUInt16LE(16, 34);
      buf.write("data", 36);
      buf.writeUInt32LE(numSamples * 2, 40);
      return buf;
    };
    const tinyWav = makeTinyWavBuffer();

    let chatCall = 0;
    await page.route("**/api/chat", async (route) => {
      chatCall += 1;
      if (chatCall === 3) {
        await route.fulfill({
          status: 429,
          contentType: "application/json; charset=utf-8",
          headers: { "Retry-After": "6" },
          body: JSON.stringify({
            ok: false,
            error: "你发得太快啦，先歇几秒再聊。",
            retryAfterSec: 6,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          ok: true,
          reply:
            chatCall === 1
              ? "这是第一条走实时真声克隆的自由回复。"
              : "这是第二条走云端兜底音色的自由回复。",
          emotion: "talk",
          moodDelta: 1,
          blockRiskDelta: 0,
          fallback: false,
        }),
      });
    });

    let ttsCall = 0;
    await page.route("**/api/tts", async (route) => {
      ttsCall += 1;
      await route.fulfill({
        status: 200,
        contentType: "audio/wav",
        headers: {
          "X-TTS-Engine":
            ttsCall === 1 ? "external-clone-hook" : "edge-neural:zh-TW-HsiaoYuNeural",
        },
        body: tinyWav,
      });
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // 1. 预克隆真声：点击名场面图鉴中的预蒸馏语录
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    await page.locator("#codex-grid .quote-card").first().click();
    await expect(page.locator("#speech-meta")).toHaveAttribute("data-voice-source", "precloned");
    await expect(page.locator("#speech-meta .speech-voice-source")).toHaveText("预克隆真声");

    // 2. 实时真声：自由聊天返回 X-TTS-Engine: external-clone-hook
    await page.locator("#chat-input").fill("测一下实时真声标签");
    await page.locator("#btn-send").click();
    await expect(page.locator("#speech-meta")).toHaveAttribute("data-voice-source", "live-clone");
    await expect(page.locator("#speech-meta .speech-voice-source")).toHaveText("实时真声");

    // 3. 兜底音色：自由聊天返回 X-TTS-Engine: edge-neural:*
    await page.locator("#chat-input").fill("测一下兜底音色标签");
    await page.locator("#btn-send").click();
    await expect(page.locator("#speech-meta")).toHaveAttribute("data-voice-source", "fallback");
    await expect(page.locator("#speech-meta .speech-voice-source")).toHaveText("兜底音色");

    // 4. 服务端 429 限流友好提示
    await page.locator("#chat-input").fill("触发限流提示");
    await page.locator("#btn-send").click();
    await expect(page.locator("#toast")).toContainText("你发得太快啦");
    await expect(page.locator("#speech-text")).toContainText("歇 6 秒");

    errors.assertNoErrors();
  });
});
