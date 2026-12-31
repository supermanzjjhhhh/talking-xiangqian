// GitHub Actions PR 串行自动合并与开放 PR 分支同步脚本
// 仅依赖 Node.js 原生能力与 gh CLI，零外部 npm 依赖，确保可在不安装项目依赖的情况下安全运行。

import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const DEFAULT_API_BASE = "https://api.github.com";

// 与仓库现有 pull_request 工作流中的必选检查名称严格对应：
// - .github/workflows/pr-gate.yml -> PR Validation Suite
// - .github/workflows/e2e-tests.yml -> Playwright E2E (Local Preview)
// - .github/workflows/check-public-assets.yml -> check-public-assets
export const REQUIRED_CHECKS = Object.freeze([
  "PR Validation Suite",
  "Playwright E2E (Local Preview)",
  "check-public-assets",
]);

// 允许执行自动合并的 GitHub mergeable_state 状态集合
export const ALLOWED_MERGEABLE_STATES = Object.freeze(new Set(["clean", "has_hooks"]));

const DEFAULT_MERGEABILITY_MAX_ATTEMPTS = 4;
const DEFAULT_MERGEABILITY_RETRY_DELAY_MS = 3000;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultExecFile(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: "utf8", ...options }, (error, stdout, stderr) => {
      resolve({
        exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        error,
      });
    });
  });
}

function defaultLog(level, message) {
  if (level === "error") {
    console.error(message);
  } else if (level === "warn") {
    console.warn(message);
  } else {
    console.log(message);
  }
}

/**
 * 解析形如 owner/repo 的仓库标识。
 */
export function parseRepository(repository) {
  const value = String(repository ?? "").trim();
  const parts = value.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`无效的仓库标识 GITHUB_REPOSITORY：${JSON.stringify(repository)}`);
  }
  return { owner: parts[0], repo: parts[1], fullName: `${parts[0]}/${parts[1]}` };
}

/**
 * 发起 GitHub REST API 请求。
 */
export async function githubRequest({
  method = "GET",
  path,
  token,
  body,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
}) {
  const url = `${apiBase.replace(/\/$/, "")}${path}`;
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "talking-xiangqian-pr-automation",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetchImpl(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  return {
    ok: response.ok,
    status: response.status,
    data,
    text,
  };
}

/**
 * 判断 PR 是否属于同仓库、非 Draft、处于 open 状态且指向目标基础分支。
 */
export function isEligibleSameRepoPr(pr, repositoryFullName, baseBranch = "main") {
  if (!pr || pr.state !== "open") return false;
  if (pr.draft === true) return false;
  if (pr.base?.ref !== baseBranch) return false;
  const headRepoFullName = pr.head?.repo?.full_name;
  if (!headRepoFullName || headRepoFullName !== repositoryFullName) return false;
  return true;
}

/**
 * 按创建时间从旧到新排序（创建时间相同时按 PR 编号升序）。
 */
export function sortPrsOldestFirst(prs) {
  return [...prs].sort((a, b) => {
    const timeA = Date.parse(a?.created_at ?? "") || 0;
    const timeB = Date.parse(b?.created_at ?? "") || 0;
    if (timeA !== timeB) return timeA - timeB;
    return (a?.number ?? 0) - (b?.number ?? 0);
  });
}

/**
 * 分页列出当前仓库所有符合同仓、非 Draft、open 条件的 PR（按创建时间从旧到新）。
 */
export async function listEligibleOpenPrs({
  owner,
  repo,
  baseBranch = "main",
  token,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
  log = defaultLog,
}) {
  const repositoryFullName = `${owner}/${repo}`;
  const allOpenPrs = [];
  const perPage = 100;

  for (let page = 1; page <= 20; page += 1) {
    const query = new URLSearchParams({
      state: "open",
      base: baseBranch,
      sort: "created",
      direction: "asc",
      per_page: String(perPage),
      page: String(page),
    });
    const res = await githubRequest({
      method: "GET",
      path: `/repos/${owner}/${repo}/pulls?${query.toString()}`,
      token,
      apiBase,
      fetchImpl,
    });
    if (!res.ok || !Array.isArray(res.data)) {
      throw new Error(`获取开放 PR 列表失败（HTTP ${res.status}）：${res.data?.message ?? res.text}`);
    }
    allOpenPrs.push(...res.data);
    if (res.data.length < perPage) break;
  }

  const eligible = [];
  for (const pr of allOpenPrs) {
    if (pr.draft === true) {
      log("info", `跳过 PR #${pr.number}：处于 Draft 状态。`);
      continue;
    }
    if (pr.head?.repo?.full_name !== repositoryFullName) {
      log(
        "info",
        `跳过 PR #${pr.number}：来自外部或不可信仓库（${pr.head?.repo?.full_name ?? "未知"}），严禁自动操作。`,
      );
      continue;
    }
    if (!isEligibleSameRepoPr(pr, repositoryFullName, baseBranch)) {
      log("info", `跳过 PR #${pr.number}：状态或目标分支不符合条件。`);
      continue;
    }
    eligible.push(pr);
  }

  return sortPrsOldestFirst(eligible);
}

/**
 * 拉取单个 PR 详情，并在 GitHub 异步计算 mergeable 期间短暂重试。
 */
export async function getPrWithMergeability({
  owner,
  repo,
  pullNumber,
  token,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
  maxAttempts = DEFAULT_MERGEABILITY_MAX_ATTEMPTS,
  retryDelayMs = DEFAULT_MERGEABILITY_RETRY_DELAY_MS,
  sleepImpl = defaultSleep,
  log = defaultLog,
}) {
  let latestPr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await githubRequest({
      method: "GET",
      path: `/repos/${owner}/${repo}/pulls/${pullNumber}`,
      token,
      apiBase,
      fetchImpl,
    });
    if (!res.ok || !res.data) {
      throw new Error(`获取 PR #${pullNumber} 详情失败（HTTP ${res.status}）：${res.data?.message ?? res.text}`);
    }
    latestPr = res.data;

    const isComputing = latestPr.mergeable === null || latestPr.mergeable_state === "unknown";
    if (!isComputing) {
      return latestPr;
    }

    if (attempt < maxAttempts) {
      log(
        "info",
        `PR #${pullNumber} 的可合并状态正在计算中（mergeable=${String(latestPr.mergeable)}，mergeable_state=${String(latestPr.mergeable_state)}），等待后重试（第 ${attempt}/${maxAttempts} 次）...`,
      );
      await sleepImpl(retryDelayMs);
    }
  }

  return latestPr;
}

/**
 * 分页获取指定提交 SHA 的全部 Check Runs。
 */
export async function listCommitCheckRuns({
  owner,
  repo,
  sha,
  token,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
}) {
  const allRuns = [];
  const perPage = 100;

  for (let page = 1; page <= 20; page += 1) {
    const query = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
    });
    const res = await githubRequest({
      method: "GET",
      path: `/repos/${owner}/${repo}/commits/${sha}/check-runs?${query.toString()}`,
      token,
      apiBase,
      fetchImpl,
    });
    if (!res.ok || !Array.isArray(res.data?.check_runs)) {
      throw new Error(`获取提交 ${sha} 的 Check Runs 失败（HTTP ${res.status}）：${res.data?.message ?? res.text}`);
    }
    allRuns.push(...res.data.check_runs);
    if (res.data.check_runs.length < perPage) break;
  }

  return allRuns;
}

function getCheckRunTimestamp(run) {
  return Date.parse(run?.completed_at ?? run?.started_at ?? "") || 0;
}

/**
 * 校验最新 head.sha 对应的所有必选检查是否全部完成且结果为 success。
 * 当同名检查存在多次重跑记录时，以最新一条记录为准。
 */
export function evaluateRequiredChecks(checkRuns, requiredChecks = REQUIRED_CHECKS) {
  const latestByName = new Map();

  for (const run of checkRuns) {
    if (!run?.name) continue;
    const prev = latestByName.get(run.name);
    if (!prev) {
      latestByName.set(run.name, run);
      continue;
    }
    const prevTs = getCheckRunTimestamp(prev);
    const currTs = getCheckRunTimestamp(run);
    if (currTs > prevTs || (currTs === prevTs && (run.id ?? 0) > (prev.id ?? 0))) {
      latestByName.set(run.name, run);
    }
  }

  const passed = [];
  const missing = [];
  const pending = [];
  const failed = [];

  for (const checkName of requiredChecks) {
    const latest = latestByName.get(checkName);
    if (!latest) {
      missing.push(checkName);
    } else if (latest.status !== "completed") {
      pending.push(`${checkName}（状态：${latest.status}）`);
    } else if (latest.conclusion !== "success") {
      failed.push(`${checkName}（结论：${latest.conclusion ?? "unknown"}）`);
    } else {
      passed.push(checkName);
    }
  }

  return {
    allPassed: missing.length === 0 && pending.length === 0 && failed.length === 0,
    passed,
    missing,
    pending,
    failed,
  };
}

/**
 * 使用 gh pr merge 执行 squash 合并，并对 --delete-branch 失败提供安全兜底。
 * 注意：在系统临时目录中执行 gh 命令并显式传入 --repo，避免 gh 依赖本地 git 凭据操作分支。
 */
export async function mergePrWithFallback({
  owner,
  repo,
  pullNumber,
  headSha,
  token,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
  execFileImpl = defaultExecFile,
  log = defaultLog,
}) {
  const repoFullName = `${owner}/${repo}`;
  const env = {
    ...process.env,
    GH_TOKEN: token,
    GITHUB_TOKEN: token,
  };
  const baseArgs = [
    "pr",
    "merge",
    String(pullNumber),
    "--repo",
    repoFullName,
    "--squash",
  ];
  if (headSha) {
    baseArgs.push("--match-head-commit", headSha);
  }

  log("info", `开始合并 PR #${pullNumber}：执行 gh pr merge ${pullNumber} --squash --delete-branch...`);
  const primaryResult = await execFileImpl("gh", [...baseArgs, "--delete-branch"], {
    cwd: tmpdir(),
    env,
  });

  if (primaryResult.exitCode === 0) {
    log("info", `PR #${pullNumber} 已通过 squash 成功合并并删除源分支。`);
    return { merged: true, branchDeleted: true, usedFallback: false };
  }

  const primaryErrMsg = (primaryResult.stderr || primaryResult.stdout || primaryResult.error?.message || "").trim();
  log(
    "warn",
    `带 --delete-branch 合并 PR #${pullNumber} 返回非零退出码（${primaryResult.exitCode}）：${primaryErrMsg || "无详细输出"}，正在复核 PR 实际合并状态...`,
  );

  // 先复核 PR 是否实际已合并（例如合并成功但仅删分支因权限/仓库自动删分支设置失败）
  const verifyRes = await githubRequest({
    method: "GET",
    path: `/repos/${owner}/${repo}/pulls/${pullNumber}`,
    token,
    apiBase,
    fetchImpl,
  });

  if (verifyRes.ok && verifyRes.data?.merged === true) {
    log(
      "warn",
      `复核确认 PR #${pullNumber} 已成功合并，仅源分支删除步骤报错（已忽略删分支报错，不误判合并失败）。`,
    );
    return { merged: true, branchDeleted: false, usedFallback: false };
  }

  // 若确实尚未合并，回退为不带 --delete-branch 的 gh pr merge --squash
  log("warn", `PR #${pullNumber} 尚未合并，正在回退执行 gh pr merge ${pullNumber} --squash（不删除分支）...`);
  const fallbackResult = await execFileImpl("gh", baseArgs, {
    cwd: tmpdir(),
    env,
  });

  if (fallbackResult.exitCode === 0) {
    log("info", `PR #${pullNumber} 已通过回退命令（不含 --delete-branch）成功 squash 合并。`);
    return { merged: true, branchDeleted: false, usedFallback: true };
  }

  // 最后再复核一次，防止极端竞态下实际已合并
  const verifyFallbackRes = await githubRequest({
    method: "GET",
    path: `/repos/${owner}/${repo}/pulls/${pullNumber}`,
    token,
    apiBase,
    fetchImpl,
  });
  if (verifyFallbackRes.ok && verifyFallbackRes.data?.merged === true) {
    log("warn", `复核确认 PR #${pullNumber} 已成功合并。`);
    return { merged: true, branchDeleted: false, usedFallback: true };
  }

  const fallbackErrMsg = (fallbackResult.stderr || fallbackResult.stdout || fallbackResult.error?.message || "").trim();
  log("error", `回退合并 PR #${pullNumber} 仍失败（退出码 ${fallbackResult.exitCode}）：${fallbackErrMsg || "无详细输出"}`);
  return {
    merged: false,
    branchDeleted: false,
    usedFallback: true,
    error: fallbackErrMsg || primaryErrMsg,
  };
}

/**
 * 同步所有开放、非 Draft、同仓库 PR 分支，依次合入最新 main。
 * 遇到 422（合并冲突、分支已最新、HEAD 已变化等）或其他非致命冲突时优雅记录中文日志并跳过，不中断工作流。
 */
export async function syncOpenPrs({
  owner,
  repo,
  baseBranch = "main",
  token,
  excludePrNumbers = [],
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
  log = defaultLog,
}) {
  const excluded = new Set(excludePrNumbers);
  log("info", `开始同步仓库 ${owner}/${repo} 指向 ${baseBranch} 的开放 PR 分支...`);

  const eligiblePrs = await listEligibleOpenPrs({
    owner,
    repo,
    baseBranch,
    token,
    apiBase,
    fetchImpl,
    log,
  });

  const targetPrs = eligiblePrs.filter((pr) => !excluded.has(pr.number));
  if (targetPrs.length === 0) {
    log("info", "当前没有需要同步的同仓库非 Draft 开放 PR。");
    return { total: 0, updated: [], skipped: [] };
  }

  log("info", `共找到 ${targetPrs.length} 个符合条件的开放 PR，按创建时间从旧到新依次同步...`);

  const updated = [];
  const skipped = [];

  for (const pr of targetPrs) {
    const body = pr.head?.sha ? { expected_head_sha: pr.head.sha } : {};
    try {
      const res = await githubRequest({
        method: "PUT",
        path: `/repos/${owner}/${repo}/pulls/${pr.number}/update-branch`,
        token,
        body,
        apiBase,
        fetchImpl,
      });

      if (res.ok) {
        log("info", `PR #${pr.number}（分支 ${pr.head?.ref ?? "未知"}）已成功触发合入最新 ${baseBranch}（HTTP ${res.status}）。`);
        updated.push(pr.number);
      } else if (res.status === 422) {
        const detail = res.data?.message ?? res.text ?? "存在合并冲突或分支已是最新";
        log(
          "warn",
          `跳过 PR #${pr.number}（HTTP 422，可能存在合并冲突、分支已是最新或提交已变更）：${detail}。留待后续处理，不中断工作流。`,
        );
        skipped.push({ number: pr.number, status: res.status, reason: detail });
      } else {
        const detail = res.data?.message ?? res.text ?? "未知非致命错误";
        log(
          "warn",
          `跳过 PR #${pr.number}（HTTP ${res.status}，非致命同步异常）：${detail}。不中断工作流，继续处理其余 PR。`,
        );
        skipped.push({ number: pr.number, status: res.status, reason: detail });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log("warn", `同步 PR #${pr.number} 时发生异常（已跳过，不中断工作流）：${detail}`);
      skipped.push({ number: pr.number, status: 0, reason: detail });
    }
  }

  log(
    "info",
    `开放 PR 分支同步完成：共检查 ${targetPrs.length} 个，成功触发更新 ${updated.length} 个，跳过 ${skipped.length} 个。`,
  );
  return { total: targetPrs.length, updated, skipped };
}

/**
 * 串行自动合并主流程：
 * 1. 按创建时间从旧到新检查所有同仓库非 Draft 开放 PR；
 * 2. 验证 mergeable、mergeable_state 及全部必选检查均为 success；
 * 3. 每次运行最多合并 1 个符合条件的 PR，合并成功后立即顺带同步其余开放 PR 分支。
 */
export async function runAutoMerge({
  owner,
  repo,
  baseBranch = "main",
  token,
  requiredChecks = REQUIRED_CHECKS,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = globalThis.fetch,
  execFileImpl = defaultExecFile,
  maxMergeabilityAttempts = DEFAULT_MERGEABILITY_MAX_ATTEMPTS,
  mergeabilityRetryDelayMs = DEFAULT_MERGEABILITY_RETRY_DELAY_MS,
  sleepImpl = defaultSleep,
  log = defaultLog,
}) {
  const repositoryFullName = `${owner}/${repo}`;
  log("info", `开始执行串行自动合并检查（仓库：${repositoryFullName}，目标分支：${baseBranch}）...`);

  const candidates = await listEligibleOpenPrs({
    owner,
    repo,
    baseBranch,
    token,
    apiBase,
    fetchImpl,
    log,
  });

  if (candidates.length === 0) {
    log("info", "当前没有符合同仓库、非 Draft 条件的开放 PR，本轮自动合并结束。");
    return { mergedPrNumber: null, syncResult: null };
  }

  log("info", `共找到 ${candidates.length} 个候选 PR，将按创建时间从旧到新逐一评估，本轮最多合并 1 个 PR。`);

  for (const candidate of candidates) {
    const pr = await getPrWithMergeability({
      owner,
      repo,
      pullNumber: candidate.number,
      token,
      apiBase,
      fetchImpl,
      maxAttempts: maxMergeabilityAttempts,
      retryDelayMs: mergeabilityRetryDelayMs,
      sleepImpl,
      log,
    });

    if (!isEligibleSameRepoPr(pr, repositoryFullName, baseBranch)) {
      log("info", `跳过 PR #${pr.number}：最新状态已不满足 open、非 Draft、同仓库分支条件。`);
      continue;
    }

    if (pr.mergeable !== true || !ALLOWED_MERGEABLE_STATES.has(pr.mergeable_state)) {
      log(
        "info",
        `跳过 PR #${pr.number}：当前不可直接合并（mergeable=${String(pr.mergeable)}，mergeable_state=${String(pr.mergeable_state)}）。`,
      );
      continue;
    }

    const headSha = pr.head?.sha;
    if (!headSha) {
      log("warn", `跳过 PR #${pr.number}：缺少有效的 head.sha。`);
      continue;
    }

    const checkRuns = await listCommitCheckRuns({
      owner,
      repo,
      sha: headSha,
      token,
      apiBase,
      fetchImpl,
    });
    const checkSummary = evaluateRequiredChecks(checkRuns, requiredChecks);

    if (!checkSummary.allPassed) {
      const reasons = [];
      if (checkSummary.missing.length > 0) reasons.push(`缺失：${checkSummary.missing.join("、")}`);
      if (checkSummary.pending.length > 0) reasons.push(`运行中：${checkSummary.pending.join("、")}`);
      if (checkSummary.failed.length > 0) reasons.push(`未通过：${checkSummary.failed.join("、")}`);
      log("info", `跳过 PR #${pr.number}（提交 ${headSha.slice(0, 7)}）：必选检查未全部通过（${reasons.join("；")}）。`);
      continue;
    }

    log(
      "info",
      `PR #${pr.number}（提交 ${headSha.slice(0, 7)}）满足所有合并条件（mergeable_state=${pr.mergeable_state}，必选检查全部通过：${checkSummary.passed.join("、")}），准备执行自动合并。`,
    );

    const mergeResult = await mergePrWithFallback({
      owner,
      repo,
      pullNumber: pr.number,
      headSha,
      token,
      apiBase,
      fetchImpl,
      execFileImpl,
      log,
    });

    if (mergeResult.merged) {
      log("info", `本轮已成功合并 PR #${pr.number}（单次运行最多合并 1 个 PR），随即触发其余开放 PR 分支同步...`);
      // 使用默认 GITHUB_TOKEN 合并 PR 不会触发 on: push 工作流，因此在此直接顺带同步其余开放 PR 分支
      const syncResult = await syncOpenPrs({
        owner,
        repo,
        baseBranch,
        token,
        excludePrNumbers: [pr.number],
        apiBase,
        fetchImpl,
        log,
      });
      return { mergedPrNumber: pr.number, syncResult };
    }

    log("warn", `PR #${pr.number} 合并未成功，继续检查队列中的下一个候选 PR。`);
  }

  log("info", "本轮检查完成，暂未发现满足全部条件的待合并 PR。");
  return { mergedPrNumber: null, syncResult: null };
}

async function main() {
  const command = process.argv[2];
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  const baseBranch = process.env.BASE_BRANCH || "main";

  if (!token) {
    throw new Error("缺少环境变量 GITHUB_TOKEN，无法调用 GitHub API。");
  }
  const { owner, repo } = parseRepository(repository);

  if (command === "auto-merge") {
    await runAutoMerge({ owner, repo, baseBranch, token });
  } else if (command === "sync-open-prs") {
    await syncOpenPrs({ owner, repo, baseBranch, token });
  } else {
    throw new Error("用法：node .github/scripts/pr-automation.mjs <auto-merge | sync-open-prs>");
  }
}

const isDirectExecution =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error) => {
    console.error(`执行失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
