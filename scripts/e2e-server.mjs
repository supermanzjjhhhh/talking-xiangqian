import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_HOST = process.env.E2E_HOST?.trim() || "127.0.0.1";
const DEFAULT_PORT = Number(process.env.E2E_PORT || "4173");
const WORKER_ROOT = resolve(".cloudflare/output/v1/workers/default");
const ASSETS_DIR = join(WORKER_ROOT, "assets");
const WORKER_ENTRY = join(WORKER_ROOT, "bundle/index.js");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ktx2": "image/ktx2",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};

/**
 * Matches the `assets.runWorkerFirst` rules declared in `cloudflare.config.ts`:
 * ["/api/*", "/models/private", "/models/private/*", "/*%*", "//*", "/models//*"]
 */
export function shouldRunWorkerFirst(rawPathname) {
  if (rawPathname === "/api" || rawPathname.startsWith("/api/")) return true;
  if (rawPathname === "/models/private" || rawPathname.startsWith("/models/private/")) return true;
  if (rawPathname.includes("%")) return true;
  if (rawPathname.startsWith("//") || rawPathname.startsWith("/models//")) return true;
  return false;
}

function getMimeType(filePath) {
  return MIME_TYPES[extname(filePath).toLowerCase()] || "application/octet-stream";
}

function serveStaticAsset(pathname, method = "GET") {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return new Response("Not Found", { status: 404 });
  }

  const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const resolvedPath = resolve(ASSETS_DIR, relativePath);
  const assetsPrefix = ASSETS_DIR.endsWith(sep) ? ASSETS_DIR : ASSETS_DIR + sep;

  if (resolvedPath !== ASSETS_DIR && !resolvedPath.startsWith(assetsPrefix)) {
    return new Response("Not Found", { status: 404 });
  }

  let filePath = resolvedPath;
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, "index.html");
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    return new Response("Not Found", { status: 404 });
  }

  const data = readFileSync(filePath);
  const headers = new Headers({
    "Content-Type": getMimeType(filePath),
    "Content-Length": String(data.byteLength),
    "Cache-Control": "no-store",
  });

  return new Response(method === "HEAD" ? null : data, {
    status: 200,
    headers,
  });
}

function createStubAi() {
  return {
    async run(model, input) {
      if (String(model).includes("whisper")) {
        return {
          text: "测试语音转文字成功",
        };
      }

      const messages = Array.isArray(input?.messages) ? input.messages : [];
      const lastUser = [...messages].reverse().find((m) => m?.role === "user");
      const prompt = typeof lastUser?.content === "string" ? lastUser.content : "";

      if (/前姨/.test(prompt)) {
        return {
          response: JSON.stringify({
            reply: "再喊前姨我现在就拉黑你。",
            emotion: "annoyed",
            moodDelta: -15,
            blockRiskDelta: 30,
          }),
        };
      }

      if (/奶茶/.test(prompt)) {
        return {
          response: JSON.stringify({
            reply: "行吧，这杯奶茶算你懂事。",
            emotion: "laugh",
            moodDelta: 8,
            blockRiskDelta: -8,
          }),
        };
      }

      return {
        response: JSON.stringify({
          reply: "行吧，收到你的消息了，别烦我。",
          emotion: "talk",
          moodDelta: 2,
          blockRiskDelta: 0,
        }),
      };
    },
  };
}

function createWorkerEnv() {
  const passcode = process.env.PRIVATE_AVATAR_PASSCODE?.trim();
  const cookieSecret =
    process.env.PRIVATE_AVATAR_COOKIE_SECRET?.trim() || (passcode ? "e2e-local-cookie-secret" : undefined);

  return {
    AI: createStubAi(),
    ASSETS: {
      async fetch(input) {
        const req = input instanceof Request ? input : new Request(input);
        const url = new URL(req.url);
        return serveStaticAsset(url.pathname, req.method);
      },
    },
    ...(passcode ? { PRIVATE_AVATAR_PASSCODE: passcode } : {}),
    ...(cookieSecret ? { PRIVATE_AVATAR_COOKIE_SECRET: cookieSecret } : {}),
  };
}

async function readNodeRequestBody(req) {
  if (req.method === "GET" || req.method === "HEAD") {
    return undefined;
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

async function writeWebResponse(res, webRes) {
  const headers = {};
  const setCookies =
    typeof webRes.headers.getSetCookie === "function" ? webRes.headers.getSetCookie() : [];

  for (const [key, value] of webRes.headers.entries()) {
    if (key.toLowerCase() === "set-cookie") continue;
    headers[key] = value;
  }
  if (setCookies.length > 0) {
    headers["set-cookie"] = setCookies;
  }

  const bodyBuffer = webRes.body ? Buffer.from(await webRes.arrayBuffer()) : null;
  res.writeHead(webRes.status, headers);
  if (bodyBuffer && bodyBuffer.byteLength > 0) {
    res.end(bodyBuffer);
  } else {
    res.end();
  }
}

export async function startE2eServer({ host = DEFAULT_HOST, port = DEFAULT_PORT } = {}) {
  if (!existsSync(WORKER_ENTRY) || !existsSync(ASSETS_DIR)) {
    throw new Error(
      `Built Worker output not found at ${WORKER_ROOT}. Run "npm run build" before starting the E2E server.`,
    );
  }

  const mod = await import(pathToFileURL(WORKER_ENTRY).href);
  const worker = mod.default;
  if (!worker || typeof worker.fetch !== "function") {
    throw new Error(`Invalid built Worker entrypoint at ${WORKER_ENTRY}`);
  }

  const env = createWorkerEnv();

  const server = createServer(async (req, res) => {
    try {
      const rawUrl = req.url || "/";
      const queryIndex = rawUrl.indexOf("?");
      const rawPathname = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
      const origin = `http://${req.headers.host || `${host}:${port}`}`;

      if (!shouldRunWorkerFirst(rawPathname) && (req.method === "GET" || req.method === "HEAD")) {
        const staticRes = serveStaticAsset(rawPathname, req.method);
        await writeWebResponse(res, staticRes);
        return;
      }

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else {
          headers.set(key, value);
        }
      }

      const body = await readNodeRequestBody(req);
      const webReq = new Request(`${origin}${rawUrl}`, {
        method: req.method || "GET",
        headers,
        body,
      });

      const webRes = await worker.fetch(webReq, env);
      await writeWebResponse(res, webRes);
    } catch (err) {
      const message = err instanceof Error ? err.stack || err.message : String(err);
      console.error(`[e2e-server] request error: ${message}`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      }
      res.end(JSON.stringify({ ok: false, error: "E2E bridge internal error" }));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startE2eServer();
  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : DEFAULT_PORT;
  console.log(`[e2e-server] Listening on http://${DEFAULT_HOST}:${boundPort}`);

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
