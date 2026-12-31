// 短句切分与严格单并发 TTS 请求队列（防并发堵死 Oracle 单锁实时语音合成）

import { normalizeForAudioKey } from "./voiceMatch";

const MIN_EFFECTIVE_CHARS = 5;
const COMMA_SPLIT_THRESHOLD = 20;
const MIN_COMMA_SEGMENT_CHARS = 8;

/**
 * 统计有效发音字符数（剔除标点与空白），用于判断片段是否过短。
 */
function countEffectiveChars(text: string): number {
  return text.replace(/[。！？?，,、\s…\.!~～：:；;（）()·\-—"“”'‘’]+/g, "").length;
}

/**
 * 对超长分句按逗号/顿号做二次切分，并尽量保持每段在自然语调长度内。
 */
function splitLongClauseByComma(clause: string): string[] {
  if (countEffectiveChars(clause) <= COMMA_SPLIT_THRESHOLD && clause.length <= COMMA_SPLIT_THRESHOLD) {
    return [clause];
  }

  const rawParts = clause
    .match(/[^，,、]+[，,、]*/g)
    ?.map((part) => part.trim())
    .filter(Boolean);

  if (!rawParts || rawParts.length <= 1) {
    return [clause];
  }

  const packed: string[] = [];
  let current = "";

  for (const part of rawParts) {
    if (!current) {
      current = part;
      continue;
    }

    const currentLen = countEffectiveChars(current);
    const partLen = countEffectiveChars(part);
    const combinedLen = currentLen + partLen;

    // 当前累计片段还不够长，或合并后仍处于紧凑长度范围内时，优先合并以保持语调连贯
    if (currentLen < MIN_COMMA_SEGMENT_CHARS || combinedLen <= COMMA_SPLIT_THRESHOLD - 4) {
      current += part;
    } else {
      packed.push(current);
      current = part;
    }
  }

  if (current) {
    packed.push(current);
  }

  return packed;
}

/**
 * 将自由对话回复切分为自然短句序列：
 * 1. 先按句末标点（。！？；及英文标点、换行）切分并保留标点；
 * 2. 超长分句在逗号（，）处二次切分；
 * 3. 合理合并过短片段，避免切得过碎影响语调。
 */
export function splitTtsChunks(text: string): string[] {
  const clean = normalizeForAudioKey(text);
  if (!clean) return [];

  // 按换行和句末标点切分，保留句末标点在对应片段末尾
  const lines = clean
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const sentenceClauses: string[] = [];
  for (const line of lines) {
    const matches = line.match(/[^。！？；!?;…]+[。！？；!?;…]*/g);
    if (matches && matches.length > 0) {
      for (const item of matches) {
        const trimmed = item.trim();
        if (trimmed) sentenceClauses.push(trimmed);
      }
    } else {
      sentenceClauses.push(line);
    }
  }

  if (sentenceClauses.length === 0) {
    return [clean];
  }

  // 对较长分句在逗号处做进一步切分
  const expanded: string[] = [];
  for (const clause of sentenceClauses) {
    expanded.push(...splitLongClauseByComma(clause));
  }

  if (expanded.length <= 1) {
    return expanded;
  }

  // 合并过短片段（有效字数少于 MIN_EFFECTIVE_CHARS）
  const merged: string[] = [];
  for (let i = 0; i < expanded.length; i++) {
    const piece = expanded[i];
    if (countEffectiveChars(piece) < MIN_EFFECTIVE_CHARS) {
      if (merged.length > 0) {
        merged[merged.length - 1] += piece;
      } else if (i + 1 < expanded.length) {
        expanded[i + 1] = piece + expanded[i + 1];
      } else {
        merged.push(piece);
      }
    } else {
      merged.push(piece);
    }
  }

  // 若首段仍过短且后面有片段，合并到后一段
  if (merged.length >= 2 && countEffectiveChars(merged[0]) < MIN_EFFECTIVE_CHARS) {
    merged[1] = merged[0] + merged[1];
    merged.shift();
  }

  return merged.length > 0 ? merged : [clean];
}

export class TtsQueueAbortError extends Error {
  readonly abortedByCancel = true;

  constructor(message = "tts_aborted") {
    super(message);
    this.name = "TtsQueueAbortError";
  }
}

export function isTtsQueueAbortError(err: unknown): err is TtsQueueAbortError {
  return (
    err instanceof TtsQueueAbortError ||
    (typeof err === "object" &&
      err !== null &&
      "abortedByCancel" in err &&
      (err as { abortedByCancel?: unknown }).abortedByCancel === true)
  );
}

interface QueuedJob<T = unknown> {
  token: number;
  runner: (signal: AbortSignal) => Promise<T>;
  timeoutMs?: number;
  controller: AbortController;
  cancelled: boolean;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

/**
 * 严格单并发（串行）实时 TTS 请求队列：
 * - 同一时刻最多仅允许 1 个在途 `/api/tts` 请求，防止并发堵死 Oracle 单锁合成服务；
 * - 支持按轮次令牌或全量立即中止在途请求并清空待发队列。
 */
export class SerialTtsQueue {
  private activeJob: QueuedJob | null = null;
  private pending: QueuedJob[] = [];

  getInFlightCount(): number {
    return this.activeJob ? 1 : 0;
  }

  getPendingCount(): number {
    return this.pending.length;
  }

  enqueue<T>(
    token: number,
    runner: (signal: AbortSignal) => Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: QueuedJob<T> = {
        token,
        runner,
        timeoutMs: options?.timeoutMs,
        controller: new AbortController(),
        cancelled: false,
        resolve,
        reject,
      };
      this.pending.push(job as QueuedJob);
      this.drain();
    });
  }

  cancelToken(token: number): void {
    const remaining: QueuedJob[] = [];
    for (const job of this.pending) {
      if (job.token === token) {
        job.cancelled = true;
        job.controller.abort();
        job.reject(new TtsQueueAbortError());
      } else {
        remaining.push(job);
      }
    }
    this.pending = remaining;

    if (this.activeJob && this.activeJob.token === token) {
      this.activeJob.cancelled = true;
      this.activeJob.controller.abort();
    }
  }

  cancelAll(): void {
    const queued = this.pending;
    this.pending = [];
    for (const job of queued) {
      job.cancelled = true;
      job.controller.abort();
      job.reject(new TtsQueueAbortError());
    }

    if (this.activeJob) {
      this.activeJob.cancelled = true;
      this.activeJob.controller.abort();
    }
  }

  private drain(): void {
    if (this.activeJob || this.pending.length === 0) return;

    const job = this.pending.shift()!;
    if (job.cancelled) {
      this.drain();
      return;
    }

    this.activeJob = job;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    if (typeof job.timeoutMs === "number" && job.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        job.controller.abort();
      }, job.timeoutMs);
    }

    let runnerPromise: Promise<unknown>;
    try {
      if (job.cancelled || job.controller.signal.aborted) {
        runnerPromise = Promise.reject(new TtsQueueAbortError());
      } else {
        runnerPromise = Promise.resolve(job.runner(job.controller.signal));
      }
    } catch (syncErr) {
      runnerPromise = Promise.reject(syncErr);
    }

    void runnerPromise
      .then(
        (result) => {
          if (job.cancelled) {
            job.reject(new TtsQueueAbortError());
          } else {
            job.resolve(result);
          }
        },
        (err) => {
          if (job.cancelled) {
            job.reject(new TtsQueueAbortError());
          } else {
            job.reject(err);
          }
        },
      )
      .finally(() => {
        if (timeoutTimer !== null) {
          clearTimeout(timeoutTimer);
        }
        if (this.activeJob === job) {
          this.activeJob = null;
        }
        this.drain();
      });
  }
}
