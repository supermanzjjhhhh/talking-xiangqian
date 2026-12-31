/**
 * 零依赖纯前端 QR Code 编码与绘制模块（符合 ISO/IEC 18004，支持 Byte 模式与 M 级纠错，版本 1–10）。
 * 仅在分享卡片引擎懒加载时引入，不增加首屏体积。
 */

interface BlockSpec {
  count: number;
  dataCodewords: number;
  eccCodewords: number;
}

interface VersionSpec {
  version: number;
  totalDataCodewords: number;
  blocks: BlockSpec[];
  alignmentCenters: number[];
}

// ECC 纠错等级 M（格式位 00）对应的版本 1–10 规格表
const VERSION_SPECS_M: VersionSpec[] = [
  { version: 1, totalDataCodewords: 16, blocks: [{ count: 1, dataCodewords: 16, eccCodewords: 10 }], alignmentCenters: [] },
  { version: 2, totalDataCodewords: 28, blocks: [{ count: 1, dataCodewords: 28, eccCodewords: 16 }], alignmentCenters: [6, 18] },
  { version: 3, totalDataCodewords: 44, blocks: [{ count: 1, dataCodewords: 44, eccCodewords: 26 }], alignmentCenters: [6, 22] },
  { version: 4, totalDataCodewords: 64, blocks: [{ count: 2, dataCodewords: 32, eccCodewords: 18 }], alignmentCenters: [6, 26] },
  { version: 5, totalDataCodewords: 86, blocks: [{ count: 2, dataCodewords: 43, eccCodewords: 24 }], alignmentCenters: [6, 30] },
  { version: 6, totalDataCodewords: 108, blocks: [{ count: 4, dataCodewords: 27, eccCodewords: 16 }], alignmentCenters: [6, 34] },
  { version: 7, totalDataCodewords: 124, blocks: [{ count: 4, dataCodewords: 31, eccCodewords: 18 }], alignmentCenters: [6, 22, 38] },
  {
    version: 8,
    totalDataCodewords: 154,
    blocks: [
      { count: 2, dataCodewords: 38, eccCodewords: 22 },
      { count: 2, dataCodewords: 39, eccCodewords: 22 },
    ],
    alignmentCenters: [6, 24, 42],
  },
  {
    version: 9,
    totalDataCodewords: 182,
    blocks: [
      { count: 3, dataCodewords: 36, eccCodewords: 22 },
      { count: 2, dataCodewords: 37, eccCodewords: 22 },
    ],
    alignmentCenters: [6, 26, 46],
  },
  {
    version: 10,
    totalDataCodewords: 216,
    blocks: [
      { count: 4, dataCodewords: 43, eccCodewords: 26 },
      { count: 1, dataCodewords: 44, eccCodewords: 26 },
    ],
    alignmentCenters: [6, 28, 50],
  },
];

// GF(256) 指数表与对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11d）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, eccLen: number): Uint8Array {
  const gen = buildRsGenerator(eccLen);
  const rem = new Uint8Array(eccLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[eccLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < eccLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS_M) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const overheadBytes = Math.ceil((4 + countBits) / 8);
    if (byteLength + overheadBytes <= spec.totalDataCodewords) {
      return spec;
    }
  }
  return VERSION_SPECS_M[VERSION_SPECS_M.length - 1];
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const countBits = spec.version <= 9 ? 8 : 16;
  const maxBytes = spec.totalDataCodewords - Math.ceil((4 + countBits) / 8);
  const payload = bytes.length > maxBytes ? bytes.slice(0, maxBytes) : bytes;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte 模式标识 0100
  pushBits(0b0100, 4);
  pushBits(payload.length, countBits);
  for (let i = 0; i < payload.length; i++) {
    pushBits(payload[i], 8);
  }

  const totalBits = spec.totalDataCodewords * 8;
  const terminatorLen = Math.min(4, totalBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = (val << 1) | bits[i + b];
    }
    codewords[byteIdx++] = val;
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (byteIdx < spec.totalDataCodewords) {
    codewords[byteIdx++] = padBytes[padIdx % 2];
    padIdx++;
  }
  return codewords;
}

function buildFinalCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;

  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i++) {
      const slice = data.slice(offset, offset + group.dataCodewords);
      offset += group.dataCodewords;
      dataBlocks.push(slice);
      eccBlocks.push(computeRsRemainder(slice, group.eccCodewords));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const maxEccLen = Math.max(...eccBlocks.map((b) => b.length));
  const totalLen =
    dataBlocks.reduce((acc, b) => acc + b.length, 0) +
    eccBlocks.reduce((acc, b) => acc + b.length, 0);

  const result = new Uint8Array(totalLen);
  let outIdx = 0;
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result[outIdx++] = block[i];
    }
  }
  for (let i = 0; i < maxEccLen; i++) {
    for (const block of eccBlocks) {
      if (i < block.length) result[outIdx++] = block[i];
    }
  }
  return result;
}

function computeFormatBits(mask: number): number {
  // ECC M = 00
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function evaluatePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // 规则 1：同行/同列连续 5 个及以上同色模块
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // 规则 2：2x2 同色块
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r][c];
      if (
        modules[r][c + 1] === color &&
        modules[r + 1][c] === color &&
        modules[r + 1][c + 1] === color
      ) {
        penalty += 3;
      }
    }
  }

  // 规则 4：深浅色比例失衡
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) darkCount++;
    }
  }
  const total = size * size;
  const deviation = Math.abs((darkCount * 100) / total - 50);
  penalty += Math.floor(deviation / 5) * 10;

  return penalty;
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

/**
 * 将任意文本编码为标准 QR Code 布尔矩阵（true 为深色模块）。
 */
export function encodeQrMatrix(text: string): QrMatrix {
  const safeText = text.trim() || "https://xiangqian.jjboy.de5.net/";
  const bytes = utf8Bytes(safeText);
  const spec = selectVersion(bytes.length);
  const size = spec.version * 4 + 17;

  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalCodewords = buildFinalCodewords(dataCodewords, spec);

  const isFunction: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const baseModules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunctionModule = (row: number, col: number, dark: boolean) => {
    if (row < 0 || row >= size || col < 0 || col >= size) return;
    baseModules[row][col] = dark;
    isFunction[row][col] = true;
  };

  // 绘制三个定位图案及分隔符
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = inOuter && (dist === 0 || dist === 1 || dist === 3);
        setFunctionModule(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 绘制定位时序线
  for (let i = 8; i < size - 8; i++) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }

  // 绘制校正图案
  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = centers[i];
      const cc = centers[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunctionModule(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // 预留格式信息区域与固定暗模块
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunctionModule(8, i, false);
      setFunctionModule(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunctionModule(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFunctionModule(size - 1 - i, 8, false);
  }
  setFunctionModule(size - 8, 8, true);

  // 版本 >= 7 时写入版本信息
  if (spec.version >= 7) {
    const versionBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((versionBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunctionModule(a, b, dark);
      setFunctionModule(b, a, dark);
    }
  }

  // 按标准 Z 字形路径填入数据与纠错码字
  let bitIndex = 0;
  const totalDataBits = finalCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const row = upward ? size - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx++) {
        const col = right - dx;
        if (!isFunction[row][col]) {
          let dark = false;
          if (bitIndex < totalDataBits) {
            const byte = finalCodewords[bitIndex >>> 3];
            dark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
          }
          baseModules[row][col] = dark;
          bitIndex++;
        }
      }
    }
  }

  const writeFormatInfo = (grid: boolean[][], mask: number) => {
    const formatBits = computeFormatBits(mask);
    for (let i = 0; i <= 5; i++) grid[8][i] = ((formatBits >>> i) & 1) === 1;
    grid[8][7] = ((formatBits >>> 6) & 1) === 1;
    grid[8][8] = ((formatBits >>> 7) & 1) === 1;
    grid[7][8] = ((formatBits >>> 8) & 1) === 1;
    for (let i = 9; i < 15; i++) grid[14 - i][8] = ((formatBits >>> i) & 1) === 1;

    for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = ((formatBits >>> i) & 1) === 1;
    for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = ((formatBits >>> i) & 1) === 1;
    grid[size - 8][8] = true;
  };

  // 遍历 8 种掩码并挑选惩罚分最低的方案
  let bestModules = baseModules;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : maskCondition(mask, r, c) ? !val : val)),
    );
    writeFormatInfo(candidate, mask);
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return { version: spec.version, size, modules: bestModules };
}

export interface DrawQrOptions {
  foreground?: string;
  background?: string;
  quietZoneModules?: number;
  radius?: number;
}

/**
 * 在 Canvas 2D 上下文中绘制清晰锐利的二维码。
 */
export function drawQrCode(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  options?: DrawQrOptions,
): QrMatrix {
  const qr = encodeQrMatrix(text);
  const fg = options?.foreground ?? "#1f1210";
  const bg = options?.background ?? "#ffffff";
  const quiet = options?.quietZoneModules ?? 2;
  const radius = options?.radius ?? 14;

  ctx.save();
  // 绘制带圆角的白色静区底板
  ctx.fillStyle = bg;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, size, size, radius);
  } else {
    ctx.rect(x, y, size, size);
  }
  ctx.fill();

  const totalModules = qr.size + quiet * 2;
  const cellSize = size / totalModules;
  const originX = x + quiet * cellSize;
  const originY = y + quiet * cellSize;

  ctx.fillStyle = fg;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) {
        const rx = Math.floor(originX + c * cellSize);
        const ry = Math.floor(originY + r * cellSize);
        const rw = Math.ceil(originX + (c + 1) * cellSize) - rx;
        const rh = Math.ceil(originY + (r + 1) * cellSize) - ry;
        ctx.fillRect(rx, ry, rw, rh);
      }
    }
  }
  ctx.restore();
  return qr;
}
