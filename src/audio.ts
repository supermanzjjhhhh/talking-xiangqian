// Web Audio SFX, cloned Xiangqian voice + neural TTS with real-amplitude lip-sync, 16kHz WAV recorder, and Talking Tom pitch-up repeat

import { BurstThrottle, parseRetryAfterSec } from "./clientGuard";
import type { Emotion } from "./types";
import {
  isTtsQueueAbortError,
  SerialTtsQueue,
  splitTtsChunks,
  TtsQueueAbortError,
} from "./ttsQueue";
import {
  normalizeForAudioKey,
  normalizeForFuzzyKey,
  resolveStaticClipUrls,
  voiceManifest,
} from "./voiceMatch";

export {
  normalizeForAudioKey,
  normalizeForFuzzyKey,
  resolveStaticClipUrls,
  SerialTtsQueue,
  splitTtsChunks,
};

export interface VoicePreset {
  id: string;
  label: string;
}

export const VOICE_PRESETS: ReadonlyArray<VoicePreset> = [
  { id: "auto", label: "前姐真声克隆（预蒸馏 + 云端自动，推荐）" },
  { id: "neural:zh-TW-HsiaoYuNeural", label: "云端神经 · 晓雨（低稳松弛女声，最贴原声）" },
  { id: "neural:zh-TW-HsiaoChenNeural", label: "云端神经 · 晓臻（自然清亮女声）" },
  { id: "neural:zh-CN-XiaoxiaoNeural", label: "云端神经 · 晓晓（标准温和女声）" },
  { id: "neural:zh-CN-XiaoyiNeural", label: "云端神经 · 晓伊（灵动活泼女声）" },
  { id: "neural:zh-CN-liaoning-XiaobeiNeural", label: "云端神经 · 晓北（东北调皮女声）" },
  { id: "neural:zh-CN-shaanxi-XiaoniNeural", label: "云端神经 · 晓妮（陕西方言女声）" },
  { id: "browser", label: "浏览器本地系统语音（离线兜底）" },
];

const VALID_PRESET_IDS = new Set(VOICE_PRESETS.map((p) => p.id));
const MAX_BUFFER_CACHE = 48;
const STATIC_CLIP_TIMEOUT_MS = 8000;
const DYNAMIC_TTS_TIMEOUT_MS = 20000;
const INTER_CHUNK_GAP_MS = 45;
// Tiny valid 1-sample silent PCM WAV for pre-unlocking HTMLAudioElement inside a user gesture
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export type TtsState = "loading" | "playing" | "fallback" | "silent";

export interface TtsCallbacks {
  onStart?: () => void;
  onMouthPulse?: (open: boolean, level?: number) => void;
  onEnd?: () => void;
  onStateChange?: (state: TtsState, engine?: string) => void;
  onRateLimit?: (retryAfterSec: number, message?: string) => void;
}

export interface SpeakOptions {
  emotion?: Emotion;
  rate?: number;
  pitch?: number;
  staticOnly?: boolean;
  voiceOverride?: string;
  ignoreMute?: boolean;
}

export interface MicRecordingSession {
  stop: () => Promise<{ wavBlob: Blob; audioBuffer: AudioBuffer | null }>;
  cancel: () => void;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private preferredVoiceId = "auto";
  private mouthTimer: number | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activePlaybackRaf: number | null = null;
  private activeSpeechSource: AudioBufferSourceNode | null = null;
  private activeSpeechRaf: number | null = null;
  private activeSpeechSafetyTimer: number | null = null;
  private sharedAudioEl: HTMLAudioElement | null = null;
  private htmlAudioUnlocked = false;
  private webAudioUnlocked = false;
  private activeHtmlAudio: HTMLAudioElement | null = null;
  private activeHtmlAudioUrl: string | null = null;
  private activeAbort: AbortController | null = null;
  private speechFallbackTimer: number | null = null;
  private interChunkTimer: number | null = null;
  private activePlaybackAbortResolve: (() => void) | null = null;
  private ttsQueue = new SerialTtsQueue();
  private isSpeaking = false;
  private speakSeq = 0;
  private audioCache = new Map<string, AudioBuffer>();
  private prewarmInFlight = new Set<string>();
  private audioEngineCache = new Map<string, string>();
  private sessionId: string | null = null;
  // 动态 /api/tts 突发节流（10 秒内最多 5 次未命中本地缓存的云端合成请求，预克隆静态音频不受影响）
  private dynamicTtsThrottle = new BurstThrottle(5, 10_000);

  setSessionId(sessionId: string): void {
    this.sessionId = sessionId.trim() || null;
  }

  resetDynamicTtsThrottle(): void {
    this.dynamicTtsThrottle.reset();
  }

  getContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }
    return this.ctx;
  }

  unlock(): void {
    if (typeof window === "undefined") return;
    const ctx = this.getContext();
    if (ctx) {
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => undefined);
      }
      if (!this.webAudioUnlocked) {
        try {
          const buf = ctx.createBuffer(1, 1, 22050);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);
          src.start(0);
          this.webAudioUnlocked = true;
        } catch {
          // Will retry on next gesture
        }
      }
    }
    if (!this.sharedAudioEl && typeof Audio !== "undefined") {
      this.sharedAudioEl = new Audio();
      this.sharedAudioEl.preload = "auto";
    }
    if (this.sharedAudioEl && !this.htmlAudioUnlocked) {
      const el = this.sharedAudioEl;
      try {
        el.muted = true;
        el.src = SILENT_WAV_DATA_URI;
        const p = el.play();
        if (p && typeof p.then === "function") {
          void p
            .then(() => {
              el.pause();
              el.currentTime = 0;
              el.muted = false;
              this.htmlAudioUnlocked = true;
            })
            .catch(() => {
              el.muted = false;
            });
        } else {
          el.muted = false;
          this.htmlAudioUnlocked = true;
        }
      } catch {
        el.muted = false;
      }
    }
  }

  getVoicePresets(): ReadonlyArray<VoicePreset> {
    return VOICE_PRESETS;
  }

  getClipCount(): number {
    return voiceManifest.clipCount || Object.keys(voiceManifest.clips || {}).length;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopSpeech();
      this.stopRepeatPlayback();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setPreferredVoice(voiceId: string): void {
    this.preferredVoiceId = VALID_PRESET_IDS.has(voiceId) ? voiceId : "auto";
  }

  getPreferredVoice(): string {
    return this.preferredVoiceId;
  }

  getChineseVoices(): SpeechSynthesisVoice[] {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      return [];
    }
    const all = window.speechSynthesis.getVoices();
    const zh = all.filter(
      (v) =>
        /^zh/i.test(v.lang) ||
        /chinese|mandarin|cantonese|xiaoxiao|tingting|huihui|yaoyao|mei-jia|sinji/i.test(
          v.name,
        ),
    );
    return zh.sort((a, b) => this.scoreVoice(b) - this.scoreVoice(a));
  }

  private scoreVoice(voice: SpeechSynthesisVoice): number {
    let score = 0;
    const name = voice.name.toLowerCase();
    const lang = voice.lang.toLowerCase();
    if (lang.includes("zh-cn")) score += 30;
    else if (lang.includes("zh-hk") || lang.includes("zh-tw")) score += 18;
    else if (lang.startsWith("zh")) score += 12;

    if (/natural|neural|online/.test(name)) score += 20;
    if (
      /xiaoxiao|xiaoyi|xiaomeng|tingting|huihui|yaoyao|mei-jia|lili|sin-ji|yating|hsiao|female|女/.test(
        name,
      )
    ) {
      score += 25;
    }
    if (/yunxi|yunyang|yunjian|kangkang|danny|male|男/.test(name)) {
      score -= 18;
    }
    return score;
  }

  pickBestVoice(): SpeechSynthesisVoice | null {
    const voices = this.getChineseVoices();
    return voices.length > 0 ? voices[0] : null;
  }

  stripWeChatTagsForSpeech(text: string): string {
    return normalizeForAudioKey(text);
  }

  private getCachedBuffer(cacheKey: string): AudioBuffer | null {
    const hit = this.audioCache.get(cacheKey);
    if (!hit) return null;
    // Refresh LRU order
    this.audioCache.delete(cacheKey);
    this.audioCache.set(cacheKey, hit);
    return hit;
  }

  private setCachedBuffer(cacheKey: string, buffer: AudioBuffer, engine?: string): void {
    if (this.audioCache.has(cacheKey)) {
      this.audioCache.delete(cacheKey);
      this.audioEngineCache.delete(cacheKey);
    } else if (this.audioCache.size >= MAX_BUFFER_CACHE) {
      const oldest = this.audioCache.keys().next().value;
      if (oldest !== undefined) {
        this.audioCache.delete(oldest);
        this.audioEngineCache.delete(oldest);
      }
    }
    this.audioCache.set(cacheKey, buffer);
    if (engine) {
      this.audioEngineCache.set(cacheKey, engine);
    }
  }

  async prewarmStaticClips(texts: string[]): Promise<void> {
    if (typeof window === "undefined" || typeof fetch !== "function") return;
    const ctx = this.getContext();
    if (!ctx) return;

    const urls = new Set<string>();
    for (const text of texts) {
      const resolved = resolveStaticClipUrls(text);
      if (!resolved) continue;
      for (const url of resolved) {
        const cacheKey = `clip:${url}`;
        if (!this.audioCache.has(cacheKey) && !this.prewarmInFlight.has(url)) {
          urls.add(url);
        }
      }
    }

    const queue = Array.from(urls);
    const concurrency = 4;
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length > 0) {
        const url = queue.shift();
        if (!url) break;
        const cacheKey = `clip:${url}`;
        if (this.audioCache.has(cacheKey) || this.prewarmInFlight.has(url)) continue;
        this.prewarmInFlight.add(url);
        try {
          const res = await fetch(url);
          if (!res.ok) continue;
          const arr = await res.arrayBuffer();
          if (arr.byteLength < 256) continue;
          const decoded = await ctx.decodeAudioData(arr.slice(0));
          this.setCachedBuffer(cacheKey, decoded);
        } catch {
          // Non-fatal: static clip will be fetched on demand when played
        } finally {
          this.prewarmInFlight.delete(url);
        }
      }
    });
    await Promise.all(workers);
  }

  stopSpeech(): void {
    this.speakSeq += 1;
    // 立即中止在途及队列中待发出的实时 TTS 请求
    this.ttsQueue.cancelAll();
    if (this.interChunkTimer !== null) {
      window.clearTimeout(this.interChunkTimer);
      this.interChunkTimer = null;
    }
    if (this.activePlaybackAbortResolve) {
      const resolveAbort = this.activePlaybackAbortResolve;
      this.activePlaybackAbortResolve = null;
      resolveAbort();
    }
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    if (this.activeSpeechRaf !== null) {
      window.cancelAnimationFrame(this.activeSpeechRaf);
      this.activeSpeechRaf = null;
    }
    if (this.activeSpeechSafetyTimer !== null) {
      window.clearTimeout(this.activeSpeechSafetyTimer);
      this.activeSpeechSafetyTimer = null;
    }
    if (this.activeSpeechSource) {
      try {
        this.activeSpeechSource.stop();
      } catch {
        // Already stopped
      }
      this.activeSpeechSource = null;
    }
    if (this.activeHtmlAudio) {
      try {
        this.activeHtmlAudio.onended = null;
        this.activeHtmlAudio.onerror = null;
        this.activeHtmlAudio.pause();
        if (this.activeHtmlAudio !== this.sharedAudioEl) {
          this.activeHtmlAudio.src = "";
        }
      } catch {
        // Ignore
      }
      this.activeHtmlAudio = null;
    }
    if (this.activeHtmlAudioUrl) {
      try {
        URL.revokeObjectURL(this.activeHtmlAudioUrl);
      } catch {
        // Ignore
      }
      this.activeHtmlAudioUrl = null;
    }
    if (this.mouthTimer !== null) {
      window.clearInterval(this.mouthTimer);
      this.mouthTimer = null;
    }
    if (this.speechFallbackTimer !== null) {
      window.clearTimeout(this.speechFallbackTimer);
      this.speechFallbackTimer = null;
    }
    this.isSpeaking = false;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore cancel errors in quirky mobile browsers
      }
    }
  }

  speak(
    text: string,
    callbacks: TtsCallbacks = {},
    options: SpeakOptions = {},
  ): void {
    this.stopSpeech();
    const seq = this.speakSeq;
    const cleanText = normalizeForAudioKey(text);
    if (!cleanText) return;

    const effectiveMuted = options.ignoreMute ? false : this.muted;
    const effectiveVoiceId =
      options.voiceOverride && VALID_PRESET_IDS.has(options.voiceOverride)
        ? options.voiceOverride
        : this.preferredVoiceId;

    // Even when muted, run a brief visual lip-sync pulse so character still feels alive
    if (effectiveMuted || typeof window === "undefined") {
      this.runVisualOnlyPulse(cleanText, seq, callbacks, "muted");
      return;
    }

    // Unlock Web Audio & shared HTMLAudioElement synchronously inside the user gesture stack
    this.unlock();

    if (effectiveVoiceId === "browser" && !options.staticOnly) {
      this.speakWithBrowserSynthesis(
        cleanText,
        seq,
        callbacks,
        options.rate ?? 1.04,
        options.pitch ?? 1.08,
        false,
      );
      return;
    }

    void this.speakWithAudioPipeline(
      cleanText,
      seq,
      callbacks,
      options,
      effectiveVoiceId,
      effectiveMuted,
    );
  }

  private runVisualOnlyPulse(
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    engine = "visual-only",
  ): void {
    if (seq !== this.speakSeq) return;
    const approxMs = Math.min(2600, Math.max(650, cleanText.length * 140));
    let open = true;
    callbacks.onStateChange?.("silent", engine);
    callbacks.onStart?.();
    callbacks.onMouthPulse?.(true, 0.65);
    this.mouthTimer = window.setInterval(() => {
      if (seq !== this.speakSeq) return;
      open = !open;
      callbacks.onMouthPulse?.(open, open ? 0.65 : 0.08);
    }, 145);
    this.speechFallbackTimer = window.setTimeout(() => {
      if (seq !== this.speakSeq) return;
      if (this.mouthTimer !== null) {
        window.clearInterval(this.mouthTimer);
        this.mouthTimer = null;
      }
      callbacks.onMouthPulse?.(false, 0);
      callbacks.onEnd?.();
    }, approxMs);
  }

  private async speakWithAudioPipeline(
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    options: SpeakOptions,
    effectiveVoiceId = this.preferredVoiceId,
    effectiveMuted = this.muted,
  ): Promise<void> {
    const emotion: Emotion = options.emotion ?? "talk";
    const staticClipUrls =
      effectiveVoiceId === "auto" || options.staticOnly
        ? resolveStaticClipUrls(cleanText)
        : null;
    const neuralVoice = effectiveVoiceId.startsWith("neural:")
      ? effectiveVoiceId.slice("neural:".length)
      : undefined;

    if (staticClipUrls && staticClipUrls.length >= 2) {
      await this.speakWithMultipleStaticClips(
        staticClipUrls,
        cleanText,
        seq,
        callbacks,
        options,
        effectiveMuted,
      );
      return;
    }

    const staticClipUrl = staticClipUrls ? staticClipUrls[0] : null;
    if (options.staticOnly && !staticClipUrl) {
      this.runVisualOnlyPulse(cleanText, seq, callbacks);
      return;
    }

    // 整段直接命中单条静态预克隆语音时，直接播放静态音频，不进入实时 TTS 队列
    if (staticClipUrl) {
      await this.speakSingleStaticClip(
        staticClipUrl,
        cleanText,
        seq,
        callbacks,
        options,
        effectiveMuted,
      );
      return;
    }

    // 未整段命中静态包时，按短句切分并通过串行队列顺序预取与播放
    const chunks = splitTtsChunks(cleanText);
    if (chunks.length === 0) return;

    await this.speakChunksSequentially(
      chunks,
      cleanText,
      seq,
      callbacks,
      options,
      emotion,
      effectiveVoiceId,
      neuralVoice,
      effectiveMuted,
    );
  }

  private async speakSingleStaticClip(
    staticClipUrl: string,
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    options: SpeakOptions,
    effectiveMuted = this.muted,
  ): Promise<void> {
    const cacheKey = `clip:${staticClipUrl}`;
    const cached = this.getCachedBuffer(cacheKey);
    if (cached) {
      if (seq !== this.speakSeq) return;
      const cachedEngine = this.audioEngineCache.get(cacheKey) || "static-clip";
      await this.playAudioBufferWithFallback(
        cached,
        null,
        cleanText,
        seq,
        callbacks,
        cachedEngine,
        effectiveMuted,
      );
      return;
    }

    callbacks.onStateChange?.("loading", "static-clip");

    const controller = new AbortController();
    this.activeAbort = controller;
    const fetchTimer = window.setTimeout(() => controller.abort(), STATIC_CLIP_TIMEOUT_MS);

    try {
      const response = await fetch(staticClipUrl, { signal: controller.signal });
      window.clearTimeout(fetchTimer);

      if (seq !== this.speakSeq) return;
      if (!response.ok) {
        throw new Error(`tts_http_${response.status}`);
      }

      const arr = await response.arrayBuffer();
      if (seq !== this.speakSeq) return;
      if (arr.byteLength < 256) {
        throw new Error("tts_empty_payload");
      }

      const blob = new Blob([arr], { type: "audio/mpeg" });
      const ctx = this.getContext();
      if (ctx) {
        try {
          const decoded = await ctx.decodeAudioData(arr.slice(0));
          if (seq !== this.speakSeq) return;
          this.setCachedBuffer(cacheKey, decoded, "static-clip");
          await this.playAudioBufferWithFallback(
            decoded,
            blob,
            cleanText,
            seq,
            callbacks,
            "static-clip",
            effectiveMuted,
          );
          return;
        } catch {
          // 静态解码失败时回退到 HTMLAudioElement 播放
        }
      }

      this.playBlobWithHtmlAudio(blob, cleanText, seq, callbacks, "static-clip", effectiveMuted);
    } catch (err) {
      window.clearTimeout(fetchTimer);
      if (seq !== this.speakSeq) return;
      if (controller.signal.aborted && this.activeAbort !== controller) return;
      void err;
      this.speakWithBrowserSynthesis(
        cleanText,
        seq,
        callbacks,
        options.rate ?? 1.04,
        options.pitch ?? 1.08,
        true,
      );
    } finally {
      window.clearTimeout(fetchTimer);
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  private async prepareStaticChunk(
    urls: string[],
    chunkText: string,
    seq: number,
  ): Promise<{
    buffer: AudioBuffer | null;
    blob: Blob | null;
    blobs: Blob[] | null;
    engine: string;
    text: string;
  }> {
    const ctx = this.getContext();
    const controller = new AbortController();
    this.activeAbort = controller;
    const fetchTimer = window.setTimeout(() => controller.abort(), STATIC_CLIP_TIMEOUT_MS);

    try {
      const results = await Promise.all(
        urls.map(async (url) => {
          const cacheKey = `clip:${url}`;
          const cached = this.getCachedBuffer(cacheKey);
          if (cached) {
            return { buffer: cached, blob: null as Blob | null };
          }
          const resp = await fetch(url, { signal: controller.signal });
          if (!resp.ok) throw new Error(`clip_http_${resp.status}`);
          const arr = await resp.arrayBuffer();
          if (arr.byteLength < 256) throw new Error("clip_empty_payload");
          const blob = new Blob([arr], { type: "audio/mpeg" });
          if (ctx) {
            try {
              const decoded = await ctx.decodeAudioData(arr.slice(0));
              this.setCachedBuffer(cacheKey, decoded, "static-clip");
              return { buffer: decoded, blob };
            } catch {
              return { buffer: null as AudioBuffer | null, blob };
            }
          }
          return { buffer: null as AudioBuffer | null, blob };
        }),
      );
      window.clearTimeout(fetchTimer);
      if (seq !== this.speakSeq) {
        throw new TtsQueueAbortError();
      }

      if (ctx && results.every((r) => r.buffer !== null)) {
        const buffers = results.map((r) => r.buffer as AudioBuffer);
        const merged =
          buffers.length === 1 ? buffers[0] : this.concatAudioBuffers(ctx, buffers, 0.08);
        return {
          buffer: merged,
          blob: results.length === 1 ? results[0].blob : null,
          blobs: null,
          engine: "static-clip",
          text: chunkText,
        };
      }

      const blobs = results.map((r) => r.blob).filter((b): b is Blob => b !== null);
      if (blobs.length === urls.length) {
        return {
          buffer: null,
          blob: blobs.length === 1 ? blobs[0] : null,
          blobs: blobs.length > 1 ? blobs : null,
          engine: "static-clip",
          text: chunkText,
        };
      }

      throw new Error("static_chunk_decode_failed");
    } finally {
      window.clearTimeout(fetchTimer);
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  private async prepareDynamicChunk(
    chunkText: string,
    cacheKey: string,
    seq: number,
    emotion: Emotion,
    callbacks: TtsCallbacks,
    neuralVoice?: string,
  ): Promise<{
    buffer: AudioBuffer | null;
    blob: Blob | null;
    blobs: Blob[] | null;
    engine: string;
    text: string;
  }> {
    const cached = this.getCachedBuffer(cacheKey);
    if (cached) {
      if (seq !== this.speakSeq) {
        throw new TtsQueueAbortError();
      }
      const cachedEngine =
        this.audioEngineCache.get(cacheKey) ||
        (neuralVoice ? `edge-neural:${neuralVoice}` : "cloud-tts");
      return {
        buffer: cached,
        blob: null,
        blobs: null,
        engine: cachedEngine,
        text: chunkText,
      };
    }

    // 严格串行进入实时 TTS 队列，避免并发打爆 Oracle 单锁 TTS
    return this.ttsQueue.enqueue(
      seq,
      async (signal) => {
        if (seq !== this.speakSeq) {
          throw new TtsQueueAbortError();
        }

        // 动态 /api/tts 节流与服务端 429 冷却保护（预克隆静态音频直接走本地静态资源，不消耗配额）
        const guard = this.dynamicTtsThrottle.tryAcquire();
        if (!guard.allowed) {
          callbacks.onRateLimit?.(
            guard.retryAfterSec,
            guard.reason === "server_cooldown"
              ? `语音合成太频繁，已切至兜底音色，请 ${guard.retryAfterSec} 秒后再试。`
              : `语音播报点太快啦，已切至兜底音色，请 ${guard.retryAfterSec} 秒后再试。`,
          );
          throw new Error("tts_rate_limited");
        }

        const ttsHeaders: Record<string, string> = { "Content-Type": "application/json" };
        if (this.sessionId) {
          ttsHeaders["X-Session-Id"] = this.sessionId;
        }
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: ttsHeaders,
          body: JSON.stringify({
            text: chunkText,
            emotion,
            ...(neuralVoice ? { voice: neuralVoice } : {}),
          }),
          signal,
        });

        if (seq !== this.speakSeq) {
          throw new TtsQueueAbortError();
        }
        if (!response.ok) {
          if (response.status === 429) {
            let bodyError: string | undefined;
            let bodyRetryAfterSec: unknown;
            try {
              const errJson = (await response.json()) as {
                error?: unknown;
                retryAfterSec?: unknown;
              };
              if (typeof errJson.error === "string" && errJson.error.trim()) {
                bodyError = errJson.error.trim();
              }
              bodyRetryAfterSec = errJson.retryAfterSec;
            } catch {
              // 非 JSON 响应体时忽略，仅使用 Retry-After 头
            }
            if (seq !== this.speakSeq) {
              throw new TtsQueueAbortError();
            }
            const retryAfterSec = parseRetryAfterSec(
              response.headers.get("Retry-After"),
              bodyRetryAfterSec,
              5,
            );
            this.dynamicTtsThrottle.setCooldown(retryAfterSec);
            callbacks.onRateLimit?.(
              retryAfterSec,
              bodyError || `语音合成太频繁，已切至兜底音色，请 ${retryAfterSec} 秒后再试。`,
            );
          }
          throw new Error(`tts_http_${response.status}`);
        }

        const ttsEngine =
          response.headers.get("X-TTS-Engine")?.trim() ||
          (neuralVoice ? `edge-neural:${neuralVoice}` : "cloud-tts");

        const arr = await response.arrayBuffer();
        if (seq !== this.speakSeq) {
          throw new TtsQueueAbortError();
        }
        if (arr.byteLength < 256) {
          throw new Error("tts_empty_payload");
        }

        const blob = new Blob([arr], { type: "audio/mpeg" });
        const ctx = this.getContext();
        if (ctx) {
          try {
            const decoded = await ctx.decodeAudioData(arr.slice(0));
            if (seq !== this.speakSeq) {
              throw new TtsQueueAbortError();
            }
            this.setCachedBuffer(cacheKey, decoded, ttsEngine);
            return {
              buffer: decoded,
              blob,
              blobs: null,
              engine: ttsEngine,
              text: chunkText,
            };
          } catch (decodeErr) {
            if (isTtsQueueAbortError(decodeErr)) throw decodeErr;
            // 解码失败时回退到 HTMLAudioElement 播放
          }
        }

        return {
          buffer: null,
          blob,
          blobs: null,
          engine: ttsEngine,
          text: chunkText,
        };
      },
      { timeoutMs: DYNAMIC_TTS_TIMEOUT_MS },
    );
  }

  private waitInterChunkGap(seq: number, ms = INTER_CHUNK_GAP_MS): Promise<boolean> {
    if (seq !== this.speakSeq) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      this.interChunkTimer = window.setTimeout(() => {
        this.interChunkTimer = null;
        resolve(seq === this.speakSeq);
      }, ms);
    });
  }

  private async playPreparedChunk(
    prepared: {
      buffer: AudioBuffer | null;
      blob: Blob | null;
      blobs: Blob[] | null;
      engine: string;
      text: string;
    },
    seq: number,
    callbacks: TtsCallbacks,
    effectiveMuted: boolean,
  ): Promise<"ended" | "aborted" | "play_failed"> {
    if (seq !== this.speakSeq) return "aborted";

    if (prepared.buffer) {
      const ctx = this.getContext();
      if (ctx && ctx.state === "suspended") {
        await ctx.resume().catch(() => undefined);
      }
      if (seq !== this.speakSeq) return "aborted";
      if (ctx && ctx.state === "running") {
        return new Promise<"ended" | "aborted" | "play_failed">((resolve) => {
          let settled = false;
          const finish = (outcome: "ended" | "aborted" | "play_failed") => {
            if (settled) return;
            settled = true;
            if (this.activePlaybackAbortResolve === abortHandler) {
              this.activePlaybackAbortResolve = null;
            }
            resolve(outcome);
          };
          const abortHandler = () => finish("aborted");
          this.activePlaybackAbortResolve = abortHandler;

          this.playAudioBufferWithLipSync(
            prepared.buffer!,
            seq,
            {
              onStart: callbacks.onStart,
              onMouthPulse: callbacks.onMouthPulse,
              onStateChange: callbacks.onStateChange,
              onEnd: () => finish(seq === this.speakSeq ? "ended" : "aborted"),
            },
            prepared.engine,
            effectiveMuted,
          );
        });
      }
    }

    if (prepared.blobs && prepared.blobs.length > 0) {
      return new Promise<"ended" | "aborted" | "play_failed">((resolve) => {
        let settled = false;
        const finish = (outcome: "ended" | "aborted" | "play_failed") => {
          if (settled) return;
          settled = true;
          if (this.activePlaybackAbortResolve === abortHandler) {
            this.activePlaybackAbortResolve = null;
          }
          resolve(outcome);
        };
        const abortHandler = () => finish("aborted");
        this.activePlaybackAbortResolve = abortHandler;

        this.playBlobsSequentiallyWithHtmlAudio(
          prepared.blobs!,
          prepared.text,
          seq,
          {
            onStart: callbacks.onStart,
            onMouthPulse: callbacks.onMouthPulse,
            onStateChange: callbacks.onStateChange,
            onEnd: () => finish(seq === this.speakSeq ? "ended" : "aborted"),
          },
          prepared.engine,
          effectiveMuted,
          () => finish("play_failed"),
        );
      });
    }

    if (prepared.blob) {
      return new Promise<"ended" | "aborted" | "play_failed">((resolve) => {
        let settled = false;
        const finish = (outcome: "ended" | "aborted" | "play_failed") => {
          if (settled) return;
          settled = true;
          if (this.activePlaybackAbortResolve === abortHandler) {
            this.activePlaybackAbortResolve = null;
          }
          resolve(outcome);
        };
        const abortHandler = () => finish("aborted");
        this.activePlaybackAbortResolve = abortHandler;

        this.playBlobWithHtmlAudio(
          prepared.blob!,
          prepared.text,
          seq,
          {
            onStart: callbacks.onStart,
            onMouthPulse: callbacks.onMouthPulse,
            onStateChange: callbacks.onStateChange,
            onEnd: () => finish(seq === this.speakSeq ? "ended" : "aborted"),
          },
          prepared.engine,
          effectiveMuted,
          () => finish("play_failed"),
        );
      });
    }

    return "play_failed";
  }

  private async speakChunksSequentially(
    chunks: string[],
    fullCleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    options: SpeakOptions,
    emotion: Emotion,
    effectiveVoiceId: string,
    neuralVoice: string | undefined,
    effectiveMuted: boolean,
  ): Promise<void> {
    type ChunkPlan =
      | { kind: "static"; text: string; urls: string[] }
      | { kind: "dynamic"; text: string; cacheKey: string };

    const plans: ChunkPlan[] = chunks.map((chunkText) => {
      // 若短句已命中静态预克隆语音包，直接走静态音频，不占用实时 TTS 队列
      const chunkStaticUrls =
        effectiveVoiceId === "auto" ? resolveStaticClipUrls(chunkText) : null;
      if (chunkStaticUrls && chunkStaticUrls.length > 0) {
        return { kind: "static", text: chunkText, urls: chunkStaticUrls };
      }
      return {
        kind: "dynamic",
        text: chunkText,
        cacheKey: `tts:${neuralVoice || "default"}:${emotion}:${chunkText}`,
      };
    });

    const isPlanCached = (plan: ChunkPlan): boolean =>
      plan.kind === "static"
        ? plan.urls.every((u) => this.audioCache.has(`clip:${u}`))
        : this.audioCache.has(plan.cacheKey);

    const preparePlan = (plan: ChunkPlan) =>
      plan.kind === "static"
        ? this.prepareStaticChunk(plan.urls, plan.text, seq)
        : this.prepareDynamicChunk(plan.text, plan.cacheKey, seq, emotion, callbacks, neuralVoice);

    // 首句未命中本地缓存时，向 UI 通知进入语音合成加载态
    if (!isPlanCached(plans[0])) {
      const loadingEngine =
        plans[0].kind === "static"
          ? "static-clip"
          : neuralVoice
            ? `edge-neural:${neuralVoice}`
            : "api-tts";
      callbacks.onStateChange?.("loading", loadingEngine);
    }

    let hasStarted = false;
    let currentPromise = preparePlan(plans[0]);

    const fallbackRemaining = (startIdx: number) => {
      if (seq !== this.speakSeq) return;
      this.ttsQueue.cancelToken(seq);
      const remaining =
        startIdx === 0 ? fullCleanText : chunks.slice(startIdx).join("");
      this.speakWithBrowserSynthesis(
        remaining,
        seq,
        {
          onStart: () => {
            if (seq !== this.speakSeq) return;
            if (!hasStarted) {
              hasStarted = true;
              callbacks.onStart?.();
            }
          },
          onMouthPulse: (open, level) => {
            if (seq !== this.speakSeq) return;
            callbacks.onMouthPulse?.(open, level);
          },
          onStateChange: (state, engine) => {
            if (seq !== this.speakSeq) return;
            callbacks.onStateChange?.(state, engine);
          },
          onEnd: () => {
            if (seq !== this.speakSeq) return;
            callbacks.onEnd?.();
          },
        },
        options.rate ?? 1.04,
        options.pitch ?? 1.08,
        true,
      );
    };

    for (let i = 0; i < plans.length; i++) {
      let prepared;
      try {
        prepared = await currentPromise;
      } catch (err) {
        if (seq !== this.speakSeq || isTtsQueueAbortError(err)) {
          return;
        }
        fallbackRemaining(i);
        return;
      }

      if (seq !== this.speakSeq) return;

      // 当前句合成已完成，立即开始后台预取下一句（串行队列保证同一时刻至多 1 个在途实时请求）
      const nextPromise = i + 1 < plans.length ? preparePlan(plans[i + 1]) : null;
      if (nextPromise) {
        // 避免在播放中被打断时出现未捕获的 Promise rejection
        void nextPromise.catch(() => undefined);
      }

      const chunkCallbacks: TtsCallbacks = {
        onStart: () => {
          if (seq !== this.speakSeq) return;
          if (!hasStarted) {
            hasStarted = true;
            callbacks.onStart?.();
          }
        },
        onMouthPulse: (open, level) => {
          if (seq !== this.speakSeq) return;
          callbacks.onMouthPulse?.(open, level);
        },
        onStateChange: (state, engine) => {
          if (seq !== this.speakSeq) return;
          callbacks.onStateChange?.(state, engine);
        },
      };

      const outcome = await this.playPreparedChunk(
        prepared,
        seq,
        chunkCallbacks,
        effectiveMuted,
      );

      if (seq !== this.speakSeq || outcome === "aborted") {
        return;
      }
      if (outcome === "play_failed") {
        fallbackRemaining(i);
        return;
      }

      if (nextPromise) {
        const shouldContinue = await this.waitInterChunkGap(seq);
        if (!shouldContinue || seq !== this.speakSeq) {
          return;
        }
        currentPromise = nextPromise;
      }
    }

    if (seq === this.speakSeq) {
      callbacks.onMouthPulse?.(false, 0);
      callbacks.onEnd?.();
    }
  }

  private concatAudioBuffers(
    ctx: AudioContext,
    buffers: AudioBuffer[],
    gapSec = 0.08,
  ): AudioBuffer {
    const sampleRate = buffers[0].sampleRate;
    const gapSamples = Math.round(sampleRate * gapSec);
    const resampled = buffers.map((buf) => {
      if (buf.sampleRate === sampleRate && buf.numberOfChannels === 1) {
        return buf.getChannelData(0);
      }
      return downsampleToMonoLinear(buf, sampleRate);
    });
    const totalLen =
      resampled.reduce((sum, arr) => sum + arr.length, 0) +
      gapSamples * Math.max(0, resampled.length - 1);
    const out = ctx.createBuffer(1, Math.max(1, totalLen), sampleRate);
    const ch = out.getChannelData(0);
    let offset = 0;
    for (let i = 0; i < resampled.length; i++) {
      ch.set(resampled[i], offset);
      offset += resampled[i].length;
      if (i < resampled.length - 1) offset += gapSamples;
    }
    return out;
  }

  private async speakWithMultipleStaticClips(
    urls: string[],
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    options: SpeakOptions,
    effectiveMuted = this.muted,
  ): Promise<void> {
    const hasUncached = urls.some((url) => !this.audioCache.has(`clip:${url}`));
    if (hasUncached) {
      callbacks.onStateChange?.("loading", "static-clip");
    }

    const controller = new AbortController();
    this.activeAbort = controller;
    const fetchTimer = window.setTimeout(() => controller.abort(), STATIC_CLIP_TIMEOUT_MS);

    try {
      const ctx = this.getContext();
      const results = await Promise.all(
        urls.map(async (url) => {
          const cacheKey = `clip:${url}`;
          const cached = this.getCachedBuffer(cacheKey);
          if (cached) {
            return { buffer: cached, blob: null as Blob | null };
          }
          const resp = await fetch(url, { signal: controller.signal });
          if (!resp.ok) throw new Error(`clip_http_${resp.status}`);
          const arr = await resp.arrayBuffer();
          if (arr.byteLength < 256) throw new Error("clip_empty_payload");
          const blob = new Blob([arr], { type: "audio/mpeg" });
          if (ctx) {
            try {
              const decoded = await ctx.decodeAudioData(arr.slice(0));
              this.setCachedBuffer(cacheKey, decoded, "static-clip");
              return { buffer: decoded, blob };
            } catch {
              return { buffer: null as AudioBuffer | null, blob };
            }
          }
          return { buffer: null as AudioBuffer | null, blob };
        }),
      );
      window.clearTimeout(fetchTimer);
      if (seq !== this.speakSeq) return;

      if (ctx && results.every((r) => r.buffer !== null)) {
        const merged = this.concatAudioBuffers(
          ctx,
          results.map((r) => r.buffer as AudioBuffer),
          0.08,
        );
        if (ctx.state === "suspended") {
          await ctx.resume().catch(() => undefined);
        }
        if (seq !== this.speakSeq) return;
        if (ctx.state === "running") {
          this.playAudioBufferWithLipSync(merged, seq, callbacks, "static-clip", effectiveMuted);
          return;
        }
      }

      const blobs = results.map((r) => r.blob).filter((b): b is Blob => b !== null);
      if (blobs.length === urls.length) {
        this.playBlobsSequentiallyWithHtmlAudio(
          blobs,
          cleanText,
          seq,
          callbacks,
          "static-clip",
          effectiveMuted,
        );
        return;
      }

      throw new Error("multi_clip_decode_failed");
    } catch {
      window.clearTimeout(fetchTimer);
      if (seq !== this.speakSeq) return;
      if (controller.signal.aborted && this.activeAbort !== controller) return;
      this.speakWithBrowserSynthesis(
        cleanText,
        seq,
        callbacks,
        options.rate ?? 1.04,
        options.pitch ?? 1.08,
        true,
      );
    } finally {
      window.clearTimeout(fetchTimer);
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  private playBlobsSequentiallyWithHtmlAudio(
    blobs: Blob[],
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    engine = "static-clip",
    effectiveMuted = this.muted,
    onPlayError?: () => void,
  ): void {
    if (seq !== this.speakSeq || blobs.length === 0) return;
    let idx = 0;
    let open = true;
    let finished = false;
    const el = this.sharedAudioEl ?? new Audio();
    el.pause();
    el.muted = effectiveMuted;
    this.activeHtmlAudio = el;
    this.isSpeaking = true;

    const cleanup = (emitEnd = true) => {
      if (finished || seq !== this.speakSeq) return;
      finished = true;
      this.isSpeaking = false;
      if (this.mouthTimer !== null) {
        window.clearInterval(this.mouthTimer);
        this.mouthTimer = null;
      }
      if (this.activeHtmlAudio === el) this.activeHtmlAudio = null;
      if (this.activeHtmlAudioUrl) {
        URL.revokeObjectURL(this.activeHtmlAudioUrl);
        this.activeHtmlAudioUrl = null;
      }
      callbacks.onMouthPulse?.(false);
      if (emitEnd) {
        callbacks.onEnd?.();
      }
    };

    const playNext = () => {
      if (finished || seq !== this.speakSeq) return;
      if (idx >= blobs.length) {
        cleanup();
        return;
      }
      if (this.activeHtmlAudioUrl) {
        URL.revokeObjectURL(this.activeHtmlAudioUrl);
        this.activeHtmlAudioUrl = null;
      }
      const url = URL.createObjectURL(blobs[idx]);
      idx += 1;
      this.activeHtmlAudioUrl = url;
      el.src = url;
      el.currentTime = 0;
      el.onended = () => {
        if (idx < blobs.length && seq === this.speakSeq) {
          window.setTimeout(playNext, 80);
        } else {
          cleanup();
        }
      };
      el.onerror = () => cleanup();
      void el.play().catch(() => {
        if (seq !== this.speakSeq) return;
        if (onPlayError) {
          cleanup(false);
          onPlayError();
        } else {
          cleanup();
          this.speakWithBrowserSynthesis(cleanText, seq, callbacks, 1.04, 1.08, true);
        }
      });
    };

    callbacks.onStateChange?.("playing", engine);
    callbacks.onStart?.();
    callbacks.onMouthPulse?.(true);
    this.mouthTimer = window.setInterval(() => {
      if (!this.isSpeaking || seq !== this.speakSeq) return;
      open = !open;
      callbacks.onMouthPulse?.(open);
    }, 135);
    playNext();
  }

  private async playAudioBufferWithFallback(
    buffer: AudioBuffer,
    mp3Blob: Blob | null,
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    engine = "cloud-tts",
    effectiveMuted = this.muted,
  ): Promise<void> {
    const ctx = this.getContext();
    if (ctx && ctx.state === "suspended") {
      await ctx.resume().catch(() => undefined);
    }
    if (seq !== this.speakSeq) return;
    if (ctx && ctx.state === "running") {
      this.playAudioBufferWithLipSync(buffer, seq, callbacks, engine, effectiveMuted);
      return;
    }
    if (mp3Blob) {
      this.playBlobWithHtmlAudio(mp3Blob, cleanText, seq, callbacks, engine, effectiveMuted);
      return;
    }
    this.speakWithBrowserSynthesis(cleanText, seq, callbacks, 1.04, 1.08, true);
  }

  private playAudioBufferWithLipSync(
    buffer: AudioBuffer,
    seq: number,
    callbacks: TtsCallbacks,
    engine = "cloud-tts",
    effectiveMuted = this.muted,
  ): void {
    const ctx = this.getContext();
    if (!ctx || seq !== this.speakSeq) {
      callbacks.onEnd?.();
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    const freqData = new Uint8Array(analyser.frequencyBinCount);

    const gain = ctx.createGain();
    gain.gain.value = effectiveMuted ? 0 : 1.0;

    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(ctx.destination);

    this.activeSpeechSource = source;
    this.isSpeaking = true;
    callbacks.onStateChange?.("playing", engine);
    callbacks.onStart?.();

    let finished = false;
    const finish = () => {
      if (finished || seq !== this.speakSeq) return;
      finished = true;
      this.isSpeaking = false;
      if (this.activeSpeechSafetyTimer !== null) {
        window.clearTimeout(this.activeSpeechSafetyTimer);
        this.activeSpeechSafetyTimer = null;
      }
      if (this.activeSpeechRaf !== null) {
        window.cancelAnimationFrame(this.activeSpeechRaf);
        this.activeSpeechRaf = null;
      }
      if (this.activeSpeechSource === source) {
        this.activeSpeechSource = null;
      }
      callbacks.onMouthPulse?.(false, 0);
      callbacks.onEnd?.();
    };

    const tick = () => {
      if (finished || seq !== this.speakSeq) return;
      analyser.getByteFrequencyData(freqData);
      let sum = 0;
      for (let i = 0; i < freqData.length; i++) sum += freqData[i];
      const avg = sum / freqData.length;
      const level = Math.min(1, Math.max(0, (avg - 6) / 50));
      callbacks.onMouthPulse?.(avg > 10, level);
      this.activeSpeechRaf = window.requestAnimationFrame(tick);
    };
    this.activeSpeechRaf = window.requestAnimationFrame(tick);

    const safetyMs = Math.max(1500, Math.round((buffer.duration + 1.5) * 1000));
    this.activeSpeechSafetyTimer = window.setTimeout(finish, safetyMs);

    source.onended = finish;
    source.start();
  }

  private playBlobWithHtmlAudio(
    blob: Blob,
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    engine = "cloud-tts",
    effectiveMuted = this.muted,
    onPlayError?: () => void,
  ): void {
    if (seq !== this.speakSeq) return;
    const url = URL.createObjectURL(blob);
    const el = this.sharedAudioEl ?? new Audio();
    el.pause();
    el.muted = effectiveMuted;
    el.src = url;
    el.currentTime = 0;
    this.activeHtmlAudio = el;
    this.activeHtmlAudioUrl = url;
    this.isSpeaking = true;

    let open = true;
    let finished = false;
    const finish = (emitEnd = true) => {
      if (finished || seq !== this.speakSeq) return;
      finished = true;
      this.isSpeaking = false;
      if (this.mouthTimer !== null) {
        window.clearInterval(this.mouthTimer);
        this.mouthTimer = null;
      }
      if (this.activeHtmlAudio === el) this.activeHtmlAudio = null;
      if (this.activeHtmlAudioUrl === url) {
        URL.revokeObjectURL(url);
        this.activeHtmlAudioUrl = null;
      }
      callbacks.onMouthPulse?.(false);
      if (emitEnd) {
        callbacks.onEnd?.();
      }
    };

    callbacks.onStateChange?.("playing", engine);
    callbacks.onStart?.();
    callbacks.onMouthPulse?.(true);
    this.mouthTimer = window.setInterval(() => {
      if (!this.isSpeaking || seq !== this.speakSeq) return;
      open = !open;
      callbacks.onMouthPulse?.(open);
    }, 135);

    el.onended = () => finish();
    el.onerror = () => finish();
    void el.play().catch(() => {
      if (seq !== this.speakSeq) return;
      if (onPlayError) {
        finish(false);
        onPlayError();
      } else {
        finish();
        this.speakWithBrowserSynthesis(cleanText, seq, callbacks, 1.04, 1.08, true);
      }
    });
  }

  private speakWithBrowserSynthesis(
    cleanText: string,
    seq: number,
    callbacks: TtsCallbacks,
    rate: number,
    pitch: number,
    isFallback = false,
  ): void {
    if (seq !== this.speakSeq) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      this.runVisualOnlyPulse(cleanText, seq, callbacks, "visual-only");
      return;
    }

    const utterance = new SpeechSynthesisUtterance(cleanText);
    const chosen = this.pickBestVoice();
    if (chosen) {
      utterance.voice = chosen;
      utterance.lang = chosen.lang;
    } else {
      utterance.lang = "zh-CN";
    }
    utterance.rate = rate;
    utterance.pitch = pitch;

    let finished = false;
    let mouthOpen = true;
    const finish = () => {
      if (finished || seq !== this.speakSeq) return;
      finished = true;
      this.isSpeaking = false;
      if (this.mouthTimer !== null) {
        window.clearInterval(this.mouthTimer);
        this.mouthTimer = null;
      }
      if (this.speechFallbackTimer !== null) {
        window.clearTimeout(this.speechFallbackTimer);
        this.speechFallbackTimer = null;
      }
      callbacks.onMouthPulse?.(false);
      callbacks.onEnd?.();
    };

    const startMouth = () => {
      if (this.mouthTimer !== null || finished || seq !== this.speakSeq) return;
      this.isSpeaking = true;
      callbacks.onStateChange?.(isFallback ? "fallback" : "playing", "browser");
      callbacks.onStart?.();
      callbacks.onMouthPulse?.(true);
      this.mouthTimer = window.setInterval(() => {
        if (!this.isSpeaking || seq !== this.speakSeq) return;
        mouthOpen = !mouthOpen;
        callbacks.onMouthPulse?.(mouthOpen);
      }, 135);
    };

    utterance.onstart = () => startMouth();
    utterance.onboundary = () => {
      if (!this.isSpeaking || seq !== this.speakSeq) startMouth();
      mouthOpen = !mouthOpen;
      callbacks.onMouthPulse?.(mouthOpen);
    };
    utterance.onend = finish;
    utterance.onerror = finish;

    const safetyMs = Math.min(9000, Math.max(1800, cleanText.length * 320));
    this.speechFallbackTimer = window.setTimeout(finish, safetyMs);

    try {
      startMouth();
      window.speechSynthesis.speak(utterance);
    } catch {
      finish();
    }
  }

  // Synthesized tactile sound effects
  playTap(zone: "head" | "face" | "body" | "feet"): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const baseFreq =
      zone === "head" ? 560 : zone === "face" ? 680 : zone === "body" ? 410 : 320;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.38, now + 0.055);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.85, now + 0.11);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  playCoinRain(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const notes = [1046.5, 1318.5, 1567.98, 2093.0, 1760.0, 2349.3];
    const base = ctx.currentTime;
    notes.forEach((freq, i) => {
      const start = base + i * 0.065;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.03, start + 0.16);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.075, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.26);
    });
  }

  playMilkTea(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [320, 460, 620].forEach((freq, idx) => {
      const t = now + idx * 0.07;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.45, t + 0.09);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.09, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.14);
    });
  }

  playBlockAlarm(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.linearRampToValueAtTime(140, now + 0.28);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.07, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(520, now);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  playDangerPing(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.setValueAtTime(220, now + 0.08);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  playSparkle(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [880, 1174.6, 1760].forEach((freq, i) => {
      const t = now + i * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.06, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  }

  playMicCue(starting: boolean): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(starting ? 440 : 660, now);
    osc.frequency.exponentialRampToValueAtTime(starting ? 680 : 420, now + 0.09);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.07, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  playComboTap(comboCount: number): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const step = Math.max(0, Math.min(comboCount - 1, 6));
    const baseFreq = 390 * Math.pow(1.13, step);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(baseFreq * 1.18, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq, now + 0.045);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.72, now + 0.11);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  playComboRageAlarm(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const tones = [620, 860, 620, 980];
    tones.forEach((freq, idx) => {
      const start = now + idx * 0.075;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.linearRampToValueAtTime(freq * 0.92, start + 0.068);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.065, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.072);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1600, start);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.076);
    });
  }

  playPhoneRing(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Two classic dual-tone ring bursts (440Hz + 480Hz)
    [0, 0.22].forEach((offset) => {
      const start = now + offset;
      [440, 480].forEach((freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.055, start + 0.015);
        gain.gain.setValueAtTime(0.055, start + 0.13);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.17);
      });
    });
  }

  playPhoneHangup(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Classic busy-tone double beep (480Hz + 620Hz)
    [0, 0.19].forEach((offset) => {
      const start = now + offset;
      [480, 620].forEach((freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.048, start + 0.01);
        gain.gain.setValueAtTime(0.048, start + 0.11);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.15);
      });
    });
  }

  stopRepeatPlayback(): void {
    if (this.activePlaybackRaf !== null) {
      window.cancelAnimationFrame(this.activePlaybackRaf);
      this.activePlaybackRaf = null;
    }
    if (this.activeSource) {
      try {
        this.activeSource.stop();
      } catch {
        // Already stopped
      }
      this.activeSource = null;
    }
  }

  playTalkingTomRepeat(
    audioBuffer: AudioBuffer,
    onMouthPulse: (open: boolean, level?: number) => void,
    onFinish: () => void,
  ): void {
    this.stopSpeech();
    this.stopRepeatPlayback();

    const ctx = this.getContext();
    if (!ctx) {
      onFinish();
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.playbackRate.value = 1.38;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    const data = new Uint8Array(analyser.frequencyBinCount);

    const gain = ctx.createGain();
    gain.gain.value = this.muted ? 0 : 1.05;

    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(ctx.destination);

    this.activeSource = source;
    let done = false;

    const tick = () => {
      if (done) return;
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      const avg = sum / data.length;
      const level = Math.min(1, Math.max(0, (avg - 8) / 54));
      onMouthPulse(avg > 12, level);
      this.activePlaybackRaf = window.requestAnimationFrame(tick);
    };
    this.activePlaybackRaf = window.requestAnimationFrame(tick);

    source.onended = () => {
      if (done) return;
      done = true;
      this.stopRepeatPlayback();
      onMouthPulse(false, 0);
      onFinish();
    };

    source.start();
  }

  async startRecording(onLevel: (level: number) => void): Promise<MicRecordingSession> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("当前浏览器不支持麦克风录音。");
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const ctx = this.getContext();
    if (!ctx) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("浏览器音频上下文初始化失败。");
    }

    const sourceNode = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    sourceNode.connect(analyser);
    const freqData = new Uint8Array(analyser.frequencyBinCount);

    // Parallel raw PCM capture fallback in case decodeAudioData fails on a container
    const pcmChunks: Float32Array[] = [];
    const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    scriptNode.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      pcmChunks.push(new Float32Array(ch));
    };
    sourceNode.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(ctx.destination);

    let rafId = 0;
    let active = true;
    const pollLevel = () => {
      if (!active) return;
      analyser.getByteFrequencyData(freqData);
      let max = 0;
      for (let i = 0; i < freqData.length; i++) {
        if (freqData[i] > max) max = freqData[i];
      }
      onLevel(Math.min(1, max / 170));
      rafId = window.requestAnimationFrame(pollLevel);
    };
    rafId = window.requestAnimationFrame(pollLevel);

    let recorder: MediaRecorder | null = null;
    const recordedChunks: BlobPart[] = [];
    const preferredTypes = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4",
    ];
    let mimeType = "";
    if (typeof MediaRecorder !== "undefined") {
      for (const candidate of preferredTypes) {
        if (MediaRecorder.isTypeSupported(candidate)) {
          mimeType = candidate;
          break;
        }
      }
      try {
        recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
        };
        recorder.start(120);
      } catch {
        recorder = null;
      }
    }

    const cleanup = () => {
      active = false;
      window.cancelAnimationFrame(rafId);
      onLevel(0);
      try {
        sourceNode.disconnect();
        scriptNode.disconnect();
        silentGain.disconnect();
      } catch {
        // Ignore
      }
      stream.getTracks().forEach((t) => t.stop());
    };

    const mergeRawPcm = (): AudioBuffer => {
      const total = pcmChunks.reduce((acc, chunk) => acc + chunk.length, 0);
      const safeTotal = Math.max(total, 1);
      const buffer = ctx.createBuffer(1, safeTotal, ctx.sampleRate);
      const out = buffer.getChannelData(0);
      let offset = 0;
      for (const chunk of pcmChunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return buffer;
    };

    return {
      cancel: () => {
        if (recorder && recorder.state !== "inactive") {
          try {
            recorder.stop();
          } catch {
            // Ignore
          }
        }
        cleanup();
      },
      stop: async () => {
        let compressedBlob: Blob | null = null;
        if (recorder && recorder.state !== "inactive") {
          compressedBlob = await new Promise<Blob>((resolve) => {
            const r = recorder!;
            r.onstop = () => {
              resolve(new Blob(recordedChunks, { type: mimeType || r.mimeType || "audio/webm" }));
            };
            try {
              r.stop();
            } catch {
              resolve(new Blob(recordedChunks, { type: "audio/webm" }));
            }
          });
        }
        cleanup();

        let decoded: AudioBuffer | null = null;
        if (compressedBlob && compressedBlob.size > 0) {
          try {
            const arr = await compressedBlob.arrayBuffer();
            decoded = await ctx.decodeAudioData(arr.slice(0));
          } catch {
            decoded = null;
          }
        }
        if (!decoded) {
          decoded = mergeRawPcm();
        }

        const wavBlob = await encodeAudioBufferToWav16kMono(decoded);
        return { wavBlob, audioBuffer: decoded };
      },
    };
  }
}

async function encodeAudioBufferToWav16kMono(buffer: AudioBuffer): Promise<Blob> {
  const targetRate = 16000;
  const targetLength = Math.max(1, Math.ceil(buffer.duration * targetRate));

  let monoSamples: Float32Array;
  if (typeof OfflineAudioContext !== "undefined" && buffer.length > 0) {
    try {
      const offline = new OfflineAudioContext(1, targetLength, targetRate);
      const src = offline.createBufferSource();
      src.buffer = buffer;
      src.connect(offline.destination);
      src.start();
      const rendered = await offline.startRendering();
      monoSamples = rendered.getChannelData(0);
    } catch {
      monoSamples = downsampleToMonoLinear(buffer, targetRate);
    }
  } else {
    monoSamples = downsampleToMonoLinear(buffer, targetRate);
  }

  return createPcmWavBlob(monoSamples, targetRate);
}

function downsampleToMonoLinear(buffer: AudioBuffer, targetRate: number): Float32Array {
  const length = buffer.length;
  const mono = new Float32Array(length);
  const channels = buffer.numberOfChannels;
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / channels;
    }
  }

  if (buffer.sampleRate === targetRate) return mono;
  const ratio = buffer.sampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const low = Math.floor(srcIdx);
    const high = Math.min(length - 1, low + 1);
    const frac = srcIdx - low;
    out[i] = mono[low] * (1 - frac) + mono[high] * frac;
  }
  return out;
}

function createPcmWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
