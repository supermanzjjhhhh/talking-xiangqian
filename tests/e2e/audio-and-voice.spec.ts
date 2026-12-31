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
      const raw = window.localStorage.getItem("talking-xiangqian:v2");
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
});
