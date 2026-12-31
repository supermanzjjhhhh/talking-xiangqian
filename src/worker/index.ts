import { parseSeasonalDateOverride } from "../seasonal";
import { routePrivateAvatar } from "./privateAvatar";
import {
  checkRateLimit,
  RATE_LIMIT_RULES,
  type RateLimitResult,
  type RateLimitRoute,
} from "./rateLimit";
import type { ChatApiResponse, Emotion, HealthApiResponse, SttApiResponse } from "../types";
import {
  base64ToUint8,
  buildChatMessages,
  buildCustomSftMessages,
  buildLocalFallbackReply,
  CHAT_MODELS,
  extractModelText,
  getClientPersonaPack,
  personaCorpusPool,
  personaPack,
  postProcessReply,
  STT_MODELS,
  uint8ToBase64,
  validateChatPayload,
} from "./persona";
import {
  cleanTextForTts,
  DEFAULT_NEURAL_VOICE,
  resolveNeuralVoice,
  synthesizeCloneHook,
  synthesizeEdgeNeuralTts,
} from "./tts";

export interface Env {
  AI: {
    run(model: string, input: Record<string, unknown>): Promise<unknown>;
  };
  ASSETS?: Fetcher;
  TTS_CLONE_API_URL?: string;
  TTS_CLONE_API_KEY?: string;
  TTS_CLONE_VOICE_ID?: string;
  CHAT_CUSTOM_API_URL?: string;
  CHAT_CUSTOM_API_KEY?: string;
  CHAT_CUSTOM_MODEL?: string;
  CHAT_CUSTOM_PROMPT_MODE?: string;
  PRIVATE_AVATAR_PASSCODE?: string;
  PRIVATE_AVATAR_COOKIE_SECRET?: string;
}

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MODEL_TIMEOUT_MS = 14000;
const CUSTOM_CHAT_TIMEOUT_MS = 16000;

export function resolveCustomChatEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/chat/completions`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === "" || parsed.pathname === "/") {
      return `${trimmed}/v1/chat/completions`;
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

const ACCEPTED_AUDIO_CONTENT_TYPES = [
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/webm",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "application/octet-stream",
];

function logJson(level: "log" | "error", payload: Record<string, unknown>): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    ...payload,
  });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

function buildHeaders(request: Request, isJson = true): Headers {
  const headers = new Headers();
  if (isJson) {
    headers.set("Content-Type", "application/json; charset=utf-8");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Permissions-Policy", "microphone=(self)");
  headers.set("Cache-Control", "no-store");

  const origin = request.headers.get("Origin");
  const reqUrl = new URL(request.url);
  if (origin) {
    if (
      origin === reqUrl.origin ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
    ) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type, X-Session-Id");
      headers.set("Access-Control-Expose-Headers", "Retry-After, X-TTS-Engine");
      headers.set("Access-Control-Max-Age", "600");
    }
  }
  return headers;
}

function jsonResponse(
  request: Request,
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = buildHeaders(request, true);
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(data), {
    status,
    headers,
  });
}

function buildRateLimitedResponse(
  request: Request,
  route: RateLimitRoute,
  result: RateLimitResult,
  requestId: string,
): Response {
  const rule = RATE_LIMIT_RULES[route];
  logJson("log", {
    event: "rate_limited",
    route,
    dimension: result.dimension,
    retryAfterSec: result.retryAfterSec,
    limit: result.limit,
    requestId,
  });
  return jsonResponse(
    request,
    {
      ok: false,
      error: rule.message,
      retryAfterSec: result.retryAfterSec,
      requestId,
    },
    429,
    {
      "Retry-After": String(result.retryAfterSec),
      "X-RateLimit-Limit": String(result.limit),
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(result.resetAtSec),
    },
  );
}

async function runWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`model_timeout_${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handleHealth(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const liveCloneEnabled = Boolean(env.TTS_CLONE_API_URL && env.TTS_CLONE_API_KEY);
  const customChatEnabled = Boolean(env.CHAT_CUSTOM_API_URL?.trim());
  const customChatModel = env.CHAT_CUSTOM_MODEL?.trim() || "xiangqian-lora";
  const body: HealthApiResponse = {
    ok: true,
    name: personaPack.name,
    models: {
      chat: customChatEnabled ? [`custom:${customChatModel}`, ...CHAT_MODELS] : CHAT_MODELS,
      stt: STT_MODELS,
      tts: liveCloneEnabled
        ? ["zipvoice-distill-static", "zipvoice-distill-int8-live", "edge-neural-v2"]
        : ["zipvoice-distill-static", "edge-neural-v2"],
    },
    quotesCount: personaPack.iconicQuotes.length,
    corpusPool: {
      lines: personaCorpusPool.lines.length,
      pairs: personaCorpusPool.pairs.length,
      multiturn: (personaCorpusPool.threads ?? []).length,
    },
  };
  logJson("log", { event: "health_ok", requestId, quotesCount: body.quotesCount });
  return jsonResponse(request, body);
}

async function handlePersona(request: Request, requestId: string): Promise<Response> {
  const pack = getClientPersonaPack();
  logJson("log", {
    event: "persona_served",
    requestId,
    quotesCount: pack.iconicQuotes.length,
  });
  return jsonResponse(request, pack);
}

async function handleChat(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const rateLimit = checkRateLimit("chat", request);
  if (!rateLimit.allowed) {
    return buildRateLimitedResponse(request, "chat", rateLimit, requestId);
  }
  const startedAt = Date.now();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    logJson("error", { event: "chat_bad_json", requestId });
    return jsonResponse(request, { ok: false, error: "请求体不是合法 JSON。", requestId }, 400);
  }

  const input = validateChatPayload(body);
  if (!input) {
    logJson("error", { event: "chat_invalid_payload", requestId });
    return jsonResponse(
      request,
      { ok: false, error: "message 必须为 1～500 字的非空字符串。", requestId },
      400,
    );
  }

  const reqUrl = new URL(request.url);
  const allowSeasonalOverride =
    reqUrl.hostname === "localhost" ||
    reqUrl.hostname === "127.0.0.1" ||
    reqUrl.hostname.endsWith(".test");
  const seasonalDate = allowSeasonalOverride
    ? parseSeasonalDateOverride(reqUrl.search)
    : null;

  const promptContext = {
    timeContext: input.timeContext,
    userProfileSummary: input.userProfileSummary,
    seasonalDate,
  };

  const messages = buildChatMessages(
    input.message,
    input.history,
    input.mood,
    input.blockRisk,
    promptContext,
  );

  let lastError: string | null = null;

  // Tier 1: Optional pluggable OpenAI-compatible fine-tuned model hook
  const rawCustomUrl = env.CHAT_CUSTOM_API_URL?.trim();
  if (rawCustomUrl) {
    const customEndpoint = resolveCustomChatEndpoint(rawCustomUrl);
    const customModelName = env.CHAT_CUSTOM_MODEL?.trim() || "xiangqian-lora";
    const promptMode = env.CHAT_CUSTOM_PROMPT_MODE?.trim().toLowerCase();
    const customMessages =
      promptMode === "sft"
        ? buildCustomSftMessages(
            input.message,
            input.history,
            input.mood,
            input.blockRisk,
            promptContext,
          )
        : messages;
    const customStart = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CUSTOM_CHAT_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      const apiKey = env.CHAT_CUSTOM_API_KEY?.trim();
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const res = await fetch(customEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: customModelName,
          messages: customMessages,
          max_tokens: 220,
          temperature: 0.75,
          stream: false,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`custom_chat_http_${res.status}`);
      }
      const rawOutput = (await res.json()) as unknown;
      const extracted = extractModelText(rawOutput);
      if (!extracted) {
        throw new Error("empty_custom_model_output");
      }
      const normalized = postProcessReply(
        extracted,
        input.message,
        input.mood,
        input.blockRisk,
      );
      const payload: ChatApiResponse = {
        ok: true,
        ...normalized,
        modelUsed: `custom:${customModelName}`,
        fallback: false,
        requestId,
      };
      logJson("log", {
        event: "chat_ok",
        requestId,
        modelUsed: payload.modelUsed,
        promptMode: promptMode === "sft" ? "sft" : "default",
        emotion: payload.emotion,
        blockRiskDelta: payload.blockRiskDelta,
        moodDelta: payload.moodDelta,
        latencyMs: Date.now() - customStart,
        totalMs: Date.now() - startedAt,
      });
      return jsonResponse(request, payload);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logJson("error", {
        event: "chat_custom_hook_failed",
        requestId,
        model: customModelName,
        error: lastError,
        latencyMs: Date.now() - customStart,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  for (const model of CHAT_MODELS) {
    const modelStart = Date.now();
    try {
      const aiInput: Record<string, unknown> = {
        messages,
        max_tokens: 220,
        temperature: 0.78,
      };
      if (!model.includes("llama")) {
        aiInput.chat_template_kwargs = { enable_thinking: false };
      }

      const output = await runWithTimeout(
        env.AI.run(model, aiInput),
        MODEL_TIMEOUT_MS,
      );

      const extracted = extractModelText(output);
      if (!extracted) {
        throw new Error("empty_model_output");
      }

      const normalized = postProcessReply(
        extracted,
        input.message,
        input.mood,
        input.blockRisk,
      );

      const payload: ChatApiResponse = {
        ok: true,
        ...normalized,
        modelUsed: model,
        fallback: false,
        requestId,
      };

      logJson("log", {
        event: "chat_ok",
        requestId,
        modelUsed: model,
        emotion: payload.emotion,
        blockRiskDelta: payload.blockRiskDelta,
        moodDelta: payload.moodDelta,
        latencyMs: Date.now() - modelStart,
        totalMs: Date.now() - startedAt,
      });
      return jsonResponse(request, payload);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logJson("error", {
        event: "chat_model_failed",
        requestId,
        model,
        error: lastError,
        latencyMs: Date.now() - modelStart,
      });
    }
  }

  const fallbackReply = buildLocalFallbackReply(
    input.message,
    input.mood,
    input.blockRisk,
  );
  const payload: ChatApiResponse = {
    ok: true,
    ...fallbackReply,
    modelUsed: "local-persona-fallback",
    fallback: true,
    requestId,
  };
  logJson("log", {
    event: "chat_fallback",
    requestId,
    lastError,
    emotion: payload.emotion,
    totalMs: Date.now() - startedAt,
  });
  return jsonResponse(request, payload);
}

async function handleStt(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const rateLimit = checkRateLimit("stt", request);
  if (!rateLimit.allowed) {
    return buildRateLimitedResponse(request, "stt", rateLimit, requestId);
  }
  const startedAt = Date.now();
  const contentType = (request.headers.get("Content-Type") || "").toLowerCase();

  let audioBytes: Uint8Array | null = null;
  let audioBase64 = "";

  if (contentType.includes("application/json")) {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(request, { ok: false, error: "请求体不是合法 JSON。", requestId }, 400);
    }
    const record = body as Record<string, unknown> | null;
    if (!record || typeof record.audioBase64 !== "string" || !record.audioBase64.trim()) {
      return jsonResponse(request, { ok: false, error: "缺少 audioBase64 字段。", requestId }, 400);
    }
    audioBytes = base64ToUint8(record.audioBase64);
    if (!audioBytes || audioBytes.byteLength === 0) {
      return jsonResponse(request, { ok: false, error: "audioBase64 内容无效。", requestId }, 400);
    }
    if (audioBytes.byteLength > MAX_AUDIO_BYTES) {
      return jsonResponse(request, { ok: false, error: "音频超过 5MB 上限。", requestId }, 400);
    }
    audioBase64 = uint8ToBase64(audioBytes);
  } else {
    const isAllowed = ACCEPTED_AUDIO_CONTENT_TYPES.some((t) => contentType.includes(t));
    if (contentType && !isAllowed) {
      return jsonResponse(
        request,
        { ok: false, error: `不支持的音频格式: ${contentType}`, requestId },
        400,
      );
    }
    const declaredLen = Number(request.headers.get("Content-Length") || "0");
    if (Number.isFinite(declaredLen) && declaredLen > MAX_AUDIO_BYTES) {
      return jsonResponse(request, { ok: false, error: "音频超过 5MB 上限。", requestId }, 400);
    }
    const buf = await request.arrayBuffer();
    if (!buf || buf.byteLength === 0) {
      return jsonResponse(request, { ok: false, error: "音频数据为空。", requestId }, 400);
    }
    if (buf.byteLength > MAX_AUDIO_BYTES) {
      return jsonResponse(request, { ok: false, error: "音频超过 5MB 上限。", requestId }, 400);
    }
    audioBytes = new Uint8Array(buf);
    audioBase64 = uint8ToBase64(audioBytes);
  }

  let lastError: string | null = null;
  for (const model of STT_MODELS) {
    const modelStart = Date.now();
    try {
      const input =
        model === "@cf/openai/whisper-large-v3-turbo"
          ? {
              audio: audioBase64,
              language: "zh",
              task: "transcribe",
              vad_filter: true,
            }
          : {
              audio: Array.from(audioBytes),
            };

      const raw = await runWithTimeout(env.AI.run(model, input), MODEL_TIMEOUT_MS);
      const text =
        raw && typeof raw === "object" && typeof (raw as { text?: unknown }).text === "string"
          ? (raw as { text: string }).text.trim()
          : "";

      const payload: SttApiResponse = {
        ok: true,
        text,
        modelUsed: model,
        requestId,
      };
      logJson("log", {
        event: "stt_ok",
        requestId,
        modelUsed: model,
        bytes: audioBytes.byteLength,
        textLength: text.length,
        latencyMs: Date.now() - modelStart,
        totalMs: Date.now() - startedAt,
      });
      return jsonResponse(request, payload);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logJson("error", {
        event: "stt_model_failed",
        requestId,
        model,
        bytes: audioBytes.byteLength,
        error: lastError,
        latencyMs: Date.now() - modelStart,
      });
    }
  }

  logJson("error", {
    event: "stt_all_failed",
    requestId,
    bytes: audioBytes.byteLength,
    lastError,
    totalMs: Date.now() - startedAt,
  });
  return jsonResponse(
    request,
    {
      ok: false,
      error: "语音识别暂时不可用，可以先打字聊。",
      requestId,
    },
    502,
  );
}

const VALID_TTS_EMOTIONS = new Set<Emotion>([
  "idle",
  "talk",
  "laugh",
  "annoyed",
  "surprised",
]);

async function sha256HexShort(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 12; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function handleTts(
  request: Request,
  env: Env,
  requestId: string,
): Promise<Response> {
  const rateLimit = checkRateLimit("tts", request);
  if (!rateLimit.allowed) {
    return buildRateLimitedResponse(request, "tts", rateLimit, requestId);
  }
  const startedAt = Date.now();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, { ok: false, error: "请求体不是合法 JSON。", requestId }, 400);
  }

  const record = body as Record<string, unknown> | null;
  if (!record || typeof record.text !== "string") {
    return jsonResponse(request, { ok: false, error: "text 必须为非空字符串。", requestId }, 400);
  }
  const cleanText = cleanTextForTts(record.text);
  if (!cleanText) {
    return jsonResponse(request, { ok: false, error: "清洗后的文本为空。", requestId }, 400);
  }
  if (cleanText.length > 200) {
    return jsonResponse(request, { ok: false, error: "单次合成文本不能超过 200 字。", requestId }, 400);
  }

  const emotion: Emotion =
    typeof record.emotion === "string" && VALID_TTS_EMOTIONS.has(record.emotion as Emotion)
      ? (record.emotion as Emotion)
      : "talk";
  const requestedVoice = typeof record.voice === "string" ? record.voice.trim() : "";
  const voice = requestedVoice ? resolveNeuralVoice(requestedVoice) : DEFAULT_NEURAL_VOICE;

  const useCloneHook = Boolean(env.TTS_CLONE_API_URL && env.TTS_CLONE_API_KEY && !requestedVoice);
  const cacheMode = useCloneHook ? "clone" : voice;
  const cacheHash = await sha256HexShort(`${cacheMode}|${emotion}|${cleanText}`);
  const reqOrigin = new URL(request.url).origin;
  const cacheKeyUrl = new Request(`${reqOrigin}/__tts_cache__/${cacheHash}.mp3`, {
    method: "GET",
  });

  const edgeCache =
    typeof caches !== "undefined" && "default" in caches ? caches.default : null;
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(cacheKeyUrl);
      if (hit) {
        const hitHeaders = buildHeaders(request, false);
        hitHeaders.set("Content-Type", "audio/mpeg");
        hitHeaders.set("Cache-Control", "public, max-age=86400");
        hitHeaders.set("X-TTS-Cache", "HIT");
        hitHeaders.set("X-TTS-Engine", hit.headers.get("X-TTS-Engine") || cacheMode);
        logJson("log", {
          event: "tts_cache_hit",
          requestId,
          voice: cacheMode,
          emotion,
          textLen: cleanText.length,
          latencyMs: Date.now() - startedAt,
        });
        return new Response(hit.body, { status: 200, headers: hitHeaders });
      }
    } catch {
      // Cache API unavailable in unit test runtime
    }
  }

  // Tier 1: Optional pluggable external live voice clone API
  if (useCloneHook) {
    try {
      const cloneAudio = await synthesizeCloneHook(cleanText, env, emotion);
      if (cloneAudio) {
        const headers = buildHeaders(request, false);
        headers.set("Content-Type", "audio/mpeg");
        headers.set("Cache-Control", "public, max-age=86400");
        headers.set("X-TTS-Cache", "MISS");
        headers.set("X-TTS-Engine", "external-clone-hook");
        if (edgeCache) {
          await edgeCache.put(cacheKeyUrl, new Response(cloneAudio.slice(), { headers })).catch(() => undefined);
        }
        logJson("log", {
          event: "tts_ok",
          requestId,
          engine: "external-clone-hook",
          bytes: cloneAudio.byteLength,
          textLen: cleanText.length,
          latencyMs: Date.now() - startedAt,
        });
        return new Response(cloneAudio, { status: 200, headers });
      }
    } catch (err) {
      logJson("error", {
        event: "tts_clone_hook_failed",
        requestId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Tier 2: Edge Neural TTS v2 DRM
  try {
    const result = await synthesizeEdgeNeuralTts(cleanText, { voice, emotion });
    const headers = buildHeaders(request, false);
    headers.set("Content-Type", "audio/mpeg");
    headers.set("Cache-Control", "public, max-age=86400");
    headers.set("X-TTS-Cache", "MISS");
    headers.set("X-TTS-Engine", `edge-neural:${result.voice}`);

    if (edgeCache) {
      await edgeCache
        .put(cacheKeyUrl, new Response(result.audio.slice(), { headers }))
        .catch(() => undefined);
    }

    logJson("log", {
      event: "tts_ok",
      requestId,
      engine: `edge-neural:${result.voice}`,
      emotion,
      bytes: result.audio.byteLength,
      textLen: cleanText.length,
      latencyMs: Date.now() - startedAt,
    });
    return new Response(result.audio, { status: 200, headers });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logJson("error", {
      event: "tts_failed",
      requestId,
      voice,
      emotion,
      error: msg,
      latencyMs: Date.now() - startedAt,
    });
    return jsonResponse(
      request,
      { ok: false, error: "云端神经语音暂时不可用。", detail: msg, requestId },
      502,
    );
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);
    const { pathname } = url;

    const privateResponse = routePrivateAvatar(request, env, url, requestId);
    if (privateResponse) return privateResponse;

    if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
      return new Response(null, {
        status: 204,
        headers: buildHeaders(request, false),
      });
    }

    if (pathname === "/api/health" && request.method === "GET") {
      return handleHealth(request, env, requestId);
    }
    if (pathname === "/api/persona" && request.method === "GET") {
      return handlePersona(request, requestId);
    }
    if (pathname === "/api/chat" && request.method === "POST") {
      return handleChat(request, env, requestId);
    }
    if (pathname === "/api/stt" && request.method === "POST") {
      return handleStt(request, env, requestId);
    }
    if (pathname === "/api/tts" && request.method === "POST") {
      return handleTts(request, env, requestId);
    }
    if (pathname.startsWith("/api/")) {
      return jsonResponse(request, { ok: false, error: "接口不存在。", requestId }, 404);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return jsonResponse(request, { ok: false, error: "Not Found", requestId }, 404);
  },
};
