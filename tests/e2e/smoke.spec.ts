import { expect, test } from "@playwright/test";
import {
  attachErrorCollectors,
  createMinimalRefitGlb,
  isLiveMode,
  mockSilentTts,
} from "./helpers/testUtils";

test.describe("P0: First-screen 2D light load & Private 3D auth/leak prevention", () => {
  test("loads homepage with HTTP 200, 2D portrait, 0 WebGL contexts, no 3D chunk, and no private toolbar", async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    const requestedUrls: string[] = [];

    // Count WebGL / WebGL2 context creations before any page script executes.
    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      (window as unknown as { __webglContextCount: number }).__webglContextCount = 0;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        ...args: unknown[]
      ) {
        if (contextId === "webgl" || contextId === "webgl2" || contextId === "experimental-webgl") {
          (window as unknown as { __webglContextCount: number }).__webglContextCount += 1;
        }
        return origGetContext.apply(this, [contextId, ...args] as Parameters<typeof origGetContext>);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });

    page.on("request", (req) => {
      requestedUrls.push(req.url());
    });

    const response = await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(response, "Expected an HTTP response for /").not.toBeNull();
    expect(response!.status()).toBe(200);

    await expect(page).toHaveTitle(/会说话的向前|Talking Xiangqian/);
    await expect(page.locator("#app")).toBeVisible();
    await expect(page.locator(".brand-title")).toHaveText("会说话的向前");

    await page.waitForLoadState("networkidle");

    // Verify 2D portrait is active and loaded
    const stage = page.locator("#stage");
    await expect(stage).toBeVisible();
    await expect(stage).not.toHaveClass(/is-3d-mode/);
    const activeSprite = page.locator("#char-rig .char-sprite.is-active");
    await expect(activeSprite).toBeVisible();
    const spriteLoaded = await activeSprite.evaluate(
      (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
    );
    expect(spriteLoaded).toBe(true);

    // Verify 0 WebGL contexts and no 3D canvas mounted
    const webglCount = await page.evaluate(
      () => (window as unknown as { __webglContextCount: number }).__webglContextCount,
    );
    expect(webglCount).toBe(0);
    await expect(page.locator("#stage-3d-host canvas")).toHaveCount(0);

    // Verify no 3D bundle chunk or GLB asset was requested on default public load
    const threeOr3dRequests = requestedUrls.filter((url) =>
      /(stage3d|character3d|three|refit|\.glb(\?|$)|\/models\/private\/)/i.test(url),
    );
    expect(
      threeOr3dRequests,
      `Unexpected 3D asset/chunk requests on public load: ${threeOr3dRequests.join(", ")}`,
    ).toEqual([]);

    // Verify no private 3D toolbar or unlock dialog is exposed
    await expect(page.locator("#stage-3d-toolbar")).toBeHidden();
    const dialogOpen = await page
      .locator("#avatar-dialog")
      .evaluate((el: HTMLDialogElement) => el.open);
    expect(dialogOpen).toBe(false);

    // Verify core UI controls are present
    await expect(page.locator("#corpus-badge")).toContainText("条真实语料蒸馏");
    await expect(page.locator("#mood-display-desktop")).toBeVisible();
    await expect(page.locator("#risk-display-desktop")).toBeVisible();
    for (const action of ["fortune", "milktea", "quote", "qianyi", "tom", "codex"]) {
      await expect(page.locator(`#action-grid-desktop [data-action="${action}"]`)).toBeVisible();
    }
    await expect(page.locator("#chat-input")).toBeVisible();
    await expect(page.locator("#btn-send")).toBeVisible();
    await expect(page.locator("#chat-panel")).toBeVisible();
    expect(await page.locator("#starter-row .starter-chip").count()).toBeGreaterThan(0);

    errors.assertNoErrors();
  });

  test("health endpoint responds with valid JSON", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);

    const body = (await res.json()) as {
      ok?: boolean;
      name?: string;
      quotesCount?: number;
      models?: { chat?: string[]; stt?: string[]; tts?: string[] };
    };
    expect(body.ok).toBe(true);
    expect(typeof body.name).toBe("string");
    expect(body.quotesCount).toBeGreaterThan(0);
    expect(Array.isArray(body.models?.chat)).toBe(true);
  });

  test("private 3D status is locked and /models/private/* strictly returns 404", async ({
    request,
  }) => {
    const statusRes = await request.get("/api/private-avatar/status");
    expect(statusRes.status()).toBe(200);
    expect(statusRes.headers()["cache-control"]).toContain("no-store");
    const statusBody = (await statusRes.json()) as { unlocked?: boolean; manifestUrl?: string };
    expect(statusBody.unlocked).toBe(false);
    expect(statusBody.manifestUrl).toBeUndefined();

    // Direct access to private model paths must strictly 404 when locked
    for (const privatePath of [
      "/models/private/manifest.json",
      "/models/private/character.glb",
      "/models/private/CREDITS.md",
      "/models/private/../manifest.json",
    ]) {
      const assetRes = await request.get(privatePath);
      expect(assetRes.status(), `Expected 404 for ${privatePath}`).toBe(404);
    }
  });

  test("rejects wrong passcode via #avatar-dialog and keeps private toolbar hidden", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip unlock POST attempts in read-only live smoke mode");

    await page.goto("/", { waitUntil: "networkidle" });

    // Open unlock dialog via keyboard shortcut Ctrl+Alt+P
    await page.keyboard.press("Control+Alt+p");
    const dialog = page.locator("#avatar-dialog");
    await expect(dialog).toBeVisible();

    await page.locator("#avatar-passcode").fill("wrong-passcode-e2e");
    await dialog.locator('button[type="submit"]').click();

    // Worker returns 404 -> dialog stays open with alert error, toolbar stays hidden
    await expect(dialog.locator('[role="alert"]')).toContainText("未能解锁");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#stage-3d-toolbar")).toBeHidden();

    // Cancel closes the dialog cleanly
    await dialog.locator('button[type="button"]').click();
    await expect(dialog).toBeHidden();
  });

  test("supports unlocked 3D switch, camera/accessory controls, webglcontextlost fallback, and re-lock cleanup", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Skip mocked private 3D lifecycle in read-only live smoke mode");

    const errors = attachErrorCollectors(page);
    await mockSilentTts(page);

    let unlocked = false;
    const minimalGlb = createMinimalRefitGlb();

    await page.route("**/api/private-avatar/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          unlocked
            ? { unlocked: true, manifestUrl: "/models/private/manifest.json" }
            : { unlocked: false },
        ),
      });
    });

    await page.route("**/api/private-avatar/unlock", async (route) => {
      const payload = route.request().postDataJSON() as { passcode?: string } | null;
      if (payload?.passcode === "test-passcode") {
        unlocked = true;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, unlocked: true }),
        });
      } else {
        await route.fulfill({ status: 404, body: "Not Found" });
      }
    });

    await page.route("**/api/private-avatar/logout", async (route) => {
      unlocked = false;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, unlocked: false }),
      });
    });

    await page.route("**/models/private/manifest.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          schemaVersion: 1,
          model: "character.glb",
          assetVersion: "e2e-test-1",
          files: ["character.glb"],
        }),
      });
    });

    await page.route("**/models/private/character.glb", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "model/gltf-binary",
        body: minimalGlb,
      });
    });

    // Open directly with #avatar hash to trigger the unlock modal
    await page.goto("/#avatar", { waitUntil: "networkidle" });

    const dialog = page.locator("#avatar-dialog");
    await expect(dialog).toBeVisible();
    await page.locator("#avatar-passcode").fill("test-passcode");
    await dialog.locator('button[type="submit"]').click();

    await expect(dialog).toBeHidden();
    const toolbar = page.locator("#stage-3d-toolbar");
    await expect(toolbar).toBeVisible();
    await expect(page.locator("#stage-mode")).toHaveText("切换 3D");

    // Enter 3D mode
    await page.locator("#stage-mode").click();
    const stage = page.locator("#stage");
    await expect(stage).toHaveClass(/is-3d-mode/, { timeout: 15_000 });
    await expect(page.locator("#stage-mode")).toHaveText("返回 2D");
    const canvas = page.locator("#stage-3d-host canvas.stage-3d-canvas");
    await expect(canvas).toBeVisible();

    // Camera presets
    const fullBtn = page.locator('#toolbar-cam [data-camera-preset="full"]');
    const closeupBtn = page.locator('#toolbar-cam [data-camera-preset="closeup"]');
    const halfBtn = page.locator('#toolbar-cam [data-camera-preset="half"]');
    await expect(halfBtn).toHaveAttribute("aria-pressed", "true");

    await fullBtn.click();
    await expect(fullBtn).toHaveAttribute("aria-pressed", "true");
    await expect(stage).toHaveClass(/refit-full/);

    await closeupBtn.click();
    await expect(closeupBtn).toHaveAttribute("aria-pressed", "true");
    await expect(stage).not.toHaveClass(/refit-full/);

    // Reset orbit camera button
    await page.locator("#btn-reset-orbit").click();

    // Hat & glasses accessory toggles + localStorage persistence (bag toggle stays hidden on legacy GLB)
    const hatBtn = page.locator('#toolbar-accessories [data-accessory="hat"]');
    const glassesBtn = page.locator('#toolbar-accessories [data-accessory="glasses"]');
    const bagBtn = page.locator('#toolbar-accessories [data-accessory="bag"]');
    await expect(hatBtn).toHaveAttribute("aria-pressed", "true");
    await expect(glassesBtn).toHaveAttribute("aria-pressed", "true");
    await expect(bagBtn).toBeHidden();

    await hatBtn.click();
    await expect(hatBtn).toHaveAttribute("aria-pressed", "false");
    await glassesBtn.click();
    await expect(glassesBtn).toHaveAttribute("aria-pressed", "false");

    const savedAccessories = await page.evaluate(() => {
      const raw = window.localStorage.getItem("talking-xiangqian:v1");
      return raw ? JSON.parse(raw).accessories : null;
    });
    expect(savedAccessories).toEqual({ hat: false, glasses: false, bag: true });

    // Simulate webglcontextlost -> graceful fallback to 2D
    await canvas.evaluate((el) => {
      el.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    });
    await expect(stage).not.toHaveClass(/is-3d-mode/);
    await expect(page.locator("#stage-3d-host canvas")).toHaveCount(0);
    await expect(page.locator("#toast")).toContainText("已切回 2D");
    await expect(page.locator("#stage-mode")).toHaveText("切换 3D");

    // Lock session -> calls logout, hides toolbar, cleans up
    await page.locator("#stage-lock").click();
    await expect(toolbar).toBeHidden();
    await expect(page.locator("#toast")).toContainText("已锁定");

    errors.assertNoErrors();
  });

  test("falls back gracefully to 2D when 3D model fails to load", async ({ page }) => {
    test.skip(isLiveMode, "Skip mocked 3D load failure test in read-only live smoke mode");

    await page.route("**/api/private-avatar/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ unlocked: true, manifestUrl: "/models/private/manifest.json" }),
      });
    });

    await page.route("**/models/private/manifest.json", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          schemaVersion: 1,
          model: "character.glb",
          assetVersion: "e2e-fail-1",
          files: ["character.glb"],
        }),
      });
    });

    await page.route("**/models/private/character.glb", async (route) => {
      await route.fulfill({
        status: 500,
        body: "Internal Server Error",
      });
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.locator("#stage-3d-toolbar")).toBeVisible();

    await page.locator("#stage-mode").click();

    await expect(page.locator("#toast")).toContainText("无法加载形象，已切回 2D", {
      timeout: 15_000,
    });
    await expect(page.locator("#stage")).not.toHaveClass(/is-3d-mode/);
    await expect(page.locator("#stage-3d-host canvas")).toHaveCount(0);
    await expect(page.locator("#char-rig .char-sprite.is-active")).toBeVisible();
  });
});
