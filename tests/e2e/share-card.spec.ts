import { expect, test } from "@playwright/test";
import { attachErrorCollectors, mockSilentTts } from "./helpers/testUtils";

test.describe("P1: 9:16 三模板分享卡片引擎 (#share-modal)", () => {
  test("支持从工具栏打开分享弹窗、无缝切换三套 1080x1920 模板并下载 PNG", async ({ page }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // 先触发两次互动积累战绩数据
    await page.locator('#action-grid-desktop [data-action="fortune"]').click();
    await page.waitForTimeout(380);
    await page.locator('#action-grid-desktop [data-action="milktea"]').click();

    // 点击工具栏「分享」按钮打开弹窗
    await page.locator("#btn-share-desktop").click();
    const shareModal = page.locator("#share-modal");
    await expect(shareModal).toBeVisible();

    const previewImg = page.locator("#share-preview-img");
    await expect(previewImg).toHaveAttribute("src", /^blob:/);

    // 校验生成的 9:16 图像真实逻辑尺寸为 1080x1920
    const quoteDims = await previewImg.evaluate((el: HTMLImageElement) => ({
      w: el.naturalWidth,
      h: el.naturalHeight,
    }));
    expect(quoteDims).toEqual({ w: 1080, h: 1920 });

    // 切换至「微信拉黑通知单」模板
    const prevSrc = await previewImg.getAttribute("src");
    const blockTab = page.locator('#share-template-tabs [data-share-template="block"]');
    await blockTab.click();
    await expect(blockTab).toHaveAttribute("aria-selected", "true");
    await expect(previewImg).not.toHaveAttribute("src", prevSrc ?? "");

    // 切换至「2026年度毒舌报告」模板
    const blockSrc = await previewImg.getAttribute("src");
    const reportTab = page.locator('#share-template-tabs [data-share-template="report"]');
    await reportTab.click();
    await expect(reportTab).toHaveAttribute("aria-selected", "true");
    await expect(previewImg).not.toHaveAttribute("src", blockSrc ?? "");

    // 点击下载按钮触发 PNG 文件下载
    const downloadPromise = page.waitForEvent("download");
    await page.locator("#btn-share-download").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^xiangqian-report-\d{8}\.png$/);

    // 关闭弹窗
    await page.locator("#btn-close-share").click();
    await expect(shareModal).toBeHidden();

    errors.assertNoErrors();
  });

  test("支持从名场面图鉴卡片与 100% 拉黑弹窗一键生成对应模板卡片", async ({ page }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // 1. 图鉴卡片分享按钮 -> 打开金句海报模板
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    await expect(page.locator("#codex-modal")).toBeVisible();
    await page.locator("#codex-grid .quote-share-btn").first().click();

    await expect(page.locator("#codex-modal")).toBeHidden();
    await expect(page.locator("#share-modal")).toBeVisible();
    await expect(
      page.locator('#share-template-tabs [data-share-template="quote"]'),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#share-preview-img")).toHaveAttribute("src", /^blob:/);
    await page.locator("#btn-close-share").click();

    // 2. 触发 100% 拉黑彩蛋 -> 点击「晒拉黑通知单」打开拉黑模板
    const qianyiBtn = page.locator('#action-grid-desktop [data-action="qianyi"]');
    for (let i = 0; i < 8; i++) {
      const risk = Number(await page.locator("#risk-bar-role").getAttribute("aria-valuenow"));
      if (risk >= 100) break;
      await qianyiBtn.click();
      await page.waitForTimeout(370);
    }

    await expect(page.locator("#block-overlay")).toBeVisible();
    await page.locator("#btn-share-block").click();
    await expect(page.locator("#share-modal")).toBeVisible();
    await expect(
      page.locator('#share-template-tabs [data-share-template="block"]'),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#share-preview-img")).toHaveAttribute("src", /^blob:/);

    errors.assertNoErrors();
  });
});
