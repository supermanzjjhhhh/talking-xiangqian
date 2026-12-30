import { expect, test } from "@playwright/test";
import {
  attachErrorCollector,
  hasPrivate3dEnvironment,
  STORAGE_KEY,
  stubTtsRoute,
} from "./helpers";

test.describe("P0 Private 3D Avatar Journeys (Conditional)", () => {
  test.skip(
    !hasPrivate3dEnvironment(),
    "Skipping private 3D tests: private assets or PRIVATE_AVATAR_PASSCODE not configured",
  );

  test("unlocks private 3D avatar, exercises camera presets, accessories, reset, hit zones, context loss fallback, and lock logout", async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    await stubTtsRoute(page);

    const passcode = process.env.PRIVATE_AVATAR_PASSCODE!.trim();
    await page.goto("/", { waitUntil: "networkidle" });

    // Open unlock dialog via keyboard shortcut Ctrl+Alt+P
    await page.keyboard.press("Control+Alt+KeyP");
    const dialog = page.locator("#avatar-dialog");
    await expect(dialog).toBeVisible();

    await page.locator("#avatar-passcode").fill(passcode);
    await dialog.locator('button[type="submit"]').click();

    await expect(dialog).toBeHidden();
    await expect(page.locator("#stage-3d-toolbar")).toBeVisible();
    await expect(page.locator("#stage-mode")).toHaveText("切换 3D");

    // Verify authenticated status endpoint
    const statusBefore3d = await page.evaluate(async () => {
      const res = await fetch("/api/private-avatar/status", { cache: "no-store" });
      return res.json();
    });
    expect(statusBefore3d.unlocked).toBe(true);

    // Switch to 3D mode
    await page.locator("#stage-mode").click();
    const stage = page.locator("#stage");
    await expect(stage).toHaveClass(/is-3d-mode/, { timeout: 30_000 });
    await expect(page.locator("#stage-mode")).toHaveText("返回 2D");
    const canvas = page.locator("#stage-3d-host canvas.stage-3d-canvas");
    await expect(canvas).toBeVisible();

    // Camera presets: full, closeup, half
    for (const preset of ["full", "closeup", "half"] as const) {
      const btn = page.locator(`#toolbar-cam [data-camera-preset="${preset}"]`);
      await expect(btn).toBeVisible();
      await btn.click();
      await expect(btn).toHaveAttribute("aria-pressed", "true");
    }

    // Accessory toggles (hat & glasses) + localStorage persistence
    const hatBtn = page.locator('#toolbar-accessories [data-accessory="hat"]');
    const glassesBtn = page.locator('#toolbar-accessories [data-accessory="glasses"]');
    await expect(hatBtn).toHaveAttribute("aria-pressed", "true");
    await expect(glassesBtn).toHaveAttribute("aria-pressed", "true");

    await hatBtn.click();
    await expect(hatBtn).toHaveAttribute("aria-pressed", "false");
    await glassesBtn.click();
    await expect(glassesBtn).toHaveAttribute("aria-pressed", "false");

    const savedAccessories = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw).accessories : null;
    }, STORAGE_KEY);
    expect(savedAccessories).toEqual({ hat: false, glasses: false });

    // Restore accessories
    await hatBtn.click();
    await glassesBtn.click();
    await expect(hatBtn).toHaveAttribute("aria-pressed", "true");
    await expect(glassesBtn).toHaveAttribute("aria-pressed", "true");

    // View reset button
    const resetBtn = page.locator("#btn-reset-orbit");
    await expect(resetBtn).toBeVisible();
    await resetBtn.click();

    // Click on 3D canvas hit area (center of canvas)
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height * 0.45);

    // Switch back to 2D and re-enter 3D
    await page.locator("#stage-mode").click();
    await expect(stage).not.toHaveClass(/is-3d-mode/);
    await expect(page.locator("#stage-3d-host canvas")).toHaveCount(0);

    await page.locator("#stage-mode").click();
    await expect(stage).toHaveClass(/is-3d-mode/, { timeout: 30_000 });
    await expect(canvas).toBeVisible();

    // Simulate WebGL context loss and verify graceful fallback to 2D
    await canvas.evaluate((el) => {
      el.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    });
    await expect(stage).not.toHaveClass(/is-3d-mode/);
    await expect(page.locator("#stage-3d-host canvas")).toHaveCount(0);
    await expect(page.locator("#toast")).toContainText("已切回 2D");

    // Lock / logout clears session and hides private 3D toolbar
    await page.locator("#stage-lock").click();
    await expect(page.locator("#stage-3d-toolbar")).toBeHidden();
    await expect(page.locator("#toast")).toContainText("已锁定");

    const statusAfterLock = await page.evaluate(async () => {
      const res = await fetch("/api/private-avatar/status", { cache: "no-store" });
      return res.json();
    });
    expect(statusAfterLock.unlocked).toBe(false);

    errors.assertClean();
  });
});
