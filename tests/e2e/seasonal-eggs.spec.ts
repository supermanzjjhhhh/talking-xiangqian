import { expect, test } from "@playwright/test";
import { attachErrorCollectors, isLiveMode, mockSilentTts } from "./helpers/testUtils";

test.describe("P1: Seasonal easter egg engine (2027 New Year & Spring Festival)", () => {
  test("activates 2027 New Year pack on 2026-12-31 with seasonal starters, instant local reply, and firework/coin fx", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip seasonalDate query override verification in read-only live mode");

    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    let chatApiCalled = false;
    await page.route("**/api/chat*", async (route) => {
      chatApiCalled = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          ok: true,
          reply: "普通自由聊天正常透传。",
          emotion: "talk",
          moodDelta: 2,
          blockRiskDelta: 0,
          fallback: false,
        }),
      });
    });

    await page.goto("/?seasonalDate=2026-12-31", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    await expect(page.locator("#app")).toHaveAttribute("data-seasonal-pack", "new-year-2027");
    await expect(page.locator("#speech-text")).not.toHaveText("别烦我，有话快说。");

    const seasonalChips = page.locator("#starter-row .starter-chip.is-seasonal");
    await expect(seasonalChips).toHaveCount(3);
    await expect(seasonalChips.nth(0)).toHaveText("帮我列个年底拉黑清人名单");
    await expect(seasonalChips.nth(1)).toHaveText("抽一支2027毒舌年度签");
    await expect(seasonalChips.nth(2)).toHaveText("跨年倒计时祝我发大财");

    // 点击「抽一支2027毒舌年度签」触发本地秒回与烟花粒子，不调用 /api/chat
    await seasonalChips.nth(1).click();
    await expect(page.locator("#speech-meta")).toContainText("2027 毒舌年度签");
    await expect(page.locator("#fx-layer .fx-firework").first()).toBeVisible();
    expect(chatApiCalled).toBe(false);

    // 点击「跨年倒计时祝我发大财」触发金币雨特效
    await seasonalChips.nth(2).click();
    await expect(page.locator("#speech-meta")).toContainText("2027 跨年倒计时");
    await expect(page.locator("#fx-layer .fx-coin").first()).toBeVisible();
    expect(chatApiCalled).toBe(false);

    // 普通自由对话仍正常透传 /api/chat
    await page.locator("#chat-input").fill("今晚去吃肠粉还是吃烧烤");
    await page.locator("#btn-send").click();
    await expect(page.locator("#speech-text")).toHaveText("普通自由聊天正常透传。");
    expect(chatApiCalled).toBe(true);

    errors.assertNoErrors();
  });

  test("activates 2027 Spring Festival pack on 2027-02-10 with coin+redpacket fx and seasonal block egg", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip seasonalDate query override verification in read-only live mode");

    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    let chatApiCalled = false;
    await page.route("**/api/chat*", async (route) => {
      chatApiCalled = true;
      await route.fulfill({ status: 500, body: "unexpected chat call" });
    });

    await page.goto("/?seasonalDate=2027-02-10", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    await expect(page.locator("#app")).toHaveAttribute(
      "data-seasonal-pack",
      "spring-festival-2027",
    );

    const seasonalChips = page.locator("#starter-row .starter-chip.is-seasonal");
    await expect(seasonalChips).toHaveCount(3);
    await expect(seasonalChips.nth(0)).toHaveText("大年初五赛博迎财神");
    await expect(seasonalChips.nth(1)).toHaveText("亲戚催婚帮我怼回去");
    await expect(seasonalChips.nth(2)).toHaveText("2027羊年怎么薅羊毛");

    // 触发大年初五迎财神：同时播放金币雨与红包雨
    await seasonalChips.nth(0).click();
    await expect(page.locator("#speech-meta")).toContainText("初五赛博迎财神");
    await expect(page.locator("#fx-layer .fx-coin").first()).toBeVisible();
    await expect(page.locator("#fx-layer .fx-redpacket").first()).toBeVisible();
    expect(chatApiCalled).toBe(false);

    // 连续叫前姨触发拉黑，验证春节专属拒收文案
    const qianyiBtn = page.locator('#action-grid-desktop [data-action="qianyi"]');
    for (let i = 0; i < 8; i++) {
      const risk = Number(await page.locator("#risk-bar-role").getAttribute("aria-valuenow"));
      if (risk >= 100) break;
      await qianyiBtn.click();
      await page.waitForTimeout(370);
    }
    await expect(page.locator("#block-overlay")).toBeVisible();
    await expect(page.locator("#block-egg-note")).toContainText(/春节|过年|初五|羊年/);

    errors.assertNoErrors();
  });

  test("falls back cleanly to default greeting and starters on non-holiday date 2027-01-05", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip seasonalDate query override verification in read-only live mode");

    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/?seasonalDate=2027-01-05", { waitUntil: "networkidle" });

    await expect(page.locator("#app")).not.toHaveAttribute("data-seasonal-pack", /.+/);
    await expect(page.locator("#speech-text")).toHaveText(/.+/);
    await expect(page.locator("#speech-meta")).toContainText("北京时间");
    await expect(page.locator("#starter-row .starter-chip.is-seasonal")).toHaveCount(0);
    await expect(page.locator("#starter-row .starter-chip").first()).toHaveText(
      "今天小赚还是吃面？",
    );

    errors.assertNoErrors();
  });
});
