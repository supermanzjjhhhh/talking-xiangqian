// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sprite2DAdapter } from "../src/avatar/sprite2d";
import { StageManager } from "../src/avatar/stageManager";
import type { AvatarAdapter } from "../src/avatar/types";
import { CharacterStage3D } from "../src/character3d/stage3d";
import {
  buildShareUrl,
  CARD_HEIGHT,
  CARD_WIDTH,
  renderShareCardCanvas,
  resolveReportTitle,
  wrapCanvasText,
} from "../src/share/cardEngine";
import { drawQrCode, encodeQrMatrix } from "../src/share/qrcode";
import type { ShareCardPayload } from "../src/types";

function createMock2DContext() {
  const fillTextCalls: Array<{ text: string; x: number; y: number }> = [];
  const fillRectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
  const drawImageCalls: Array<{ source: unknown }> = [];

  const grad = { addColorStop: vi.fn() };
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    arcTo: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: vi.fn(() => grad),
    createRadialGradient: vi.fn(() => grad),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRectCalls.push({ x, y, w, h });
    }),
    strokeRect: vi.fn(),
    fillText: vi.fn((text: string, x: number, y: number) => {
      fillTextCalls.push({ text, x, y });
    }),
    drawImage: vi.fn((source: unknown) => {
      drawImageCalls.push({ source });
    }),
    measureText: vi.fn((text: string) => ({ width: text.length * 32 })),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetY: 0,
  } as unknown as CanvasRenderingContext2D;

  return { ctx, fillTextCalls, fillRectCalls, drawImageCalls };
}

function makeSamplePayload(overrides?: Partial<ShareCardPayload>): ShareCardPayload {
  return {
    quoteText: "别烦我，有话快说。祝你今年发个大财。",
    quoteCategory: "日常毒舌",
    quoteDate: "2026.01.18",
    quoteScene: "群里冒泡瞬间",
    rejectedMessage: "前姨在干嘛呢？",
    blockNote: "这都敢喊前姨？拉黑名额喜加一。",
    emotion: "laugh",
    mood: 76,
    blockRisk: 35,
    stats: {
      blockCount: 1,
      milkTeaCount: 2,
      fortuneCount: 3,
      quoteCount: 4,
      totalInteractions: 18,
    },
    siteUrl: "https://xiangqian.jjboy.de5.net/",
    ...overrides,
  };
}

describe("纯前端二维码编码器 (qrcode.ts)", () => {
  it("为常规站点 URL 生成符合标准尺寸与定位图案的 QR 矩阵", () => {
    const qr = encodeQrMatrix("https://xiangqian.jjboy.de5.net/?from=card_quote");
    expect(qr.version).toBeGreaterThanOrEqual(2);
    expect(qr.size).toBe(qr.version * 4 + 17);
    expect(qr.modules).toHaveLength(qr.size);

    // 校验左上角 7x7 定位图案核心与外框
    expect(qr.modules[0][0]).toBe(true);
    expect(qr.modules[3][3]).toBe(true);
    expect(qr.modules[1][1]).toBe(false);
    // 校验固定暗模块 (size - 8, 8)
    expect(qr.modules[qr.size - 8][8]).toBe(true);
  });

  it("对空字符串与超长 URL 均能安全编码不抛错", () => {
    const emptyQr = encodeQrMatrix("   ");
    expect(emptyQr.size).toBeGreaterThanOrEqual(21);

    const veryLongUrl = `https://xiangqian.jjboy.de5.net/?q=${"a".repeat(300)}`;
    const longQr = encodeQrMatrix(veryLongUrl);
    expect(longQr.version).toBe(10);
    expect(longQr.size).toBe(57);
  });

  it("drawQrCode 会在 2D 上下文中绘制所有深色模块", () => {
    const { ctx, fillRectCalls } = createMock2DContext();
    const qr = drawQrCode(ctx, "https://xiangqian.jjboy.de5.net/?from=card_block", 10, 20, 200);
    expect(qr.size).toBeGreaterThanOrEqual(21);
    expect(fillRectCalls.length).toBeGreaterThan(100);
  });
});

describe("分享卡片文本换行、称号与 URL 工具", () => {
  it("wrapCanvasText 支持自动换行与超长行数省略号截断", () => {
    const { ctx } = createMock2DContext();
    // 每个字符按 32px 计算，maxWidth=160 即每行最多 5 字
    const lines = wrapCanvasText(ctx, "一二三四五六七八九十甲乙丙丁戊", 160, 2);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("一二三四五");
    expect(lines[1].endsWith("…")).toBe(true);
  });

  it("buildShareUrl 附加模板来源参数并剔除 hash", () => {
    expect(buildShareUrl("https://example.com/app#avatar", "report")).toBe(
      "https://example.com/app?from=card_report",
    );
    expect(buildShareUrl("not-a-valid-url", "block")).toBe(
      "https://xiangqian.jjboy.de5.net/?from=card_block",
    );
  });

  it("resolveReportTitle 根据互动战绩返回对应毒舌称号", () => {
    expect(
      resolveReportTitle(
        { blockCount: 3, milkTeaCount: 1, fortuneCount: 0, quoteCount: 0, totalInteractions: 5 },
        40,
        50,
      ).title,
    ).toBe("拉黑名单常驻 VIP");

    expect(
      resolveReportTitle(
        { blockCount: 0, milkTeaCount: 5, fortuneCount: 0, quoteCount: 0, totalInteractions: 6 },
        70,
        10,
      ).title,
    ).toBe("奶茶续命头号金主");

    expect(
      resolveReportTitle(
        { blockCount: 0, milkTeaCount: 0, fortuneCount: 4, quoteCount: 0, totalInteractions: 4 },
        70,
        10,
      ).title,
    ).toBe("财神墙首席散财童子");

    expect(
      resolveReportTitle(
        { blockCount: 0, milkTeaCount: 0, fortuneCount: 0, quoteCount: 0, totalInteractions: 1 },
        65,
        15,
      ).title,
    ).toBe("初来乍到的倒霉群友");
  });
});

describe("2D/3D 舞台统一画面捕获与降级策略", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("Sprite2DAdapter.captureFrame 返回当前激活且已加载完成的立绘，未加载完成时返回 null", async () => {
    document.body.innerHTML = `
      <div id="stage">
        <div id="char-sprite-box">
          <img class="char-sprite is-active" data-sprite="idle" src="/images/char_idle.webp" />
          <img class="char-sprite" data-sprite="annoyed" src="/images/char_annoyed.webp" />
        </div>
      </div>
    `;
    const host = document.getElementById("stage")!;
    const adapter = new Sprite2DAdapter();
    await adapter.mount(host, { onTouchZone: vi.fn(), onContextLost: vi.fn() });

    const idleImg = host.querySelector<HTMLImageElement>('[data-sprite="idle"]')!;
    const annoyedImg = host.querySelector<HTMLImageElement>('[data-sprite="annoyed"]')!;

    // 默认 jsdom 中 naturalWidth 为 0，应安全返回 null
    expect(adapter.captureFrame()).toBeNull();

    // 模拟加载完成并切换为拉黑无语态
    Object.defineProperty(annoyedImg, "complete", { value: true, configurable: true });
    Object.defineProperty(annoyedImg, "naturalWidth", { value: 512, configurable: true });
    Object.defineProperty(idleImg, "complete", { value: true, configurable: true });
    Object.defineProperty(idleImg, "naturalWidth", { value: 512, configurable: true });

    adapter.setBlocked(true);
    expect(adapter.captureFrame()).toBe(annoyedImg);
    adapter.dispose();
  });

  it("StageManager.captureFrame 捕获底层适配器抛出的异常并返回 null", async () => {
    const host = document.createElement("div");
    const manager = new StageManager(host, { onTouchZone: vi.fn(), onContextLost: vi.fn() });
    const throwingAdapter: AvatarAdapter = {
      kind: "3d-private",
      capabilities: { orbitCamera: true, accessories: false, customUpload: false },
      mount: vi.fn(async () => {}),
      setEmotion: vi.fn(),
      setSpeaking: vi.fn(),
      setMouthPulse: vi.fn(),
      setTomRepeating: vi.fn(),
      setBlocked: vi.fn(),
      triggerTapBounce: vi.fn(),
      captureFrame: vi.fn(() => {
        throw new Error("webgl_capture_failed");
      }),
      dispose: vi.fn(),
    };

    await manager.activate(throwingAdapter);
    manager.setEmotion("laugh");
    expect(manager.currentEmotion).toBe("laugh");
    expect(manager.captureFrame()).toBeNull();

    manager.setBlocked(true);
    expect(manager.currentEmotion).toBe("annoyed");
    manager.dispose();
  });

  it("CharacterStage3D.captureFrame 在渲染前同步 render 并拷贝到离屏画布，上下文丢失时返回 null", () => {
    const stage3d = new CharacterStage3D("/models/character.glb");
    const mockGl = { isContextLost: vi.fn(() => false) };
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = 400;
    srcCanvas.height = 600;
    const renderSpy = vi.fn();

    const { ctx: offscreenCtx, drawImageCalls } = createMock2DContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(offscreenCtx);

    // 注入内部 view 与 rig 以验证同步抓帧行为
    const internal = stage3d as unknown as {
      view?: { renderer: { getContext: () => typeof mockGl; render: typeof renderSpy; domElement: HTMLCanvasElement } };
      rig?: Record<string, unknown>;
    };
    internal.view = {
      renderer: {
        getContext: () => mockGl,
        render: renderSpy,
        domElement: srcCanvas,
      },
    };
    internal.rig = {};

    const frame = stage3d.captureFrame();
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(frame).toBeInstanceOf(HTMLCanvasElement);
    expect(drawImageCalls).toHaveLength(1);
    expect(drawImageCalls[0].source).toBe(srcCanvas);

    // 模拟 WebGL 上下文丢失 -> 返回 null
    mockGl.isContextLost.mockReturnValue(true);
    expect(stage3d.captureFrame()).toBeNull();
  });
});

describe("9:16 三模板 Canvas 渲染引擎 (cardEngine.ts)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("依次渲染 quote、block、report 三套 1080x1920 模板并在抓帧失败时自动降级到 2D 立绘", async () => {
    const loadedSrcs: string[] = [];
    const fakeImg = document.createElement("img");
    Object.defineProperty(fakeImg, "naturalWidth", { value: 600 });
    Object.defineProperty(fakeImg, "naturalHeight", { value: 900 });

    const imageLoader = vi.fn(async (src: string) => {
      loadedSrcs.push(src);
      return fakeImg;
    });

    for (const template of ["quote", "block", "report"] as const) {
      const { ctx, fillTextCalls, drawImageCalls } = createMock2DContext();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);

      const canvas = await renderShareCardCanvas({
        template,
        payload: makeSamplePayload(),
        captureAvatarFrame: () => {
          throw new Error("simulated_webgl_failure");
        },
        imageLoader,
      });

      expect(canvas.width).toBe(CARD_WIDTH);
      expect(canvas.height).toBe(CARD_HEIGHT);
      expect(drawImageCalls.length).toBeGreaterThanOrEqual(2);

      const texts = fillTextCalls.map((c) => c.text).join(" ");
      if (template === "quote") {
        expect(texts).toContain("向前名场面");
        expect(texts).toContain("别烦我");
      } else if (template === "block") {
        expect(texts).toContain("微信拉黑通知单");
        expect(texts).toContain("消息已发出，但被对方拒收了。");
        expect(texts).toContain("前姨在干嘛呢？");
      } else {
        expect(texts).toContain("2026 年度毒舌报告");
        expect(texts).toContain("嘴毒十级互怼搭子");
      }
    }

    // 确认拉黑模板降级加载了 annoyed 立绘，其它模板加载了对应情绪立绘
    expect(loadedSrcs).toContain("/images/char_annoyed.webp");
    expect(loadedSrcs).toContain("/images/char_laugh.webp");
    expect(loadedSrcs).toContain("/images/bg_red_fortune.webp");
  });
});
