import type { BeijingPeriod, TimeContext } from "./types";

export const BEIJING_TIMEZONE = "Asia/Shanghai";

export const BEIJING_PERIODS: readonly BeijingPeriod[] = [
  "early_morning",
  "trading",
  "lunch",
  "after_hours",
  "late_night",
] as const;

export interface BeijingDateInfo {
  /** 北京时间日期字符串 YYYY-MM-DD */
  dateStr: string;
  /** 北京时间小时 0-23 */
  hour: number;
  /** 北京时间分钟 0-59 */
  minute: number;
  /** 是否周末（周六/周日） */
  isWeekend: boolean;
  /** 所属核心时段 */
  period: BeijingPeriod;
  /** 中文时段展示标签 */
  periodLabel: string;
  /** 北京时间 HH:MM */
  timeText: string;
}

const beijingFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BEIJING_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

export function isValidBeijingPeriod(value: unknown): value is BeijingPeriod {
  return (
    typeof value === "string" &&
    (BEIJING_PERIODS as readonly string[]).includes(value)
  );
}

/**
 * 根据北京时间的小时、分钟和是否周末，划分 5 个核心时段：
 * - 深夜熬夜：23:00-04:59
 * - 清晨醒神：05:00-09:14
 * - 午休干饭：11:30-12:59
 * - 早盘/盘中：工作日 09:15-11:29 与 13:00-14:59（周末休市归入 after_hours）
 * - 收盘后/晚间：15:00-22:59（及周末非午休白天）
 */
export function resolveBeijingPeriod(
  hour: number,
  minute: number,
  isWeekend: boolean,
): BeijingPeriod {
  const totalMinutes = hour * 60 + minute;

  if (totalMinutes >= 23 * 60 || totalMinutes < 5 * 60) {
    return "late_night";
  }
  if (totalMinutes < 9 * 60 + 15) {
    return "early_morning";
  }
  if (totalMinutes >= 11 * 60 + 30 && totalMinutes < 13 * 60) {
    return "lunch";
  }
  const inTradingSession =
    (totalMinutes >= 9 * 60 + 15 && totalMinutes < 11 * 60 + 30) ||
    (totalMinutes >= 13 * 60 && totalMinutes < 15 * 60);
  if (inTradingSession && !isWeekend) {
    return "trading";
  }
  return "after_hours";
}

export function getBeijingPeriodLabel(period: BeijingPeriod, isWeekend: boolean): string {
  switch (period) {
    case "early_morning":
      return isWeekend ? "周末清晨" : "清晨醒神";
    case "trading":
      return "盘中盯盘";
    case "lunch":
      return "午休干饭";
    case "after_hours":
      return isWeekend ? "周末摸鱼" : "收盘摸鱼";
    case "late_night":
      return "深夜熬夜";
  }
}

export function getBeijingDateInfo(date: Date = new Date()): BeijingDateInfo {
  const parts = beijingFormatter.formatToParts(date);
  let year = "1970";
  let month = "01";
  let day = "01";
  let hourStr = "00";
  let minuteStr = "00";
  let weekday = "Mon";

  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hourStr = part.value;
    else if (part.type === "minute") minuteStr = part.value;
    else if (part.type === "weekday") weekday = part.value;
  }

  const rawHour = Number.parseInt(hourStr, 10);
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const rawMinute = Number.parseInt(minuteStr, 10);
  const minute = Number.isFinite(rawMinute) ? Math.max(0, Math.min(59, rawMinute)) : 0;
  const isWeekend = weekday === "Sat" || weekday === "Sun";
  const period = resolveBeijingPeriod(hour, minute, isWeekend);

  return {
    dateStr: `${year}-${month}-${day}`,
    hour,
    minute,
    isWeekend,
    period,
    periodLabel: getBeijingPeriodLabel(period, isWeekend),
    timeText: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

export function getBeijingTimeContext(date: Date = new Date()): TimeContext {
  const info = getBeijingDateInfo(date);
  return {
    beijingPeriod: info.period,
    isWeekend: info.isWeekend,
  };
}

/**
 * 计算两个 YYYY-MM-DD 日期字符串之间的日历天数差（curr - prev）。
 * 若任一字符串格式非法，返回 null。
 */
export function diffCalendarDays(prevDateStr: string, currDateStr: string): number | null {
  const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
  const prevMatch = datePattern.exec(prevDateStr);
  const currMatch = datePattern.exec(currDateStr);
  if (!prevMatch || !currMatch) return null;

  const prevMs = Date.UTC(
    Number(prevMatch[1]),
    Number(prevMatch[2]) - 1,
    Number(prevMatch[3]),
  );
  const currMs = Date.UTC(
    Number(currMatch[1]),
    Number(currMatch[2]) - 1,
    Number(currMatch[3]),
  );
  return Math.round((currMs - prevMs) / 86_400_000);
}
