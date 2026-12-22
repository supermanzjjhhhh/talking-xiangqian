# talking-xiangqian (会说话的向前)

An interactive Talking Tom–style browser character game deployed on Cloudflare Workers.

## Architecture

- **Frontend**: Vite + TypeScript + Web Audio API (gesture unlock, LRU `AudioBuffer` cache, real-time lip-sync via `AnalyserNode`, 16kHz WAV recording & pitch-shifted repeat mode).
- **Backend (Worker)**: Cloudflare Workers (`cloudflare.config.ts`, `cf` CLI) with Workers AI bindings (`@cf/qwen/qwen3.8-27b` primary chat + fallback models, `@cf/openai/whisper-large-v3-turbo` STT).
- **Voice Pipeline**:
  - 133 pre-cloned voice clips under `public/audio/` mapped by `src/data/voice_manifest.json` with punctuation-agnostic and multi-sentence matching (`src/voiceMatch.ts`).
  - Optional Tier-1 live voice clone hook via Worker secrets (`TTS_CLONE_API_URL`, `TTS_CLONE_API_KEY`, `TTS_CLONE_VOICE_ID`).
  - Tier-2 Edge Neural TTS v2 DRM fallback (`src/worker/tts.ts`, default `zh-TW-HsiaoYuNeural`).
- **Persona Data**: Distilled client-safe JSON pack (`src/data/persona_client_pack.json`) and server-side prompt pack (`src/data/persona_game_pack.json`) without raw exports or personal identifiers.

## Distillation Dataset (`dataset/`)

To help other developers inspect, re-distill, or fine-tune the character persona, `dataset/` includes a **strictly single-speaker ("向前"-only), privacy-filtered** corpus and style analysis report:

- `dataset/xiangqian_corpus.jsonl`: 4,227 sanitized text / quote-reply lines authored solely by 向前 (all third-party messages, quoted text from others, `@` mentions, exact timestamps, IDs, sensitive DM months, locations, workplaces, and personal identifiers removed).
- `dataset/persona_report.md`: Quantitative speech-fingerprint analysis (sentence length, punctuation rules, laugh habits, active hours, and 48 verified iconic quotes).
- `dataset/README.md`: Schema documentation, filtering rules, and step-by-step instructions for updating `src/data/persona_game_pack.json` and syncing `src/data/persona_client_pack.json`.

## Scripts

```bash
npm ci
npm run dev        # Local dev server (cf dev)
npm run typecheck  # Type-check app and worker tsconfigs
npm test           # Run Vitest unit/contract tests
npm run build      # Build client + worker bundle (cf build)
npm run deploy     # Deploy to Cloudflare Workers (cf deploy)
```

## Deployment Notes

`cloudflare.config.ts` intentionally omits personal `accountId` and custom `domains` so the repository stays portable:

- Pass `CLOUDFLARE_ACCOUNT_ID` via environment variable or authenticate with `cf` CLI before running `npm run deploy`.
- By default, the Worker deploys to your account's `*.workers.dev` subdomain (`workersDev: true`). Uncomment and set `domains` locally if you want to bind a custom domain.

## Optional Secrets (Live Zero-Shot Voice Cloning)

To route novel free-form chat replies through an external OpenAI-compatible voice cloning endpoint instead of Edge Neural TTS fallback, configure these Worker secrets:

- `TTS_CLONE_API_URL`
- `TTS_CLONE_API_KEY`
- `TTS_CLONE_VOICE_ID`

## Security / Privacy Notes

- `EDGE_TRUSTED_CLIENT_TOKEN` in `src/worker/tts.ts` is Microsoft Edge Read Aloud's public browser client identifier (not a user credential). All personal credentials and external TTS keys must be configured exclusively via Cloudflare Worker secrets.
- The repository does not include raw WeChat database exports, third-party chat messages, original voice recordings, or local model weights.
