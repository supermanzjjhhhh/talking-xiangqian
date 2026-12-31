import voiceManifestRaw from "./data/voice_manifest.json";
import type { VoiceManifest } from "./types";

export const voiceManifest = voiceManifestRaw as VoiceManifest;

export function normalizeForAudioKey(text: string): string {
  return text
    .replace(/\[[^\]]{1,8}\]/g, "")
    .replace(/[“”"]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function normalizeForFuzzyKey(text: string): string {
  return normalizeForAudioKey(text).replace(
    /[。！？?，,、\s…\.!~～：:；;（）()·\-—]+/g,
    "",
  );
}

export function createStaticClipResolver(manifest: VoiceManifest): (text: string) => string[] | null {
  const clips = manifest.clips || {};
  const fuzzyClipMap = new Map<string, string>();
  for (const [k, url] of Object.entries(clips)) {
    const fk = normalizeForFuzzyKey(k);
    if (fk && !fuzzyClipMap.has(fk)) {
      fuzzyClipMap.set(fk, url);
    }
  }

  return function resolve(text: string): string[] | null {
    const clean = normalizeForAudioKey(text);
    if (!clean) return null;

    const exact = clips[clean];
    if (exact) return [exact];

    const fuzzyKey = normalizeForFuzzyKey(clean);
    if (!fuzzyKey) return null;
    const fuzzyHit = fuzzyClipMap.get(fuzzyKey);
    if (fuzzyHit) return [fuzzyHit];

    const parts = clean
      .split(/[。！？?]+/)
      .map((p) => normalizeForFuzzyKey(p))
      .filter(Boolean);
    if (parts.length >= 2 && parts.length <= 3) {
      const urls: string[] = [];
      for (const p of parts) {
        const hit = fuzzyClipMap.get(p);
        if (!hit) return null;
        urls.push(hit);
      }
      return urls;
    }

    return null;
  };
}

export const resolveStaticClipUrls = createStaticClipResolver(voiceManifest);
