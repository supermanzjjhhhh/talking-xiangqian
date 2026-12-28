import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Env } from "./index";

const API = "/api/private-avatar";
const ROOT = "/models/private";
const MANIFEST = ROOT + "/manifest.json";
const MODEL = "character.glb";
const COOKIE = "xq_private_avatar";
const TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_FAILURES = 8;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ADDRESSES = 1024;

// Best effort per Worker isolate. Fixed windows stay in insertion/expiry order.
const failures = new Map<string, { count: number; until: number }>();

function checkPasscode(address: string, input: unknown, passcode: string): 200 | 404 | 429 {
  const now = Date.now();
  for (const [ip, window] of failures) {
    if (window.until > now) break;
    failures.delete(ip);
  }
  const window = failures.get(address);
  if (window && window.count >= MAX_FAILURES) return 429;

  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (typeof input === "string" && timingSafeEqual(digest(input), digest(passcode))) {
    failures.delete(address);
    return 200;
  }
  if (window) {
    window.count++;
  } else {
    if (failures.size >= MAX_ADDRESSES) failures.delete(failures.keys().next().value!);
    failures.set(address, { count: 1, until: now + WINDOW_MS });
  }
  return 404;
}

function signature(expiry: number, passcode: string, secret = ""): string {
  // Rotating either setting must invalidate every previously issued cookie.
  return createHmac("sha256", JSON.stringify([passcode, secret]))
    .update(COOKIE + ":" + expiry)
    .digest("base64url");
}

function authenticated(request: Request, passcode: string, secret?: string): boolean {
  const cookies = (request.headers.get("Cookie") ?? "").split(";")
    .map((part) => part.trim()).filter((part) => part.startsWith(COOKIE + "="));
  if (cookies.length !== 1) return false;
  const match = /^([1-9]\d{0,14})\.([\w-]{43})$/.exec(cookies[0].slice(COOKIE.length + 1));
  if (!match) return false;
  const expiry = Number(match[1]);
  if (expiry <= Math.floor(Date.now() / 1000)) return false;
  const encoder = new TextEncoder();
  return timingSafeEqual(encoder.encode(match[2]), encoder.encode(signature(expiry, passcode, secret)));
}

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Vary": "Cookie",
  "X-Content-Type-Options": "nosniff",
};

function notFound(): Response {
  return new Response("Not Found", { status: 404, headers: privateHeaders });
}

function sessionResponse(requestId: string, token: string): Response {
  const response = Response.json({ ok: true, unlocked: !!token, requestId }, { headers: privateHeaders });
  const maxAge = token ? TTL_SECONDS : 0;
  response.headers.set("Set-Cookie",
    `${COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`);
  return response;
}

async function readJson(message: Request | Response, limit: number): Promise<Record<string, unknown> | null> {
  if (!message.body || Number(message.headers.get("Content-Length")) > limit) return null;
  try {
    const reader = message.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      limit -= value.byteLength;
      if (limit < 0) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    const parsed = JSON.parse(text + decoder.decode());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function mimeType(response: Response): string {
  return (response.headers.get("Content-Type") ?? "").split(";", 1)[0].trim().toLowerCase();
}

function validAsset(response: Response, file: string): boolean {
  if (response.status !== 200 || response.redirected || response.headers.get("Content-Length") === "0") return false;
  const type = mimeType(response);
  if (type === "application/octet-stream") return true;
  if (file.toLowerCase().endsWith(".glb")) return type === "model/gltf-binary";
  if (file === "CREDITS.md") return type === "text/markdown" || type === "text/plain";
  return /^image\/(png|jpeg|webp|ktx2)$/.test(type);
}

// Match the flat overlay filenames accepted by scripts/sync-private-assets.mjs.
function overlayFile(file: unknown): file is string {
  return typeof file === "string" && !/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(file) && (file === "CREDITS.md" ||
    /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.(glb|png|jpg|webp|ktx2)$/iu.test(file));
}

async function readOverlay(assets: Fetcher, url: URL, checkModel: boolean) {
  // Probe canonical URLs without inheriting client cookies, ranges or validators.
  const response = await assets.fetch(new Request(url.origin + MANIFEST));
  if (response.status !== 200 || response.redirected || mimeType(response) !== "application/json") return null;
  const manifest = await readJson(response, 64 * 1024);
  if (manifest?.schemaVersion !== 1 || manifest.model !== MODEL ||
      typeof manifest.assetVersion !== "string" || !manifest.assetVersion.trim() ||
      !Array.isArray(manifest.files) || !manifest.files.includes(MODEL) ||
      !manifest.files.every(overlayFile) ||
      new Set(manifest.files.map((file) => file.toLowerCase())).size !== manifest.files.length) {
    return null;
  }
  if (checkModel) {
    const model = await assets.fetch(new Request(url.origin + ROOT + "/" + MODEL, { method: "HEAD" }));
    if (!validAsset(model, MODEL)) return null;
  }
  return { schemaVersion: 1, model: MODEL, files: manifest.files, assetVersion: manifest.assetVersion };
}

async function handlePrivate(request: Request, env: Env, url: URL, requestId: string): Promise<Response> {
  const { pathname } = url;
  const status = pathname === API + "/status" && request.method === "GET";
  const unlock = pathname === API + "/unlock" && request.method === "POST";
  const asset = pathname.startsWith(ROOT + "/") && (request.method === "GET" || request.method === "HEAD");
  const origin = request.headers.get("Origin");
  if (request.method === "POST" && origin && origin !== url.origin) return notFound();
  if (pathname === API + "/logout" && request.method === "POST") return sessionResponse(requestId, "");
  if (!status && !unlock && !asset) return notFound();

  const locked = () => status ? Response.json({ unlocked: false }, { headers: privateHeaders }) : notFound();
  const passcode = env.PRIVATE_AVATAR_PASSCODE?.trim();
  const secret = env.PRIVATE_AVATAR_COOKIE_SECRET;
  if (!passcode || !env.ASSETS) return locked();
  if (unlock) {
    const body = await readJson(request, 4096);
    const address = request.headers.get("CF-Connecting-IP") || "unknown";
    const result = checkPasscode(address, body?.passcode, passcode);
    if (result === 429) {
      return Response.json({ ok: false, error: "请求过于频繁。", requestId }, { status: 429, headers: privateHeaders });
    }
    if (result !== 200) return notFound();
  } else if (!authenticated(request, passcode, secret)) {
    return locked();
  }

  try {
    const file = asset ? decodeURIComponent(pathname.slice(ROOT.length + 1)) : "";
    const manifest = await readOverlay(env.ASSETS, url, file !== MODEL);
    if (!manifest) return locked();
    if (unlock) {
      const expiry = Math.floor(Date.now() / 1000) + TTL_SECONDS;
      return sessionResponse(requestId, expiry + "." + signature(expiry, passcode, secret));
    }
    if (status) return Response.json({ unlocked: true, manifestUrl: MANIFEST }, { headers: privateHeaders });
    if (pathname === MANIFEST) {
      return new Response(request.method === "HEAD" ? null : JSON.stringify(manifest), {
        headers: { ...privateHeaders, "Content-Type": "application/json" },
      });
    }
    if (!manifest.files.includes(file)) return notFound();
    const assetUrl = url.origin + ROOT + "/" + encodeURIComponent(file);
    const response = await env.ASSETS.fetch(new Request(assetUrl, { method: request.method }));
    if (!validAsset(response, file) || (request.method === "GET" && !response.body)) return notFound();
    const headers = new Headers(privateHeaders);
    for (const name of ["Content-Type", "Content-Length", "Content-Encoding"]) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(request.method === "HEAD" ? null : response.body, { headers });
  } catch {
    return locked();
  }
}

export function routePrivateAvatar(request: Request, env: Env, url: URL, requestId: string) {
  const path = url.pathname;
  if (path === ROOT || path.startsWith(ROOT + "/") || path === API || path.startsWith(API + "/")) {
    return handlePrivate(request, env, url, requestId);
  }
  // Reject ambiguous paths before dispatching public assets to the binding.
  if (path.includes("//") || /%(?:2f|5c|25)/i.test(path)) return notFound();
  if (path.includes("%")) {
    try {
      if (decodeURIComponent(path).startsWith(ROOT)) return notFound();
    } catch {
      return notFound();
    }
  }
  return null;
}
