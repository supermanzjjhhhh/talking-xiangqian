export type Emotion = "idle" | "talk" | "laugh" | "annoyed" | "surprised";

export type TouchZone = "head" | "face" | "body" | "feet";

export type ActionKey =
  | "fortune"
  | "milktea"
  | "callQianyi"
  | "unblock"
  | "tomRepeat";

export type SeasonalFxKey =
  | "coin"
  | "milktea"
  | "danger"
  | "sparkle"
  | "firework"
  | "redpacket"
  | "coin_redpacket";

export interface SeasonalStarterReaction {
  reactions: ReactionItem[];
  fx?: SeasonalFxKey;
  meta?: string;
}

export interface SeasonalKeywordRule {
  id: string;
  keywords: string[];
  reactions: ReactionItem[];
  fx?: SeasonalFxKey;
  meta?: string;
}

export interface SeasonalPack {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  priority: number;
  greetings: string[];
  starterPrompts: string[];
  starterReactions?: Record<string, SeasonalStarterReaction>;
  keywordRules: SeasonalKeywordRule[];
  blockEggMessages: string[];
  boostKeywords: string[];
  systemPromptAddon: string;
}

export interface SeasonalPacksConfig {
  version: number;
  timezone: "Asia/Shanghai";
  packs: SeasonalPack[];
}

export interface CorpusSource {
  name: string;
  messages: number;
  activeRange: string;
}

export interface CorpusSummary {
  dateRange: string;
  totalMessages: number;
  textMessages: number;
  pureTextMessages: number;
  quoteReplyMessages: number;
  stickerMessages: number;
  imageMessages: number;
  sources: CorpusSource[];
}

export interface FewShotExample {
  user: string;
  assistant: string;
  emotion: Emotion;
}

export interface CorpusPoolLine {
  t: string;
  c: string;
  e: Emotion;
}

export interface CorpusPoolPair {
  u: string;
  a: string;
  c: string;
  e: Emotion;
}

export interface CorpusPoolThread {
  c: string;
  e: Emotion;
  m: string[];
}

export interface PersonaCorpusPool {
  version: number;
  sourceCorpusCount: number;
  sourcePairsCount: number;
  sourceMultiturnCount?: number;
  lines: CorpusPoolLine[];
  pairs: CorpusPoolPair[];
  threads?: CorpusPoolThread[];
}

export interface IconicQuote {
  id: string;
  text: string;
  date: string;
  category: string;
  scene: string;
  emotion: Emotion;
  keywords: string[];
}

export interface ReactionItem {
  text: string;
  emotion: Emotion;
  blockRiskDelta: number;
  moodDelta: number;
}

export type BeijingPeriod =
  | "early_morning"
  | "trading"
  | "lunch"
  | "after_hours"
  | "late_night";

export interface TimeContext {
  beijingPeriod: BeijingPeriod;
  isWeekend: boolean;
}

export interface UserProfileSummary {
  streakDays: number;
  blockedCount: number;
  milkteaCount: number;
  unlockedQuotesCount: number;
}

export interface UserProfile {
  firstVisitAt: number;
  lastVisitDate: string;
  lastVisitPeriod: BeijingPeriod;
  streakDays: number;
  totalVisitDays: number;
  blockedCount: number;
  milkteaCount: number;
  unlockedQuoteIds: string[];
}

export interface TimeGreetingItem {
  text: string;
  emotion: Emotion;
}

export interface PersonaPack {
  name: string;
  subtitle: string;
  corpusSummary: CorpusSummary;
  coreTraits: string[];
  speechStyleRules: string[];
  catchphrases: string[];
  systemPrompt: string;
  fewShotExamples: FewShotExample[];
  iconicQuotes: IconicQuote[];
  touchReactions: Record<TouchZone, ReactionItem[]>;
  actionReactions: Record<ActionKey, ReactionItem[]>;
  starterReactions: Record<string, ReactionItem[]>;
  starterPrompts: string[];
  blockEggMessages: string[];
  comboRagePool: ReactionItem[];
  quickCallPool: ReactionItem[];
  quickCallHangupPool: ReactionItem[];
  quickCallPrompts: string[];
  timeGreetings: Record<BeijingPeriod, TimeGreetingItem[]>;
  timeIdleChatter: Record<BeijingPeriod, TimeGreetingItem[]>;
}

export interface PersonaClientPack {
  name: string;
  subtitle: string;
  corpusSummary: CorpusSummary;
  coreTraits: string[];
  catchphrases: string[];
  iconicQuotes: IconicQuote[];
  touchReactions: Record<TouchZone, ReactionItem[]>;
  actionReactions: Record<ActionKey, ReactionItem[]>;
  starterReactions: Record<string, ReactionItem[]>;
  starterPrompts: string[];
  blockEggMessages: string[];
  comboRagePool: ReactionItem[];
  quickCallPool: ReactionItem[];
  quickCallHangupPool: ReactionItem[];
  quickCallPrompts: string[];
  timeGreetings: Record<BeijingPeriod, TimeGreetingItem[]>;
  timeIdleChatter: Record<BeijingPeriod, TimeGreetingItem[]>;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatApiRequest {
  message: string;
  history?: ChatTurn[];
  mood?: number;
  blockRisk?: number;
  timeContext?: TimeContext;
  userProfileSummary?: UserProfileSummary;
}

export interface ChatApiResponse {
  ok: true;
  reply: string;
  emotion: Emotion;
  blockRiskDelta: number;
  moodDelta: number;
  quotedCatchphrase: string | null;
  modelUsed: string;
  fallback: boolean;
  requestId: string;
}

export interface SttApiResponse {
  ok: true;
  text: string;
  modelUsed: string;
  requestId: string;
}

export interface HealthApiResponse {
  ok: true;
  name: string;
  models: {
    chat: string[];
    stt: string[];
    tts?: string[];
  };
  quotesCount: number;
  corpusPool?: {
    lines: number;
    pairs: number;
    multiturn?: number;
  };
}

export interface VoiceManifest {
  version: number;
  engine: string;
  clipCount: number;
  defaultNeuralVoice: string;
  defaultPitch?: string;
  defaultRate?: string;
  clips: Record<string, string>;
}

export type MessageStatus = "sending" | "sent" | "failed";

export interface UiMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  emotion?: Emotion;
  timestamp: number;
  meta?: string;
  rejected?: boolean;
  viaVoice?: boolean;
  status?: MessageStatus;
}

/** 本地持久化的轻量互动统计数据，用于生成年度毒舌报告 */
export interface InteractionStats {
  blockCount: number;
  milkTeaCount: number;
  fortuneCount: number;
  quoteCount: number;
  totalInteractions: number;
}

/** 分享卡片模板类型：金句海报 / 微信拉黑通知单 / 2026年度毒舌报告 */
export type ShareCardTemplate = "quote" | "block" | "report";

/** 分享卡片渲染上下文载荷 */
export interface ShareCardPayload {
  /** 主金句文本（当前气泡或选中的名场面语录） */
  quoteText: string;
  /** 语录分类标签 */
  quoteCategory?: string;
  /** 语录日期标签 */
  quoteDate?: string;
  /** 语录场景说明或气泡元信息 */
  quoteScene?: string;
  /** 触发拉黑时被拒收的最后一句消息 */
  rejectedMessage: string;
  /** 拉黑彩蛋吐槽批注 */
  blockNote?: string;
  /** 当前角色情绪（用于 2D 降级立绘匹配） */
  emotion: Emotion;
  /** 当前心情值 (0-100) */
  mood: number;
  /** 当前拉黑风险值 (0-100) */
  blockRisk: number;
  /** 互动统计数据 */
  stats: InteractionStats;
  /** 站点分享链接基础地址 */
  siteUrl: string;
}

