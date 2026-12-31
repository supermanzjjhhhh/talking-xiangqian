// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioEngine, VOICE_PRESETS } from "../../src/audio";
import { parseRetryAfterSec, resolveVoiceSource } from "../../src/clientGuard";
import {
  normalizeForAudioKey,
  normalizeForFuzzyKey,
  resolveStaticClipUrls,
  voiceManifest,
} from "../../src/voiceMatch";
import { flushMicrotasks, installJsdomPolyfills } from "./helpers";

function createFakeAudioBuffer(duration = 0.5, sampleRate = 22050): AudioBuffer {
  const length = Math.max(1, Math.round(duration * sampleRate));
  const data = new Float32Array(length);
  return {
    duration,
    length,
    numberOfChannels: 1,
    sampleRate,
    getChannelData: () => data,
    copyFromChannel: vi.fn(),
    copyToChannel: vi.fn(),
  } as unknown as AudioBuffer;
}

function createFakeAudioContext() {
  const sources: Array<{
    buffer: AudioBuffer | null;
    playbackRate: { value: number };
    connect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }> = [];

  const ctx = {
    state: "running" as AudioContextState,
    currentTime: 0,
    sampleRate: 22050,
    destination: {},
    resume: vi.fn(async () => {
      ctx.state = "running";
    }),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = new Float32Array(length);
      return {
        duration: length / sampleRate,
        length,
        numberOfChannels: channels,
        sampleRate,
        getChannelData: () => data,
      } as unknown as AudioBuffer;
    }),
    createBufferSource: vi.fn(() => {
      const src = {
        buffer: null as AudioBuffer | null,
        playbackRate: { value: 1 },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
      sources.push(src);
      return src;
    }),
    createAnalyser: vi.fn(() => ({
      fftSize: 256,
      frequencyBinCount: 128,
      connect: vi.fn(),
      getByteFrequencyData: vi.fn((arr: Uint8Array) => arr.fill(32)),
    })),
    createGain: vi.fn(() => ({
      gain: { value: 1 },
      connect: vi.fn(),
    })),
    decodeAudioData: vi.fn(async () => createFakeAudioBuffer(0.6, 22050)),
  };

  return { ctx, sources };
}

describe("voiceMatch static clip resolution", () => {
  it("normalizes WeChat tags, quotes, and punctuation", () => {
    expect(normalizeForAudioKey('[捂脸] “别烦我，  等下我又拉黑。”')).toBe("别烦我， 等下我又拉黑。");
    expect(normalizeForFuzzyKey("别烦我，等下我又拉黑！")).toBe("别烦我等下我又拉黑");
  });

  it("matches exact, fuzzy, and multi-sentence pre-cloned clips from voice_manifest.json", () => {
    const entries = Object.entries(voiceManifest.clips);
    expect(entries.length).toBeGreaterThan(2);

    const [exactText, exactUrl] = entries[0];
    expect(resolveStaticClipUrls(exactText)).toEqual([exactUrl]);

    // Fuzzy match ignoring punctuation and WeChat tags
    const fuzzyInput = `[破涕为笑] ${exactText.replace(/[。，！？]/g, "")}！`;
    expect(resolveStaticClipUrls(fuzzyInput)).toEqual([exactUrl]);

    // Composite 2-sentence match
    const [secondText, secondUrl] = entries[1];
    const combined = `${exactText.replace(/[。！？]+$/, "")}。${secondText.replace(/[。！？]+$/, "")}。`;
    expect(resolveStaticClipUrls(combined)).toEqual([exactUrl, secondUrl]);

    // Unmatched or empty returns null
    expect(resolveStaticClipUrls("")).toBeNull();
    expect(resolveStaticClipUrls("这是一句绝对不在预蒸馏列表里的随机新句子")).toBeNull();
  });
});

describe("AudioEngine preferences, mute, pre-cloned clip fetch, and fallbacks", () => {
  beforeEach(() => {
    installJsdomPolyfills();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("validates preferred voice presets and falls back to auto for unknown IDs", () => {
    const engine = new AudioEngine();
    expect(engine.getPreferredVoice()).toBe("auto");
    expect(engine.getVoicePresets()).toEqual(VOICE_PRESETS);

    engine.setPreferredVoice("neural:zh-CN-XiaoxiaoNeural");
    expect(engine.getPreferredVoice()).toBe("neural:zh-CN-XiaoxiaoNeural");

    engine.setPreferredVoice("invalid-voice-id");
    expect(engine.getPreferredVoice()).toBe("auto");
  });

  it("runs visual-only lip-sync pulse without network fetch when muted", () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);

    const onStart = vi.fn();
    const onMouthPulse = vi.fn();
    const onEnd = vi.fn();

    engine.speak("别烦我，等下我又拉黑。", { onStart, onMouthPulse, onEnd });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(onStart).toHaveBeenCalledOnce();
    expect(onMouthPulse).toHaveBeenCalledWith(true, 0.65);

    vi.advanceTimersByTime(3000);
    expect(onEnd).toHaveBeenCalledOnce();
    expect(onMouthPulse).toHaveBeenLastCalledWith(false, 0);
  });

  it("fetches pre-cloned static clip in auto mode and caches decoded AudioBuffer", async () => {
    const { ctx, sources } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(async () => new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const [quoteText, quoteUrl] = Object.entries(voiceManifest.clips)[0];
    const engine = new AudioEngine();
    const onStart = vi.fn();
    const onEnd = vi.fn();

    engine.speak(quoteText, { onStart, onEnd });
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      quoteUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // Finish playback
    const speechSource = sources[sources.length - 1];
    speechSource.onended?.();
    expect(onEnd).toHaveBeenCalledTimes(1);

    // Speaking the same quote again reuses the cached AudioBuffer without re-fetching
    engine.speak(quoteText, { onStart, onEnd });
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("calls /api/tts with selected neural voice when text is not in static manifest or preset is neural", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(async () => new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    engine.setPreferredVoice("neural:zh-TW-HsiaoYuNeural");

    const [quoteText] = Object.entries(voiceManifest.clips)[0];
    engine.speak(quoteText, {}, { emotion: "laugh" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/tts");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      text: quoteText,
      emotion: "laugh",
      voice: "zh-TW-HsiaoYuNeural",
    });
  });

  it("fetches and merges multiple static clips for composite pre-cloned sentences", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(async () => new Response(payload, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const [firstText, firstUrl] = Object.entries(voiceManifest.clips)[0];
    const [secondText, secondUrl] = Object.entries(voiceManifest.clips)[1];
    const combined = `${firstText.replace(/[。！？]+$/, "")}。${secondText.replace(/[。！？]+$/, "")}。`;

    const engine = new AudioEngine();
    const onStart = vi.fn();
    engine.speak(combined, { onStart });
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledOnce());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(1, firstUrl, expect.any(Object));
    expect(fetchMock).toHaveBeenNthCalledWith(2, secondUrl, expect.any(Object));
    await flushMicrotasks();
  });

  it("falls back to browser speechSynthesis and scores Chinese voices properly", async () => {
    const voices = [
      { name: "English Voice", lang: "en-US" },
      { name: "Microsoft Yunxi Online", lang: "zh-CN" },
      { name: "Microsoft Xiaoxiao Online (Natural)", lang: "zh-CN" },
    ] as unknown as SpeechSynthesisVoice[];

    const speakMock = vi.fn();
    const cancelMock = vi.fn();
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => voices,
        speak: speakMock,
        cancel: cancelMock,
      },
    });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        lang = "";
        rate = 1;
        pitch = 1;
        voice: SpeechSynthesisVoice | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );

    const engine = new AudioEngine();
    expect(engine.pickBestVoice()?.name).toBe("Microsoft Xiaoxiao Online (Natural)");

    engine.setPreferredVoice("browser");
    const onStart = vi.fn();
    const onStateChange = vi.fn();
    engine.speak("测试浏览器兜底语音", { onStart, onStateChange });

    expect(onStart).toHaveBeenCalledOnce();
    expect(speakMock).toHaveBeenCalledOnce();
    expect(onStateChange).toHaveBeenCalledWith("playing", "browser");
  });

  it("emits loading then playing with X-TTS-Engine header from /api/tts", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(
      async () =>
        new Response(payload, {
          status: 200,
          headers: { "X-TTS-Engine": "edge-neural:zh-TW-HsiaoYuNeural" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    const states: Array<[string, string | undefined]> = [];
    engine.speak("这是一句不在预蒸馏词表里的测试句。", {
      onStateChange: (state, label) => states.push([state, label]),
    });

    await vi.waitFor(() =>
      expect(states).toContainEqual(["playing", "edge-neural:zh-TW-HsiaoYuNeural"]),
    );
    expect(states[0]).toEqual(["loading", "api-tts"]);
  });

  it("emits fallback when /api/tts fails and silent visual-only when speechSynthesis is unavailable", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    // Case 1: speechSynthesis available -> fallback
    const speakMock = vi.fn();
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [],
        speak: speakMock,
        cancel: vi.fn(),
      },
    });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        lang = "";
        rate = 1;
        pitch = 1;
        voice: SpeechSynthesisVoice | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );

    const engine = new AudioEngine();
    const fallbackStates: Array<[string, string | undefined]> = [];
    engine.speak("测试动态合成失败降级浏览器语音。", {
      onStateChange: (state, label) => fallbackStates.push([state, label]),
    });

    await vi.waitFor(() => expect(fallbackStates).toContainEqual(["fallback", "browser"]));
    expect(fallbackStates[0]).toEqual(["loading", "api-tts"]);

    // Case 2: speechSynthesis unavailable -> silent visual-only
    delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
    const silentStates: Array<[string, string | undefined]> = [];
    engine.speak("测试无语音环境降级纯视觉口型。", {
      onStateChange: (state, label) => silentStates.push([state, label]),
    });

    await vi.waitFor(() => expect(silentStates).toContainEqual(["silent", "visual-only"]));
  });

  it("supports temporary voiceOverride and ignoreMute preview without mutating engine state", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(
      async () =>
        new Response(payload, {
          status: 200,
          headers: { "X-TTS-Engine": "edge-neural:zh-CN-XiaoxiaoNeural" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    engine.setMuted(true);
    engine.setPreferredVoice("auto");

    engine.speak(
      "试听一句测试。",
      {},
      { voiceOverride: "neural:zh-CN-XiaoxiaoNeural", ignoreMute: true },
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      text: "试听一句测试。",
      emotion: "talk",
      voice: "zh-CN-XiaoxiaoNeural",
    });
    expect(engine.isMuted()).toBe(true);
    expect(engine.getPreferredVoice()).toBe("auto");
  });

  it("prewarms static clips into LRU cache and plays staticOnly without calling /api/tts", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL) => new Response(payload, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    // Even if user chose a neural voice, staticOnly must never hit /api/tts
    engine.setPreferredVoice("neural:zh-TW-HsiaoYuNeural");

    await engine.prewarmStaticClips(["想得美", "笑死。"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/tts"))).toBe(false);

    // Playing prewarmed clip uses cached AudioBuffer with zero extra network calls
    const onStart = vi.fn();
    engine.speak("想得美", { onStart }, { staticOnly: true });
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Unknown text with staticOnly falls back to visual-only pulse, never /api/tts
    vi.useFakeTimers();
    const onUnknownStart = vi.fn();
    engine.speak("绝对不存在于清单中的句子xyz", { onStart: onUnknownStart }, { staticOnly: true });
    await flushMicrotasks();
    expect(onUnknownStart).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/tts"))).toBe(false);
  });

  it("synthesizes combo tap, rage alarm, phone ring, and hangup SFX and stays silent when muted", () => {
    const { ctx } = createFakeAudioContext();
    const createOsc = vi.fn(() => ({
      type: "sine",
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }));
    const createBiquadFilter = vi.fn(() => ({
      type: "lowpass",
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
    }));
    const createGain = vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }));
    Object.assign(ctx, { createOscillator: createOsc, createBiquadFilter, createGain });
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const engine = new AudioEngine();
    engine.playComboTap(1);
    engine.playComboTap(4);
    engine.playComboRageAlarm();
    engine.playPhoneRing();
    engine.playPhoneHangup();

    expect(createOsc.mock.calls.length).toBeGreaterThanOrEqual(14);
    const freq1 = createOsc.mock.results[0].value.frequency.setValueAtTime.mock.calls[0][0] as number;
    const freq4 = createOsc.mock.results[1].value.frequency.setValueAtTime.mock.calls[0][0] as number;
    expect(freq4).toBeGreaterThan(freq1);

    // Muted state skips all synthesized SFX
    createOsc.mockClear();
    engine.setMuted(true);
    engine.playComboTap(2);
    engine.playComboRageAlarm();
    engine.playPhoneRing();
    engine.playPhoneHangup();
    expect(createOsc).not.toHaveBeenCalled();
  });

  it("maps TTS states and engines to 预克隆真声 / 实时真声 / 兜底音色 via resolveVoiceSource", () => {
    expect(resolveVoiceSource("playing", "static-clip")).toMatchObject({
      kind: "precloned",
      label: "预克隆真声",
    });
    expect(resolveVoiceSource("playing", "external-clone-hook")).toMatchObject({
      kind: "live-clone",
      label: "实时真声",
    });
    expect(resolveVoiceSource("playing", "clone")).toMatchObject({
      kind: "live-clone",
      label: "实时真声",
    });
    expect(resolveVoiceSource("playing", "edge-neural:zh-TW-HsiaoYuNeural")).toMatchObject({
      kind: "fallback",
      label: "兜底音色",
    });
    expect(resolveVoiceSource("playing", "browser")).toMatchObject({
      kind: "fallback",
      label: "兜底音色",
    });
    expect(resolveVoiceSource("fallback", "browser")).toMatchObject({
      kind: "fallback",
      label: "兜底音色",
    });
    expect(resolveVoiceSource("loading", "api-tts")).toBeNull();
    expect(resolveVoiceSource("silent", "muted")).toBeNull();
    expect(parseRetryAfterSec("7")).toBe(7);
    expect(parseRetryAfterSec(null, 9, 5)).toBe(9);
    expect(parseRetryAfterSec("invalid", undefined, 5)).toBe(5);
  });

  it("handles /api/tts HTTP 429 with cooldown and onRateLimit while keeping pre-cloned clips playable", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/tts")) {
        return new Response(
          JSON.stringify({ ok: false, error: "语音合成太频繁，先歇几秒再播。", retryAfterSec: 6 }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": "6",
            },
          },
        );
      }
      return new Response(payload, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    engine.setSessionId("xq_test_session_12345");
    const onRateLimit = vi.fn();

    // 第一次动态 TTS 遇到 429，回调 onRateLimit 并进入冷却期
    engine.speak("这是一句触发服务端限流的动态句子一。", { onRateLimit });
    await vi.waitFor(() => expect(onRateLimit).toHaveBeenCalledTimes(1));
    expect(onRateLimit).toHaveBeenCalledWith(6, "语音合成太频繁，先歇几秒再播。");

    const [, firstInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((firstInit.headers as Record<string, string>)["X-Session-Id"]).toBe(
      "xq_test_session_12345",
    );

    // 冷却期内再次请求动态 TTS，不再发起 /api/tts 网络请求，直接回调 onRateLimit 并降级
    engine.speak("这是一句冷却期内的动态句子二。", { onRateLimit });
    await vi.waitFor(() => expect(onRateLimit).toHaveBeenCalledTimes(2));
    const ttsCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/tts"));
    expect(ttsCalls).toHaveLength(1);

    // 预克隆静态音频不受动态 TTS 冷却影响，仍可正常拉取播放
    const [quoteText] = Object.entries(voiceManifest.clips)[0];
    const staticStates: Array<[string, string | undefined]> = [];
    engine.speak(quoteText, {
      onStateChange: (state, label) => staticStates.push([state, label]),
    });
    await vi.waitFor(() => expect(staticStates).toContainEqual(["playing", "static-clip"]));
  });
});

