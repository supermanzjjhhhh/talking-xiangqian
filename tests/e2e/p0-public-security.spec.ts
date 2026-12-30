import { expect, test } from "@playwright/test";
import { attachErrorCollector, isLiveMode } from "./helpers";

test.describe("P0 Public First Paint & Security Journeys", () => {
  test("first paint renders 2D sprite with zero WebGL canvases, zero Three.js chunks, and hidden private 3D controls", async ({
    page,
  }) => {
    const errors = attachErrorCollector(page);
    const requestedUrls: string[] = [];

    page.on("request", (req) => {
      requestedUrls.push(req.url());
    });

    const response = await page.goto("/", { waitUntil: "networkidle" });
    expect(response, "Expected an HTTP response for /").not.toBeNull();
    expect(response!.status()).toBe(200);

    await expect(page).toHaveTitle(/会说话的向前|Talking Xiangqian/);
    await expect(page.locator("#app")).toBeVisible();
    await expect(page.locator(".brand-title")).toHaveText("会说话的向前");
    await expect(page.locator("#corpus-badge")).toContainText("条真实语料蒸馏");

    // 2D sprite must be rendered and loaded
    const stage = page.locator("#stage");
    await expect(stage).toBeVisible();
    await expect(stage).not.toHaveClass(/is-3d-mode/);

    const activeSprite = page.locator("#char-rig .char-sprite.is-active");
    await expect(activeSprite).toBeVisible();
    const spriteLoaded = await activeSprite.evaluate(
      (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
    );
    expect(spriteLoaded, "Expected active 2D character sprite to be fully loaded").toBe(true);

    // Zero WebGL canvases on public initial load
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(page.locator("#stage-3d-host")).toHaveClass(/is-hidden-3d/);

    // Private 3D toolbar controls must stay hidden
    await expect(page.locator("#stage-3d-toolbar")).toBeHidden();
    await expect(page.locator("#stage-mode")).toBeHidden();
    await expect(page.locator("#stage-lock")).toBeHidden();

    // Zero Three.js / stage3d chunk requests on public load
    const threeOr3dRequests = requestedUrls.filter((url) =>
      /(?:stage3d|three|character3d|\/models\/private)/i.test(url),
    );
    expect(
      threeOr3dRequests,
      `Unexpected 3D/Three.js requests on public first paint: ${threeOr3dRequests.join(", ")}`,
    ).toEqual([]);

    errors.assertClean();
  });

  test("health endpoint returns valid JSON contract", async ({ request }) => {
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
    expect(Array.isArray(body.models?.stt)).toBe(true);
    expect(Array.isArray(body.models?.tts)).toBe(true);
  });

  test("private avatar status is locked and direct /models/private/* requests return 404", async ({
    request,
    baseURL,
  }) => {
    const statusRes = await request.get("/api/private-avatar/status");
    expect(statusRes.status()).toBe(200);
    const statusBody = (await statusRes.json()) as { unlocked?: boolean; manifestUrl?: string };
    expect(statusBody.unlocked).toBe(false);
    expect(statusBody.manifestUrl).toBeUndefined();

    // Direct private asset paths and encoded/double-slash bypass variants must return 404
    const origin = (baseURL ?? "http://127.0.0.1:4173").replace(/\/$/, "");
    const blockedPaths = [
      "/models/private",
      "/models/private/",
      "/models/private/character.glb",
      "/models/private/manifest.json",
      "/models/private%2Fcharacter.glb",
      "//models/private/character.glb",
      "/models//private/character.glb",
    ];

    for (const path of blockedPaths) {
      const res = await request.get(`${origin}${path}`);
      expect(res.status(), `Expected 404 for ${path}`).toBe(404);
    }
  });

  test("wrong passcode in #avatar-dialog is rejected and keeps private 3D controls hidden", async ({
    page,
  }) => {
    test.skip(isLiveMode, "Avoid probing unlock endpoint in read-only live smoke mode");

    // Submitting a wrong passcode triggers an intentional HTTP 404 from /api/private-avatar/unlock.
    const errors = attachErrorCollector(page, {
      allowConsolePatterns: [/status of 404/i],
    });

    await page.goto("/#avatar", { waitUntil: "networkidle" });

    const dialog = page.locator("#avatar-dialog");
    await expect(dialog).toBeVisible();

    const unlockResponsePromise = page.waitForResponse(
      (res) => res.url().includes("/api/private-avatar/unlock") && res.request().method() === "POST",
    );

    await page.locator("#avatar-passcode").fill("definitely-wrong-passcode");
    await dialog.locator('button[type="submit"]').click();

    const unlockResponse = await unlockResponsePromise;
    expect(unlockResponse.status()).toBe(404);

    // Error alert is displayed inside dialog and input is cleared
    await expect(dialog.locator('[role="alert"]')).toContainText("未能解锁");
    await expect(page.locator("#avatar-passcode")).toHaveValue("");

    // Cancel closes the dialog and private 3D controls remain hidden
    await dialog.locator('button[type="button"]').click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("#stage-3d-toolbar")).toBeHidden();
    await expect(page.locator("canvas")).toHaveCount(0);

    errors.assertClean();
  });
});
