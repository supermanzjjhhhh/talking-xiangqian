import type { Emotion } from "../types";

export const EDGE_TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
export const EDGE_CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR_VERSION = EDGE_CHROMIUM_FULL_VERSION.split(".")[0];
export const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VERSION}`;
const EDGE_BASE_URL = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const EDGE_WSS_HTTPS_URL = `https://${EDGE_BASE_URL}/edge/v1?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}`;
const EDGE_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`;

export const ALLOWED_NEURAL_VOICES = [
  "zh-TW-HsiaoYuNeural",
  "zh-TW-HsiaoChenNeural",
  "zh-CN-XiaoxiaoNeural",
  "zh-CN-XiaoyiNeural",
  "zh-CN-liaoning-XiaobeiNeural",
  "zh-CN-shaanxi-XiaoniNeural",
] as const;

export type NeuralVoiceName = (typeof ALLOWED_NEURAL_VOICES)[number];

export const DEFAULT_NEURAL_VOICE: NeuralVoiceName = "zh-TW-HsiaoYuNeural";

const ALLOWED_VOICE_SET = new Set<string>(ALLOWED_NEURAL_VOICES);

// ---- Edge TTS v2 DRM (ported faithfully from rany2/edge-tts src/edge_tts/drm.py) ----
const WIN_EPOCH = 11644473600;
const S_TO_NS = 1e9;

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
];
const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS: ReadonlyArray<[number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

function rotr(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

function rol16(value: number): number {
  return (((value << 16) | (value >>> 16)) >>> 0);
}

function sigma0(value: number): number {
  return (rotr(value, 7) ^ rotr(value, 18) ^ (value >>> 3)) >>> 0;
}

function sigma1(value: number): number {
  return (rotr(value, 17) ^ rotr(value, 19) ^ (value >>> 10)) >>> 0;
}

function sha256Rounds(state: number[], words: number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i++) {
    const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + s1 + ch + constants[i] + words[i]) >>> 0;
    const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (s0 + maj) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSha256Schedule(words: number[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    words[i] = (sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

function sha256Init(data: Uint8Array): number[] {
  const words = new Array<number>(64).fill(0);
  words[14] = ((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0;
  words[15] = ((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let v = SHA256_SCHEDULE[i - 16] >>> 0;
    if (i - 2 >= 14) {
      const s1 = sigma1(words[i - 2]);
      v = (v + (i === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : s1)) >>> 0;
    }
    if (i - 7 >= 14) {
      v = (v + words[i - 7]) >>> 0;
    }
    if (i - 15 >= 14) {
      const s0 = sigma0(words[i - 15]);
      v = (v + (i === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : s0)) >>> 0;
    }
    words[i] = v >>> 0;
  }
  words[30] =
    (sigma1(words[28]) +
      words[23] +
      sigma0(words[15]) +
      words[14] +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]) >>>
    0;
  expandSha256Schedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, idx) => (x + working[idx]) >>> 0);
}

function sha256Digest(data: Uint8Array): Uint8Array {
  if (data.length < 7) {
    throw new Error("Token salt must contain at least seven bytes");
  }
  const totalLen = 57 + data.length;
  const tail = data.subarray(7);
  const padZeroLen = (((55 - totalLen) % 64) + 64) % 64;
  const padded = new Uint8Array(tail.length + 1 + padZeroLen + 8);
  padded.set(tail, 0);
  padded[tail.length] = 0x80;
  const dv = new DataView(padded.buffer);
  const bitLen = BigInt(totalLen) * 8n;
  dv.setUint32(padded.length - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
  dv.setUint32(padded.length - 4, Number(bitLen & 0xffffffffn), false);

  let state = sha256Init(data);
  const words = new Array<number>(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      words[i] = dv.getUint32(offset + i * 4, false);
    }
    expandSha256Schedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + working[idx]) >>> 0);
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) {
    outView.setUint32(i * 4, state[i], false);
  }
  return out;
}

function wordsLe4Even(data: Uint8Array): number[] {
  const padLen = (4 - (data.length % 4)) % 4;
  const padded = new Uint8Array(data.length + padLen);
  padded.set(data, 0);
  const dv = new DataView(padded.buffer);
  const words: number[] = [];
  for (let i = 0; i < padded.length; i += 4) {
    words.push(dv.getUint32(i, true));
  }
  if (words.length % 2 !== 0) {
    words.push(0);
  }
  return words;
}

function cs64Digest(data: Uint8Array, digest: Uint8Array): [number, number] {
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const keyA = (dv.getUint32(0, true) | 1) >>> 0;
  const keyB = (dv.getUint32(4, true) | 1) >>> 0;
  const factor0 = Math.imul(keyA, CS64_FACTOR) >>> 0;
  const factor1 = Math.imul(keyB, CS64_FACTOR) >>> 0;

  const terms: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < CS64_COEFFICIENTS.length; i++) {
    const [coeff, offset] = CS64_COEFFICIENTS[i];
    terms.push(Math.imul(coeff, i % 2 === 0 ? factor0 : factor1) >>> 0);
    offsets.push(offset >>> 0);
  }

  const prefixed = new Uint8Array(data.length + 1);
  prefixed[0] = 0;
  prefixed.set(data, 1);
  const inputWords = wordsLe4Even(prefixed);
  for (let i = 0; i < inputWords.length; i++) {
    const word = inputWords[i];
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + Math.imul(CS64_ADJUSTMENT0, factor0)) >>> 0;
      offset = (offset + CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];

    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + Math.imul(rol16(q), 0xc3efea97) + q) >>> 0;

    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }

  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function bytesToHexUpper(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex.toUpperCase();
}

export function generateSecMsGecV2(unixTimestampSec?: number): string {
  let ticks = unixTimestampSec ?? Date.now() / 1000;
  ticks += WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= S_TO_NS / 100;
  const payload = `${ticks.toFixed(0)}${EDGE_TRUSTED_CLIENT_TOKEN}`;
  const data = new TextEncoder().encode(payload);
  const digest = sha256Digest(data);
  const [cs0, cs1] = cs64Digest(data, digest);
  const csBytes = new Uint8Array(8);
  const csView = new DataView(csBytes.buffer);
  csView.setUint32(0, cs0, true);
  csView.setUint32(4, cs1, true);
  return `${bytesToHexUpper(csBytes)}-${bytesToHexUpper(digest)}`;
}

// ---- Text Normalization & Prosody ----
export function cleanTextForTts(text: string): string {
  return text
    .replace(/\[[^\]]{1,8}\]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/[“”"]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function resolveNeuralVoice(voice?: string): NeuralVoiceName {
  if (typeof voice === "string" && ALLOWED_VOICE_SET.has(voice)) {
    return voice as NeuralVoiceName;
  }
  return DEFAULT_NEURAL_VOICE;
}

export function getEmotionProsody(
  emotion?: Emotion,
  voice: NeuralVoiceName = DEFAULT_NEURAL_VOICE,
): { rate: string; pitch: string } {
  if (voice === "zh-TW-HsiaoYuNeural") {
    switch (emotion) {
      case "annoyed":
        return { rate: "+18%", pitch: "-1Hz" };
      case "laugh":
        return { rate: "+15%", pitch: "+3Hz" };
      case "surprised":
        return { rate: "+19%", pitch: "+5Hz" };
      case "idle":
        return { rate: "+8%", pitch: "-1Hz" };
      default:
        return { rate: "+14%", pitch: "+0Hz" };
    }
  }
  if (voice === "zh-TW-HsiaoChenNeural") {
    switch (emotion) {
      case "annoyed":
        return { rate: "+12%", pitch: "-2Hz" };
      case "laugh":
        return { rate: "+10%", pitch: "+2Hz" };
      case "surprised":
        return { rate: "+14%", pitch: "+4Hz" };
      case "idle":
        return { rate: "+4%", pitch: "-2Hz" };
      default:
        return { rate: "+8%", pitch: "+0Hz" };
    }
  }
  switch (emotion) {
    case "annoyed":
      return { rate: "+8%", pitch: "-3Hz" };
    case "laugh":
      return { rate: "+5%", pitch: "+2Hz" };
    case "surprised":
      return { rate: "+9%", pitch: "+5Hz" };
    case "idle":
      return { rate: "-4%", pitch: "-2Hz" };
    default:
      return { rate: "+2%", pitch: "+0Hz" };
  }
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function resolveFullVoiceName(shortName: string): string {
  const match = /^([a-z]{2,})-([A-Z]{2,})-(.+Neural)$/.exec(shortName);
  if (!match) return shortName;
  const [, lang] = match;
  let [, , region, name] = match;
  if (name.includes("-")) {
    const parts = name.split("-");
    region += `-${parts[0]}`;
    name = parts[1];
  }
  return `Microsoft Server Speech Text to Speech Voice (${lang}-${region}, ${name})`;
}

function randomHex(byteLen: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLen));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function edgeTimestamp(): string {
  return new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
}

function parseBinaryMessage(buffer: Uint8Array): [Record<string, string>, Uint8Array] {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const headerLen = view.getUint16(0, false);
  const headerStr = new TextDecoder().decode(buffer.subarray(2, 2 + headerLen));
  const headers: Record<string, string> = {};
  for (const line of headerStr.split("\r\n")) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
  }
  return [headers, buffer.subarray(2 + headerLen)];
}

function parseTextHeaders(text: string): Record<string, string> {
  const end = text.indexOf("\r\n\r\n");
  const hdrBlock = end >= 0 ? text.slice(0, end) : text;
  const headers: Record<string, string> = {};
  for (const line of hdrBlock.split("\r\n")) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
  }
  return headers;
}

function extractBinaryBytesSync(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (
    data instanceof ArrayBuffer ||
    Object.prototype.toString.call(data) === "[object ArrayBuffer]"
  ) {
    return new Uint8Array(data as ArrayBuffer);
  }
  return null;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

let cachedClockSkewSec = 0;

async function synthesizeEdgeOnce(
  text: string,
  voice: NeuralVoiceName,
  emotion: Emotion | undefined,
  timeoutMs: number,
  clockSkewSec: number,
): Promise<{ audio: Uint8Array; serverDate?: string }> {
  const gec = generateSecMsGecV2(Date.now() / 1000 + clockSkewSec);
  const connId = randomHex(16);
  const muid = randomHex(16).toUpperCase();
  const url = `${EDGE_WSS_HTTPS_URL}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;

  const resp = await fetch(url, {
    headers: {
      Upgrade: "websocket",
      "User-Agent": EDGE_USER_AGENT,
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      Origin: EDGE_ORIGIN,
      Pragma: "no-cache",
      "Cache-Control": "no-cache",
      Cookie: `muid=${muid};`,
    },
  });

  const ws = (resp as Response & { webSocket?: WebSocket | null }).webSocket;
  if (!ws) {
    const dateHdr = resp.headers.get("Date") ?? undefined;
    const err = new Error(`edge_ws_upgrade_failed_${resp.status}`) as Error & {
      status?: number;
      serverDate?: string;
    };
    err.status = resp.status;
    err.serverDate = dateHdr;
    throw err;
  }

  ws.accept();
  const { rate, pitch } = getEmotionProsody(emotion, voice);
  const fullVoice = resolveFullVoiceName(voice);
  const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${fullVoice}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;

  const audioChunks: Uint8Array[] = [];
  const pendingBlobs: Promise<void>[] = [];
  let txtCount = 0;
  let binCount = 0;
  const seenTypes = new Set<string>();
  const seenPaths = new Set<string>();

  const pushBinaryFrame = (buf: Uint8Array) => {
    binCount += 1;
    if (buf.byteLength < 2) return;
    const [headers, payload] = parseBinaryMessage(buf);
    if (headers["path"]) seenPaths.add(`bin:${headers["path"]}`);
    if (headers["path"] === "audio" && payload.byteLength > 0) {
      audioChunks.push(payload);
    }
  };

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // Ignore
      }
      reject(new Error(`edge_tts_timeout_${timeoutMs}ms`));
    }, timeoutMs);

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };

    ws.addEventListener("message", (event) => {
      const data: unknown = event.data;
      seenTypes.add(
        typeof data === "string"
          ? "string"
          : data instanceof Blob
            ? "blob"
            : Object.prototype.toString.call(data),
      );
      if (typeof data === "string") {
        txtCount += 1;
        const headers = parseTextHeaders(data);
        if (headers["path"]) seenPaths.add(`txt:${headers["path"]}`);
        if (headers["path"] === "turn.end") {
          void Promise.all(pendingBlobs)
            .catch(() => undefined)
            .finally(() => {
              try {
                ws.close();
              } catch {
                // Ignore
              }
              finish();
            });
        }
        return;
      }

      const syncBytes = extractBinaryBytesSync(data);
      if (syncBytes) {
        pushBinaryFrame(syncBytes);
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        const p = data.arrayBuffer().then((ab) => {
          pushBinaryFrame(new Uint8Array(ab));
        });
        pendingBlobs.push(p);
      }
    });

    ws.addEventListener("error", () => {
      finish(new Error("edge_ws_error"));
    });

    ws.addEventListener("close", () => {
      void Promise.all(pendingBlobs)
        .catch(() => undefined)
        .finally(() => {
          if (audioChunks.length > 0) finish();
          else {
            finish(
              new Error(
                `edge_ws_closed_without_audio(txt=${txtCount},bin=${binCount},types=${Array.from(seenTypes).join("|")},paths=${Array.from(seenPaths).join("|")})`,
              ),
            );
          }
        });
    });

    try {
      const ts = edgeTimestamp();
      ws.send(
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`,
      );
      ws.send(
        `X-RequestId:${randomHex(16)}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`,
      );
    } catch (e) {
      finish(e instanceof Error ? e : new Error(String(e)));
    }
  });

  if (audioChunks.length === 0) {
    throw new Error(
      `edge_no_audio_received(txt=${txtCount},bin=${binCount},types=${Array.from(seenTypes).join("|")},paths=${Array.from(seenPaths).join("|")})`,
    );
  }
  return { audio: concatUint8Arrays(audioChunks) };
}

export async function synthesizeEdgeNeuralTts(
  text: string,
  options?: { voice?: string; emotion?: Emotion; timeoutMs?: number },
): Promise<{ audio: Uint8Array; voice: NeuralVoiceName }> {
  const voice = resolveNeuralVoice(options?.voice);
  const timeoutMs = options?.timeoutMs ?? 9000;

  try {
    const res = await synthesizeEdgeOnce(
      text,
      voice,
      options?.emotion,
      timeoutMs,
      cachedClockSkewSec,
    );
    return { audio: res.audio, voice };
  } catch (err) {
    const typed = err as Error & { status?: number; serverDate?: string };
    if (typed.status === 403 && typed.serverDate) {
      const serverMs = Date.parse(typed.serverDate);
      if (Number.isFinite(serverMs)) {
        cachedClockSkewSec = (serverMs - Date.now()) / 1000;
        const retry = await synthesizeEdgeOnce(
          text,
          voice,
          options?.emotion,
          timeoutMs,
          cachedClockSkewSec,
        );
        return { audio: retry.audio, voice };
      }
    }
    throw err;
  }
}

export const CLONE_HOOK_TIMEOUT_MS = 18000;

export async function synthesizeCloneHook(
  text: string,
  env: {
    TTS_CLONE_API_URL?: string;
    TTS_CLONE_API_KEY?: string;
    TTS_CLONE_VOICE_ID?: string;
  },
  emotion?: Emotion,
): Promise<Uint8Array | null> {
  if (!env.TTS_CLONE_API_URL || !env.TTS_CLONE_API_KEY) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLONE_HOOK_TIMEOUT_MS);
  try {
    const res = await fetch(env.TTS_CLONE_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.TTS_CLONE_API_KEY}`,
      },
      body: JSON.stringify({
        input: text,
        voice: env.TTS_CLONE_VOICE_ID || "default",
        emotion: emotion ?? "talk",
        response_format: "mp3",
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`clone_hook_http_${res.status}`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > 0 ? buf : null;
  } finally {
    clearTimeout(timer);
  }
}
