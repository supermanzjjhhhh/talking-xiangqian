import { expect, test } from "@playwright/test";
import { attachErrorCollector, isLiveMode, STORAGE_KEY, stubTtsRoute } from "./helpers";

test.describe("P0 Chat, Persistence & Block Easter Egg Journeys", () => {
  test("supports text chat via /api/chat, quick prompts, localStorage persistence across reload, and state reset", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip chat mutation journey in read-only live smoke mode");

    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    await page.goto("/", { waitUntil: "networkidle" });

    // Mute to keep headless audio quiet while still exercising full UI flow
    await page.locator("#btn-mute-desktop").click();
    await expect(page.locator("#mute-label-desktop")).toHaveText("静音");

    // 1. Text chat via built Worker /api/chat (served by local Node HTTP bridge)
    const chatResponsePromise = page.waitForResponse(
      (res) => res.url().includes("/api/chat") && res.request().method() === "POST",
    );

    const customPrompt = "今天写代码顺利吗，顺便测一下持久化";
    await page.locator("#chat-input").fill(customPrompt);
    await page.locator("#btn-send").click();

    const chatRes = await chatResponsePromise;
    expect(chatRes.status()).toBe(200);
    const chatBody = (await chatRes.json()) as { ok?: boolean; reply?: string };
    expect(chatBody.ok).toBe(true);
    expect(typeof chatBody.reply).toBe("string");
    expect(chatBody.reply!.length).toBeGreaterThan(0);

    await expect(page.locator("#speech-text")).toHaveText(chatBody.reply!);
    await expect(page.locator("#chat-list")).toContainText(customPrompt);
    await expect(page.locator("#chat-list")).toContainText(chatBody.reply!);

    // 2. Quick prompt starter chip click
    const firstChip = page.locator("#starter-row .starter-chip").first();
    const chipText = (await firstChip.textContent())?.trim() ?? "";
    expect(chipText.length).toBeGreaterThan(0);
    await firstChip.click();
    await expect(page.locator("#chat-list")).toContainText(chipText);

    // Wait for starter reaction reply to finish
    await expect(page.locator("#btn-send")).toBeEnabled();

    // 3. Verify localStorage persistence under talking-xiangqian:v1
    const persistedBeforeReload = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    }, STORAGE_KEY);
    expect(persistedBeforeReload).not.toBeNull();
    expect(persistedBeforeReload.muted).toBe(true);
    expect(
      persistedBeforeReload.messages.some(
        (m: { role: string; content: string }) => m.role === "user" && m.content === customPrompt,
      ),
    ).toBe(true);

    // Reload and confirm persisted state and messages are restored
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("#mute-label-desktop")).toHaveText("静音");
    await expect(page.locator("#chat-list")).toContainText(customPrompt);
    await expect(page.locator("#chat-list")).toContainText(chipText);

    // 4. State reset restores defaults and clears old messages
    await page.locator("#btn-reset").click();
    await expect(page.locator("#mood-display-desktop")).toContainText("65");
    await expect(page.locator("#risk-display-desktop")).toHaveText("15%");
    await expect(page.locator("#speech-text")).toContainText("又重新开始了");
    await expect(page.locator("#chat-list")).not.toContainText(customPrompt);

    const persistedAfterReset = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    }, STORAGE_KEY);
    expect(persistedAfterReset.mood).toBe(65);
    expect(persistedAfterReset.blockRisk).toBe(15);

    errors.assertClean();
  });

  test("pushes block risk to 100% to open #block-overlay and recovers via milk tea unblock", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip block easter egg mutation journey in read-only live smoke mode");

    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    const blockOverlay = page.locator("#block-overlay");
    await expect(blockOverlay).toBeHidden();

    // Repeatedly trigger "叫前姨" until block risk hits 100%
    const qianyiBtn = page.locator('#action-grid-desktop [data-action="qianyi"]');
    for (let i = 0; i < 6; i += 1) {
      const riskText = (await page.locator("#risk-display-desktop").textContent())?.trim();
      if (riskText === "100%") break;
      await qianyiBtn.click();
    }

    await expect(page.locator("#risk-display-desktop")).toHaveText("100%");
    await expect(blockOverlay).toBeVisible();
    await expect(page.locator("#block-pill-text")).toContainText("消息已发出，但被对方拒收了");

    // Sending a message while blocked marks it rejected and updates #block-last-msg
    const rejectedPrompt = "前姨别拉黑我啊";
    await page.locator("#chat-input").fill(rejectedPrompt);
    await page.locator("#btn-send").click();
    await expect(page.locator("#block-last-msg")).toHaveText(rejectedPrompt);
    await expect(page.locator("#chat-list")).toContainText("消息已发出，但被对方拒收了。");

    // Milk tea unblock recovery
    await page.locator("#btn-unblock").click();
    await expect(blockOverlay).toBeHidden();
    await expect(page.locator("#risk-display-desktop")).toHaveText("20%");
    await expect(page.locator("#chat-list")).toContainText("你递了一杯20块奶茶认错");

    errors.assertClean();
  });
});
