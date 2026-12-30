import { expect, test, type ConsoleMessage } from "@playwright/test";

const isLiveMode = Boolean(process.env.PLAYWRIGHT_BASE_URL?.trim());

/**
 * Filter out known benign headless Chromium console noise (e.g., WebGL software
 * fallback or audio autoplay policy messages) while keeping real runtime errors.
 */
function isBenignHeadlessError(message: ConsoleMessage): boolean {
  const text = message.text();
  return (
    /WebGL|SwiftShader|ANGLE|GPU process|software WebGL/i.test(text) ||
    /play\(\) failed because the user didn't interact|AudioContext was not allowed to start|NotAllowedError/i.test(
      text,
    )
  );
}

test.describe("Talking Xiangqian E2E Smoke & Interaction Suite", () => {
  test("loads homepage with HTTP 200 and zero uncaught runtime errors", async ({ page }) => {
    const pageErrors: Error[] = [];
    const consoleErrors: string[] = [];

    page.on("pageerror", (error) => {
      pageErrors.push(error);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error" && !isBenignHeadlessError(msg)) {
        consoleErrors.push(msg.text());
      }
    });

    const response = await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(response, "Expected an HTTP response for /").not.toBeNull();
    expect(response!.status()).toBe(200);

    await expect(page).toHaveTitle(/会说话的向前|Talking Xiangqian/);
    await expect(page.locator("#app")).toBeVisible();
    await expect(page.locator(".brand-title")).toHaveText("会说话的向前");

    // Allow initial async bootstrap (e.g. /api/private-avatar/status) to settle.
    await page.waitForLoadState("networkidle");

    expect(pageErrors, `Unexpected pageerror(s): ${pageErrors.map((e) => e.message).join("; ")}`).toEqual([]);
    expect(consoleErrors, `Unexpected console.error(s): ${consoleErrors.join("; ")}`).toEqual([]);
  });

  test("health endpoint responds with valid JSON", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);

    const body = (await res.json()) as {
      ok?: boolean;
      name?: string;
      quotesCount?: number;
      models?: { chat?: string[]; stt?: string[]; tts?: string[] };
    };
    expect(body.ok).toBe(true);
    expect(typeof body.name).toBe("string");
    expect(body.quotesCount).toBeGreaterThan(0);
    expect(Array.isArray(body.models?.chat)).toBe(true);
  });

  test("renders core UI controls and initializes character stage", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });

    // Status meters & badges
    await expect(page.locator("#corpus-badge")).toContainText("条真实语料蒸馏");
    await expect(page.locator("#mood-display-desktop")).toBeVisible();
    await expect(page.locator("#risk-display-desktop")).toBeVisible();

    // Action buttons
    for (const action of ["fortune", "milktea", "quote", "qianyi", "tom", "codex"]) {
      await expect(page.locator(`#action-grid-desktop [data-action="${action}"]`)).toBeVisible();
    }

    // Composer & starter chips & chat log
    await expect(page.locator("#chat-input")).toBeVisible();
    await expect(page.locator("#btn-send")).toBeVisible();
    await expect(page.locator("#chat-panel")).toBeVisible();
    const starterChips = page.locator("#starter-row .starter-chip");
    expect(await starterChips.count()).toBeGreaterThan(0);

    // Stage & 3D host container / active character visual
    const stage = page.locator("#stage");
    await expect(stage).toBeVisible();
    await expect(page.locator("#stage-3d-host")).toBeAttached();

    const is3dActive = await stage.evaluate((el) => el.classList.contains("is-3d-mode"));
    if (is3dActive) {
      await expect(page.locator("#stage-3d-host canvas")).toBeVisible();
    } else {
      const activeSprite = page.locator("#char-rig .char-sprite.is-active");
      await expect(activeSprite).toBeVisible();
      const loaded = await activeSprite.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      );
      expect(loaded).toBe(true);
    }
  });

  test("supports safe client-side UI interactions without spamming external APIs", async ({ page }) => {
    // Intercept /api/tts so button clicks never trigger external TTS quota usage.
    await page.route("**/api/tts", async (route) => {
      await route.fulfill({
        status: 204,
        body: "",
      });
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // Mute toggle
    const muteBtn = page.locator("#btn-mute-desktop");
    const muteLabel = page.locator("#mute-label-desktop");
    await expect(muteLabel).toHaveText("有声");
    await muteBtn.click();
    await expect(muteLabel).toHaveText("静音");

    // Trigger a safe local action ("送奶茶") and verify speech bubble + chat log update
    const beforeCountText = await page.locator("#chat-count-label").textContent();
    await page.locator('#action-grid-desktop [data-action="milktea"]').click();
    await expect(page.locator("#speech-text")).not.toBeEmpty();
    await expect(page.locator("#chat-count-label")).not.toHaveText(beforeCountText ?? "");

    // Open Iconic Quotes Codex modal, search, and close
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    const codexModal = page.locator("#codex-modal");
    await expect(codexModal).toBeVisible();
    const initialCards = await page.locator("#codex-grid .quote-card").count();
    expect(initialCards).toBeGreaterThan(0);

    await page.locator("#codex-search").fill("奶茶");
    const filteredCards = await page.locator("#codex-grid .quote-card").count();
    expect(filteredCards).toBeGreaterThan(0);
    expect(filteredCards).toBeLessThanOrEqual(initialCards);

    await page.locator("#btn-close-codex").click();
    await expect(codexModal).toBeHidden();

    // Open and close Voice Popover
    await page.locator("#btn-voice-desktop").click();
    await expect(page.locator("#voice-popover")).toBeVisible();
    await page.locator("#btn-close-voice").click();
    await expect(page.locator("#voice-popover")).toBeHidden();
  });

  test("handles chat submission via mocked /api/chat and /api/tts", async ({ page }) => {
    test.skip(isLiveMode, "Skip chat submission flow in read-only live smoke mode");

    let chatRequestPayload: { message?: string } | null = null;

    await page.route("**/api/chat", async (route) => {
      const raw = route.request().postData();
      chatRequestPayload = raw ? (JSON.parse(raw) as { message?: string }) : null;
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          ok: true,
          reply: "行吧，测试通过了，别烦我。",
          emotion: "talk",
          moodDelta: 2,
          blockRiskDelta: 0,
          fallback: false,
        }),
      });
    });

    await page.route("**/api/tts", async (route) => {
      await route.fulfill({
        status: 204,
        body: "",
      });
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // Mute first to keep audio silent in headless Chromium
    await page.locator("#btn-mute-desktop").click();

    const testPrompt = "Playwright 自动化测试你好";
    await page.locator("#chat-input").fill(testPrompt);
    await page.locator("#btn-send").click();

    await expect(page.locator("#speech-text")).toHaveText("行吧，测试通过了，别烦我。");
    await expect(page.locator("#chat-list")).toContainText(testPrompt);
    await expect(page.locator("#chat-list")).toContainText("行吧，测试通过了，别烦我。");
    expect(chatRequestPayload?.message).toBe(testPrompt);
  });
});
