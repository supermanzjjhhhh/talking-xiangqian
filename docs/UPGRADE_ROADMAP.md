# talking-xiangqian 架构升级与迭代计划

> 本文档固化「会说话的向前」下一阶段的总体架构决策、防臃肿性能方案、私有 3D 资产隔离鉴权机制与分期落地计划，供后续跨会话持续迭代对齐使用。

---

## 1. 核心架构决策（已拍板）

1. **单代码仓库演进**：公开仓库 `talking-xiangqian` 作为唯一代码库，统一维护 2D 动漫版、可插拔角色引擎、Worker 后端、语音管线、脱敏语料与互动玩法，不再维护两套代码仓库。
2. **私有 3D 资产分离托管**：个人专属的写实 3D 人像资产仍在持续迭代，托管于独立的**私有 GitHub 资产仓库**做 Git 版本管理；公开代码仓库**零私人模型、零参考原照、零硬编码私有路径**。
3. **私有写实 3D 严格专属（绝不公开可切）**：
   - 公开版站点默认完全隐藏私有写实 3D 入口，不暴露模型路径与元数据。
   - 仅当部署端配置了私有资产覆盖与服务端解锁密钥（`PRIVATE_AVATAR_PASSCODE`），且用户通过口令校验获得 `HttpOnly` 鉴权 Cookie 后，才显示专属写实 3D 入口并放行 `/models/private/*` 资源请求；未鉴权请求统一返回 `404`（不暴露私有资产存在性）。
4. **角色渲染可插拔 + 按需懒加载**：
   - 抽象统一 `AvatarAdapter` 契约，支持 **默认 2D 动漫（含自定义上传）**、**2D 部件拼装换装**、**3D 风格化卡通人偶捏脸**、**3D 模型本地导入（`.vrm` / `.glb`）** 以及 **专属私有写实 3D**。
   - 所有 3D 与编辑器模块均通过 Vite 动态 `import()` 按需加载，确保默认 2D 线上首屏极速流畅，移动端不卡顿、不爆显存。

---

## 2. 总体架构与防臃肿性能设计

### 2.1 当前瓶颈基线（已验证）

- 现状主包因静态导入 `CharacterStage3D` → `three`、`GLTFLoader`、`MeshoptDecoder` 膨胀至 **~768 kB（~210 kB gzip）**，即便处于 2D 模式也会初始化 `WebGLRenderer` 并维持 60fps 空转循环。
- 写实 3D 模型当前资产约 **35.1 MB**（含 12 张未压缩 2K PNG，上传 GPU 后仅贴图即占 **~87.3 MB VRAM**，单模型显存 **120–150 MB**），且切换模型仅设 `visible = false` 未销毁，移动端连切易触发 iOS Safari OOM。
- `public/_headers` 此前未覆盖 `/models/*` 的缓存策略。

### 2.2 统一角色接口契约（`src/avatar/types.ts`）

将聊天、语音振幅口型、情绪状态、好感度、拉黑彩蛋、点击热区与底层渲染完全解耦：

```ts
export type AvatarKind =
  | "2d-sprite"     // 默认 2D 动漫立绘（及本地自定义 2D 图片）
  | "2d-builder"    // 2D 矢量 SVG 部件拼装换装
  | "3d-stylized"   // 3D Q版风格化卡通人偶捏脸
  | "3d-import"     // 用户本地拖入的 .vrm / .glb 模型
  | "3d-private";   // 仅口令解锁后可见的专属私有写实 3D

export interface AvatarCapabilities {
  orbitCamera: boolean;
  accessories: boolean;
  customUpload: boolean;
}

export interface AvatarAdapter {
  readonly kind: AvatarKind;
  readonly capabilities: AvatarCapabilities;
  mount(host: HTMLElement, callbacks: AvatarCallbacks): Promise<void>;
  setEmotion(emotion: Emotion): void;
  setSpeaking(active: boolean): void;
  setMouthPulse(open: boolean, level?: number): void;
  setTomRepeating(active: boolean): void;
  setBlocked(blocked: boolean): void;
  triggerTapBounce(): void;
  setAccessories?(values: Accessories): void;
  setCameraPreset?(preset: CameraPreset): void;
  resetOrbit?(): void;
  dispose(): void;
}
```

### 2.3 懒加载拆包与体积预算

| 模块 | Chunk 命名 | 首屏加载 | 目标增量 JS（gzip） | 资源下载 | 触发加载时机 |
|---|---|---|---:|---|---|
| 核心壳 + 默认 2D 动漫/自定义图 | `index.js` | **是** | **< 40 kB**（现状 ~210 kB） | ~366 kB WebP | 首屏立即 |
| 2D 矢量拼装工坊 | `chunk-avatar-2d-builder` | 否 | **< 20 kB** | **0 kB**（内联 SVG） | 打开「2D 拼装」时 |
| 3D 舞台公共底座 | `chunk-three-runtime` | 否 | ~130–160 kB（具名导入树摇） | 0 kB | 首次切入任意 3D 模式 |
| 3D Q 版卡通捏脸 | `chunk-avatar-3d-stylized` | 否 | **< 20 kB** | **< 300 kB** | 打开「3D 捏脸」时 |
| 3D 导入与私有写实加载器 | `chunk-avatar-3d-import` | 否 | ~45–65 kB（含 `@pixiv/three-vrm`） | 本地导入 0 网络；私有版压图后 < 20 MB | 拖入模型或解锁私有 3D |

### 2.4 单活生命周期与移动端显存护栏

- **单活调度（`StageManager`）**：全局同一时刻仅允许 1 个活跃 `AvatarAdapter`。
- **3D → 2D 彻底释放**：执行 `dispose()` 时必须停止 `requestAnimationFrame`、断开 `ResizeObserver`、通过 `AbortController` 解绑全部指针事件、遍历释放全部 Geometry/Material/Texture/`ImageBitmap`/PMREM/ShadowMap、调用 `renderer.dispose()` + `renderer.forceContextLoss()` 并移除 `<canvas>`，清空所有模块级 glTF 缓存。
- **3D 内部切换先毁后建**：废弃多模型 slot 常驻内存的做法，换模前先销毁旧 rig。
- **移动端保护**：移动端像素比限制 `Math.min(dpr, 1.5)`；监听 `webglcontextlost`，一旦系统回收上下文立即优雅回退到 2D 动漫并弹窗提示，避免白屏。

---

## 3. 四种角色形态的产品交互设计（防“缝合怪”）

### 3.1 极简主舞台 + 统一「形象工坊」

- **主舞台减法**：移除平铺在底部的多排模型切换按钮，仅保留 1 个紧凑胶囊按钮 **`[🎭 形象]`**；仅当 `activeAdapter.capabilities.orbitCamera === true` 时在角落浮现镜头切换与复位图标。
- **统一「形象工坊」弹窗（4 分区）**：
  1. **2D 立绘**：默认动漫立绘 + 本地上传自定义图片（支持单图模式或按 5 情绪分槽上传）。
  2. **2D 拼装**：纸娃娃捏脸面板 + 配色滑块 + 一键导出/导入 JSON 配方码。
  3. **3D 捏脸**：Q 版风格化人偶参数调节 + 配色/饰品切换 + 配方码分享。
  4. **3D 导入**：本地拖入 `.vrm` / `.glb`（实时显示识别出的表情/口型能力，并附 VRoid Studio 免费捏脸指引）。
  - **专属写实 3D 入口**：默认不在公开界面显眼露出，仅通过隐藏入口/设置区口令解锁并通过后端校验后，动态解锁并切换。
- **本地存储策略**：大文件（用户自定义 2D 图片、本地导入 `.vrm`/`.glb`）统一存入浏览器 **`IndexedDB`**（绝不写入 5 MB 上限的 `localStorage`），仅在 `localStorage` 保存轻量 `AvatarProfile` 元数据与配方 JSON。

### 3.2 各形态的工程克制边界

- **2D 自定义图片**：最低成本高实用性；单图复用呼吸动画、点击弹跳与对话气泡即可自然互动。
- **2D 部件拼装（SVG 分层）**：固定统一画布比例与粗描边平涂画风，遵循“少零件、高精度、强动画”——每类只做 4–6 个精选高颜值部件 + HSL 自由调色，把重点放在**自然眨眼、5 套眉眼情绪切换和语音驱动的动态口型路径**。
- **3D 本地导入（`.vrm` + `.glb`）**：高性价比核心能力。借助 `@pixiv/three-vrm` 生态，用户用 VRoid Studio 导出的 `.vrm` 拖进来即可自动完成 Humanoid 骨骼、眨眼、口型、情绪与头发物理映射；普通 `.glb` 支持 ARKit/标准 MorphTarget 映射，无 MorphTarget 时提供整体弹性呼吸兜底。
- **3D 风格化卡通捏脸**：严格限定为 **Q 版盲盒 / Chibi 低模风**（`< 10k` 三角面、Toon 着色、Draw Calls `< 15`，只调头身比/肤色发色/帽镜配饰/穿搭配色），**不做易触发诡异谷的写实五官滑块**。

---

## 4. 私有 GitHub 资产仓对接协议与安全防线

### 4.1 接入模式：构建期可选同步（Private Asset Overlay）

不采用 Worker 代理 GitHub Raw（跨境冷启动慢且易限流）或 Git Submodule（污染公开仓历史且破坏外部克隆），统一采用**构建期可选同步 Overlay**：

1. **私有资产仓结构约定**（只存资产与离线构建脚本，不存重复业务代码）：
   ```text
   <private-assets-repo>/
   ├── source/                 # Blender 源文件、贴图原稿等（按需用 LFS 或仅留本地）
   ├── scripts/                # 专属模型导出与贴图压缩脚本（PNG -> WebP/KTX2）
   └── dist/                   # 供线上 Overlay 拉取的成品目录
       ├── manifest.json       # 模型清单、版本、镜头与配饰元数据
       ├── character.glb       # Meshopt 压缩几何体（单文件严格 < 25 MiB）
       ├── *.webp / *.ktx2     # 压缩后的外置贴图
       └── SHA256SUMS          # 完整性校验清单
   ```
2. **公开代码仓同步契约**：
   - `.gitignore` 强制忽略 `public/models/private/`、`blender-character/`、`*.blend`。
   - 提供通用的 `scripts/sync-private-assets.mjs`：读取环境变量 `PRIVATE_ASSETS_REPO`（配合 `GITHUB_TOKEN` 或本机 SSH）及可选 `PRIVATE_ASSETS_REF`；未配置时静默跳过（保证外部开源用户 `npm run dev/build` 零报错），配置时拉取 `dist/` 到 `public/models/private/` 并校验 `SHA256SUMS`。
   - 线上打包通过 Cloudflare Workers Static Assets 走全球边缘 CDN 直出；`public/_headers` 为非鉴权静态模型配置合理缓存，私有目录按下方鉴权头控制缓存。

### 4.2 专属访问鉴权（禁止公开可切）

1. **Worker 拦截边界**：在 `cloudflare.config.ts` 中将 `runWorkerFirst` 扩展为 `["/api/*", "/models/private/*"]`。
2. **无感隐藏与鉴权闭环**：
   - 新增 `POST /api/private-avatar/unlock`（校验 `PRIVATE_AVATAR_PASSCODE`，常量时间比对 + IP 失败次数限流，成功后签发 HMAC 签名 `HttpOnly; Secure; SameSite=Strict` Cookie）与 `GET /api/private-avatar/status`（仅在已配置密钥且 Cookie 有效时返回 `{ unlocked: true, manifestUrl }`，否则统一返回 `{ unlocked: false }`）。
   - `GET /models/private/*`：必须先经 Worker 校验有效 Cookie，校验通过后再调用 `env.ASSETS.fetch(request)` 并返回 `Cache-Control: private, max-age=86400`；校验失败或未配置密钥一律返回 `404 Not Found`。
3. **5 道防泄漏门禁**：
   - 公开仓彻底移出所有私人 3D 模型与硬编码处理脚本；
   - `.gitignore` 隔离私有资产目录；
   - CI / Pre-commit 拦截公开仓中新增的 `public/models/**`、`*.glb`、`*.vrm`、`*.blend` 及 `> 2 MB` 二进制；
   - 私有资产目录不出现在任何公开 API 的默认响应或 HTML 源码中；
   - 后续如资产增多超过 Workers Assets 容量或需要免重部署热更，可平滑将同步目标切换为 **Cloudflare R2 私有桶**，复用同一套 Worker 口令鉴权逻辑。

---

## 5. 分期迭代路线图与验收标准

### Phase 1：架构解耦 + 极速瘦身 + 私有资产隔离与口令鉴权（P0，优先落地）
- **核心任务**：
  1. 新建 `src/avatar/`（`AvatarAdapter`、`StageManager`、`Sprite2DAdapter`），`src/main.ts` 移除静态 `three` 导入，默认 `stageMode` 回归 2D 动漫。
  2. 将现有 3D 舞台封装为懒加载模块，补齐完整 `dispose()`（含 `forceContextLoss()`、移除 Canvas、清空模块缓存）与 `webglcontextlost` 降级，切模改为单活释放。
  3. Worker 新增 `/api/private-avatar/unlock`、`/api/private-avatar/status` 及 `/models/private/*` 鉴权拦截；`cloudflare.config.ts` 调整 `runWorkerFirst`；`public/_headers` 补齐缓存策略。
  4. 落地 `scripts/sync-private-assets.mjs` 与防泄漏静态检查测试；把现有私有 3D 仓库整理为纯资产仓，并清理公开工作区中未提交的私人 3D 残留文件。
- **验收指标**：
  - `npm run typecheck`、`npm test`、`npm run build` 全绿；
  - 2D 首屏主 JS 产物 **`< 40 kB gzip`**，首屏总传输 `< 500 kB`；
  - 2D 模式运行期 **0 WebGL 上下文**、**0 持续 rAF**；
  - 未解锁状态下访问 `/models/private/*` 严格返回 `404`；口令解锁后可正常加载写实 3D，3D↔2D 连续切换 5 次显存稳定回落无泄漏。

### Phase 2：统一「形象工坊」+ 2D 自定义图 + 3D VRM/GLB 导入 + 贴图压瘦（P1）
- **核心任务**：
  1. 精简舞台工具栏为单一 `[🎭 形象]` 入口，实现「形象工坊」弹窗与 `IndexedDB` 本地资产持久化。
  2. 实现 `Custom2DAdapter`（支持单图/多情绪图本地替换）。
  3. 实现 `ModelImport3DAdapter`（按需加载 `@pixiv/three-vrm` + `GLTFLoader` + `MeshoptDecoder`，支持拖入 `.vrm` / `.glb` 自动口型、眨眼、情绪与热区点击）。
  4. 在私有资产仓管线中将写实模型 12 张未压缩 PNG 转为 WebP/KTX2，传输体积由 19.16 MB 压降至 `~3–4 MB`，VRAM 压降 60% 以上。
- **验收指标**：
  - 2D 首屏体积相比 Phase 1 **+0 kB**；
  - 拖入标准 `.vrm` 首帧渲染 `< 800 ms`，语音口型、眨眼、情绪全联动，刷新页面后从 `IndexedDB` 自动恢复；
  - 私有写实版移动端总下载 `< 20 MB`，连续切换无闪退。

### Phase 3：轻量 2D 部件拼装 + Q 版 3D 卡通捏脸（P2）
- **核心任务**：
  1. 实现 `Builder2DAdapter`（独立懒加载 chunk）：矢量 SVG 分层纸娃娃（5–6 部位 × 4–6 精选部件 + 调色 + 眨眼/5 情绪/动态口型）+ JSON 配方码导入导出。
  2. 实现 `Stylized3DAdapter`（独立懒加载 chunk，复用 `chunk-three-runtime`）：Q 版盲盒低模人偶（`< 10k` 三角面、Toon 着色、参数化配色与帽镜配饰）+ 配方码分享。
- **验收指标**：
  - 2D 拼装独立 chunk `< 20 kB gzip`，移动端稳 60fps；
  - Q 版 3D 捏脸独立 chunk `< 20 kB gzip`，模型资产 `< 300 kB`，Draw Calls `< 15`；
  - 对 2D 首屏仍保持零体积增量。

### Phase 4：AI 对话、语音体验与玩法进阶（持续迭代池）
- **专属微调模型落地**：基于 `dataset/xiangqian_pairs.jsonl`（372 组单轮）与 `dataset/xiangqian_multiturn.jsonl`（233 段多轮）微调 7B–14B LoRA（`train_on_responses_only` + 10%–20% 通用中文多轮防过拟合），接入已预留的 `CHAT_CUSTOM_API_URL`（`CHAT_CUSTOM_PROMPT_MODE=sft`）。
- **对话与语音低延迟优化**：按标点分句并发预取 `/api/tts` 降低端到端等待感；高频自由聊天新句回流静态预克隆库（换新文件名前缀如 `xq3_` 避开 `immutable` 缓存）；补充 `/api/chat`、`/api/stt`、`/api/tts` 基础速率限制。
- **写实 3D 资产持续精修**（在私有资产仓迭代）：补齐深棕色皮质斜挎包、扩充嫌弃/皱眉等面部形态键及对应互动骨骼动作。
- **互动玩法扩展**：结合真实画像加入北京时间段感知（开盘/收盘/深夜熬夜台词）、互动成就档案（拉黑次数/奶茶计数/名场面解锁进度）以及一键生成「名场面 / 拉黑通知单」分享卡片图。

---

## 6. 实施前检查清单

- [ ] 确认并行进行的 3D 接入调优会话已收口，避免文件写入冲突（或新建独立 worktree 推进 Phase 1）。
- [ ] 公开仓清理未提交的 3D 资产前，先核对最新 3D 改动已同步备份至私有资产仓。
- [ ] 公开仓待推送的本地提交（脱敏多轮语料与动态检索池）与 Phase 1 架构解耦分批验证并按中文 Conventional Commits 提交。
- [ ] 线上执行 `cf deploy` 前确认保留个人自定义域名配置与全部 Worker Secrets（`TTS_CLONE_*`、`CHAT_CUSTOM_*` 及新增 `PRIVATE_AVATAR_PASSCODE`）。
