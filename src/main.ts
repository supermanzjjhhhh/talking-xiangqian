import {
  AudioEngine,
  normalizeForFuzzyKey,
  type MicRecordingSession,
  type TtsState,
} from "./audio";
import { setupStage } from "./avatar/controls";
import type { ReactionCue } from "./avatar/types";
import { getBeijingDateInfo, getBeijingTimeContext } from "./beijingTime";
import {
  BurstThrottle,
  getClientSessionId,
  parseRetryAfterSec,
  resolveVoiceSource,
  type VoiceSourceInfo,
} from "./clientGuard";
import personaClientRaw from "./data/persona_client_pack.json";
import {
  buildUserProfileSummary,
  createDefaultProfile,
  findMatchingQuoteId,
  getImpressionSummary,
  loadAndMigrateState,
  savePersistedState,
  unlockQuoteInProfile,
  type PersistedState,
} from "./memoryProfile";
import {
  clearFloatingMemeTexts,
  initAmbientBokeh,
  spawnCoinRain,
  spawnFireworkBurst,
  spawnFloatingMemeText,
  spawnMilkTeaRain,
  spawnRedPacketRain,
  spawnTapBurst,
  type MemeTone,
} from "./particles";
import {
  getEffectiveBlockEggMessages,
  getEffectiveGreeting,
  matchSeasonalReply,
  mergeStarterPrompts,
  parseSeasonalDateOverride,
  resolveActiveSeasonalPack,
} from "./seasonal";
import {
  applyResetToState,
  createResetSnapshot,
  createResetUndoController,
  RESET_UNDO_TIMEOUT_MS,
  restoreResetSnapshot,
} from "./resetSnapshot";
import "./style.css";
import type {
  BeijingPeriod,
  ChatApiResponse,
  Emotion,
  HealthApiResponse,
  IconicQuote,
  PersonaClientPack,
  ReactionItem,
  SeasonalFxKey,
  SeasonalPack,
  ShareCardPayload,
  ShareCardTemplate,
  SttApiResponse,
  TimeGreetingItem,
  TouchZone,
  UiMessage,
} from "./types";

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function saveState(state: PersistedState): void {
  savePersistedState(window.localStorage, state);
}

function moodEmoji(mood: number, blocked: boolean): string {
  if (blocked) return "🚫";
  if (mood >= 82) return "😆";
  if (mood >= 65) return "😊";
  if (mood >= 45) return "😐";
  if (mood >= 28) return "😒";
  return "😠";
}

function riskHintText(risk: number): string {
  if (risk >= 100) return "已拉黑。快递杯20块奶茶求放出。";
  if (risk >= 75) return "高危警报，随时亮红牌拒收。";
  if (risk >= 45) return "开始皱眉了，少戳脸少乱喊。";
  return "还在安全区，别乱喊前姨。";
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function pickNonRepeating<T>(items: T[], lastIndexKey: string, tracker: Map<string, number>): T {
  if (items.length === 1) return items[0];
  const prev = tracker.get(lastIndexKey) ?? -1;
  let idx = Math.floor(Math.random() * items.length);
  if (idx === prev) {
    idx = (idx + 1) % items.length;
  }
  tracker.set(lastIndexKey, idx);
  return items[idx];
}

// ---------- Grab DOM References ----------
const appShell = document.getElementById("app") as HTMLDivElement;
const stage = document.getElementById("stage") as HTMLDivElement;
const bokehLayer = document.getElementById("bokeh-layer") as HTMLDivElement;
const fxLayer = document.getElementById("fx-layer") as HTMLDivElement;
const dangerFlash = document.getElementById("danger-flash") as HTMLDivElement;

const corpusBadge = document.getElementById("corpus-badge") as HTMLSpanElement;
const personaSubtitle = document.getElementById("persona-subtitle") as HTMLParagraphElement;

const moodDisplayDesktop = document.getElementById("mood-display-desktop") as HTMLSpanElement;
const moodFillDesktop = document.getElementById("mood-fill-desktop") as HTMLDivElement;
const moodBarRole = document.getElementById("mood-bar-role") as HTMLDivElement;
const riskDisplayDesktop = document.getElementById("risk-display-desktop") as HTMLSpanElement;
const riskFillDesktop = document.getElementById("risk-fill-desktop") as HTMLDivElement;
const riskBarRole = document.getElementById("risk-bar-role") as HTMLDivElement;
const riskHint = document.getElementById("risk-hint") as HTMLParagraphElement;

const moodDisplayMobile = document.getElementById("mood-display-mobile") as HTMLSpanElement;
const riskDisplayMobile = document.getElementById("risk-display-mobile") as HTMLSpanElement;
const riskFillMobile = document.getElementById("risk-fill-mobile") as HTMLDivElement;
const riskHintMobile = document.getElementById("risk-hint-mobile") as HTMLParagraphElement;

const speechBubbleWrap = document.getElementById("speech-bubble-wrap") as HTMLDivElement;
const speechTyping = document.getElementById("speech-typing") as HTMLSpanElement;
const speechText = document.getElementById("speech-text") as HTMLParagraphElement;
const speechMeta = document.getElementById("speech-meta") as HTMLDivElement;

const tomStatusDesktop = document.getElementById("tom-status-desktop") as HTMLSpanElement;
const tomStagePill = document.getElementById("tom-stage-pill") as HTMLDivElement;
const tomStageText = document.getElementById("tom-stage-text") as HTMLSpanElement;

const callStatusDesktop = document.getElementById("call-status-desktop") as HTMLSpanElement;
const callStagePill = document.getElementById("call-stage-pill") as HTMLDivElement;
const callStageText = document.getElementById("call-stage-text") as HTMLSpanElement;
const btnCallHangup = document.getElementById("btn-call-hangup") as HTMLButtonElement;

const blockOverlay = document.getElementById("block-overlay") as HTMLDivElement;
const blockLastMsg = document.getElementById("block-last-msg") as HTMLSpanElement;
const blockEggNote = document.getElementById("block-egg-note") as HTMLParagraphElement;
const btnUnblock = document.getElementById("btn-unblock") as HTMLButtonElement;
const btnShareBlock = document.getElementById("btn-share-block") as HTMLButtonElement | null;

const starterRow = document.getElementById("starter-row") as HTMLDivElement;
const chatForm = document.getElementById("chat-form") as HTMLFormElement;
const chatInput = document.getElementById("chat-input") as HTMLInputElement;
const btnSend = document.getElementById("btn-send") as HTMLButtonElement;
const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
const micBars = document.getElementById("mic-bars") as HTMLSpanElement;
const micBarEls = Array.from(micBars.querySelectorAll("i"));

const DEFAULT_CHAT_PLACEHOLDER =
  chatInput.placeholder || "跟向前说点啥，或者点左边麦说话…";
const BLOCKED_CHAT_PLACEHOLDER = "已拉黑，先递杯20块奶茶求放出来…";
const CALL_CHAT_PLACEHOLDER = "通话中：点下方快问，或打字/按麦立即秒回…";

const chatList = document.getElementById("chat-list") as HTMLDivElement;
const chatCountLabel = document.getElementById("chat-count-label") as HTMLParagraphElement;
const btnReset = document.getElementById("btn-reset") as HTMLButtonElement;
const chatResetBar = document.getElementById("chat-reset-bar") as HTMLDivElement;
const chatResetConfirmView = document.getElementById("chat-reset-confirm-view") as HTMLDivElement;
const chatResetUndoView = document.getElementById("chat-reset-undo-view") as HTMLDivElement;
const btnResetCancel = document.getElementById("btn-reset-cancel") as HTMLButtonElement;
const btnResetConfirm = document.getElementById("btn-reset-confirm") as HTMLButtonElement;
const btnResetUndo = document.getElementById("btn-reset-undo") as HTMLButtonElement;
const btnCloseDrawer = document.getElementById("btn-close-drawer") as HTMLButtonElement;
const btnDrawerDesktop = document.getElementById("btn-drawer-desktop") as HTMLButtonElement;
const btnDrawerMobile = document.getElementById("btn-drawer-mobile") as HTMLButtonElement;
const drawerCountDesktop = document.getElementById("drawer-count-desktop") as HTMLSpanElement;
const drawerCountMobile = document.getElementById("drawer-count-mobile") as HTMLSpanElement;
const drawerBackdrop = document.getElementById("drawer-backdrop") as HTMLDivElement;

const btnMuteDesktop = document.getElementById("btn-mute-desktop") as HTMLButtonElement;
const muteLabelDesktop = document.getElementById("mute-label-desktop") as HTMLSpanElement;
const btnMuteMobile = document.getElementById("btn-mute-mobile") as HTMLButtonElement;
const btnVoiceDesktop = document.getElementById("btn-voice-desktop") as HTMLButtonElement;
const btnVoiceMobile = document.getElementById("btn-voice-mobile") as HTMLButtonElement;
const btnShareDesktop = document.getElementById("btn-share-desktop") as HTMLButtonElement | null;
const btnShareMobile = document.getElementById("btn-share-mobile") as HTMLButtonElement | null;
const shareModalEl = document.getElementById("share-modal") as HTMLDivElement | null;

const voicePopover = document.getElementById("voice-popover") as HTMLDivElement;
const voicePopoverDesc = document.getElementById("voice-popover-desc") as HTMLParagraphElement;
const voiceSelect = document.querySelector<HTMLSelectElement>("#voice-select")!;
const btnCloseVoice = document.getElementById("btn-close-voice") as HTMLButtonElement;
const btnCancelVoice = document.getElementById("btn-cancel-voice") as HTMLButtonElement | null;
const btnTestVoice = document.getElementById("btn-test-voice") as HTMLButtonElement;
const btnSaveVoice = document.getElementById("btn-save-voice") as HTMLButtonElement;

const codexModal = document.getElementById("codex-modal") as HTMLDivElement;
const codexCount = document.getElementById("codex-count") as HTMLSpanElement;
const codexSearch = document.getElementById("codex-search") as HTMLInputElement;
const codexTabs = document.getElementById("codex-tabs") as HTMLDivElement;
const codexGrid = document.getElementById("codex-grid") as HTMLDivElement;
const btnCloseCodex = document.getElementById("btn-close-codex") as HTMLButtonElement;
const codexProgressText = document.getElementById("codex-progress-text") as HTMLSpanElement;
const codexProgressFill = document.getElementById("codex-progress-fill") as HTMLDivElement;
const codexUnlockFilters = document.getElementById("codex-unlock-filters") as HTMLDivElement;

const btnProfileDesktop = document.getElementById("btn-profile-desktop") as HTMLButtonElement;
const btnProfileMobile = document.getElementById("btn-profile-mobile") as HTMLButtonElement;
const beijingPeriodPill = document.getElementById("beijing-period-pill") as HTMLSpanElement;
const profileEntrySummary = document.getElementById("profile-entry-summary") as HTMLParagraphElement;

const profileModal = document.getElementById("profile-modal") as HTMLDivElement;
const btnCloseProfile = document.getElementById("btn-close-profile") as HTMLButtonElement;
const profilePeriodBadge = document.getElementById("profile-period-badge") as HTMLSpanElement;
const profileImpressionComment = document.getElementById("profile-impression-comment") as HTMLParagraphElement;
const profileImpressionTags = document.getElementById("profile-impression-tags") as HTMLDivElement;
const profileStatStreak = document.getElementById("profile-stat-streak") as HTMLElement;
const profileStatTotalDays = document.getElementById("profile-stat-total-days") as HTMLSpanElement;
const profileStatBlocked = document.getElementById("profile-stat-blocked") as HTMLElement;
const profileStatMilktea = document.getElementById("profile-stat-milktea") as HTMLElement;
const profileStatQuotes = document.getElementById("profile-stat-quotes") as HTMLElement;
const profileProgressPercent = document.getElementById("profile-progress-percent") as HTMLElement;
const profileProgressFill = document.getElementById("profile-progress-fill") as HTMLDivElement;
const btnProfileOpenCodex = document.getElementById("btn-profile-open-codex") as HTMLButtonElement;
const btnClearProfile = document.getElementById("btn-clear-profile") as HTMLButtonElement;
const profileClearConfirm = document.getElementById("profile-clear-confirm") as HTMLDivElement;
const btnClearProfileCancel = document.getElementById("btn-clear-profile-cancel") as HTMLButtonElement;
const btnClearProfileConfirm = document.getElementById("btn-clear-profile-confirm") as HTMLButtonElement;

const toastEl = document.getElementById("toast") as HTMLDivElement;

// ---------- Runtime State ----------
const persona: PersonaClientPack = personaClientRaw as PersonaClientPack;
const validQuoteIdSet = new Set(persona.iconicQuotes.map((q) => q.id));
const audio = new AudioEngine();
const loadResult = loadAndMigrateState(window.localStorage, new Date(), validQuoteIdSet);
const persisted = loadResult.state;
const pickTracker = new Map<string, number>();
const stageManager = setupStage(stage, handleTouchZone, showToast, persisted.accessories, values => {
  persisted.accessories = values;
  saveState(persisted);
});

type InteractionPhase = "idle" | "chatting" | "stt" | "tom_playback";
type CodexUnlockFilter = "all" | "unlocked" | "locked";

const REACTION_COOLDOWN_MS = 350;
const CHAT_DUPLICATE_DEBOUNCE_MS = 1500;
const VOICE_PREVIEW_COOLDOWN_MS = 1200;
const IDLE_CHATTER_DELAY_MS = 75_000;

const clientSessionId = getClientSessionId();
const chatThrottle = new BurstThrottle(3, 4000);
const sttThrottle = new BurstThrottle(2, 4000);

let interactionPhase: InteractionPhase = "idle";
let chatSessionEpoch = 0;
let isRecording = false;
let isMicTransitioning = false;
let activeMicSession: MicRecordingSession | null = null;
let toastTimer: number | null = null;
let emotionRevertTimer: number | null = null;
let idleChatterTimer: number | null = null;
let activeCodexCategory = "全部";
let activeCodexUnlockFilter: CodexUnlockFilter = "all";
let codexQuery = "";
const lastActionAtByKey = new Map<string, number>();
const lastTouchAtByZone = new Map<TouchZone, number>();
let lastChatSent = { text: "", at: 0 };
let lastVoicePreview = { voiceId: "", at: 0 };
let speakSeq = 0;
let currentBubbleMeta: string | null = null;
let currentTtsStatus: { state: TtsState; text: string } | null = null;
let currentVoiceSource: VoiceSourceInfo | null = null;
let currentTtsStateAttr: TtsState | null = null;
let liveCloneEnabled: boolean | null = null;
let healthFetchPromise: Promise<void> | null = null;
let voicePopoverSnapshot: { voiceId: string; muted: boolean } | null = null;
let resetBarMode: "hidden" | "confirm" | "undo" = "hidden";
const resetUndo = createResetUndoController(RESET_UNDO_TIMEOUT_MS);
let closeLoadedShareModal: (() => void) | null = null;

// Session-only in-memory combo & phone call states (never persisted to localStorage)
const COMBO_WINDOW_MS = 1800;
const COMBO_RAGE_THRESHOLD = 5;
const COMBO_RAGE_COOLDOWN_MS = 3200;

type ComboSource = TouchZone | "fortune" | "milktea" | "quote" | "qianyi";

const MEME_TEXT_MAP: Record<ComboSource, { texts: string[]; tone: MemeTone }> = {
  head: { texts: ["血压+1", "发型警告+1", "拉黑预警+5", "别摸头+1"], tone: "danger" },
  face: { texts: ["血压+1", "拉黑预警+5", "冒昧+1", "手拿开+1"], tone: "danger" },
  body: { texts: ["血压+1", "避嫌+1", "别晃了+1", "太闲+1"], tone: "neutral" },
  feet: { texts: ["痒死了+1", "太闲+1", "踢人预警+5", "笑死+1"], tone: "neutral" },
  fortune: { texts: ["财运+1", "收米+1", "盆满钵满", "暴富+1"], tone: "fortune" },
  milktea: { texts: ["功德+1", "奶茶续命", "拉黑-15%", "识相+1"], tone: "milktea" },
  qianyi: { texts: ["拉黑预警+5", "血压+10", "红牌警告", "作死+1"], tone: "danger" },
  quote: { texts: ["名场面+1", "嘴毒+1", "笑死+1", "真实+1"], tone: "neutral" },
};

const comboState: {
  lastTimestamp: number;
  comboCount: number;
  source: ComboSource | null;
  cooldownUntil: number;
  resetTimer: number | null;
} = {
  lastTimestamp: 0,
  comboCount: 0,
  source: null,
  cooldownUntil: 0,
  resetTimer: null,
};

const callState: {
  active: boolean;
  startedAt: number;
  timerId: number | null;
} = {
  active: false,
  startedAt: 0,
  timerId: null,
};

function isInteractionBusy(): boolean {
  return interactionPhase !== "idle";
}

function isCooldownActive<K>(tracker: Map<K, number>, key: K, cooldownMs = REACTION_COOLDOWN_MS): boolean {
  const now = Date.now();
  const prev = tracker.get(key);
  if (prev !== undefined && now - prev < cooldownMs) {
    return true;
  }
  tracker.set(key, now);
  return false;
}

function syncInteractionLockUI(): void {
  const blocked = persisted.blockRisk >= 100;
  const busy = isInteractionBusy();
  appShell.dataset.interactionPhase = interactionPhase;
  appShell.classList.toggle("is-interaction-busy", busy);
  stage.classList.toggle("is-interaction-busy", busy);
  stage.setAttribute("aria-busy", String(busy));

  chatForm.classList.toggle("is-blocked", blocked);
  setControlDisabled(chatInput, blocked);
  chatInput.placeholder = blocked
    ? BLOCKED_CHAT_PLACEHOLDER
    : callState.active
      ? CALL_CHAT_PLACEHOLDER
      : DEFAULT_CHAT_PLACEHOLDER;

  setControlDisabled(btnSend, blocked || busy);
  setControlDisabled(btnMic, blocked || busy);

  document.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    const action = btn.dataset.action;
    if (action === "milktea") {
      const disableMilktea = !blocked && busy;
      setControlDisabled(btn, disableMilktea);
      btn.classList.toggle("is-busy-disabled", disableMilktea);
      btn.classList.toggle("is-recovery", blocked);
      return;
    }
    if (action === "codex") {
      setControlDisabled(btn, blocked);
      btn.classList.remove("is-busy-disabled");
      return;
    }
    const disabled = blocked || busy;
    setControlDisabled(btn, disabled);
    btn.classList.toggle("is-busy-disabled", !blocked && busy);
  });

  starterRow.querySelectorAll<HTMLButtonElement>(".starter-chip").forEach((chip) => {
    setControlDisabled(chip, blocked || busy);
    chip.classList.toggle("is-busy-disabled", !blocked && busy);
  });

  stage.querySelectorAll<HTMLButtonElement>(".hit-zone[data-zone]").forEach((zoneBtn) => {
    setControlDisabled(zoneBtn, busy);
    zoneBtn.classList.toggle("is-busy-disabled", busy);
  });

  codexGrid.querySelectorAll<HTMLButtonElement>(".quote-card").forEach((card) => {
    setControlDisabled(card, blocked || busy);
    card.classList.toggle("is-busy-disabled", !blocked && busy);
  });

  chatList.querySelectorAll<HTMLButtonElement>(".msg-retry-btn").forEach((retryBtn) => {
    setControlDisabled(retryBtn, blocked || busy);
  });
}

function setInteractionPhase(nextPhase: InteractionPhase): void {
  interactionPhase = nextPhase;
  syncInteractionLockUI();
}

audio.setSessionId(clientSessionId);
audio.setMuted(persisted.muted);
audio.setPreferredVoice(persisted.voiceURI);

// ---------- UI Helpers ----------
function showToast(message: string, ms = 2600): void {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.add("hidden");
  }, ms);
}

function setEmotion(emotion: Emotion, autoRevertMs = 0): void {
  stageManager.setEmotion(emotion);
  if (emotionRevertTimer !== null) {
    window.clearTimeout(emotionRevertTimer);
    emotionRevertTimer = null;
  }
  if (autoRevertMs > 0 && emotion !== "idle" && persisted.blockRisk < 100) {
    emotionRevertTimer = window.setTimeout(() => {
      if (persisted.blockRisk < 100 && !stageManager.isSpeaking) {
        stageManager.setEmotion("idle");
      }
    }, autoRevertMs);
  }
}

function triggerDangerFlash(): void {
  dangerFlash.classList.remove("is-flashing");
  void dangerFlash.offsetWidth;
  dangerFlash.classList.add("is-flashing");
}

function renderSpeechMeta(): void {
  if (!currentBubbleMeta && !currentTtsStatus && !currentVoiceSource) {
    speechMeta.replaceChildren();
    speechMeta.classList.add("hidden");
    speechMeta.removeAttribute("data-tts-state");
    speechMeta.removeAttribute("data-voice-source");
    return;
  }

  speechMeta.replaceChildren();
  if (currentBubbleMeta) {
    const metaSpan = document.createElement("span");
    metaSpan.className = "speech-meta-text";
    metaSpan.textContent = currentBubbleMeta;
    speechMeta.appendChild(metaSpan);
  }
  if (currentVoiceSource) {
    const sourceBadge = document.createElement("span");
    sourceBadge.className = `speech-voice-source is-${currentVoiceSource.kind}`;
    sourceBadge.setAttribute("aria-label", currentVoiceSource.detail);
    sourceBadge.title = currentVoiceSource.detail;
    const dot = document.createElement("span");
    dot.className = "voice-source-dot";
    dot.setAttribute("aria-hidden", "true");
    sourceBadge.appendChild(dot);
    sourceBadge.appendChild(document.createTextNode(currentVoiceSource.label));
    speechMeta.appendChild(sourceBadge);
    speechMeta.dataset.voiceSource = currentVoiceSource.kind;
  } else {
    speechMeta.removeAttribute("data-voice-source");
  }
  if (currentTtsStatus) {
    const statusSpan = document.createElement("span");
    statusSpan.className = `speech-tts-status is-${currentTtsStatus.state}`;
    if (currentTtsStatus.state === "loading") {
      const spinner = document.createElement("span");
      spinner.className = "tts-spinner";
      spinner.setAttribute("aria-hidden", "true");
      statusSpan.appendChild(spinner);
    }
    statusSpan.appendChild(document.createTextNode(currentTtsStatus.text));
    speechMeta.appendChild(statusSpan);
  }
  if (currentTtsStateAttr) {
    speechMeta.dataset.ttsState = currentTtsStateAttr;
  } else {
    speechMeta.removeAttribute("data-tts-state");
  }
  speechMeta.classList.remove("hidden");
}

function updateSpeechBubble(text: string, metaText?: string | null): void {
  speakSeq += 1;
  currentBubbleMeta = metaText ?? null;
  currentTtsStatus = null;
  currentVoiceSource = null;
  currentTtsStateAttr = null;

  speechTyping.classList.add("hidden");
  speechText.classList.remove("hidden");
  speechText.textContent = text;
  renderSpeechMeta();

  speechBubbleWrap.classList.remove("pop");
  void speechBubbleWrap.offsetWidth;
  speechBubbleWrap.classList.add("pop");
}

function setTypingBubble(active: boolean): void {
  if (active) {
    speakSeq += 1;
    currentTtsStatus = null;
    currentVoiceSource = null;
    currentTtsStateAttr = null;
    speechText.classList.add("hidden");
    speechMeta.classList.add("hidden");
    speechTyping.classList.remove("hidden");
  } else {
    speechTyping.classList.add("hidden");
    speechText.classList.remove("hidden");
  }
}

function endLipSync(): void {
  stageManager.setSpeaking(false);
  stageManager.setMouthPulse(false, 0);
}

function speakWithLipSync(
  text: string,
  baseEmotion: Emotion,
  options?: {
    voiceOverride?: string;
    ignoreMute?: boolean;
    updateMeta?: boolean;
    staticOnly?: boolean;
  },
): void {
  endLipSync();
  const updateMeta = options?.updateMeta !== false;
  const mySeq = updateMeta ? ++speakSeq : speakSeq;
  if (updateMeta) {
    currentTtsStatus = null;
    currentVoiceSource = null;
    currentTtsStateAttr = null;
    renderSpeechMeta();
  }
  audio.speak(
    text,
    {
      onStart: () => stageManager.setSpeaking(true),
      onMouthPulse: (open, level) => stageManager.setMouthPulse(open, level),
      onStateChange: updateMeta
        ? (state, engine) => {
            if (mySeq !== speakSeq) return;
            if (state === "loading") {
              currentTtsStatus = { state: "loading", text: "语音合成中…" };
              currentVoiceSource = null;
              currentTtsStateAttr = "loading";
            } else if (state === "playing") {
              currentTtsStatus = null;
              currentVoiceSource = resolveVoiceSource("playing", engine);
              currentTtsStateAttr = "playing";
            } else if (state === "fallback") {
              currentTtsStatus = null;
              currentVoiceSource = resolveVoiceSource("fallback", engine);
              currentTtsStateAttr = "fallback";
            } else if (state === "silent") {
              currentVoiceSource = null;
              if (engine === "visual-only") {
                currentTtsStatus = { state: "silent", text: "无声口型模式" };
                currentTtsStateAttr = "silent";
              } else {
                currentTtsStatus = null;
                currentTtsStateAttr = null;
              }
            }
            renderSpeechMeta();
          }
        : undefined,
      onRateLimit: (retryAfterSec, message) => {
        if (updateMeta && mySeq !== speakSeq) return;
        showToast(
          message || `语音合成太频繁，已切至兜底音色，请 ${retryAfterSec} 秒后再试。`,
          3000,
        );
      },
      onEnd: () => {
        endLipSync();
        if (updateMeta && mySeq === speakSeq && currentTtsStatus?.state === "loading") {
          currentTtsStatus = null;
          if (!currentVoiceSource) {
            currentTtsStateAttr = null;
          }
          renderSpeechMeta();
        }
      },
    },
    {
      emotion: baseEmotion,
      voiceOverride: options?.voiceOverride,
      ignoreMute: options?.ignoreMute,
      staticOnly: options?.staticOnly,
    },
  );
}

function cancelActiveMicRecording(): void {
  if (activeMicSession) {
    const session = activeMicSession;
    activeMicSession = null;
    try {
      session.cancel();
    } catch {
      // Ignore errors while aborting an active recording session
    }
  }
  if (isRecording) {
    isRecording = false;
    btnMic.classList.remove("is-recording");
    micBars.classList.add("hidden");
    updateMicBars(0);
  }
}

function setControlDisabled(
  el: HTMLButtonElement | HTMLInputElement,
  disabled: boolean,
  ariaDisabled = disabled,
): void {
  el.disabled = disabled;
  if (ariaDisabled) {
    el.setAttribute("aria-disabled", "true");
  } else {
    el.removeAttribute("aria-disabled");
  }
}

function syncBlockedControls(blocked: boolean): void {
  if (blocked) {
    cancelActiveMicRecording();
    closeCodexModal();
    interactionPhase = "idle";
    if (speechTyping.firstElementChild) {
      speechTyping.firstElementChild.textContent = "向前正在输入";
    }
    setTypingBubble(false);
  }

  syncInteractionLockUI();
}

function syncMeters(): void {
  const blocked = persisted.blockRisk >= 100;
  const emoji = moodEmoji(persisted.mood, blocked);

  moodDisplayDesktop.textContent = `${emoji} ${persisted.mood}`;
  moodDisplayMobile.textContent = `${emoji} ${persisted.mood}`;
  moodFillDesktop.style.width = `${persisted.mood}%`;
  moodBarRole.setAttribute("aria-valuenow", String(persisted.mood));

  const riskLevelClass =
    persisted.blockRisk >= 75 ? "danger" : persisted.blockRisk >= 45 ? "warn" : "";

  riskDisplayDesktop.textContent = `${persisted.blockRisk}%`;
  riskDisplayMobile.textContent = `${persisted.blockRisk}%`;
  riskFillDesktop.style.width = `${persisted.blockRisk}%`;
  riskFillMobile.style.width = `${persisted.blockRisk}%`;
  riskBarRole.setAttribute("aria-valuenow", String(persisted.blockRisk));

  for (const el of [
    riskFillDesktop,
    riskFillMobile,
    riskDisplayDesktop,
    riskDisplayMobile,
    riskHintMobile,
  ]) {
    el.classList.remove("warn", "danger");
    if (riskLevelClass) el.classList.add(riskLevelClass);
  }
  const hintText = riskHintText(persisted.blockRisk);
  riskHint.textContent = hintText;
  riskHintMobile.textContent = hintText;

  stageManager.setBlocked(blocked);
  if (blocked) {
    blockOverlay.classList.remove("hidden");
    blockLastMsg.textContent = persisted.lastRejectedMsg || "前姨在干嘛呢？";
    if (!blockEggNote.textContent && persona) {
      const notes = getEffectiveBlockEggMessages(
        persona.blockEggMessages,
        activeSeasonalPack,
      ).slice(1);
      blockEggNote.textContent =
        notes.length > 0 ? pickNonRepeating(notes, "blockNote", pickTracker) : "";
    }
    setEmotion("annoyed");
  } else {
    blockOverlay.classList.add("hidden");
  }

  syncBlockedControls(blocked);
}

function applyDeltas(blockRiskDelta: number, moodDelta: number): boolean {
  const wasBlocked = persisted.blockRisk >= 100;
  persisted.blockRisk = clamp(persisted.blockRisk + blockRiskDelta, 0, 100);
  persisted.mood = clamp(persisted.mood + moodDelta, 0, 100);
  syncMeters();
  saveState(persisted);

  if (!wasBlocked && persisted.blockRisk >= 100) {
    persisted.stats.blockCount += 1;
    persisted.profile.blockedCount += 1;
    syncProfileUI();
    saveState(persisted);
    endCallMode({ playHangupLine: false, silent: true });
    resetComboState(true);
    audio.playBlockAlarm();
    stageManager.triggerReaction("blocked");
    appendMessage({
      role: "system",
      content: "消息已发出，但被对方拒收了。",
    });
    if (persona) {
      const notes = getEffectiveBlockEggMessages(
        persona.blockEggMessages,
        activeSeasonalPack,
      ).slice(1);
      blockEggNote.textContent =
        notes.length > 0 ? pickNonRepeating(notes, "blockNote", pickTracker) : "";
    }
    return true;
  }
  return false;
}

// ---------- Beijing Time Greetings, Idle Chatter & Profile UI ----------
function pickTimeGreeting(period: BeijingPeriod): TimeGreetingItem {
  const pool = persona.timeGreetings?.[period];
  if (pool && pool.length > 0) {
    return pickNonRepeating(pool, `greeting:${period}`, pickTracker);
  }
  return { text: "别烦我，有话快说。", emotion: "idle" };
}

function pickTimeIdleChatter(period: BeijingPeriod): TimeGreetingItem | null {
  const pool = persona.timeIdleChatter?.[period];
  if (!pool || pool.length === 0) return null;
  return pickNonRepeating(pool, `idle:${period}`, pickTracker);
}

function recordQuoteUnlock(quoteId: string | null, silent = false): boolean {
  if (!quoteId) return false;
  const newlyUnlocked = unlockQuoteInProfile(persisted.profile, quoteId);
  if (!newlyUnlocked) return false;
  saveState(persisted);
  syncProfileUI();
  if (!codexModal.classList.contains("hidden")) {
    renderCodexGrid();
  }
  if (!silent) {
    const unlockedCount = persisted.profile.unlockedQuoteIds.length;
    const total = persona.iconicQuotes.length;
    showToast(`点亮新名场面（${unlockedCount} / ${total}）`);
  }
  return true;
}

function tryUnlockQuoteFromReply(replyText: string, catchphraseHint?: string | null): void {
  const matchedId = findMatchingQuoteId(replyText, persona.iconicQuotes, catchphraseHint);
  if (matchedId) {
    recordQuoteUnlock(matchedId);
  }
}

function syncProfileUI(): void {
  const nowInfo = getBeijingDateInfo();
  const totalQuotes = persona.iconicQuotes.length;
  const summary = getImpressionSummary(persisted.profile, nowInfo.period, totalQuotes);

  beijingPeriodPill.textContent = nowInfo.periodLabel;
  profileEntrySummary.textContent = `连续 ${persisted.profile.streakDays} 天 · 奶茶 ${persisted.profile.milkteaCount} 杯 · 图鉴 ${summary.unlockedCount}/${totalQuotes}`;

  profilePeriodBadge.textContent = `北京时间 ${nowInfo.timeText} · ${nowInfo.periodLabel}`;
  profileImpressionComment.textContent = summary.comment;
  profileImpressionTags.replaceChildren();
  for (const tag of summary.tags) {
    const span = document.createElement("span");
    span.className = "profile-tag";
    span.textContent = tag;
    profileImpressionTags.appendChild(span);
  }

  profileStatStreak.textContent = `${persisted.profile.streakDays} 天`;
  profileStatTotalDays.textContent = `累计来访 ${persisted.profile.totalVisitDays} 天`;
  profileStatBlocked.textContent = `${persisted.profile.blockedCount} 次`;
  profileStatMilktea.textContent = `${persisted.profile.milkteaCount} 杯`;
  profileStatQuotes.textContent = `${summary.unlockedCount} / ${totalQuotes}`;
  profileProgressPercent.textContent = `${summary.percent}%`;
  profileProgressFill.style.width = `${summary.percent}%`;

  codexProgressText.textContent = `已点亮 ${summary.unlockedCount} / ${totalQuotes}`;
  codexProgressFill.style.width = `${summary.percent}%`;
}

function openProfileModal(): void {
  profileClearConfirm.classList.add("hidden");
  syncProfileUI();
  profileModal.classList.remove("hidden");
}

function closeProfileModal(): void {
  profileClearConfirm.classList.add("hidden");
  profileModal.classList.add("hidden");
}

function scheduleIdleChatter(): void {
  if (idleChatterTimer !== null) {
    window.clearTimeout(idleChatterTimer);
    idleChatterTimer = null;
  }
  idleChatterTimer = window.setTimeout(() => {
    idleChatterTimer = null;
    const canSpeakIdle =
      document.visibilityState !== "hidden" &&
      persisted.blockRisk < 100 &&
      !isInteractionBusy() &&
      !callState.active &&
      !persisted.tomMode &&
      codexModal.classList.contains("hidden") &&
      profileModal.classList.contains("hidden");
    if (canSpeakIdle) {
      const nowInfo = getBeijingDateInfo();
      const picked = pickTimeIdleChatter(nowInfo.period);
      if (picked) {
        setEmotion(picked.emotion, 4200);
        updateSpeechBubble(picked.text, `北京时间 · ${nowInfo.periodLabel}`);
      }
    }
  }, IDLE_CHATTER_DELAY_MS);
}

function syncMuteUI(): void {
  const muted = audio.isMuted();
  muteLabelDesktop.textContent = muted ? "静音" : "有声";
  document.querySelectorAll(".icon-sound-on").forEach((el) => {
    el.classList.toggle("hidden", muted);
  });
  document.querySelectorAll(".icon-sound-off").forEach((el) => {
    el.classList.toggle("hidden", !muted);
  });
}

function syncTomUI(): void {
  const active = persisted.tomMode;
  document.querySelectorAll<HTMLButtonElement>('[data-action="tom"]').forEach((btn) => {
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  tomStatusDesktop.classList.toggle("hidden", !active);
  tomStagePill.classList.toggle("hidden", !active);
  btnMic.classList.toggle("is-tom", active);
  if (active) {
    tomStageText.textContent = "复读机已开启 · 点麦克风录完变声学舌";
  }
}

function formatCallDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function updateCallDurationLabel(): void {
  if (!callState.active) return;
  const elapsed = Date.now() - callState.startedAt;
  callStageText.textContent = `通话中 · ${formatCallDuration(elapsed)} · 快问快答`;
}

function syncCallUI(): void {
  const active = callState.active;
  document.querySelectorAll<HTMLButtonElement>('[data-action="call"]').forEach((btn) => {
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  callStatusDesktop.classList.toggle("hidden", !active);
  callStagePill.classList.toggle("hidden", !active);
  chatInput.placeholder =
    persisted.blockRisk >= 100
      ? BLOCKED_CHAT_PLACEHOLDER
      : active
        ? CALL_CHAT_PLACEHOLDER
        : DEFAULT_CHAT_PLACEHOLDER;
  if (active) {
    updateCallDurationLabel();
  }
  renderStarterPrompts();
}

function resetComboState(clearNodes = false): void {
  if (comboState.resetTimer !== null) {
    window.clearTimeout(comboState.resetTimer);
    comboState.resetTimer = null;
  }
  comboState.lastTimestamp = 0;
  comboState.comboCount = 0;
  comboState.source = null;
  comboState.cooldownUntil = 0;
  if (clearNodes) {
    clearFloatingMemeTexts(fxLayer);
  }
}

function getStageActionAnchor(): { x: number; y: number } {
  const rect = fxLayer.getBoundingClientRect();
  const jitterX = (Math.random() - 0.5) * rect.width * 0.28;
  const jitterY = (Math.random() - 0.5) * rect.height * 0.1;
  return {
    x: rect.left + rect.width * 0.5 + jitterX,
    y: rect.top + rect.height * 0.42 + jitterY,
  };
}

function advanceCombo(source: ComboSource, clientX: number, clientY: number): boolean {
  if (persisted.blockRisk >= 100) return false;
  const now = Date.now();
  if (comboState.lastTimestamp > 0 && now - comboState.lastTimestamp <= COMBO_WINDOW_MS) {
    comboState.comboCount += 1;
  } else {
    comboState.comboCount = 1;
  }
  comboState.lastTimestamp = now;
  comboState.source = source;

  if (comboState.resetTimer !== null) {
    window.clearTimeout(comboState.resetTimer);
  }
  comboState.resetTimer = window.setTimeout(() => {
    comboState.comboCount = 0;
    comboState.lastTimestamp = 0;
    comboState.source = null;
    comboState.resetTimer = null;
  }, COMBO_WINDOW_MS + 20);

  if (comboState.comboCount >= COMBO_RAGE_THRESHOLD && now >= comboState.cooldownUntil) {
    const hitCount = comboState.comboCount;
    comboState.comboCount = 0;
    comboState.lastTimestamp = 0;
    comboState.cooldownUntil = now + COMBO_RAGE_COOLDOWN_MS;
    if (comboState.resetTimer !== null) {
      window.clearTimeout(comboState.resetTimer);
      comboState.resetTimer = null;
    }

    triggerDangerFlash();
    audio.playComboRageAlarm();
    spawnFloatingMemeText(fxLayer, clientX, clientY, "红温暴走", {
      comboCount: hitCount,
      tone: "rage",
      isRage: true,
    });

    const ragePool =
      persona.comboRagePool && persona.comboRagePool.length > 0
        ? persona.comboRagePool
        : persona.touchReactions.face;
    const picked = pickNonRepeating(ragePool, "combo:rage", pickTracker);
    performReaction(picked, {
      meta: `5 连戳 · 红温暴走 x${hitCount}`,
      logPrefix: "连续狂戳触发了向前的红温暴走彩蛋",
      autoRevertMs: 5200,
      staticOnly: true,
    });
    return true;
  }

  audio.playComboTap(comboState.comboCount);
  const cfg = MEME_TEXT_MAP[source];
  const memeText = pickNonRepeating(cfg.texts, `meme:${source}`, pickTracker);
  spawnFloatingMemeText(fxLayer, clientX, clientY, memeText, {
    comboCount: comboState.comboCount,
    tone: cfg.tone,
  });
  return false;
}

function cancelActiveRecording(): void {
  if (!isRecording && !activeMicSession) return;
  isRecording = false;
  btnMic.classList.remove("is-recording");
  micBars.classList.add("hidden");
  updateMicBars(0);
  if (activeMicSession) {
    try {
      activeMicSession.cancel();
    } catch {
      // Ignore cancel errors
    }
    activeMicSession = null;
  }
}

function enterCallMode(): void {
  if (persisted.blockRisk >= 100) {
    audio.playBlockAlarm();
    showToast("已拉黑，先点「求放出来」递杯奶茶。");
    return;
  }
  audio.unlock();

  if (persisted.tomMode) {
    persisted.tomMode = false;
    syncTomUI();
    saveState(persisted);
  }
  cancelActiveRecording();

  callState.active = true;
  callState.startedAt = Date.now();
  if (callState.timerId !== null) {
    window.clearInterval(callState.timerId);
  }
  callState.timerId = window.setInterval(updateCallDurationLabel, 1000);
  syncCallUI();

  audio.playPhoneRing();
  const prewarmTexts = [
    "别烦我，有话快说。",
    ...(persona.quickCallPool ?? []).map((item) => item.text),
    ...(persona.quickCallHangupPool ?? []).map((item) => item.text),
  ];
  void audio.prewarmStaticClips(prewarmTexts);

  stageManager.triggerTapBounce();
  setEmotion("talk", 4500);
  updateSpeechBubble("别烦我，有话快说。", "📞 已接通 · 快问快答");
  appendMessage({ role: "system", content: "已接通向前的语音电话（本地真声零延迟秒回）" });
  appendMessage({
    role: "assistant",
    content: "别烦我，有话快说。",
    emotion: "talk",
    meta: "通话接通",
  });
  speakWithLipSync("别烦我，有话快说。", "talk", { staticOnly: true });
}

function endCallMode(options?: { playHangupLine?: boolean; silent?: boolean }): void {
  if (!callState.active) return;
  if (callState.timerId !== null) {
    window.clearInterval(callState.timerId);
    callState.timerId = null;
  }
  callState.active = false;
  callState.startedAt = 0;
  cancelActiveRecording();
  syncCallUI();

  if (!options?.silent) {
    audio.playPhoneHangup();
  }
  if (options?.playHangupLine && persisted.blockRisk < 100) {
    const hangupPool =
      persona.quickCallHangupPool && persona.quickCallHangupPool.length > 0
        ? persona.quickCallHangupPool
        : persona.quickCallPool;
    const picked = pickNonRepeating(hangupPool, "call:hangup", pickTracker);
    performReaction(picked, {
      meta: "📞 已挂断电话",
      logPrefix: "你挂断了电话",
      autoRevertMs: 4200,
      staticOnly: true,
    });
  }
}

function handleQuickCallQuestion(question: string, viaVoice = false): void {
  if (persisted.blockRisk >= 100) {
    persisted.lastRejectedMsg = question;
    blockLastMsg.textContent = question;
    appendMessage({ role: "user", content: question, rejected: true, viaVoice });
    appendMessage({ role: "system", content: "消息已发出，但被对方拒收了。" });
    audio.playBlockAlarm();
    saveState(persisted);
    chatInput.value = "";
    return;
  }

  audio.unlock();
  chatInput.value = "";
  persisted.lastRejectedMsg = question;
  appendMessage({ role: "user", content: question, viaVoice });

  const pool =
    persona.quickCallPool && persona.quickCallPool.length > 0
      ? persona.quickCallPool
      : persona.touchReactions.head;
  const picked = pickNonRepeating(pool, "call:reply", pickTracker);

  stageManager.triggerTapBounce();
  setEmotion(picked.emotion, 4200);
  updateSpeechBubble(picked.text, "📞 通话秒回");
  appendMessage({
    role: "assistant",
    content: picked.text,
    emotion: picked.emotion,
    meta: "通话秒回",
  });

  const justBlocked = applyDeltas(picked.blockRiskDelta, picked.moodDelta);
  if (!justBlocked) {
    speakWithLipSync(picked.text, picked.emotion, { staticOnly: true });
  }
}

function syncDrawerUI(): void {
  const isExpanded = !persisted.drawerCollapsed;
  appShell.classList.toggle("drawer-collapsed", persisted.drawerCollapsed);
  btnDrawerDesktop.classList.toggle("is-active", isExpanded);
  btnDrawerDesktop.setAttribute("aria-expanded", String(isExpanded));
  btnDrawerDesktop.setAttribute("aria-pressed", String(isExpanded));
}

function hideResetBar(): void {
  resetBarMode = "hidden";
  chatResetBar.classList.add("hidden");
  chatResetConfirmView.classList.add("hidden");
  chatResetUndoView.classList.add("hidden");
  btnReset.setAttribute("aria-expanded", "false");
}

function clearActiveResetUndo(): void {
  const hadUndo = resetUndo.clear();
  if (hadUndo && resetBarMode === "undo") {
    hideResetBar();
  }
}

function showResetConfirmBar(): void {
  resetUndo.clear();
  resetBarMode = "confirm";
  chatResetBar.dataset.mode = "confirm";
  chatResetBar.classList.remove("hidden");
  chatResetConfirmView.classList.remove("hidden");
  chatResetUndoView.classList.add("hidden");
  btnReset.setAttribute("aria-expanded", "true");
}

function showResetUndoBar(): void {
  resetBarMode = "undo";
  chatResetBar.dataset.mode = "undo";
  chatResetBar.classList.remove("hidden");
  chatResetConfirmView.classList.add("hidden");
  chatResetUndoView.classList.remove("hidden");
  btnReset.setAttribute("aria-expanded", "false");
}

function collapseResetConfirmIfOpen(): void {
  if (resetBarMode === "confirm") {
    hideResetBar();
  }
}

function appendMessage(
  msg: Omit<UiMessage, "id" | "timestamp"> & { timestamp?: number },
  options?: { countInteraction?: boolean },
): UiMessage {
  clearActiveResetUndo();
  const entry: UiMessage = {
    id: makeId(),
    timestamp: msg.timestamp ?? Date.now(),
    ...msg,
  };
  persisted.messages.push(entry);
  if (persisted.messages.length > 40) {
    persisted.messages = persisted.messages.slice(-40);
  }
  if (options?.countInteraction !== false && msg.role !== "system") {
    persisted.stats.totalInteractions += 1;
  }
  renderChatList();
  saveState(persisted);
  return entry;
}

function renderChatList(): void {
  chatList.innerHTML = "";
  const interactiveCount = persisted.messages.filter((m) => m.role !== "system").length;
  chatCountLabel.textContent = `已互动 ${interactiveCount} 条`;
  const countText = String(interactiveCount);
  for (const badge of [drawerCountDesktop, drawerCountMobile]) {
    badge.textContent = countText;
    badge.classList.toggle("hidden", interactiveCount === 0);
  }
  const busy = isInteractionBusy();

  for (const msg of persisted.messages) {
    const isFailed = msg.role === "user" && msg.status === "failed";
    const isSending = msg.role === "user" && msg.status === "sending";

    const row = document.createElement("div");
    row.className = `msg-row ${msg.role}`;
    if (isFailed) row.classList.add("is-failed");
    if (isSending) row.classList.add("is-sending");
    row.dataset.msgId = msg.id;
    if (msg.status) row.dataset.msgStatus = msg.status;

    const wrap = document.createElement("div");
    wrap.className = "msg-bubble-wrap";

    if (msg.role === "user" && (msg.rejected || isFailed)) {
      const excl = document.createElement("span");
      excl.className = isFailed ? "wx-excl wx-excl-failed" : "wx-excl";
      excl.textContent = "!";
      excl.title = isFailed ? "发送失败" : "消息被拒收";
      excl.setAttribute("aria-hidden", "true");
      wrap.appendChild(excl);
    }

    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";
    bubble.textContent = msg.viaVoice ? `🎤 ${msg.content}` : msg.content;
    if (isFailed) {
      bubble.title = "点击可回到输入框编辑";
      bubble.addEventListener("click", () => {
        chatInput.value = msg.content;
        chatInput.focus();
      });
    }
    wrap.appendChild(bubble);
    row.appendChild(wrap);

    if (isFailed) {
      const failedRow = document.createElement("div");
      failedRow.className = "msg-failed-row";

      const failedHint = document.createElement("span");
      failedHint.className = "msg-failed-hint";
      failedHint.textContent = "发送失败，未计入对话";
      failedRow.appendChild(failedHint);

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "msg-retry-btn";
      retryBtn.textContent = "重发";
      setControlDisabled(retryBtn, persisted.blockRisk >= 100 || busy);
      retryBtn.setAttribute("aria-label", "重发这条消息");
      retryBtn.addEventListener("click", () => {
        void retryFailedMessage(msg.id);
      });
      failedRow.appendChild(retryBtn);
      row.appendChild(failedRow);
    }

    if (msg.role !== "system") {
      const meta = document.createElement("span");
      meta.className = "msg-meta";
      if (isSending) {
        meta.textContent = `${formatTime(msg.timestamp)} · 发送中…`;
      } else {
        meta.textContent = msg.meta ? `${formatTime(msg.timestamp)} · ${msg.meta}` : formatTime(msg.timestamp);
      }
      row.appendChild(meta);
    }
    chatList.appendChild(row);
  }
  chatList.scrollTop = chatList.scrollHeight;
}

function triggerStageFx(fx?: SeasonalFxKey): void {
  if (fx === "coin") {
    spawnCoinRain(fxLayer, 26);
    audio.playCoinRain();
  } else if (fx === "milktea") {
    spawnMilkTeaRain(fxLayer, 14);
    audio.playMilkTea();
  } else if (fx === "danger") {
    triggerDangerFlash();
    audio.playDangerPing();
  } else if (fx === "sparkle") {
    audio.playSparkle();
  } else if (fx === "firework") {
    spawnFireworkBurst(fxLayer, 24);
    audio.playSparkle();
  } else if (fx === "redpacket") {
    spawnRedPacketRain(fxLayer, 18);
    audio.playCoinRain();
  } else if (fx === "coin_redpacket") {
    spawnCoinRain(fxLayer, 14);
    spawnRedPacketRain(fxLayer, 14);
    audio.playCoinRain();
  }
}

function performReaction(
  item: ReactionItem,
  options?: {
    meta?: string | null;
    fx?: SeasonalFxKey;
    logPrefix?: string;
    autoRevertMs?: number;
    reactionCue?: ReactionCue;
    staticOnly?: boolean;
  },
): void {
  triggerStageFx(options?.fx);

  stageManager.triggerTapBounce();
  if (options?.reactionCue) {
    stageManager.triggerReaction(options.reactionCue);
  }
  setEmotion(item.emotion, options?.autoRevertMs ?? 4800);
  updateSpeechBubble(item.text, options?.meta ?? null);

  if (options?.logPrefix) {
    appendMessage({ role: "system", content: options.logPrefix });
  }
  appendMessage({
    role: "assistant",
    content: item.text,
    emotion: item.emotion,
    meta: options?.meta ?? undefined,
  });

  const justBlocked = applyDeltas(item.blockRiskDelta, item.moodDelta);
  if (!justBlocked) {
    speakWithLipSync(item.text, item.emotion, { staticOnly: Boolean(options?.staticOnly) });
  }
}

function performQuote(quote: IconicQuote): void {
  recordQuoteUnlock(quote.id);
  const meta = `${quote.date} · ${quote.category} · ${quote.scene}`;
  persisted.stats.quoteCount += 1;
  audio.playSparkle();
  stageManager.triggerTapBounce();
  setEmotion(quote.emotion, 6000);
  updateSpeechBubble(quote.text, meta);
  appendMessage({
    role: "assistant",
    content: quote.text,
    emotion: quote.emotion,
    meta: `${quote.date} · ${quote.category}`,
  });
  speakWithLipSync(quote.text, quote.emotion);
}

/**
 * 构建当前分享卡片载荷并通过动态 import 按需加载分享引擎，保持首屏零体积膨胀。
 */
async function openShareCard(
  initialTemplate: ShareCardTemplate,
  overrides?: Partial<Pick<ShareCardPayload, "quoteText" | "quoteCategory" | "quoteDate" | "quoteScene" | "emotion">>,
): Promise<void> {
  const bubbleQuote = (speechText.textContent || "").trim() || "别烦我，有话快说。";
  const siteUrl =
    typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? `${window.location.origin}${window.location.pathname}`
      : "https://xiangqian.jjboy.de5.net/";

  const payload: ShareCardPayload = {
    quoteText: overrides?.quoteText ?? bubbleQuote,
    quoteCategory: overrides?.quoteCategory ?? (currentBubbleMeta ? "舞台名场面" : "向前金句"),
    quoteDate: overrides?.quoteDate,
    quoteScene: overrides?.quoteScene ?? currentBubbleMeta ?? undefined,
    rejectedMessage: persisted.lastRejectedMsg || "前姨在干嘛呢？",
    blockNote: (blockEggNote.textContent || "").trim() || undefined,
    emotion: overrides?.emotion ?? stageManager.currentEmotion,
    mood: persisted.mood,
    blockRisk: persisted.blockRisk,
    stats: {
      ...persisted.stats,
      blockCount: Math.max(persisted.stats.blockCount, persisted.profile.blockedCount),
      milkTeaCount: Math.max(persisted.stats.milkTeaCount, persisted.profile.milkteaCount),
      quoteCount: Math.max(persisted.stats.quoteCount, persisted.profile.unlockedQuoteIds.length),
    },
    siteUrl,
  };

  try {
    const mod = await import("./share/shareModal");
    closeLoadedShareModal = mod.closeShareCardModal;
    await mod.openShareCardModal({
      initialTemplate,
      payload,
      captureAvatarFrame: () => stageManager.captureFrame(),
      notify: showToast,
    });
  } catch {
    showToast("分享卡片模块加载失败，请稍后重试。");
  }
}

// ---------- Body Hit Zones ----------
function handleTouchZone(zone: TouchZone, clientX: number, clientY: number): void {
  if (isInteractionBusy()) return;
  if (isCooldownActive(lastTouchAtByZone, zone)) return;

  if (persisted.blockRisk >= 100) {
    audio.playBlockAlarm();
    stageManager.triggerReaction("blocked");
    showToast("已经被拉黑了，先递杯奶茶求放出。");
    return;
  }

  const accent =
    zone === "head" ? "#f4c542" : zone === "face" ? "#fb7185" : zone === "body" ? "#fde047" : "#f97316";
  spawnTapBurst(fxLayer, clientX, clientY, accent);
  audio.playTap(zone);

  if (advanceCombo(zone, clientX, clientY)) {
    return;
  }

  let reactionCue: ReactionCue | undefined;
  if (zone === "face") {
    const rect = stage.getBoundingClientRect();
    const midX = rect.width > 0 ? rect.left + rect.width / 2 : window.innerWidth / 2;
    reactionCue = clientX < midX ? "pokeLeft" : "pokeRight";
  }

  const pool = persona.touchReactions[zone];
  const picked = pickNonRepeating(pool, `touch:${zone}`, pickTracker);
  performReaction(picked, { autoRevertMs: 4200, reactionCue });
}

// ---------- Core Actions ----------
function handleAction(action: string): void {
  if (persisted.blockRisk >= 100) {
    if (action === "milktea") {
      handleUnblock();
    }
    return;
  }

  if (action === "codex") {
    openCodexModal();
    return;
  }
  if (isInteractionBusy()) return;

  if (action === "call") {
    if (callState.active) {
      endCallMode({ playHangupLine: true });
    } else {
      enterCallMode();
    }
    return;
  }
  if (action === "tom") {
    persisted.tomMode = !persisted.tomMode;
    if (persisted.tomMode && callState.active) {
      endCallMode({ playHangupLine: false, silent: true });
    }
    syncTomUI();
    saveState(persisted);
    audio.playSparkle();
    showToast(
      persisted.tomMode
        ? "复读机模式已开启！点左下角麦克风说话听她变声学舌。"
        : "已切回正常 AI 语音聊天模式。",
    );
    return;
  }

  if (isCooldownActive(lastActionAtByKey, action)) return;

  if (action === "fortune" || action === "milktea" || action === "quote" || action === "qianyi") {
    const anchor = getStageActionAnchor();
    if (advanceCombo(action, anchor.x, anchor.y)) {
      return;
    }
  }

  if (action === "fortune") {
    persisted.stats.fortuneCount += 1;
    const picked = pickNonRepeating(persona.actionReactions.fortune, "act:fortune", pickTracker);
    performReaction(picked, { fx: "coin", logPrefix: "你对着财神墙撒了一波金币雨", reactionCue: "fortune" });
  } else if (action === "milktea") {
    persisted.stats.milkTeaCount += 1;
    persisted.profile.milkteaCount += 1;
    syncProfileUI();
    saveState(persisted);
    const picked = pickNonRepeating(persona.actionReactions.milktea, "act:milktea", pickTracker);
    performReaction(picked, { fx: "milktea", logPrefix: "你转了 ￥20.00 请向前喝奶茶", reactionCue: "milktea" });
  } else if (action === "quote") {
    const picked = pickNonRepeating(persona.iconicQuotes, "act:quote", pickTracker);
    performQuote(picked);
  } else if (action === "qianyi") {
    persisted.lastRejectedMsg = "前姨在干嘛呢？";
    const picked = pickNonRepeating(
      persona.actionReactions.callQianyi,
      "act:qianyi",
      pickTracker,
    );
    performReaction(picked, {
      fx: "danger",
      logPrefix: "你作死喊了一声：前姨",
      autoRevertMs: 5500,
      reactionCue: "callQianyi",
    });
  }
}

function handleUnblock(): void {
  const picked = pickNonRepeating(persona.actionReactions.unblock, "act:unblock", pickTracker);
  persisted.blockRisk = 20;
  persisted.mood = clamp(persisted.mood + picked.moodDelta, 0, 100);
  persisted.stats.milkTeaCount += 1;
  persisted.profile.milkteaCount += 1;
  syncMeters();
  syncProfileUI();
  saveState(persisted);

  spawnMilkTeaRain(fxLayer, 14);
  audio.playMilkTea();
  stageManager.triggerTapBounce();
  stageManager.triggerReaction("milktea");
  setEmotion(picked.emotion, 5000);
  updateSpeechBubble(picked.text, "递上 ￥20.00 奶茶认错成功");

  appendMessage({ role: "system", content: "你递了一杯20块奶茶认错，向前把你放出来了" });
  appendMessage({ role: "assistant", content: picked.text, emotion: picked.emotion });
  speakWithLipSync(picked.text, picked.emotion);
}

function findStarterKey(message: string): string | null {
  const target = normalizeForFuzzyKey(message);
  if (!target || !persona.starterReactions) return null;
  for (const key of Object.keys(persona.starterReactions)) {
    if (normalizeForFuzzyKey(key) === target) {
      return key;
    }
  }
  return null;
}

// ---------- Chat API ----------
async function sendChatMessage(
  rawText: string,
  viaVoice = false,
  options?: { fromStt?: boolean; retryMessage?: UiMessage },
): Promise<void> {
  const fromStt = Boolean(options?.fromStt);
  const retryMessage = options?.retryMessage;
  const message = rawText.trim();
  if (!message || (isInteractionBusy() && !fromStt) || persisted.blockRisk >= 100) {
    if (fromStt) {
      setTypingBubble(false);
      setInteractionPhase("idle");
    }
    return;
  }

  // 在用户手势调用栈内同步解锁音频，并立即中止上一轮残留播报及预取队列
  audio.unlock();
  audio.stopSpeech();
  endLipSync();

  if (!retryMessage && callState.active) {
    if (fromStt) {
      setTypingBubble(false);
      setInteractionPhase("idle");
    }
    handleQuickCallQuestion(message, viaVoice);
    return;
  }

  const epoch = chatSessionEpoch;
  if (!retryMessage) {
    chatInput.value = "";
  } else if (chatInput.value.trim() === message) {
    chatInput.value = "";
  }
  persisted.lastRejectedMsg = message;

  const seasonalMatch = retryMessage
    ? null
    : matchSeasonalReply(message, activeSeasonalPack);
  if (seasonalMatch && seasonalMatch.reactions.length > 0) {
    appendMessage({ role: "user", content: message, viaVoice, status: "sent" });
    setInteractionPhase("chatting");
    setTypingBubble(true);
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 140));
      if (epoch !== chatSessionEpoch) return;
      const picked = pickNonRepeating(seasonalMatch.reactions, seasonalMatch.key, pickTracker);
      triggerStageFx(seasonalMatch.fx);
      stageManager.triggerTapBounce();
      setEmotion(picked.emotion, 5200);
      updateSpeechBubble(picked.text, seasonalMatch.meta ?? null);
      appendMessage({
        role: "assistant",
        content: picked.text,
        emotion: picked.emotion,
        meta: seasonalMatch.meta,
      });
      const justBlocked = applyDeltas(picked.blockRiskDelta, picked.moodDelta);
      if (!justBlocked) {
        speakWithLipSync(picked.text, picked.emotion);
      }
    } finally {
      if (epoch === chatSessionEpoch) {
        setInteractionPhase("idle");
      }
    }
    return;
  }

  const starterKey = retryMessage ? null : findStarterKey(message);
  if (starterKey) {
    const pool = persona.starterReactions[starterKey];
    if (pool && pool.length > 0) {
      appendMessage({ role: "user", content: message, viaVoice, status: "sent" });
      setInteractionPhase("chatting");
      setTypingBubble(true);
      try {
        await new Promise((resolve) => window.setTimeout(resolve, 180));
        if (epoch !== chatSessionEpoch) return;
        const picked = pickNonRepeating(pool, `starter:${starterKey}`, pickTracker);
        if (picked.emotion === "annoyed" && picked.blockRiskDelta >= 15) {
          triggerDangerFlash();
          audio.playDangerPing();
        } else if (/奶茶|霸王茶姬/.test(message)) {
          spawnMilkTeaRain(fxLayer, 8);
          audio.playMilkTea();
        } else if (/发财|发大财|暴富|小赚|盆满钵满/.test(message)) {
          spawnCoinRain(fxLayer, 16);
          audio.playCoinRain();
        }
        stageManager.triggerTapBounce();
        setEmotion(picked.emotion, 5200);
        updateSpeechBubble(picked.text, null);
        appendMessage({
          role: "assistant",
          content: picked.text,
          emotion: picked.emotion,
        });
        tryUnlockQuoteFromReply(picked.text);
        const justBlocked = applyDeltas(picked.blockRiskDelta, picked.moodDelta);
        if (!justBlocked) {
          speakWithLipSync(picked.text, picked.emotion);
        }
      } finally {
        if (epoch === chatSessionEpoch) {
          setInteractionPhase("idle");
        }
      }
      return;
    }
  }

  // 前端防连点与节流保护（仅约束真实 /api/chat 请求，不阻断本地快捷开场白与通话快问）
  const now = Date.now();
  if (
    !retryMessage &&
    lastChatSent.text === message &&
    now - lastChatSent.at < CHAT_DUPLICATE_DEBOUNCE_MS
  ) {
    if (fromStt) {
      setTypingBubble(false);
      setInteractionPhase("idle");
    }
    showToast("刚刚已经发过啦，别连点哦。", 2200);
    return;
  }

  const chatGuard = chatThrottle.tryAcquire(now);
  if (!chatGuard.allowed) {
    if (fromStt) {
      setTypingBubble(false);
      setInteractionPhase("idle");
    }
    if (!retryMessage && !chatInput.value.trim()) {
      chatInput.value = message;
    }
    showToast(
      chatGuard.reason === "server_cooldown"
        ? `你发得太快啦，请 ${chatGuard.retryAfterSec} 秒后再聊。`
        : `发送太快啦，请 ${chatGuard.retryAfterSec} 秒后再试。`,
      2600,
    );
    return;
  }
  lastChatSent = { text: message, at: now };

  let userMsg: UiMessage;
  if (retryMessage) {
    retryMessage.status = "sending";
    retryMessage.timestamp = Date.now();
    userMsg = retryMessage;
    renderChatList();
    saveState(persisted);
  } else {
    userMsg = appendMessage({ role: "user", content: message, viaVoice, status: "sending" });
  }

  setInteractionPhase("chatting");
  setTypingBubble(true);

  const history = persisted.messages
    .filter(
      (m) =>
        (m.role === "user" || m.role === "assistant") &&
        m.id !== userMsg.id &&
        m.status !== "failed" &&
        m.status !== "sending",
    )
    .slice(-11)
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

  let isRateLimitedError = false;
  let rateLimitedRetryAfterSec = 0;

  try {
    const chatApiUrl = seasonalDateOverride
      ? `/api/chat?seasonalDate=${encodeURIComponent(seasonalDateOverride)}`
      : "/api/chat";
    const res = await fetch(chatApiUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Session-Id": clientSessionId,
      },
      body: JSON.stringify({
        message,
        history,
        mood: persisted.mood,
        blockRisk: persisted.blockRisk,
        timeContext: getBeijingTimeContext(),
        userProfileSummary: buildUserProfileSummary(persisted.profile),
      }),
    });

    const data = (await res.json()) as Partial<ChatApiResponse> & {
      error?: string;
      retryAfterSec?: number;
    };
    if (res.status === 429) {
      isRateLimitedError = true;
      rateLimitedRetryAfterSec = parseRetryAfterSec(
        res.headers.get("Retry-After"),
        data.retryAfterSec,
        5,
      );
      chatThrottle.setCooldown(rateLimitedRetryAfterSec);
      throw new Error(
        data.error || `你发得太快啦，请 ${rateLimitedRetryAfterSec} 秒后再聊。`,
      );
    }
    if (!res.ok || !data.ok || typeof data.reply !== "string") {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    if (epoch !== chatSessionEpoch) return;

    userMsg.status = "sent";

    const emotion: Emotion = data.emotion ?? "talk";
    const meta = data.quotedCatchphrase
      ? `经典口头禅 · ${data.quotedCatchphrase}`
      : data.fallback
        ? "离线语料兜底"
        : null;

    if (emotion === "annoyed" && (data.blockRiskDelta ?? 0) >= 15) {
      triggerDangerFlash();
      audio.playDangerPing();
    } else if (/奶茶/.test(message)) {
      spawnMilkTeaRain(fxLayer, 8);
      audio.playMilkTea();
    } else if (/发财|发大财|暴富|盆满钵满/.test(message)) {
      spawnCoinRain(fxLayer, 16);
      audio.playCoinRain();
    }

    stageManager.triggerTapBounce();
    setEmotion(emotion, 5200);
    updateSpeechBubble(data.reply, meta);
    appendMessage({
      role: "assistant",
      content: data.reply,
      emotion,
      meta: data.fallback ? "语料兜底" : undefined,
    });
    tryUnlockQuoteFromReply(data.reply, data.quotedCatchphrase);

    const justBlocked = applyDeltas(data.blockRiskDelta ?? 0, data.moodDelta ?? 0);
    if (!justBlocked) {
      speakWithLipSync(data.reply, emotion);
    }
  } catch (err) {
    if (epoch !== chatSessionEpoch) return;
    userMsg.status = "failed";
    renderChatList();
    saveState(persisted);
    if (!chatInput.value.trim()) {
      chatInput.value = message;
    }
    setTypingBubble(false);
    const errText = err instanceof Error ? err.message : "网络有点抖";
    if (isRateLimitedError) {
      updateSpeechBubble(
        `别刷屏啦，歇 ${rateLimitedRetryAfterSec} 秒再聊。`,
        "请求过于频繁",
      );
      showToast(errText, 3200);
    } else {
      updateSpeechBubble("什么鬼，网络卡了，等下再说。", null);
      showToast(`发送失败：${errText}`);
    }
  } finally {
    if (epoch === chatSessionEpoch) {
      setInteractionPhase("idle");
    }
  }
}

async function retryFailedMessage(messageId: string): Promise<void> {
  if (persisted.blockRisk >= 100 || isInteractionBusy()) return;
  const target = persisted.messages.find(
    (m) => m.id === messageId && m.role === "user" && m.status === "failed",
  );
  if (!target) return;
  await sendChatMessage(target.content, Boolean(target.viaVoice), { retryMessage: target });
}

// ---------- Voice Recording / STT / Talking Tom Repeat ----------
function updateMicBars(level: number): void {
  const weights = [0.65, 1.0, 0.85, 0.55];
  micBarEls.forEach((bar, idx) => {
    const h = 4 + Math.round(level * 14 * weights[idx]);
    bar.style.height = `${h}px`;
  });
}

async function toggleMicRecording(): Promise<void> {
  if (persisted.blockRisk >= 100) {
    cancelActiveMicRecording();
    return;
  }
  if (isInteractionBusy() || isMicTransitioning) return;

  if (isRecording && activeMicSession) {
    isMicTransitioning = true;
    isRecording = false;
    btnMic.classList.remove("is-recording");
    micBars.classList.add("hidden");
    updateMicBars(0);
    audio.playMicCue(false);

    const session = activeMicSession;
    activeMicSession = null;

    try {
      const { wavBlob, audioBuffer } = await session.stop();
      if (persisted.blockRisk >= 100) return;
      if (persisted.tomMode && audioBuffer) {
        await runTalkingTomPlayback(audioBuffer);
      } else if (callState.active) {
        handleQuickCallQuestion("（语音快问）", true);
      } else {
        await runWhisperSttAndChat(wavBlob);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "录音处理失败";
      showToast(msg);
    } finally {
      isMicTransitioning = false;
    }
    return;
  }

  isMicTransitioning = true;
  try {
    audio.stopSpeech();
    audio.stopRepeatPlayback();
    endLipSync();
    audio.playMicCue(true);

    const session = await audio.startRecording(updateMicBars);
    if (persisted.blockRisk >= 100) {
      try {
        session.cancel();
      } catch {
        // Ignore cancel error if blocked while acquiring mic
      }
      return;
    }
    activeMicSession = session;
    isRecording = true;
    btnMic.classList.add("is-recording");
    micBars.classList.remove("hidden");
    if (persisted.tomMode) {
      tomStageText.textContent = "正在听你说… 再点一次变声学舌";
    } else if (callState.active) {
      showToast("通话快问录音中，说完再点一次麦克风秒回", 2200);
    } else {
      showToast("正在录音，说完再点一次麦克风发送", 2200);
    }
  } catch (err) {
    isRecording = false;
    btnMic.classList.remove("is-recording");
    micBars.classList.add("hidden");
    const msg =
      err instanceof Error && /permission|denied|NotAllowed/i.test(err.message)
        ? "麦克风权限被拒了，可以先打字聊。"
        : err instanceof Error
          ? err.message
          : "无法访问麦克风，可以先打字聊。";
    showToast(msg, 3200);
  } finally {
    isMicTransitioning = false;
  }
}

async function runTalkingTomPlayback(buffer: AudioBuffer): Promise<void> {
  if (persisted.blockRisk >= 100 || isInteractionBusy()) return;
  if (buffer.duration < 0.25) {
    showToast("录音太短了，多说两个字。");
    syncTomUI();
    return;
  }

  const epoch = chatSessionEpoch;
  setInteractionPhase("tom_playback");
  stageManager.setTomRepeating(true);
  stageManager.setSpeaking(true);
  tomStageText.textContent = "变声复读中 · 1.38×";
  updateSpeechBubble("（学舌复读中…）", "Talking Tom 变声模式");

  try {
    await new Promise<void>((resolve) => {
      audio.playTalkingTomRepeat(
        buffer,
        (open, level) => {
          stageManager.setMouthPulse(open, level);
        },
        () => {
          resolve();
        },
      );
    });
  } finally {
    stageManager.setTomRepeating(false);
    endLipSync();
    syncTomUI();
    if (epoch === chatSessionEpoch) {
      setInteractionPhase("idle");
    }
  }

  if (epoch !== chatSessionEpoch) return;
  if (persona && persisted.blockRisk < 100) {
    const picked = pickNonRepeating(
      persona.actionReactions.tomRepeat,
      "act:tomRepeat",
      pickTracker,
    );
    performReaction(picked, { logPrefix: "复读机变声回放完毕", autoRevertMs: 4200 });
  }
}

async function runWhisperSttAndChat(wavBlob: Blob): Promise<void> {
  if (persisted.blockRisk >= 100 || isInteractionBusy()) return;

  const sttGuard = sttThrottle.tryAcquire();
  if (!sttGuard.allowed) {
    showToast(
      `语音识别太频繁，请 ${sttGuard.retryAfterSec} 秒后再试，也可以先打字聊。`,
      3000,
    );
    return;
  }

  const epoch = chatSessionEpoch;
  setInteractionPhase("stt");
  setTypingBubble(true);
  speechTyping.firstElementChild!.textContent = "正在听清你说啥";

  let isRateLimitedError = false;

  try {
    const res = await fetch("/api/stt", {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        "X-Session-Id": clientSessionId,
      },
      body: wavBlob,
    });
    const data = (await res.json()) as Partial<SttApiResponse> & {
      error?: string;
      retryAfterSec?: number;
    };
    if (res.status === 429) {
      isRateLimitedError = true;
      const retryAfterSec = parseRetryAfterSec(
        res.headers.get("Retry-After"),
        data.retryAfterSec,
        5,
      );
      sttThrottle.setCooldown(retryAfterSec);
      throw new Error(
        data.error || `语音识别请求太频繁，请 ${retryAfterSec} 秒后再试。`,
      );
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "语音识别失败");
    }
    if (epoch !== chatSessionEpoch) return;

    const transcript = (data.text || "").trim();
    speechTyping.firstElementChild!.textContent = "向前正在输入";
    if (persisted.blockRisk >= 100) {
      setTypingBubble(false);
      setInteractionPhase("idle");
      return;
    }
    if (!transcript) {
      setTypingBubble(false);
      setInteractionPhase("idle");
      showToast("没听清，大点声或者直接打字吧。");
      return;
    }

    await sendChatMessage(transcript, true, { fromStt: true });
  } catch (err) {
    speechTyping.firstElementChild!.textContent = "向前正在输入";
    if (epoch !== chatSessionEpoch) return;
    setTypingBubble(false);
    setInteractionPhase("idle");
    const msg = err instanceof Error ? err.message : "语音识别暂时不可用";
    showToast(isRateLimitedError ? msg : `${msg}，可以先打字聊。`, 3200);
  }
}

// ---------- Voice Popover ----------
function updateVoicePopoverDesc(): void {
  const clipCount = audio.getClipCount();
  if (liveCloneEnabled) {
    voicePopoverDesc.textContent =
      clipCount > 0
        ? `当前服务：已蒸馏 ${clipCount} 句前姐真声 + 自由聊天实时真声克隆（云端晓雨自动兜底）。`
        : "当前服务：自由聊天实时真声克隆，云端晓雨与浏览器离线自动兜底。";
  } else {
    voicePopoverDesc.textContent =
      clipCount > 0
        ? `当前服务：已蒸馏 ${clipCount} 句前姐真声 + 云端晓雨自动兜底（未开启实时真声克隆）。`
        : "当前服务：云端晓雨神经合成 + 浏览器离线兜底（未开启实时真声克隆）。";
  }
}

function fetchHealthOnce(): Promise<void> {
  if (healthFetchPromise) return healthFetchPromise;
  healthFetchPromise = fetch("/api/health")
    .then(async (res) => {
      if (!res.ok) {
        liveCloneEnabled = false;
        return;
      }
      const data = (await res.json()) as Partial<HealthApiResponse>;
      const ttsModels = data.models?.tts;
      liveCloneEnabled = Array.isArray(ttsModels)
        ? ttsModels.includes("zipvoice-distill-int8-live")
        : false;
    })
    .catch(() => {
      liveCloneEnabled = false;
    })
    .finally(() => {
      updateVoicePopoverDesc();
    });
  return healthFetchPromise;
}

function populateVoices(preserveSelection = false): void {
  const presets = audio.getVoicePresets();
  updateVoicePopoverDesc();

  const activeId =
    preserveSelection && voiceSelect.value ? voiceSelect.value : audio.getPreferredVoice();
  voiceSelect.innerHTML = "";
  for (const preset of presets) {
    const opt = document.createElement("option");
    opt.value = preset.id;
    opt.textContent = preset.label;
    if (preset.id === activeId) {
      opt.selected = true;
    }
    voiceSelect.appendChild(opt);
  }
}

function toggleVoicePopover(open: boolean, restoreSnapshot = true): void {
  if (open) {
    if (voicePopover.classList.contains("hidden")) {
      voicePopoverSnapshot = {
        voiceId: audio.getPreferredVoice(),
        muted: audio.isMuted(),
      };
    }
    void fetchHealthOnce();
    populateVoices(false);
    voicePopover.classList.remove("hidden");
  } else {
    if (restoreSnapshot && voicePopoverSnapshot) {
      const snapshot = voicePopoverSnapshot;
      audio.stopSpeech();
      endLipSync();
      audio.setPreferredVoice(snapshot.voiceId);
      audio.setMuted(snapshot.muted);
      persisted.voiceURI = audio.getPreferredVoice();
      persisted.muted = audio.isMuted();
      syncMuteUI();
    }
    voicePopoverSnapshot = null;
    voicePopover.classList.add("hidden");
  }
}

// ---------- Iconic Quotes Codex Modal ----------
function syncCodexUnlockFilterUI(): void {
  codexUnlockFilters
    .querySelectorAll<HTMLButtonElement>("[data-unlock-filter]")
    .forEach((btn) => {
      const isActive = btn.dataset.unlockFilter === activeCodexUnlockFilter;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
}

function openCodexModal(): void {
  if (persisted.blockRisk >= 100) return;
  codexCount.textContent = `(${persona.iconicQuotes.length})`;
  syncProfileUI();
  syncCodexUnlockFilterUI();
  renderCodexTabs();
  renderCodexGrid();
  codexModal.classList.remove("hidden");
  codexSearch.focus();
}

function closeCodexModal(): void {
  codexModal.classList.add("hidden");
}

function renderCodexTabs(): void {
  const cats = ["全部", ...Array.from(new Set(persona.iconicQuotes.map((q) => q.category)))];
  codexTabs.innerHTML = "";
  for (const cat of cats) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "tab";
    btn.className = `codex-tab ${cat === activeCodexCategory ? "is-active" : ""}`;
    btn.textContent = cat;
    btn.setAttribute("aria-selected", String(cat === activeCodexCategory));
    btn.addEventListener("click", () => {
      activeCodexCategory = cat;
      renderCodexTabs();
      renderCodexGrid();
    });
    codexTabs.appendChild(btn);
  }
}

function renderCodexGrid(): void {
  const unlockedSet = new Set(persisted.profile.unlockedQuoteIds);
  const kw = codexQuery.trim().toLowerCase();
  const filtered = persona.iconicQuotes.filter((q) => {
    const matchCat = activeCodexCategory === "全部" || q.category === activeCodexCategory;
    if (!matchCat) return false;
    const isUnlocked = unlockedSet.has(q.id);
    if (activeCodexUnlockFilter === "unlocked" && !isUnlocked) return false;
    if (activeCodexUnlockFilter === "locked" && isUnlocked) return false;
    if (!kw) return true;
    return `${q.text} ${q.category} ${q.scene} ${q.date} ${q.keywords.join(" ")}`
      .toLowerCase()
      .includes(kw);
  });

  codexCount.textContent =
    filtered.length === persona.iconicQuotes.length
      ? `(${filtered.length})`
      : `(${filtered.length} / ${persona.iconicQuotes.length})`;

  codexGrid.innerHTML = "";
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "codex-empty";
    empty.textContent =
      activeCodexUnlockFilter === "unlocked"
        ? "还没有已点亮的名场面，去点一条演绎或聊两句试试。"
        : activeCodexUnlockFilter === "locked"
          ? "48 条名场面全被你点亮完了，你就是太闲。"
          : "没搜到相关名场面，换个词试试。";
    codexGrid.appendChild(empty);
    return;
  }

  const blocked = persisted.blockRisk >= 100;
  const busy = isInteractionBusy();
  for (const q of filtered) {
    const wrap = document.createElement("div");
    wrap.className = "quote-card-wrap";

    const isUnlocked = unlockedSet.has(q.id);
    const card = document.createElement("button");
    card.type = "button";
    card.className = `quote-card ${isUnlocked ? "is-unlocked" : "is-locked"}`;
    card.dataset.quoteId = q.id;
    card.dataset.unlocked = String(isUnlocked);
    setControlDisabled(card, blocked || busy);
    card.classList.toggle("is-busy-disabled", !blocked && busy);
    card.innerHTML = `
      <div class="quote-card-top">
        <span class="quote-cat"></span>
        <span class="quote-card-meta-right">
          <span class="quote-status-badge ${isUnlocked ? "is-unlocked" : "is-locked"}">${isUnlocked ? "已点亮" : "待点亮"}</span>
          <span>${q.date}</span>
        </span>
      </div>
      <p class="quote-text"></p>
      <p class="quote-scene"></p>
    `;
    (card.querySelector(".quote-cat") as HTMLSpanElement).textContent = q.category;
    (card.querySelector(".quote-text") as HTMLParagraphElement).textContent = q.text;
    (card.querySelector(".quote-scene") as HTMLParagraphElement).textContent = q.scene;
    card.addEventListener("click", () => {
      if (isInteractionBusy()) {
        showToast("向前正忙着回复，稍等一下再点名场面。");
        return;
      }
      closeCodexModal();
      if (persisted.blockRisk >= 100) {
        showToast("已拉黑状态，先递杯奶茶再点名场面。");
        return;
      }
      performQuote(q);
    });

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "quote-share-btn";
    shareBtn.title = "生成金句海报";
    shareBtn.setAttribute("aria-label", `为「${q.text}」生成分享卡片`);
    shareBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-share"></use></svg>`;
    shareBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeCodexModal();
      void openShareCard("quote", {
        quoteText: q.text,
        quoteCategory: q.category,
        quoteDate: q.date,
        quoteScene: q.scene,
        emotion: q.emotion,
      });
    });

    wrap.appendChild(card);
    wrap.appendChild(shareBtn);
    codexGrid.appendChild(wrap);
  }
}

// ---------- Starter Prompts ----------
function renderStarterPrompts(): void {
  starterRow.innerHTML = "";
  const blocked = persisted.blockRisk >= 100;
  const seasonalPromptSet = new Set(
    (activeSeasonalPack?.starterPrompts ?? []).map((p) => normalizeForFuzzyKey(p) || p),
  );
  const prompts =
    callState.active && persona.quickCallPrompts && persona.quickCallPrompts.length > 0
      ? persona.quickCallPrompts
      : mergeStarterPrompts(persona.starterPrompts, activeSeasonalPack);
  const busy = isInteractionBusy();
  for (const prompt of prompts) {
    const chip = document.createElement("button");
    chip.type = "button";
    const isSeasonalChip =
      !callState.active && seasonalPromptSet.has(normalizeForFuzzyKey(prompt) || prompt);
    chip.className = isSeasonalChip ? "starter-chip is-seasonal" : "starter-chip";
    if (isSeasonalChip) {
      chip.dataset.seasonal = activeSeasonalPack?.id ?? "true";
    }
    chip.textContent = prompt;
    setControlDisabled(chip, blocked || busy);
    chip.classList.toggle("is-busy-disabled", !blocked && busy);
    chip.addEventListener("click", () => {
      if (isInteractionBusy()) return;
      void sendChatMessage(prompt, false);
    });
    starterRow.appendChild(chip);
  }
}

// ---------- Mobile Drawer ----------
function setMobileDrawer(open: boolean): void {
  if (!open) {
    collapseResetConfirmIfOpen();
  }
  appShell.classList.toggle("mobile-drawer-open", open);
  drawerBackdrop.classList.toggle("hidden", !open);
  btnDrawerMobile.classList.toggle("is-active", open);
  btnDrawerMobile.setAttribute("aria-expanded", String(open));
  btnDrawerMobile.setAttribute("aria-pressed", String(open));
}

// ---------- Event Listeners ----------
function bindEvents(): void {
  const unlockOnce = () => {
    audio.unlock();
    window.removeEventListener("pointerdown", unlockOnce, true);
    window.removeEventListener("touchstart", unlockOnce, true);
    window.removeEventListener("keydown", unlockOnce, true);
  };
  window.addEventListener("pointerdown", unlockOnce, { capture: true, passive: true });
  window.addEventListener("touchstart", unlockOnce, { capture: true, passive: true });
  window.addEventListener("keydown", unlockOnce, { capture: true });

  document.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action) handleAction(action);
    });
  });

  btnUnblock.addEventListener("click", handleUnblock);
  btnShareBlock?.addEventListener("click", () => {
    void openShareCard("block", { emotion: "annoyed" });
  });
  const onOpenGlobalShare = () => {
    const defaultTemplate: ShareCardTemplate = persisted.blockRisk >= 100 ? "block" : "quote";
    void openShareCard(defaultTemplate);
  };
  btnShareDesktop?.addEventListener("click", onOpenGlobalShare);
  btnShareMobile?.addEventListener("click", onOpenGlobalShare);
  btnCallHangup.addEventListener("click", () => {
    endCallMode({ playHangupLine: true });
  });

  chatForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void sendChatMessage(chatInput.value, false);
  });

  btnMic.addEventListener("click", () => {
    void toggleMicRecording();
  });

  const onToggleMute = () => {
    persisted.muted = !audio.isMuted();
    audio.setMuted(persisted.muted);
    if (persisted.muted) endLipSync();
    persisted.voiceURI = audio.getPreferredVoice();
    syncMuteUI();
    saveState(persisted);
    showToast(persisted.muted ? "已静音（仍保留嘴型动画）" : "已开启声音");
  };
  btnMuteDesktop.addEventListener("click", onToggleMute);
  btnMuteMobile.addEventListener("click", onToggleMute);

  btnVoiceDesktop.addEventListener("click", () => toggleVoicePopover(true));
  btnVoiceMobile.addEventListener("click", () => toggleVoicePopover(true));
  btnCloseVoice.addEventListener("click", () => toggleVoicePopover(false, true));
  btnCancelVoice?.addEventListener("click", () => toggleVoicePopover(false, true));
  btnTestVoice.addEventListener("click", () => {
    const selectedVoice = voiceSelect.value;
    const now = Date.now();
    if (
      lastVoicePreview.voiceId === selectedVoice &&
      now - lastVoicePreview.at < VOICE_PREVIEW_COOLDOWN_MS
    ) {
      showToast("试听点太快啦，稍等一下再试。", 2000);
      return;
    }
    lastVoicePreview = { voiceId: selectedVoice, at: now };
    speakWithLipSync("别烦我，有话快说。祝你发个大财。", "talk", {
      voiceOverride: selectedVoice,
      ignoreMute: true,
      updateMeta: false,
    });
  });
  btnSaveVoice.addEventListener("click", () => {
    audio.setPreferredVoice(voiceSelect.value);
    persisted.voiceURI = audio.getPreferredVoice();
    saveState(persisted);
    toggleVoicePopover(false, false);
    showToast("声线设置已保存");
  });

  btnDrawerDesktop.addEventListener("click", () => {
    persisted.drawerCollapsed = !persisted.drawerCollapsed;
    if (persisted.drawerCollapsed) {
      collapseResetConfirmIfOpen();
    }
    syncDrawerUI();
    saveState(persisted);
  });
  btnDrawerMobile.addEventListener("click", () => setMobileDrawer(true));
  btnCloseDrawer.addEventListener("click", () => {
    collapseResetConfirmIfOpen();
    if (window.innerWidth < 1080) {
      setMobileDrawer(false);
    } else {
      persisted.drawerCollapsed = true;
      syncDrawerUI();
      saveState(persisted);
    }
  });
  drawerBackdrop.addEventListener("click", () => setMobileDrawer(false));

  btnReset.addEventListener("click", () => {
    if (resetBarMode === "confirm") {
      hideResetBar();
      return;
    }
    showResetConfirmBar();
  });

  btnResetCancel.addEventListener("click", () => {
    hideResetBar();
  });

  btnResetConfirm.addEventListener("click", () => {
    const snapshot = createResetSnapshot(persisted);
    cancelActiveRecording();
    endCallMode({ playHangupLine: false, silent: true });
    resetComboState(true);
    chatSessionEpoch += 1;
    lastActionAtByKey.clear();
    lastTouchAtByZone.clear();
    chatThrottle.clearBurst();
    lastChatSent = { text: "", at: 0 };
    audio.stopSpeech();
    audio.stopRepeatPlayback();
    endLipSync();
    setTypingBubble(false);
    setInteractionPhase("idle");
    applyResetToState(persisted);
    syncMeters();
    setEmotion("idle");
    updateSpeechBubble("又重新开始了。你就是太闲。", null);
    appendMessage({ role: "system", content: "状态与对话已重置" }, { countInteraction: false });
    appendMessage(
      { role: "assistant", content: "又重新开始了。你就是太闲。", emotion: "idle" },
      { countInteraction: false },
    );
    saveState(persisted);
    resetUndo.arm(snapshot, () => {
      if (resetBarMode === "undo") {
        hideResetBar();
      }
    });
    showResetUndoBar();
  });

  btnResetUndo.addEventListener("click", () => {
    const snapshot = resetUndo.consume();
    if (!snapshot) {
      hideResetBar();
      return;
    }
    restoreResetSnapshot(persisted, snapshot);
    persisted.messages = persisted.messages.map((m) =>
      m.status === "sending" ? { ...m, status: "failed" } : m,
    );
    syncMeters();
    renderChatList();
    const lastAssistant = [...persisted.messages]
      .reverse()
      .find((m) => m.role === "assistant");
    if (lastAssistant) {
      updateSpeechBubble(lastAssistant.content, lastAssistant.meta ?? null);
    }
    saveState(persisted);
    hideResetBar();
  });

  codexSearch.addEventListener("input", () => {
    codexQuery = codexSearch.value;
    renderCodexGrid();
  });
  codexUnlockFilters
    .querySelectorAll<HTMLButtonElement>("[data-unlock-filter]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const filter = btn.dataset.unlockFilter as CodexUnlockFilter | undefined;
        if (!filter) return;
        activeCodexUnlockFilter = filter;
        syncCodexUnlockFilterUI();
        renderCodexGrid();
      });
    });
  btnCloseCodex.addEventListener("click", closeCodexModal);
  codexModal.addEventListener("click", (ev) => {
    if (ev.target === codexModal) closeCodexModal();
  });

  btnProfileDesktop.addEventListener("click", openProfileModal);
  btnProfileMobile.addEventListener("click", openProfileModal);
  btnCloseProfile.addEventListener("click", closeProfileModal);
  profileModal.addEventListener("click", (ev) => {
    if (ev.target === profileModal) closeProfileModal();
  });
  btnProfileOpenCodex.addEventListener("click", () => {
    closeProfileModal();
    if (persisted.blockRisk >= 100) {
      showToast("已拉黑状态，先递杯奶茶再看名场面图鉴。");
      return;
    }
    openCodexModal();
  });
  btnClearProfile.addEventListener("click", () => {
    profileClearConfirm.classList.remove("hidden");
  });
  btnClearProfileCancel.addEventListener("click", () => {
    profileClearConfirm.classList.add("hidden");
  });
  btnClearProfileConfirm.addEventListener("click", () => {
    persisted.profile = createDefaultProfile(new Date());
    saveState(persisted);
    syncProfileUI();
    profileClearConfirm.classList.add("hidden");
    showToast("长期印象档案已清空。");
  });

  const onUserActivity = () => {
    scheduleIdleChatter();
  };
  window.addEventListener("pointerdown", onUserActivity, { passive: true });
  window.addEventListener("keydown", onUserActivity);

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (shareModalEl && !shareModalEl.classList.contains("hidden")) closeLoadedShareModal?.();
      else if (!profileModal.classList.contains("hidden")) closeProfileModal();
      else if (!codexModal.classList.contains("hidden")) closeCodexModal();
      else if (!voicePopover.classList.contains("hidden")) toggleVoicePopover(false, true);
      else if (resetBarMode === "confirm") hideResetBar();
      else if (appShell.classList.contains("mobile-drawer-open")) setMobileDrawer(false);
    }
  });

  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.addEventListener?.("voiceschanged", () => {
      if (!voicePopover.classList.contains("hidden")) {
        populateVoices(true);
      }
    });
  }
}

// ---------- Seasonal Pack State ----------
function isSeasonalOverrideAllowed(): boolean {
  if (
    import.meta.env.DEV ||
    import.meta.env.MODE === "e2e" ||
    import.meta.env.MODE === "test"
  ) {
    return true;
  }
  const host = typeof window !== "undefined" ? window.location.hostname : "";
  return host === "localhost" || host === "127.0.0.1";
}

function readSeasonalDateOverride(): string | null {
  if (typeof window === "undefined" || !isSeasonalOverrideAllowed()) {
    return null;
  }
  return parseSeasonalDateOverride(window.location.search);
}

let seasonalDateOverride: string | null = null;
let activeSeasonalPack: SeasonalPack | null = null;

// ---------- Bootstrap ----------
function init(): void {
  seasonalDateOverride = readSeasonalDateOverride();
  activeSeasonalPack = resolveActiveSeasonalPack({ overrideDate: seasonalDateOverride });
  if (activeSeasonalPack) {
    appShell.dataset.seasonalPack = activeSeasonalPack.id;
  } else {
    delete appShell.dataset.seasonalPack;
  }

  initAmbientBokeh(bokehLayer, 14);
  if (persisted.voiceURI !== audio.getPreferredVoice()) {
    persisted.voiceURI = audio.getPreferredVoice();
  }
  syncMuteUI();
  syncTomUI();
  syncDrawerUI();
  syncMeters();
  bindEvents();

  if (persisted.messages.length === 0) {
    const nowInfo = getBeijingDateInfo();
    const greeting = pickTimeGreeting(nowInfo.period);
    const initialGreeting = getEffectiveGreeting(
      greeting.text,
      activeSeasonalPack,
      (items) => pickNonRepeating(items, `greeting:${activeSeasonalPack?.id ?? "default"}`, pickTracker),
    );
    const initialEmotion = activeSeasonalPack ? "idle" : greeting.emotion;
    const initialMeta = activeSeasonalPack
      ? activeSeasonalPack.name
      : `北京时间 · ${nowInfo.periodLabel}`;
    appendMessage({
      role: "system",
      content: "点她帽子/脸/衣服/小白鞋都能互动，喊前姨小心被拉黑",
    });
    appendMessage(
      {
        role: "assistant",
        content: initialGreeting,
        emotion: initialEmotion,
        meta: initialMeta,
      },
      { countInteraction: false },
    );
    updateSpeechBubble(initialGreeting, initialMeta);
    if (!activeSeasonalPack) {
      setEmotion(initialEmotion);
    }
  } else {
    renderChatList();
    if (loadResult.isCrossPeriodRevisit && persisted.blockRisk < 100) {
      const nowInfo = getBeijingDateInfo();
      const greeting = pickTimeGreeting(nowInfo.period);
      appendMessage(
        {
          role: "assistant",
          content: greeting.text,
          emotion: greeting.emotion,
          meta: `北京时间 · ${nowInfo.periodLabel}`,
        },
        { countInteraction: false },
      );
      updateSpeechBubble(greeting.text, `北京时间 · ${nowInfo.periodLabel}`);
      setEmotion(greeting.emotion, 4800);
    } else {
      const lastAssistant = [...persisted.messages]
        .reverse()
        .find((m) => m.role === "assistant");
      if (lastAssistant) {
        updateSpeechBubble(lastAssistant.content, lastAssistant.meta ?? null);
      }
    }
  }

  corpusBadge.textContent = `${persona.corpusSummary.totalMessages.toLocaleString()} 条真实语料蒸馏`;
  personaSubtitle.textContent = persona.subtitle;
  renderStarterPrompts();
  syncProfileUI();
  syncInteractionLockUI();
  syncMeters();
  saveState(persisted);
  scheduleIdleChatter();
  void fetchHealthOnce();
}

init();
