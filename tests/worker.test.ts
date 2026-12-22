import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/worker/index";
import voiceManifest from "../src/data/voice_manifest.json";
import personaClientPack from "../src/data/persona_client_pack.json";
import personaGamePack from "../src/data/persona_game_pack.json";
import {
  normalizeForFuzzyKey,
  resolveStaticClipUrls,
} from "../src/voiceMatch";
import {
  cleanTextForTts,
  generateSecMsGecV2,
  getEmotionProsody,
  resolveNeuralVoice,
} from "../src/worker/tts";
import {
  base64ToUint8,
  CHAT_MODELS,
  getClientPersonaPack,
  normalizeLaughFingerprint,
  postProcessReply,
  retrieveRelevantQuotes,
  stripThinkBlocks,
  uint8ToBase64,
} from "../src/worker/persona";

function createMockEnv(
  runImpl: (model: string, input: Record<string, unknown>) => Promise<unknown>,
): Env {
  return {
    AI: {
      run: vi.fn(runImpl),
    },
  };
}

describe("persona helpers", () => {
  it("strips closed and unclosed <think> blocks", () => {
    expect(stripThinkBlocks("<think>内部推理</think>别烦我。")).toBe("别烦我。");
    expect(stripThinkBlocks('{"reply":"行。"}\n<think>没写完')).toBe('{"reply":"行。"}');
  });

  it("rewrites bare 2-char 哈哈 while preserving 哈哈哈/哈哈哈哈", () => {
    expect(normalizeLaughFingerprint("哈哈")).toBe("笑死。");
    expect(normalizeLaughFingerprint("哈哈。")).toBe("笑死。");
    expect(normalizeLaughFingerprint("你哈哈啥")).toBe("你哈哈哈啥");
    expect(normalizeLaughFingerprint("哈哈哈")).toBe("哈哈哈");
    expect(normalizeLaughFingerprint("好想吃火锅。哈哈哈哈")).toBe("好想吃火锅。哈哈哈哈");
  });

  it("parses fenced JSON, strips ！/～, and enforces 前姨 risk bump", () => {
    const raw =
      '<think>思考中</think>\n```json\n{"reply":"哈哈，你真烦！～","emotion":"laugh","blockRiskDelta":0,"moodDelta":5,"quotedCatchphrase":null}\n```';
    const out = postProcessReply(raw, "前姨在干嘛呢？", 65, 20);
    expect(out.reply).not.toMatch(/(?<!哈)哈哈(?!哈)/);
    expect(out.reply).not.toContain("！");
    expect(out.reply).not.toContain("～");
    expect(out.emotion).toBe("annoyed");
    expect(out.blockRiskDelta).toBeGreaterThanOrEqual(18);
    expect(out.moodDelta).toBeLessThanOrEqual(-10);
  });

  it("softens reaction when user offers 奶茶 or says 发大财", () => {
    const raw = JSON.stringify({
      reply: "算你识相。",
      emotion: "annoyed",
      blockRiskDelta: 10,
      moodDelta: -5,
      quotedCatchphrase: null,
    });
    const out = postProcessReply(raw, "请你喝杯霸王茶姬奶茶", 50, 60);
    expect(out.blockRiskDelta).toBeLessThanOrEqual(-6);
    expect(out.moodDelta).toBeGreaterThanOrEqual(6);
    expect(out.emotion).toBe("laugh");
  });

  it("corrects dismissive replies to 前姨 and inverted milk tea replies", () => {
    const qianyiOut = postProcessReply(
      JSON.stringify({ reply: "嗯哼。", emotion: "annoyed", blockRiskDelta: 10, moodDelta: -5 }),
      "前姨晚上好",
      65,
      15,
    );
    expect(qianyiOut.reply).not.toBe("嗯哼。");
    expect(qianyiOut.emotion).toBe("annoyed");
    expect(qianyiOut.blockRiskDelta).toBeGreaterThanOrEqual(18);

    const teaOut = postProcessReply(
      JSON.stringify({ reply: "请你们喝奶茶。", emotion: "laugh", blockRiskDelta: -5, moodDelta: 8 }),
      "别拉黑我，请你喝杯20块的奶茶",
      50,
      40,
    );
    expect(teaOut.reply).not.toContain("请你们喝奶茶");
    expect(teaOut.emotion).toBe("laugh");
  });

  it("uses fast non-free-blocked models with qwen3.8-27b first", () => {
    expect(CHAT_MODELS[0]).toBe("@cf/qwen/qwen3.8-27b");
    expect(CHAT_MODELS).not.toContain("@cf/deepseek-ai/deepseek-v4.1-flash-1214");
  });

  it("falls back gracefully on plain text output", () => {
    const out = postProcessReply("别烦我，等下我又拉黑！", "你干嘛", 65, 20);
    expect(out.reply).toBe("别烦我，等下我又拉黑。");
    expect(out.emotion).toBe("annoyed");
  });

  it("retrieves relevant iconic quotes by keyword", () => {
    const { quotes } = retrieveRelevantQuotes("今天刮刮乐中奖发财盆满钵满", 5);
    expect(quotes.length).toBe(5);
    expect(quotes.some((q) => q.category === "搞钱发财")).toBe(true);

    const qianyi = retrieveRelevantQuotes("前姨好", 5);
    expect(qianyi.quotes.some((q) => q.category === "前姨炸毛")).toBe(true);
  });

  it("round-trips >64KB Uint8Array via chunked base64 without stack overflow", () => {
    const large = new Uint8Array(70 * 1024);
    for (let i = 0; i < large.length; i++) large[i] = i % 251;
    const b64 = uint8ToBase64(large);
    const decoded = base64ToUint8(b64);
    expect(decoded).not.toBeNull();
    expect(decoded!.byteLength).toBe(large.byteLength);
    expect(decoded![0]).toBe(large[0]);
    expect(decoded![large.length - 1]).toBe(large[large.length - 1]);
  });
});

describe("Worker API endpoints", () => {
  it("GET /api/health returns models and quote count", async () => {
    const env = createMockEnv(async () => ({}));
    const res = await worker.fetch(new Request("https://xiangqian.test/api/health"), env);
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.name).toBe("向前");
    expect(json.quotesCount).toBe(48);
  });

  it("GET /api/persona omits raw systemPrompt/fewShotExamples and contains zero PII", async () => {
    const env = createMockEnv(async () => ({}));
    const res = await worker.fetch(new Request("https://xiangqian.test/api/persona"), env);
    expect(res.status).toBe(200);
    const rawText = await res.text();
    expect(rawText).not.toMatch(/wxid_[a-z0-9_]+/i);
    expect(rawText).not.toMatch(/\d{6,}@chatroom/i);
    expect(rawText).not.toMatch(/\b1[3-9]\d{9}\b/);
    expect(rawText).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);

    const json = JSON.parse(rawText) as Record<string, unknown>;
    expect(json.systemPrompt).toBeUndefined();
    expect(json.fewShotExamples).toBeUndefined();
    expect(Array.isArray(json.iconicQuotes)).toBe(true);
    expect((json.iconicQuotes as unknown[]).length).toBe(48);
  });

  it("OPTIONS /api/chat returns CORS 204 for same origin", async () => {
    const env = createMockEnv(async () => ({}));
    const req = new Request("https://xiangqian.test/api/chat", {
      method: "OPTIONS",
      headers: { Origin: "https://xiangqian.test" },
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://xiangqian.test");
  });

  it("POST /api/chat rejects invalid payloads with 400", async () => {
    const env = createMockEnv(async () => ({}));
    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "   " }),
      }),
      env,
    );
    expect(res.status).toBe(400);
  });

  it("POST /api/chat supports Workers AI { response } shape and disables thinking", async () => {
    let seenInput: Record<string, unknown> = {};
    const env = createMockEnv(async (_model, input) => {
      seenInput = input;
      return {
        response: JSON.stringify({
          reply: "蚊子腿也是肉。",
          emotion: "talk",
          blockRiskDelta: -3,
          moodDelta: 6,
          quotedCatchphrase: "蚊子腿也是肉。",
        }),
      };
    });
    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "今天小赚50块", mood: 65, blockRisk: 15 }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.fallback).toBe(false);
    expect(json.reply).toBe("蚊子腿也是肉。");
    expect(json.modelUsed).toBe("@cf/qwen/qwen3.8-27b");
    expect(seenInput.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it("POST /api/chat supports OpenAI { choices } shape and falls over when first model fails", async () => {
    let call = 0;
    const env = createMockEnv(async () => {
      call += 1;
      if (call === 1) throw new Error("primary_down");
      return {
        choices: [
          {
            message: {
              content:
                '{"reply":"东边不亮西边亮。","emotion":"talk","blockRiskDelta":-2,"moodDelta":5,"quotedCatchphrase":"东边不亮西边亮。"}',
            },
          },
        ],
      };
    });

    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "今天亏了点钱" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.fallback).toBe(false);
    expect(json.reply).toBe("东边不亮西边亮。");
    expect(json.modelUsed).toBe("@cf/zai-org/glm-4.7-flash");
    expect(call).toBe(2);
  });

  it("POST /api/chat returns local fallback when all AI models fail", async () => {
    const env = createMockEnv(async () => {
      throw new Error("all_models_down");
    });
    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "前姨起床没" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.fallback).toBe(true);
    expect(json.emotion).toBe("annoyed");
    expect(Number(json.blockRiskDelta)).toBeGreaterThanOrEqual(18);
  });

  it("POST /api/stt rejects empty and oversized audio with 400", async () => {
    const env = createMockEnv(async () => ({ text: "" }));

    const emptyRes = await worker.fetch(
      new Request("https://xiangqian.test/api/stt", {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: new Uint8Array(0),
      }),
      env,
    );
    expect(emptyRes.status).toBe(400);

    const tooBig = new Uint8Array(5 * 1024 * 1024 + 16);
    const bigRes = await worker.fetch(
      new Request("https://xiangqian.test/api/stt", {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: tooBig,
      }),
      env,
    );
    expect(bigRes.status).toBe(400);
  });

  it("POST /api/stt transcribes binary WAV via whisper-large-v3-turbo", async () => {
    const env = createMockEnv(async (model, input) => {
      expect(model).toBe("@cf/openai/whisper-large-v3-turbo");
      expect(typeof input.audio).toBe("string");
      expect(input.language).toBe("zh");
      return { text: " 请你喝杯奶茶 " };
    });

    const bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/stt", {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: bytes,
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.text).toBe("请你喝杯奶茶");
    expect(json.modelUsed).toBe("@cf/openai/whisper-large-v3-turbo");
  });

  it("POST /api/stt supports base64 JSON and falls back to @cf/openai/whisper", async () => {
    const calls: string[] = [];
    const env = createMockEnv(async (model, input) => {
      calls.push(model);
      if (model === "@cf/openai/whisper-large-v3-turbo") {
        throw new Error("turbo_unavailable");
      }
      expect(Array.isArray(input.audio)).toBe(true);
      return { text: "发大财" };
    });

    const b64 = `data:audio/wav;base64,${uint8ToBase64(new Uint8Array([1, 2, 3, 4]))}`;
    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/stt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64: b64, mimeType: "audio/wav" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.text).toBe("发大财");
    expect(json.modelUsed).toBe("@cf/openai/whisper");
    expect(calls).toEqual(["@cf/openai/whisper-large-v3-turbo", "@cf/openai/whisper"]);
  });

  it("POST /api/stt returns 502 when both ASR models fail", async () => {
    const env = createMockEnv(async () => {
      throw new Error("asr_down");
    });
    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/stt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64: uint8ToBase64(new Uint8Array([1, 2, 3])) }),
      }),
      env,
    );
    expect(res.status).toBe(502);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(false);
  });
});

describe("TTS helpers and /api/tts endpoint", () => {
  it("matches rany2/edge-tts Python reference vectors for generateSecMsGecV2", () => {
    expect(generateSecMsGecV2(1700000000)).toBe(
      "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2",
    );
    expect(generateSecMsGecV2(1766320000)).toBe(
      "997D8D721C483C50-D2387ABBF740E7822559C9A6D073DCE9652AE57A852F617CE89DBDBA90E2D903",
    );
    expect(generateSecMsGecV2(1797864000)).toBe(
      "17B8A6E57768B8BC-858F72B9136C0F903DCCE6BD8CCFB5F6C4B94139CB511DB74EC6ADADBF4379B3",
    );
  });

  it("strips WeChat bracket tags and clamps voice whitelist", () => {
    expect(cleanTextForTts("东边不亮西边亮。[撇嘴] “稳稳收米”")).toBe(
      "东边不亮西边亮。 稳稳收米",
    );
    expect(resolveNeuralVoice("zh-TW-HsiaoChenNeural")).toBe("zh-TW-HsiaoChenNeural");
    expect(resolveNeuralVoice("zh-CN-XiaohanNeural")).toBe("zh-TW-HsiaoYuNeural");
    expect(resolveNeuralVoice("evil-voice")).toBe("zh-TW-HsiaoYuNeural");
    expect(getEmotionProsody("annoyed").rate).toBe("+18%");
    expect(getEmotionProsody("annoyed", "zh-CN-XiaoxiaoNeural").rate).toBe("+8%");
  });

  it("matches static clips across punctuation differences and multi-sentence replies", () => {
    expect(normalizeForFuzzyKey("想得美。[呲牙]")).toBe("想得美");
    expect(resolveStaticClipUrls("想得美")).toEqual(["/audio/xq2_f404d171.mp3"]);
    expect(resolveStaticClipUrls("想得美。")).toEqual(["/audio/xq2_f404d171.mp3"]);
    expect(resolveStaticClipUrls("笑死。蚊子腿也是肉。")).toEqual([
      "/audio/xq2_c1702adb.mp3",
      "/audio/xq2_3da2f4df.mp3",
    ]);
  });

  it("persona_client_pack.json matches getClientPersonaPack() and contains zero PII or prompts", () => {
    expect(personaClientPack).toEqual(getClientPersonaPack());
    const raw = JSON.stringify(personaClientPack);
    expect(raw).not.toContain("systemPrompt");
    expect(raw).not.toContain("fewShotExamples");
    expect(raw).not.toMatch(/wxid_[a-z0-9_]+/i);
    expect(raw).not.toMatch(/\d{6,}@chatroom/i);
    expect(raw).not.toMatch(/\b1[3-9]\d{9}\b/);
    expect(raw).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  });

  it("persona_game_pack.json contains zero PII or local absolute paths", () => {
    const raw = JSON.stringify(personaGamePack);
    expect(raw).not.toMatch(/wxid_[a-z0-9_]+/i);
    expect(raw).not.toMatch(/\d{6,}@chatroom/i);
    expect(raw).not.toMatch(/\b1[3-9]\d{9}\b/);
    expect(raw).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(raw).not.toMatch(/[A-Za-z]:\\\\/);
  });

  it("voice_manifest.json contains zero PII or local absolute paths", () => {
    const raw = JSON.stringify(voiceManifest);
    expect(raw).not.toMatch(/wxid_[a-z0-9_]+/i);
    expect(raw).not.toMatch(/\d{6,}@chatroom/i);
    expect(raw).not.toMatch(/\b1[3-9]\d{9}\b/);
    expect(raw).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(raw).not.toMatch(/[A-Za-z]:\\\\/);
  });

  it("GET /api/health advertises tts engines with and without live clone hook", async () => {
    const env = createMockEnv(async () => ({}));
    const res = await worker.fetch(new Request("https://xiangqian.test/api/health"), env);
    const json = (await res.json()) as { models: { tts?: string[] } };
    expect(json.models.tts).toEqual(["zipvoice-distill-static", "edge-neural-v2"]);

    const liveEnv: Env = {
      ...env,
      TTS_CLONE_API_URL: "https://clone.example/v1/audio/speech",
      TTS_CLONE_API_KEY: "test-key",
    };
    const liveRes = await worker.fetch(new Request("https://xiangqian.test/api/health"), liveEnv);
    const liveJson = (await liveRes.json()) as { models: { tts?: string[] } };
    expect(liveJson.models.tts).toEqual([
      "zipvoice-distill-static",
      "zipvoice-distill-int8-live",
      "edge-neural-v2",
    ]);
  });

  it("POST /api/tts rejects empty and oversized text with 400", async () => {
    const env = createMockEnv(async () => ({}));
    const emptyRes = await worker.fetch(
      new Request("https://xiangqian.test/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "[捂脸]   " }),
      }),
      env,
    );
    expect(emptyRes.status).toBe(400);

    const longRes = await worker.fetch(
      new Request("https://xiangqian.test/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "啊".repeat(205) }),
      }),
      env,
    );
    expect(longRes.status).toBe(400);
  });

  it("POST /api/tts returns audio/mpeg and forwards emotion when optional clone hook succeeds", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x01]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(fakeMp3, {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      }),
    );
    try {
      const env: Env = {
        ...createMockEnv(async () => ({})),
        TTS_CLONE_API_URL: "https://clone.example/v1/audio/speech",
        TTS_CLONE_API_KEY: "test-key",
        TTS_CLONE_VOICE_ID: "xq",
      };
      const res = await worker.fetch(
        new Request("https://xiangqian.test/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "别烦我。[捂脸]", emotion: "annoyed" }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("audio/mpeg");
      expect(res.headers.get("X-TTS-Engine")).toBe("external-clone-hook");
      const out = new Uint8Array(await res.arrayBuffer());
      expect(out.byteLength).toBe(fakeMp3.byteLength);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
      expect(sentBody).toEqual({
        input: "别烦我。",
        voice: "xq",
        emotion: "annoyed",
        response_format: "mp3",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("POST /api/tts falls back to Edge TTS when clone hook returns non-200 or throws", async () => {
    const fakeEdgeMp3 = new Uint8Array([0xff, 0xf3, 0x64, 0xc4, 0x00, 0x00, 0x00, 0x03]);
    class MockWebSocket {
      private listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();
      accept() {}
      addEventListener(type: string, cb: (ev: { data?: unknown }) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      send(payload: string) {
        if (payload.includes("Path:ssml")) {
          const header = new TextEncoder().encode("Path:audio\r\n");
          const frame = new Uint8Array(2 + header.byteLength + fakeEdgeMp3.byteLength);
          new DataView(frame.buffer).setUint16(0, header.byteLength, false);
          frame.set(header, 2);
          frame.set(fakeEdgeMp3, 2 + header.byteLength);
          queueMicrotask(() => {
            this.listeners.get("message")?.forEach((cb) => cb({ data: frame }));
            this.listeners.get("message")?.forEach((cb) => cb({ data: "Path:turn.end\r\n\r\n" }));
          });
        }
      }
      close() {}
    }

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockImplementationOnce(async () => {
        const resp = new Response(null, { status: 200 });
        Object.defineProperty(resp, "webSocket", { value: new MockWebSocket() });
        return resp;
      })
      .mockRejectedValueOnce(new Error("clone_timeout"))
      .mockImplementationOnce(async () => {
        const resp = new Response(null, { status: 200 });
        Object.defineProperty(resp, "webSocket", { value: new MockWebSocket() });
        return resp;
      });

    try {
      const env: Env = {
        ...createMockEnv(async () => ({})),
        TTS_CLONE_API_URL: "https://clone.example/v1/audio/speech",
        TTS_CLONE_API_KEY: "test-key",
        TTS_CLONE_VOICE_ID: "xq",
      };
      const res503 = await worker.fetch(
        new Request("https://xiangqian.test/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "测试降级一" }),
        }),
        env,
      );
      expect(res503.status).toBe(200);
      expect(res503.headers.get("X-TTS-Engine")).toBe("edge-neural:zh-TW-HsiaoYuNeural");

      const resThrow = await worker.fetch(
        new Request("https://xiangqian.test/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "测试降级二" }),
        }),
        env,
      );
      expect(resThrow.status).toBe(200);
      expect(resThrow.headers.get("X-TTS-Engine")).toBe("edge-neural:zh-TW-HsiaoYuNeural");
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("POST /api/tts returns 502 when upstream TTS fails", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("forbidden", { status: 403 }),
    );
    try {
      const env = createMockEnv(async () => ({}));
      const res = await worker.fetch(
        new Request("https://xiangqian.test/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "测试失败" }),
        }),
        env,
      );
      expect(res.status).toBe(502);
      const json = (await res.json()) as { ok: boolean };
      expect(json.ok).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
