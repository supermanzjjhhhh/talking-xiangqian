import { expect, test } from "@playwright/test";
import { attachErrorCollectors } from "./helpers/testUtils";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectsOverlap(a: Box, b: Box, tolerancePx = 2): boolean {
  return (
    a.x < b.x + b.width - tolerancePx &&
    a.x + a.width > b.x + tolerancePx &&
    a.y < b.y + b.height - tolerancePx &&
    a.y + a.height > b.y + tolerancePx
  );
}

test.describe("P2: Responsive layout", () => {
  test("Desktop (1280x800): left control bar, collapsible chat drawer, no overlap or horizontal overflow", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/", { waitUntil: "networkidle" });

    // Desktop layout shows left panel and hides mobile-only chrome
    await expect(page.locator(".side-panel")).toBeVisible();
    await expect(page.locator(".hud-mobile")).toBeHidden();
    await expect(page.locator("#action-strip-mobile")).toBeHidden();
    await expect(page.locator("#chat-panel")).toBeVisible();

    // No horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Critical desktop regions do not overlap
    const sideBox = await page.locator(".side-panel").boundingBox();
    const stageBox = await page.locator("#stage-frame").boundingBox();
    const composerBox = await page.locator(".composer-dock").boundingBox();
    const chatBox = await page.locator("#chat-panel").boundingBox();
    expect(sideBox).not.toBeNull();
    expect(stageBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(chatBox).not.toBeNull();

    expect(rectsOverlap(sideBox!, stageBox!)).toBe(false);
    expect(rectsOverlap(stageBox!, composerBox!)).toBe(false);
    expect(rectsOverlap(stageBox!, chatBox!)).toBe(false);

    // Chat drawer collapse & expand
    await page.locator("#btn-close-drawer").click();
    await expect(page.locator("#app")).toHaveClass(/drawer-collapsed/);
    await page.locator("#btn-drawer-desktop").click();
    await expect(page.locator("#app")).not.toHaveClass(/drawer-collapsed/);

    errors.assertNoErrors();
  });

  test("Mobile (390x844): top HUD + bottom prop bar, slide-out chat drawer, no overlap or horizontal overflow", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "networkidle" });

    // Mobile layout hides desktop left panel, shows mobile top HUD + bottom prop strip
    await expect(page.locator(".side-panel")).toBeHidden();
    await expect(page.locator(".hud-mobile")).toBeVisible();
    await expect(page.locator("#action-strip-mobile")).toBeVisible();
    await expect(page.locator("#chat-form")).toBeVisible();

    // No horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Critical mobile controls stay within viewport and do not overlap
    const hudBox = await page.locator(".hud-mobile").boundingBox();
    const bubbleBox = await page.locator("#speech-bubble").boundingBox();
    const composerBox = await page.locator(".composer-dock").boundingBox();
    const propStripBox = await page.locator("#action-strip-mobile").boundingBox();
    const starterRowBox = await page.locator("#starter-row").boundingBox();
    const chatFormBox = await page.locator("#chat-form").boundingBox();
    const sendBtnBox = await page.locator("#btn-send").boundingBox();
    const inputBox = await page.locator("#chat-input").boundingBox();
    const micBox = await page.locator("#btn-mic").boundingBox();

    for (const box of [
      hudBox,
      bubbleBox,
      composerBox,
      propStripBox,
      starterRowBox,
      chatFormBox,
      sendBtnBox,
      inputBox,
      micBox,
    ]) {
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(391);
    }

    expect(rectsOverlap(hudBox!, bubbleBox!)).toBe(false);
    expect(rectsOverlap(hudBox!, composerBox!)).toBe(false);
    expect(rectsOverlap(bubbleBox!, composerBox!)).toBe(false);
    expect(rectsOverlap(propStripBox!, starterRowBox!)).toBe(false);
    expect(rectsOverlap(starterRowBox!, chatFormBox!)).toBe(false);
    expect(rectsOverlap(propStripBox!, chatFormBox!)).toBe(false);
    expect(rectsOverlap(micBox!, inputBox!)).toBe(false);
    expect(rectsOverlap(inputBox!, sendBtnBox!)).toBe(false);

    // Mobile chat drawer open & close
    await expect(page.locator("#app")).not.toHaveClass(/mobile-drawer-open/);
    await page.locator("#btn-drawer-mobile").click();
    await expect(page.locator("#app")).toHaveClass(/mobile-drawer-open/);
    await expect(page.locator("#drawer-backdrop")).toBeVisible();
    await expect(page.locator("#chat-panel")).toBeVisible();

    await page.locator("#btn-close-drawer").click();
    await expect(page.locator("#app")).not.toHaveClass(/mobile-drawer-open/);
    await expect(page.locator("#drawer-backdrop")).toBeHidden();

    errors.assertNoErrors();
  });
});
