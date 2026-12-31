# talking-xiangqian (会说话的向前)

An interactive Talking Tom–style browser character game deployed on Cloudflare Workers, distilled from 5,565 real chat messages with dual-tier voice cloning and dynamic corpus-grounded replies.

## Visual Preview

![Desktop Interaction Preview](./docs/images/preview-desktop-chat.webp)

| 拉黑拒收彩蛋 (Block Easter Egg) | 名场面图鉴 (48 Iconic Quotes Codex) |
| :---: | :---: |
| ![Block Easter Egg](./docs/images/preview-blocked-egg.webp) | ![Iconic Quotes Codex](./docs/images/preview-codex.webp) |

| 发大财金币雨 (Fortune Rain) | 移动端适配 (Mobile Responsive) |
| :---: | :---: |
| ![Fortune Rain](./docs/images/preview-fortune.webp) | <img src="./docs/images/preview-mobile.webp" alt="Mobile Preview" width="240" /> |

### Character Expressions (`public/images/`)

| Idle | Talk | Laugh | Annoyed | Surprised |
| :---: | :---: | :---: | :---: | :---: |
| ![idle](./public/images/char_idle.webp) | ![talk](./public/images/char_talk.webp) | ![laugh](./public/images/char_laugh.webp) | ![annoyed](./public/images/char_annoyed.webp) | ![surprised](./public/images/char_surprised.webp) |

## Architecture

- **Frontend**: Vite + TypeScript + Web Audio API (gesture unlock, LRU `AudioBuffer` cache, real-time lip-sync via `AnalyserNode`, 16kHz WAV recording & pitch-shifted repeat mode).
- **Backend (Worker)**: Cloudflare Workers (`cloudflare.config.ts`, `cf` CLI) with Workers AI bindings (`@cf/qwen/qwen3.8-27b` primary chat + fallback models, `@cf/openai/whisper-large-v3-turbo` STT).
- **Voice Pipeline**:
  - 133 pre-cloned voice clips under `public/audio/` mapped by `src/data/voice_manifest.json` with punctuation-agnostic and multi-sentence matching (`src/voiceMatch.ts`).
  - Optional Tier-1 live voice clone hook via Worker secrets (`TTS_CLONE_API_URL`, `TTS_CLONE_API_KEY`, `TTS_CLONE_VOICE_ID`).
  - Tier-2 Edge Neural TTS v2 DRM fallback (`src/worker/tts.ts`, default `zh-TW-HsiaoYuNeural`).
- **Persona Data & Runtime Retrieval**:
  - Distilled client-safe JSON pack (`src/data/persona_client_pack.json`, zero prompts/PII) and server-side prompt pack (`src/data/persona_game_pack.json`).
  - Runtime IDF-weighted retrieval pool (`src/data/persona_corpus_pool.json`, 535 curated authentic corpus lines + 183 desensitized context pairs + 48 compact 2-turn multi-turn threads) wired into `src/worker/persona.ts` to ground open-ended multi-turn chat beyond the 48 core iconic quotes.

## Distillation Dataset (`dataset/`)

To help other developers inspect, re-distill, or SFT/LoRA fine-tune the character persona without exposing third-party privacy, `dataset/` provides both single-speaker corpus lines and desensitized `user → assistant` conversation pairs:

- [`dataset/xiangqian_corpus.jsonl`](./dataset/xiangqian_corpus.jsonl): **4,227** sanitized single-speaker lines authored solely by 向前 (all third-party messages, quoted text from others, `@` mentions, exact timestamps, IDs, sensitive DM months, locations, workplaces, and personal identifiers removed).
- [`dataset/xiangqian_pairs.jsonl`](./dataset/xiangqian_pairs.jsonl): **372** desensitized `user → assistant` dialogue pairs in standard OpenAI `messages` SFT format (covering **48/48** iconic quotes across 9 categories). Every `assistant` reply is verbatim authentic text from `xiangqian_corpus.jsonl`; every `user` prompt is an anonymized, freshly paraphrased trigger preserving the real conversational intent without copying third-party messages.
- [`dataset/xiangqian_multiturn.jsonl`](./dataset/xiangqian_multiturn.jsonl): **233** desensitized multi-turn continuous dialogues (`2–9` alternating turns, **230** with `≥3` turns, **1,050** `assistant` turns, **1,454** verbatim authentic lines) for multi-turn LoRA/SFT fine-tuning. Multi-bubble bursts are joined with `\n` and normalized smoothly by `src/worker/persona.ts`.
- [`dataset/persona_report.md`](./dataset/persona_report.md): Quantitative speech-fingerprint analysis (sentence length, punctuation rules, laugh habits, active hours, and 48 verified iconic quotes).
- [`dataset/README.md`](./dataset/README.md): Full schema documentation, anonymization rules, SFT usage notes, and instructions for updating `persona_game_pack.json`, `persona_client_pack.json`, and `persona_corpus_pool.json`.

## Scripts

```bash
npm ci
npm run dev        # Local dev server (cf dev)
npm run typecheck  # Type-check app and worker tsconfigs
npm test           # Run Vitest unit/contract tests
npm run build      # Build client + worker bundle (cf build)
npm run deploy     # Deploy to Cloudflare Workers (cf deploy)
npm run backfill:tts-pack -- --input ./high-freq.jsonl --dry-run  # 高频回复静态语音回流预览（xq3_ 前缀）
```

### 高频自由对话静态语音回流（`xq3_` 前缀）

为避免 `/audio/*` 响应头 `Cache-Control: immutable` 导致旧音频缓存冲突，定期将高频自由对话回复回流至静态预克隆语音包时，统一通过 `scripts/backfill-tts-pack.mjs` 生成 `xq3_` 前缀文件并写入 `src/data/voice_manifest.json`：

```bash
# 1. 干跑预览待回流高频句与生成的规范清单（不调用合成接口、不修改清单）
npm run backfill:tts-pack -- --input ./logs/chat-hits.jsonl --min-count 3 --limit 30 --dry-run --plan-out ./tmp/backfill-plan.json

# 2. 串行调用预克隆接口（需配置 TTS_CLONE_API_URL + TTS_CLONE_API_KEY）或指定 --api-tts-url 写入 public/audio/xq3_*.mp3 与 voice_manifest.json
npm run backfill:tts-pack -- --input ./logs/chat-hits.jsonl --min-count 3 --limit 30
```

## Deployment Notes

`cloudflare.config.ts` intentionally omits personal `accountId` and custom `domains` so the repository stays portable:

- Pass `CLOUDFLARE_ACCOUNT_ID` via environment variable or authenticate with `cf` CLI before running `npm run deploy`.
- By default, the Worker deploys to your account's `*.workers.dev` subdomain (`workersDev: true`). Uncomment and set `domains` locally if you want to bind a custom domain.

## Optional Secrets (Live Zero-Shot Voice Cloning & Custom Fine-Tuned Chat Model)

To route novel free-form chat replies through an external OpenAI-compatible voice cloning endpoint instead of Edge Neural TTS fallback, configure these Worker secrets:

- `TTS_CLONE_API_URL`
- `TTS_CLONE_API_KEY`
- `TTS_CLONE_VOICE_ID`

To route chat replies through your own OpenAI-compatible fine-tuned model (e.g. Qwen/Llama LoRA trained on `dataset/xiangqian_pairs.jsonl` + `dataset/xiangqian_multiturn.jsonl`) with automatic fallback to Workers AI on errors/timeouts, configure:

- `CHAT_CUSTOM_API_URL` (base origin, `/v1`, or full `/v1/chat/completions`)
- `CHAT_CUSTOM_API_KEY` (optional Bearer key)
- `CHAT_CUSTOM_MODEL` (defaults to `xiangqian-lora`)
- `CHAT_CUSTOM_PROMPT_MODE` (set to `sft` for streamlined plain-text multi-turn prompts matching this dataset)

## Security / Privacy Notes

- `EDGE_TRUSTED_CLIENT_TOKEN` in `src/worker/tts.ts` is Microsoft Edge Read Aloud's public browser client identifier (not a user credential). All personal credentials and external TTS keys must be configured exclusively via Cloudflare Worker secrets.
- The repository does not include raw WeChat database exports, verbatim third-party chat messages, original chat photos/stickers, original voice recordings, or local model weights.
