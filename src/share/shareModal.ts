/**
 * 懒加载分享卡片预览弹窗控制器。
 * 负责三套模板无缝切换、9:16 PNG 离屏生成、ObjectURL 内存释放、Web Share API 原生分享与桌面端下载。
 */

import type { ShareCardPayload, ShareCardTemplate } from "../types";
import { renderShareCardBlob } from "./cardEngine";

export interface OpenShareCardOptions {
  initialTemplate: ShareCardTemplate;
  payload: ShareCardPayload;
  captureAvatarFrame?: () => CanvasImageSource | null;
  notify?: (message: string) => void;
}

const TEMPLATE_LABELS: Record<ShareCardTemplate, string> = {
  quote: "名场面金句",
  block: "拉黑通知单",
  report: "2026毒舌报告",
};

let bound = false;
let currentTemplate: ShareCardTemplate = "quote";
let currentPayload: ShareCardPayload | null = null;
let currentCaptureFn: (() => CanvasImageSource | null) | undefined;
let currentNotify: ((message: string) => void) | undefined;
let currentBlob: Blob | null = null;
let currentObjectUrl: string | null = null;
let renderSeq = 0;

function getElements() {
  const modal = document.getElementById("share-modal") as HTMLDivElement | null;
  const closeBtn = document.getElementById("btn-close-share") as HTMLButtonElement | null;
  const tabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>("#share-template-tabs [data-share-template]"),
  );
  const previewImg = document.getElementById("share-preview-img") as HTMLImageElement | null;
  const loadingEl = document.getElementById("share-loading") as HTMLDivElement | null;
  const hintEl = document.getElementById("share-wechat-hint") as HTMLParagraphElement | null;
  const nativeShareBtn = document.getElementById("btn-share-native") as HTMLButtonElement | null;
  const downloadBtn = document.getElementById("btn-share-download") as HTMLButtonElement | null;
  return { modal, closeBtn, tabs, previewImg, loadingEl, hintEl, nativeShareBtn, downloadBtn };
}

function revokePreviewUrl(): void {
  if (currentObjectUrl) {
    try {
      URL.revokeObjectURL(currentObjectUrl);
    } catch {
      // 忽略释放异常
    }
    currentObjectUrl = null;
  }
}

function getFileName(template: ShareCardTemplate): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `xiangqian-${template}-${stamp}.png`;
}

function canUseNativeFileShare(blob: Blob, fileName: string): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.share !== "function" ||
    typeof navigator.canShare !== "function" ||
    typeof File === "undefined"
  ) {
    return false;
  }
  try {
    const file = new File([blob], fileName, { type: "image/png" });
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

function syncTabSelection(template: ShareCardTemplate): void {
  const { tabs } = getElements();
  for (const tab of tabs) {
    const active = tab.dataset.shareTemplate === template;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  }
}

async function renderCurrentTemplate(): Promise<void> {
  const { previewImg, loadingEl, nativeShareBtn, downloadBtn } = getElements();
  if (!currentPayload || !previewImg) return;

  const mySeq = ++renderSeq;
  syncTabSelection(currentTemplate);

  loadingEl?.classList.remove("hidden");
  previewImg.classList.add("is-loading");
  if (downloadBtn) downloadBtn.disabled = true;
  if (nativeShareBtn) nativeShareBtn.disabled = true;

  try {
    const blob = await renderShareCardBlob({
      template: currentTemplate,
      payload: currentPayload,
      captureAvatarFrame: currentCaptureFn,
    });
    if (mySeq !== renderSeq) return;

    const nextUrl = URL.createObjectURL(blob);
    revokePreviewUrl();
    currentBlob = blob;
    currentObjectUrl = nextUrl;

    previewImg.src = nextUrl;
    previewImg.alt = `会说话的向前 · ${TEMPLATE_LABELS[currentTemplate]} 9:16 分享卡片`;
    previewImg.classList.remove("is-loading");
    loadingEl?.classList.add("hidden");

    if (downloadBtn) downloadBtn.disabled = false;
    if (nativeShareBtn) {
      const supported = canUseNativeFileShare(blob, getFileName(currentTemplate));
      nativeShareBtn.classList.toggle("hidden", !supported);
      nativeShareBtn.disabled = !supported;
    }
  } catch {
    if (mySeq !== renderSeq) return;
    loadingEl?.classList.add("hidden");
    previewImg.classList.remove("is-loading");
    currentNotify?.("卡片生成失败，请稍后重试。");
  }
}

async function handleNativeShare(): Promise<void> {
  if (!currentBlob) return;
  const fileName = getFileName(currentTemplate);
  if (!canUseNativeFileShare(currentBlob, fileName)) {
    currentNotify?.("当前浏览器不支持系统分享，可直接下载或长按图片保存。");
    return;
  }
  try {
    const file = new File([currentBlob], fileName, { type: "image/png" });
    await navigator.share({
      files: [file],
      title: `会说话的向前 · ${TEMPLATE_LABELS[currentTemplate]}`,
      text: "来看看向前的最新名场面，小心被拉黑！",
    });
    currentNotify?.("已唤起系统分享面板");
  } catch (err) {
    // 用户主动取消分享不提示报错
    if (err instanceof DOMException && err.name === "AbortError") return;
    currentNotify?.("系统分享未完成，可直接下载或长按保存图片。");
  }
}

function handleDownload(): void {
  if (!currentObjectUrl || !currentBlob) return;
  const link = document.createElement("a");
  link.href = currentObjectUrl;
  link.download = getFileName(currentTemplate);
  document.body.appendChild(link);
  link.click();
  link.remove();
  currentNotify?.("已保存 9:16 高清 PNG 卡片");
}

function bindModalEventsOnce(): void {
  if (bound) return;
  const { modal, closeBtn, tabs, nativeShareBtn, downloadBtn } = getElements();
  if (!modal) return;
  bound = true;

  closeBtn?.addEventListener("click", closeShareCardModal);
  modal.addEventListener("click", (ev) => {
    if (ev.target === modal) closeShareCardModal();
  });

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      const next = tab.dataset.shareTemplate as ShareCardTemplate | undefined;
      if (!next || next === currentTemplate) return;
      currentTemplate = next;
      void renderCurrentTemplate();
    });
  }

  nativeShareBtn?.addEventListener("click", () => {
    void handleNativeShare();
  });
  downloadBtn?.addEventListener("click", handleDownload);
}

/**
 * 关闭分享卡片预览弹窗并立即释放 ObjectURL 内存。
 */
export function closeShareCardModal(): void {
  renderSeq += 1;
  const { modal, previewImg } = getElements();
  modal?.classList.add("hidden");
  if (previewImg) {
    previewImg.removeAttribute("src");
  }
  currentBlob = null;
  revokePreviewUrl();
}

/**
 * 打开分享卡片预览弹窗并渲染初始模板。
 */
export async function openShareCardModal(options: OpenShareCardOptions): Promise<void> {
  bindModalEventsOnce();
  const { modal, hintEl } = getElements();
  if (!modal) return;

  currentTemplate = options.initialTemplate;
  currentPayload = options.payload;
  currentCaptureFn = options.captureAvatarFrame;
  currentNotify = options.notify;

  if (hintEl) {
    const isWeChat =
      typeof navigator !== "undefined" && /MicroMessenger/i.test(navigator.userAgent || "");
    hintEl.textContent = isWeChat
      ? "微信内直接长按上方图片，即可保存相册或转发朋友圈 / 好友"
      : "长按上方图片可直接保存或转发，桌面端可点下方按钮一键下载 PNG";
  }

  modal.classList.remove("hidden");
  await renderCurrentTemplate();
}
