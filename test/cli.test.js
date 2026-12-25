// What a person meets first: the commands, with something missing or in the way.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "unhusk-test-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

/** A folder with these files. A value that is not text is written as JSON. */
function folder(name, files) {
  const dir = path.join(root, name);
  for (const [f, what] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof what === "string" ? what : JSON.stringify(what));
  }
  return dir;
}
/** Runs unhusk where no Electron is installed. After the arguments may come options for the process. */
const unhusk = (...args) => {
  const options = typeof args.at(-1) === "object" ? args.pop() : {};
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, "../bin/unhusk.js"), ...args], { cwd: root, encoding: "utf8", ...options });
  return { code: r.status, said: r.stdout + r.stderr };
};
const plan = { app: "app", electron: process.execPath, flows: { a: [] } };

test("init writes nothing when Electron is not installed", () => {
  const dir = folder("no-electron", { "app/package.json": {}, "app/index.js": "" });
  const { code, said } = unhusk("init", "app", "-C", "no-electron");
  assert.equal(code, 2);
  assert.match(said, /Electron was not found/);
  assert.deepEqual(fs.readdirSync(dir), ["app"]);
});

test("record leaves files alone that it did not write", () => {
  const dir = folder("songs", { "app/package.json": {}, "app/index.js": "", "unhusk.json": plan, "recording/song.txt": "la" });
  const { code, said } = unhusk("record", "-C", dir);
  assert.equal(code, 2);
  assert.match(said, /holds files that are not a recording/);
  assert.equal(fs.readFileSync(path.join(dir, "recording/song.txt"), "utf8"), "la");
  fs.renameSync(path.join(dir, "recording"), path.join(dir, "recording.new"));
  assert.match(unhusk("record", "-C", dir).said, /recording\.new holds files that are not a recording/);
  assert.equal(fs.readFileSync(path.join(dir, "recording.new/song.txt"), "utf8"), "la");
});

test("record leaves alone what was put into a recording, and what another program locked", () => {
  const lock = { version: 1, files: { "a/0.png": "", "a/seen.json": "" } }, files = { "app/package.json": {}, "app/index.js": "", "unhusk.json": plan, "recording/a/0.png": "", "recording/a/seen.json": "" };
  for (const [name, more, theirs] of [["note", { "recording/lock.json": lock, "recording/my-notes.md": "x" }, "my-notes.md"], ["other-lock", { "recording/lock.json": {} }, "a, lock.json"]]) {
    const dir = folder(name, { ...files, ...more }), { code, said } = unhusk("record", "-C", dir);
    assert.equal(code, 2);
    assert.ok(said.includes(`would remove them: ${theirs}.`), said);
    for (const f of Object.keys({ ...files, ...more })) assert.ok(fs.existsSync(path.join(dir, f)), f);
  }
  // Without such a file it is a recording like any other, and is only kept because this one fails.
  assert.match(unhusk("record", "-C", folder("own", { ...files, "recording/lock.json": lock })).said, /flow "a": the app stopped/);
});

test("check and measure leave a results folder alone that is not theirs", () => {
  const dir = folder("own-results", { "app/package.json": {}, "app/index.js": "", "unhusk.json": { ...plan, port: { check: "port", release: "port" } }, port: "", "results/report.html": "mine", "results/looks/holiday.jpg": "" });
  for (const args of [["check"], ["measure", "--size"]]) {
    const { code, said } = unhusk(...args, "-C", dir);
    assert.equal(code, 2);
    assert.match(said, /results holds files that unhusk did not write: looks, report\.html/);
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, "results")), ["looks", "report.html"]);
});

test("what is missing is named before anything starts", () => {
  const app = { "app/package.json": { main: "dist/main.js" }, "port/Cargo.toml": "" }, port = { check: "port", release: "port" };
  const said = (name, more, command = ["record"]) => unhusk(...command, "-C", folder(name, { ...app, "unhusk.json": { ...plan, ...more } })).said;
  assert.match(said("typo", { app: "aap" }), /there is no app at .*aap: it has no package\.json/);
  assert.match(said("not-built", {}), /app.dist.main\.js is not there\. If the app has a build step, run that first/);
  assert.match(said("no-page", { page: "dist/index.html" }), /there is no .*dist.index\.html, which is "page"/);
  assert.match(said("port-folder", { port }, ["check"]), /port is a folder\. "check" in "port" has to name the program/);
  assert.match(said("release-folder", { port }, ["measure", "--size"]), /port is a folder\. "release" in "port" has to name the program/);
  const lock = folder("other-lock-check", { ...app, "unhusk.json": { ...plan, port: { check: "app/package.json" } }, "recording/lock.json": { locked: true } });
  assert.match(unhusk("check", "-C", lock).said, /there is no recording yet/);
});

test("a folder that nobody may write to is no mistake of unhusk", { skip: process.platform === "win32" || process.getuid() === 0 }, () => {
  const dir = folder("read-only", { "app/package.json": {}, "app/index.js": "", "unhusk.json": plan });
  fs.chmodSync(dir, 0o500);
  const { code, said } = unhusk("record", "-C", dir);
  fs.chmodSync(dir, 0o700);
  assert.equal(code, 2);
  assert.match(said, /^unhusk: EACCES: permission denied, mkdir '.*recording\.new'\n$/);
});

test("an app is recorded once at a time, and what an interrupted recording left is replaced", () => {
  const dir = folder("twice", { "app/package.json": {}, "app/index.js": "", "unhusk.json": plan, "recording.new/pid": String(process.pid) });
  const { code, said } = unhusk("record", "-C", dir);
  assert.equal(code, 2);
  assert.match(said, new RegExp(`is being recorded already, by process ${process.pid}\\. Wait until that is done, or delete recording\\.new if that process is not unhusk`));
  assert.ok(fs.existsSync(path.join(dir, "recording.new/pid")));
  // No process has such a number.
  fs.writeFileSync(path.join(dir, "recording.new/pid"), "999999999");
  assert.match(unhusk("record", "-C", dir).said, /flow "a": the app stopped/);
  assert.ok(!fs.existsSync(path.join(dir, "recording.new")));
});

test("an Electron that is too old is refused by its number", () => {
  const dir = folder("old", { "app/package.json": {}, "app/index.js": "", "unhusk.json": { ...plan, electron: "dist/electron" }, "dist/electron": "", "dist/version": "28.3.3" });
  assert.match(unhusk("record", "-C", dir).said, /needs Electron 30 or newer, and this is 28/);
});

test("measure starts nothing when one of the two is not a program", { skip: process.platform === "win32" }, () => {
  const dir = folder("text", { "app/package.json": {}, "app/index.js": "", "unhusk.json": { ...plan, port: { release: "port.txt" } }, "port.txt": "not a program" });
  const { code, said } = unhusk("measure", "-C", dir);
  assert.equal(code, 2);
  assert.match(said, /port\.txt is not a program that can be started/);
  assert.doesNotMatch(said, /Windows will open/);
});

test("what lies in the app's folder but is not the app's is not weighed as the app", () => {
  const app = { "package.json": {}, "index.js": "x".repeat(1000), "target/page.js": "x".repeat(200) }, port = { check: "port/target/debug/notes", release: "port/target/release/notes" };
  const others = { "unhusk.json": { ...plan, app: ".", electron: "../runtime/electron", port }, "recording/a/0.png": "x", "accepted.json": {}, ".git/HEAD": "x", "node_modules/vite/a.js": "x", "port/Cargo.toml": "", "port/src/main.rs": "x", "port/target/debug/notes": "x".repeat(9000), "port/target/release/notes": "x".repeat(4000) };
  folder("runtime", { electron: "" });
  const { sides } = JSON.parse(unhusk("measure", "--size", "--json", "-C", folder("within", { ...app, ...others })).said);
  assert.deepEqual([sides.electron.bytes, sides.port.bytes], [2 + 1000 + 200, 4000]);
});

test("a Node that is too old is named, and not a mistake in unhusk", () => {
  const as = (version) => unhusk("--version", { env: { ...process.env, NODE_OPTIONS: `--import=data:text/javascript,Object.defineProperty(process.versions,%22node%22,{value:%22${version}%22})` } });
  for (const old of ["22.12.0", "20.17.0", "9.11.2"]) assert.deepEqual(as(old), { code: 2, said: `unhusk needs Node 22.13 or later, and this is ${old}.\n` });
  for (const fine of ["22.13.0", "23.0.0", "100.1.0"]) assert.equal(as(fine).code, 0, fine);
  // npm warns by this number, and installs unhusk all the same.
  assert.equal(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8")).engines.node, ">=22.13");
});

test("what is typed wrong is named, together with what to do", () => {
  const dir = folder("typing", { "unhusk.json": plan }), empty = folder("nothing", { "a/b": "" });
  for (const [args, says] of [
    [["recrod"], /^unhusk: there is no command "recrod"\. Run: npx unhusk --help\n$/],
    [["toString"], /there is no command "toString"/],
    [["record", "--size"], /record does not take --size. Run: npx unhusk --help/],
    [["check", "--force"], /check does not take --force/],
    [["report", "--json"], /report does not take --json/],
    [["scan", "--runs", "2"], /scan does not take --runs/],
    [["init", "app", "--reason", "why"], /init does not take --reason/],
    [["record", "--flow", "a"], /^unhusk: there is no option --flow\. Run: npx unhusk --help\n$/],
    [["record", "--", "--flow"], /"--flow" is one word too many for record/],
    [["accept", "a/0", "--reason", "The", "new", "font"], /"new" is one word too many for accept/],
    [["accept", "a/0", "--reason"], /--reason/],
    [["check", "-C", empty], /there is no .*unhusk\.json\. Run: npx unhusk init path\/to\/electron-app\. If it is in another folder, name that with -C\n$/],
    [["scan", empty], /has no package\.json\. Which app\? npx unhusk scan path\/to\/electron-app\n$/],
  ]) {
    const { code, said } = unhusk(...args, { cwd: dir });
    assert.equal(code, 2, args.join(" "));
    assert.match(said, says);
    assert.doesNotMatch(said, /\n\s+at /);
  }
});

test("a mistake is told without a stack, and one of unhusk itself with it", () => {
  const broken = unhusk("scan", folder("broken", { "package.json": "{" }));
  assert.equal(broken.code, 2);
  assert.match(broken.said, /package\.json is not valid JSON/);
  assert.doesNotMatch(broken.said, /\n\s+at /);
  // Something that unhusk counts on is missing.
  const own = unhusk("check", "-C", folder("odd", { "unhusk.json": plan }), { env: { ...process.env, NODE_OPTIONS: "--import=data:text/javascript,Object.entries=null" } });
  assert.equal(own.code, 2);
  assert.match(own.said, /a mistake in unhusk itself[^]*Object\.entries[^]*\n\s+at /);
});
