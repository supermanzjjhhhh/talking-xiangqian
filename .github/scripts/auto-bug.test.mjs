import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTO_BUG_LABEL,
  buildIssueTitle,
  computeFingerprint,
  ensureAutoBugLabel,
  extractFailureSummary,
  findMatchingOpenIssue,
  fingerprintMarker,
  normalizeErrorText,
  reportFailure,
  runMarker,
  stripAnsi,
} from "./auto-bug.mjs";

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return data === undefined ? "" : JSON.stringify(data);
    },
  };
}

describe("auto-bug normalization and fingerprinting", () => {
  it("strips ANSI escape codes and volatile timestamps, UUIDs, paths, hashes, and durations", () => {
    const logA = [
      "\u001b[31mFAIL\u001b[0m  tests/worker.test.ts > Worker API > handles /api/chat",
      '{"ts":"2026-12-30T12:19:57.652Z","requestId":"ba9b5bc6-1a46-4da8-b112-ed7fe287b2df","latencyMs":42}',
      "AssertionError: expected 500 to be 200 at /home/runner/work/talking-xiangqian/talking-xiangqian/tests/worker.test.ts",
      "dist/assets/index-DztK2w7V.js built in 2.69s",
      "Duration 1.56s (transform 707ms, setup 0ms)",
    ].join("\n");

    const logB = [
      "FAIL  tests/worker.test.ts > Worker API > handles /api/chat",
      '{"ts":"2027-01-05T03:04:05.123Z","requestId":"11111111-2222-3333-4444-555555555555","latencyMs":999}',
      "AssertionError: expected 500 to be 200 at /app/talking-xiangqian/tests/worker.test.ts",
      "dist/assets/index-AbC98765.js built in 9.12s",
      "Duration 4.21s (transform 999ms, setup 12ms)",
    ].join("\n");

    assert.equal(stripAnsi("\u001b[31mFAIL\u001b[0m"), "FAIL");
    assert.equal(normalizeErrorText(logA), normalizeErrorText(logB));

    const summaryA = extractFailureSummary("test", logA);
    const summaryB = extractFailureSummary("test", logB);
    assert.equal(summaryA.targetName, "test: tests/worker.test.ts > Worker API > handles /api/chat");

    const fpA = computeFingerprint({
      jobName: "verify",
      targetName: summaryA.targetName,
      normalizedError: summaryA.normalizedError,
    });
    const fpB = computeFingerprint({
      jobName: "verify",
      targetName: summaryB.targetName,
      normalizedError: summaryB.normalizedError,
    });
    assert.equal(fpA.length, 16);
    assert.equal(fpA, fpB);
  });

  it("produces distinct fingerprints for different errors or failing test cases", () => {
    const summary1 = extractFailureSummary("typecheck", "src/main.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.");
    const summary2 = extractFailureSummary("typecheck", "src/main.ts(12,5): error TS2345: Argument of type 'null' is not assignable.");

    const fp1 = computeFingerprint({ jobName: "verify", targetName: summary1.targetName, normalizedError: summary1.normalizedError });
    const fp2 = computeFingerprint({ jobName: "verify", targetName: summary2.targetName, normalizedError: summary2.normalizedError });
    assert.notEqual(fp1, fp2);
  });

  it("extracts node --test failing test names and truncates long issue titles", () => {
    const log = [
      "✖ refuses private model files in public tree (12.4ms)",
      "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
      "1 !== 0",
    ].join("\n");

    const summary = extractFailureSummary("test", log);
    assert.equal(summary.targetName, "test: refuses private model files in public tree");

    const longTitle = buildIssueTitle({
      jobName: "ci-auto-bug",
      targetName: "a".repeat(200),
    });
    assert.equal(longTitle.length, 120);
    assert.ok(longTitle.endsWith("..."));
  });

  it("extracts Playwright list-reporter failing test names for e2e step", () => {
    const log = [
      "  ✘  1 [chromium] › tests/e2e/p0-public-security.spec.ts:5:3 › P0 Public First Paint › first paint renders 2D sprite (1.4s)",
      "  1) [chromium] › tests/e2e/p0-public-security.spec.ts:5:3 › P0 Public First Paint › first paint renders 2D sprite",
      "    Error: expect(locator).toBeVisible() failed",
    ].join("\n");

    const summary = extractFailureSummary("e2e", log);
    assert.equal(
      summary.targetName,
      "e2e: [chromium] › tests/e2e/p0-public-security.spec.ts:5:3 › P0 Public First Paint › first paint renders 2D sprite",
    );
  });
});

describe("auto-bug GitHub API label and issue deduplication", () => {
  it("creates auto-bug label when missing (404) and handles existing (200) or race (422)", async () => {
    const calls = [];
    const fetch404Then201 = async (url, init) => {
      calls.push({ method: init.method, url });
      if (init.method === "GET") return jsonResponse(404, { message: "Not Found" });
      return jsonResponse(201, { name: AUTO_BUG_LABEL });
    };

    const resCreated = await ensureAutoBugLabel({
      owner: "octo",
      repo: "app",
      token: "tok",
      fetchImpl: fetch404Then201,
    });
    assert.deepEqual(resCreated, { created: true, existed: false });
    assert.equal(calls.length, 2);

    const fetch404Then422 = async (_url, init) => {
      if (init.method === "GET") return jsonResponse(404, {});
      return jsonResponse(422, { message: "already_exists" });
    };
    const resRace = await ensureAutoBugLabel({
      owner: "octo",
      repo: "app",
      token: "tok",
      fetchImpl: fetch404Then422,
    });
    assert.deepEqual(resRace, { created: false, existed: true });
  });

  it("ignores pull requests when searching open auto-bug issues", async () => {
    const fp = "0123456789abcdef";
    const fetchImpl = async () =>
      jsonResponse(200, [
        { number: 10, pull_request: { url: "..." }, body: fingerprintMarker(fp) },
        { number: 11, body: `hello\n${fingerprintMarker(fp)}` },
      ]);

    const match = await findMatchingOpenIssue({
      owner: "octo",
      repo: "app",
      token: "tok",
      fingerprint: fp,
      fetchImpl,
    });
    assert.equal(match?.number, 11);
  });

  it("creates a new auto-bug issue when no open matching fingerprint exists", async () => {
    const requests = [];
    const fetchImpl = async (url, init) => {
      requests.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined });
      if (url.includes("/labels/auto-bug")) return jsonResponse(200, { name: AUTO_BUG_LABEL });
      if (url.includes("/issues?state=open")) return jsonResponse(200, []);
      if (init.method === "POST" && url.endsWith("/issues")) {
        return jsonResponse(201, { number: 42, html_url: "https://github.com/octo/app/issues/42" });
      }
      throw new Error(`Unexpected request: ${init.method} ${url}`);
    };

    const result = await reportFailure({
      owner: "octo",
      repo: "app",
      token: "tok",
      jobName: "verify",
      stepName: "typecheck",
      rawLog: "src/main.ts(10,2): error TS2304: Cannot find name 'foo'.",
      runUrl: "https://github.com/octo/app/actions/runs/1001",
      runId: "1001",
      commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      refName: "main",
      eventName: "schedule",
      fetchImpl,
    });

    assert.equal(result.action, "created");
    assert.equal(result.issueNumber, 42);
    const createCall = requests.find((r) => r.method === "POST" && r.url.endsWith("/issues"));
    assert.ok(createCall);
    assert.deepEqual(createCall.body.labels, [AUTO_BUG_LABEL]);
    assert.ok(createCall.body.body.includes(fingerprintMarker(result.fingerprint)));
    assert.ok(createCall.body.body.includes("https://github.com/octo/app/actions/runs/1001"));
    assert.ok(createCall.body.body.includes("abcdef1234567890abcdef1234567890abcdef12"));
  });

  it("comments on an existing matching open issue and skips duplicate comments for the same runId", async () => {
    const rawLog = "FAIL  tests/worker.test.ts > GET /api/health\nAssertionError: expected 500 to be 200";
    const summary = extractFailureSummary("test", rawLog);
    const fp = computeFingerprint({
      jobName: "verify",
      targetName: summary.targetName,
      normalizedError: summary.normalizedError,
    });

    const comments = [];
    const fetchImpl = async (url, init) => {
      if (url.includes("/labels/auto-bug")) return jsonResponse(200, { name: AUTO_BUG_LABEL });
      if (url.includes("/issues?state=open")) {
        return jsonResponse(200, [
          {
            number: 77,
            html_url: "https://github.com/octo/app/issues/77",
            body: `${fingerprintMarker(fp)}\n${runMarker("900")}`,
          },
        ]);
      }
      if (init.method === "GET" && url.includes("/issues/77/comments")) {
        return jsonResponse(200, comments);
      }
      if (init.method === "POST" && url.endsWith("/issues/77/comments")) {
        const parsed = JSON.parse(init.body);
        comments.push({ body: parsed.body });
        return jsonResponse(201, { id: comments.length });
      }
      throw new Error(`Unexpected request: ${init.method} ${url}`);
    };

    const first = await reportFailure({
      owner: "octo",
      repo: "app",
      token: "tok",
      jobName: "verify",
      stepName: "test",
      rawLog,
      runUrl: "https://github.com/octo/app/actions/runs/1002",
      runId: "1002",
      commitSha: "1111111111111111111111111111111111111111",
      refName: "main",
      eventName: "push",
      fetchImpl,
    });
    assert.equal(first.action, "commented");
    assert.equal(first.issueNumber, 77);
    assert.equal(comments.length, 1);
    assert.ok(comments[0].body.includes("https://github.com/octo/app/actions/runs/1002"));

    // Re-running for the exact same runId should skip to avoid duplicate spam.
    const second = await reportFailure({
      owner: "octo",
      repo: "app",
      token: "tok",
      jobName: "verify",
      stepName: "test",
      rawLog,
      runUrl: "https://github.com/octo/app/actions/runs/1002",
      runId: "1002",
      commitSha: "1111111111111111111111111111111111111111",
      refName: "main",
      eventName: "push",
      fetchImpl,
    });
    assert.equal(second.action, "skipped");
    assert.equal(comments.length, 1);
  });
});
