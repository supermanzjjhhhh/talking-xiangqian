import rawSeasonalConfig from "./data/seasonal_packs.json";
import type {
  ReactionItem,
  SeasonalFxKey,
  SeasonalPack,
  SeasonalPacksConfig,
} from "./types";
import { normalizeForFuzzyKey } from "./voiceMatch";

export const SHANGHAI_TIMEZONE = "Asia/Shanghai";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const shanghaiDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: SHANGHAI_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const seasonalPacksConfig = rawSeasonalConfig as unknown as SeasonalPacksConfig;
export const SEASONAL_PACKS: SeasonalPack[] = seasonalPacksConfig.packs;

/**
 * 校验字符串是否为合法的 YYYY-MM-DD 公历日期。
 */
export function isValidIsoDate(value: unknown): boolean {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * 将 Date 对象格式化为 Asia/Shanghai 时区下的 YYYY-MM-DD 日期字符串。
 */
export function formatShanghaiDate(date: Date = new Date()): string {
  return shanghaiDateFormatter.format(date);
}

/**
 * 从 URL 查询字符串或日期字面量中解析合法的测试日期覆盖参数（seasonalDate）。
 */
export function parseSeasonalDateOverride(searchOrDate?: string | null): string | null {
  if (!searchOrDate) return null;
  const trimmed = searchOrDate.trim();
  if (!trimmed) return null;
  if (isValidIsoDate(trimmed)) {
    return trimmed;
  }
  const query = trimmed.startsWith("?") ? trimmed.slice(1) : trimmed;
  const params = new URLSearchParams(query);
  const raw = params.get("seasonalDate") ?? params.get("date");
  if (!raw) return null;
  const candidate = raw.trim();
  return isValidIsoDate(candidate) ? candidate : null;
}

export interface ResolveSeasonalPackOptions {
  now?: Date;
  overrideDate?: string | null;
  packs?: SeasonalPack[];
}

/**
 * 按 Asia/Shanghai 日期闭区间匹配当前活跃的节庆彩蛋包，多包重叠时按 priority 降序返回最高优先级。
 */
export function resolveActiveSeasonalPack(
  options: ResolveSeasonalPackOptions = {},
): SeasonalPack | null {
  const packs = options.packs ?? SEASONAL_PACKS;
  if (packs.length === 0) return null;

  const dateStr =
    typeof options.overrideDate === "string" && isValidIsoDate(options.overrideDate)
      ? options.overrideDate
      : formatShanghaiDate(options.now ?? new Date());

  const matched = packs.filter(
    (pack) =>
      isValidIsoDate(pack.startDate) &&
      isValidIsoDate(pack.endDate) &&
      pack.startDate <= dateStr &&
      dateStr <= pack.endDate,
  );

  if (matched.length === 0) return null;

  matched.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.startDate.localeCompare(a.startDate);
  });

  return matched[0] ?? null;
}

/**
 * 将活跃节庆快捷词置顶，并与常规提示词按规范化文本去重合并。
 */
export function mergeStarterPrompts(
  basePrompts: string[],
  pack: SeasonalPack | null,
): string[] {
  if (!pack || pack.starterPrompts.length === 0) {
    return [...basePrompts];
  }
  const seen = new Set<string>();
  const merged: string[] = [];

  for (const prompt of [...pack.starterPrompts, ...basePrompts]) {
    const trimmed = prompt.trim();
    if (!trimmed) continue;
    const key = normalizeForFuzzyKey(trimmed) || trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(trimmed);
  }
  return merged;
}

export interface SeasonalMatchResult {
  key: string;
  reactions: ReactionItem[];
  fx?: SeasonalFxKey;
  meta?: string;
}

/**
 * 在活跃节庆彩蛋包内匹配快捷词或关键词秒回规则。
 */
export function matchSeasonalReply(
  message: string,
  pack: SeasonalPack | null,
): SeasonalMatchResult | null {
  if (!pack) return null;
  const trimmed = message.trim();
  if (!trimmed) return null;

  const fuzzyTarget = normalizeForFuzzyKey(trimmed);

  // 1. 优先精确/模糊匹配节庆快捷词
  if (pack.starterReactions && fuzzyTarget) {
    for (const [starterKey, entry] of Object.entries(pack.starterReactions)) {
      if (
        entry.reactions.length > 0 &&
        normalizeForFuzzyKey(starterKey) === fuzzyTarget
      ) {
        return {
          key: `seasonal:${pack.id}:starter:${starterKey}`,
          reactions: entry.reactions,
          fx: entry.fx,
          meta: entry.meta,
        };
      }
    }
  }

  // 2. 匹配节庆关键词本地秒回规则
  const lower = trimmed.toLowerCase();
  for (const rule of pack.keywordRules) {
    if (rule.reactions.length === 0) continue;
    const hit = rule.keywords.some((kw) => {
      const normalizedKw = kw.trim().toLowerCase();
      return normalizedKw.length > 0 && lower.includes(normalizedKw);
    });
    if (hit) {
      return {
        key: `seasonal:${pack.id}:rule:${rule.id}`,
        reactions: rule.reactions,
        fx: rule.fx,
        meta: rule.meta,
      };
    }
  }

  return null;
}

/**
 * 获取当前生效的空会话开场白（窗口外回退默认开场白）。
 */
export function getEffectiveGreeting(
  defaultGreeting: string,
  pack: SeasonalPack | null,
  picker?: (items: string[]) => string,
): string {
  if (!pack || pack.greetings.length === 0) {
    return defaultGreeting;
  }
  return picker ? picker(pack.greetings) : pack.greetings[0];
}

/**
 * 获取当前生效的拉黑彩蛋文案池（窗口外回退默认配置）。
 */
export function getEffectiveBlockEggMessages(
  baseMessages: string[],
  pack: SeasonalPack | null,
): string[] {
  if (!pack || pack.blockEggMessages.length === 0) {
    return baseMessages;
  }
  return pack.blockEggMessages;
}
