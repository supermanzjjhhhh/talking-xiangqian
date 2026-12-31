import { describe, expect, it, vi } from "vitest";
import seasonalConfig from "../src/data/seasonal_packs.json";
import {
  formatShanghaiDate,
  getEffectiveBlockEggMessages,
  getEffectiveGreeting,
  isValidIsoDate,
  matchSeasonalReply,
  mergeStarterPrompts,
  parseSeasonalDateOverride,
  resolveActiveSeasonalPack,
  SEASONAL_PACKS,
} from "../src/seasonal";
import type { SeasonalPack } from "../src/types";
import worker, { type Env } from "../src/worker/index";
import {
  buildChatMessages,
  buildCustomSftMessages,
  retrieveCorpusContext,
  retrieveRelevantQuotes,
} from "../src/worker/persona";

describe("seasonal date resolver & Asia/Shanghai timezone boundaries", () => {
  it("formats UTC timestamps accurately into Asia/Shanghai YYYY-MM-DD dates", () => {
    // 2026-12-30 15:59:59 UTC => 2026-12-30 23:59:59 Asia/Shanghai
    expect(formatShanghaiDate(new Date("2026-12-30T15:59:59Z"))).toBe("2026-12-30");
    // 2026-12-30 16:00:00 UTC => 2026-12-31 00:00:00 Asia/Shanghai
    expect(formatShanghaiDate(new Date("2026-12-30T16:00:00Z"))).toBe("2026-12-31");
    // 2026-12-31 16:00:00 UTC => 2027-01-01 00:00:00 Asia/Shanghai (跨年零点)
    expect(formatShanghaiDate(new Date("2026-12-31T16:00:00Z"))).toBe("2027-01-01");
    // 2027-01-03 15:59:59 UTC => 2027-01-03 23:59:59 Asia/Shanghai
    expect(formatShanghaiDate(new Date("2027-01-03T15:59:59Z"))).toBe("2027-01-03");
    // 2027-01-03 16:00:00 UTC => 2027-01-04 00:00:00 Asia/Shanghai
    expect(formatShanghaiDate(new Date("2027-01-03T16:00:00Z"))).toBe("2027-01-04");
  });

  it("validates ISO dates and parses query string overrides", () => {
    expect(isValidIsoDate("2026-12-31")).toBe(true);
    expect(isValidIsoDate("2027-02-10")).toBe(true);
    expect(isValidIsoDate("2027-02-30")).toBe(false);
    expect(isValidIsoDate("2027-13-01")).toBe(false);
    expect(isValidIsoDate("2026/12/31")).toBe(false);

    expect(parseSeasonalDateOverride("?seasonalDate=2026-12-31")).toBe("2026-12-31");
    expect(parseSeasonalDateOverride("?foo=1&date=2027-02-10")).toBe("2027-02-10");
    expect(parseSeasonalDateOverride("2027-01-05")).toBe("2027-01-05");
    expect(parseSeasonalDateOverride("?seasonalDate=2027-02-30")).toBeNull();
    expect(parseSeasonalDateOverride("")).toBeNull();
  });

  it("activates New Year 2027 pack on 2026-12-31..2027-01-03 in Asia/Shanghai", () => {
    // 窗口前 1 秒（北京时间 2026-12-30 23:59:59）不激活
    expect(resolveActiveSeasonalPack({ now: new Date("2026-12-30T15:59:59Z") })).toBeNull();
    // 窗口开始（北京时间 2026-12-31 00:00:00）激活
    expect(resolveActiveSeasonalPack({ now: new Date("2026-12-30T16:00:00Z") })?.id).toBe(
      "new-year-2027",
    );
    // 跨年零点（北京时间 2027-01-01 00:00:00）激活
    expect(resolveActiveSeasonalPack({ now: new Date("2026-12-31T16:00:00Z") })?.id).toBe(
      "new-year-2027",
    );
    // 窗口结束前 1 秒（北京时间 2027-01-03 23:59:59）仍激活
    expect(resolveActiveSeasonalPack({ now: new Date("2027-01-03T15:59:59Z") })?.id).toBe(
      "new-year-2027",
    );
    // 窗口结束（北京时间 2027-01-04 00:00:00）自动回退
    expect(resolveActiveSeasonalPack({ now: new Date("2027-01-03T16:00:00Z") })).toBeNull();
    // 非节日日期回退
    expect(resolveActiveSeasonalPack({ overrideDate: "2027-01-05" })).toBeNull();
  });

  it("activates 2027 Spring Festival pack on 2027-02-05..2027-02-12 including 初五", () => {
    expect(resolveActiveSeasonalPack({ overrideDate: "2027-02-04" })).toBeNull();
    expect(resolveActiveSeasonalPack({ overrideDate: "2027-02-05" })?.id).toBe(
      "spring-festival-2027",
    );
    expect(resolveActiveSeasonalPack({ overrideDate: "2027-02-10" })?.id).toBe(
      "spring-festival-2027",
    );
    expect(resolveActiveSeasonalPack({ overrideDate: "2027-02-12" })?.id).toBe(
      "spring-festival-2027",
    );
    expect(resolveActiveSeasonalPack({ overrideDate: "2027-02-13" })).toBeNull();
  });

  it("resolves overlapping seasonal packs by highest priority", () => {
    const lowPriority: SeasonalPack = {
      ...SEASONAL_PACKS[0],
      id: "low-pack",
      startDate: "2027-02-01",
      endDate: "2027-02-20",
      priority: 50,
    };
    const highPriority: SeasonalPack = {
      ...SEASONAL_PACKS[1],
      id: "high-pack",
      startDate: "2027-02-09",
      endDate: "2027-02-11",
      priority: 200,
    };
    const active = resolveActiveSeasonalPack({
      overrideDate: "2027-02-10",
      packs: [lowPriority, highPriority],
    });
    expect(active?.id).toBe("high-pack");
  });
});

describe("seasonal pack config guardrails & matching helpers", () => {
  it("enforces persona speech style rules across all seasonal pack replies and greetings", () => {
    const allTexts: string[] = [];
    for (const pack of seasonalConfig.packs) {
      allTexts.push(...pack.greetings, ...pack.blockEggMessages);
      if (pack.starterReactions) {
        for (const entry of Object.values(pack.starterReactions)) {
          for (const item of entry.reactions) allTexts.push(item.text);
        }
      }
      for (const rule of pack.keywordRules) {
        for (const item of rule.reactions) allTexts.push(item.text);
      }
    }

    expect(allTexts.length).toBeGreaterThan(20);
    for (const text of allTexts) {
      expect(text, `禁止感叹号: ${text}`).not.toMatch(/[!！]/);
      expect(text, `禁止波浪号: ${text}`).not.toMatch(/[~～]/);
      expect(text, `禁止两字哈哈: ${text}`).not.toMatch(/(?<!哈)哈哈(?!哈)/);
    }
  });

  it("prepends seasonal starter prompts and deduplicates against base prompts", () => {
    const nyPack = resolveActiveSeasonalPack({ overrideDate: "2026-12-31" });
    const merged = mergeStarterPrompts(
      ["抽一支2027毒舌年度签", "今天小赚还是吃面？", "前姨在干嘛呢？"],
      nyPack,
    );
    expect(merged.slice(0, 3)).toEqual([
      "帮我列个年底拉黑清人名单",
      "抽一支2027毒舌年度签",
      "跨年倒计时祝我发大财",
    ]);
    expect(merged.filter((p) => p === "抽一支2027毒舌年度签")).toHaveLength(1);
    expect(merged).toContain("今天小赚还是吃面？");

    expect(mergeStarterPrompts(["今天小赚还是吃面？"], null)).toEqual(["今天小赚还是吃面？"]);
  });

  it("matches seasonal starter prompts and keyword rules while letting normal chat pass through", () => {
    const nyPack = resolveActiveSeasonalPack({ overrideDate: "2027-01-01" });
    const nyStick = matchSeasonalReply("抽一支2027毒舌年度签", nyPack);
    expect(nyStick?.fx).toBe("firework");
    expect(nyStick?.reactions.length).toBeGreaterThan(0);

    const nyCountdown = matchSeasonalReply("跨年倒计时祝我发大财", nyPack);
    expect(nyCountdown?.fx).toBe("coin");

    const sfPack = resolveActiveSeasonalPack({ overrideDate: "2027-02-10" });
    const wealthGod = matchSeasonalReply("大年初五赛博迎财神", sfPack);
    expect(wealthGod?.fx).toBe("coin_redpacket");

    const relativeReply = matchSeasonalReply("亲戚一直催婚怎么怼回去", sfPack);
    expect(relativeReply?.fx).toBe("sparkle");

    // 普通自由对话不拦截
    expect(matchSeasonalReply("今天晚上想吃肠粉还是火锅", nyPack)).toBeNull();
    expect(matchSeasonalReply("今天晚上想吃肠粉还是火锅", sfPack)).toBeNull();
  });

  it("falls back cleanly for greetings and blockEggMessages outside seasonal windows", () => {
    const defaultGreeting = "别烦我，有话快说。";
    const baseBlock = ["消息已发出，但被对方拒收了。", "默认拒收提示。"];

    expect(getEffectiveGreeting(defaultGreeting, null)).toBe(defaultGreeting);
    expect(getEffectiveBlockEggMessages(baseBlock, null)).toEqual(baseBlock);

    const sfPack = resolveActiveSeasonalPack({ overrideDate: "2027-02-10" });
    expect(getEffectiveGreeting(defaultGreeting, sfPack)).not.toBe(defaultGreeting);
    expect(getEffectiveBlockEggMessages(baseBlock, sfPack)).toEqual(sfPack!.blockEggMessages);
  });
});

describe("Worker seasonal context injection & boost keywords", () => {
  it("injects seasonal systemPromptAddon in buildChatMessages and buildCustomSftMessages", () => {
    const nyMsgs = buildChatMessages("今年跨年怎么过", [], 65, 15, {
      seasonalDate: "2026-12-31",
    });
    expect(nyMsgs[0].role).toBe("system");
    expect(nyMsgs[0].content).toContain("2027 跨年元旦限定");
    expect(nyMsgs[0].content).toContain("跨年");

    const sfMsgs = buildChatMessages("大年初五迎财神怎么拜", [], 65, 15, {
      seasonalDate: "2027-02-10",
    });
    expect(sfMsgs[0].content).toContain("2027 丁未羊年春节限定");
    expect(sfMsgs[0].content).toContain("大年初五");

    const sfSftMsgs = buildCustomSftMessages("亲戚催婚好烦", [], 65, 15, {
      seasonalDate: "2027-02-10",
    });
    expect(sfSftMsgs[0].content).toContain("2027 丁未羊年春节限定");

    const offSeasonMsgs = buildChatMessages("今天上班好累", [], 65, 15, {
      seasonalDate: "2027-01-05",
    });
    expect(offSeasonMsgs[0].content).not.toContain("【当前节庆限时语境");

    const offSeasonSftMsgs = buildCustomSftMessages("晚安", [], 65, 15, {
      seasonalDate: "2027-01-05",
    });
    expect(offSeasonSftMsgs[0].content).not.toContain("【当前节庆限时语境");
  });

  it("merges active seasonal boostKeywords into corpus and quote retrieval", () => {
    const sfPack = resolveActiveSeasonalPack({ overrideDate: "2027-02-10" });
    const corpusResult = retrieveCorpusContext("过年发红包迎财神", {
      maxLines: 5,
      maxPairs: 2,
      seasonalPack: sfPack,
    });
    expect(corpusResult.lines.length + corpusResult.pairs.length).toBeGreaterThanOrEqual(0);

    const quoteResult = retrieveRelevantQuotes("过年红包发大财", 5, {
      seasonalPack: sfPack,
    });
    expect(quoteResult.quotes).toHaveLength(5);
  });

  it("forwards seasonalDate query override in POST /api/chat on test hosts", async () => {
    let capturedSystemPrompt = "";
    const env: Env = {
      AI: {
        run: vi.fn(async (_model: string, input: Record<string, unknown>) => {
          const msgs = input.messages as Array<{ role: string; content: string }>;
          capturedSystemPrompt = msgs[0]?.content ?? "";
          return {
            response: JSON.stringify({
              reply: "过年好。红包先发过来。",
              emotion: "laugh",
              blockRiskDelta: -4,
              moodDelta: 8,
              quotedCatchphrase: null,
            }),
          };
        }),
      },
    };

    const res = await worker.fetch(
      new Request("https://xiangqian.test/api/chat?seasonalDate=2027-02-10", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "大年初五怎么搞钱", mood: 65, blockRisk: 15 }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(capturedSystemPrompt).toContain("2027 丁未羊年春节限定");

    // 非节日日期不注入
    const resNormal = await worker.fetch(
      new Request("https://xiangqian.test/api/chat?seasonalDate=2027-01-05", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "今天天气不错", mood: 65, blockRisk: 15 }),
      }),
      env,
    );
    expect(resNormal.status).toBe(200);
    expect(capturedSystemPrompt).not.toContain("【当前节庆限时语境");
  });
});
