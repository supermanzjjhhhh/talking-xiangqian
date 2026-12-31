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

    // Chat drawer collapse & expand + active/ARIA state + badge
    const drawerBtnDesktop = page.locator("#btn-drawer-desktop");
    await expect(drawerBtnDesktop).toHaveClass(/is-active/);
    await expect(drawerBtnDesktop).toHaveAttribute("aria-expanded", "true");
    await expect(drawerBtnDesktop).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#drawer-count-desktop")).toHaveText("1");

    await page.locator("#btn-close-drawer").click();
    await expect(page.locator("#app")).toHaveClass(/drawer-collapsed/);
    await expect(drawerBtnDesktop).not.toHaveClass(/is-active/);
    await expect(drawerBtnDesktop).toHaveAttribute("aria-expanded", "false");
    await expect(drawerBtnDesktop).toHaveAttribute("aria-pressed", "false");

    await drawerBtnDesktop.click();
    await expect(page.locator("#app")).not.toHaveClass(/drawer-collapsed/);
    await expect(drawerBtnDesktop).toHaveClass(/is-active/);
    await expect(drawerBtnDesktop).toHaveAttribute("aria-expanded", "true");
    await expect(drawerBtnDesktop).toHaveAttribute("aria-pressed", "true");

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
    await expect(page.locator("#risk-hint-mobile")).toBeVisible();
    await expect(page.locator("#risk-hint-mobile")).toHaveText("还在安全区，别乱喊前姨。");
    await expect(page.locator("#drawer-count-mobile")).toBeVisible();
    await expect(page.locator("#drawer-count-mobile")).toHaveText("1");
    await expect(page.locator("#action-strip-mobile")).toBeVisible();
    await expect(page.locator("#chat-form")).toBeVisible();

    // No horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Critical mobile controls stay within viewport and do not overlap
    const hudBox = await page.locator(".hud-mobile").boundingBox();
    const riskHintBox = await page.locator("#risk-hint-mobile").boundingBox();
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
      riskHintBox,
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
    expect(rectsOverlap(riskHintBox!, bubbleBox!)).toBe(false);
    expect(rectsOverlap(hudBox!, composerBox!)).toBe(false);
    expect(rectsOverlap(bubbleBox!, composerBox!)).toBe(false);
    expect(rectsOverlap(propStripBox!, starterRowBox!)).toBe(false);
    expect(rectsOverlap(starterRowBox!, chatFormBox!)).toBe(false);
    expect(rectsOverlap(propStripBox!, chatFormBox!)).toBe(false);
    expect(rectsOverlap(micBox!, inputBox!)).toBe(false);
    expect(rectsOverlap(inputBox!, sendBtnBox!)).toBe(false);

    // Mobile chat drawer open & close
    const drawerBtnMobile = page.locator("#btn-drawer-mobile");
    await expect(page.locator("#app")).not.toHaveClass(/mobile-drawer-open/);
    await expect(drawerBtnMobile).toHaveAttribute("aria-expanded", "false");
    await drawerBtnMobile.click();
    await expect(page.locator("#app")).toHaveClass(/mobile-drawer-open/);
    await expect(drawerBtnMobile).toHaveClass(/is-active/);
    await expect(drawerBtnMobile).toHaveAttribute("aria-expanded", "true");
    await expect(drawerBtnMobile).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#drawer-backdrop")).toBeVisible();
    await expect(page.locator("#chat-panel")).toBeVisible();

    await page.locator("#btn-close-drawer").click();
    await expect(page.locator("#app")).not.toHaveClass(/mobile-drawer-open/);
    await expect(drawerBtnMobile).not.toHaveClass(/is-active/);
    await expect(drawerBtnMobile).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#drawer-backdrop")).toBeHidden();

    errors.assertNoErrors();
  });

  test("Unified inline SVG symbols, synchronized mobile risk hints, and message count badges", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "networkidle" });

    // Utility buttons share the exact same SVG symbol IDs across desktop and mobile
    await expect(page.locator("#btn-voice-desktop svg use")).toHaveAttribute("href", "#icon-voice");
    await expect(page.locator("#btn-voice-mobile svg use")).toHaveAttribute("href", "#icon-voice");
    await expect(page.locator("#btn-mute-desktop .icon-sound-on use")).toHaveAttribute(
      "href",
      "#icon-sound-on",
    );
    await expect(page.locator("#btn-mute-mobile .icon-sound-on use")).toHaveAttribute(
      "href",
      "#icon-sound-on",
    );
    await expect(page.locator("#btn-mute-desktop .icon-sound-off use")).toHaveAttribute(
      "href",
      "#icon-sound-off",
    );
    await expect(page.locator("#btn-mute-mobile .icon-sound-off use")).toHaveAttribute(
      "href",
      "#icon-sound-off",
    );
    await expect(page.locator("#btn-drawer-desktop svg use")).toHaveAttribute("href", "#icon-drawer");
    await expect(page.locator("#btn-drawer-mobile svg use")).toHaveAttribute("href", "#icon-drawer");

    // All six action buttons reference identical inline sprite symbols across desktop and mobile
    for (const action of ["fortune", "milktea", "quote", "qianyi", "tom", "codex"]) {
      const symbolHref = `#icon-${action}`;
      await expect(page.locator(`svg.svg-sprite symbol${symbolHref}`)).toHaveCount(1);
      await expect(
        page.locator(`#action-grid-desktop [data-action="${action}"] svg use`),
      ).toHaveAttribute("href", symbolHref);
      await expect(
        page.locator(`#action-strip-mobile [data-action="${action}"] svg use`),
      ).toHaveAttribute("href", symbolHref);
    }

    // Mute audio before clicking actions
    await page.locator("#btn-mute-mobile").click();

    // Trigger risk escalation on mobile and verify both desktop & mobile risk hints + drawer badges stay in sync
    const qianyiMobile = page.locator('#action-strip-mobile [data-action="qianyi"]');
    await qianyiMobile.click();
    await page.waitForTimeout(400);
    await qianyiMobile.click();

    const expectedRiskHint = await page.locator("#risk-hint").textContent();
    expect(expectedRiskHint).toBeTruthy();
    await expect(page.locator("#risk-hint-mobile")).toHaveText(expectedRiskHint!);

    // Verify no overlap after risk hint text changes
    const hudBox = await page.locator(".hud-mobile").boundingBox();
    const bubbleBox = await page.locator("#speech-bubble").boundingBox();
    expect(hudBox).not.toBeNull();
    expect(bubbleBox).not.toBeNull();
    expect(rectsOverlap(hudBox!, bubbleBox!)).toBe(false);

    // Drawer count badges increment and match #chat-count-label
    const countDesktop = await page.locator("#drawer-count-desktop").textContent();
    const countMobile = await page.locator("#drawer-count-mobile").textContent();
    expect(Number(countDesktop)).toBeGreaterThan(1);
    expect(countMobile).toBe(countDesktop);
    await expect(page.locator("#chat-count-label")).toHaveText(`已互动 ${countDesktop} 条`);

    // Reset via mobile drawer resets both count badges and risk hints
    await page.locator("#btn-drawer-mobile").click();
    await page.locator("#btn-reset").click();
    await page.locator("#btn-reset-confirm").click();
    await expect(page.locator("#drawer-count-desktop")).toHaveText("1");
    await expect(page.locator("#drawer-count-mobile")).toHaveText("1");
    await expect(page.locator("#risk-hint")).toHaveText("还在安全区，别乱喊前姨。");
    await expect(page.locator("#risk-hint-mobile")).toHaveText("还在安全区，别乱喊前姨。");

    errors.assertNoErrors();
  });
});
