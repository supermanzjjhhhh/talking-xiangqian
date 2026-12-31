import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildBackfillFileName,
  DEFAULT_BACKFILL_PREFIX,
  parseInputRecords,
  runBackfill,
  selectBackfillCandidates,
  validateBackfillPrefix,
} from "./backfill-tts-pack.mjs";

test("前缀校验强制使用新前缀（默认 xq3_）并拒绝历史不可变前缀 xq2_", () => {
  assert.equal(validateBackfillPrefix(DEFAULT_BACKFILL_PREFIX), "xq3_");
  assert.equal(validateBackfillPrefix("xq4_"), "xq4_");

  assert.throws(() => validateBackfillPrefix("xq2_"), /禁止使用历史前缀/);
  assert.throws(() => validateBackfillPrefix("XQ2_"), /禁止使用历史前缀/);
  assert.throws(() => validateBackfillPrefix("xq1_"), /禁止使用历史前缀/);
  assert.throws(() => validateBackfillPrefix("xq3"), /非法回流前缀/);
  assert.throws(() => validateBackfillPrefix("../xq3_"), /非法回流前缀/);
});

test("支持解析 JSON 数组、频次映射与 JSONL 语料并聚合去重", () => {
  const fromJsonArray = parseInputRecords(
    JSON.stringify([
      { text: "今天先稳住心态。", count: 4, emotion: "talk" },
      { reply: "晚点喝杯奶茶！", hits: 6, emotion: "laugh" },
    ]),
  );
  assert.equal(fromJsonArray.length, 2);
  assert.equal(fromJsonArray[0].count, 4);
  assert.equal(fromJsonArray[1].emotion, "laugh");

  const fromJsonMap = parseInputRecords(JSON.stringify({ "早点休息吧。": 5, "明天见。": 2 }));
  assert.equal(fromJsonMap.length, 2);
  assert.equal(fromJsonMap[0].count, 5);

  const fromJsonl = parseInputRecords(
    [
      JSON.stringify({ text: "行情不错，先落袋为安。", count: 2 }),
      JSON.stringify({ text: "行情不错先落袋为安！", count: 3 }),
      "纯文本单条记录。",
    ].join("\n"),
  );
  assert.equal(fromJsonl.length, 3);
  assert.equal(fromJsonl[2].text, "纯文本单条记录。");
});

test("筛选候选句时跳过已覆盖静态句、按模糊键去重并自动规避文件名碰撞", () => {
  const manifest = {
    version: 2,
    clipCount: 2,
    clips: {
      "别烦我，等下我又拉黑。": "/audio/xq2_805f3f80.mp3",
      "今天小赚4k。": "/audio/xq2_0d3391af.mp3",
    },
  };

  const records = [
    // 与已有 xq2_ 模糊一致，必须跳过
    { text: "[捂脸] 别烦我等下我又拉黑！", count: 20 },
    // 标点不同但语义相同，应合并频次（2 + 3 = 5 >= 3）
    { text: "今天稳住心态，别乱操作。", count: 2, emotion: "talk" },
    { text: "今天稳住心态别乱操作！", count: 3, emotion: "annoyed" },
    // 频次不足（2 < 3）应过滤
    { text: "低频测试句子。", count: 2 },
    // 单字噪音应过滤
    { text: "嗯。", count: 10 },
  ];

  // 预先制造一次哈希碰撞，验证自动加盐避让
  const defaultFileName = buildBackfillFileName("今天稳住心态别乱操作！", { prefix: "xq3_" });
  assert.match(defaultFileName, /^xq3_[0-9a-f]{8}\.mp3$/);

  const plan = selectBackfillCandidates(records, manifest, {
    minCount: 3,
    limit: 10,
    prefix: "xq3_",
    existingFiles: new Set([defaultFileName]),
  });

  assert.equal(plan.stats.skippedExisting, 1);
  assert.equal(plan.candidates.length, 1);
  assert.equal(plan.candidates[0].count, 5);
  assert.equal(plan.candidates[0].emotion, "annoyed");
  assert.match(plan.candidates[0].fileName, /^xq3_[0-9a-f]{8}\.mp3$/);
  assert.notEqual(plan.candidates[0].fileName, defaultFileName);
  assert.equal(plan.candidates[0].url, `/audio/${plan.candidates[0].fileName}`);
});

test("干跑输出规范清单且不改写索引；实写模式串行合成并保留既有 xq2_ 音频映射", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "backfill-tts-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const manifestPath = join(dir, "voice_manifest.json");
  const audioDir = join(dir, "audio");
  const inputPath = join(dir, "hits.jsonl");
  const planOutPath = join(dir, "plan.json");

  mkdirSync(audioDir, { recursive: true });
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        version: 2,
        engine: "zipvoice-distill-fp32-v2",
        clipCount: 1,
        defaultNeuralVoice: "zh-TW-HsiaoYuNeural",
        clips: {
          "别烦我，等下我又拉黑。": "/audio/xq2_805f3f80.mp3",
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    inputPath,
    [
      JSON.stringify({ text: "别烦我，等下我又拉黑。", count: 50 }),
      JSON.stringify({ text: "今天先稳住，别急着追高。", count: 9, emotion: "talk" }),
      JSON.stringify({ text: "明天继续稳稳收米呀！", count: 5, emotion: "laugh" }),
    ].join("\n"),
    "utf8",
  );

  // 1. 干跑模式：生成清单但不写音频、不改 manifest
  const dryResult = await runBackfill({
    inputPath,
    manifestPath,
    audioDir,
    planOutPath,
    minCount: 3,
    dryRun: true,
  });

  assert.equal(dryResult.dryRun, true);
  assert.equal(dryResult.candidates.length, 2);
  assert.equal(dryResult.written.length, 0);
  assert.equal(existsSync(planOutPath), true);
  const manifestAfterDry = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifestAfterDry.clipCount, 1);

  // 2. 实写模式：严格串行调用模拟合成接口并写入 xq3_*.mp3 与 manifest
  let inFlight = 0;
  let maxInFlight = 0;
  const fakeMp3 = new Uint8Array(512).fill(0x42);
  const mockFetch = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight -= 1;
    return new Response(fakeMp3, { status: 200 });
  };

  const writeResult = await runBackfill({
    inputPath,
    manifestPath,
    audioDir,
    minCount: 3,
    dryRun: false,
    apiTtsUrl: "http://127.0.0.1:8787/api/tts",
    fetchImpl: mockFetch,
  });

  assert.equal(maxInFlight, 1);
  assert.equal(writeResult.written.length, 2);
  assert.equal(writeResult.failed.length, 0);

  const manifestAfterWrite = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifestAfterWrite.clipCount, 3);
  assert.equal(
    manifestAfterWrite.clips["别烦我，等下我又拉黑。"],
    "/audio/xq2_805f3f80.mp3",
  );
  for (const item of writeResult.written) {
    assert.match(item.fileName, /^xq3_[0-9a-f]{8}\.mp3$/);
    assert.equal(manifestAfterWrite.clips[item.text], `/audio/${item.fileName}`);
    assert.equal(existsSync(join(audioDir, item.fileName)), true);
  }
});
