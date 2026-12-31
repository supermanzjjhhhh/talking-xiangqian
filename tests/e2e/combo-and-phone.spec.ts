import { expect, test } from "@playwright/test";
import { attachErrorCollectors, mockSilentTts } from "./helpers/testUtils";

test.describe("P1: Combo floating meme feedback & quick-Q&A phone mode", () => {
  test("triggers floating meme text, x3 boost, and 5-hit red-hot rage within 1.8s", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    const headZone = page.locator("#char-rig .hit-zone.zone-head");
    await expect(headZone).toBeVisible();

    // 4 taps spaced 380ms apart (respects 350ms per-zone cooldown & stays within 1.8s combo window)
    for (let i = 0; i < 4; i++) {
      await headZone.click({ force: true });
      await page.waitForTimeout(380);
    }
    await expect(page.locator("#fx-layer .fx-meme-text").first()).toBeVisible();
    await expect(page.locator("#fx-layer .fx-meme-text.is-combo-boost").first()).toBeVisible();

    // 5th tap -> triggers Red-Hot Rage (红温暴走 x5)
    await headZone.click({ force: true });
    const rageMeme = page.locator("#fx-layer .fx-meme-text.is-rage").first();
    await expect(rageMeme).toBeVisible();
    await expect(rageMeme).toContainText("x5");
    await expect(page.locator("#speech-meta")).toContainText("红温暴走");

    errors.assertNoErrors();
  });

  test("enters phone mode, runs 5 zero-API quick Q&A rounds, enforces tomMode exclusivity, and hangs up", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    const forbiddenApiCalls: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("/api/chat") || url.includes("/api/tts")) {
        forbiddenApiCalls.push(url);
      }
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // Turn on tomMode first, then enter phone mode -> tomMode exits automatically
    await page.locator('#action-grid-desktop [data-action="tom"]').click();
    await expect(page.locator("#tom-stage-pill")).toBeVisible();

    await page.locator('#action-grid-desktop [data-action="call"]').click();
    await expect(page.locator("#call-stage-pill")).toBeVisible();
    await expect(page.locator("#tom-stage-pill")).toBeHidden();

    // 5 rounds of quick-Q&A via quick chips and chat form
    const quickChips = page.locator("#starter-row .starter-chip");
    await expect(quickChips.first()).toBeVisible();
    await quickChips.nth(0).click();
    await quickChips.nth(1).click();

    for (let i = 0; i < 3; i++) {
      await page.locator("#chat-input").fill(`今天能暴富吗 ${i + 1}`);
      await page.locator("#btn-send").click();
    }

    await expect(page.locator("#speech-meta")).toContainText("通话秒回");
    expect(forbiddenApiCalls).toHaveLength(0);

    // Hang up via stage pill button
    await page.locator("#btn-call-hangup").click();
    await expect(page.locator("#call-stage-pill")).toBeHidden();
    await expect(page.locator("#speech-meta")).toContainText("已挂断");

    errors.assertNoErrors();
  });
});
