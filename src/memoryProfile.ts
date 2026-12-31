import type { Accessories } from "./avatar/types";
import {
  diffCalendarDays,
  getBeijingDateInfo,
  isValidBeijingPeriod,
} from "./beijingTime";
import type {
  BeijingPeriod,
  IconicQuote,
  InteractionStats,
  UiMessage,
  UserProfile,
  UserProfileSummary,
} from "./types";
import { normalizeForFuzzyKey } from "./voiceMatch";

export const STORAGE_KEY = "talking-xiangqian:v2";
export const LEGACY_STORAGE_KEY = "talking-xiangqian:v1";

export interface PersistedState {
  version: 2;
  mood: number;
  blockRisk: number;
  messages: UiMessage[];
  muted: boolean;
  voiceURI: string;
  tomMode: boolean;
  drawerCollapsed: boolean;
  lastRejectedMsg: string;
  accessories: Accessories;
  profile: UserProfile;
  stats: InteractionStats;
}

export interface LoadStateResult {
  state: PersistedState;
  migratedFromV1: boolean;
  isCrossPeriodRevisit: boolean;
  previousPeriod: BeijingPeriod | null;
  previousDate: string | null;
}

export interface ImpressionSummary {
  tags: string[];
  comment: string;
  unlockedCount: number;
  totalQuotes: number;
  percent: number;
}

function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeLoadedMessages(raw: unknown): UiMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-40).map((item) => {
    const msg = item as UiMessage;
    if (msg && msg.role === "user" && msg.status === "sending") {
      return { ...msg, status: "failed" };
    }
    return msg;
  });
}

export function createDefaultProfile(now: Date = new Date()): UserProfile {
  const info = getBeijingDateInfo(now);
  return {
    firstVisitAt: now.getTime(),
    lastVisitDate: info.dateStr,
    lastVisitPeriod: info.period,
    streakDays: 1,
    totalVisitDays: 1,
    blockedCount: 0,
    milkteaCount: 0,
    unlockedQuoteIds: [],
  };
}

function normalizeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

export function createDefaultStats(): InteractionStats {
  return {
    blockCount: 0,
    milkTeaCount: 0,
    fortuneCount: 0,
    quoteCount: 0,
    totalInteractions: 0,
  };
}

export function normalizeStats(raw: unknown): InteractionStats {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<InteractionStats>;
  return {
    blockCount: normalizeCount(s.blockCount),
    milkTeaCount: normalizeCount(s.milkTeaCount),
    fortuneCount: normalizeCount(s.fortuneCount),
    quoteCount: normalizeCount(s.quoteCount),
    totalInteractions: normalizeCount(s.totalInteractions),
  };
}

export function createDefaultState(now: Date = new Date()): PersistedState {
  return {
    version: 2,
    mood: 65,
    blockRisk: 15,
    messages: [],
    muted: false,
    voiceURI: "auto",
    tomMode: false,
    drawerCollapsed: false,
    lastRejectedMsg: "前姨在干嘛呢？",
    accessories: { hat: true, glasses: true, bag: true },
    profile: createDefaultProfile(now),
    stats: createDefaultStats(),
  };
}

export function sanitizeProfile(
  raw: unknown,
  now: Date = new Date(),
  validQuoteIds?: ReadonlySet<string>,
): UserProfile {
  const fallback = createDefaultProfile(now);
  if (!raw || typeof raw !== "object") return fallback;
  const rec = raw as Record<string, unknown>;

  const firstVisitAt =
    typeof rec.firstVisitAt === "number" && Number.isFinite(rec.firstVisitAt) && rec.firstVisitAt > 0
      ? Math.round(rec.firstVisitAt)
      : fallback.firstVisitAt;

  const lastVisitDate =
    typeof rec.lastVisitDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec.lastVisitDate)
      ? rec.lastVisitDate
      : "";

  const lastVisitPeriod: BeijingPeriod = isValidBeijingPeriod(rec.lastVisitPeriod)
    ? rec.lastVisitPeriod
    : fallback.lastVisitPeriod;

  const streakDays =
    typeof rec.streakDays === "number" ? clampInt(rec.streakDays, 1, 3650) : 1;
  const totalVisitDays =
    typeof rec.totalVisitDays === "number"
      ? clampInt(Math.max(rec.totalVisitDays, streakDays), 1, 3650)
      : streakDays;
  const blockedCount =
    typeof rec.blockedCount === "number" ? clampInt(rec.blockedCount, 0, 9999) : 0;
  const milkteaCount =
    typeof rec.milkteaCount === "number" ? clampInt(rec.milkteaCount, 0, 9999) : 0;

  const unlockedSet = new Set<string>();
  if (Array.isArray(rec.unlockedQuoteIds)) {
    for (const id of rec.unlockedQuoteIds) {
      if (typeof id !== "string" || !id.trim()) continue;
      const trimmed = id.trim();
      if (validQuoteIds && !validQuoteIds.has(trimmed)) continue;
      unlockedSet.add(trimmed);
    }
  }

  return {
    firstVisitAt,
    lastVisitDate: lastVisitDate || fallback.lastVisitDate,
    lastVisitPeriod,
    streakDays,
    totalVisitDays,
    blockedCount,
    milkteaCount,
    unlockedQuoteIds: Array.from(unlockedSet),
  };
}

function hydrateBaseState(
  parsed: Partial<PersistedState>,
  now: Date,
  validQuoteIds?: ReadonlySet<string>,
): PersistedState {
  const profile = sanitizeProfile(parsed.profile, now, validQuoteIds);
  const rawStats = normalizeStats(parsed.stats);
  const stats: InteractionStats = {
    ...rawStats,
    blockCount: Math.max(rawStats.blockCount, profile.blockedCount),
    milkTeaCount: Math.max(rawStats.milkTeaCount, profile.milkteaCount),
    quoteCount: Math.max(rawStats.quoteCount, profile.unlockedQuoteIds.length),
  };

  return {
    version: 2,
    mood: typeof parsed.mood === "number" ? clampInt(parsed.mood, 0, 100) : 65,
    blockRisk: typeof parsed.blockRisk === "number" ? clampInt(parsed.blockRisk, 0, 100) : 15,
    messages: normalizeLoadedMessages(parsed.messages),
    muted: Boolean(parsed.muted),
    voiceURI: typeof parsed.voiceURI === "string" ? parsed.voiceURI : "",
    tomMode: Boolean(parsed.tomMode),
    drawerCollapsed: Boolean(parsed.drawerCollapsed),
    lastRejectedMsg:
      typeof parsed.lastRejectedMsg === "string" && parsed.lastRejectedMsg
        ? parsed.lastRejectedMsg
        : "前姨在干嘛呢？",
    accessories: {
      hat: parsed.accessories?.hat !== false,
      glasses: parsed.accessories?.glasses !== false,
      bag: parsed.accessories?.bag !== false,
    },
    profile,
    stats,
  };
}

/**
 * 读取并自动迁移持久化状态（优先读取 v2，缺失或损坏时回退读取 v1 并平滑迁移至 v2）。
 * 同时更新北京时间维度下的连续来访天数与跨时段回访标记。
 */
export function loadAndMigrateState(
  storage: Pick<Storage, "getItem" | "setItem">,
  now: Date = new Date(),
  validQuoteIds?: ReadonlySet<string>,
): LoadStateResult {
  const todayInfo = getBeijingDateInfo(now);
  let parsed: Partial<PersistedState> | null = null;
  let migratedFromV1 = false;
  let hasSavedProfile = false;

  try {
    const rawV2 = storage.getItem(STORAGE_KEY);
    if (rawV2) {
      const candidate = JSON.parse(rawV2) as Partial<PersistedState>;
      if (candidate && typeof candidate === "object") {
        parsed = candidate;
        hasSavedProfile = Boolean(candidate.profile && typeof candidate.profile === "object");
      }
    }
  } catch {
    parsed = null;
  }

  if (!parsed) {
    try {
      const rawV1 = storage.getItem(LEGACY_STORAGE_KEY);
      if (rawV1) {
        const candidate = JSON.parse(rawV1) as Partial<PersistedState>;
        if (candidate && typeof candidate === "object") {
          parsed = candidate;
          migratedFromV1 = true;
          hasSavedProfile = false;
        }
      }
    } catch {
      parsed = null;
    }
  }

  if (!parsed) {
    return {
      state: createDefaultState(now),
      migratedFromV1: false,
      isCrossPeriodRevisit: false,
      previousPeriod: null,
      previousDate: null,
    };
  }

  const state = hydrateBaseState(parsed, now, validQuoteIds);
  if (!hasSavedProfile) {
    state.profile.blockedCount = clampInt(
      Math.max(state.profile.blockedCount, state.stats.blockCount),
      0,
      9999,
    );
    state.profile.milkteaCount = clampInt(
      Math.max(state.profile.milkteaCount, state.stats.milkTeaCount),
      0,
      9999,
    );
  }
  const previousDate = hasSavedProfile ? state.profile.lastVisitDate : null;
  const previousPeriod = hasSavedProfile ? state.profile.lastVisitPeriod : null;

  if (hasSavedProfile && previousDate) {
    const dayDiff = diffCalendarDays(previousDate, todayInfo.dateStr);
    if (dayDiff === 1) {
      state.profile.streakDays = clampInt(state.profile.streakDays + 1, 1, 3650);
      state.profile.totalVisitDays = clampInt(state.profile.totalVisitDays + 1, 1, 3650);
    } else if (dayDiff !== null && dayDiff > 1) {
      state.profile.streakDays = 1;
      state.profile.totalVisitDays = clampInt(state.profile.totalVisitDays + 1, 1, 3650);
    }
  }

  const isCrossPeriodRevisit =
    hasSavedProfile &&
    state.messages.length > 0 &&
    (previousDate !== todayInfo.dateStr || previousPeriod !== todayInfo.period);

  state.profile.lastVisitDate = todayInfo.dateStr;
  state.profile.lastVisitPeriod = todayInfo.period;

  if (migratedFromV1) {
    savePersistedState(storage, state);
  }

  return {
    state,
    migratedFromV1,
    isCrossPeriodRevisit,
    previousPeriod,
    previousDate,
  };
}

export function savePersistedState(
  storage: Pick<Storage, "setItem">,
  state: PersistedState,
): void {
  try {
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...state,
        version: 2,
        messages: state.messages.slice(-40),
      }),
    );
  } catch {
    // 忽略隐私模式或存储配额异常
  }
}

export function unlockQuoteInProfile(profile: UserProfile, quoteId: string): boolean {
  const trimmed = quoteId.trim();
  if (!trimmed) return false;
  if (profile.unlockedQuoteIds.includes(trimmed)) return false;
  profile.unlockedQuoteIds.push(trimmed);
  return true;
}

/**
 * 判断一段台词或命中的口头禅是否对应某条 IconicQuote，用于对话自动点亮图鉴。
 */
export function findMatchingQuoteId(
  replyText: string,
  quotes: readonly IconicQuote[],
  catchphraseHint?: string | null,
): string | null {
  const normReply = normalizeForFuzzyKey(replyText);
  const normHint = catchphraseHint ? normalizeForFuzzyKey(catchphraseHint) : "";
  if (!normReply && !normHint) return null;

  for (const quote of quotes) {
    const normQuote = normalizeForFuzzyKey(quote.text);
    if (!normQuote) continue;
    if (normReply === normQuote || (normHint && normHint === normQuote)) {
      return quote.id;
    }
  }

  for (const quote of quotes) {
    const normQuote = normalizeForFuzzyKey(quote.text);
    if (normQuote.length >= 4 && normReply.includes(normQuote)) {
      return quote.id;
    }
  }

  return null;
}

export function buildUserProfileSummary(profile: UserProfile): UserProfileSummary {
  return {
    streakDays: clampInt(profile.streakDays, 0, 3650),
    blockedCount: clampInt(profile.blockedCount, 0, 999),
    milkteaCount: clampInt(profile.milkteaCount, 0, 999),
    unlockedQuotesCount: clampInt(profile.unlockedQuoteIds.length, 0, 999),
  };
}

/**
 * 根据长期互动档案与当前时段，生成向前的毒舌印象标签与短句评语（遵循冷句号风格）。
 */
export function getImpressionSummary(
  profile: UserProfile,
  currentPeriod: BeijingPeriod,
  totalQuotes: number,
): ImpressionSummary {
  const unlockedCount = profile.unlockedQuoteIds.length;
  const safeTotal = Math.max(1, totalQuotes);
  const percent = clampInt((unlockedCount / safeTotal) * 100, 0, 100);
  const tags: string[] = [];

  if (profile.milkteaCount >= 3) {
    tags.push("奶茶大户");
  } else if (profile.milkteaCount >= 1) {
    tags.push("懂事群友");
  }

  if (profile.blockedCount >= 3) {
    tags.push("拉黑常客");
  } else if (profile.blockedCount >= 1) {
    tags.push("红牌体验官");
  }

  if (currentPeriod === "late_night") {
    tags.push("深夜熬夜搭子");
  } else if (currentPeriod === "trading") {
    tags.push("盘中摸鱼党");
  }

  if (profile.streakDays >= 3) {
    tags.push(`连续打卡 ${profile.streakDays} 天`);
  }

  if (unlockedCount >= safeTotal) {
    tags.push("满级语录考据党");
  } else if (unlockedCount >= 12) {
    tags.push("名场面收藏家");
  }

  if (tags.length === 0) {
    tags.push("刚混熟的新群友");
  }

  let comment: string;
  if (profile.blockedCount >= 3 && profile.milkteaCount >= 3) {
    comment = "嘴上老踩红线，好在递奶茶还算痛快。";
  } else if (profile.blockedCount >= 3) {
    comment = "拉黑列表的常驻嘉宾，你自己心里没数吗。";
  } else if (profile.milkteaCount >= 5) {
    comment = "冲着这么多杯奶茶的份上，今天先不拉黑你。";
  } else if (unlockedCount >= safeTotal) {
    comment = "我说过的话全被你翻完了，你就是太闲。";
  } else if (profile.streakDays >= 3) {
    comment = `连着 ${profile.streakDays} 天来报到，比盯盘还勤快。`;
  } else if (currentPeriod === "late_night") {
    comment = "半夜还不睡跑来找我聊，早点洗澡睡觉了。";
  } else if (profile.blockedCount >= 1) {
    comment = "已经被我亮过红牌了，下次少喊前姨。";
  } else if (profile.milkteaCount >= 1) {
    comment = "还算识相，知道拿奶茶打点。";
  } else {
    comment = "刚来晃悠没多久，有话快说，别乱艾特我。";
  }

  return {
    tags: tags.slice(0, 4),
    comment,
    unlockedCount,
    totalQuotes,
    percent,
  };
}
