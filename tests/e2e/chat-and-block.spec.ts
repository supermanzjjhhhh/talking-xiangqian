import { expect, test } from "@playwright/test";
import { attachErrorCollectors, isLiveMode, mockSilentTts } from "./helpers/testUtils";

test.describe("P0: Core chat & Blocked / Rejected Easter egg loop", () => {
  test("sends text message and quick starter, updates meters, persists via localStorage, and resets state", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip mocked chat & localStorage persistence flow in read-only live mode");

    const errors = attachErrorCollectors(page);
    let chatRequestPayload: { message?: string; mood?: number; blockRisk?: number } | null = null;

    await page.route("**/api/chat", async (route) => {
      chatRequestPayload = route.request().postDataJSON() as {
        message?: string;
        mood?: number;
        blockRisk?: number;
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          ok: true,
          reply: "行吧，测试通过了，别烦我。",
          emotion: "laugh",
          moodDelta: 8,
          blockRiskDelta: -5,
          fallback: false,
        }),
      });
    });
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // Baseline meters: mood 65, risk 15%
    await expect(page.locator("#mood-bar-role")).toHaveAttribute("aria-valuenow", "65");
    await expect(page.locator("#risk-bar-role")).toHaveAttribute("aria-valuenow", "15");

    // 1. Send free-text message -> hits mocked /api/chat
    const testPrompt = "Playwright 自动化测试你好";
    await page.locator("#chat-input").fill(testPrompt);
    await page.locator("#btn-send").click();

    await expect(page.locator("#speech-text")).toHaveText("行吧，测试通过了，别烦我。");
    await expect(page.locator("#chat-list")).toContainText(testPrompt);
    await expect(page.locator("#chat-list")).toContainText("行吧，测试通过了，别烦我。");
    expect(chatRequestPayload?.message).toBe(testPrompt);

    // Mood +8 => 73, blockRisk -5 => 10
    await expect(page.locator("#mood-bar-role")).toHaveAttribute("aria-valuenow", "73");
    await expect(page.locator("#mood-display-desktop")).toContainText("73");
    await expect(page.locator("#risk-bar-role")).toHaveAttribute("aria-valuenow", "10");
    await expect(page.locator("#risk-display-desktop")).toHaveText("10%");

    // 2. Click a quick starter chip
    const firstStarter = page.locator("#starter-row .starter-chip").first();
    const starterText = (await firstStarter.textContent())?.trim() ?? "";
    expect(starterText.length).toBeGreaterThan(0);

    const beforeBubble = await page.locator("#speech-text").textContent();
    await firstStarter.click();
    await expect(page.locator("#chat-list")).toContainText(starterText);
    await expect(page.locator("#speech-text")).not.toHaveText(beforeBubble ?? "");

    const expectedSpeechAfterStarter = (await page.locator("#speech-text").textContent()) ?? "";
    const expectedMoodAfterStarter = await page
      .locator("#mood-bar-role")
      .getAttribute("aria-valuenow");
    const expectedRiskAfterStarter = await page
      .locator("#risk-bar-role")
      .getAttribute("aria-valuenow");

    // 3. Reload page -> state persists via localStorage
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("#speech-text")).toHaveText(expectedSpeechAfterStarter);
    await expect(page.locator("#chat-list")).toContainText(testPrompt);
    await expect(page.locator("#chat-list")).toContainText(starterText);
    await expect(page.locator("#mood-bar-role")).toHaveAttribute(
      "aria-valuenow",
      expectedMoodAfterStarter!,
    );
    await expect(page.locator("#risk-bar-role")).toHaveAttribute(
      "aria-valuenow",
      expectedRiskAfterStarter!,
    );

    // 4. Reset requires inline confirmation, supports undo, and clears state on confirm
    await page.locator("#btn-reset").click();
    await expect(page.locator("#chat-reset-bar")).toBeVisible();
    await expect(page.locator("#chat-list")).toContainText(testPrompt);

    await page.locator("#btn-reset-confirm").click();
    await expect(page.locator("#mood-bar-role")).toHaveAttribute("aria-valuenow", "65");
    await expect(page.locator("#risk-bar-role")).toHaveAttribute("aria-valuenow", "15");
    await expect(page.locator("#speech-text")).toHaveText("又重新开始了。你就是太闲。");
    await expect(page.locator("#chat-list")).not.toContainText(testPrompt);
    await expect(page.locator("#btn-reset-undo")).toBeVisible();

    // Undo restores prior state
    await page.locator("#btn-reset-undo").click();
    await expect(page.locator("#chat-reset-bar")).toBeHidden();
    await expect(page.locator("#chat-list")).toContainText(testPrompt);
    await expect(page.locator("#mood-bar-role")).toHaveAttribute(
      "aria-valuenow",
      expectedMoodAfterStarter!,
    );

    // Confirm reset again to leave state reset
    await page.locator("#btn-reset").click();
    await page.locator("#btn-reset-confirm").click();
    await expect(page.locator("#mood-bar-role")).toHaveAttribute("aria-valuenow", "65");
    await expect(page.locator("#risk-bar-role")).toHaveAttribute("aria-valuenow", "15");
    await expect(page.locator("#speech-text")).toHaveText("又重新开始了。你就是太闲。");
    await expect(page.locator("#chat-list")).not.toContainText(testPrompt);

    errors.assertNoErrors();
  });

  test("triggers WeChat block overlay at 100% risk via 叫前姨 and unblocks with milk tea", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    let chatCalledWhileBlocked = false;
    await page.route("**/api/chat", async (route) => {
      chatCalledWhileBlocked = true;
      await route.fulfill({ status: 500, body: "should not be called while blocked" });
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    const qianyiBtn = page.locator('#action-grid-desktop [data-action="qianyi"]');
    const blockOverlay = page.locator("#block-overlay");
    await expect(blockOverlay).toBeHidden();

    // Repeatedly click "叫前姨" until block-risk hits 100%
    for (let i = 0; i < 8; i++) {
      const risk = Number(await page.locator("#risk-bar-role").getAttribute("aria-valuenow"));
      if (risk >= 100) break;
      await qianyiBtn.click();
    }

    await expect(page.locator("#risk-bar-role")).toHaveAttribute("aria-valuenow", "100");
    await expect(page.locator("#risk-display-desktop")).toHaveText("100%");
    await expect(page.locator("#mood-display-desktop")).toContainText("🚫");
    await expect(page.locator("#stage")).toHaveClass(/is-blocked/);
    await expect(blockOverlay).toBeVisible();
    await expect(page.locator("#block-pill-text")).toHaveText("消息已发出，但被对方拒收了。");

    // Sending a message while blocked marks it rejected locally without hitting /api/chat
    await page.locator("#chat-input").fill("别拉黑我呀");
    await page.locator("#btn-send").click();
    await expect(page.locator("#block-last-msg")).toHaveText("别拉黑我呀");
    await expect(page.locator("#chat-list .wx-excl")).toBeVisible();
    expect(chatCalledWhileBlocked).toBe(false);

    // Click "递杯20块奶茶认错 / 求放出来" to unblock and restore interaction
    await page.locator("#btn-unblock").click();
    await expect(blockOverlay).toBeHidden();
    await expect(page.locator("#stage")).not.toHaveClass(/is-blocked/);
    await expect(page.locator("#risk-bar-role")).toHaveAttribute("aria-valuenow", "20");
    await expect(page.locator("#risk-display-desktop")).toHaveText("20%");
    await expect(page.locator("#fx-layer .fx-milktea").first()).toBeVisible();

    // Interaction is restored
    const bubbleAfterUnblock = await page.locator("#speech-text").textContent();
    await page.locator('#action-grid-desktop [data-action="quote"]').click();
    await expect(page.locator("#speech-text")).not.toHaveText(bubbleAfterUnblock ?? "");

    errors.assertNoErrors();
  });
});
