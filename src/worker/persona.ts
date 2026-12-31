import rawPack from "../data/persona_game_pack.json";
import rawCorpusPool from "../data/persona_corpus_pool.json";
import { resolveActiveSeasonalPack } from "../seasonal";
import type {
  BeijingPeriod,
  ChatTurn,
  CorpusPoolLine,
  CorpusPoolPair,
  CorpusPoolThread,
  Emotion,
  FewShotExample,
  IconicQuote,
  PersonaClientPack,
  PersonaCorpusPool,
  PersonaPack,
  SeasonalPack,
  TimeContext,
  UserProfileSummary,
} from "../types";

export const personaPack = rawPack as PersonaPack;
export const personaCorpusPool = rawCorpusPool as PersonaCorpusPool;

export const CHAT_MODELS: string[] = [
  "@cf/qwen/qwen3.8-27b",
  "@cf/zai-org/glm-4.7-flash",
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
];

export const STT_MODELS: string[] = [
  "@cf/openai/whisper-large-v3-turbo",
  "@cf/openai/whisper",
];

const VALID_EMOTIONS = new Set<Emotion>([
  "idle",
  "talk",
  "laugh",
  "annoyed",
  "surprised",
]);

const VALID_BEIJING_PERIODS = new Set<BeijingPeriod>([
  "early_morning",
  "trading",
  "lunch",
  "after_hours",
  "late_night",
]);

const BEIJING_PERIOD_PROMPT_DESC: Record<BeijingPeriod, string> = {
  early_morning: "清晨（05:00-09:14，刚起准备搬砖）",
  trading: "A 股盘中（正在盯盘摸鱼）",
  lunch: "午休干饭时间（11:30-13:00）",
  after_hours: "收盘后/晚间放松时段（下班干饭摸鱼）",
  late_night: "深夜熬夜时段（23:00-04:59，容易催对方早点洗澡睡觉）",
};

const BOOST_KEYWORDS = [
  "前姨",
  "前姐",
  "拉黑",
  "拒收",
  "私聊",
  "发财",
  "发大财",
  "暴富",
  "搞钱",
  "盆满钵满",
  "奶茶",
  "霸王茶姬",
  "熬夜",
  "睡觉",
  "洗澡",
  "眼皮",
  "代码",
  "加班",
  "摸鱼",
  "上班",
  "牛马",
  "肯德基",
  "V我50",
  "股票",
  "看盘",
  "涨停",
  "亏",
  "小赚",
  "收米",
  "笑死",
  "叼毛",
  "夜宵",
  "肠粉",
  "火锅",
  "吃肉",
  "恋爱",
  "女朋友",
  "冒昧",
  "艾特",
];

export interface NormalizedReply {
  reply: string;
  emotion: Emotion;
  blockRiskDelta: number;
  moodDelta: number;
  quotedCatchphrase: string | null;
}

export interface ValidatedChatInput {
  message: string;
  history: ChatTurn[];
  mood: number;
  blockRisk: number;
  timeContext?: TimeContext;
  userProfileSummary?: UserProfileSummary;
}

export interface ChatPromptContextOptions extends SeasonalPromptOptions {
  timeContext?: TimeContext;
  userProfileSummary?: UserProfileSummary;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function getClientPersonaPack(): PersonaClientPack {
  return {
    name: personaPack.name,
    subtitle: personaPack.subtitle,
    corpusSummary: personaPack.corpusSummary,
    coreTraits: personaPack.coreTraits,
    catchphrases: personaPack.catchphrases,
    iconicQuotes: personaPack.iconicQuotes,
    touchReactions: personaPack.touchReactions,
    actionReactions: personaPack.actionReactions,
    starterReactions: personaPack.starterReactions,
    starterPrompts: personaPack.starterPrompts,
    blockEggMessages: personaPack.blockEggMessages,
    comboRagePool: personaPack.comboRagePool,
    quickCallPool: personaPack.quickCallPool,
    quickCallHangupPool: personaPack.quickCallHangupPool,
    quickCallPrompts: personaPack.quickCallPrompts,
    timeGreetings: personaPack.timeGreetings,
    timeIdleChatter: personaPack.timeIdleChatter,
  };
}

function parseBoundedInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(clamp(value, min, max));
}

export function validateChatPayload(body: unknown): ValidatedChatInput | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  if (typeof record.message !== "string") return null;
  const message = record.message.trim();
  if (message.length < 1 || message.length > 500) return null;

  const history: ChatTurn[] = [];
  if (Array.isArray(record.history)) {
    const sliced = record.history.slice(-12);
    for (const item of sliced) {
      if (!item || typeof item !== "object") continue;
      const turn = item as Record<string, unknown>;
      const role = turn.role === "assistant" ? "assistant" : turn.role === "user" ? "user" : null;
      if (!role || typeof turn.content !== "string") continue;
      const content = turn.content.trim().slice(0, 500);
      if (content) history.push({ role, content });
    }
  }

  const mood =
    typeof record.mood === "number" ? Math.round(clamp(record.mood, 0, 100)) : 65;
  const blockRisk =
    typeof record.blockRisk === "number"
      ? Math.round(clamp(record.blockRisk, 0, 100))
      : 15;

  let timeContext: TimeContext | undefined;
  if (record.timeContext && typeof record.timeContext === "object" && !Array.isArray(record.timeContext)) {
    const tc = record.timeContext as Record<string, unknown>;
    if (
      typeof tc.beijingPeriod === "string" &&
      VALID_BEIJING_PERIODS.has(tc.beijingPeriod as BeijingPeriod)
    ) {
      timeContext = {
        beijingPeriod: tc.beijingPeriod as BeijingPeriod,
        isWeekend: Boolean(tc.isWeekend),
      };
    }
  }

  let userProfileSummary: UserProfileSummary | undefined;
  if (
    record.userProfileSummary &&
    typeof record.userProfileSummary === "object" &&
    !Array.isArray(record.userProfileSummary)
  ) {
    const rawProfile = record.userProfileSummary as Record<string, unknown>;
    const streakDays = parseBoundedInt(rawProfile.streakDays, 0, 3650);
    const blockedCount = parseBoundedInt(rawProfile.blockedCount, 0, 999);
    const milkteaCount = parseBoundedInt(rawProfile.milkteaCount, 0, 999);
    const unlockedQuotesCount = parseBoundedInt(
      rawProfile.unlockedQuotesCount,
      0,
      personaPack.iconicQuotes.length,
    );
    if (
      streakDays !== null ||
      blockedCount !== null ||
      milkteaCount !== null ||
      unlockedQuotesCount !== null
    ) {
      userProfileSummary = {
        streakDays: streakDays ?? 0,
        blockedCount: blockedCount ?? 0,
        milkteaCount: milkteaCount ?? 0,
        unlockedQuotesCount: unlockedQuotesCount ?? 0,
      };
    }
  }

  return {
    message,
    history,
    mood,
    blockRisk,
    ...(timeContext ? { timeContext } : {}),
    ...(userProfileSummary ? { userProfileSummary } : {}),
  };
}

function stripForIndex(text: string): string {
  return text
    .replace(/\[[^\]]+\]/g, "")
    .replace(/[\s。，,！？!?.…~～、：:“”"'（）()]+/g, "")
    .toLowerCase();
}

function buildCorpusBigrams(text: string): Set<string> {
  const cleaned = stripForIndex(text);
  const grams = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    const g = cleaned.slice(i, i + 2);
    if (/[\u4e00-\u9fff]/.test(g)) {
      grams.add(g);
    }
  }
  return grams;
}

const STOP_BIGRAMS = new Set<string>([
  "不是",
  "什么",
  "一个",
  "怎么",
  "可以",
  "真的",
  "没有",
  "觉得",
  "这个",
  "那个",
  "就是",
  "还是",
  "我们",
  "你们",
  "自己",
  "现在",
  "一下",
  "这么",
  "那么",
  "感觉",
  "知道",
  "一样",
  "时候",
  "如果",
  "因为",
  "所以",
  "虽然",
  "但是",
  "其实",
  "应该",
  "可能",
  "已经",
  "一直",
  "今天",
  "昨天",
  "明天",
  "最近",
  "平时",
  "大家",
  "前姐",
  "向前",
  "有点",
  "不会",
  "不要",
  "是否",
  "是不是",
]);

interface IndexedPoolLine {
  item: CorpusPoolLine;
  bigrams: Set<string>;
  normText: string;
  lower: string;
}

interface IndexedPoolPair {
  item: CorpusPoolPair;
  userBigrams: Set<string>;
  allBigrams: Set<string>;
  normAsst: string;
  lowerCombined: string;
}

interface IndexedPoolThread {
  item: CorpusPoolThread;
  userBigrams: Set<string>;
  allBigrams: Set<string>;
  normAssts: string[];
  lowerCombined: string;
}

function buildBigrams(text: string): Set<string> {
  const cleaned = stripForIndex(text);
  const grams = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    grams.add(cleaned.slice(i, i + 2));
  }
  return grams;
}

const indexedPoolLines: IndexedPoolLine[] = personaCorpusPool.lines.map((item) => ({
  item,
  bigrams: buildCorpusBigrams(item.t),
  normText: stripForIndex(item.t),
  lower: `${item.t} ${item.c}`.toLowerCase(),
}));

const indexedPoolPairs: IndexedPoolPair[] = personaCorpusPool.pairs.map((item) => {
  const userBigrams = buildCorpusBigrams(item.u);
  const allBigrams = new Set<string>(userBigrams);
  for (const g of buildCorpusBigrams(item.a)) allBigrams.add(g);
  return {
    item,
    userBigrams,
    allBigrams,
    normAsst: stripForIndex(item.a),
    lowerCombined: `${item.u} ${item.a} ${item.c}`.toLowerCase(),
  };
});

const indexedPoolThreads: IndexedPoolThread[] = (personaCorpusPool.threads ?? []).map(
  (item) => {
    const userBigrams = new Set<string>();
    const allBigrams = new Set<string>();
    const normAssts: string[] = [];
    for (let i = 0; i < item.m.length; i++) {
      const part = item.m[i] ?? "";
      const grams = buildCorpusBigrams(part);
      for (const g of grams) {
        allBigrams.add(g);
        if (i % 2 === 0) userBigrams.add(g);
      }
      if (i % 2 === 1) normAssts.push(stripForIndex(part));
    }
    return {
      item,
      userBigrams,
      allBigrams,
      normAssts,
      lowerCombined: `${item.m.join(" ")} ${item.c}`.toLowerCase(),
    };
  },
);

const corpusBigramIdf = new Map<string, number>();
{
  const df = new Map<string, number>();
  const totalDocs =
    indexedPoolLines.length + indexedPoolPairs.length + indexedPoolThreads.length;
  for (const entry of indexedPoolLines) {
    for (const g of entry.bigrams) {
      df.set(g, (df.get(g) ?? 0) + 1);
    }
  }
  for (const entry of indexedPoolPairs) {
    for (const g of entry.allBigrams) {
      df.set(g, (df.get(g) ?? 0) + 1);
    }
  }
  for (const entry of indexedPoolThreads) {
    for (const g of entry.allBigrams) {
      df.set(g, (df.get(g) ?? 0) + 1);
    }
  }
  for (const [gram, count] of df.entries()) {
    const rawIdf = Math.log((totalDocs + 1) / (count + 1)) + 1;
    corpusBigramIdf.set(gram, STOP_BIGRAMS.has(gram) ? rawIdf * 0.15 : rawIdf);
  }
}

export interface SeasonalPromptOptions {
  now?: Date;
  seasonalDate?: string | null;
  seasonalPack?: SeasonalPack | null;
}

function getEffectiveBoostKeywords(pack?: SeasonalPack | null): string[] {
  if (!pack || pack.boostKeywords.length === 0) {
    return BOOST_KEYWORDS;
  }
  const seen = new Set(BOOST_KEYWORDS.map((kw) => kw.toLowerCase()));
  const merged = [...BOOST_KEYWORDS];
  for (const kw of pack.boostKeywords) {
    const trimmed = kw.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    merged.push(trimmed);
  }
  return merged;
}

function resolveSeasonalForWorker(options?: SeasonalPromptOptions): SeasonalPack | null {
  if (options && "seasonalPack" in options && options.seasonalPack !== undefined) {
    return options.seasonalPack;
  }
  return resolveActiveSeasonalPack({
    now: options?.now,
    overrideDate: options?.seasonalDate,
  });
}

export function retrieveCorpusContext(
  message: string,
  options?: {
    maxLines?: number;
    maxPairs?: number;
    maxThreads?: number;
    recentHistory?: ChatTurn[];
    excludeNormTexts?: Set<string>;
    seasonalPack?: SeasonalPack | null;
  },
): { lines: CorpusPoolLine[]; pairs: CorpusPoolPair[]; threads: CorpusPoolThread[] } {
  const maxLines = options?.maxLines ?? 5;
  const maxPairs = options?.maxPairs ?? 2;
  const maxThreads = options?.maxThreads ?? 0;
  const excluded = options?.excludeNormTexts;
  const activePack =
    options && "seasonalPack" in options && options.seasonalPack !== undefined
      ? options.seasonalPack
      : resolveActiveSeasonalPack();
  const boostKeywords = getEffectiveBoostKeywords(activePack);
  const lower = message.toLowerCase();
  const msgBigrams = buildCorpusBigrams(message);
  const historyBigrams = new Set<string>();
  const recent = options?.recentHistory ?? [];
  for (const turn of recent.slice(-2)) {
    for (const g of buildCorpusBigrams(turn.content)) {
      if (!msgBigrams.has(g)) historyBigrams.add(g);
    }
  }

  if (
    msgBigrams.size === 0 &&
    historyBigrams.size === 0 &&
    !boostKeywords.some((kw) => lower.includes(kw.toLowerCase()))
  ) {
    return { lines: [], pairs: [], threads: [] };
  }

  const matchedBoosts = boostKeywords
    .filter((kw) => lower.includes(kw.toLowerCase()))
    .map((kw) => kw.toLowerCase());

  const scoredThreads: Array<{ item: CorpusPoolThread; normAssts: string[]; score: number }> = [];
  if (maxThreads > 0 && indexedPoolThreads.length > 0) {
    for (const entry of indexedPoolThreads) {
      if (entry.item.m.length < 4 || entry.item.m.length % 2 !== 0) continue;
      if (excluded && entry.normAssts.some((na) => excluded.has(na))) continue;
      let score = 0;
      for (const kw of matchedBoosts) {
        if (entry.lowerCombined.includes(kw)) score += 3.5;
      }
      for (const gram of msgBigrams) {
        const w = corpusBigramIdf.get(gram);
        if (!w) continue;
        if (entry.userBigrams.has(gram)) {
          score += w * 1.3;
        } else if (entry.allBigrams.has(gram)) {
          score += w * 0.55;
        }
      }
      for (const gram of historyBigrams) {
        const w = corpusBigramIdf.get(gram);
        if (!w) continue;
        if (entry.allBigrams.has(gram)) {
          score += w * 0.35;
        }
      }
      if (score >= 4.2) {
        scoredThreads.push({ item: entry.item, normAssts: entry.normAssts, score });
      }
    }
    scoredThreads.sort((a, b) => b.score - a.score);
  }

  const pickedThreads = scoredThreads.slice(0, maxThreads);
  const pickedThreadNorms = new Set<string>();
  for (const t of pickedThreads) {
    for (const na of t.normAssts) pickedThreadNorms.add(na);
  }

  const scoredPairs: Array<{ item: CorpusPoolPair; normAsst: string; score: number }> = [];
  if (maxPairs > 0) {
    for (const entry of indexedPoolPairs) {
      if (excluded?.has(entry.normAsst) || pickedThreadNorms.has(entry.normAsst)) continue;
      let score = 0;
      for (const kw of matchedBoosts) {
        if (entry.lowerCombined.includes(kw)) score += 3.5;
      }
      for (const gram of msgBigrams) {
        const w = corpusBigramIdf.get(gram);
        if (!w) continue;
        if (entry.userBigrams.has(gram)) {
          score += w * 1.35;
        } else if (entry.allBigrams.has(gram)) {
          score += w * 0.55;
        }
      }
      for (const gram of historyBigrams) {
        const w = corpusBigramIdf.get(gram);
        if (!w) continue;
        if (entry.allBigrams.has(gram)) {
          score += w * 0.35;
        }
      }
      if (score >= 3.8) {
        scoredPairs.push({ item: entry.item, normAsst: entry.normAsst, score });
      }
    }
    scoredPairs.sort((a, b) => b.score - a.score);
  }

  const pickedPairs = scoredPairs.slice(0, maxPairs);
  const pickedPairNorms = new Set(pickedPairs.map((p) => p.normAsst));

  const scoredLines: Array<{ item: CorpusPoolLine; score: number }> = [];
  if (maxLines > 0) {
    for (const entry of indexedPoolLines) {
      if (
        excluded?.has(entry.normText) ||
        pickedPairNorms.has(entry.normText) ||
        pickedThreadNorms.has(entry.normText)
      ) {
        continue;
      }
      let score = 0;
      for (const kw of matchedBoosts) {
        if (entry.lower.includes(kw)) score += 3.2;
      }
      for (const gram of msgBigrams) {
        if (entry.bigrams.has(gram)) {
          score += corpusBigramIdf.get(gram) ?? 1.0;
        }
      }
      for (const gram of historyBigrams) {
        if (entry.bigrams.has(gram)) {
          score += (corpusBigramIdf.get(gram) ?? 1.0) * 0.35;
        }
      }
      if (score >= 3.5) {
        scoredLines.push({ item: entry.item, score });
      }
    }
    scoredLines.sort((a, b) => b.score - a.score);
  }

  return {
    lines: scoredLines.slice(0, maxLines).map((e) => e.item),
    pairs: pickedPairs.map((e) => e.item),
    threads: pickedThreads.map((e) => e.item),
  };
}

export function retrieveRelevantQuotes(
  message: string,
  topK = 5,
  options?: { seasonalPack?: SeasonalPack | null },
): { quotes: IconicQuote[]; fewShots: FewShotExample[] } {
  const activePack =
    options && "seasonalPack" in options && options.seasonalPack !== undefined
      ? options.seasonalPack
      : resolveActiveSeasonalPack();
  const boostKeywords = getEffectiveBoostKeywords(activePack);
  const lower = message.toLowerCase();
  const msgBigrams = buildCorpusBigrams(message);

  const scoredQuotes = personaPack.iconicQuotes.map((quote) => {
    let score = 0;
    const target = `${quote.text} ${quote.category} ${quote.scene} ${quote.keywords.join(" ")}`.toLowerCase();

    for (const kw of quote.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        score += 6;
      }
    }
    for (const bkw of boostKeywords) {
      const bLower = bkw.toLowerCase();
      if (lower.includes(bLower) && target.includes(bLower)) {
        score += 9;
      }
    }
    if (msgBigrams.size > 0) {
      const quoteBigrams = buildBigrams(`${quote.text}${quote.keywords.join("")}`);
      for (const gram of msgBigrams) {
        if (quoteBigrams.has(gram)) score += 1.5;
      }
    }
    return { quote, score };
  });

  scoredQuotes.sort((a, b) => b.score - a.score);
  const topQuotes = scoredQuotes.slice(0, topK).map((entry) => entry.quote);

  const scoredShots = personaPack.fewShotExamples.map((shot) => {
    let score = 0;
    const combined = `${shot.user} ${shot.assistant}`.toLowerCase();
    for (const bkw of boostKeywords) {
      const bLower = bkw.toLowerCase();
      if (lower.includes(bLower) && combined.includes(bLower)) {
        score += 10;
      }
    }
    const shotBigrams = buildBigrams(shot.user);
    for (const gram of msgBigrams) {
      if (shotBigrams.has(gram)) score += 2;
    }
    return { shot, score };
  });

  scoredShots.sort((a, b) => b.score - a.score);
  const topShots = scoredShots.slice(0, 4).map((entry) => entry.shot);

  return { quotes: topQuotes, fewShots: topShots };
}

function formatMoodHint(mood: number, blockRisk: number): string {
  return blockRisk >= 75
    ? "当前警告：对方已经快踩到你拉黑红线了，语气更冷、更不耐烦，随时准备亮红牌。"
    : mood >= 78
      ? "当前状态：心情挺好，嘴上还是不饶人但带点松弛笑意。"
      : mood <= 35
        ? "当前状态：有点烦躁，话更短更冲。"
        : "当前状态：正常闲聊，松弛真实。";
}

function formatContextAndProfileLines(options?: ChatPromptContextOptions): string[] {
  const lines: string[] = [];
  if (options?.timeContext) {
    const { beijingPeriod, isWeekend } = options.timeContext;
    const desc = BEIJING_PERIOD_PROMPT_DESC[beijingPeriod];
    lines.push(
      `【北京时间】当前为${desc}（${isWeekend ? "周末" : "工作日"}），自然贴合该时段作息回应，不必生硬报时。`,
    );
  }
  const profile = options?.userProfileSummary;
  if (
    profile &&
    (profile.streakDays >= 2 ||
      profile.blockedCount > 0 ||
      profile.milkteaCount > 0 ||
      profile.unlockedQuotesCount > 0)
  ) {
    lines.push(
      `【群友印象档案】连续来访${profile.streakDays}天，曾被你拉黑${profile.blockedCount}次，投喂奶茶${profile.milkteaCount}杯，已解锁名场面${profile.unlockedQuotesCount}条；合适语境下偶尔顺嘴调侃，不要每句硬提。`,
    );
  }
  return lines;
}

export function buildCustomSftMessages(
  message: string,
  history: ChatTurn[],
  mood: number,
  blockRisk: number,
  options?: ChatPromptContextOptions,
): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const activePack = resolveSeasonalForWorker(options);
  const seasonalAddonSection = activePack?.systemPromptAddon
    ? ["", `【当前节庆限时语境（${activePack.name}）】`, activePack.systemPromptAddon]
    : [];
  const extraLines = formatContextAndProfileLines(options);
  const systemInstruction = [
    personaPack.systemPrompt,
    "",
    `【此刻数值】心情=${mood}/100，拉黑风险=${blockRisk}/100。${formatMoodHint(mood, blockRisk)}`,
    ...extraLines,
    ...seasonalAddonSection,
  ].join("\n");

  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemInstruction },
  ];
  for (const turn of history.slice(-12)) {
    messages.push({ role: turn.role, content: turn.content });
  }
  messages.push({ role: "user", content: message });
  return messages;
}

export function buildChatMessages(
  message: string,
  history: ChatTurn[],
  mood: number,
  blockRisk: number,
  options?: ChatPromptContextOptions,
): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const activePack = resolveSeasonalForWorker(options);
  const { quotes, fewShots } = retrieveRelevantQuotes(message, 5, {
    seasonalPack: activePack,
  });
  const excludeNormTexts = new Set(quotes.map((q) => stripForIndex(q.text)));
  const {
    lines: corpusLines,
    pairs: corpusPairs,
    threads: corpusThreads,
  } = retrieveCorpusContext(message, {
    maxLines: 5,
    maxPairs: 2,
    maxThreads: 1,
    recentHistory: history.slice(-4),
    excludeNormTexts,
    seasonalPack: activePack,
  });

  const quoteLines = quotes
    .map((q) => `- 「${q.text}」（${q.category} · ${q.emotion}）`)
    .join("\n");

  const corpusSection =
    corpusLines.length > 0
      ? [
          "",
          "【延伸真实语料口吻参考（同话题真实发言，仅借鉴节奏与态度，禁止生硬拼凑）】",
          corpusLines.map((l) => `- 「${l.t}」（${l.c} · ${l.e}）`).join("\n"),
        ]
      : [];

  const seasonalAddonSection = activePack?.systemPromptAddon
    ? ["", `【当前节庆限时语境（${activePack.name}）】`, activePack.systemPromptAddon]
    : [];

  const moodHint = formatMoodHint(mood, blockRisk);
  const extraContextLines = formatContextAndProfileLines(options);

  const systemInstruction = [
    personaPack.systemPrompt,
    "",
    `【此刻数值】心情=${mood}/100，拉黑风险=${blockRisk}/100。${moodHint}`,
    ...extraContextLines,
    ...seasonalAddonSection,
    "",
    "【最相关的真实语录锚点（仅模仿语气节奏，自然化用，不要生硬背诵列表）】",
    quoteLines,
    ...corpusSection,
    "",
    "【输出格式铁律】",
    "只输出一个合法 JSON 对象，不要 markdown 代码块，不要额外解释，不要思考过程：",
    '{"reply":"向前会发出的话","emotion":"idle|talk|laugh|annoyed|surprised","blockRiskDelta":整数-30到45,"moodDelta":整数-30到30,"quotedCatchphrase":命中口头禅原文或null}',
    "【语境铁律】严格顺着用户当句语境回应，禁止盲目照抄名场面或颠倒主客体：例如对方请你喝奶茶时应顺势收下或傲娇回应，绝不反过来说“请你们喝奶茶”；对方喊“前姨”时必须正面怼回去或威胁拉黑，不能只敷衍“嗯哼。”。quotedCatchphrase 仅在回复自然包含口头禅时填写，否则填 null。",
    "如果上面的锚点语录或常用口头禅（如“笑死。”“蚊子腿也是肉。”“东边不亮西边亮。”“你就是太闲。”“别烦我，等下我又拉黑。”“想得美”）恰好贴合当前语境，优先原字复用或用“。”拼接两句短句，这样能命中真声克隆音频；若话题全新则自由发挥。",
    "注意：reply 保持极短（1句或2短句），冷句号收尾，禁感叹号！禁波浪号～，禁两字“哈哈”（可用“笑死。”或“哈哈哈”或[捂脸]）。",
  ].join("\n");

  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemInstruction },
  ];

  // Keep total few-shot budget fixed at 4 Q/A turns (8 messages).
  // If a 2-turn multi-turn thread hits, allocate 2 single-turn pairs + that 2-turn thread.
  const activeThread = corpusThreads[0];
  const singleShotLimit = activeThread ? 2 : 4;
  const combinedShots: FewShotExample[] = [];
  const seenShotAsst = new Set<string>();
  if (activeThread) {
    for (let i = 1; i < activeThread.m.length; i += 2) {
      seenShotAsst.add(stripForIndex(activeThread.m[i] ?? ""));
    }
  }
  const coreLimit = activeThread
    ? Math.max(1, singleShotLimit - Math.min(1, corpusPairs.length))
    : Math.max(2, 4 - corpusPairs.length);

  for (const shot of fewShots.slice(0, coreLimit)) {
    const norm = stripForIndex(shot.assistant);
    if (seenShotAsst.has(norm)) continue;
    seenShotAsst.add(norm);
    combinedShots.push(shot);
  }
  for (const pair of corpusPairs) {
    if (combinedShots.length >= singleShotLimit) break;
    const norm = stripForIndex(pair.a);
    if (seenShotAsst.has(norm)) continue;
    seenShotAsst.add(norm);
    combinedShots.push({ user: pair.u, assistant: pair.a, emotion: pair.e });
  }
  for (const shot of fewShots) {
    if (combinedShots.length >= singleShotLimit) break;
    const norm = stripForIndex(shot.assistant);
    if (seenShotAsst.has(norm)) continue;
    seenShotAsst.add(norm);
    combinedShots.push(shot);
  }

  for (const shot of combinedShots) {
    messages.push({ role: "user", content: shot.user });
    messages.push({
      role: "assistant",
      content: JSON.stringify({
        reply: shot.assistant,
        emotion: shot.emotion,
        blockRiskDelta: shot.emotion === "annoyed" ? 12 : shot.emotion === "laugh" ? -4 : 0,
        moodDelta: shot.emotion === "annoyed" ? -8 : shot.emotion === "laugh" ? 8 : 2,
        quotedCatchphrase: null,
      }),
    });
  }

  if (activeThread) {
    for (let i = 0; i < activeThread.m.length; i += 2) {
      const userTurn = activeThread.m[i] ?? "";
      const asstTurn = activeThread.m[i + 1] ?? "";
      if (!userTurn || !asstTurn) continue;
      messages.push({ role: "user", content: userTurn });
      messages.push({
        role: "assistant",
        content: JSON.stringify({
          reply: asstTurn,
          emotion: activeThread.e,
          blockRiskDelta:
            activeThread.e === "annoyed" ? 12 : activeThread.e === "laugh" ? -4 : 0,
          moodDelta:
            activeThread.e === "annoyed" ? -8 : activeThread.e === "laugh" ? 8 : 2,
          quotedCatchphrase: null,
        }),
      });
    }
  }

  for (const turn of history.slice(-12)) {
    messages.push({ role: turn.role, content: turn.content });
  }

  messages.push({ role: "user", content: message });
  return messages;
}

export function stripThinkBlocks(raw: string): string {
  // Remove closed <think>...</think> blocks first
  let cleaned = raw.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
  // Remove unclosed trailing <think>... block
  const unclosedIdx = cleaned.search(/<think\b[^>]*>/i);
  if (unclosedIdx !== -1) {
    cleaned = cleaned.slice(0, unclosedIdx);
  }
  return cleaned.trim();
}

export function normalizeLaughFingerprint(text: string): string {
  const trimmed = text.trim();
  if (/^哈哈[。！!，,.\s]*$/.test(trimmed)) {
    return "笑死。";
  }
  return trimmed.replace(/(?<!哈)哈哈(?!哈)/g, "哈哈哈");
}

function normalizePunctuationAndText(raw: string): string {
  let text = stripThinkBlocks(raw)
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // Unwrap wrapping quotes if entire reply is quoted
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("“") && text.endsWith("”"))
  ) {
    text = text.slice(1, -1).trim();
  }

  // Join multi-bubble newline replies with Chinese period when needed (enables static clip stitching)
  const lineParts = text
    .split(/\r?\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (lineParts.length > 1) {
    let joined = lineParts[0];
    for (let i = 1; i < lineParts.length; i++) {
      const prevChar = joined[joined.length - 1];
      if (prevChar && !/[。！？?，,、：:；;]/.test(prevChar)) {
        joined += "。";
      }
      joined += lineParts[i];
    }
    text = joined;
  }
  text = text.replace(/\s{2,}/g, " ").trim();
  // Match real corpus: almost zero '！' and '～'
  text = text.replace(/[!！]+/g, "。").replace(/[~～]+/g, "");
  // Avoid double periods
  text = text.replace(/。{2,}/g, "。");
  // Match real corpus: 0 bare two-char "哈哈"
  text = normalizeLaughFingerprint(text);
  return text.slice(0, 120).trim();
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = stripThinkBlocks(text);
  const candidates: string[] = [cleaned];

  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fencedMatch && fencedMatch[1]) {
    candidates.unshift(fencedMatch[1].trim());
  }

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function inferEmotionFromText(text: string): Emotion {
  if (/拉黑|前姨|有病|别烦我|滚|冒昧|避嫌|太闲|想得美|很忙/.test(text)) {
    return "annoyed";
  }
  if (/笑死|哈哈哈|盆满钵满|麻袋装钱|小赚|请你们喝奶茶|好吃|火锅|呲牙|偷笑|破涕为笑|捂脸/.test(text)) {
    return "laugh";
  }
  if (/我靠|真假的|什么鬼|哇|？{1,}|啊\?/.test(text)) {
    return "surprised";
  }
  if (/睡觉|早点睡|洗澡|眼皮|晚安|树洞/.test(text)) {
    return "idle";
  }
  return "talk";
}

function findMatchedCatchphrase(reply: string, hint: unknown): string | null {
  if (typeof hint === "string") {
    const trimmed = hint.trim();
    if (trimmed && trimmed.length <= 24) return trimmed;
  }
  for (const phrase of personaPack.catchphrases) {
    const core = phrase.replace(/[。！？?]/g, "");
    if (core.length >= 2 && reply.includes(core)) {
      return phrase;
    }
  }
  return null;
}

function applyDeterministicTriggers(
  result: NormalizedReply,
  userMessage: string,
): NormalizedReply {
  let { reply, emotion, blockRiskDelta, moodDelta, quotedCatchphrase } = result;
  const msg = userMessage.trim();

  const calledQianyi = /前姨/.test(msg);
  const pushedBoundary = /私聊|查户口|多少钱|工资|住哪|地址|发照片|真人|连环|艾特|@向前|叫阿姨/.test(msg);
  const softened =
    /奶茶|霸王茶姬|喜茶|瑞幸|请客|发大财|发财|盆满钵满|暴富|前姐|抱歉|对不起|我错了|别生气|消消气/.test(
      msg,
    );

  if (calledQianyi) {
    emotion = "annoyed";
    blockRiskDelta = Math.max(blockRiskDelta, 18);
    moodDelta = Math.min(moodDelta, -10);
    if (/^(嗯哼|嗯|哦|行|好吧|呵呵|哈哈哈*)[。,.、\s]*$/.test(reply)) {
      const picked = deterministicPick(
        personaPack.actionReactions.callQianyi,
        msg,
      );
      reply = normalizePunctuationAndText(picked.text);
      quotedCatchphrase = findMatchedCatchphrase(reply, null);
    }
  } else if (pushedBoundary && !softened) {
    blockRiskDelta = Math.max(blockRiskDelta, 8);
    if (moodDelta > 0) moodDelta = -4;
    if (emotion === "idle" || emotion === "talk") {
      emotion = "annoyed";
    }
  } else if (softened) {
    blockRiskDelta = Math.min(blockRiskDelta, -6);
    moodDelta = Math.max(moodDelta, 6);
    if (emotion === "annoyed" && /奶茶|发大财|发财|前姐|对不起|我错了/.test(msg)) {
      emotion = /奶茶|发大财|发财/.test(msg) ? "laugh" : "talk";
    }
  }

  if (/请[你您].*奶茶|喝杯奶茶/.test(msg) && reply.includes("请你们喝奶茶")) {
    const picked = deterministicPick(personaPack.actionReactions.milktea, msg);
    reply = normalizePunctuationAndText(picked.text);
    emotion = picked.emotion;
    quotedCatchphrase = findMatchedCatchphrase(reply, null);
  }

  return {
    reply,
    emotion,
    blockRiskDelta: Math.round(clamp(blockRiskDelta, -30, 45)),
    moodDelta: Math.round(clamp(moodDelta, -30, 30)),
    quotedCatchphrase,
  };
}

export function postProcessReply(
  rawOutput: string | Record<string, unknown>,
  userMessage: string,
  _mood: number,
  _blockRisk: number,
): NormalizedReply {
  let parsed: Record<string, unknown> | null = null;
  let plainCandidate = "";

  if (typeof rawOutput === "string") {
    parsed = extractJsonObject(rawOutput);
    plainCandidate = stripThinkBlocks(rawOutput);
  } else if (rawOutput && typeof rawOutput === "object") {
    parsed = rawOutput;
  }

  let replyText = "";
  let emotion: Emotion = "talk";
  let blockRiskDelta = 0;
  let moodDelta = 0;
  let catchphraseHint: unknown = null;

  if (parsed && typeof parsed.reply === "string" && parsed.reply.trim()) {
    replyText = normalizePunctuationAndText(parsed.reply);
    if (typeof parsed.emotion === "string" && VALID_EMOTIONS.has(parsed.emotion as Emotion)) {
      emotion = parsed.emotion as Emotion;
    } else {
      emotion = inferEmotionFromText(replyText);
    }
    blockRiskDelta =
      typeof parsed.blockRiskDelta === "number" ? parsed.blockRiskDelta : 0;
    moodDelta = typeof parsed.moodDelta === "number" ? parsed.moodDelta : 0;
    catchphraseHint = parsed.quotedCatchphrase;
  } else {
    replyText = normalizePunctuationAndText(plainCandidate);
    emotion = inferEmotionFromText(replyText);
  }

  if (!replyText) {
    return buildLocalFallbackReply(userMessage, _mood, _blockRisk);
  }

  const normalized: NormalizedReply = {
    reply: replyText,
    emotion,
    blockRiskDelta: Math.round(clamp(blockRiskDelta, -30, 45)),
    moodDelta: Math.round(clamp(moodDelta, -30, 30)),
    quotedCatchphrase: findMatchedCatchphrase(replyText, catchphraseHint),
  };

  return applyDeterministicTriggers(normalized, userMessage);
}

function deterministicPick<T>(items: T[], seedText: string): T {
  let hash = 0;
  for (let i = 0; i < seedText.length; i++) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return items[hash % items.length];
}

export function buildLocalFallbackReply(
  userMessage: string,
  mood: number,
  blockRisk: number,
): NormalizedReply {
  const msg = userMessage.trim();

  if (/前姨/.test(msg)) {
    const picked = deterministicPick(personaPack.actionReactions.callQianyi, `${msg}:${blockRisk}`);
    return applyDeterministicTriggers(
      {
        reply: normalizePunctuationAndText(picked.text),
        emotion: picked.emotion,
        blockRiskDelta: picked.blockRiskDelta,
        moodDelta: picked.moodDelta,
        quotedCatchphrase: findMatchedCatchphrase(picked.text, null),
      },
      msg,
    );
  }

  if (/奶茶|霸王茶姬|请喝|请我喝/.test(msg)) {
    const picked = deterministicPick(personaPack.actionReactions.milktea, `${msg}:${mood}`);
    return applyDeterministicTriggers(
      {
        reply: normalizePunctuationAndText(picked.text),
        emotion: picked.emotion,
        blockRiskDelta: picked.blockRiskDelta,
        moodDelta: picked.moodDelta,
        quotedCatchphrase: findMatchedCatchphrase(picked.text, null),
      },
      msg,
    );
  }

  if (/发财|发大财|暴富|小赚|涨停|收米|盆满钵满|股票/.test(msg)) {
    const picked = deterministicPick(personaPack.actionReactions.fortune, `${msg}:${mood}`);
    return applyDeterministicTriggers(
      {
        reply: normalizePunctuationAndText(picked.text),
        emotion: picked.emotion,
        blockRiskDelta: picked.blockRiskDelta,
        moodDelta: picked.moodDelta,
        quotedCatchphrase: findMatchedCatchphrase(picked.text, null),
      },
      msg,
    );
  }

  if (/肯德基|v我50|V我50|转50/.test(msg)) {
    return applyDeterministicTriggers(
      {
        reply: "别吧。我不忍心看你吃肯德基。",
        emotion: "laugh",
        blockRiskDelta: 2,
        moodDelta: 4,
        quotedCatchphrase: "别吧。我不忍心看你吃肯德基。",
      },
      msg,
    );
  }

  const { quotes } = retrieveRelevantQuotes(msg, 3);
  const topQuote = quotes[0];
  const lower = msg.toLowerCase();
  const quoteHasKeywordHit =
    topQuote &&
    topQuote.keywords.some((kw) => lower.includes(kw.toLowerCase()));

  if (!quoteHasKeywordHit) {
    const { pairs, lines } = retrieveCorpusContext(msg, { maxLines: 1, maxPairs: 1 });
    if (pairs[0]) {
      const p = pairs[0];
      return applyDeterministicTriggers(
        {
          reply: normalizePunctuationAndText(p.a),
          emotion: p.e,
          blockRiskDelta: p.e === "annoyed" ? 8 : p.e === "laugh" ? -2 : 0,
          moodDelta: p.e === "annoyed" ? -4 : p.e === "laugh" ? 5 : 1,
          quotedCatchphrase: findMatchedCatchphrase(p.a, null),
        },
        msg,
      );
    }
    if (lines[0]) {
      const l = lines[0];
      return applyDeterministicTriggers(
        {
          reply: normalizePunctuationAndText(l.t),
          emotion: l.e,
          blockRiskDelta: l.e === "annoyed" ? 8 : l.e === "laugh" ? -2 : 0,
          moodDelta: l.e === "annoyed" ? -4 : l.e === "laugh" ? 5 : 1,
          quotedCatchphrase: findMatchedCatchphrase(l.t, null),
        },
        msg,
      );
    }
  }

  const chosen = topQuote ?? deterministicPick(personaPack.iconicQuotes, `${msg}:${mood}`);
  return applyDeterministicTriggers(
    {
      reply: normalizePunctuationAndText(chosen.text),
      emotion: chosen.emotion,
      blockRiskDelta: chosen.emotion === "annoyed" ? 8 : chosen.emotion === "laugh" ? -2 : 0,
      moodDelta: chosen.emotion === "annoyed" ? -4 : chosen.emotion === "laugh" ? 5 : 1,
      quotedCatchphrase: findMatchedCatchphrase(chosen.text, chosen.text),
    },
    msg,
  );
}

export function extractModelText(output: unknown): string | Record<string, unknown> | null {
  if (typeof output === "string") return output;
  if (!output || typeof output !== "object") return null;

  const obj = output as Record<string, unknown>;
  // OpenAI-compatible shape
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === "string") return msg.content;
    if (typeof first?.text === "string") return first.text;
  }
  // Workers AI direct response string or parsed JSON object
  if (typeof obj.response === "string") return obj.response;
  if (obj.response && typeof obj.response === "object" && !Array.isArray(obj.response)) {
    return obj.response as Record<string, unknown>;
  }
  // Already structured JSON object
  if (typeof obj.reply === "string") {
    return obj;
  }
  return null;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint8(input: string): Uint8Array | null {
  const cleaned = input.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!cleaned) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(cleaned)) return null;
  try {
    const binary = atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}
