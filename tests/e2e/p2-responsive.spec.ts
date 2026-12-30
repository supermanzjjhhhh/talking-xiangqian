import { expect, test } from "@playwright/test";
import { attachErrorCollector, stubTtsRoute } from "./helpers";

test.describe("P2 Responsive Layouts (Desktop & Mobile)", () => {
  test("desktop viewport (1280x800) shows left rail, hides mobile HUD/strip, toggles chat drawer, and has zero horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    await page.goto("/", { waitUntil: "networkidle" });

    // Left rail visible; mobile HUD & bottom prop strip hidden
    await expect(page.locator(".side-panel")).toBeVisible();
    await expect(page.locator(".hud-mobile")).toBeHidden();
    await expect(page.locator("#action-strip-mobile")).toBeHidden();

    // Chat drawer visible by default and collapsible via desktop toggle
    const appShell = page.locator("#app");
    await expect(page.locator("#chat-panel")).toBeVisible();
    await expect(appShell).not.toHaveClass(/drawer-collapsed/);

    await page.locator("#btn-drawer-desktop").click();
    await expect(appShell).toHaveClass(/drawer-collapsed/);

    await page.locator("#btn-drawer-desktop").click();
    await expect(appShell).not.toHaveClass(/drawer-collapsed/);
    await expect(page.locator("#chat-panel")).toBeVisible();

    // Zero horizontal overflow
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      overflow.scrollWidth,
      `Desktop horizontal overflow detected: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
    ).toBeLessThanOrEqual(overflow.innerWidth);

    errors.assertClean();
  });

  test("mobile viewport (390x844) shows mobile HUD and bottom prop bar, hides left rail, toggles mobile chat drawer, and has zero horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    await page.goto("/", { waitUntil: "networkidle" });

    // Mobile HUD & bottom prop bar visible; desktop left rail hidden
    await expect(page.locator(".side-panel")).toBeHidden();
    await expect(page.locator(".hud-mobile")).toBeVisible();
    await expect(page.locator("#action-strip-mobile")).toBeVisible();

    for (const action of ["fortune", "milktea", "quote", "qianyi", "tom", "codex"]) {
      await expect(page.locator(`#action-strip-mobile [data-action="${action}"]`)).toBeVisible();
    }

    // Mobile chat drawer toggle open & close
    const appShell = page.locator("#app");
    await expect(appShell).not.toHaveClass(/mobile-drawer-open/);
    await expect(page.locator("#drawer-backdrop")).toBeHidden();

    await page.locator("#btn-drawer-mobile").click();
    await expect(appShell).toHaveClass(/mobile-drawer-open/);
    await expect(page.locator("#drawer-backdrop")).toBeVisible();
    await expect(page.locator("#chat-panel")).toBeVisible();

    await page.locator("#btn-close-drawer").click();
    await expect(appShell).not.toHaveClass(/mobile-drawer-open/);
    await expect(page.locator("#drawer-backdrop")).toBeHidden();

    // Zero horizontal overflow
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      overflow.scrollWidth,
      `Mobile horizontal overflow detected: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
    ).toBeLessThanOrEqual(overflow.innerWidth);

    errors.assertClean();
  });
});
