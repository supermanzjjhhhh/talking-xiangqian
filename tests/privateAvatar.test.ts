import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../cloudflare.config";
import worker, { type Env } from "../src/worker/index";

const base = "https://xiangqian.test";
const api = "/api/private-avatar/";
const root = "/models/private/";
const manifestUrl = root + "manifest.json";
const modelUrl = root + "character.glb";
const textureUrl = root + encodeURIComponent("脸 1.webp");
const manifest = {
  schemaVersion: 1,
  model: "character.glb",
  files: ["character.glb", "脸 1.webp"],
  assetVersion: "v1",
};
const passcode = "test-passcode";
const validBody = JSON.stringify({ passcode });

function overlay(request: Request) {
  const path = new URL(request.url).pathname;
  if (path === manifestUrl) return Response.json(manifest);
  if (path !== modelUrl && path !== textureUrl) return new Response(null, { status: 404 });
  return new Response(request.method === "HEAD" ? null : "data", {
    headers: {
      "Content-Type": path === modelUrl ? "model/gltf-binary" : "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
      "CDN-Cache-Control": "public",
      "Content-Length": "4",
    },
  });
}

function fixture(serve: (request: Request) => Response = overlay) {
  const fetch = vi.fn(async (request: Request) => serve(request));
  const env: Env = {
    AI: { run: async () => ({}) },
    PRIVATE_AVATAR_PASSCODE: passcode,
    PRIVATE_AVATAR_COOKIE_SECRET: "test-cookie-secret",
    ASSETS: { fetch } as unknown as Fetcher,
  };
  const send = (path: string, init?: RequestInit) => worker.fetch(new Request(base + path, init), env);
  const unlock = (body = validBody, ip = "192.0.2.1") => send(api + "unlock", {
    method: "POST", body, headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
  });
  const get = (path: string, cookie: string, method = "GET") => send(path, { method, headers: { Cookie: cookie } });
  const login = async () => {
    const response = await unlock();
    expect(response.status).toBe(200);
    return response.headers.get("Set-Cookie")!.split(";", 1)[0];
  };
  return { env, fetch, send, unlock, get, login };
}

function expectPrivate(response: Response) {
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Vary")).toBe("Cookie");
  expect(response.headers.get("CDN-Cache-Control")).toBeNull();
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
}

function expectHidden(response: Response) {
  expect(response.status).toBe(404);
  expect(response.headers.get("Set-Cookie")).toBeNull();
  expectPrivate(response);
}

const spa = () => new Response("<!doctype html><title>Home</title>", { headers: { "Content-Type": "text/html; charset=utf-8" } });

afterEach(() => vi.useRealTimers());

describe("private avatar deployment", () => {
  it("binds assets, intercepts the private namespace and disables SPA substitution", () => {
    expect(config.worker.env.ASSETS).toEqual({ type: "assets" });
    expect(config.worker.assets.notFoundHandling).toBe("none");
    expect(config.worker.assets.runWorkerFirst).toEqual(expect.arrayContaining([
      "/api/*", "/models/private", "/models/private/*", "/*%*", "//*", "/models//*",
    ]));
    const headers = readFileSync("public/_headers", "utf8").replaceAll("\r", "");
    expect(headers).not.toContain("/models/*");
    expect(headers).toContain("/models/private/*\n  Cache-Control: private, no-store\n  Vary: Cookie");
  });

  it("keeps public assets on the normal path", async () => {
    const { send, fetch } = fixture(() => new Response("public"));
    expect(await (await send("/images/public.webp")).text()).toBe("public");
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("private avatar access", () => {
  it("hides every private route before authentication without probing the overlay", async () => {
    const { send, fetch } = fixture();
    const status = await send(api + "status");
    expectPrivate(status);
    expect(await status.json()).toEqual({ unlocked: false });
    for (const path of [root.slice(0, -1), root, manifestUrl, modelUrl, textureUrl, root + "sub/file.bin",
      "/models//private/file", "//models/private/file", "/models/%70rivate/file", "/models%2fprivate/file"]) {
      expectHidden(await send(path));
    }
    expectHidden(await send(modelUrl, { method: "HEAD" }));
    expectHidden(await send(api + "unlock"));
    expectHidden(await send(api + "logout"));
    expectHidden(await send(api + "status", { method: "POST" }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns the manifest URL only on authenticated status and streams listed assets with safe headers", async () => {
    const { unlock, get, fetch } = fixture();
    const response = await unlock();
    expectPrivate(response);
    expect(await response.json()).toEqual({ ok: true, unlocked: true, requestId: expect.any(String) });
    const setCookie = response.headers.get("Set-Cookie")!;
    expect(setCookie).toMatch(/^xq_private_avatar=\d+\.[\w-]{43}; Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict$/);
    const cookie = "other=abc; " + setCookie.split(";", 1)[0];
    const status = await get(api + "status", cookie);
    expectPrivate(status);
    expect(await status.json()).toEqual({ unlocked: true, manifestUrl });
    const index = await get(manifestUrl, cookie);
    expectPrivate(index);
    expect(await index.json()).toEqual(manifest);
    for (const path of [modelUrl, textureUrl]) {
      const asset = await get(path + "?v=1", cookie);
      expectPrivate(asset);
      expect(await asset.text()).toBe("data");
      const head = await get(path, cookie, "HEAD");
      expect(head.status).toBe(200);
      expectPrivate(head);
      expect(head.body).toBeNull();
    }
    for (const path of [root, root + "SHA256SUMS", root + "other.glb", root + "sub/file.webp"]) {
      expectHidden(await get(path, cookie));
    }
    expectHidden(await get(modelUrl, cookie, "POST"));
    for (const [request] of fetch.mock.calls) {
      expect(request.headers.has("Cookie")).toBe(false);
      expect([manifestUrl, modelUrl, textureUrl]).toContain(new URL(request.url).pathname);
    }
  });

  it("stops serving the same URL once the browser applies the logout cookie", async () => {
    const { login, get, fetch } = fixture();
    const cookie = await login();
    expect((await get(modelUrl, cookie)).status).toBe(200);
    fetch.mockClear();
    const logout = await get(api + "logout", cookie, "POST");
    const cleared = logout.headers.get("Set-Cookie")!.split(";", 1)[0];
    expect(cleared).toBe("xq_private_avatar=");
    expect(await (await get(api + "status", cleared)).json()).toEqual({ unlocked: false });
    expectHidden(await get(modelUrl, cleared));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("clears the same cookie on POST logout even after the deployment is disabled", async () => {
    const { login, env, get } = fixture();
    const cookie = await login();
    env.ASSETS = undefined;
    const logout = await get(api + "logout", cookie, "POST");
    expectPrivate(logout);
    expect(logout.headers.get("Set-Cookie")).toBe("xq_private_avatar=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict");
    expect(await logout.json()).toMatchObject({ unlocked: false });
    expectHidden(await get(modelUrl, ""));
  });

  it("rejects invalid input and cross-origin mutations without fetching assets", async () => {
    const { send, unlock, fetch } = fixture();
    for (const body of ["{", "null", '{"passcode":123}', JSON.stringify({ passcode: "wrong" }), validBody + " ".repeat(4096)]) {
      expectHidden(await unlock(body, "192.0.2.2"));
    }
    for (const path of ["unlock", "logout"]) {
      expectHidden(await send(api + path, { method: "POST", headers: { Origin: "https://other.test" }, body: validBody }));
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires both passcode and ASSETS even with a valid signed cookie", async () => {
    const { env, login, unlock, get, fetch } = fixture();
    const cookie = await login();
    fetch.mockClear();
    for (const disabled of [{ PRIVATE_AVATAR_PASSCODE: "  " }, { PRIVATE_AVATAR_PASSCODE: passcode, ASSETS: undefined }]) {
      Object.assign(env, disabled);
      expectHidden(await unlock());
      expect(await (await get(api + "status", cookie)).json()).toEqual({ unlocked: false });
      expectHidden(await get(modelUrl, cookie));
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([true, false])("invalidates cookies after passcode rotation (separate secret: %s)", async (separate) => {
    const { env, get, login, fetch } = fixture();
    if (!separate) delete env.PRIVATE_AVATAR_COOKIE_SECRET;
    const cookie = await login();
    expect((await get(modelUrl, cookie)).status).toBe(200);
    fetch.mockClear();
    env.PRIVATE_AVATAR_PASSCODE = "new-passcode";
    expect(await (await get(api + "status", cookie)).json()).toEqual({ unlocked: false });
    expectHidden(await get(manifestUrl, cookie));
    env.PRIVATE_AVATAR_PASSCODE = passcode;
    env.PRIVATE_AVATAR_COOKIE_SECRET = "rotated";
    expectHidden(await get(modelUrl, cookie));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects malformed, modified, duplicate and expired cookies", async () => {
    vi.useFakeTimers();
    const { login, get, fetch } = fixture();
    const cookie = await login();
    fetch.mockClear();
    for (const invalid of [cookie + ".extra", cookie.slice(0, -1), cookie.replace(/\.\w|\.-/, ".!"),
      cookie.replace(/\d+\./, "9999999999."), cookie + "; " + cookie]) {
      expectHidden(await get(modelUrl, invalid));
    }
    vi.advanceTimersByTime(604800_000);
    expectHidden(await get(modelUrl, cookie));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("private avatar overlay", () => {
  it.each([
    { schemaVersion: 2 }, { model: "other.glb" }, { assetVersion: " " }, { files: null },
    { files: [] }, { files: ["other.glb"] }, { files: [manifest.model, manifest.model] },
    { files: [manifest.model, "../other.png"] }, { files: [manifest.model, "page.html"] },
  ])("rejects invalid manifest %j", async (invalid) => {
    const { unlock } = fixture(() => Response.json({ ...manifest, ...invalid }));
    expectHidden(await unlock());
  });

  it.each([
    ["missing manifest", manifestUrl, () => new Response(null, { status: 404 })],
    ["SPA manifest", manifestUrl, spa],
    ["oversized manifest", manifestUrl, () => Response.json({ ...manifest, assetVersion: "x".repeat(65536) })],
    ["malformed manifest", manifestUrl, () => new Response("{", { headers: { "Content-Type": "application/json" } })],
    ["asset binding error", manifestUrl, () => { throw new Error("offline"); }],
    ["missing model", modelUrl, () => new Response(null, { status: 404 })],
    ["empty model", modelUrl, () => new Response(null, { headers: { "Content-Type": "model/gltf-binary", "Content-Length": "0" } })],
    ["non-model content", modelUrl, () => Response.json(manifest)],
    ["SPA model", modelUrl, spa],
  ] as const)("fails closed on %s including after login", async (_case, path, missing) => {
    let available = true;
    const { unlock, login, get } = fixture((request) =>
      !available && new URL(request.url).pathname === path ? missing() : overlay(request));
    const cookie = await login();
    available = false;
    expectHidden(await unlock());
    expect(await (await get(api + "status", cookie)).json()).toEqual({ unlocked: false });
    for (const file of [manifestUrl, modelUrl, textureUrl]) expectHidden(await get(file, cookie));
  });

  it("never passes through SPA or redirect responses for listed files", async () => {
    const { get, login } = fixture((request) => {
      const path = new URL(request.url).pathname;
      if (path === textureUrl) return spa();
      if (path === modelUrl && request.method === "GET") return Response.redirect(base);
      return overlay(request);
    });
    const cookie = await login();
    expectHidden(await get(textureUrl, cookie));
    expectHidden(await get(modelUrl, cookie));
  });
});

describe("private avatar failure limits", () => {
  it("counts concurrent failures per IP, resets after success and expires the window", async () => {
    vi.useFakeTimers();
    const { unlock } = fixture();
    const ip = "192.0.2.3";
    const fail = () => unlock("{}", ip);
    for (let i = 0; i < 7; i++) expectHidden(await fail());
    expect((await unlock(validBody, ip)).status).toBe(200);
    const attempts = await Promise.all(Array.from({ length: 10 }, fail));
    expect(attempts.filter((r) => r.status === 404)).toHaveLength(8);
    expect(attempts.filter((r) => r.status === 429)).toHaveLength(2);
    const limited = await unlock(validBody, ip);
    expectPrivate(limited);
    expect(limited.status).toBe(429);
    expect((await unlock(validBody, "192.0.2.4")).status).toBe(200);
    vi.advanceTimersByTime(600_000);
    expect((await unlock(validBody, ip)).status).toBe(200);
  });

  it("bounds retained addresses and evicts the oldest window first", async () => {
    const { unlock } = fixture();
    const oldest = "192.0.2.5";
    for (let i = 0; i < 8; i++) await unlock("{}", oldest);
    expect((await unlock(validBody, oldest)).status).toBe(429);
    for (let i = 0; i < 1024; i++) await unlock("{}", "2001:db8::" + i.toString(16));
    expect((await unlock(validBody, oldest)).status).toBe(200);
  });
});
