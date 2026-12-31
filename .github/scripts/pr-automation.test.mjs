import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REQUIRED_CHECKS,
  evaluateRequiredChecks,
  getPrWithMergeability,
  isEligibleSameRepoPr,
  listEligibleOpenPrs,
  mergePrWithFallback,
  runAutoMerge,
  sortPrsOldestFirst,
  syncOpenPrs,
} from "./pr-automation.mjs";

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return data === undefined ? "" : JSON.stringify(data);
    },
  };
}

function makePr(overrides = {}) {
  return {
    number: 10,
    state: "open",
    draft: false,
    created_at: "2026-12-30T10:00:00Z",
    base: { ref: "main" },
    head: {
      ref: "feat/demo",
      sha: "1111111111111111111111111111111111111111",
      repo: { full_name: "supermanzjjhhhh/talking-xiangqian" },
    },
    mergeable: true,
    mergeable_state: "clean",
    merged: false,
    ...overrides,
  };
}

function makePassingCheckRuns() {
  return REQUIRED_CHECKS.map((name, idx) => ({
    id: 100 + idx,
    name,
    status: "completed",
    conclusion: "success",
    completed_at: "2026-12-30T10:05:00Z",
  }));
}

const silentLog = () => {};
const noopSleep = async () => {};

describe("PR 筛选、排序与必选检查评估", () => {
  it("仅保留同仓库、非 Draft、open 且目标分支为 main 的 PR，并按创建时间从旧到新排序", () => {
    const repo = "supermanzjjhhhh/talking-xiangqian";
    const validOld = makePr({ number: 5, created_at: "2026-12-29T08:00:00Z" });
    const validNew = makePr({ number: 8, created_at: "2026-12-30T08:00:00Z" });
    const draftPr = makePr({ number: 6, draft: true });
    const forkPr = makePr({
      number: 7,
      head: { ref: "patch-1", sha: "2222222222222222222222222222222222222222", repo: { full_name: "attacker/talking-xiangqian" } },
    });
    const wrongBase = makePr({ number: 9, base: { ref: "dev" } });

    assert.equal(isEligibleSameRepoPr(validOld, repo, "main"), true);
    assert.equal(isEligibleSameRepoPr(draftPr, repo, "main"), false);
    assert.equal(isEligibleSameRepoPr(forkPr, repo, "main"), false);
    assert.equal(isEligibleSameRepoPr(wrongBase, repo, "main"), false);

    const sorted = sortPrsOldestFirst([validNew, validOld]);
    assert.deepEqual(
      sorted.map((p) => p.number),
      [5, 8],
    );
  });

  it("所有必选检查存在且最新一次均为 success 时判定通过，否则报告缺失、运行中或失败", () => {
    const allOk = evaluateRequiredChecks(makePassingCheckRuns());
    assert.equal(allOk.allPassed, true);
    assert.equal(allOk.passed.length, REQUIRED_CHECKS.length);

    // 同名检查先失败后重跑成功，应以最新一次为准
    const rerunPassed = evaluateRequiredChecks([
      {
        id: 1,
        name: "PR Validation Suite",
        status: "completed",
        conclusion: "failure",
        completed_at: "2026-12-30T10:00:00Z",
      },
      {
        id: 2,
        name: "PR Validation Suite",
        status: "completed",
        conclusion: "success",
        completed_at: "2026-12-30T10:10:00Z",
      },
      {
        id: 3,
        name: "Playwright E2E (Local Preview)",
        status: "completed",
        conclusion: "success",
        completed_at: "2026-12-30T10:10:00Z",
      },
      {
        id: 4,
        name: "check-public-assets",
        status: "completed",
        conclusion: "success",
        completed_at: "2026-12-30T10:10:00Z",
      },
    ]);
    assert.equal(rerunPassed.allPassed, true);

    const incomplete = evaluateRequiredChecks([
      { id: 1, name: "PR Validation Suite", status: "in_progress", conclusion: null },
      { id: 2, name: "check-public-assets", status: "completed", conclusion: "failure" },
    ]);
    assert.equal(incomplete.allPassed, false);
    assert.deepEqual(incomplete.missing, ["Playwright E2E (Local Preview)"]);
    assert.equal(incomplete.pending.length, 1);
    assert.equal(incomplete.failed.length, 1);
  });

  it("listEligibleOpenPrs 会过滤掉 Draft 与 Fork PR", async () => {
    const fetchImpl = async () =>
      jsonResponse(200, [
        makePr({ number: 12, created_at: "2026-12-30T12:00:00Z" }),
        makePr({ number: 11, draft: true, created_at: "2026-12-30T09:00:00Z" }),
        makePr({
          number: 10,
          created_at: "2026-12-30T08:00:00Z",
          head: { ref: "fork", sha: "aaa", repo: { full_name: "someone/talking-xiangqian" } },
        }),
        makePr({ number: 9, created_at: "2026-12-30T07:00:00Z" }),
      ]);

    const result = await listEligibleOpenPrs({
      owner: "supermanzjjhhhh",
      repo: "talking-xiangqian",
      token: "tok",
      fetchImpl,
      log: silentLog,
    });
    assert.deepEqual(
      result.map((p) => p.number),
      [9, 12],
    );
  });
});

describe("可合并状态重试与 gh pr merge 删分支兜底", () => {
  it("遇到 mergeable=null / mergeable_state=unknown 时会重试直到计算完成", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls < 3) {
        return jsonResponse(200, makePr({ number: 20, mergeable: null, mergeable_state: "unknown" }));
      }
      return jsonResponse(200, makePr({ number: 20, mergeable: true, mergeable_state: "has_hooks" }));
    };

    const pr = await getPrWithMergeability({
      owner: "supermanzjjhhhh",
      repo: "talking-xiangqian",
      pullNumber: 20,
      token: "tok",
      fetchImpl,
      maxAttempts: 4,
      retryDelayMs: 1,
      sleepImpl: noopSleep,
      log: silentLog,
    });
    assert.equal(calls, 3);
    assert.equal(pr.mergeable, true);
    assert.equal(pr.mergeable_state, "has_hooks");
  });

  it("合并成功但仅删分支报错时，复核 PR.merged=true 后视为合并成功且不误判失败", async () => {
    const execCalls = [];
    const execFileImpl = async (_file, args) => {
      execCalls.push(args);
      return { exitCode: 1, stdout: "", stderr: "failed to delete branch: protected" };
    };
    const fetchImpl = async () => jsonResponse(200, makePr({ number: 21, merged: true, state: "closed" }));

    const res = await mergePrWithFallback({
      owner: "supermanzjjhhhh",
      repo: "talking-xiangqian",
      pullNumber: 21,
      headSha: "1111111111111111111111111111111111111111",
      token: "tok",
      fetchImpl,
      execFileImpl,
      log: silentLog,
    });
    assert.equal(res.merged, true);
    assert.equal(res.branchDeleted, false);
    assert.equal(execCalls.length, 1);
    assert.ok(execCalls[0].includes("--delete-branch"));
  });

  it("带 --delete-branch 合并前即失败时，自动回退为不带 --delete-branch 的 gh pr merge --squash", async () => {
    const execCalls = [];
    const execFileImpl = async (_file, args) => {
      execCalls.push(args);
      if (args.includes("--delete-branch")) {
        return { exitCode: 1, stdout: "", stderr: "cannot delete branch" };
      }
      return { exitCode: 0, stdout: "merged", stderr: "" };
    };
    const fetchImpl = async () => jsonResponse(200, makePr({ number: 22, merged: false, state: "open" }));

    const res = await mergePrWithFallback({
      owner: "supermanzjjhhhh",
      repo: "talking-xiangqian",
      pullNumber: 22,
      headSha: "1111111111111111111111111111111111111111",
      token: "tok",
      fetchImpl,
      execFileImpl,
      log: silentLog,
    });
    assert.equal(res.merged, true);
    assert.equal(res.usedFallback, true);
    assert.equal(execCalls.length, 2);
    assert.ok(execCalls[0].includes("--delete-branch"));
    assert.ok(!execCalls[1].includes("--delete-branch"));
  });
});

describe("串行自动合并与开放 PR 分支同步流程", () => {
  it("单次运行最多合并 1 个最早符合条件的 PR，并在合并后立刻同步其余开放 PR 分支", async () => {
    const prOldDirty = makePr({
      number: 1,
      created_at: "2026-12-28T01:00:00Z",
      mergeable: false,
      mergeable_state: "dirty",
      head: { ref: "feat/1", sha: "sha1", repo: { full_name: "supermanzjjhhhh/talking-xiangqian" } },
    });
    const prReadyA = makePr({
      number: 2,
      created_at: "2026-12-29T01:00:00Z",
      mergeable: true,
      mergeable_state: "clean",
      head: { ref: "feat/2", sha: "sha2", repo: { full_name: "supermanzjjhhhh/talking-xiangqian" } },
    });
    const prReadyB = makePr({
      number: 3,
      created_at: "2026-12-30T01:00:00Z",
      mergeable: true,
      mergeable_state: "has_hooks",
      head: { ref: "feat/3", sha: "sha3", repo: { full_name: "supermanzjjhhhh/talking-xiangqian" } },
    });

    const prByNumber = new Map([
      [1, prOldDirty],
      [2, prReadyA],
      [3, prReadyB],
    ]);

    const mergedNumbers = [];
    const updatedBranchCalls = [];

    const fetchImpl = async (url, init) => {
      if (init.method === "GET" && url.includes("/pulls?")) {
        return jsonResponse(200, [prOldDirty, prReadyA, prReadyB]);
      }
      const prDetailMatch = /\/pulls\/(\d+)$/.exec(url);
      if (init.method === "GET" && prDetailMatch) {
        return jsonResponse(200, prByNumber.get(Number(prDetailMatch[1])));
      }
      if (init.method === "GET" && url.includes("/check-runs")) {
        return jsonResponse(200, { check_runs: makePassingCheckRuns() });
      }
      const updateMatch = /\/pulls\/(\d+)\/update-branch$/.exec(url);
      if (init.method === "PUT" && updateMatch) {
        const num = Number(updateMatch[1]);
        updatedBranchCalls.push(num);
        // 模拟 PR #1 存在合并冲突返回 422，PR #3 正常更新返回 202
        if (num === 1) {
          return jsonResponse(422, { message: "merge conflict between base and head" });
        }
        return jsonResponse(202, { message: "Updating pull request branch." });
      }
      throw new Error(`未预期的请求：${init.method} ${url}`);
    };

    const execFileImpl = async (_file, args) => {
      mergedNumbers.push(Number(args[2]));
      return { exitCode: 0, stdout: "merged", stderr: "" };
    };

    const result = await runAutoMerge({
      owner: "supermanzjjhhhh",
      repo: "talking-xiangqian",
      token: "tok",
      fetchImpl,
      execFileImpl,
      sleepImpl: noopSleep,
      log: silentLog,
    });

    // 只合并最早符合条件的 PR #2，绝不顺带合并 PR #3
    assert.equal(result.mergedPrNumber, 2);
    assert.deepEqual(mergedNumbers, [2]);

    // 合并后立刻同步其余开放 PR（排除已合并的 #2），且遇到 #1 的 422 不报错，继续同步 #3
    assert.deepEqual(updatedBranchCalls, [1, 3]);
    assert.deepEqual(result.syncResult.updated, [3]);
    assert.equal(result.syncResult.skipped.length, 1);
    assert.equal(result.syncResult.skipped[0].number, 1);
    assert.equal(result.syncResult.skipped[0].status, 422);
  });

  it("syncOpenPrs 遇到 422 冲突或非致命异常时优雅跳过且不抛出错误", async () => {
    const prA = makePr({ number: 31, created_at: "2026-12-29T01:00:00Z" });
    const prB = makePr({ number: 32, created_at: "2026-12-30T01:00:00Z" });
    const logs = [];

    const fetchImpl = async (url, init) => {
      if (init.method === "GET" && url.includes("/pulls?")) {
        return jsonResponse(200, [prB, prA]);
      }
      if (init.method === "PUT" && url.endsWith("/pulls/31/update-branch")) {
        return jsonResponse(422, { message: "merge conflict" });
      }
      if (init.method === "PUT" && url.endsWith("/pulls/32/update-branch")) {
        return jsonResponse(202, { message: "Updating pull request branch." });
      }
      throw new Error(`未预期的请求：${init.method} ${url}`);
    };

    const res = await syncOpenPrs({
      owner: "supermanzjjhhhh",
      repo: "talking-xiangqian",
      token: "tok",
      fetchImpl,
      log: (level, message) => logs.push({ level, message }),
    });

    assert.equal(res.total, 2);
    assert.deepEqual(res.updated, [32]);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].number, 31);
    assert.ok(logs.some((entry) => entry.message.includes("PR #31") && entry.message.includes("422")));
  });
});
