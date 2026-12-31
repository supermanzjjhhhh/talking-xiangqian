#!/usr/bin/env node
/**
 * 高频自由对话回复静态语音包回流脚本（强制使用 xq3_ 新前缀）
 *
 * 用途：
 *   1. 读取高频自由对话语料或命中统计（支持 JSON / JSONL）；
 *   2. 按与运行时一致的清洗与去标点规则聚合频次，剔除已被 voice_manifest.json 覆盖的句子；
 *   3. 强制使用新前缀（默认 xq3_，禁止复用旧版 xq2_）生成防碰撞音频文件名，避开 /audio/* 的
 *      Cache-Control: immutable 缓存冲突；
 *   4. 支持 --dry-run 仅输出规范回流清单，或串行调用外部克隆接口 /api/tts 生成 mp3 并回写
 *      public/audio/ 与 src/data/voice_manifest.json。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_BACKFILL_PREFIX = "xq3_";
export const FORBIDDEN_LEGACY_PREFIXES = new Set(["xq_", "xq1_", "xq2_"]);
const VALID_EMOTIONS = new Set(["idle", "talk", "laugh", "annoyed", "surprised"]);
const MIN_AUDIO_BYTES = 256;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_ROOT_DIR = resolve(__dirname, "..");

/**
 * 与 src/voiceMatch.ts 保持一致的音频文本归一化规则。
 */
export function normalizeForAudioKey(text) {
  return String(text ?? "")
    .replace(/\[[^\]]{1,8}\]/g, "")
    .replace(/[“”"]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * 与 src/voiceMatch.ts 保持一致的模糊匹配键归一化规则（去标点与空白）。
 */
export function normalizeForFuzzyKey(text) {
  return normalizeForAudioKey(text).replace(
    /[。！？?，,、\s…\.!~～：:；;（）()·\-—]+/g,
    "",
  );
}

/**
 * 校验回流文件前缀：必须符合 /^[a-z][a-z0-9]*_$/ 且禁止复用历史前缀（如 xq2_），
 * 防止与 /audio/* 的 immutable 强缓存产生旧文件冲突。
 */
export function validateBackfillPrefix(prefix) {
  const normalized = String(prefix ?? "").trim();
  if (!/^[a-z][a-z0-9]*_$/i.test(normalized)) {
    throw new Error(
      `非法回流前缀 "${normalized}"：必须为字母开头并以下划线结尾（例如 xq3_）。`,
    );
  }
  if (FORBIDDEN_LEGACY_PREFIXES.has(normalized.toLowerCase())) {
    throw new Error(
      `禁止使用历史前缀 "${normalized}"：/audio/* 响应头启用了 Cache-Control: immutable，必须使用新前缀（默认 xq3_）避免缓存冲突。`,
    );
  }
  return normalized;
}

function normalizeRecordItem(item) {
  if (typeof item === "string") {
    return { text: item, count: 1, emotion: "talk" };
  }
  if (!item || typeof item !== "object") {
    return null;
  }
  const text =
    typeof item.text === "string"
      ? item.text
      : typeof item.reply === "string"
        ? item.reply
        : typeof item.content === "string"
          ? item.content
          : "";
  const rawCount = item.count ?? item.hits ?? item.freq ?? item.frequency ?? 1;
  const count = Number(rawCount);
  const emotion =
    typeof item.emotion === "string" && VALID_EMOTIONS.has(item.emotion)
      ? item.emotion
      : "talk";
  return {
    text,
    count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 1,
    emotion,
  };
}

/**
 * 解析 JSON 或 JSONL 格式的高频自由对话语料/统计输入。
 */
export function parseInputRecords(rawContent) {
  const trimmed = String(rawContent ?? "").trim();
  if (!trimmed) return [];

  // 优先尝试作为完整 JSON 解析
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map(normalizeRecordItem).filter(Boolean);
    }
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.items)) {
        return parsed.items.map(normalizeRecordItem).filter(Boolean);
      }
      if (Array.isArray(parsed.records)) {
        return parsed.records.map(normalizeRecordItem).filter(Boolean);
      }
      if (typeof parsed.text === "string" || typeof parsed.reply === "string") {
        const single = normalizeRecordItem(parsed);
        return single ? [single] : [];
      }
      // 键值映射格式：{ "句子": 命中次数 }
      const mapped = [];
      for (const [text, count] of Object.entries(parsed)) {
        const num = Number(count);
        if (Number.isFinite(num) && num > 0) {
          mapped.push({ text, count: Math.floor(num), emotion: "talk" });
        }
      }
      if (mapped.length > 0) return mapped;
    }
  } catch {
    // 非单个 JSON 对象时按 JSONL / 逐行文本解析
  }

  const records = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    try {
      const parsed = JSON.parse(line);
      const item = normalizeRecordItem(parsed);
      if (item) records.push(item);
    } catch {
      records.push({ text: line, count: 1, emotion: "talk" });
    }
  }
  return records;
}

/**
 * 为待回流句子生成确定性且防冲突的新前缀文件名（默认 xq3_<8位哈希>.mp3）。
 */
export function buildBackfillFileName(
  text,
  { prefix = DEFAULT_BACKFILL_PREFIX, existingFiles = new Set() } = {},
) {
  const safePrefix = validateBackfillPrefix(prefix);
  const canonical = normalizeForAudioKey(text);
  if (!canonical) {
    throw new Error("无法为空文本生成回流音频文件名。");
  }

  for (let attempt = 0; attempt < 64; attempt++) {
    const seed = attempt === 0 ? canonical : `${canonical}#${attempt}`;
    const hash = createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 8);
    const fileName = `${safePrefix}${hash}.mp3`;
    if (!existingFiles.has(fileName)) {
      return fileName;
    }
  }

  throw new Error(`无法为 "${canonical}" 分配无冲突的音频文件名。`);
}

/**
 * 筛选高频未覆盖句子并生成规范回流计划。
 */
export function selectBackfillCandidates(records, manifest, options = {}) {
  const minCount = Number.isFinite(options.minCount) ? Math.max(1, options.minCount) : 3;
  const limit = Number.isFinite(options.limit) ? Math.max(1, options.limit) : 30;
  const minLength = Number.isFinite(options.minLength) ? Math.max(1, options.minLength) : 2;
  const maxLength = Number.isFinite(options.maxLength) ? Math.max(minLength, options.maxLength) : 45;
  const prefix = validateBackfillPrefix(options.prefix ?? DEFAULT_BACKFILL_PREFIX);

  const clips = manifest?.clips || {};
  const existingExact = new Set(Object.keys(clips));
  const existingFuzzy = new Set();
  const existingFiles = new Set(options.existingFiles || []);

  for (const [clipText, url] of Object.entries(clips)) {
    const fk = normalizeForFuzzyKey(clipText);
    if (fk) existingFuzzy.add(fk);
    const fileName = String(url).split("/").pop();
    if (fileName) existingFiles.add(fileName);
  }

  // 按模糊键聚合频次，避免同一句因标点差异被重复回流
  const aggregated = new Map();
  let skippedExisting = 0;
  let skippedInvalid = 0;

  for (const raw of records) {
    const item = normalizeRecordItem(raw);
    if (!item) {
      skippedInvalid += 1;
      continue;
    }
    const clean = normalizeForAudioKey(item.text);
    const fuzzy = normalizeForFuzzyKey(clean);
    if (!clean || !fuzzy || fuzzy.length < minLength || clean.length > maxLength) {
      skippedInvalid += 1;
      continue;
    }
    if (existingExact.has(clean) || existingFuzzy.has(fuzzy)) {
      skippedExisting += 1;
      continue;
    }

    let bucket = aggregated.get(fuzzy);
    if (!bucket) {
      bucket = {
        fuzzy,
        totalCount: 0,
        variants: new Map(),
        emotions: new Map(),
      };
      aggregated.set(fuzzy, bucket);
    }
    bucket.totalCount += item.count;
    bucket.variants.set(clean, (bucket.variants.get(clean) || 0) + item.count);
    bucket.emotions.set(item.emotion, (bucket.emotions.get(item.emotion) || 0) + item.count);
  }

  const ranked = [];
  for (const bucket of aggregated.values()) {
    if (bucket.totalCount < minCount) continue;
    // 选取出现频次最高的标准文本与情绪标签
    let bestText = "";
    let bestTextCount = -1;
    for (const [variant, cnt] of bucket.variants.entries()) {
      if (cnt > bestTextCount || (cnt === bestTextCount && variant.length > bestText.length)) {
        bestText = variant;
        bestTextCount = cnt;
      }
    }
    let bestEmotion = "talk";
    let bestEmotionCount = -1;
    for (const [emo, cnt] of bucket.emotions.entries()) {
      if (cnt > bestEmotionCount) {
        bestEmotion = emo;
        bestEmotionCount = cnt;
      }
    }
    ranked.push({
      text: bestText,
      fuzzyKey: bucket.fuzzy,
      count: bucket.totalCount,
      emotion: bestEmotion,
    });
  }

  ranked.sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, "zh-Hans-CN"));

  const selected = [];
  for (const entry of ranked.slice(0, limit)) {
    const fileName = buildBackfillFileName(entry.text, { prefix, existingFiles });
    existingFiles.add(fileName);
    selected.push({
      ...entry,
      fileName,
      url: `/audio/${fileName}`,
    });
  }

  return {
    prefix,
    candidates: selected,
    stats: {
      totalInputRecords: records.length,
      uniqueUncovered: aggregated.size,
      skippedExisting,
      skippedInvalid,
      selectedCount: selected.length,
    },
  };
}

/**
 * 串行调用外部预克隆接口或 /api/tts 合成单条音频。
 */
async function synthesizeAudioBytes(candidate, options, fetchImpl = fetch) {
  const cloneUrl = options.ttsCloneUrl || process.env.TTS_CLONE_API_URL || "";
  const cloneKey = options.ttsCloneApiKey || process.env.TTS_CLONE_API_KEY || "";
  const cloneVoiceId = options.ttsCloneVoiceId || process.env.TTS_CLONE_VOICE_ID || "default";
  const apiTtsUrl = options.apiTtsUrl || process.env.BACKFILL_API_TTS_URL || "";

  let response;
  if (cloneUrl && cloneKey) {
    response = await fetchImpl(cloneUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cloneKey}`,
      },
      body: JSON.stringify({
        input: candidate.text,
        voice: cloneVoiceId,
        emotion: candidate.emotion,
        response_format: "mp3",
      }),
    });
  } else if (apiTtsUrl) {
    response = await fetchImpl(apiTtsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: candidate.text,
        emotion: candidate.emotion,
      }),
    });
  } else {
    throw new Error(
      "未配置语音合成接口：请设置 TTS_CLONE_API_URL + TTS_CLONE_API_KEY，或传入 --api-tts-url，或使用 --dry-run 仅生成回流清单。",
    );
  }

  if (!response.ok) {
    throw new Error(`语音合成请求失败（HTTP ${response.status}）：${candidate.text}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength < MIN_AUDIO_BYTES) {
    throw new Error(
      `合成音频体积过小（${bytes.byteLength} 字节 < ${MIN_AUDIO_BYTES}）：${candidate.text}`,
    );
  }
  return bytes;
}

/**
 * 执行完整的高频回复回流流程（支持干跑与实写）。
 */
export async function runBackfill(options = {}) {
  const rootDir = options.rootDir || DEFAULT_ROOT_DIR;
  const manifestPath = options.manifestPath || join(rootDir, "src/data/voice_manifest.json");
  const audioDir = options.audioDir || join(rootDir, "public/audio");
  const prefix = validateBackfillPrefix(options.prefix ?? DEFAULT_BACKFILL_PREFIX);
  const dryRun = Boolean(options.dryRun);
  const fetchImpl = options.fetchImpl || fetch;

  if (!options.inputPath && !options.records) {
    throw new Error("缺少输入语料：请通过 --input <json/jsonl路径> 指定高频自由对话统计文件。");
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const existingDiskFiles = existsSync(audioDir)
    ? new Set(readdirSync(audioDir).filter((name) => name.endsWith(".mp3")))
    : new Set();

  const records = options.records
    ? options.records
    : parseInputRecords(readFileSync(options.inputPath, "utf8"));

  const plan = selectBackfillCandidates(records, manifest, {
    minCount: options.minCount,
    limit: options.limit,
    minLength: options.minLength,
    maxLength: options.maxLength,
    prefix,
    existingFiles: existingDiskFiles,
  });

  if (options.planOutPath) {
    mkdirSync(dirname(options.planOutPath), { recursive: true });
    writeFileSync(
      options.planOutPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          prefix: plan.prefix,
          stats: plan.stats,
          candidates: plan.candidates,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }

  if (dryRun || plan.candidates.length === 0) {
    return {
      dryRun,
      written: [],
      failed: [],
      ...plan,
    };
  }

  mkdirSync(audioDir, { recursive: true });
  const written = [];
  const failed = [];

  // 严格串行合成，避免并发冲击 Oracle 单锁 TTS 服务
  for (const candidate of plan.candidates) {
    const destPath = join(audioDir, candidate.fileName);
    if (existsSync(destPath)) {
      failed.push({
        ...candidate,
        error: `目标文件已存在，已跳过以保护不可变缓存：${candidate.fileName}`,
      });
      continue;
    }

    try {
      const audioBytes = await synthesizeAudioBytes(candidate, options, fetchImpl);
      writeFileSync(destPath, audioBytes);
      manifest.clips[candidate.text] = candidate.url;
      written.push({ ...candidate, bytes: audioBytes.byteLength });
    } catch (err) {
      failed.push({
        ...candidate,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (written.length > 0) {
    manifest.clipCount = Object.keys(manifest.clips).length;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  }

  return {
    dryRun: false,
    written,
    failed,
    ...plan,
  };
}

function printUsage() {
  console.log(`用法：
  npm run backfill:tts-pack -- --input <path> [选项]

选项：
  --input <path>          高频对话统计或语料文件路径（支持 JSON / JSONL）
  --prefix <prefix>       输出音频文件前缀（默认 xq3_，禁止复用 xq2_）
  --min-count <n>         最低命中频次阈值（默认 3）
  --limit <n>             单次最多回流条数（默认 30）
  --max-length <n>        单句最大字数（默认 45）
  --min-length <n>        单句最小有效字数（默认 2）
  --api-tts-url <url>     可选，调用指定 /api/tts 地址合成（未配置 TTS_CLONE_API_* 时生效）
  --plan-out <path>       可选，将筛选后的规范回流清单输出到 JSON 文件
  --manifest <path>       可选，自定义 voice_manifest.json 路径
  --audio-dir <path>      可选，自定义静态音频输出目录（默认 public/audio）
  --dry-run               仅筛选并输出回流清单，不调用合成接口也不改动索引文件
  -h, --help              显示此帮助信息`);
}

function parseCliArgs(argv) {
  const opts = {
    prefix: DEFAULT_BACKFILL_PREFIX,
    minCount: 3,
    limit: 30,
    minLength: 2,
    maxLength: 45,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--input") {
      opts.inputPath = argv[++i];
    } else if (arg === "--prefix") {
      opts.prefix = argv[++i];
    } else if (arg === "--min-count") {
      opts.minCount = Number(argv[++i]);
    } else if (arg === "--limit") {
      opts.limit = Number(argv[++i]);
    } else if (arg === "--min-length") {
      opts.minLength = Number(argv[++i]);
    } else if (arg === "--max-length") {
      opts.maxLength = Number(argv[++i]);
    } else if (arg === "--api-tts-url") {
      opts.apiTtsUrl = argv[++i];
    } else if (arg === "--plan-out") {
      opts.planOutPath = argv[++i];
    } else if (arg === "--manifest") {
      opts.manifestPath = argv[++i];
    } else if (arg === "--audio-dir") {
      opts.audioDir = argv[++i];
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

const isMain =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      printUsage();
      process.exit(0);
    }
    const result = await runBackfill(opts);
    console.log(
      `高频语音回流${result.dryRun ? "（干跑预览）" : "完成"}：前缀=${result.prefix}，输入=${result.stats.totalInputRecords}，跳过已覆盖=${result.stats.skippedExisting}，候选=${result.candidates.length}，成功写入=${result.written.length}，失败=${result.failed.length}`,
    );
    if (result.dryRun && result.candidates.length > 0) {
      for (const item of result.candidates) {
        console.log(` - [${item.count}次] ${item.text} -> ${item.url}`);
      }
    }
    if (result.failed.length > 0) {
      for (const item of result.failed) {
        console.error(` ! 失败：${item.text} (${item.error})`);
      }
      process.exitCode = 1;
    }
  } catch (err) {
    console.error("高频语音回流执行失败：", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
