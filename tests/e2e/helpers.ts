import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type ConsoleMessage, type Page } from "@playwright/test";

export const isLiveMode = Boolean(process.env.PLAYWRIGHT_BASE_URL?.trim());
export const STORAGE_KEY = "talking-xiangqian:v1";

const PRIVATE_ASSETS_ROOT = resolve(".cloudflare/output/v1/workers/default/assets/models/private");

export function hasPrivate3dEnvironment(): boolean {
  if (isLiveMode) return false;
  const passcode = process.env.PRIVATE_AVATAR_PASSCODE?.trim();
  if (!passcode) return false;
  return (
    existsSync(resolve(PRIVATE_ASSETS_ROOT, "manifest.json")) &&
    existsSync(resolve(PRIVATE_ASSETS_ROOT, "character.glb"))
  );
}

/**
 * Known benign headless Chromium messages (e.g., WebGL software fallback or
 * audio autoplay policy warnings) that are not application runtime bugs.
 */
function isBenignHeadlessMessage(text: string): boolean {
  return (
    /WebGL|SwiftShader|ANGLE|GPU process|software WebGL/i.test(text) ||
    /play\(\) failed because the user didn't interact|AudioContext was not allowed to start|NotAllowedError/i.test(
      text,
    )
  );
}

export interface ErrorCollector {
  pageErrors: Error[];
  consoleErrors: string[];
  assertClean: () => void;
}

export function attachErrorCollector(
  page: Page,
  options?: { allowConsolePatterns?: RegExp[] },
): ErrorCollector {
  const pageErrors: Error[] = [];
  const consoleErrors: string[] = [];
  const allowPatterns = options?.allowConsolePatterns ?? [];

  page.on("pageerror", (error) => {
    pageErrors.push(error);
  });

  page.on("console", (msg: ConsoleMessage) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (isBenignHeadlessMessage(text)) return;
    if (allowPatterns.some((pattern) => pattern.test(text))) return;
    consoleErrors.push(text);
  });

  return {
    pageErrors,
    consoleErrors,
    assertClean() {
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
 * Stub `/api/tts` deterministically so E2E runs never depend on live external
 * Edge TTS endpoints. By default returns a minimal silent WAV payload (>256 B)
 * or can simulate an upstream 502 error.
 */
export async function stubTtsRoute(
  page: Page,
  options?: { status?: number; body?: Buffer | string; contentType?: string },
): Promise<void> {
  const status = options?.status ?? 200;
  await page.route("**/api/tts", async (route) => {
    if (status >= 400) {
      await route.fulfill({
        status,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          ok: false,
          error: "云端神经语音暂时不可用。",
          detail: "stubbed_upstream_error",
        }),
      });
      return;
    }
    const wav = options?.body ?? createSilentWavBuffer(0.05);
    await route.fulfill({
      status,
      contentType: options?.contentType ?? "audio/wav",
      body: wav,
    });
  });
}

/**
 * Builds a minimal valid 16kHz 16-bit mono PCM WAV buffer for `/api/stt`
 * contract verification and deterministic audio stubs.
 */
export function createSilentWavBuffer(durationSeconds = 0.2, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.max(160, Math.floor(sampleRate * durationSeconds));
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buffer.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  return buffer;
}
