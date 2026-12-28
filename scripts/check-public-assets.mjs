// Default and --index inspect the entire index. --worktree also checks non-ignored untracked files.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream, lstatSync } from "node:fs";
import { join } from "node:path";

const limit = 2 * 1024 * 1024;
const privatePath = /^(?:public\/models|docs\/refit|blender-character)(?:\/|$)/i;
const modelFile = /\.(?:glb|gltf|vrm|blend\d*|fbx|obj|mtl|dae|stl|ply|usd[acz]?|3ds|max|c4d|pmx|pmd|x3d|ma|mb|zip)$/i;

function git(args, input) {
  return execFileSync("git", ["--no-replace-objects", ...args], { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function paths(...args) {
  return git(["ls-files", "--full-name", "-z", ...args, "--", ":/"]).split("\0").filter(Boolean);
}

// Inspect the complete stream, including UTF-8 sequences spanning chunk boundaries.
async function isBinary(stream) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let binary = false;
  for await (const chunk of stream) {
    if (binary) continue; // Drain Git's stdout so we can still verify its exit status.
    try {
      binary = /[\x00-\x08\x0e-\x1f\x7f]/.test(decoder.decode(chunk, { stream: true }));
    } catch {
      binary = true;
    }
  }
  if (binary) return true;
  try {
    decoder.decode();
    return false;
  } catch {
    return true;
  }
}

async function binaryBlob(oid) {
  const child = spawn("git", ["--no-replace-objects", "cat-file", "blob", oid], { stdio: ["ignore", "pipe", "inherit"] });
  const [binary, [status]] = await Promise.all([isBinary(child.stdout), once(child, "close")]);
  if (status !== 0) throw new Error("无法读取 Git 对象 " + oid);
  return binary;
}

async function checkAssets(worktree) {
  const violations = [];
  function forbidden(path) {
    if (!privatePath.test(path) && !modelFile.test(path)) return false;
    violations.push("受限路径或模型文件 " + JSON.stringify(path));
    return true;
  }

  // Keep names separate from Git's batch protocol. Filenames can contain tabs and newlines.
  const blobs = new Map();
  for (const record of paths("--stage")) {
    const tab = record.indexOf("\t");
    const [mode, oid, stage] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (stage !== "0") throw new Error("索引存在未解决的冲突 " + JSON.stringify(path));
    if (forbidden(path) || mode === "160000") continue;
    if (!blobs.has(oid)) blobs.set(oid, []);
    blobs.get(oid).push(path);
  }
  if (blobs.size) {
    const input = [...blobs.keys()].join("\n") + "\n";
    const results = git(["cat-file", "--batch-check"], input).trimEnd().split("\n");
    if (results.length !== blobs.size) throw new Error("Git 对象清单不完整");
    for (const result of results) {
      const [oid, type, size] = result.split(" ");
      if (type !== "blob" || !blobs.has(oid) || !/^\d+$/.test(size)) throw new Error("无法检查 Git 对象 " + oid);
      if (Number(size) > limit && await binaryBlob(oid)) {
        for (const path of blobs.get(oid)) violations.push("二进制文件超过 2 MiB " + JSON.stringify(path));
      }
    }
  }
  if (worktree) {
    const root = git(["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "");
    for (const path of paths("--others", "--exclude-standard")) {
      if (forbidden(path)) continue;
      const file = join(root, path);
      const stat = lstatSync(file);
      if (stat.isFile() && stat.size > limit && await isBinary(createReadStream(file))) {
        violations.push("二进制文件超过 2 MiB " + JSON.stringify(path));
      }
    }
  }
  return violations;
}

try {
  const [mode = "--index", ...extra] = process.argv.slice(2);
  if (extra.length || !["--index", "--worktree"].includes(mode)) {
    throw new Error("用法 node scripts/check-public-assets.mjs [--index | --worktree]");
  }
  const violations = await checkAssets(mode === "--worktree");
  if (violations.length) {
    console.error("公开仓资产防泄漏检查未通过");
    for (const message of violations) console.error(" - " + message);
    process.exitCode = 1;
  } else {
    console.log("公开仓资产防泄漏检查通过。");
  }
} catch (error) {
  console.error("公开仓资产检查无法完成", error.message);
  process.exitCode = 2;
}
