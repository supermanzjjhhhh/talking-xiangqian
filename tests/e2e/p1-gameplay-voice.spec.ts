import { expect, test } from "@playwright/test";
import {
  attachErrorCollector,
  createSilentWavBuffer,
  isLiveMode,
  STORAGE_KEY,
  stubTtsRoute,
} from "./helpers";

test.describe("P1 Gameplay, Codex, Audio & Voice Controls", () => {
  test("prop buttons and body hit zones trigger reactions and update speech bubble", async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // Exercise prop buttons: fortune, milktea, quote, qianyi
    for (const action of ["fortune", "milktea", "quote", "qianyi"] as const) {
      const prevCount = await page.locator("#chat-count-label").textContent();
      await page.locator(`#action-grid-desktop [data-action="${action}"]`).click();
      await expect(page.locator("#speech-text")).not.toBeEmpty();
      await expect(page.locator("#chat-count-label")).not.toHaveText(prevCount ?? "");
    }

    // Exercise all four 2D body hit zones: head, face, body, feet
    for (const zone of ["head", "face", "body", "feet"] as const) {
      const prevCount = await page.locator("#chat-count-label").textContent();
      const zoneBtn = page.locator(`#char-rig .hit-zone[data-zone="${zone}"]`);
      await expect(zoneBtn).toBeVisible();
      await zoneBtn.click();
      await expect(page.locator("#speech-text")).not.toBeEmpty();
      await expect(page.locator("#chat-count-label")).not.toHaveText(prevCount ?? "");
    }

    errors.assertClean();
  });

  test("#codex-modal supports keyword search, category filtering, and local /audio/* quote playback", async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    const audioResponses: Array<{ url: string; status: number }> = [];
    page.on("response", (res) => {
      if (res.url().includes("/audio/")) {
        audioResponses.push({ url: res.url(), status: res.status() });
      }
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // Open Codex modal
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    const modal = page.locator("#codex-modal");
    await expect(modal).toBeVisible();

    const totalCards = await page.locator("#codex-grid .quote-card").count();
    expect(totalCards).toBeGreaterThanOrEqual(40);

    // Category filter
    const tabs = page.locator("#codex-tabs [role='tab']");
    expect(await tabs.count()).toBeGreaterThan(2);
    const secondTab = tabs.nth(1);
    const categoryName = (await secondTab.textContent())?.trim() ?? "";
    await secondTab.click();
    await expect(secondTab).toHaveAttribute("aria-selected", "true");
    const categoryCount = await page.locator("#codex-grid .quote-card").count();
    expect(categoryCount).toBeGreaterThan(0);
    expect(categoryCount).toBeLessThan(totalCards);
    await expect(page.locator("#codex-grid .quote-card .quote-cat").first()).toHaveText(categoryName);

    // Switch back to "全部" and keyword search
    await tabs.first().click();
    await page.locator("#codex-search").fill("拉黑");
    const searchCount = await page.locator("#codex-grid .quote-card").count();
    expect(searchCount).toBeGreaterThan(0);
    expect(searchCount).toBeLessThan(totalCards);

    // Non-matching keyword shows empty state
    await page.locator("#codex-search").fill("肯定搜不到的随机字符串xyz999");
    await expect(page.locator("#codex-grid .codex-empty")).toBeVisible();

    // Clear search, pick first iconic quote with sound enabled, and verify local /audio/* playback request
    await page.locator("#codex-search").fill("");
    const firstCard = page.locator("#codex-grid .quote-card").first();
    const quoteText = (await firstCard.locator(".quote-text").textContent())?.trim() ?? "";
    const audioReqPromise = page.waitForResponse(
      (res) => res.url().includes("/audio/") && res.status() === 200,
    );
    await firstCard.click();

    await expect(modal).toBeHidden();
    await expect(page.locator("#speech-text")).toHaveText(quoteText);
    const audioRes = await audioReqPromise;
    expect(audioRes.status()).toBe(200);
    expect(audioResponses.some((r) => r.status === 200)).toBe(true);

    errors.assertClean();
  });

  test("handles /api/tts upstream error gracefully without console/page crashes", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip TTS error injection in read-only live smoke mode");

    // Browser logs a network error for the intentional 502 response; no JS runtime errors allowed.
    const errors = attachErrorCollector(page, {
      allowConsolePatterns: [/status of 502/i],
    });
    await stubTtsRoute(page, { status: 502 });

    await page.goto("/", { waitUntil: "networkidle" });

    // Switch voice to a neural preset so speak() always calls /api/tts
    await page.locator("#btn-voice-desktop").click();
    await expect(page.locator("#voice-popover")).toBeVisible();
    await page.locator("#voice-select").selectOption("neural:zh-TW-HsiaoYuNeural");
    await page.locator("#btn-save-voice").click();
    await expect(page.locator("#voice-popover")).toBeHidden();

    const ttsResponsePromise = page.waitForResponse(
      (res) => res.url().includes("/api/tts") && res.request().method() === "POST",
    );

    await page.locator("#chat-input").fill("测试语音合成异常兜底");
    await page.locator("#btn-send").click();

    const ttsRes = await ttsResponsePromise;
    expect(ttsRes.status()).toBe(502);

    // UI remains responsive and speech bubble updates normally
    await expect(page.locator("#speech-text")).not.toBeEmpty();
    await expect(page.locator("#btn-send")).toBeEnabled();

    errors.assertClean();
  });

  test("mute toggle, #voice-popover, and repeat mode (复读机) persist state cleanly", async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    await page.goto("/", { waitUntil: "networkidle" });

    // Mute toggle
    await expect(page.locator("#mute-label-desktop")).toHaveText("有声");
    await page.locator("#btn-mute-desktop").click();
    await expect(page.locator("#mute-label-desktop")).toHaveText("静音");
    await page.locator("#btn-mute-desktop").click();
    await expect(page.locator("#mute-label-desktop")).toHaveText("有声");

    // Voice popover open, select, save, and close
    await page.locator("#btn-voice-desktop").click();
    const popover = page.locator("#voice-popover");
    await expect(popover).toBeVisible();
    const optionCount = await page.locator("#voice-select option").count();
    expect(optionCount).toBeGreaterThanOrEqual(3);
    await page.locator("#voice-select").selectOption("browser");
    await page.locator("#btn-save-voice").click();
    await expect(popover).toBeHidden();

    // Repeat mode (复读机) toggle
    const tomBtn = page.locator('#action-grid-desktop [data-action="tom"]');
    await expect(tomBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#tom-status-desktop")).toBeHidden();
    await expect(page.locator("#tom-stage-pill")).toBeHidden();

    await tomBtn.click();
    await expect(tomBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#tom-status-desktop")).toBeVisible();
    await expect(page.locator("#tom-stage-pill")).toBeVisible();

    const saved = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    }, STORAGE_KEY);
    expect(saved.voiceURI).toBe("browser");
    expect(saved.tomMode).toBe(true);

    // Toggle repeat mode off
    await tomBtn.click();
    await expect(tomBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#tom-status-desktop")).toBeHidden();
    await expect(page.locator("#tom-stage-pill")).toBeHidden();

    errors.assertClean();
  });

  test("/api/stt contract accepts synthetic WAV payload and rejects invalid payloads", async ({
    request,
  }) => {
    test.skip(isLiveMode, "Skip /api/stt POST contract check in read-only live smoke mode");

    const wav = createSilentWavBuffer(0.25);
    const res = await request.post("/api/stt", {
      headers: {
        "Content-Type": "audio/wav",
      },
      data: wav,
    });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { ok?: boolean; text?: string; modelUsed?: string };
    expect(body.ok).toBe(true);
    expect(typeof body.text).toBe("string");
    expect(body.text!.length).toBeGreaterThan(0);
    expect(typeof body.modelUsed).toBe("string");

    // Empty body should return 400
    const emptyRes = await request.post("/api/stt", {
      headers: { "Content-Type": "audio/wav" },
      data: Buffer.alloc(0),
    });
    expect(emptyRes.status()).toBe(400);
  });
});
