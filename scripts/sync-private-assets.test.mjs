import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = fileURLToPath(new URL("./sync-private-assets.mjs", import.meta.url));
const model = "character.glb";
const manifest = "manifest.json";
const sums = "SHA256SUMS";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function assets(extra = {}, metadata = {}) {
  const files = { [model]: "glTF", ...extra };
  files[manifest] = JSON.stringify({ schemaVersion: 1, model, files: Object.keys(files), assetVersion: "v1", ...metadata });
  files[sums] = Object.entries(files).map(([name, data]) => sha(data) + "  " + name + "\n").join("");
  return files;
}

// 用底层 Git 对象构造独立的裸仓夹具，包括 Windows 检出时可能被改写的软链。
function fixture(t) {
  const root = mkdtempSync(resolve(".private-assets-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const repo = join(root, "private repo.git");
  const overlay = join(root, "public/models/private");
  const config = join(root, "test.gitconfig");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
    PRIVATE_ASSETS_REPO: repo, PRIVATE_ASSETS_REF: "", GITHUB_TOKEN: "",
  };
  mkdirSync(repo);
  function git(args, input) {
    const result = spawnSync("git", args, { cwd: repo, env, input, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  git(["init", "--bare", "-q", "-b", "main"]);
  function object(type, input) {
    return git(["hash-object", "-w", "-t", type, "--stdin"], input);
  }
  const blob = data => object("blob", data);
  const tree = lines => git(["mktree", "--missing"], lines.join("\n") + "\n");
  const missing = "1".repeat(40);
  // 有意缺失的 source/ 大对象，任何全量拉取都会失败。
  const source = tree(["100644 blob " + missing + "\tsource.blend"]);
  function version(files, extra = []) {
    const dist = tree([...Object.entries(files).map(([name, data]) => "100644 blob " + blob(data) + "\t" + name), ...extra]);
    const treeId = tree(["040000 tree " + source + "\tsource", "040000 tree " + dist + "\tdist"]);
    const identity = "Fixture <fixture@example.invalid> 1700000000 +0000\n";
    return object("commit", "tree " + treeId + "\nauthor " + identity + "committer " + identity + "\nfixture\n");
  }
  function run(ref = "main", vars = {}, args = []) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: root, env: { ...env, PRIVATE_ASSETS_REF: ref, ...vars }, encoding: "utf8", windowsHide: true,
    });
    assert.ifError(result.error);
    return result;
  }
  return { root, repo, overlay, config, git, blob, tree, version, run };
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout + result.stderr, "");
}

function fails(result, message) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

test("本地仅取 dist，按分支、tag 和完整 SHA 切换，拒绝带残留公开打包并支持显式清理", t => {
  const { git, root, repo, version, run, overlay } = fixture(t);
  const unconfigured = { PRIVATE_ASSETS_REPO: "" };
  ok(run("", unconfigured));
  assert.equal(existsSync(join(root, "public")), false);
  const first = assets({ "a.png": "a", "b.jpg": "b", "贴图 c.webp": "c", "d.ktx2": "d", "CREDITS.md": "许可" });
  const old = version(first);
  const current = version(assets({ [model]: "new" }));
  git(["update-ref", "refs/heads/main", old]);
  git(["update-ref", "refs/tags/release", current]);
  ok(run(""));
  assert.deepEqual(readdirSync(overlay).sort(), Object.keys(first).sort());
  fails(run("", unconfigured), /--clean/);
  assert.equal(readFileSync(join(overlay, model), "utf8"), "glTF");
  ok(run("release", { PRIVATE_ASSETS_REPO: pathToFileURL(repo).href }));
  assert.equal(readFileSync(join(overlay, model), "utf8"), "new");
  assert.equal(existsSync(join(overlay, "a.png")), false);
  ok(run(old));
  assert.equal(readFileSync(join(overlay, model), "utf8"), "glTF");
  ok(run("", unconfigured, ["--clean"]));
  ok(run("", unconfigured, ["--clean"]));
  assert.equal(existsSync(overlay), false);
  ok(run("", unconfigured));
});

test("模拟支持过滤的 Git 远端，仅获取 dist blob，错误日志不暴露令牌", t => {
  const { git, repo, config, version, run, overlay } = fixture(t);
  const oid = version(assets({ "a.png": "texture" }));
  git(["update-ref", "refs/heads/main", oid]);
  git(["update-ref", "refs/tags/v1", oid]);
  const github = "https://github.com/example/assets.git";
  const ssh = "git@github.com:example/assets.git";
  const token = "test-dummy-credential";
  for (const url of [github, ssh]) git(["config", "--file", config, "--add", "url." + pathToFileURL(repo).href + ".insteadOf", url]);
  const vars = { PRIVATE_ASSETS_REPO: github, GITHUB_TOKEN: token };
  fails(run("main", vars), /过滤/);
  git(["config", "uploadpack.allowFilter", "true"]);
  ok(run("main", vars));
  ok(run("v1", { ...vars, PRIVATE_ASSETS_REPO: ssh }));
  ok(run(oid, vars));
  assert.equal(readFileSync(join(overlay, "a.png"), "utf8"), "texture");
  for (const result of [run("missing", vars), run("main", { PRIVATE_ASSETS_REPO: "https://" + token + "@github.com/example/assets.git" })]) {
    fails(result, /失败/);
    assert.ok(!result.stderr.includes(token) && !result.stderr.includes(Buffer.from("x-access-token:" + token).toString("base64")));
  }
});

test("缺失、重复、越界、篡改或未声明的文件一律阻止清理，保留原文件", t => {
  const { overlay, run } = fixture(t);
  const good = assets();
  const line = good[sums].split("\n")[0] + "\n";
  const invalid = [
    [{ [model]: "only" }, /缺少/],
    [{ ...good, [sums]: line }, /完整覆盖/],
    [{ ...good, [sums]: good[sums] + line }, /重复/],
    [{ ...good, [sums]: good[sums].replace(model, "../outside.png") }, /校验失败/],
    [{ ...good, [sums]: good[sums].replace(model, "C:\\outside.png") }, /校验失败/],
    [{ ...good, [manifest]: good[manifest] + " " }, /校验失败/],
    [{ ...good, [model]: "changed" }, /校验失败/],
    [{ ...good, "unknown.png": "keep" }, /完整覆盖/],
    [assets({ "private.blend": "keep" }), /非法/],
    [assets({ [model]: "" }), /不能为空/],
    [assets({}, { description: "x".repeat(64 * 1024) }), /64 KiB/],
    [assets({ "a.jpg": "extra" }, { files: [model] }), /清单/],
    [assets({ "a.jpg": "extra" }, { files: [model, model] }), /清单/],
    [assets({}, { schemaVersion: 2 }), /清单/],
    [assets({}, { assetVersion: "  " }), /清单/],
    [assets({}, { model: "../character.glb" }), /清单/],
    [assets({}, { files: ["../character.glb"] }), /清单/],
  ];
  mkdirSync(overlay, { recursive: true });
  for (const [files, error] of invalid) {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(overlay, name), data);
    fails(run("", {}, ["--clean"]), error);
    for (const [name, data] of Object.entries(files)) {
      assert.equal(readFileSync(join(overlay, name), "utf8"), data);
      unlinkSync(join(overlay, name));
    }
  }
});

test("非法 Git 树、错误校验、25 MiB 边界与异常版本都不会替换已有资产", t => {
  const { version, run, tree, blob, overlay } = fixture(t);
  const good = assets();
  const original = version(good);
  ok(run(original));
  for (const [ref, error] of [
    [version(good, ["120000 blob " + blob("../../secret") + "\tlink.png"]), /软链/],
    [version(good, ["040000 tree " + tree(["100644 blob " + blob("file") + "\ta.png"]) + "\tsub"]), /目录/],
    [version(assets({ "a.png": "1", "A.png": "2" })), /重复/],
    [version({ ...good, [sums]: "" }), /完整覆盖/],
    [version({ ...good, [model]: "changed" }), /校验失败/],
    [version({ [model]: Buffer.alloc(25 * 1024 ** 2) }), /25 MiB/],
    ["--all", /无效/],
  ]) {
    fails(run(ref), error);
    assert.equal(readFileSync(join(overlay, model), "utf8"), "glTF");
  }
  writeFileSync(join(overlay, "keep.png"), "keep");
  fails(run(original), /完整覆盖/);
  assert.equal(readFileSync(join(overlay, "keep.png"), "utf8"), "keep");
});

test("禁止跟随目标祖先软链或目录联接，不能清理外部资产", t => {
  const { root, run } = fixture(t);
  const outside = join(root, "outside");
  mkdirSync(join(outside, "private"), { recursive: true });
  for (const [name, data] of Object.entries(assets())) writeFileSync(join(outside, "private", name), data);
  mkdirSync(join(root, "public"));
  symlinkSync(outside, join(root, "public/models"), "junction");
  fails(run("", {}, ["--clean"]), /软链/);
  assert.equal(readFileSync(join(outside, "private", model), "utf8"), "glTF");
});
