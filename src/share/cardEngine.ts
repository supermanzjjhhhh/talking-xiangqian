/**
 * 纯前端 9:16（1080x1920）三模板分享卡片 Canvas 渲染引擎。
 * 模板包括：
 * 1. quote  - 名场面金句海报
 * 2. block  - 微信拉黑通知单
 * 3. report - 2026 年度毒舌报告（Receiptify 竖版小票风）
 */

import type { Emotion, InteractionStats, ShareCardPayload, ShareCardTemplate } from "../types";
import { drawQrCode } from "./qrcode";

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1920;

const FONT_STACK =
  '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
const MONO_STACK =
  '"SFMono-Regular", "Menlo", "Monaco", "Consolas", "PingFang SC", monospace';

// 复用 src/particles.ts 的财神红、方孔金币与珍珠奶茶色板
const PALETTE = {
  crimsonDeep: "#6e100e",
  crimsonMid: "#9c1b18",
  crimsonBright: "#c82c1d",
  goldLight: "#ffe58a",
  gold: "#f5c542",
  goldDark: "#c88d17",
  cream: "#fffaf0",
  ink: "#231210",
  inkMuted: "#6c4f49",
  wechatBg: "#ededed",
  wechatGreen: "#95ec69",
  wechatRed: "#fa5151",
  milkTeaCup: "#f7e3c3",
  milkTeaFill: "#d9a06a",
  milkTeaStroke: "#8f5a38",
  milkTeaPearl: "#442718",
} as const;

export interface ShareCardRenderOptions {
  template: ShareCardTemplate;
  payload: ShareCardPayload;
  /** 尝试从 2D/3D 舞台捕获当前画面的回调；返回 null 或绘制失败时自动回退至 2D 立绘 */
  captureAvatarFrame?: () => CanvasImageSource | null;
  /** 可选自定义图片加载器（便于单元测试注入） */
  imageLoader?: (src: string) => Promise<HTMLImageElement | null>;
}

export interface ReportPersonaSummary {
  title: string;
  badge: string;
  comment: string;
}

/**
 * 根据互动统计与当前状态计算「2026 年度毒舌报告」专属称号与评语。
 */
export function resolveReportTitle(
  stats: InteractionStats,
  mood: number,
  blockRisk: number,
): ReportPersonaSummary {
  if (stats.blockCount >= 3 || blockRisk >= 100) {
    return {
      title: "拉黑名单常驻 VIP",
      badge: "高危作死型",
      comment: "嘴上喊着前姨，手里递着奶茶，建议直接把 20 块转成包月会员。",
    };
  }
  if (stats.milkTeaCount >= 4) {
    return {
      title: "奶茶续命头号金主",
      badge: "识相投喂型",
      comment: "只要奶茶到位，毒舌也能暂时休战五分钟，勉强算个好群友。",
    };
  }
  if (stats.fortuneCount >= 4) {
    return {
      title: "财神墙首席散财童子",
      badge: "暴富许愿型",
      comment: "天天在财神墙下撒金币，祝你今年真的发个大财，别光在这许愿。",
    };
  }
  if (stats.quoteCount >= 4 || stats.totalInteractions >= 15) {
    return {
      title: "嘴毒十级互怼搭子",
      badge: "深度冲浪型",
      comment: "名场面刷得比谁都勤，看来你是真的很闲，建议多喝热水少挑事。",
    };
  }
  if (mood >= 80) {
    return {
      title: "罕见顺毛小能手",
      badge: "安全区优等生",
      comment: "难得没把向前气到拉黑，继续保持，别突然作死喊前姨。",
    };
  }
  return {
    title: "初来乍到的倒霉群友",
    badge: "试探边缘型",
    comment: "别烦我，有话快说。多互动两轮再来领你的年度毒舌诊断书。",
  };
}

/**
 * 规范化分享链接并附加模板来源参数（用于二维码扫码回流统计）。
 */
export function buildShareUrl(siteUrl: string, template: ShareCardTemplate): string {
  const fallback = "https://xiangqian.jjboy.de5.net/";
  try {
    const url = new URL(siteUrl || fallback);
    url.hash = "";
    url.searchParams.set("from", `card_${template}`);
    return url.toString();
  } catch {
    return `${fallback}?from=card_${template}`;
  }
}

const NO_LINE_START_RE = /^[。，！？、；：）》】」』,.!?;:]/;

/**
 * 纯文本自动换行与超长截断（支持中英文混排与中文行首标点避让），防止文字溢出或遮挡底部二维码。
 */
export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const normalized = (text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized || maxLines <= 0) return [];

  const paragraphs = normalized.split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      if (lines.length < maxLines) lines.push("");
      continue;
    }
    let current = "";
    const chars = Array.from(para);
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const next = current + ch;
      const isTrailingPunct = NO_LINE_START_RE.test(ch);
      const limit = isTrailingPunct ? maxWidth + ctx.measureText(ch).width * 0.85 : maxWidth;
      if (ctx.measureText(next).width > limit && current.length > 0) {
        lines.push(current);
        current = ch;
        if (lines.length >= maxLines) break;
      } else {
        current = next;
      }
    }
    if (lines.length >= maxLines) {
      // 超出行数上限时，为最后一行安全追加省略号
      const lastIdx = maxLines - 1;
      let tail = lines[lastIdx];
      while (tail.length > 1 && ctx.measureText(`${tail}…`).width > maxWidth) {
        tail = tail.slice(0, -1);
      }
      lines[lastIdx] = `${tail}…`;
      return lines;
    }
    if (current) {
      lines.push(current);
      if (lines.length >= maxLines) {
        // 如果还有剩余段落未绘制，追加省略号
        const hasMore = paragraphs.indexOf(para) < paragraphs.length - 1;
        if (hasMore) {
          const lastIdx = maxLines - 1;
          let tail = lines[lastIdx];
          while (tail.length > 1 && ctx.measureText(`${tail}…`).width > maxWidth) {
            tail = tail.slice(0, -1);
          }
          lines[lastIdx] = `${tail}…`;
        }
        return lines;
      }
    }
  }

  return lines;
}

/**
 * 安全加载静态图片资源，失败或超时返回 null（永不抛错）。
 */
export function loadImageSafe(src: string, timeoutMs = 4000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(img.naturalWidth > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
  } else {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}

function getSourceDimensions(source: CanvasImageSource): { width: number; height: number } {
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth || source.width, height: source.naturalHeight || source.height };
  }
  if (source instanceof HTMLCanvasElement) {
    return { width: source.width, height: source.height };
  }
  const anySrc = source as { width?: number; height?: number };
  return { width: Number(anySrc.width) || 0, height: Number(anySrc.height) || 0 };
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): boolean {
  const { width, height } = getSourceDimensions(source);
  if (width <= 0 || height <= 0) return false;
  const scale = Math.max(dw / width, dh / height);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (width - sw) / 2;
  const sy = (height - sh) / 2;
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
  return true;
}

function drawImageContain(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  alignBottom = true,
): boolean {
  const { width, height } = getSourceDimensions(source);
  if (width <= 0 || height <= 0) return false;
  const scale = Math.min(dw / width, dh / height);
  const rw = width * scale;
  const rh = height * scale;
  const rx = dx + (dw - rw) / 2;
  const ry = alignBottom ? dy + (dh - rh) : dy + (dh - rh) / 2;
  ctx.drawImage(source, rx, ry, rw, rh);
  return true;
}

function drawSquareHoleCoin(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  alpha = 1,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.gold;
  ctx.fill();
  ctx.lineWidth = Math.max(2, radius * 0.12);
  ctx.strokeStyle = PALETTE.goldDark;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.76, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.5, radius * 0.06);
  ctx.strokeStyle = PALETTE.goldLight;
  ctx.stroke();

  const hole = radius * 0.56;
  ctx.fillStyle = PALETTE.crimsonBright;
  ctx.fillRect(cx - hole / 2, cy - hole / 2, hole, hole);
  ctx.strokeStyle = PALETTE.goldDark;
  ctx.lineWidth = Math.max(1.5, radius * 0.07);
  ctx.strokeRect(cx - hole / 2, cy - hole / 2, hole, hole);
  ctx.restore();
}

function drawMilkTeaBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale = 1): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // 吸管
  ctx.beginPath();
  ctx.moveTo(4, -30);
  ctx.lineTo(12, -14);
  ctx.strokeStyle = PALETTE.milkTeaStroke;
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.stroke();

  // 杯身
  ctx.beginPath();
  ctx.moveTo(-16, -12);
  ctx.lineTo(16, -12);
  ctx.lineTo(12, 24);
  ctx.lineTo(-12, 24);
  ctx.closePath();
  ctx.fillStyle = PALETTE.milkTeaCup;
  ctx.fill();
  ctx.strokeStyle = PALETTE.milkTeaStroke;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // 奶茶液面
  ctx.beginPath();
  ctx.moveTo(-14.5, -2);
  ctx.lineTo(14.5, -2);
  ctx.lineTo(11.5, 22.5);
  ctx.lineTo(-11.5, 22.5);
  ctx.closePath();
  ctx.fillStyle = PALETTE.milkTeaFill;
  ctx.fill();

  // 杯盖
  drawRoundedRect(ctx, -19, -18, 38, 8, 4);
  ctx.fillStyle = "#fff8ef";
  ctx.fill();
  ctx.strokeStyle = PALETTE.milkTeaStroke;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // 珍珠
  ctx.fillStyle = PALETTE.milkTeaPearl;
  for (const [px, py] of [[-5, 16], [1, 18], [6, 15], [-2, 11], [4, 10]]) {
    ctx.beginPath();
    ctx.arc(px, py, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFortuneBackground(
  ctx: CanvasRenderingContext2D,
  bgImage: HTMLImageElement | null,
  overlayTopAlpha = 0.42,
  overlayBottomAlpha = 0.72,
): void {
  const grad = ctx.createLinearGradient(0, 0, 0, CARD_HEIGHT);
  grad.addColorStop(0, PALETTE.crimsonBright);
  grad.addColorStop(0.45, PALETTE.crimsonMid);
  grad.addColorStop(1, PALETTE.crimsonDeep);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  if (bgImage) {
    ctx.save();
    try {
      drawImageCover(ctx, bgImage, 0, 0, CARD_WIDTH, CARD_HEIGHT);
    } catch {
      // 忽略背景图绘制异常，保留渐变底色
    }
    ctx.restore();
  }

  const shade = ctx.createLinearGradient(0, 0, 0, CARD_HEIGHT);
  shade.addColorStop(0, `rgba(74, 8, 6, ${overlayTopAlpha})`);
  shade.addColorStop(0.55, "rgba(88, 12, 10, 0.34)");
  shade.addColorStop(1, `rgba(48, 6, 6, ${overlayBottomAlpha})`);
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
}

function drawAvatarFallbackSilhouette(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.save();
  const cx = x + w / 2;
  const cy = y + h / 2;
  ctx.fillStyle = "rgba(255, 229, 138, 0.16)";
  ctx.beginPath();
  ctx.arc(cx, cy, Math.min(w, h) * 0.36, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PALETTE.goldLight;
  ctx.font = `800 52px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("向前", cx, cy);
  ctx.restore();
}

async function resolveAvatarSource(
  preferredEmotion: Emotion,
  captureAvatarFrame: (() => CanvasImageSource | null) | undefined,
  loadImage: (src: string) => Promise<HTMLImageElement | null>,
): Promise<CanvasImageSource | null> {
  if (captureAvatarFrame) {
    try {
      const captured = captureAvatarFrame();
      if (captured) {
        const dims = getSourceDimensions(captured);
        if (dims.width > 0 && dims.height > 0) {
          return captured;
        }
      }
    } catch {
      // 捕获失败时自动回退至 2D 立绘
    }
  }
  const primary = await loadImage(`/images/char_${preferredEmotion}.webp`);
  if (primary) return primary;
  if (preferredEmotion !== "idle") {
    return loadImage("/images/char_idle.webp");
  }
  return null;
}

function drawSafeAvatar(
  ctx: CanvasRenderingContext2D,
  avatar: CanvasImageSource | null,
  fallbackImage: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const candidates = [avatar, fallbackImage].filter(Boolean) as CanvasImageSource[];
  for (const src of candidates) {
    try {
      if (drawImageContain(ctx, src, x, y, w, h, true)) {
        return;
      }
    } catch {
      // 尝试下一个降级源图
    }
  }
  drawAvatarFallbackSilhouette(ctx, x, y, w, h);
}

function drawFooterQrBar(
  ctx: CanvasRenderingContext2D,
  shareUrl: string,
  subtitle: string,
  darkTheme: boolean,
): void {
  const barX = 64;
  const barY = 1606;
  const barW = CARD_WIDTH - 128;
  const barH = 248;

  ctx.save();
  drawRoundedRect(ctx, barX, barY, barW, barH, 32);
  ctx.fillStyle = darkTheme ? "rgba(32, 10, 8, 0.84)" : "rgba(255, 250, 240, 0.96)";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = darkTheme ? "rgba(245, 197, 66, 0.55)" : "rgba(156, 27, 24, 0.2)";
  ctx.stroke();

  const qrSize = 196;
  const qrX = barX + barW - qrSize - 26;
  const qrY = barY + (barH - qrSize) / 2;
  drawQrCode(ctx, shareUrl, qrX, qrY, qrSize, {
    foreground: "#1f1210",
    background: "#ffffff",
    quietZoneModules: 2,
    radius: 16,
  });

  const textX = barX + 36;
  const textMaxW = qrX - textX - 28;

  // 品牌小圆点与标题
  drawSquareHoleCoin(ctx, textX + 18, barY + 62, 16, 1);
  ctx.fillStyle = darkTheme ? PALETTE.goldLight : PALETTE.crimsonMid;
  ctx.font = `800 36px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("会说话的向前", textX + 48, barY + 62);

  ctx.fillStyle = darkTheme ? "rgba(255, 244, 224, 0.9)" : PALETTE.ink;
  ctx.font = `600 28px ${FONT_STACK}`;
  const subLines = wrapCanvasText(ctx, subtitle, textMaxW, 2);
  subLines.forEach((line, idx) => {
    ctx.fillText(line, textX, barY + 124 + idx * 40);
  });

  ctx.fillStyle = darkTheme ? "rgba(255, 229, 138, 0.72)" : PALETTE.inkMuted;
  ctx.font = `600 22px ${FONT_STACK}`;
  ctx.fillText("长按识别二维码 · 48条真实语料免费互动", textX, barY + 208);
  ctx.restore();
}

function formatDateLabel(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}.${m}.${d}`;
}

/**
 * 模板一：名场面金句海报
 */
function renderQuoteCard(
  ctx: CanvasRenderingContext2D,
  payload: ShareCardPayload,
  bgImage: HTMLImageElement | null,
  avatar: CanvasImageSource | null,
  fallbackAvatar: HTMLImageElement | null,
): void {
  drawFortuneBackground(ctx, bgImage, 0.38, 0.72);

  // 精致双层金色外框
  ctx.save();
  drawRoundedRect(ctx, 36, 36, CARD_WIDTH - 72, CARD_HEIGHT - 72, 42);
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(245, 197, 66, 0.62)";
  ctx.stroke();

  drawRoundedRect(ctx, 50, 50, CARD_WIDTH - 100, CARD_HEIGHT - 100, 34);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 229, 138, 0.32)";
  ctx.stroke();
  ctx.restore();

  // 顶部角落金币点缀
  drawSquareHoleCoin(ctx, 114, 116, 26, 0.9);
  drawSquareHoleCoin(ctx, CARD_WIDTH - 114, 116, 26, 0.9);

  // 顶部徽章
  ctx.save();
  drawRoundedRect(ctx, 290, 84, 500, 64, 32);
  ctx.fillStyle = "rgba(48, 8, 6, 0.56)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(245, 197, 66, 0.7)";
  ctx.stroke();

  ctx.fillStyle = PALETTE.goldLight;
  ctx.font = `800 30px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("THE CODERS · 向前名场面", CARD_WIDTH / 2, 116);
  ctx.restore();

  // 角色展示主舞台相框
  const frameX = 88;
  const frameY = 186;
  const frameW = CARD_WIDTH - 176;
  const frameH = 740;

  ctx.save();
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 40);
  const frameGrad = ctx.createRadialGradient(
    CARD_WIDTH / 2,
    frameY + frameH * 0.45,
    60,
    CARD_WIDTH / 2,
    frameY + frameH * 0.5,
    520,
  );
  frameGrad.addColorStop(0, "rgba(255, 229, 138, 0.28)");
  frameGrad.addColorStop(0.6, "rgba(156, 27, 24, 0.35)");
  frameGrad.addColorStop(1, "rgba(48, 8, 6, 0.58)");
  ctx.fillStyle = frameGrad;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(245, 197, 66, 0.55)";
  ctx.stroke();

  ctx.clip();
  drawSafeAvatar(ctx, avatar, fallbackAvatar, frameX + 24, frameY + 24, frameW - 48, frameH - 24);
  ctx.restore();

  // 分类与日期胶囊标签
  const catText = (payload.quoteCategory || "经典金句").slice(0, 12);
  const dateText = (payload.quoteDate || formatDateLabel()).slice(0, 16);

  ctx.save();
  const tagY = 964;
  drawRoundedRect(ctx, 88, tagY, 240, 56, 28);
  ctx.fillStyle = PALETTE.gold;
  ctx.fill();
  ctx.fillStyle = PALETTE.crimsonDeep;
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`# ${catText}`, 88 + 120, tagY + 28);

  drawRoundedRect(ctx, 348, tagY, 240, 56, 28);
  ctx.fillStyle = "rgba(255, 250, 240, 0.16)";
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = "rgba(255, 229, 138, 0.45)";
  ctx.stroke();
  ctx.fillStyle = PALETTE.cream;
  ctx.font = `700 26px ${FONT_STACK}`;
  ctx.fillText(dateText, 348 + 120, tagY + 28);
  ctx.restore();

  // 金句主体卡片
  const quoteCardX = 64;
  const quoteCardY = 1050;
  const quoteCardW = CARD_WIDTH - 128;
  const quoteCardH = 516;

  ctx.save();
  drawRoundedRect(ctx, quoteCardX, quoteCardY, quoteCardW, quoteCardH, 38);
  ctx.fillStyle = "rgba(255, 250, 240, 0.96)";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(245, 197, 66, 0.85)";
  ctx.stroke();

  // 装饰大引号
  ctx.fillStyle = "rgba(200, 44, 29, 0.16)";
  ctx.font = `900 132px Georgia, serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("“", quoteCardX + 34, quoteCardY + 12);

  // 自动适配字号并安全换行（最多 5 行）
  const rawQuote = payload.quoteText.trim() || "别烦我，有话快说。";
  const fontSize = rawQuote.length <= 18 ? 64 : rawQuote.length <= 36 ? 54 : 46;
  const lineHeight = Math.round(fontSize * 1.38);
  ctx.fillStyle = PALETTE.ink;
  ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
  const lines = wrapCanvasText(ctx, rawQuote, quoteCardW - 112, 5);

  const textBlockH = lines.length * lineHeight;
  const startY = quoteCardY + Math.max(96, Math.round((quoteCardH - 92 - textBlockH) / 2) + 24);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  lines.forEach((line, idx) => {
    ctx.fillText(line, quoteCardX + 56, startY + idx * lineHeight);
  });

  // 底部场景说明
  const sceneText = payload.quoteScene?.trim() || "5,565 条真实群聊语料蒸馏 · 嘴毒但真实";
  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `600 26px ${FONT_STACK}`;
  const sceneLines = wrapCanvasText(ctx, `—— ${sceneText}`, quoteCardW - 112, 1);
  if (sceneLines[0]) {
    ctx.fillText(sceneLines[0], quoteCardX + 56, quoteCardY + quoteCardH - 64);
  }
  ctx.restore();

  drawFooterQrBar(
    ctx,
    buildShareUrl(payload.siteUrl, "quote"),
    "扫码围观向前名场面 · 送杯奶茶防拉黑",
    true,
  );
}

/**
 * 模板二：微信拉黑通知单
 */
function renderBlockCard(
  ctx: CanvasRenderingContext2D,
  payload: ShareCardPayload,
  bgImage: HTMLImageElement | null,
  avatar: CanvasImageSource | null,
  fallbackAvatar: HTMLImageElement | null,
): void {
  // 深暗红警报背景，突出微信拒收卡片
  drawFortuneBackground(ctx, bgImage, 0.72, 0.88);

  // 顶部红色警戒通知头
  ctx.save();
  drawRoundedRect(ctx, 64, 68, CARD_WIDTH - 128, 176, 32);
  const bannerGrad = ctx.createLinearGradient(64, 68, CARD_WIDTH - 64, 244);
  bannerGrad.addColorStop(0, "#d92d20");
  bannerGrad.addColorStop(1, "#9c1b18");
  ctx.fillStyle = bannerGrad;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(255, 229, 138, 0.65)";
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.font = `900 54px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("微信拉黑通知单", CARD_WIDTH / 2, 134);

  ctx.fillStyle = PALETTE.goldLight;
  ctx.font = `700 26px ${MONO_STACK}`;
  ctx.fillText(`BLOCKED NOTICE · RISK ${payload.blockRisk}% · ${formatDateLabel()}`, CARD_WIDTH / 2, 198);
  ctx.restore();

  // 中上部：高还原微信聊天拒收界面卡片
  const wxX = 64;
  const wxY = 282;
  const wxW = CARD_WIDTH - 128;
  const wxH = 560;

  ctx.save();
  drawRoundedRect(ctx, wxX, wxY, wxW, wxH, 34);
  ctx.fillStyle = PALETTE.wechatBg;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
  ctx.stroke();

  // 微信顶部标题栏
  ctx.beginPath();
  ctx.moveTo(wxX, wxY + 96);
  ctx.lineTo(wxX + wxW, wxY + 96);
  ctx.strokeStyle = "#dcdcdc";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#191919";
  ctx.font = `700 36px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("向前", wxX + wxW / 2, wxY + 50);

  // 时间戳灰条
  ctx.fillStyle = "#999999";
  ctx.font = `500 24px ${FONT_STACK}`;
  ctx.fillText("刚刚", wxX + wxW / 2, wxY + 138);

  // 右侧用户头像占位
  const userAvSize = 84;
  const userAvX = wxX + wxW - 44 - userAvSize;
  const userAvY = wxY + 186;
  drawRoundedRect(ctx, userAvX, userAvY, userAvSize, userAvSize, 14);
  ctx.fillStyle = "#4b5563";
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 32px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("我", userAvX + userAvSize / 2, userAvY + userAvSize / 2);

  // 右侧绿色气泡（被拒收的最后一句消息）
  const rejectedMsg = payload.rejectedMessage.trim() || "前姨在干嘛呢？";
  ctx.font = `600 36px ${FONT_STACK}`;
  const msgMaxW = 540;
  const msgLines = wrapCanvasText(ctx, rejectedMsg, msgMaxW, 3);
  const measuredW = Math.max(
    180,
    ...msgLines.map((line) => Math.ceil(ctx.measureText(line).width)),
  );
  const bubbleW = Math.min(msgMaxW + 56, measuredW + 56);
  const bubbleH = Math.max(88, msgLines.length * 50 + 38);
  const bubbleX = userAvX - 24 - bubbleW;
  const bubbleY = userAvY;

  drawRoundedRect(ctx, bubbleX, bubbleY, bubbleW, bubbleH, 16);
  ctx.fillStyle = PALETTE.wechatGreen;
  ctx.fill();

  // 绿色气泡右侧小三角
  ctx.beginPath();
  ctx.moveTo(bubbleX + bubbleW - 1, bubbleY + 28);
  ctx.lineTo(bubbleX + bubbleW + 14, bubbleY + 40);
  ctx.lineTo(bubbleX + bubbleW - 1, bubbleY + 52);
  ctx.closePath();
  ctx.fillStyle = PALETTE.wechatGreen;
  ctx.fill();

  // 气泡内文字
  ctx.fillStyle = "#111111";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  msgLines.forEach((line, idx) => {
    ctx.fillText(line, bubbleX + 28, bubbleY + 20 + idx * 50);
  });

  // 经典红色感叹号圆标
  const exclR = 26;
  const exclCx = bubbleX - 26 - exclR;
  const exclCy = bubbleY + bubbleH / 2;
  ctx.beginPath();
  ctx.arc(exclCx, exclCy, exclR, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.wechatRed;
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `900 36px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", exclCx, exclCy + 1);

  // 微信系统灰色拒收提示条
  const pillText = "消息已发出，但被对方拒收了。";
  const pillW = 540;
  const pillH = 62;
  const pillX = wxX + (wxW - pillW) / 2;
  const pillY = bubbleY + bubbleH + 46;
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 12);
  ctx.fillStyle = "#dadada";
  ctx.fill();
  ctx.fillStyle = "#666666";
  ctx.font = `600 28px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(pillText, wxX + wxW / 2, pillY + pillH / 2);

  // 底部认错提示
  ctx.fillStyle = "#888888";
  ctx.font = `600 25px ${FONT_STACK}`;
  ctx.fillText("解封唯一通道：递杯 ￥20.00 珍珠奶茶求放出来", wxX + wxW / 2, wxY + wxH - 36);

  // 倾斜红色印章（置于微信卡片右下角留白区，避免遮挡文字）
  ctx.save();
  ctx.translate(wxX + wxW - 118, wxY + wxH - 148);
  ctx.rotate(-0.22);
  ctx.beginPath();
  ctx.arc(0, 0, 74, 0, Math.PI * 2);
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(250, 81, 81, 0.85)";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "rgba(250, 81, 81, 0.9)";
  ctx.font = `900 30px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("已拉黑", 0, -10);
  ctx.font = `800 20px ${MONO_STACK}`;
  ctx.fillText("100%", 0, 24);
  ctx.restore();
  ctx.restore();

  // 中下部：向前无语抱胸表情 + 毒舌评语 + 100% 红色印章
  const reactionX = 64;
  const reactionY = 880;
  const reactionW = CARD_WIDTH - 128;
  const reactionH = 686;

  ctx.save();
  drawRoundedRect(ctx, reactionX, reactionY, reactionW, reactionH, 36);
  ctx.fillStyle = "rgba(42, 10, 8, 0.82)";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(250, 81, 81, 0.6)";
  ctx.stroke();

  // 左侧角色表情图
  ctx.save();
  drawRoundedRect(ctx, reactionX + 26, reactionY + 26, 440, reactionH - 52, 26);
  ctx.fillStyle = "rgba(255, 229, 138, 0.1)";
  ctx.fill();
  ctx.clip();
  drawSafeAvatar(
    ctx,
    avatar,
    fallbackAvatar,
    reactionX + 26,
    reactionY + 26,
    440,
    reactionH - 52,
  );
  ctx.restore();

  // 右侧拉黑档案与毒舌吐槽
  const infoX = reactionX + 498;
  const infoW = reactionW - 526;

  ctx.fillStyle = PALETTE.goldLight;
  ctx.font = `800 34px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("向前当场无语：", infoX, reactionY + 62);

  const note =
    payload.blockNote?.trim() || "这都敢喊前姨？拉黑名额喜加一，自己买杯奶茶反省吧。";
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 36px ${FONT_STACK}`;
  const noteLines = wrapCanvasText(ctx, note, infoW, 5);
  noteLines.forEach((line, idx) => {
    ctx.fillText(line, infoX, reactionY + 128 + idx * 54);
  });

  // 累计被拉黑次数
  drawRoundedRect(ctx, infoX, reactionY + 432, infoW, 92, 20);
  ctx.fillStyle = "rgba(250, 81, 81, 0.18)";
  ctx.fill();
  ctx.strokeStyle = "rgba(250, 81, 81, 0.55)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#ffd6d6";
  ctx.font = `700 26px ${FONT_STACK}`;
  ctx.fillText(`累计被拉黑：${Math.max(1, payload.stats.blockCount)} 次`, infoX + 22, reactionY + 452);
  ctx.fillStyle = PALETTE.goldLight;
  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.fillText("状态：已亮红牌拒收", infoX + 22, reactionY + 488);

  // 奶茶解封小图标
  drawMilkTeaBadge(ctx, infoX + infoW - 54, reactionY + 602, 1.05);
  ctx.fillStyle = "rgba(255, 244, 224, 0.85)";
  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.fillText("递奶茶可立即解封", infoX, reactionY + 590);

  ctx.restore();

  drawFooterQrBar(
    ctx,
    buildShareUrl(payload.siteUrl, "block"),
    "扫码来试试你几句话会被向前拉黑",
    true,
  );
}

/**
 * 模板三：2026 年度毒舌报告（Receiptify 竖版战绩小票风）
 */
function renderReportCard(
  ctx: CanvasRenderingContext2D,
  payload: ShareCardPayload,
  bgImage: HTMLImageElement | null,
  avatar: CanvasImageSource | null,
  fallbackAvatar: HTMLImageElement | null,
): void {
  drawFortuneBackground(ctx, bgImage, 0.48, 0.78);

  // 角落方孔金币装饰
  drawSquareHoleCoin(ctx, 100, 96, 30, 0.75);
  drawSquareHoleCoin(ctx, CARD_WIDTH - 100, 128, 22, 0.65);

  const summary = resolveReportTitle(payload.stats, payload.mood, payload.blockRisk);

  // 居中热敏纸小票主体
  const receiptX = 86;
  const receiptY = 82;
  const receiptW = CARD_WIDTH - 172;
  const receiptH = 1486;

  ctx.save();
  // 小票阴影
  ctx.shadowColor = "rgba(24, 4, 4, 0.48)";
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 18;

  // 绘制带上下锯齿边缘的小票轮廓
  const toothW = 26;
  const toothH = 14;
  ctx.beginPath();
  ctx.moveTo(receiptX, receiptY + toothH);
  for (let x = receiptX; x < receiptX + receiptW; x += toothW) {
    const mid = Math.min(x + toothW / 2, receiptX + receiptW);
    const end = Math.min(x + toothW, receiptX + receiptW);
    ctx.lineTo(mid, receiptY);
    ctx.lineTo(end, receiptY + toothH);
  }
  ctx.lineTo(receiptX + receiptW, receiptY + receiptH - toothH);
  for (let x = receiptX + receiptW; x > receiptX; x -= toothW) {
    const mid = Math.max(x - toothW / 2, receiptX);
    const end = Math.max(x - toothW, receiptX);
    ctx.lineTo(mid, receiptY + receiptH);
    ctx.lineTo(end, receiptY + receiptH - toothH);
  }
  ctx.closePath();
  ctx.fillStyle = PALETTE.cream;
  ctx.fill();
  ctx.restore();

  const innerX = receiptX + 54;
  const innerW = receiptW - 108;

  // 小票顶部标题
  ctx.save();
  ctx.fillStyle = PALETTE.crimsonMid;
  ctx.font = `900 54px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText("2026 年度毒舌报告", CARD_WIDTH / 2, receiptY + 54);

  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `700 24px ${MONO_STACK}`;
  ctx.fillText(`THE CODERS · XIANGQIAN RECEIPT · ${formatDateLabel()}`, CARD_WIDTH / 2, receiptY + 124);

  // 虚线分割
  const drawDashedRule = (y: number) => {
    ctx.save();
    ctx.setLineDash([10, 8]);
    ctx.beginPath();
    ctx.moveTo(innerX, y);
    ctx.lineTo(innerX + innerW, y);
    ctx.strokeStyle = "rgba(108, 79, 73, 0.35)";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  };

  drawDashedRule(receiptY + 174);

  // 称号与角色头像区
  const avatarBoxX = innerX;
  const avatarBoxY = receiptY + 206;
  const avatarBoxSize = 216;

  ctx.save();
  drawRoundedRect(ctx, avatarBoxX, avatarBoxY, avatarBoxSize, avatarBoxSize, 28);
  ctx.fillStyle = "#f7e5d6";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = PALETTE.goldDark;
  ctx.stroke();
  ctx.clip();
  drawSafeAvatar(
    ctx,
    avatar,
    fallbackAvatar,
    avatarBoxX + 6,
    avatarBoxY + 6,
    avatarBoxSize - 12,
    avatarBoxSize - 6,
  );
  ctx.restore();

  const titleX = avatarBoxX + avatarBoxSize + 34;
  const titleMaxW = innerW - avatarBoxSize - 34;

  // 称号徽章
  drawRoundedRect(ctx, titleX, avatarBoxY + 10, 214, 44, 22);
  ctx.fillStyle = PALETTE.crimsonMid;
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 24px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(summary.badge, titleX + 107, avatarBoxY + 32);

  ctx.fillStyle = PALETTE.ink;
  ctx.font = `900 44px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const titleLines = wrapCanvasText(ctx, summary.title, titleMaxW, 2);
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, titleX, avatarBoxY + 72 + idx * 54);
  });

  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.fillText(
    `当前心情 ${payload.mood}/100 · 拉黑风险 ${payload.blockRisk}%`,
    titleX,
    avatarBoxY + 186,
  );

  drawDashedRule(receiptY + 458);

  // 明细表头
  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `700 24px ${MONO_STACK}`;
  ctx.textAlign = "left";
  ctx.fillText("ITEM / 互动战绩项", innerX, receiptY + 486);
  ctx.textAlign = "right";
  ctx.fillText("QTY / 计数", innerX + innerW, receiptY + 486);

  const rows: Array<{ label: string; sub: string; value: string; highlight?: boolean }> = [
    {
      label: "01. 累计互动回合",
      sub: "嘴炮与戳人总记录",
      value: `${payload.stats.totalInteractions} 次`,
    },
    {
      label: "02. 惨遭拉黑次数",
      sub: "微信红感叹号成就",
      value: `${payload.stats.blockCount} 次`,
      highlight: payload.stats.blockCount > 0,
    },
    {
      label: "03. 进贡奶茶杯数",
      sub: `合计破费 ￥${payload.stats.milkTeaCount * 20}.00`,
      value: `${payload.stats.milkTeaCount} 杯`,
    },
    {
      label: "04. 财神墙金币雨",
      sub: "在线许愿发大财",
      value: `${payload.stats.fortuneCount} 波`,
    },
    {
      label: "05. 解锁真实名场面",
      sub: "5,565 条语料精选",
      value: `${payload.stats.quoteCount} 条`,
    },
  ];

  let rowY = receiptY + 544;
  for (const row of rows) {
    ctx.fillStyle = PALETTE.ink;
    ctx.font = `800 32px ${FONT_STACK}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(row.label, innerX, rowY);

    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = `500 23px ${FONT_STACK}`;
    ctx.fillText(row.sub, innerX + 46, rowY + 42);

    ctx.fillStyle = row.highlight ? PALETTE.wechatRed : PALETTE.crimsonMid;
    ctx.font = `900 36px ${MONO_STACK}`;
    ctx.textAlign = "right";
    ctx.fillText(row.value, innerX + innerW, rowY + 6);

    rowY += 102;
  }

  drawDashedRule(rowY + 8);

  // 向前年度毒舌评语框
  const commentY = rowY + 34;
  drawRoundedRect(ctx, innerX, commentY, innerW, 212, 24);
  ctx.fillStyle = "rgba(200, 44, 29, 0.07)";
  ctx.fill();
  ctx.strokeStyle = "rgba(200, 44, 29, 0.22)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = PALETTE.crimsonMid;
  ctx.font = `800 26px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("向前年度诊断评语：", innerX + 28, commentY + 24);

  ctx.fillStyle = PALETTE.ink;
  ctx.font = `700 31px ${FONT_STACK}`;
  const commentLines = wrapCanvasText(ctx, summary.comment, innerW - 56, 3);
  commentLines.forEach((line, idx) => {
    ctx.fillText(line, innerX + 28, commentY + 70 + idx * 44);
  });

  // 小票底部装饰条形码
  const barcodeY = commentY + 244;
  const barcodeW = innerW * 0.72;
  const barcodeX = CARD_WIDTH / 2 - barcodeW / 2;
  const seed =
    payload.stats.totalInteractions * 13 +
    payload.stats.blockCount * 31 +
    payload.stats.milkTeaCount * 7 +
    2026;
  ctx.fillStyle = PALETTE.ink;
  let bx = barcodeX;
  let idx = 0;
  while (bx < barcodeX + barcodeW - 6) {
    const barW = ((seed + idx * 17) % 3 === 0 ? 6 : 3);
    const gap = ((seed + idx * 29) % 2 === 0 ? 4 : 7);
    ctx.fillRect(bx, barcodeY, barW, 56);
    bx += barW + gap;
    idx++;
  }
  ctx.fillStyle = PALETTE.inkMuted;
  ctx.font = `600 22px ${MONO_STACK}`;
  ctx.textAlign = "center";
  ctx.fillText(`NO. 2026-${String(seed).padStart(6, "0")} · THANK YOU FOR CHATTING`, CARD_WIDTH / 2, barcodeY + 70);
  ctx.restore();

  drawFooterQrBar(
    ctx,
    buildShareUrl(payload.siteUrl, "report"),
    "扫码领取你的 2026 向前年度毒舌报告",
    false,
  );
}

/**
 * 离屏渲染指定模板的 9:16（1080×1920）Canvas。
 */
export async function renderShareCardCanvas(
  options: ShareCardRenderOptions,
): Promise<HTMLCanvasElement> {
  const { template, payload, captureAvatarFrame } = options;
  const loadImage = options.imageLoader ?? loadImageSafe;

  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建分享卡片 Canvas 2D 上下文");
  }

  // 拉黑通知单默认优先使用无语表情；若当前未处于拉黑状态，则优先加载无语立绘而非当前微笑立绘
  const preferredEmotion: Emotion = template === "block" ? "annoyed" : payload.emotion;
  const effectiveCapture =
    template === "block" && payload.blockRisk < 100 && payload.emotion !== "annoyed"
      ? undefined
      : captureAvatarFrame;

  const [bgImage, avatar, fallbackAvatar] = await Promise.all([
    loadImage("/images/bg_red_fortune.webp"),
    resolveAvatarSource(preferredEmotion, effectiveCapture, loadImage),
    loadImage(`/images/char_${preferredEmotion}.webp`),
  ]);

  if (template === "block") {
    renderBlockCard(ctx, payload, bgImage, avatar, fallbackAvatar);
  } else if (template === "report") {
    renderReportCard(ctx, payload, bgImage, avatar, fallbackAvatar);
  } else {
    renderQuoteCard(ctx, payload, bgImage, avatar, fallbackAvatar);
  }

  return canvas;
}

/**
 * 将渲染完成的 Canvas 导出为 PNG Blob。
 */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("生成 PNG 图片失败"));
      }, "image/png");
      return;
    }
    try {
      const dataUrl = canvas.toDataURL("image/png");
      const base64 = dataUrl.split(",")[1] ?? "";
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      resolve(new Blob([bytes], { type: "image/png" }));
    } catch (err) {
      reject(err instanceof Error ? err : new Error("浏览器不支持导出 PNG"));
    }
  });
}

/**
 * 一站式渲染并导出指定模板的 9:16 PNG Blob。
 */
export async function renderShareCardBlob(options: ShareCardRenderOptions): Promise<Blob> {
  const canvas = await renderShareCardCanvas(options);
  return canvasToPngBlob(canvas);
}
