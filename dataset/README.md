# 向前单说话人蒸馏数据集 (`dataset/`)

本目录提供仅包含角色原型「向前」本人发言、经过严格隐私脱敏后的开源语料与统计报告，方便其他开发者自行调整 Prompt、少样本示例（Few-Shot）、口头禅权重或做进一步微调。

## 文件清单

| 文件 | 说明 | 条数 / 规模 |
|---|---|---|
| [`xiangqian_corpus.jsonl`](./xiangqian_corpus.jsonl) | 仅「向前」本人的口语文本与引用回复正文（严格剔除所有其他群友发言、被引用原文、图片/语音/链接/系统消息） | **4,227** 条（纯文本 `4,047` + 引用回复 `180`） |
| [`persona_report.md`](./persona_report.md) | 人物语言指纹统计报告（句长分布、冷句号演化、笑法规则、活跃时段、48 条名场面核验） | 基于本地全量 `5,565` 条统计口径生成 |

## JSONL Schema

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

> 数据不包含任何 `createTime` 精确时间戳、`localId`、`serverId`、`senderUsername`、`senderDisplay`、被引用他人原文或原始群 ID。

## 单说话人与隐私清洗规则

生成 `xiangqian_corpus.jsonl` 时执行了以下过滤（原始全量口语文本 `4,536` 条 → 保留 `4,227` 条，48/48 条名场面语录全部完整保留）：

1. **严格单说话人**：仅保留目标角色本人消息；引用回复仅截取回复正文，完全丢弃所有他人的发言与被引用内容。
2. **移除敏感私聊月份**：剔除涉及个人私事与家庭变故的私聊时段（`2025-05`、`2025-06`、`2025-11`、`2025-12`、`2026-01`，共 `100` 条）。
3. **移除 `@` 提及**：剥离所有 `@昵称` 前缀（`126` 条保留正文，`17` 条纯 `@` 空消息丢弃）。
4. **隐私与第三方信息过滤**（共过滤 `192` 条）：
   - 账号与联系方式（微信 ID、微信号、群 ID、URL、手机号、邮箱、身份证、银行卡、地址等）
   - 具体地域、单位与工作身份信息
   - 家庭、医疗、变故与个人生日/出生年份等敏感信息
   - 群内其他成员的昵称/备注/别名（动态比对 + 人工补充词表）
   - 极端脏话与纯长数字股票代码行

## 如何使用本数据调教角色

1. **分析与采样**：读取 `xiangqian_corpus.jsonl`，按 `channel`、`hour` 或关键词筛选示例句（如深夜作息、奶茶/干饭、搞钱观、边界感回复）。
2. **更新人设包**：修改 [`src/data/persona_game_pack.json`](../src/data/persona_game_pack.json) 中的 `systemPrompt`、`fewShotExamples`、`iconicQuotes`、`touchReactions`、`actionReactions` 或 `starterReactions`。
3. **同步客户端脱敏包**：`src/data/persona_client_pack.json` 必须与 `getClientPersonaPack()` 输出保持一致（不含 `systemPrompt` 与 `fewShotExamples`）。
4. **运行校验测试**：
   ```bash
   npm run typecheck
   npm test
   ```
   `tests/worker.test.ts` 会自动校验 `persona_client_pack.json` 一致性以及全部 JSON 数据包的脱敏规则。
5. **可选声音扩展**：仓库仅附带已合成的静态 `.mp3` 语音资源（`public/audio/`），不含原始录音文件或本地模型权重。如需自由对话实时使用自定义克隆音色，可在 Worker Secrets 中配置 `TTS_CLONE_API_URL`、`TTS_CLONE_API_KEY` 与 `TTS_CLONE_VOICE_ID`。
