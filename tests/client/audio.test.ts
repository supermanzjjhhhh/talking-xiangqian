// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioEngine, SerialTtsQueue, splitTtsChunks, VOICE_PRESETS } from "../../src/audio";
import { parseRetryAfterSec, resolveVoiceSource } from "../../src/clientGuard";
import {
  createStaticClipResolver,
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

describe("短句切分、串行预取队列、旧句取消与 xq3_ 前缀解析", () => {
  beforeEach(() => {
    installJsdomPolyfills();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("短句切分：短文本保持完整、多句按句末标点切分、超长分句按逗号切分并合并过短片段", () => {
    // 短文本保持完整不切分
    expect(splitTtsChunks("别烦我，等下我又拉黑。")).toEqual(["别烦我，等下我又拉黑。"]);
    expect(splitTtsChunks("这是一句不在预蒸馏词表里的测试句。")).toEqual([
      "这是一句不在预蒸馏词表里的测试句。",
    ]);

    // 多句按句末标点（。！？；）切分
    expect(
      splitTtsChunks(
        "今天行情不错，顺手小赚了一点。不过别太上头，稳住心态最重要！明天继续麻袋装钱钱？先早点休息吧；",
      ),
    ).toEqual([
      "今天行情不错，顺手小赚了一点。",
      "不过别太上头，稳住心态最重要！",
      "明天继续麻袋装钱钱？",
      "先早点休息吧；",
    ]);

    // 超长单句在逗号处合理切分
    expect(
      splitTtsChunks("我刚吃完夜宵现在有点撑，本来打算早点洗澡睡觉的，结果又刷到群里在聊大盘。"),
    ).toEqual([
      "我刚吃完夜宵现在有点撑，",
      "本来打算早点洗澡睡觉的，",
      "结果又刷到群里在聊大盘。",
    ]);

    // 过短片段自动合并，避免切得过碎影响语调
    expect(splitTtsChunks("嗯。好的。行吧。")).toEqual(["嗯。好的。行吧。"]);
    expect(
      splitTtsChunks("哎呀，本来打算早点洗澡睡觉的，结果又刷到群里在聊大盘。"),
    ).toEqual(["哎呀，本来打算早点洗澡睡觉的，", "结果又刷到群里在聊大盘。"]);
    expect(splitTtsChunks("   ")).toEqual([]);
  });

  it("串行预取队列：首句返回后立即播放并后台预取下一句，且同一时刻最多仅 1 个在途 /api/tts 请求", async () => {
    const { ctx, sources } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    let inFlight = 0;
    let maxInFlight = 0;
    const requestedTexts: string[] = [];
    const resolvers: Array<() => void> = [];

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/tts") {
        const body = JSON.parse(String(init?.body)) as { text: string };
        requestedTexts.push(body.text);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            inFlight -= 1;
            reject(new DOMException("Aborted", "AbortError"));
          });
          resolvers.push(() => {
            inFlight -= 1;
            resolve(
              new Response(payload.slice(0), {
                status: 200,
                headers: { "X-TTS-Engine": "external-clone-hook" },
              }),
            );
          });
        });
      }
      return Promise.resolve(new Response(payload.slice(0), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const states: Array<[string, string | undefined]> = [];

    const longReply =
      "今天大盘走得挺稳的。咱们别急着追高，先稳住心态！晚点记得早点休息。";
    engine.speak(longReply, {
      onStart,
      onEnd,
      onStateChange: (s, label) => states.push([s, label]),
    });

    // 仅发出首句 /api/tts 请求，不并发请求第 2、3 句
    await vi.waitFor(() => expect(requestedTexts).toHaveLength(1));
    expect(requestedTexts[0]).toBe("今天大盘走得挺稳的。");
    expect(maxInFlight).toBe(1);
    expect(inFlight).toBe(1);
    expect(onStart).not.toHaveBeenCalled();

    // 首句合成返回：立即开始播放首句，同时后台预取第 2 句（仍满足 maxInFlight === 1）
    resolvers[0]();
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(requestedTexts).toHaveLength(2));
    expect(requestedTexts[1]).toBe("咱们别急着追高，先稳住心态！");
    expect(maxInFlight).toBe(1);
    expect(inFlight).toBe(1);

    // 第 2 句在首句播放期间完成预取，此时不应提前发出第 3 句
    resolvers[1]();
    await flushMicrotasks();
    expect(requestedTexts).toHaveLength(2);
    expect(onEnd).not.toHaveBeenCalled();

    // 首句播完后衔接播放第 2 句，并开始后台预取第 3 句
    const firstSource = sources[sources.length - 1];
    firstSource.onended?.();
    await vi.waitFor(() => expect(requestedTexts).toHaveLength(3));
    expect(requestedTexts[2]).toBe("晚点记得早点休息。");
    expect(maxInFlight).toBe(1);

    // 完成第 3 句合成并结束第 2、3 句播放
    resolvers[2]();
    await flushMicrotasks();
    const secondSource = sources[sources.length - 1];
    secondSource.onended?.();
    await vi.waitFor(() => expect(sources.length).toBeGreaterThanOrEqual(4));
    const thirdSource = sources[sources.length - 1];
    thirdSource.onended?.();

    await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(maxInFlight).toBe(1);
    expect(states[0]).toEqual(["loading", "api-tts"]);
    expect(states).toContainEqual(["playing", "external-clone-hook"]);
  });

  it("混合句中命中静态预克隆语音包的短句直接走静态音频，不占用实时 /api/tts 队列", async () => {
    const { ctx, sources } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const payload = new Uint8Array(512).buffer;
    const fetchedUrls: string[] = [];
    const ttsBodies: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === "/api/tts") {
        const body = JSON.parse(String(init?.body)) as { text: string };
        ttsBodies.push(body.text);
      }
      return new Response(payload.slice(0), {
        status: 200,
        headers: { "X-TTS-Engine": "external-clone-hook" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const [staticQuote, staticUrl] = Object.entries(voiceManifest.clips)[0];
    const dynamicPart = "这句是完全动态生成的新回复内容。";
    const mixedReply = `${staticQuote}${dynamicPart}`;

    const engine = new AudioEngine();
    const onEnd = vi.fn();
    engine.speak(mixedReply, { onEnd });

    // 首句直接请求静态音频，随后预取第 2 句动态音频
    await vi.waitFor(() => expect(fetchedUrls).toContain(staticUrl));
    await vi.waitFor(() => expect(ttsBodies).toEqual([dynamicPart]));

    // 静态句播完后播放动态句
    const firstSource = sources[sources.length - 1];
    firstSource.onended?.();
    await vi.waitFor(() => expect(sources.length).toBeGreaterThanOrEqual(3));
    const secondSource = sources[sources.length - 1];
    secondSource.onended?.();

    await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
    // 静态句绝不会发往 /api/tts
    expect(ttsBodies).toEqual([dynamicPart]);
  });

  it("打断/新请求/静音时立即通过 AbortController 中止在途与排队旧句，并忽略旧回调", async () => {
    const { ctx } = createFakeAudioContext();
    vi.stubGlobal("AudioContext", vi.fn(() => ctx));

    const signals: AbortSignal[] = [];
    const requestedTexts: string[] = [];
    const pendingResolvers: Array<() => void> = [];
    const payload = new Uint8Array(512).buffer;

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/tts") {
        const body = JSON.parse(String(init?.body)) as { text: string };
        requestedTexts.push(body.text);
        if (init?.signal) signals.push(init.signal);
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
          pendingResolvers.push(() => {
            resolve(
              new Response(payload.slice(0), {
                status: 200,
                headers: { "X-TTS-Engine": "external-clone-hook" },
              }),
            );
          });
        });
      }
      return Promise.resolve(new Response(payload.slice(0), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const engine = new AudioEngine();
    const oldStart = vi.fn();
    const oldEnd = vi.fn();
    const oldState = vi.fn();

    // 第 1 轮长句开始请求首句
    engine.speak("第一轮旧回复第一句内容。第一轮旧回复第二句内容。", {
      onStart: oldStart,
      onEnd: oldEnd,
      onStateChange: oldState,
    });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0].aborted).toBe(false);

    // 发起第 2 轮新消息：立即中止第 1 轮在途请求，且第 1 轮第 2 句永不发出
    const newStart = vi.fn();
    engine.speak("第二轮新回复内容测试。", { onStart: newStart });

    expect(signals[0].aborted).toBe(true);
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(requestedTexts).toEqual(["第一轮旧回复第一句内容。", "第二轮新回复内容测试。"]);

    // 即使旧请求残留逻辑尝试触发，旧回调也必须被忽略
    pendingResolvers[0]();
    await flushMicrotasks();
    expect(oldStart).not.toHaveBeenCalled();
    expect(oldEnd).not.toHaveBeenCalled();

    // 切换静音时立即中止第 2 轮在途请求
    engine.setMuted(true);
    expect(signals[1].aborted).toBe(true);
    pendingResolvers[1]();
    await flushMicrotasks();
    expect(newStart).not.toHaveBeenCalled();
  });

  it("SerialTtsQueue 保证单并发执行且 cancelToken 会丢弃未发出的排队任务", async () => {
    const queue = new SerialTtsQueue();
    let active = 0;
    let maxActive = 0;
    const executed: string[] = [];
    let releaseFirst: (() => void) | null = null;

    const p1 = queue.enqueue(1, async (signal) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      executed.push("job1");
      try {
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
          releaseFirst = resolve;
        });
      } finally {
        active -= 1;
      }
      return "r1";
    });

    const p2 = queue.enqueue(1, async () => {
      executed.push("job2-should-be-dropped");
      return "r2";
    });

    const p3 = queue.enqueue(2, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      executed.push("job3");
      active -= 1;
      return "r3";
    });

    expect(queue.getInFlightCount()).toBe(1);
    expect(queue.getPendingCount()).toBe(2);

    // 取消 token=1：job1 被中止，job2 直接从队列移除永不执行，随后 job3 正常串行执行
    const p1Expect = expect(p1).rejects.toThrow("tts_aborted");
    const p2Expect = expect(p2).rejects.toThrow("tts_aborted");
    queue.cancelToken(1);
    await p1Expect;
    await p2Expect;
    await expect(p3).resolves.toBe("r3");

    expect(executed).toEqual(["job1", "job3"]);
    expect(maxActive).toBe(1);
    expect(queue.getInFlightCount()).toBe(0);
    expect(queue.getPendingCount()).toBe(0);
    void releaseFirst;
  });

  it("运行时静态语音查找支持 xq3_ 新前缀与既有 xq2_ 前缀共存", () => {
    const mergedManifest = {
      ...voiceManifest,
      clipCount: Object.keys(voiceManifest.clips).length + 1,
      clips: {
        ...voiceManifest.clips,
        "今天行情挺稳的，先喝口奶茶。": "/audio/xq3_a1b2c3d4.mp3",
      },
    };
    const resolve = createStaticClipResolver(mergedManifest);

    // 新前缀精确与模糊命中
    expect(resolve("今天行情挺稳的，先喝口奶茶。")).toEqual(["/audio/xq3_a1b2c3d4.mp3"]);
    expect(resolve("今天行情挺稳的先喝口奶茶！")).toEqual(["/audio/xq3_a1b2c3d4.mp3"]);

    // 既有 xq2_ 静态音频不受影响
    const [legacyText, legacyUrl] = Object.entries(voiceManifest.clips)[0];
    expect(resolve(legacyText)).toEqual([legacyUrl]);

    // xq2_ + xq3_ 组合多句同样可解析
    const combined = `${legacyText.replace(/[。！？]+$/, "")}。今天行情挺稳的，先喝口奶茶。`;
    expect(resolve(combined)).toEqual([legacyUrl, "/audio/xq3_a1b2c3d4.mp3"]);
  });
});
