import { expect, test } from "@playwright/test";
import { attachErrorCollectors, mockSilentTts } from "./helpers/testUtils";

test.describe("P1: Interactive props & Codex modal (#codex-modal)", () => {
  test("triggers coin rain, milk tea rain, random quote, and body hotspot reactions", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // 1. "发大财" -> spawns coin rain particles and updates bubble/chat
    await page.locator('#action-grid-desktop [data-action="fortune"]').click();
    await expect(page.locator("#fx-layer .fx-coin").first()).toBeVisible();
    await expect(page.locator("#chat-list")).toContainText("金币雨");

    // 2. Raise risk slightly first via "叫前姨", then "送奶茶" lowers risk & boosts mood
    await page.locator('#action-grid-desktop [data-action="qianyi"]').click();
    const riskBeforeMilkTea = Number(
      await page.locator("#risk-bar-role").getAttribute("aria-valuenow"),
    );
    const moodBeforeMilkTea = Number(
      await page.locator("#mood-bar-role").getAttribute("aria-valuenow"),
    );

    await page.locator('#action-grid-desktop [data-action="milktea"]').click();
    await expect(page.locator("#fx-layer .fx-milktea").first()).toBeVisible();
    const riskAfterMilkTea = Number(
      await page.locator("#risk-bar-role").getAttribute("aria-valuenow"),
    );
    const moodAfterMilkTea = Number(
      await page.locator("#mood-bar-role").getAttribute("aria-valuenow"),
    );
    expect(riskAfterMilkTea).toBeLessThan(riskBeforeMilkTea);
    expect(moodAfterMilkTea).toBeGreaterThanOrEqual(moodBeforeMilkTea);

    // 3. "名场面" -> displays random quote with meta line
    await page.locator('#action-grid-desktop [data-action="quote"]').click();
    await expect(page.locator("#speech-text")).not.toBeEmpty();
    await expect(page.locator("#speech-meta")).toBeVisible();
    await expect(page.locator("#speech-meta")).toContainText("·");

    // 4. Body hotspot click reactions (head, face, body, feet)
    for (const zone of ["head", "face", "body", "feet"] as const) {
      const zoneBtn = page.locator(`#char-rig .hit-zone.zone-${zone}`);
      await expect(zoneBtn).toBeVisible();
      await zoneBtn.click({ force: true });
      await expect(page.locator("#fx-layer .fx-ripple").first()).toBeAttached();
      await expect(page.locator("#speech-text")).not.toBeEmpty();
    }

    errors.assertNoErrors();
  });

  test("supports #codex-modal search, category tabs, quote stage trigger, and close", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // Open modal
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    const modal = page.locator("#codex-modal");
    await expect(modal).toBeVisible();

    const totalCards = await page.locator("#codex-grid .quote-card").count();
    expect(totalCards).toBeGreaterThan(0);
    await expect(page.locator("#codex-count")).toHaveText(`(${totalCards})`);

    // Keyword search
    await page.locator("#codex-search").fill("奶茶");
    const searchedCount = await page.locator("#codex-grid .quote-card").count();
    expect(searchedCount).toBeGreaterThan(0);
    expect(searchedCount).toBeLessThan(totalCards);
    await expect(page.locator("#codex-count")).toHaveText(`(${searchedCount} / ${totalCards})`);

    // Clear search
    await page.locator("#codex-search").fill("");
    await expect(page.locator("#codex-grid .quote-card")).toHaveCount(totalCards);

    // Category tab filtering
    const tabs = page.locator("#codex-tabs .codex-tab");
    const tabCount = await tabs.count();
    expect(tabCount).toBeGreaterThan(1);

    const secondTab = tabs.nth(1);
    const chosenCategory = (await secondTab.textContent())?.trim() ?? "";
    await secondTab.click();
    await expect(secondTab).toHaveAttribute("aria-selected", "true");

    const catLabels = await page.locator("#codex-grid .quote-card .quote-cat").allTextContents();
    expect(catLabels.length).toBeGreaterThan(0);
    for (const label of catLabels) {
      expect(label.trim()).toBe(chosenCategory);
    }

    // Click a quote card -> closes modal, updates stage bubble & emotion
    const firstCard = page.locator("#codex-grid .quote-card").first();
    const quoteText = (await firstCard.locator(".quote-text").textContent())?.trim() ?? "";
    await firstCard.click();

    await expect(modal).toBeHidden();
    await expect(page.locator("#speech-text")).toHaveText(quoteText);
    await expect(page.locator("#speech-meta")).toContainText(chosenCategory);
    const stageEmotion = await page.locator("#stage").getAttribute("data-emotion");
    expect(["idle", "talk", "laugh", "annoyed", "surprised"]).toContain(stageEmotion);

    // Re-open and close via close button
    await page.locator('#action-grid-desktop [data-action="codex"]').click();
    await expect(modal).toBeVisible();
    await page.locator("#btn-close-codex").click();
    await expect(modal).toBeHidden();

    errors.assertNoErrors();
  });

  test("throttles rapid prop clicks with cooldown and caps active particles in #fx-layer", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    const fortuneBtn = page.locator('#action-grid-desktop [data-action="fortune"]');
    const beforeMessages = await page.locator("#chat-list .msg-row").count();

    let maxParticlesSeen = 0;
    for (let i = 0; i < 10; i++) {
      await fortuneBtn.click();
      const count = await page.locator("#fx-layer > *").count();
      if (count > maxParticlesSeen) maxParticlesSeen = count;
      await page.waitForTimeout(100);
    }

    const afterMessages = await page.locator("#chat-list .msg-row").count();
    const triggeredCount = (afterMessages - beforeMessages) / 2;

    expect(maxParticlesSeen).toBeGreaterThan(0);
    expect(maxParticlesSeen).toBeLessThanOrEqual(48);
    // 10 clicks over ~1s with 350ms cooldown should trigger far fewer than 10 times
    expect(triggeredCount).toBeLessThan(10);

    errors.assertNoErrors();
  });

  test("tracks milktea and quote unlock progress in Impression Profile modal, persists across reload, and preserves archive on chat reset", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#btn-mute-desktop").click();

    // Send 1 milk tea + trigger 1 random quote
    await page.locator('#action-grid-desktop [data-action="milktea"]').click();
    await page.waitForTimeout(400);
    await page.locator('#action-grid-desktop [data-action="quote"]').click();
    await page.waitForTimeout(400);

    // Open Impression Profile modal and verify stats
    await page.locator("#btn-profile-desktop").click();
    const profileModal = page.locator("#profile-modal");
    await expect(profileModal).toBeVisible();
    await expect(page.locator("#profile-stat-milktea")).toHaveText("1 杯");
    await expect(page.locator("#profile-stat-quotes")).toContainText("1 /");
    await expect(page.locator("#profile-impression-tags .profile-tag").first()).toBeVisible();

    // Jump from Profile modal to Codex modal and verify unlock filter
    await page.locator("#btn-profile-open-codex").click();
    await expect(profileModal).toBeHidden();
    await expect(page.locator("#codex-modal")).toBeVisible();
    await expect(page.locator("#codex-progress-text")).toContainText("已点亮 1 /");

    await page.locator('#codex-unlock-filters [data-unlock-filter="unlocked"]').click();
    await expect(page.locator("#codex-grid .quote-card")).toHaveCount(1);
    await expect(page.locator("#codex-grid .quote-card .quote-status-badge")).toHaveText("已点亮");

    await page.locator("#btn-close-codex").click();
    await expect(page.locator("#codex-modal")).toBeHidden();

    // Reset chat conversation -> long-term profile stats remain intact
    await page.locator("#btn-reset").click();
    await page.locator("#btn-reset-confirm").click();

    // Reload page and confirm persistence
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#btn-profile-desktop").click();
    await expect(page.locator("#profile-stat-milktea")).toHaveText("1 杯");
    await expect(page.locator("#profile-stat-quotes")).toContainText("1 /");
    await page.locator("#btn-close-profile").click();

    errors.assertNoErrors();
  });
});
