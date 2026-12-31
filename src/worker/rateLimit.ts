// Cloudflare Workers 兼容的轻量内存滑动窗口限流器（IP + 会话双维度）

export type RateLimitRoute = "chat" | "stt" | "tts";

export interface RateLimitRule {
  /** 统计时间窗口（毫秒） */
  windowMs: number;
  /** 单会话（或无会话标识时的单 IP）在窗口内的最大请求数 */
  maxRequests: number;
  /** 携带会话标识时，同 IP 共享出口的窗口最大请求数（防轮换会话绕过） */
  ipMaxRequests: number;
  /** 触发限流时返回给用户的简体中文提示 */
  message: string;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  resetAtSec: number;
  dimension: "ip" | "session";
}

export const RATE_LIMIT_RULES: Record<RateLimitRoute, RateLimitRule> = {
  chat: {
    windowMs: 60_000,
    maxRequests: 20,
    ipMaxRequests: 40,
    message: "你发得太快啦，先歇几秒再聊。",
  },
  stt: {
    windowMs: 60_000,
    maxRequests: 8,
    ipMaxRequests: 16,
    message: "语音识别请求太频繁，稍等几秒再试。",
  },
  tts: {
    windowMs: 60_000,
    maxRequests: 12,
    ipMaxRequests: 24,
    message: "语音合成太频繁，先歇几秒再播。",
  },
};

const MAX_TRACKED_KEYS = 2000;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;

const buckets = new Map<string, number[]>();

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;

  const xff = request.headers.get("X-Forwarded-For");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = request.headers.get("X-Real-IP")?.trim();
  if (realIp) return realIp;

  return "anonymous";
}

export function extractSessionId(request: Request): string | null {
  const raw = request.headers.get("X-Session-Id")?.trim();
  if (!raw || !SESSION_ID_PATTERN.test(raw)) {
    return null;
  }
  return raw;
}

function pruneExpiredTimestamps(timestamps: number[], cutoff: number): number[] {
  if (timestamps.length === 0 || timestamps[0] > cutoff) {
    return timestamps;
  }
  let idx = 0;
  while (idx < timestamps.length && timestamps[idx] <= cutoff) {
    idx += 1;
  }
  return idx === timestamps.length ? [] : timestamps.slice(idx);
}

function enforceMapCapacity(now: number, maxWindowMs: number): void {
  if (buckets.size < MAX_TRACKED_KEYS) return;

  const cutoff = now - maxWindowMs;
  for (const [key, list] of buckets) {
    const active = pruneExpiredTimestamps(list, cutoff);
    if (active.length === 0) {
      buckets.delete(key);
    } else if (active.length !== list.length) {
      buckets.set(key, active);
    }
  }

  while (buckets.size >= MAX_TRACKED_KEYS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) break;
    buckets.delete(oldestKey);
  }
}

function inspectBucket(
  key: string,
  limit: number,
  windowMs: number,
  now: number,
): { active: number[]; allowed: boolean; retryAfterSec: number; resetAtSec: number } {
  const cutoff = now - windowMs;
  const existing = buckets.get(key) ?? [];
  const active = pruneExpiredTimestamps(existing, cutoff);

  if (active.length === 0) {
    buckets.delete(key);
  } else if (active.length !== existing.length) {
    buckets.set(key, active);
  }

  if (active.length >= limit) {
    const oldest = active[0];
    const retryAfterMs = Math.max(1000, oldest + windowMs - now);
    const retryAfterSec = Math.ceil(retryAfterMs / 1000);
    return {
      active,
      allowed: false,
      retryAfterSec,
      resetAtSec: Math.ceil((oldest + windowMs) / 1000),
    };
  }

  const resetMs = active.length > 0 ? active[0] + windowMs : now + windowMs;
  return {
    active,
    allowed: true,
    retryAfterSec: 0,
    resetAtSec: Math.ceil(resetMs / 1000),
  };
}

function recordHit(key: string, active: number[], now: number, windowMs: number): void {
  if (!buckets.has(key)) {
    enforceMapCapacity(now, windowMs);
  }
  active.push(now);
  // 刷新 Map 插入顺序，实现近似 LRU 淘汰
  buckets.delete(key);
  buckets.set(key, active);
}

/**
 * 检查并记录一次 API 请求的限流配额。
 * - 若携带合法 X-Session-Id：同时校验会话配额（maxRequests）与 IP 聚合配额（ipMaxRequests）。
 * - 若未携带 X-Session-Id：按单 IP 配额（maxRequests）校验。
 */
export function checkRateLimit(
  route: RateLimitRoute,
  request: Request,
  now = Date.now(),
): RateLimitResult {
  const rule = RATE_LIMIT_RULES[route];
  const ip = extractClientIp(request);
  const sessionId = extractSessionId(request);

  const ipKey = `${route}:ip:${ip}`;
  const ipLimit = sessionId ? rule.ipMaxRequests : rule.maxRequests;
  const ipCheck = inspectBucket(ipKey, ipLimit, rule.windowMs, now);

  if (!sessionId) {
    if (!ipCheck.allowed) {
      return {
        allowed: false,
        limit: ipLimit,
        remaining: 0,
        retryAfterSec: ipCheck.retryAfterSec,
        resetAtSec: ipCheck.resetAtSec,
        dimension: "ip",
      };
    }
    recordHit(ipKey, ipCheck.active, now, rule.windowMs);
    return {
      allowed: true,
      limit: ipLimit,
      remaining: Math.max(0, ipLimit - ipCheck.active.length),
      retryAfterSec: 0,
      resetAtSec: ipCheck.resetAtSec,
      dimension: "ip",
    };
  }

  const sessionKey = `${route}:sid:${sessionId}`;
  const sessionCheck = inspectBucket(sessionKey, rule.maxRequests, rule.windowMs, now);

  if (!sessionCheck.allowed) {
    return {
      allowed: false,
      limit: rule.maxRequests,
      remaining: 0,
      retryAfterSec: sessionCheck.retryAfterSec,
      resetAtSec: sessionCheck.resetAtSec,
      dimension: "session",
    };
  }

  if (!ipCheck.allowed) {
    return {
      allowed: false,
      limit: ipLimit,
      remaining: 0,
      retryAfterSec: ipCheck.retryAfterSec,
      resetAtSec: ipCheck.resetAtSec,
      dimension: "ip",
    };
  }

  recordHit(sessionKey, sessionCheck.active, now, rule.windowMs);
  recordHit(ipKey, ipCheck.active, now, rule.windowMs);

  return {
    allowed: true,
    limit: rule.maxRequests,
    remaining: Math.max(0, rule.maxRequests - sessionCheck.active.length),
    retryAfterSec: 0,
    resetAtSec: sessionCheck.resetAtSec,
    dimension: "session",
  };
}

/** 清空内存限流桶（用于单元测试隔离） */
export function resetRateLimiter(): void {
  buckets.clear();
}
