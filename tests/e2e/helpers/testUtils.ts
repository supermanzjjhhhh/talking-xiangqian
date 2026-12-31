import { expect, type ConsoleMessage, type Page } from "@playwright/test";

export const isLiveMode = Boolean(process.env.PLAYWRIGHT_BASE_URL?.trim());

/**
 * Filter out known benign headless Chromium console noise (e.g., WebGL software
 * fallback or audio autoplay policy messages) while keeping real runtime errors.
 */
export function isBenignHeadlessError(message: ConsoleMessage): boolean {
  const text = message.text();
  return (
    /WebGL|SwiftShader|ANGLE|GPU process|software WebGL/i.test(text) ||
    /play\(\) failed because the user didn't interact|AudioContext was not allowed to start|NotAllowedError/i.test(
      text,
    )
  );
}

export function attachErrorCollectors(
  page: Page,
  options?: { allowConsoleError?: RegExp },
) {
  const pageErrors: Error[] = [];
  const consoleErrors: string[] = [];

  page.on("pageerror", (error) => {
    pageErrors.push(error);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && !isBenignHeadlessError(msg)) {
      if (options?.allowConsoleError?.test(msg.text())) {
        return;
      }
      consoleErrors.push(msg.text());
    }
  });

  return {
    assertNoErrors() {
      expect(
        pageErrors,
        `Unexpected pageerror(s): ${pageErrors.map((e) => e.message).join("; ")}`,
      ).toEqual([]);
      expect(
        consoleErrors,
        `Unexpected console.error(s): ${consoleErrors.join("; ")}`,
      ).toEqual([]);
    },
  };
}

/**
 * Intercept /api/tts so UI interactions never consume external TTS quotas.
 */
export async function mockSilentTts(page: Page): Promise<void> {
  await page.route("**/api/tts", async (route) => {
    await route.fulfill({
      status: 204,
      body: "",
    });
  });
}

// 1x1 transparent PNG (67 bytes) used for all 16 texture slots in the synthetic GLB fixture.
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

/**
 * Build a minimal valid glTF 2.0 binary (.glb) in memory that satisfies all
 * structural checks in `src/character3d/refit.ts` and `refitMotion.ts`:
 * - 16 textures referencing a 1x1 PNG image
 * - SkinnedMesh `hair_ribbons` (with baseColorTexture)
 * - SkinnedMesh `head_skin` with all 7 required morph targets
 * - `hat_bucket` and `glasses_frame` accessory meshes
 * - 6 skeleton bones (`spine`, `chest`, `neck`, `head`, `eye.L`, `eye.R`)
 */
export function createMinimalRefitGlb(): Buffer {
  const pngBytes = Buffer.from(TINY_PNG_BASE64, "base64");

  // 1 triangle (3 vertices)
  const positions = new Float32Array([
    -0.1, 1.4, 0.0,
    0.1, 1.4, 0.0,
    0.0, 1.6, 0.0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0.5, 1,
  ]);
  const morphDelta = new Float32Array([
    0, 0, 0.001,
    0, 0, 0.001,
    0, 0, 0.001,
  ]);
  const joints = new Uint16Array([
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ]);
  const weights = new Float32Array([
    1, 0, 0, 0,
    1, 0, 0, 0,
    1, 0, 0, 0,
  ]);
  const indices = new Uint16Array([0, 1, 2]);

  // 6 identity 4x4 matrices for the 6 skeleton joints
  const ibm = new Float32Array(6 * 16);
  for (let i = 0; i < 6; i++) {
    ibm[i * 16 + 0] = 1;
    ibm[i * 16 + 5] = 1;
    ibm[i * 16 + 10] = 1;
    ibm[i * 16 + 15] = 1;
  }

  const chunks: Buffer[] = [];
  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number }> = [];
  let offset = 0;

  function pushView(buf: Buffer): number {
    // 4-byte align each bufferView
    const pad = (4 - (offset % 4)) % 4;
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const idx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.byteLength });
    chunks.push(buf);
    offset += buf.byteLength;
    return idx;
  }

  const bvPng = pushView(pngBytes);
  const bvPos = pushView(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength));
  const bvNorm = pushView(Buffer.from(normals.buffer, normals.byteOffset, normals.byteLength));
  const bvUv = pushView(Buffer.from(uvs.buffer, uvs.byteOffset, uvs.byteLength));
  const bvMorph = pushView(Buffer.from(morphDelta.buffer, morphDelta.byteOffset, morphDelta.byteLength));
  const bvJoints = pushView(Buffer.from(joints.buffer, joints.byteOffset, joints.byteLength));
  const bvWeights = pushView(Buffer.from(weights.buffer, weights.byteOffset, weights.byteLength));
  const bvIndices = pushView(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength));
  const bvIbm = pushView(Buffer.from(ibm.buffer, ibm.byteOffset, ibm.byteLength));

  // Pad total BIN chunk to 4 bytes
  const binPad = (4 - (offset % 4)) % 4;
  if (binPad > 0) {
    chunks.push(Buffer.alloc(binPad));
    offset += binPad;
  }
  const binBuffer = Buffer.concat(chunks);

  const targetNames = [
    "blink_L",
    "blink_R",
    "browUp_L",
    "browUp_R",
    "smile_L",
    "smile_R",
    "jawOpen",
  ];

  const gltf = {
    asset: { version: "2.0", generator: "talking-xiangqian-e2e-fixture" },
    scene: 0,
    scenes: [{ nodes: [0, 6, 7, 8, 9] }],
    nodes: [
      // 0..5: skeleton bones
      { name: "spine", children: [1] },
      { name: "chest", children: [2] },
      { name: "neck", children: [3] },
      { name: "head", children: [4, 5] },
      { name: "eye.L" },
      { name: "eye.R" },
      // 6..9: meshes
      { name: "hair_ribbons", mesh: 0, skin: 0 },
      { name: "head_skin", mesh: 1, skin: 0 },
      { name: "hat_bucket", mesh: 2 },
      { name: "glasses_frame", mesh: 3 },
    ],
    skins: [
      {
        joints: [0, 1, 2, 3, 4, 5],
        inverseBindMatrices: 7,
      },
    ],
    meshes: [
      {
        name: "hair_ribbons",
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
              JOINTS_0: 4,
              WEIGHTS_0: 5,
            },
            indices: 6,
            material: 0,
          },
        ],
      },
      {
        name: "head_skin",
        weights: [0, 0, 0, 0, 0, 0, 0],
        extras: { targetNames },
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
              JOINTS_0: 4,
              WEIGHTS_0: 5,
            },
            indices: 6,
            material: 0,
            targets: targetNames.map(() => ({ POSITION: 3 })),
          },
        ],
      },
      {
        name: "hat_bucket",
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1 },
            indices: 6,
            material: 0,
          },
        ],
      },
      {
        name: "glasses_frame",
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1 },
            indices: 6,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: "default_mat",
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor: 0,
          roughnessFactor: 0.9,
        },
      },
    ],
    images: [{ bufferView: bvPng, mimeType: "image/png" }],
    textures: Array.from({ length: 16 }, () => ({ source: 0 })),
    accessors: [
      // 0: POSITION
      {
        bufferView: bvPos,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [-0.1, 1.4, 0.0],
        max: [0.1, 1.6, 0.0],
      },
      // 1: NORMAL
      { bufferView: bvNorm, componentType: 5126, count: 3, type: "VEC3" },
      // 2: TEXCOORD_0
      { bufferView: bvUv, componentType: 5126, count: 3, type: "VEC2" },
      // 3: MORPH POSITION DELTA
      {
        bufferView: bvMorph,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0.001],
        max: [0, 0, 0.001],
      },
      // 4: JOINTS_0
      { bufferView: bvJoints, componentType: 5123, count: 3, type: "VEC4" },
      // 5: WEIGHTS_0
      { bufferView: bvWeights, componentType: 5126, count: 3, type: "VEC4" },
      // 6: INDICES
      { bufferView: bvIndices, componentType: 5123, count: 3, type: "SCALAR" },
      // 7: INVERSE BIND MATRICES
      { bufferView: bvIbm, componentType: 5126, count: 6, type: "MAT4" },
    ],
    bufferViews,
    buffers: [{ byteLength: binBuffer.byteLength }],
  };

  let jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonBuf.byteLength % 4)) % 4;
  if (jsonPad > 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  }

  const totalLength = 12 + 8 + jsonBuf.byteLength + 8 + binBuffer.byteLength;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4); // version 2
  header.writeUInt32LE(totalLength, 8);

  const jsonChunkHeader = Buffer.alloc(8);
  jsonChunkHeader.writeUInt32LE(jsonBuf.byteLength, 0);
  jsonChunkHeader.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const binChunkHeader = Buffer.alloc(8);
  binChunkHeader.writeUInt32LE(binBuffer.byteLength, 0);
  binChunkHeader.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  return Buffer.concat([header, jsonChunkHeader, jsonBuf, binChunkHeader, binBuffer]);
}
