import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-public-assets.mjs", import.meta.url));
const limit = 2 * 1024 * 1024;

function repository(t) {
  const cwd = mkdtempSync(join(dirname(checker), ".assets-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  // A hook may set GIT_INDEX_FILE or GIT_DIR for the caller's repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_GLOBAL = join(cwd, ".git", "empty-global-config");
  env.GIT_CONFIG_NOSYSTEM = "1";
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "core.autocrlf", "false");

  function write(name, contents = "ok") {
    const file = join(cwd, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  function checkFrom(directory, expected, ...args) {
    const result = spawnSync(process.execPath, [checker, ...args], { cwd: directory, env, encoding: "utf8" });
    assert.equal(result.status, expected, result.stderr + result.stdout);
    return result.stderr;
  }
  return { cwd, git, write, check: checkFrom.bind(null, cwd), checkFrom };
}

test("checks all index paths, including force-added ignored files and model sources", (t) => {
  const { git, write, check } = repository(t);
  write(".gitignore", "public/models/private/\nblender-character/\n*.blend\n");
  const paths = [
    "public/models/private/manifest.json", "public/models/preview.webp", "docs/refit/shots/a.png",
    "blender-character/source.py", "src/原始 模型.blend", "export/a.BLEND1", "nested/a.FBX",
    "nested/a.obj", "nested/a.GLB", "nested/a.gltf", "nested/a.VrM", "nested/a.zip",
  ];
  for (const path of paths) write(path);
  git("add", "-f", ".");
  const error = check(1);
  for (const path of paths) assert.ok(error.includes(path), error);
});

test("uses staged bytes even after replacement, deletion or an unstaged size increase", (t) => {
  const { git, write, check, cwd } = repository(t);
  const large = Buffer.alloc(limit + 1, 65);
  large[limit] = 0;
  write("changed.txt", large);
  write("deleted.dat", Buffer.alloc(limit + 1, 255));
  write("small.dat");
  git("add", ".");
  write("changed.txt");
  rmSync(join(cwd, "deleted.dat"));
  write("small.dat", large);
  const error = check(1, "--index");
  assert.match(error, /changed\.txt/);
  assert.match(error, /deleted\.dat/);
  assert.doesNotMatch(error, /small\.dat/);
});

test("allows exactly 2 MiB, large UTF-8 text and similarly named directories", (t) => {
  const { git, write, check } = repository(t);
  write("public/models-demo/image.bin", Buffer.alloc(limit));
  write("docs/refitted/report.txt", "大文本\n".repeat(300000));
  write("blender-character-guide/example.glb.md");
  git("add", ".");
  check(0);
});

test("worktree mode adds non-ignored untracked files and keeps checking the index", (t) => {
  const { git, write, check } = repository(t);
  write(".gitignore", "public/models/private/\n*.blend\n");
  write("public/models/private/character.glb");
  write("draft.blend");
  check(0, "--worktree");
  write("docs/refit/poses.json");
  write("loose.dat", Buffer.alloc(limit + 1));
  check(0);
  git("add", "-f", "draft.blend");
  const error = check(1, "--worktree");
  assert.match(error, /draft\.blend/);
  assert.match(error, /docs\/refit\/poses\.json/);
  assert.match(error, /loose\.dat/);
  assert.doesNotMatch(error, /character\.glb/);
});

test("checks paths outside the invocation directory in a restored index without a working copy", (t) => {
  const { cwd, git, write, checkFrom } = repository(t);
  write("outside.dat", Buffer.alloc(limit + 1, 1));
  git("add", ".");
  const tree = git("write-tree");
  git("read-tree", "--empty");
  rmSync(join(cwd, "outside.dat"));
  git("read-tree", tree);
  write("subdir/note.md");
  write("outside.glb");
  const error = checkFrom(join(cwd, "subdir"), 1, "--worktree");
  assert.match(error, /outside\.dat/);
  assert.match(error, /outside\.glb/);
});

test("fails closed when a staged object is unavailable", (t) => {
  const { git, check } = repository(t);
  const oid = git("hash-object", "--stdin");
  git("update-index", "--add", "--cacheinfo", "100644," + oid + ",missing.dat");
  assert.ok(check(2).includes(oid));
});

test("rejects unknown options", (t) => {
  repository(t).check(2, "--unknown");
});
