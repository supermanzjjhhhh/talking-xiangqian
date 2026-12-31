// 前端会话标识、突发节流、Retry-After 解析与语音来源映射辅助

import type { TtsState } from "./audio";

const SESSION_STORAGE_KEY = "talking-xiangqian:session-id";
let memorySessionId: string | null = null;

function generateSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `xq_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  }
  return `xq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** 获取或生成当前浏览器会话的轻量标识（用于服务端会话维度限流） */
export function getClientSessionId(): string {
  if (memorySessionId) return memorySessionId;
  if (typeof window !== "undefined") {
    try {
      const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY)?.trim();
      if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
        memorySessionId = existing;
        return existing;
      }
      const created = generateSessionId();
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, created);
      memorySessionId = created;
      return created;
    } catch {
      // 隐私模式或禁用 storage 时降级为内存会话 ID
    }
  }
  memorySessionId = generateSessionId();
  return memorySessionId;
}

/** 解析 HTTP Retry-After 响应头（支持秒数与 HTTP-date），非法时返回默认值 */
export function parseRetryAfterSec(
  headerValue: string | null | undefined,
  bodyRetryAfterSec?: unknown,
  fallbackSec = 5,
): number {
  if (typeof headerValue === "string" && headerValue.trim()) {
    const asNumber = Number(headerValue.trim());
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return Math.max(1, Math.ceil(asNumber));
    }
    const parsedDate = Date.parse(headerValue);
    if (Number.isFinite(parsedDate)) {
      const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
      if (diffSec > 0) return diffSec;
    }
  }
  if (typeof bodyRetryAfterSec === "number" && Number.isFinite(bodyRetryAfterSec) && bodyRetryAfterSec > 0) {
    return Math.max(1, Math.ceil(bodyRetryAfterSec));
  }
  return fallbackSec;
}

/** 轻量滑动窗口节流器（支持服务端 429 冷却期协同） */
export class BurstThrottle {
  private timestamps: number[] = [];
  private cooldownUntil = 0;

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  /** 记录来自服务端的 429 冷却截止时间 */
  setCooldown(retryAfterSec: number, now = Date.now()): void {
    const until = now + Math.max(1, Math.ceil(retryAfterSec)) * 1000;
    if (until > this.cooldownUntil) {
      this.cooldownUntil = until;
    }
  }

  /** 检查当前是否处于冷却或超窗状态；若允许则记录本次时间戳 */
  tryAcquire(now = Date.now()): { allowed: true } | { allowed: false; retryAfterSec: number; reason: "server_cooldown" | "local_throttle" } {
    if (now < this.cooldownUntil) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((this.cooldownUntil - now) / 1000)),
        reason: "server_cooldown",
      };
    }

    const cutoff = now - this.windowMs;
    this.timestamps = this.timestamps.filter((t) => t > cutoff);

    if (this.timestamps.length >= this.maxRequests) {
      const oldest = this.timestamps[0];
      const retryAfterMs = Math.max(1000, oldest + this.windowMs - now);
      return {
        allowed: false,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
        reason: "local_throttle",
      };
    }

    this.timestamps.push(now);
    return { allowed: true };
  }

  /** 仅清空本地突发窗口记录（保留服务端 429 冷却期） */
  clearBurst(): void {
    this.timestamps = [];
  }

  /** 重置全部状态（含冷却期，供测试使用） */
  reset(): void {
    this.timestamps = [];
    this.cooldownUntil = 0;
  }
}

export type VoiceSourceKind = "precloned" | "live-clone" | "fallback";

export interface VoiceSourceInfo {
  kind: VoiceSourceKind;
  label: "预克隆真声" | "实时真声" | "兜底音色";
  detail: string;
}

/**
 * 将 AudioEngine.onStateChange(state, engine) 映射为克制清晰的中文语音来源标识：
 * - 预克隆真声：本地预蒸馏音频片段（static-clip）
 * - 实时真声：服务端实时克隆钩子（external-clone-hook / clone）
 * - 兜底音色：Edge 神经语音、浏览器本地语音或降级语音
 */
export function resolveVoiceSource(
  state: TtsState,
  engine?: string,
): VoiceSourceInfo | null {
  if (state === "loading" || state === "silent") {
    return null;
  }

  const normalized = (engine ?? "").trim().toLowerCase();

  if (state === "fallback") {
    return {
      kind: "fallback",
      label: "兜底音色",
      detail: "当前语音来源：兜底音色（已降级浏览器语音）",
    };
  }

  if (normalized === "static-clip") {
    return {
      kind: "precloned",
      label: "预克隆真声",
      detail: "当前语音来源：预克隆真声（本地蒸馏音频）",
    };
  }

  if (normalized === "external-clone-hook" || normalized === "clone" || normalized.includes("clone")) {
    return {
      kind: "live-clone",
      label: "实时真声",
      detail: "当前语音来源：实时真声（云端实时克隆）",
    };
  }

  if (normalized === "browser") {
    return {
      kind: "fallback",
      label: "兜底音色",
      detail: "当前语音来源：兜底音色（浏览器本地语音）",
    };
  }

  return {
    kind: "fallback",
    label: "兜底音色",
    detail: "当前语音来源：兜底音色（云端神经语音）",
  };
}
