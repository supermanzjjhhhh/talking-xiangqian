import rawPack from "../data/persona_game_pack.json";
import type {
  ChatTurn,
  Emotion,
  FewShotExample,
  IconicQuote,
  PersonaClientPack,
  PersonaPack,
} from "../types";

export const personaPack = rawPack as PersonaPack;

export const CHAT_MODELS: string[] = [
  "@cf/qwen/qwen3.8-27b",
  "@cf/zai-org/glm-4.7-flash",
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
];

export const STT_MODELS: string[] = [
  "@cf/openai/whisper-large-v3-turbo",
  "@cf/openai/whisper",
];

const VALID_EMOTIONS = new Set<Emotion>([
  "idle",
  "talk",
  "laugh",
  "annoyed",
  "surprised",
]);

const BOOST_KEYWORDS = [
  "前姨",
  "前姐",
  "拉黑",
  "拒收",
  "私聊",
  "发财",
  "发大财",
  "暴富",
  "搞钱",
  "盆满钵满",
  "奶茶",
  "霸王茶姬",
  "熬夜",
  "睡觉",
  "洗澡",
  "眼皮",
  "代码",
  "加班",
  "摸鱼",
  "上班",
  "牛马",
  "肯德基",
  "V我50",
  "股票",
  "看盘",
  "涨停",
  "亏",
  "小赚",
  "收米",
  "笑死",
  "叼毛",
  "夜宵",
  "肠粉",
  "火锅",
  "吃肉",
  "恋爱",
  "女朋友",
  "冒昧",
  "艾特",
];

export interface NormalizedReply {
  reply: string;
  emotion: Emotion;
  blockRiskDelta: number;
  moodDelta: number;
  quotedCatchphrase: string | null;
}

export interface ValidatedChatInput {
  message: string;
  history: ChatTurn[];
  mood: number;
  blockRisk: number;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function getClientPersonaPack(): PersonaClientPack {
  return {
    name: personaPack.name,
    subtitle: personaPack.subtitle,
    corpusSummary: personaPack.corpusSummary,
    coreTraits: personaPack.coreTraits,
    catchphrases: personaPack.catchphrases,
    iconicQuotes: personaPack.iconicQuotes,
    touchReactions: personaPack.touchReactions,
    actionReactions: personaPack.actionReactions,
    starterReactions: personaPack.starterReactions,
    starterPrompts: personaPack.starterPrompts,
    blockEggMessages: personaPack.blockEggMessages,
  };
}

export function validateChatPayload(body: unknown): ValidatedChatInput | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  if (typeof record.message !== "string") return null;
  const message = record.message.trim();
  if (message.length < 1 || message.length > 500) return null;

  const history: ChatTurn[] = [];
  if (Array.isArray(record.history)) {
    const sliced = record.history.slice(-12);
    for (const item of sliced) {
      if (!item || typeof item !== "object") continue;
      const turn = item as Record<string, unknown>;
      const role = turn.role === "assistant" ? "assistant" : turn.role === "user" ? "user" : null;
      if (!role || typeof turn.content !== "string") continue;
      const content = turn.content.trim().slice(0, 500);
      if (content) history.push({ role, content });
    }
  }

  const mood =
    typeof record.mood === "number" ? Math.round(clamp(record.mood, 0, 100)) : 65;
  const blockRisk =
    typeof record.blockRisk === "number"
      ? Math.round(clamp(record.blockRisk, 0, 100))
      : 15;

  return { message, history, mood, blockRisk };
}

function buildBigrams(text: string): Set<string> {
  const cleaned = text.replace(/\s+/g, "").toLowerCase();
  const grams = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    grams.add(cleaned.slice(i, i + 2));
  }
  return grams;
}

export function retrieveRelevantQuotes(
  message: string,
  topK = 5,
): { quotes: IconicQuote[]; fewShots: FewShotExample[] } {
  const lower = message.toLowerCase();
  const msgBigrams = buildBigrams(message);

  const scoredQuotes = personaPack.iconicQuotes.map((quote) => {
    let score = 0;
    const target = `${quote.text} ${quote.category} ${quote.scene} ${quote.keywords.join(" ")}`.toLowerCase();

    for (const kw of quote.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        score += 6;
      }
    }
    for (const bkw of BOOST_KEYWORDS) {
      const bLower = bkw.toLowerCase();
      if (lower.includes(bLower) && target.includes(bLower)) {
        score += 9;
      }
    }
    if (msgBigrams.size > 0) {
      const quoteBigrams = buildBigrams(`${quote.text}${quote.keywords.join("")}`);
      for (const gram of msgBigrams) {
        if (quoteBigrams.has(gram)) score += 1.5;
      }
    }
    return { quote, score };
  });

  scoredQuotes.sort((a, b) => b.score - a.score);
  const topQuotes = scoredQuotes.slice(0, topK).map((entry) => entry.quote);

  const scoredShots = personaPack.fewShotExamples.map((shot) => {
    let score = 0;
    const combined = `${shot.user} ${shot.assistant}`.toLowerCase();
    for (const bkw of BOOST_KEYWORDS) {
      const bLower = bkw.toLowerCase();
      if (lower.includes(bLower) && combined.includes(bLower)) {
        score += 10;
      }
    }
    const shotBigrams = buildBigrams(shot.user);
    for (const gram of msgBigrams) {
      if (shotBigrams.has(gram)) score += 2;
    }
    return { shot, score };
  });

  scoredShots.sort((a, b) => b.score - a.score);
  const topShots = scoredShots.slice(0, 4).map((entry) => entry.shot);

  return { quotes: topQuotes, fewShots: topShots };
}

export function buildChatMessages(
  message: string,
  history: ChatTurn[],
  mood: number,
  blockRisk: number,
): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const { quotes, fewShots } = retrieveRelevantQuotes(message, 5);

  const quoteLines = quotes
    .map((q) => `- 「${q.text}」（${q.category} · ${q.emotion}）`)
    .join("\n");

  const moodHint =
    blockRisk >= 75
      ? "当前警告：对方已经快踩到你拉黑红线了，语气更冷、更不耐烦，随时准备亮红牌。"
      : mood >= 78
        ? "当前状态：心情挺好，嘴上还是不饶人但带点松弛笑意。"
        : mood <= 35
          ? "当前状态：有点烦躁，话更短更冲。"
          : "当前状态：正常闲聊，松弛真实。";

  const systemInstruction = [
    personaPack.systemPrompt,
    "",
    `【此刻数值】心情=${mood}/100，拉黑风险=${blockRisk}/100。${moodHint}`,
    "",
    "【最相关的真实语录锚点（仅模仿语气节奏，自然化用，不要生硬背诵列表）】",
    quoteLines,
    "",
    "【输出格式铁律】",
    "只输出一个合法 JSON 对象，不要 markdown 代码块，不要额外解释，不要思考过程：",
    '{"reply":"向前会发出的话","emotion":"idle|talk|laugh|annoyed|surprised","blockRiskDelta":整数-30到45,"moodDelta":整数-30到30,"quotedCatchphrase":命中口头禅原文或null}',
    "【语境铁律】严格顺着用户当句语境回应，禁止盲目照抄名场面或颠倒主客体：例如对方请你喝奶茶时应顺势收下或傲娇回应，绝不反过来说“请你们喝奶茶”；对方喊“前姨”时必须正面怼回去或威胁拉黑，不能只敷衍“嗯哼。”。quotedCatchphrase 仅在回复自然包含口头禅时填写，否则填 null。",
    "如果上面的锚点语录或常用口头禅（如“笑死。”“蚊子腿也是肉。”“东边不亮西边亮。”“你就是太闲。”“别烦我，等下我又拉黑。”“想得美”）恰好贴合当前语境，优先原字复用或用“。”拼接两句短句，这样能命中真声克隆音频；若话题全新则自由发挥。",
    "注意：reply 保持极短（1句或2短句），冷句号收尾，禁感叹号！禁波浪号～，禁两字“哈哈”（可用“笑死。”或“哈哈哈”或[捂脸]）。",
  ].join("\n");

  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemInstruction },
  ];

  for (const shot of fewShots) {
    messages.push({ role: "user", content: shot.user });
    messages.push({
      role: "assistant",
      content: JSON.stringify({
        reply: shot.assistant,
        emotion: shot.emotion,
        blockRiskDelta: shot.emotion === "annoyed" ? 12 : shot.emotion === "laugh" ? -4 : 0,
        moodDelta: shot.emotion === "annoyed" ? -8 : shot.emotion === "laugh" ? 8 : 2,
        quotedCatchphrase: null,
      }),
    });
  }

  for (const turn of history.slice(-12)) {
    messages.push({ role: turn.role, content: turn.content });
  }

  messages.push({ role: "user", content: message });
  return messages;
}

export function stripThinkBlocks(raw: string): string {
  // Remove closed <think>...</think> blocks first
  let cleaned = raw.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
  // Remove unclosed trailing <think>... block
  const unclosedIdx = cleaned.search(/<think\b[^>]*>/i);
  if (unclosedIdx !== -1) {
    cleaned = cleaned.slice(0, unclosedIdx);
  }
  return cleaned.trim();
}

export function normalizeLaughFingerprint(text: string): string {
  const trimmed = text.trim();
  if (/^哈哈[。！!，,.\s]*$/.test(trimmed)) {
    return "笑死。";
  }
  return trimmed.replace(/(?<!哈)哈哈(?!哈)/g, "哈哈哈");
}

function normalizePunctuationAndText(raw: string): string {
  let text = stripThinkBlocks(raw)
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // Unwrap wrapping quotes if entire reply is quoted
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("“") && text.endsWith("”"))
  ) {
    text = text.slice(1, -1).trim();
  }

  // Collapse excessive whitespace/newlines into concise chat line
  text = text.replace(/\r?\n+/g, " ").replace(/\s{2,}/g, " ").trim();
  // Match real corpus: almost zero '！' and '～'
  text = text.replace(/[!！]+/g, "。").replace(/[~～]+/g, "");
  // Avoid double periods
  text = text.replace(/。{2,}/g, "。");
  // Match real corpus: 0 bare two-char "哈哈"
  text = normalizeLaughFingerprint(text);
  return text.slice(0, 120).trim();
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = stripThinkBlocks(text);
  const candidates: string[] = [cleaned];

  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fencedMatch && fencedMatch[1]) {
    candidates.unshift(fencedMatch[1].trim());
  }

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function inferEmotionFromText(text: string): Emotion {
  if (/拉黑|前姨|有病|别烦我|滚|冒昧|避嫌|太闲|想得美|很忙/.test(text)) {
    return "annoyed";
  }
  if (/笑死|哈哈哈|盆满钵满|麻袋装钱|小赚|请你们喝奶茶|好吃|火锅|呲牙|偷笑|破涕为笑|捂脸/.test(text)) {
    return "laugh";
  }
  if (/我靠|真假的|什么鬼|哇|？{1,}|啊\?/.test(text)) {
    return "surprised";
  }
  if (/睡觉|早点睡|洗澡|眼皮|晚安|树洞/.test(text)) {
    return "idle";
  }
  return "talk";
}

function findMatchedCatchphrase(reply: string, hint: unknown): string | null {
  if (typeof hint === "string") {
    const trimmed = hint.trim();
    if (trimmed && trimmed.length <= 24) return trimmed;
  }
  for (const phrase of personaPack.catchphrases) {
    const core = phrase.replace(/[。！？?]/g, "");
    if (core.length >= 2 && reply.includes(core)) {
      return phrase;
    }
  }
  return null;
}

function applyDeterministicTriggers(
  result: NormalizedReply,
  userMessage: string,
): NormalizedReply {
  let { reply, emotion, blockRiskDelta, moodDelta, quotedCatchphrase } = result;
  const msg = userMessage.trim();

  const calledQianyi = /前姨/.test(msg);
  const pushedBoundary = /私聊|查户口|多少钱|工资|住哪|地址|发照片|真人|连环|艾特|@向前|叫阿姨/.test(msg);
  const softened =
    /奶茶|霸王茶姬|喜茶|瑞幸|请客|发大财|发财|盆满钵满|暴富|前姐|抱歉|对不起|我错了|别生气|消消气/.test(
      msg,
    );

  if (calledQianyi) {
    emotion = "annoyed";
    blockRiskDelta = Math.max(blockRiskDelta, 18);
    moodDelta = Math.min(moodDelta, -10);
    if (/^(嗯哼|嗯|哦|行|好吧|呵呵|哈哈哈*)[。,.、\s]*$/.test(reply)) {
      const picked = deterministicPick(
        personaPack.actionReactions.callQianyi,
        msg,
      );
      reply = normalizePunctuationAndText(picked.text);
      quotedCatchphrase = findMatchedCatchphrase(reply, null);
    }
  } else if (pushedBoundary && !softened) {
    blockRiskDelta = Math.max(blockRiskDelta, 8);
    if (moodDelta > 0) moodDelta = -4;
    if (emotion === "idle" || emotion === "talk") {
      emotion = "annoyed";
    }
  } else if (softened) {
    blockRiskDelta = Math.min(blockRiskDelta, -6);
    moodDelta = Math.max(moodDelta, 6);
    if (emotion === "annoyed" && /奶茶|发大财|发财|前姐|对不起|我错了/.test(msg)) {
      emotion = /奶茶|发大财|发财/.test(msg) ? "laugh" : "talk";
    }
  }

  if (/请[你您].*奶茶|喝杯奶茶/.test(msg) && reply.includes("请你们喝奶茶")) {
    const picked = deterministicPick(personaPack.actionReactions.milktea, msg);
    reply = normalizePunctuationAndText(picked.text);
    emotion = picked.emotion;
    quotedCatchphrase = findMatchedCatchphrase(reply, null);
  }

  return {
    reply,
    emotion,
    blockRiskDelta: Math.round(clamp(blockRiskDelta, -30, 45)),
    moodDelta: Math.round(clamp(moodDelta, -30, 30)),
    quotedCatchphrase,
  };
}

export function postProcessReply(
  rawOutput: string | Record<string, unknown>,
  userMessage: string,
  _mood: number,
  _blockRisk: number,
): NormalizedReply {
  let parsed: Record<string, unknown> | null = null;
  let plainCandidate = "";

  if (typeof rawOutput === "string") {
    parsed = extractJsonObject(rawOutput);
    plainCandidate = stripThinkBlocks(rawOutput);
  } else if (rawOutput && typeof rawOutput === "object") {
    parsed = rawOutput;
  }

  let replyText = "";
  let emotion: Emotion = "talk";
  let blockRiskDelta = 0;
  let moodDelta = 0;
  let catchphraseHint: unknown = null;

  if (parsed && typeof parsed.reply === "string" && parsed.reply.trim()) {
    replyText = normalizePunctuationAndText(parsed.reply);
    if (typeof parsed.emotion === "string" && VALID_EMOTIONS.has(parsed.emotion as Emotion)) {
      emotion = parsed.emotion as Emotion;
    } else {
      emotion = inferEmotionFromText(replyText);
    }
    blockRiskDelta =
      typeof parsed.blockRiskDelta === "number" ? parsed.blockRiskDelta : 0;
    moodDelta = typeof parsed.moodDelta === "number" ? parsed.moodDelta : 0;
    catchphraseHint = parsed.quotedCatchphrase;
  } else {
    replyText = normalizePunctuationAndText(plainCandidate);
    emotion = inferEmotionFromText(replyText);
  }

  if (!replyText) {
    return buildLocalFallbackReply(userMessage, _mood, _blockRisk);
  }

  const normalized: NormalizedReply = {
    reply: replyText,
    emotion,
    blockRiskDelta: Math.round(clamp(blockRiskDelta, -30, 45)),
    moodDelta: Math.round(clamp(moodDelta, -30, 30)),
    quotedCatchphrase: findMatchedCatchphrase(replyText, catchphraseHint),
  };

  return applyDeterministicTriggers(normalized, userMessage);
}

function deterministicPick<T>(items: T[], seedText: string): T {
  let hash = 0;
  for (let i = 0; i < seedText.length; i++) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return items[hash % items.length];
}

export function buildLocalFallbackReply(
  userMessage: string,
  mood: number,
  blockRisk: number,
): NormalizedReply {
  const msg = userMessage.trim();

  if (/前姨/.test(msg)) {
    const picked = deterministicPick(personaPack.actionReactions.callQianyi, `${msg}:${blockRisk}`);
    return applyDeterministicTriggers(
      {
        reply: normalizePunctuationAndText(picked.text),
        emotion: picked.emotion,
        blockRiskDelta: picked.blockRiskDelta,
        moodDelta: picked.moodDelta,
        quotedCatchphrase: findMatchedCatchphrase(picked.text, null),
      },
      msg,
    );
  }

  if (/奶茶|霸王茶姬|请喝|请我喝/.test(msg)) {
    const picked = deterministicPick(personaPack.actionReactions.milktea, `${msg}:${mood}`);
    return applyDeterministicTriggers(
      {
        reply: normalizePunctuationAndText(picked.text),
        emotion: picked.emotion,
        blockRiskDelta: picked.blockRiskDelta,
        moodDelta: picked.moodDelta,
        quotedCatchphrase: findMatchedCatchphrase(picked.text, null),
      },
      msg,
    );
  }

  if (/发财|发大财|暴富|小赚|涨停|收米|盆满钵满|股票/.test(msg)) {
    const picked = deterministicPick(personaPack.actionReactions.fortune, `${msg}:${mood}`);
    return applyDeterministicTriggers(
      {
        reply: normalizePunctuationAndText(picked.text),
        emotion: picked.emotion,
        blockRiskDelta: picked.blockRiskDelta,
        moodDelta: picked.moodDelta,
        quotedCatchphrase: findMatchedCatchphrase(picked.text, null),
      },
      msg,
    );
  }

  if (/肯德基|v我50|V我50|转50/.test(msg)) {
    return applyDeterministicTriggers(
      {
        reply: "别吧。我不忍心看你吃肯德基。",
        emotion: "laugh",
        blockRiskDelta: 2,
        moodDelta: 4,
        quotedCatchphrase: "别吧。我不忍心看你吃肯德基。",
      },
      msg,
    );
  }

  const { quotes } = retrieveRelevantQuotes(msg, 3);
  const chosen = quotes[0] ?? deterministicPick(personaPack.iconicQuotes, `${msg}:${mood}`);
  return applyDeterministicTriggers(
    {
      reply: normalizePunctuationAndText(chosen.text),
      emotion: chosen.emotion,
      blockRiskDelta: chosen.emotion === "annoyed" ? 8 : chosen.emotion === "laugh" ? -2 : 0,
      moodDelta: chosen.emotion === "annoyed" ? -4 : chosen.emotion === "laugh" ? 5 : 1,
      quotedCatchphrase: findMatchedCatchphrase(chosen.text, chosen.text),
    },
    msg,
  );
}

export function extractModelText(output: unknown): string | Record<string, unknown> | null {
  if (typeof output === "string") return output;
  if (!output || typeof output !== "object") return null;

  const obj = output as Record<string, unknown>;
  // OpenAI-compatible shape
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === "string") return msg.content;
    if (typeof first?.text === "string") return first.text;
  }
  // Workers AI direct response string or parsed JSON object
  if (typeof obj.response === "string") return obj.response;
  if (obj.response && typeof obj.response === "object" && !Array.isArray(obj.response)) {
    return obj.response as Record<string, unknown>;
  }
  // Already structured JSON object
  if (typeof obj.reply === "string") {
    return obj;
  }
  return null;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint8(input: string): Uint8Array | null {
  const cleaned = input.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!cleaned) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(cleaned)) return null;
  try {
    const binary = atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}
