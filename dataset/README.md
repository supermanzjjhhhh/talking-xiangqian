# 向前蒸馏数据集 (`dataset/`)

本目录提供经过严格隐私脱敏后的开源语料、成对上下文微调数据集与统计报告，方便其他开发者自行调整 Prompt、扩充 Few-Shot / RAG 检索，或直接进行 SFT / LoRA 角色微调。

## 文件清单

| 文件 | 说明 | 条数 / 规模 |
|---|---|---|
| [`xiangqian_corpus.jsonl`](./xiangqian_corpus.jsonl) | 仅「向前」本人的口语文本与引用回复正文（严格剔除所有其他群友发言、被引用原文、图片/语音/链接/系统消息） | **4,227** 条（纯文本 `4,047` + 引用回复 `180`） |
| [`xiangqian_pairs.jsonl`](./xiangqian_pairs.jsonl) | 脱敏 `user → assistant` 成对上下文对话语料（标准 OpenAI `messages` SFT 格式，覆盖 **48/48** 名场面与 9 大话题类别） | **372** 组（`assistant` 100% 为向前真实原文，`user` 为脱敏抽象改写） |
| [`xiangqian_multiturn.jsonl`](./xiangqian_multiturn.jsonl) | 脱敏多轮连续上下文对话语料（`2～9` 轮交替对话，完整还原追问、连发短句与情绪递进） | **233** 段（`≥3` 轮 **230** 段、**1,050** 轮 `assistant`、**1,454** 条保真原句） |
| [`persona_report.md`](./persona_report.md) | 人物语言指纹统计报告（句长分布、冷句号演化、笑法规则、活跃时段、48 条名场面核验） | 基于本地全量 `5,565` 条统计口径生成 |

---

## 1. 单说话人语料 Schema (`xiangqian_corpus.jsonl`)

每行一个 UTF-8 JSON 对象：

```json
{"month": "2026-11", "hour": 22, "channel": "group_main", "type": "text", "text": "早点洗澡睡觉了。"}
```

| 字段 | 含义 |
|---|---|
| `month` | 发言月份（`YYYY-MM`，北京时间 UTC+8；不含精确日期与秒级时间戳） |
| `hour` | 发言小时（`0`–`23`，用于还原作息与情绪节律） |
| `channel` | 脱敏会话通道：`group_early`（`2,310`）、`group_main`（`1,860`）、`dm`（`52`）、`group_small`（`5`） |
| `type` | `text`（纯文本）或 `quote_reply`（引用回复中仅保留向前自己的回复部分） |
| `text` | 脱敏后的单条发言原文（保留微信方括号表情如 `[捂脸]`、`[破涕为笑]`） |

---

## 2. 上下文成对对话 Schema (`xiangqian_pairs.jsonl`)

针对单侧语料缺少对话上下文、不便直接用于 SFT/LoRA 微调的问题，`xiangqian_pairs.jsonl` 在**零泄露第三方原文与隐私**的前提下，基于真实触发语境整理了 **372 组**独立成对对话，采用 OpenAI / TRL / LLaMA-Factory 通用 `messages` 格式：

```json
{
  "id": "pair_342",
  "channel": "group_main",
  "month": "2026-12",
  "hour": 23,
  "context_source": "quote_reply",
  "category": "嘴硬反差",
  "emotion": "talk",
  "context_abstract": true,
  "messages": [
    {"role": "user", "content": "大晚上刷到别人秀恩爱，搞得我也好盼着能谈一场甜滋滋的恋爱哦"},
    {"role": "assistant", "content": "做你自己，爱你的人会来爱你。"}
  ]
}
```

| 字段 | 含义 |
|---|---|
| `id` | 唯一序号（`pair_001` – `pair_372`） |
| `channel` / `month` / `hour` | 同 `xiangqian_corpus.jsonl`，不含精确日期或时间戳 |
| `context_source` | 上下文来源类型：`direct_mention`（`170`，群内直接提及/称呼）、`group_window`（`81`，35 秒内紧邻对话）、`quote_reply`（`70`，微信引用回复）、`iconic_scene`（`33`，已核验名场面补全）、`dm_turn`（`18`，非敏感月份私聊回合） |
| `category` | 9 大话题类别：`搞钱发财`（`109`）、`日常闲聊`（`92`）、`爆笑吐槽`（`47`）、`嘴硬反差`（`38`）、`神回复`（`34`）、`干饭奶茶`（`21`）、`前姨炸毛`（`13`）、`日常熬夜`（`11`）、`拉黑警告`（`7`） |
| `emotion` | 角色情绪标签：`talk`、`laugh`、`annoyed`、`idle`、`surprised` |
| `context_abstract` | 恒为 `true`，明确标识 `user` 字段为基于真实对话意图生成的匿名化抽象改写，非第三方原始聊天原文 |
| `messages` | 标准两轮对话数组：`messages[0]` 为匿名改写 `user` 触发句，`messages[1]` 为 `xiangqian_corpus.jsonl` 中逐字保真的向前本人回复 |

> 数据不包含任何 `createTime` 精确时间戳、`localId`、`serverId`、`senderUsername`、`senderDisplay`、第三方原始原话、原始群 ID 或聊天图片/表情包原文件。

---

## 3. 多轮连续对话语料 Schema (`xiangqian_multiturn.jsonl`)

针对单轮问答对难以还原情绪递进、连续追问与多气泡连发节奏的问题，`xiangqian_multiturn.jsonl` 基于真实连续会话切片整理出 **233 段**脱敏多轮对话（`group_main` `153`、`group_early` `74`、`dm` `6`；其中 `3～9` 轮深度连续对话 **`230` 段**，累计 **`1,050` 轮** `assistant` 回复、**`1,454` 条**逐字保真的向前原句）：

```json
{
  "id": "mt_001",
  "channel": "group_main",
  "month": "2026-11",
  "hour": 22,
  "turn_count": 4,
  "xq_line_count": 6,
  "category": "嘴硬反差",
  "emotion": "talk",
  "context_abstract": true,
  "messages": [
    {"role": "user", "content": "..."},
    {"role": "assistant", "content": "第一句。\n第二句。"},
    {"role": "user", "content": "..."},
    {"role": "assistant", "content": "..."}
  ]
}
```

| 字段 | 含义 |
|---|---|
| `id` | 唯一序号（`mt_001` – `mt_233`） |
| `channel` / `month` / `hour` | 同上，不含精确日期或秒级时间戳 |
| `turn_count` | `user → assistant` 完整回合数（轮数分布：2 轮 `3`、3 轮 `74`、4 轮 `49`、5 轮 `53`、6 轮 `30`、7 轮 `13`、8 轮 `9`、9 轮 `2`） |
| `xq_line_count` | 本段内 `assistant` 保留的真实向前原句总数（同一回合连发多条短句时以 `\n` 分隔，最多 3 条） |
| `category` | 9 大话题类别：`搞钱发财`（`60`）、`日常闲聊`（`54`）、`爆笑吐槽`（`37`）、`嘴硬反差`（`31`）、`神回复`（`16`）、`干饭奶茶`（`14`）、`前姨炸毛`（`10`）、`日常熬夜`（`8`）、`拉黑警告`（`3`） |
| `emotion` | 主导情绪标签：`talk`（`111`）、`laugh`（`72`）、`annoyed`（`27`）、`surprised`（`18`）、`idle`（`5`） |
| `context_abstract` | 恒为 `true`，表示全部 `user` 轮均为基于真实多轮对话意图进行的匿名化连贯改写，非第三方原始原话 |
| `messages` | 标准偶数长度 OpenAI 多轮 `messages` 数组（`user`/`assistant` 严格交替），`assistant` 按 `\n` 拆分后的每一行均 100% 逐字来自 `xiangqian_corpus.jsonl` |

---

## 4. 隐私清洗与脱敏规则

1. **严格单说话人原文**：`xiangqian_corpus.jsonl` 仅保留目标角色本人文本（原始全量口语文本 `4,536` 条 → 保留 `4,227` 条）；`xiangqian_pairs.jsonl` 与 `xiangqian_multiturn.jsonl` 的 `user` 端全部经过独立语义改写与低重合度核验（`xiangqian_multiturn.jsonl` 全部通过 `len>=8` 字符 bigram Jaccard `<= 0.60` 校验），严禁照抄任何第三方发言原话。
2. **移除敏感私聊月份**：剔除涉及个人私事与家庭变故的私聊时段（`2025-05`、`2025-06`、`2025-11`、`2025-12`、`2026-01`，共 `100` 条）。
3. **移除 `@` 提及**：剥离所有 `@昵称` 前缀。
4. **隐私与第三方信息过滤**：
   - 账号与联系方式（微信 ID、微信号、群 ID、URL、手机号、邮箱、身份证、银行卡、地址、6 位连续数字代码等）
   - 具体地域、单位、考试/编制与工作身份信息
   - 家庭、医疗、变故与个人生日/出生年份等敏感信息
   - 群内其他成员的昵称/备注/别名（覆盖全量消息源与群成员表动态比对 + 人工补充词表）
   - 极端脏话、具体个股代码与孤立两字“哈哈”

---

## 5. 如何使用本数据调教或接入运行时

1. **直接微调（SFT / LoRA）**：将 `xiangqian_pairs.jsonl`（单轮）与 `xiangqian_multiturn.jsonl`（多轮）的 `messages` 列合并，配合 [`src/data/persona_game_pack.json`](../src/data/persona_game_pack.json) 中的 `systemPrompt` 作为 `system` 消息，即可直接用于 Qwen / Llama / TRL / LLaMA-Factory 多轮对话微调。
   - **训练建议**：启用 `train_on_responses_only`（仅计算 `assistant` token 的 loss，避免学到改写侧 `user` 口吻）；建议混入 `10%～20%` 通用中文多轮闲聊样本，使用低秩 LoRA（如 `r=8/16`、`2～3` epoch）防止小样本过拟合。
   - **`\n` 多气泡连发约定**：`xiangqian_multiturn.jsonl` 的 `assistant` 中使用 `\n` 表示连续多条短句发送；在线服务 `src/worker/persona.ts` 会自动将多行回复规范化拼接为中文句号连句（同时可兼容前端多短句真声拼接）。
2. **运行时动态检索池**：在线服务 [`src/worker/persona.ts`](../src/worker/persona.ts) 已接入由本目录精选构建的轻量检索池 [`src/data/persona_corpus_pool.json`](../src/data/persona_corpus_pool.json)（`v2`，`535` 条高频真实语料 + `183` 组脱敏上下文对话对 + **`48` 段紧凑 2 轮连续对话切片**，约 `80 KB`），在自由对话时按历史感知的 IDF 加权 bigram 实时召回同话题口吻参考与多轮 Few-Shot。
3. **接入自定义微调模型（OpenAI 兼容接口）**：微调模型部署为 vLLM / Ollama / SiliconFlow / 自建 OpenAI 兼容服务后，在 Cloudflare Worker Secrets 中配置以下变量即可优先走专属模型，超时或异常时自动回退 Workers AI：
   - `CHAT_CUSTOM_API_URL`（支持裸域名、`/v1` 或完整 `/v1/chat/completions`）
   - `CHAT_CUSTOM_API_KEY`（可选 Bearer Key）
   - `CHAT_CUSTOM_MODEL`（默认 `xiangqian-lora`）
   - `CHAT_CUSTOM_PROMPT_MODE`（设为 `sft` 时使用无 JSON 样板的精简纯文本多轮 Prompt，直接适配按本目录语料微调的模型；留空则使用默认 JSON 结构化 Prompt）
4. **同步客户端脱敏包**：若修改了 `src/data/persona_game_pack.json`，需确保 `src/data/persona_client_pack.json` 与 `getClientPersonaPack()` 输出保持一致（不含 `systemPrompt`、`fewShotExamples` 与检索池）。
5. **运行校验测试**：
   ```bash
   npm run typecheck
   npm test
   ```
   `tests/worker.test.ts` 会自动校验 `persona_client_pack.json` 一致性、`xiangqian_pairs.jsonl`、`xiangqian_multiturn.jsonl` 与 `persona_corpus_pool.json`（含 `threads`）的结构完整性、48/48 名场面覆盖、多轮自定义模型钩子及全部隐私脱敏规则。
6. **可选声音扩展**：仓库仅附带已合成的静态 `.mp3` 语音资源（`public/audio/`），不含原始录音文件、聊天原图或本地模型权重。如需自由对话实时使用自定义克隆音色，可在 Worker Secrets 中配置 `TTS_CLONE_API_URL`、`TTS_CLONE_API_KEY` 与 `TTS_CLONE_VOICE_ID`。
