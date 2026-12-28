import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync,
  rmdirSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const limit = 25 * 1024 ** 2;
const target = resolve("public/models/private");
const repo = process.env.PRIVATE_ASSETS_REPO?.trim();
const ref = process.env.PRIVATE_ASSETS_REF?.trim() || "main";
const decode = bytes => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

// Git 子进程不能继承调用方的仓库上下文、明文令牌或调试日志设置。
function gitClient(cwd, github = false) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of Object.keys(env)) {
    if (/^(GITHUB_TOKEN$|PRIVATE_ASSETS_|GIT_(DIR$|WORK_TREE$|INDEX_FILE$|OBJECT_DIRECTORY$|ALTERNATE_OBJECT_DIRECTORIES$|COMMON_DIR$|TRACE|CURL_VERBOSE))/i.test(key)) {
      delete env[key];
    }
  }
  const options = ["-c", "protocol.version=2", "-c", "fetch.recurseSubmodules=false"];
  if (github && process.env.GITHUB_TOKEN) {
    const header = "http.https://github.com/.extraHeader";
    env.PRIVATE_ASSETS_AUTH = "Authorization: Basic " + Buffer.from("x-access-token:" + process.env.GITHUB_TOKEN).toString("base64");
    options.push("-c", "http.followRedirects=false", "-c", header + "=", "--config-env=" + header + "=PRIVATE_ASSETS_AUTH");
  }
  return (args, { input, capabilities = false } = {}) => {
    const result = spawnSync("git", [...options, ...args], {
      cwd, input, windowsHide: true, maxBuffer: limit,
      env: capabilities ? { ...env, GIT_TRACE_PACKET: "1" } : env,
    });
    // Git 错误可能含私有地址，禁止转发原始 stderr 或命令行。
    if (result.status !== 0) throw new Error("私有资产 Git " + args[0] + " 失败，请检查仓库、权限、版本和 dist/。");
    return capabilities ? result.stderr.toString() : result.stdout;
  };
}

function openRepo(temp) {
  const github = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(repo);
  const ssh = /^ssh:\/\//i.test(repo) || /^(?:[\w.-]+@)?[\w.-]+:(?![\\/])/.test(repo);
  if (/[\r\n]/.test(repo) || repo.startsWith("-") || repo.includes("::") ||
      (!github && !ssh && /^[a-z][\w+.-]*:\/\//i.test(repo) && !/^file:\/\//i.test(repo))) {
    throw new Error("请使用本地路径、SSH 或不含凭证的 GitHub HTTPS 仓库地址。");
  }
  if (ref.startsWith("-") || ref.includes(":") || ref === "@") throw new Error("无效 PRIVATE_ASSETS_REF");
  const remote = github || ssh;
  const cwd = remote ? join(temp, "repo.git") : resolve(/^file:\/\//i.test(repo) ? fileURLToPath(repo) : repo);
  if (remote) gitClient(temp)(["init", "--bare", "--quiet", cwd]);
  const git = gitClient(cwd, github);
  git(["check-ref-format", "refs/heads/" + ref]);
  if (!remote) {
    // 直接按对象 ID 读取提交，避免本地 clone 的硬链接及 source/ 拷贝。
    if (git(["rev-parse", "--show-prefix"]).toString().trim()) throw new Error("请指定私有仓库根目录。");
    const commit = git(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).toString().trim();
    return { git, commit };
  }

  git(["remote", "add", "origin", repo]);
  // 不支持 filter 的服务器会让 fetch 静默退回全量下载，先检查协议能力。
  const packets = git(["ls-remote", "--quiet", "origin", "HEAD"], { capabilities: true });
  if (!/< fetch=[^\r\n]*\bfilter\b/.test(packets)) throw new Error("私有仓库须支持 Git protocol v2 和 blob 过滤。");
  git(["config", "remote.origin.promisor", "true"]);
  git(["config", "remote.origin.partialclonefilter", "blob:none"]);
  git(["fetch", "--depth=1", "--no-tags", "--filter=blob:none", "origin", ref]);
  return { git, commit: "FETCH_HEAD", remote };
}

function checkNames(names) {
  const unique = new Set();
  for (const name of names) {
    const asset = /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.(glb|png|jpg|webp|ktx2)$/iu.test(name);
    if ((!asset && !["manifest.json", "SHA256SUMS", "CREDITS.md"].includes(name)) ||
        /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name) || unique.has(name.toLowerCase())) {
      throw new Error("dist/ 存在非法、重复或非单层文件名。");
    }
    unique.add(name.toLowerCase());
  }
}

function stage(temp) {
  const { git, commit, remote } = openRepo(temp);
  const entries = new Map();
  const tree = decode(git(["ls-tree", "-z", commit + ":dist"]));
  for (const row of tree.split("\0").filter(Boolean)) {
    const match = /^(?:100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(row);
    if (!match || entries.has(match[2])) throw new Error("dist/ 只接受普通文件，禁止软链、目录和子模块。");
    entries.set(match[2], match[1]);
  }
  checkNames(entries.keys());
  // 只请求已通过路径检查的 blob。--refetch 避免 Git 因已有提交而跳过缺失的对象。
  if (remote && entries.size) {
    git(["fetch", "--no-tags", "--no-write-fetch-head", "--refetch", "--stdin", "origin"], {
      input: [...new Set(entries.values())].join("\n") + "\n",
    });
  }
  const next = join(temp, "next");
  mkdirSync(next);
  for (const [name, oid] of entries) {
    if (Number(git(["cat-file", "-s", oid])) >= limit) throw new Error("单个资产必须小于 25 MiB。");
    writeFileSync(join(next, name), git(["cat-file", "blob", oid]), { flag: "wx" });
  }
  verify(next);
  return next;
}

// 新旧目录使用同一份完整性契约。任何未登记的文件都会阻止替换和清理。
function verify(dir) {
  const names = readdirSync(dir);
  checkNames(names);
  for (const name of names) {
    const stat = lstatSync(join(dir, name));
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("资产目录只允许普通文件。");
    // 与 Worker 的 readOverlay 和模型 HEAD 校验保持一致。
    if (name === "manifest.json" && stat.size > 64 * 1024) throw new Error("manifest.json 不得超过 64 KiB。");
    if (name === "character.glb" && !stat.size) throw new Error("character.glb 不能为空。");
    if (stat.size >= limit) throw new Error("单个资产必须小于 25 MiB。");
  }
  if (!names.includes("manifest.json") || !names.includes("SHA256SUMS")) {
    throw new Error("缺少 manifest.json 或 SHA256SUMS。");
  }
  const sums = new Map();
  const lines = decode(readFileSync(join(dir, "SHA256SUMS"))).split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line);
    if (!match || sums.has(match[2]) || match[2] === "SHA256SUMS") throw new Error("SHA256SUMS 格式错误或文件名重复。");
    sums.set(match[2], match[1].toLowerCase());
  }
  if (sums.size !== names.length - 1) throw new Error("SHA256SUMS 必须完整覆盖所有文件。");
  // 仅使用已核准的目录项构造路径，不拼接清单中的输入。
  for (const name of names) {
    if (name === "SHA256SUMS") continue;
    const actual = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
    if (actual !== sums.get(name)) throw new Error("SHA256SUMS 缺项或文件校验失败。");
  }
  let manifest;
  try {
    manifest = JSON.parse(decode(readFileSync(join(dir, "manifest.json"))));
  } catch {
    throw new Error("manifest.json 不是有效的 UTF-8 JSON。");
  }
  const files = manifest?.files;
  if (manifest?.schemaVersion !== 1 || manifest.model !== "character.glb" ||
      typeof manifest.assetVersion !== "string" || !manifest.assetVersion.trim() ||
      !Array.isArray(files) || files.length !== names.length - 2 || !files.includes(manifest.model) ||
      new Set(files).size !== files.length || files.some(name => name === "manifest.json" || !sums.has(name))) {
    throw new Error("manifest.json 版本、模型或 files 清单与资产不符。");
  }
  return names;
}

function directory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error("资产路径必须为真实目录，禁止软链。");
  return Boolean(stat);
}

function main() {
  const clean = process.argv[2] === "--clean";
  if (process.argv.length !== (clean ? 3 : 2)) throw new Error("用法：node scripts/sync-private-assets.mjs [--clean]");
  const exists = directory("public") && directory("public/models") && directory(target);
  const populated = exists && readdirSync(target).length > 0;
  if (!clean && !repo) {
    if (populated) throw new Error("检测到残留私有资产，已阻止打包。请检查后运行 node scripts/sync-private-assets.mjs --clean。");
    return;
  }
  if (clean && !exists) return;
  if (!directory(".cloudflare")) mkdirSync(".cloudflare");
  const temp = mkdtempSync(resolve(".cloudflare/private-assets-"));
  const previous = join(temp, "previous");
  try {
    const next = clean ? null : stage(temp);
    const known = populated ? verify(target) : [];
    if (exists) renameSync(target, previous);
    try {
      if (next) {
        mkdirSync("public/models", { recursive: true });
        renameSync(next, target);
      }
    } catch (error) {
      if (exists) renameSync(previous, target);
      throw error;
    }
    if (exists) {
      for (const name of known) unlinkSync(join(previous, name));
      rmdirSync(previous);
    }
  } finally {
    // 旧目录恢复失败或出现并发新增文件时保留现场，不递归删除用户文件。
    if (!lstatSync(previous, { throwIfNoEntry: false })) rmSync(temp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error("私有资产同步失败。" + error.message);
  process.exitCode = 1;
}
