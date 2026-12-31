import { describe, expect, it } from "vitest";
import {
  diffCalendarDays,
  getBeijingDateInfo,
  getBeijingTimeContext,
  resolveBeijingPeriod,
} from "../src/beijingTime";
import personaClientPack from "../src/data/persona_client_pack.json";
import {
  buildUserProfileSummary,
  findMatchingQuoteId,
  getImpressionSummary,
  LEGACY_STORAGE_KEY,
  loadAndMigrateState,
  STORAGE_KEY,
  unlockQuoteInProfile,
} from "../src/memoryProfile";
import type { IconicQuote } from "../src/types";

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe("beijingTime", () => {
  it("classifies weekday Beijing time periods accurately", () => {
    // 2026-04-15 is a Wednesday in Asia/Shanghai (+08:00)
    expect(getBeijingDateInfo(new Date("2026-04-15T07:30:00+08:00"))).toMatchObject({
      dateStr: "2026-04-15",
      hour: 7,
      minute: 30,
      isWeekend: false,
      period: "early_morning",
      periodLabel: "清晨醒神",
    });

    expect(getBeijingDateInfo(new Date("2026-04-15T09:30:00+08:00"))).toMatchObject({
      isWeekend: false,
      period: "trading",
      periodLabel: "盘中盯盘",
    });

    expect(getBeijingDateInfo(new Date("2026-04-15T12:15:00+08:00"))).toMatchObject({
      isWeekend: false,
      period: "lunch",
      periodLabel: "午休干饭",
    });

    expect(getBeijingDateInfo(new Date("2026-04-15T14:00:00+08:00"))).toMatchObject({
      isWeekend: false,
      period: "trading",
      periodLabel: "盘中盯盘",
    });

    expect(getBeijingDateInfo(new Date("2026-04-15T15:30:00+08:00"))).toMatchObject({
      isWeekend: false,
      period: "after_hours",
      periodLabel: "收盘摸鱼",
    });

    expect(getBeijingDateInfo(new Date("2026-04-15T23:30:00+08:00"))).toMatchObject({
      isWeekend: false,
      period: "late_night",
      periodLabel: "深夜熬夜",
    });

    expect(getBeijingDateInfo(new Date("2026-04-16T01:30:00+08:00"))).toMatchObject({
      dateStr: "2026-04-16",
      isWeekend: false,
      period: "late_night",
      periodLabel: "深夜熬夜",
    });
  });

  it("treats weekend daytime trading hours as after_hours (non-trading) with isWeekend=true", () => {
    // 2026-04-18 is Saturday
    const satMorning = getBeijingDateInfo(new Date("2026-04-18T10:00:00+08:00"));
    expect(satMorning.isWeekend).toBe(true);
    expect(satMorning.period).toBe("after_hours");
    expect(satMorning.periodLabel).toBe("周末摸鱼");

    const ctx = getBeijingTimeContext(new Date("2026-04-18T10:00:00+08:00"));
    expect(ctx).toEqual({ beijingPeriod: "after_hours", isWeekend: true });

    // Boundary checks
    expect(resolveBeijingPeriod(9, 14, false)).toBe("early_morning");
    expect(resolveBeijingPeriod(9, 15, false)).toBe("trading");
    expect(resolveBeijingPeriod(11, 29, false)).toBe("trading");
    expect(resolveBeijingPeriod(11, 30, false)).toBe("lunch");
    expect(resolveBeijingPeriod(12, 59, false)).toBe("lunch");
    expect(resolveBeijingPeriod(13, 0, false)).toBe("trading");
    expect(resolveBeijingPeriod(14, 59, false)).toBe("trading");
    expect(resolveBeijingPeriod(15, 0, false)).toBe("after_hours");
    expect(resolveBeijingPeriod(22, 59, false)).toBe("after_hours");
    expect(resolveBeijingPeriod(23, 0, false)).toBe("late_night");
    expect(resolveBeijingPeriod(4, 59, false)).toBe("late_night");
    expect(resolveBeijingPeriod(5, 0, false)).toBe("early_morning");
  });

  it("computes calendar day differences cleanly across month and leap-year boundaries", () => {
    expect(diffCalendarDays("2026-04-15", "2026-04-15")).toBe(0);
    expect(diffCalendarDays("2026-04-15", "2026-04-16")).toBe(1);
    expect(diffCalendarDays("2026-04-30", "2026-05-01")).toBe(1);
    expect(diffCalendarDays("2024-02-28", "2024-03-01")).toBe(2);
    expect(diffCalendarDays("2025-12-31", "2026-01-01")).toBe(1);
    expect(diffCalendarDays("invalid", "2026-01-01")).toBeNull();
  });
});

describe("memoryProfile", () => {
  const validQuoteIds = new Set(personaClientPack.iconicQuotes.map((q) => q.id));

  it("migrates legacy talking-xiangqian:v1 data smoothly to v2 without losing any field", () => {
    const storage = createMemoryStorage({
      [LEGACY_STORAGE_KEY]: JSON.stringify({
        mood: 82,
        blockRisk: 40,
        messages: [
          { id: "m1", role: "user", content: "喝奶茶吗", timestamp: 1700000000000 },
          { id: "m2", role: "assistant", content: "行。", timestamp: 1700000001000 },
        ],
        muted: true,
        voiceURI: "neural:zh-CN-XiaoxiaoNeural",
        tomMode: true,
        drawerCollapsed: true,
        lastRejectedMsg: "前姨早安",
        accessories: { hat: false, glasses: true, bag: false },
      }),
    });

    const now = new Date("2026-04-15T10:00:00+08:00");
    const result = loadAndMigrateState(storage, now, validQuoteIds);

    expect(result.migratedFromV1).toBe(true);
    expect(result.isCrossPeriodRevisit).toBe(false);
    expect(result.state.version).toBe(2);
    expect(result.state.mood).toBe(82);
    expect(result.state.blockRisk).toBe(40);
    expect(result.state.messages).toHaveLength(2);
    expect(result.state.muted).toBe(true);
    expect(result.state.voiceURI).toBe("neural:zh-CN-XiaoxiaoNeural");
    expect(result.state.tomMode).toBe(true);
    expect(result.state.drawerCollapsed).toBe(true);
    expect(result.state.lastRejectedMsg).toBe("前姨早安");
    expect(result.state.accessories).toEqual({ hat: false, glasses: true, bag: false });
    expect(result.state.profile).toMatchObject({
      lastVisitDate: "2026-04-15",
      lastVisitPeriod: "trading",
      streakDays: 1,
      totalVisitDays: 1,
      blockedCount: 0,
      milkteaCount: 0,
      unlockedQuoteIds: [],
    });

    const persistedV2 = JSON.parse(storage.getItem(STORAGE_KEY)!);
    expect(persistedV2.version).toBe(2);
    expect(persistedV2.mood).toBe(82);
  });

  it("increments streakDays on consecutive day, resets streakDays after a gap, and flags cross-period revisits", () => {
    const baseV2 = {
      version: 2,
      mood: 70,
      blockRisk: 10,
      messages: [{ id: "m1", role: "assistant", content: "开盘了别烦我，盯盘呢。", timestamp: 1 }],
      muted: false,
      voiceURI: "auto",
      tomMode: false,
      drawerCollapsed: false,
      lastRejectedMsg: "前姨在干嘛呢？",
      accessories: { hat: true, glasses: true, bag: true },
      profile: {
        firstVisitAt: 1700000000000,
        lastVisitDate: "2026-04-15",
        lastVisitPeriod: "trading",
        streakDays: 2,
        totalVisitDays: 4,
        blockedCount: 1,
        milkteaCount: 3,
        unlockedQuoteIds: ["q01", "q02", "q01", "invalid_id"],
      },
    };

    // Same day, different period (lunch) -> streak stays 2, cross-period revisit = true
    const sameDayStorage = createMemoryStorage({ [STORAGE_KEY]: JSON.stringify(baseV2) });
    const sameDay = loadAndMigrateState(
      sameDayStorage,
      new Date("2026-04-15T12:10:00+08:00"),
      validQuoteIds,
    );
    expect(sameDay.isCrossPeriodRevisit).toBe(true);
    expect(sameDay.state.profile.streakDays).toBe(2);
    expect(sameDay.state.profile.totalVisitDays).toBe(4);
    expect(sameDay.state.profile.unlockedQuoteIds).toEqual(["q01", "q02"]);

    // Next consecutive day -> streak increments to 3, totalVisitDays to 5
    const nextDayStorage = createMemoryStorage({ [STORAGE_KEY]: JSON.stringify(baseV2) });
    const nextDay = loadAndMigrateState(
      nextDayStorage,
      new Date("2026-04-16T09:30:00+08:00"),
      validQuoteIds,
    );
    expect(nextDay.isCrossPeriodRevisit).toBe(true);
    expect(nextDay.state.profile.streakDays).toBe(3);
    expect(nextDay.state.profile.totalVisitDays).toBe(5);

    // 3 days later -> streak resets to 1, totalVisitDays increments to 5
    const gapStorage = createMemoryStorage({ [STORAGE_KEY]: JSON.stringify(baseV2) });
    const gapDay = loadAndMigrateState(
      gapStorage,
      new Date("2026-04-18T16:00:00+08:00"),
      validQuoteIds,
    );
    expect(gapDay.isCrossPeriodRevisit).toBe(true);
    expect(gapDay.state.profile.streakDays).toBe(1);
    expect(gapDay.state.profile.totalVisitDays).toBe(5);
  });

  it("deduplicates unlocked quotes, matches replies to iconicQuotes, and builds bounded profile summary", () => {
    const quotes = personaClientPack.iconicQuotes as IconicQuote[];
    const storage = createMemoryStorage();
    const { state } = loadAndMigrateState(storage, new Date("2026-04-15T23:30:00+08:00"), validQuoteIds);

    expect(unlockQuoteInProfile(state.profile, "q01")).toBe(true);
    expect(unlockQuoteInProfile(state.profile, "q01")).toBe(false);
    expect(state.profile.unlockedQuoteIds).toEqual(["q01"]);

    const matchedId = findMatchingQuoteId("别烦我，等下我又拉黑。", quotes);
    expect(matchedId).toBe("q01");

    state.profile.blockedCount = 3;
    state.profile.milkteaCount = 4;
    state.profile.streakDays = 5;

    const summary = buildUserProfileSummary(state.profile);
    expect(summary).toEqual({
      streakDays: 5,
      blockedCount: 3,
      milkteaCount: 4,
      unlockedQuotesCount: 1,
    });

    const impression = getImpressionSummary(state.profile, "late_night", quotes.length);
    expect(impression.tags).toContain("奶茶大户");
    expect(impression.tags).toContain("拉黑常客");
    expect(impression.tags).toContain("深夜熬夜搭子");
    expect(impression.comment).not.toContain("！");
    expect(impression.comment).not.toContain("～");
  });

  it("reconciles stats with profile counts for PR #21 v2 saves and v1 saves with stats", () => {
    // PR #21 v2 save without stats -> stats picks up profile counts
    const v2WithoutStats = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify({
        version: 2,
        mood: 60,
        blockRisk: 25,
        messages: [],
        muted: false,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        accessories: { hat: true, glasses: true, bag: true },
        profile: {
          firstVisitAt: 1700000000000,
          lastVisitDate: "2026-04-15",
          lastVisitPeriod: "trading",
          streakDays: 2,
          totalVisitDays: 3,
          blockedCount: 4,
          milkteaCount: 6,
          unlockedQuoteIds: ["q01", "q02", "q03"],
        },
      }),
    });

    const loadedV2 = loadAndMigrateState(
      v2WithoutStats,
      new Date("2026-04-15T10:00:00+08:00"),
      validQuoteIds,
    );
    expect(loadedV2.state.stats.blockCount).toBe(4);
    expect(loadedV2.state.stats.milkTeaCount).toBe(6);
    expect(loadedV2.state.stats.quoteCount).toBe(3);

    // Legacy v1 save that already contained stats -> migrates both stats and profile counts
    const v1WithStats = createMemoryStorage({
      [LEGACY_STORAGE_KEY]: JSON.stringify({
        mood: 75,
        blockRisk: 10,
        messages: [],
        muted: false,
        voiceURI: "auto",
        tomMode: false,
        drawerCollapsed: false,
        lastRejectedMsg: "前姨在干嘛呢？",
        stats: {
          blockCount: 2,
          milkTeaCount: 5,
          fortuneCount: 3,
          quoteCount: 4,
          totalInteractions: 14,
        },
      }),
    });

    const migrated = loadAndMigrateState(
      v1WithStats,
      new Date("2026-04-15T10:00:00+08:00"),
      validQuoteIds,
    );
    expect(migrated.migratedFromV1).toBe(true);
    expect(migrated.state.stats).toEqual({
      blockCount: 2,
      milkTeaCount: 5,
      fortuneCount: 3,
      quoteCount: 4,
      totalInteractions: 14,
    });
    expect(migrated.state.profile.blockedCount).toBe(2);
    expect(migrated.state.profile.milkteaCount).toBe(5);
  });
});
