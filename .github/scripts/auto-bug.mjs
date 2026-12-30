import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const AUTO_BUG_LABEL = "auto-bug";
export const AUTO_BUG_LABEL_COLOR = "d73a4a";
export const AUTO_BUG_LABEL_DESCRIPTION = "Automated bug report from CI failures";
const MAX_EXCERPT_CHARS = 4000;
const MAX_TITLE_CHARS = 120;
const DEFAULT_API_BASE = "https://api.github.com";

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_ESCAPE_RE, "");
}

export function normalizeErrorText(rawText) {
  let text = stripAnsi(rawText).replace(/\r\n/g, "\n");

  // Strip ISO-8601 timestamps and common date/time stamps.
  text = text.replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "<ts>");
  text = text.replace(/\bStart at\s+\d{1,2}:\d{2}:\d{2}\b/gi, "Start at <time>");
  text = text.replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<time>");

  // Strip GitHub Actions run URLs and run IDs.
  text = text.replace(/https?:\/\/github\.com\/[^\s/]+\/[^\s/]+\/actions\/runs\/\d+(?:\/job\/\d+)?/g, "<run-url>");
  text = text.replace(/\b(run[_-]?id|GITHUB_RUN_ID)\s*[:=]\s*\d+/gi, "$1=<id>");

  // Strip UUIDs and request IDs.
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>");

  // Strip 40-char Git commit SHAs.
  text = text.replace(/\b[0-9a-f]{40}\b/gi, "<sha>");

  // Strip runner/workspace/temp absolute paths.
  text = text.replace(/\/home\/runner\/work\/[^/\s]+\/[^/\s]+\//g, "<repo>/");
  text = text.replace(/\/Users\/[^/\s]+\/[^\s:)]*?\//g, "<path>/");
  text = text.replace(/\/(?:app|workspace)\/[^/\s]+\//g, "<repo>/");
  text = text.replace(/\/tmp\/[^\s:)]+/g, "<tmp>");

  // Strip Vite asset content hashes (e.g. index-DztK2w7V.js -> index-<hash>.js).
  text = text.replace(/([a-zA-Z0-9_]+)-[A-Za-z0-9_-]{6,12}(\.(?:js|css|mjs|cjs|map))\b/g, "$1-<hash>$2");

  // Strip durations, latencies, and timing summaries.
  text = text.replace(/\bDuration\s+[\d.]+m?s(?:\s*\([^)]*\))?/gi, "Duration <dur>");
  text = text.replace(/\b(?:built in|in)\s+[\d.]+m?s\b/gi, "in <dur>");
  text = text.replace(/\b(?:latencyMs|totalMs|durationMs)["']?\s*[:=]\s*\d+(?:\.\d+)?/gi, "durationMs:<dur>");
  text = text.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/g, "<dur>");

  // Normalize line numbers in stack traces (keep file paths, strip volatile column/line jitter in node_modules).
  text = text.replace(/(node_modules\/[^\s:)]+):\d+:\d+/g, "$1:<line>:<col>");

  const lines = text
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0 && !/^Duration <dur>$/.test(line) && !/^Start at <time>$/.test(line));

  return lines.join("\n").slice(0, 2000);
}

export function extractFailureSummary(stepName, rawLog) {
  const clean = stripAnsi(rawLog).replace(/\r\n/g, "\n").trim();
  const lines = clean.split("\n");

  const failingTests = [];
  const errorLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Vitest: "FAIL  tests/foo.test.ts > Suite > case name"
    const vitestFail = /^FAIL\s+(.+)$/.exec(trimmed);
    if (vitestFail) {
      failingTests.push(vitestFail[1].trim());
      errorLines.push(trimmed);
      continue;
    }

    // Vitest / node:test / Playwright failure markers: "× test name", "✖ test name", "✘  1 [chromium] › ..."
    const crossFail = /^[×✖✘]\s+(?:\d+\s+)?(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?$/.exec(trimmed);
    if (crossFail) {
      failingTests.push(crossFail[1].trim());
      errorLines.push(trimmed);
      continue;
    }

    // Playwright numbered failure header: "1) [chromium] › tests/e2e/foo.spec.ts:10:3 › Suite › case"
    const pwFail = /^\d+\)\s+(\[[^\]]+\]\s+›\s+.+)$/.exec(trimmed);
    if (pwFail) {
      failingTests.push(pwFail[1].trim());
      errorLines.push(trimmed);
      continue;
    }

    const tapFail = /^not ok\s+\d+\s*-\s*(.+)$/.exec(trimmed);
    if (tapFail) {
      failingTests.push(tapFail[1].trim());
      errorLines.push(trimmed);
      continue;
    }

    // TypeScript compiler errors: "src/foo.ts(10,5): error TS2345: ..."
    if (/:\s*error\s+TS\d+:/i.test(trimmed) || /\(\d+,\d+\):\s*error\s+TS\d+:/i.test(trimmed)) {
      errorLines.push(trimmed);
      continue;
    }

    // Common JS/Vitest/Node/Build error lines.
    if (
      /^(?:AssertionError|Error|TypeError|ReferenceError|SyntaxError|RangeError|ERR_[A-Z0-9_]+|npm error|ERROR:|Expected\b|Received\b|-\s+Expected|\+\s+Received|FAIL\b)/i.test(
        trimmed,
      )
    ) {
      errorLines.push(trimmed);
    }
  }

  const uniqueTests = [...new Set(failingTests)];
  const primaryTest = uniqueTests[0];
  const targetName = primaryTest ? `${stepName}: ${primaryTest}` : stepName;

  const signatureSource =
    errorLines.length > 0
      ? errorLines.slice(0, 25).join("\n")
      : lines
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-25)
          .join("\n");

  const normalizedError = normalizeErrorText(signatureSource) || `step ${stepName} failed with empty output`;
  const excerpt = buildLogExcerpt(clean);

  return {
    stepName,
    targetName,
    failingTests: uniqueTests,
    normalizedError,
    excerpt,
  };
}

export function buildLogExcerpt(cleanLog, maxChars = MAX_EXCERPT_CHARS) {
  const trimmed = String(cleanLog ?? "").trim();
  if (!trimmed) return "(no output captured)";
  if (trimmed.length <= maxChars) return trimmed;
  const tail = trimmed.slice(-maxChars);
  const firstNewline = tail.indexOf("\n");
  const sliced = firstNewline >= 0 && firstNewline < 200 ? tail.slice(firstNewline + 1) : tail;
  return `... (truncated, showing last ${sliced.length} chars)\n${sliced}`;
}

export function computeFingerprint({ jobName, targetName, normalizedError }) {
  const payload = `${String(jobName ?? "").trim()}\n${String(targetName ?? "").trim()}\n${String(normalizedError ?? "").trim()}`;
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

export function fingerprintMarker(fingerprint) {
  return `<!-- auto-bug-fingerprint:${fingerprint} -->`;
}

export function runMarker(runId) {
  return `<!-- auto-bug-run:${runId} -->`;
}

function sanitizeFence(text) {
  return String(text ?? "").replace(/````/g, "` ` ` `");
}

export function buildIssueTitle({ jobName, targetName }) {
  const raw = `[auto-bug] ${jobName} / ${targetName}`.replace(/\s+/g, " ").trim();
  if (raw.length <= MAX_TITLE_CHARS) return raw;
  return `${raw.slice(0, MAX_TITLE_CHARS - 3)}...`;
}

export function buildIssueBody({
  fingerprint,
  jobName,
  targetName,
  stepName,
  runUrl,
  runId,
  commitSha,
  refName,
  eventName,
  excerpt,
}) {
  return [
    fingerprintMarker(fingerprint),
    runMarker(runId),
    `## Automated CI Failure Report`,
    "",
    `- **Job**: \`${jobName}\``,
    `- **Step / Failing Target**: \`${targetName}\``,
    `- **Step**: \`${stepName}\``,
    `- **Error Fingerprint**: \`${fingerprint}\``,
    `- **Workflow Run**: ${runUrl}`,
    `- **Commit**: \`${commitSha}\``,
    `- **Branch / Ref**: \`${refName}\``,
    `- **Trigger**: \`${eventName}\``,
    "",
    "### Failure Log Excerpt",
    "",
    "````text",
    sanitizeFence(excerpt),
    "````",
    "",
    "_This issue was automatically created by the CI Auto-Bug workflow. Subsequent identical failures while this issue remains open will be appended as comments._",
  ].join("\n");
}

export function buildCommentBody({
  fingerprint,
  jobName,
  targetName,
  runUrl,
  runId,
  commitSha,
  refName,
  eventName,
  excerpt,
}) {
  return [
    runMarker(runId),
    `### CI Failure Recurrence`,
    "",
    `- **Job**: \`${jobName}\``,
    `- **Step / Failing Target**: \`${targetName}\``,
    `- **Error Fingerprint**: \`${fingerprint}\``,
    `- **Workflow Run**: ${runUrl}`,
    `- **Commit**: \`${commitSha}\``,
    `- **Branch / Ref**: \`${refName}\``,
    `- **Trigger**: \`${eventName}\``,
    "",
    "<details>",
    "<summary>Failure Log Excerpt</summary>",
    "",
    "````text",
    sanitizeFence(excerpt),
    "````",
    "",
    "</details>",
  ].join("\n");
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
    "User-Agent": "talking-xiangqian-auto-bug",
  };
}

async function githubRequest(url, { method = "GET", token, body, fetchImpl = fetch }) {
  const response = await fetchImpl(url, {
    method,
    headers: githubHeaders(token),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
  }
  return { ok: response.ok, status: response.status, data: json };
}

export async function ensureAutoBugLabel({
  owner,
  repo,
  token,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = fetch,
}) {
  const labelUrl = `${apiBase}/repos/${owner}/${repo}/labels/${encodeURIComponent(AUTO_BUG_LABEL)}`;
  const existing = await githubRequest(labelUrl, { token, fetchImpl });
  if (existing.ok) return { created: false, existed: true };
  if (existing.status !== 404) {
    throw new Error(`Failed to check label '${AUTO_BUG_LABEL}': HTTP ${existing.status}`);
  }

  const createUrl = `${apiBase}/repos/${owner}/${repo}/labels`;
  const created = await githubRequest(createUrl, {
    method: "POST",
    token,
    fetchImpl,
    body: {
      name: AUTO_BUG_LABEL,
      color: AUTO_BUG_LABEL_COLOR,
      description: AUTO_BUG_LABEL_DESCRIPTION,
    },
  });

  if (created.ok || created.status === 422) {
    return { created: created.ok, existed: created.status === 422 };
  }
  throw new Error(`Failed to create label '${AUTO_BUG_LABEL}': HTTP ${created.status}`);
}

export async function findMatchingOpenIssue({
  owner,
  repo,
  token,
  fingerprint,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = fetch,
}) {
  const marker = fingerprintMarker(fingerprint);
  for (let page = 1; page <= 10; page += 1) {
    const url = `${apiBase}/repos/${owner}/${repo}/issues?state=open&labels=${encodeURIComponent(AUTO_BUG_LABEL)}&per_page=100&page=${page}`;
    const res = await githubRequest(url, { token, fetchImpl });
    if (!res.ok) {
      throw new Error(`Failed to list open '${AUTO_BUG_LABEL}' issues: HTTP ${res.status}`);
    }
    const items = Array.isArray(res.data) ? res.data : [];
    for (const item of items) {
      if (item.pull_request) continue;
      if (typeof item.body === "string" && item.body.includes(marker)) {
        return item;
      }
    }
    if (items.length < 100) break;
  }
  return null;
}

async function hasCommentForRun({
  owner,
  repo,
  token,
  issueNumber,
  runId,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = fetch,
}) {
  if (!runId) return false;
  const marker = runMarker(runId);
  const url = `${apiBase}/repos/${owner}/${repo}/issues/${issueNumber}/comments?per_page=30&direction=desc`;
  const res = await githubRequest(url, { token, fetchImpl });
  if (!res.ok || !Array.isArray(res.data)) return false;
  return res.data.some((comment) => typeof comment.body === "string" && comment.body.includes(marker));
}

export async function reportFailure({
  owner,
  repo,
  token,
  jobName,
  stepName,
  rawLog,
  runUrl,
  runId,
  commitSha,
  refName,
  eventName,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = fetch,
}) {
  const summary = extractFailureSummary(stepName, rawLog);
  const fingerprint = computeFingerprint({
    jobName,
    targetName: summary.targetName,
    normalizedError: summary.normalizedError,
  });

  await ensureAutoBugLabel({ owner, repo, token, apiBase, fetchImpl });
  const existingIssue = await findMatchingOpenIssue({
    owner,
    repo,
    token,
    fingerprint,
    apiBase,
    fetchImpl,
  });

  if (existingIssue) {
    const alreadyRecorded =
      (typeof existingIssue.body === "string" && existingIssue.body.includes(runMarker(runId))) ||
      (await hasCommentForRun({
        owner,
        repo,
        token,
        issueNumber: existingIssue.number,
        runId,
        apiBase,
        fetchImpl,
      }));

    if (alreadyRecorded) {
      return {
        action: "skipped",
        issueNumber: existingIssue.number,
        issueUrl: existingIssue.html_url,
        fingerprint,
        targetName: summary.targetName,
      };
    }

    const commentUrl = `${apiBase}/repos/${owner}/${repo}/issues/${existingIssue.number}/comments`;
    const commentRes = await githubRequest(commentUrl, {
      method: "POST",
      token,
      fetchImpl,
      body: {
        body: buildCommentBody({
          fingerprint,
          jobName,
          targetName: summary.targetName,
          runUrl,
          runId,
          commitSha,
          refName,
          eventName,
          excerpt: summary.excerpt,
        }),
      },
    });
    if (!commentRes.ok) {
      throw new Error(`Failed to comment on issue #${existingIssue.number}: HTTP ${commentRes.status}`);
    }
    return {
      action: "commented",
      issueNumber: existingIssue.number,
      issueUrl: existingIssue.html_url,
      fingerprint,
      targetName: summary.targetName,
    };
  }

  const createUrl = `${apiBase}/repos/${owner}/${repo}/issues`;
  const createRes = await githubRequest(createUrl, {
    method: "POST",
    token,
    fetchImpl,
    body: {
      title: buildIssueTitle({ jobName, targetName: summary.targetName }),
      labels: [AUTO_BUG_LABEL],
      body: buildIssueBody({
        fingerprint,
        jobName,
        targetName: summary.targetName,
        stepName,
        runUrl,
        runId,
        commitSha,
        refName,
        eventName,
        excerpt: summary.excerpt,
      }),
    },
  });
  if (!createRes.ok) {
    throw new Error(`Failed to create auto-bug issue: HTTP ${createRes.status}`);
  }
  return {
    action: "created",
    issueNumber: createRes.data?.number,
    issueUrl: createRes.data?.html_url,
    fingerprint,
    targetName: summary.targetName,
  };
}

function parseFailureArgs(argv) {
  const failures = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--failure" && i + 1 < argv.length) {
      const entry = argv[i + 1];
      i += 1;
      const eq = entry.indexOf("=");
      if (eq <= 0) {
        throw new Error(`Invalid --failure argument (expected stepName=logPath): ${entry}`);
      }
      failures.push({
        stepName: entry.slice(0, eq),
        logPath: entry.slice(eq + 1),
      });
    }
  }
  return failures;
}

async function main() {
  const failures = parseFailureArgs(process.argv.slice(2));
  if (failures.length === 0) {
    console.log("No failed steps supplied; skipping auto-bug reporting.");
    return;
  }

  const token = process.env.GITHUB_TOKEN?.trim();
  const repository = process.env.GITHUB_REPOSITORY?.trim();
  if (!token || !repository || !repository.includes("/")) {
    throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY (owner/repo) are required.");
  }

  const [owner, repo] = repository.split("/", 2);
  const serverUrl = (process.env.GITHUB_SERVER_URL || "https://github.com").replace(/\/$/, "");
  const runId = process.env.GITHUB_RUN_ID || "unknown";
  const runUrl = `${serverUrl}/${owner}/${repo}/actions/runs/${runId}`;
  const commitSha = process.env.GITHUB_SHA || "unknown";
  const refName = process.env.GITHUB_REF_NAME || process.env.GITHUB_REF || "unknown";
  const eventName = process.env.GITHUB_EVENT_NAME || "unknown";
  const jobName = process.env.AUTO_BUG_JOB_NAME || process.env.GITHUB_JOB || "ci";

  const seenFingerprints = new Set();
  for (const { stepName, logPath } of failures) {
    const rawLog = existsSync(logPath)
      ? readFileSync(logPath, "utf8")
      : `Step '${stepName}' failed (log file not found at ${logPath}).`;

    const summary = extractFailureSummary(stepName, rawLog);
    const fingerprint = computeFingerprint({
      jobName,
      targetName: summary.targetName,
      normalizedError: summary.normalizedError,
    });
    if (seenFingerprints.has(fingerprint)) continue;
    seenFingerprints.add(fingerprint);

    const result = await reportFailure({
      owner,
      repo,
      token,
      jobName,
      stepName,
      rawLog,
      runUrl,
      runId,
      commitSha,
      refName,
      eventName,
    });
    console.log(
      `[auto-bug] ${result.action} issue #${result.issueNumber ?? "?"} (fingerprint=${result.fingerprint}, target=${result.targetName}) ${result.issueUrl ?? ""}`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[auto-bug] Failed to report CI failure: ${error.message}`);
    process.exitCode = 1;
  });
}
