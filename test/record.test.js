// The recorder's exam, with a real Electron and hidden windows.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { comparePixels } from "../src/diff.js";
import { check } from "../src/check.js";
import { loadPlan, parseStep } from "../src/plan.js";
import { decode } from "../src/png.js";
import * as recorder from "../src/record.js";

/** One place for each core. With all apps open at once, a small computer is so slow that some give up on their window. */
let places = os.availableParallelism();
const waiting = [];
const inTurn = (work) => async (...a) => {
  while (!places) await new Promise((go) => waiting.push(go));
  places--;
  return work(...a).finally(() => (places++, waiting.shift()?.()));
};
const record = inTurn(recorder.record), runApp = inTurn(recorder.runApp);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "unhusk-test-"));
const dir = path.join(root, "app");
const seen = (flow, of = "app") => JSON.parse(fs.readFileSync(path.join(root, of, "recording", flow, "seen.json"), "utf8"));
const words = (look) => look.text.map((t) => t.text);
let lock, hung, stopped, opened, port, waits, clicked, systems;

/** Puts one of the apps in fixtures/ into a folder of its own. */
function placed(name, plan, as = name) {
  const file = path.join(root, as, "unhusk.json");
  fs.cpSync(path.join(import.meta.dirname, "fixtures", name), path.join(root, as, "app"), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ app: "app", electron: createRequire(import.meta.url)("electron"), ...plan }));
  return file;
}
const said = {};
const recorded = (name, plan, as = name) => record(loadPlan(placed(name, plan, as)), (line) => (said[as] = `${said[as] ?? ""}${line}\n`));

const stuck = { flows: { a: [] } };
const childOf = (name) => path.join(root, name, "app/child");
/** Whether the program that the stuck app started is there. What was stopped goes away in its own time. */
async function gone(name) {
  const pid = Number(fs.readFileSync(childOf(name), "utf8"));
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}
/** Runs `unhusk record` on the app that never lets go, and stops it as Ctrl+C does. */
async function interrupted() {
  placed("stuck", stuck, "interrupted");
  const p = spawn(process.execPath, [path.join(import.meta.dirname, "../bin/unhusk.js"), "record", "-C", path.join(root, "interrupted")], { stdio: "ignore" });
  const closed = once(p, "close");
  // The file is there a moment before the number in it.
  while (!fs.statSync(childOf("interrupted"), { throwIfNoEntry: false })?.size && p.exitCode === null) await new Promise((r) => setTimeout(r, 20));
  p.kill("SIGINT");
  return (await closed)[0];
}

before(async () => {
  const clock = recorded("clock", {
    window: { width: 400, height: 600 }, targets: Object.fromEntries(["go", "leave", "reach", "busy", "fail"].map((id) => [id, `#${id}`])),
    flows: { all: ["click go", "wait 4s", "wait 1m", "click go"], leave: ["click leave", "wait 10s"], reach: ["click reach", "wait 3s"], busy: ["click busy", "click fail"] },
  });
  hung = runApp(loadPlan(placed("stuck", stuck)), { timeout: 8000 }).catch((e) => e);
  opened = ["Main", "Nothing", undefined].map((match) => {
    const plan = loadPlan(placed("splash", { flows: { a: Array(4).fill("wait 10s") }, window: { match } }, `splash-${match}`)), out = path.join(plan.dir, "seen.json");
    return runApp(plan, { patience: match === "Nothing" ? 5 : 20, steps: plan.flows[0].steps, shots: plan.dir, out }).then(({ moves }) => ({ moves, looks: JSON.parse(fs.readFileSync(out, "utf8")).map(words) }), (e) => e.message);
  });
  stopped = interrupted();
  /** What an app shows when this is what its main process does. */
  const shows = (as, main, patience = 20, settings = {}) => {
    const plan = loadPlan(placed("tray", { flows: { a: [] }, ...settings }, as)), out = path.join(plan.dir, "seen.json");
    fs.writeFileSync(path.join(plan.app, "main.js"), `import { app, BrowserWindow, nativeImage, nativeTheme, Tray } from "electron";
      const page = (win, name) => win.loadURL(\`data:text/html,<p>\${encodeURIComponent(name)}</p><script>document.body.append(matchMedia("(prefers-color-scheme: dark)").matches ? "Dark" : "Light")</script>\`);
      app.on("ready", () => { ${main} });`);
    return runApp(plan, { patience, shots: plan.dir, out }).then(() => words(JSON.parse(fs.readFileSync(out, "utf8"))[0]), (e) => e.message);
  };
  const tray = (as, main, patience) => shows(as, `const icon = new Tray(nativeImage.createEmpty()); ${main}`, patience);
  // The theme and the language that the main process gets from the system.
  const asks = `const was = nativeTheme.themeSource; nativeTheme.themeSource = "system";
    page(new BrowserWindow(), [was, nativeTheme.themeSource, nativeTheme.shouldUseDarkColors, new Date(Date.UTC(2026, 0, 31, 12)).toLocaleDateString(), process.platform === "darwin" ? app.getPreferredSystemLanguages() : ""].join(" "));`;
  systems = [shows("system", asks), shows("system-dark", asks, 20, { dark: true, locale: "de-DE" })];
  clicked = [
    tray("with-helper", 'page(new BrowserWindow({ show: false }), "Helper"); icon.on("click", () => page(new BrowserWindow(), "Popover"));'),
    tray("filled-later", 'const win = new BrowserWindow({ show: false }); icon.on("click", () => (page(win, "Popover"), win.show()));'),
    tray("menu-only", "", 4),
    tray("left-empty", 'page(new BrowserWindow({ show: false }), "Helper"); new BrowserWindow();', 4),
  ];
  // Both windows are shown at once, and the first one waits for its page.
  const two = placed("narrow", { flows: { a: [], b: [] } }, "two");
  fs.writeFileSync(path.join(root, "two/app/main.js"), `const { app, BrowserWindow, session } = require("electron");
    app.whenReady().then(() => {
      session.defaultSession.webRequest.onBeforeRequest((d, go) => setTimeout(go, d.url.endsWith("/index.html") ? 1500 : 0, {}));
      new BrowserWindow().loadFile("index.html");
      new BrowserWindow().loadURL("data:text/html,<p>Second</p>");
    });`);
  const both = record(loadPlan(two), (line) => (said.two = `${said.two ?? ""}${line}\n`));
  // A frame from another site, one that may do little, and after a click another one that takes its time.
  const frames = placed("narrow", { targets: { more: "#more" }, flows: { a: ["wait 1s", "click more"] } }, "frames");
  fs.writeFileSync(path.join(root, "frames/app/main.js"), `const { app, BrowserWindow } = require("electron");
    const server = require("node:http").createServer((_q, r) => setTimeout(() => (r.setHeader("content-type", "text/html"), r.end("<body style='background: #0f0'>")), 700));
    server.listen(0, "127.0.0.1", () => app.whenReady().then(() => new BrowserWindow().loadFile("index.html", { query: { from: \`http://127.0.0.1:\${server.address().port}/\` } })));`);
  fs.writeFileSync(path.join(root, "frames/app/index.html"), `<meta charset="utf-8"><style>iframe { display: block; width: 100px; height: 50px }</style><button id="more">More</button>
    <iframe sandbox srcdoc="<body style='background: #0f0'>"></iframe>
    <script>const add = () => document.body.append(Object.assign(document.createElement("iframe"), { src: new URLSearchParams(location.search).get("from") })); add(); more.onclick = add;</script>`);
  const framed = record(loadPlan(frames), (line) => (said.frames = `${said.frames ?? ""}${line}\n`));
  // A GIF of two frames, and drawings that move by themselves.
  const gif = Buffer.from(`47494638396101000100910000ff00000000ffffffff00000021ff0b4e45545343415045322e300301000000${["44", "4c"].map((x) => `21f90404050000002c0000000001000100000202${x}0100`).join("")}3b`, "hex").toString("base64");
  const bar = (id, top, how) => `<svg id="${id}" style="top: ${top}px" width="200" height="10"><rect height="10" width="0"><animate attributeName="width" ${how}/></rect></svg>`;
  const drawings = placed("narrow", { targets: { more: "#more" }, flows: { a: ["click more", "wait 1s", "wait 20s"] } }, "drawings");
  fs.writeFileSync(path.join(root, "drawings/app/index.html"), `<!doctype html><style>body { margin: 0 } svg, img { position: absolute; left: 0 } #more { margin: 100px 0 }</style>
    <img src="data:image/gif;base64,${gif}" width="200" height="10" style="top: 0"><button id="more">More</button>
    ${bar("endless", 10, 'values="50;200;50" dur="1s" repeatCount="indefinite"')}${bar("stopped", 20, 'values="25;200" dur="1s"')}${bar("asked", 30, 'values="0;200" dur="1.5s" begin="indefinite" fill="freeze"')}
    <script>const $ = (id) => document.getElementById(id); $("stopped").pauseAnimations();
    $("more").onclick = () => { $("asked").querySelector("animate").beginElement(); document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(bar("short", 40, 'values="0;200" dur="1.5s" fill="freeze"') + bar("long", 50, 'values="0;200" dur="10s" fill="freeze"'))}); };</script>`);
  const drawn = record(loadPlan(drawings), () => {});
  const early = placed("tray", { flows: { a: [] } }, "early");
  fs.writeFileSync(path.join(root, "early/app/main.js"), 'import { app } from "electron";\nawait app.whenReady();');
  waits = runApp(loadPlan(early), { patience: 3 }).catch((e) => e.message);
  const large = placed("narrow", { flows: { a: [] } }, "large");
  fs.writeFileSync(path.join(root, "large/app/many.js"), Array.from({ length: 5000 }, (_, i) => `function many${i}() {}`).join("\n"));
  fs.appendFileSync(path.join(root, "large/app/index.html"), '<script src="many.js"></script>');
  const many = record(loadPlan(large), () => {});
  const helpers = recorded("helpers", { window: { width: 300, height: 200 }, targets: { add: "#add", ask: "#ask" }, flows: { ask: ["click add", "wait 5m", "click ask"] } });
  const signin = recorded("signin", { targets: { name: "#name" }, flows: { "sign in": ["click name", "type helo wrlod ", "press Enter", "wait 2s"] } });
  const lists = recorded("lists", {
    window: { width: 400, height: 240 },
    port: { check: path.join(import.meta.dirname, "fixtures/port.js"), args: ["--fault-file", "fault.txt"] },
    flows: { a: [] },
  }, "list-markers");
  // A port that nothing else has, also not these tests when they run twice at the same time.
  const free = net.createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  ({ port } = free.address());
  await new Promise((done) => free.close(done));
  const files = (as, list) => (fs.mkdirSync(path.join(root, as, "app"), { recursive: true }), Object.entries(list).forEach(([f, what]) => fs.writeFileSync(path.join(root, as, "app", f), what)));
  files("server", { port: String(port) });
  files("server-here", { port: String(port), here: "" });
  // Both want this port, so the second one waits for the first.
  const server = recorded("server", { flows: { a: ["wait 1s"], b: ["wait 1s"] } }).then(() => recorded("server", { flows: { a: [], b: [] } }, "server-here"));
  const start = recorded("tray", { window: { width: 200, height: 100 }, timezone: "Asia/Tokyo", targets: { far: "#far" }, flows: { start: ["wait 1s", "click far"] } });
  await recorded("app", {
    window: { width: 300, height: 480 },
    targets: { inside: ".inside", ...Object.fromEntries(["field", "ask", "reach", "throw", "save", "time", "never", "next", "soon"].map((id) => [id, `#${id}`])) },
    flows: {
      keys: ["click field", "type aB1", "press Escape"], "same keys": ["click field", "type aB1", "press Escape"], shadow: ["click inside"], "slow answer": ["click ask"],
      reach: ["click reach"], throws: ["click throw"], long: ["wait 1h"], save: ["wait 1s", "click save"], time: ["wait 5s", "click time"], next: ["wait 10s", "click next", "wait 3s"], soon: ["click soon", "wait 5s"], never: ["click never"],
    },
  });
  await Promise.all([start, both, framed, drawn, clock, many, helpers, signin, lists, server]);
  lock = JSON.parse(fs.readFileSync(path.join(dir, "recording/lock.json"), "utf8"));
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("a menu bar app opens its window, no window shows, and its main process is in the same place", () => assert.deepEqual(words(seen("start", "tray")[0]), ["kept hidden in Asia/Tokyo", "Far"]));

test("the icon of a menu bar app is clicked when no window shows, and only then is that said", async () => {
  const [helper, later, menu, blank] = await Promise.all(clicked);
  assert.deepEqual([helper, later], [["Popover", "Light"], ["Popover", "Light"]]);
  assert.match(menu, /^the app opened no window within 4 s, also not after a click on its tray icon\./);
  assert.match(blank, /^the window that the app shows was still empty after 4 s\. /);
});

test("of two windows the one that the app shows first is recorded, however slow its page is, and the other one is named", () => {
  for (const flow of ["a", "b"]) assert.ok(!words(seen(flow, "two")[0]).includes("Second"), words(seen(flow, "two")[0]).join("|"));
  assert.match(said.two, /The app shows other windows too, which are in no picture: data:text\/html,<p>Second<\/p>\. To record one of them, set "window": \{ "match"/);
});

test("the system that an app asks about is the one in unhusk.json, and not this computer", async () => {
  const mac = (s) => (process.platform === "darwin" ? ` ${s}` : "");
  assert.deepEqual(await Promise.all(systems), [[`system system false 1/31/2026${mac("en-US")}`, "Light"], [`system system true 31.1.2026${mac("de-DE")}`, "Dark"]]);
});

test("an app that Electron itself would never open is told why", async () => assert.match(await waits, /^the app's main file had not loaded after 3 s.*"await app\.whenReady\(\)" at its top level waits for ever/));

test("on a page that is zoomed in, things are where a person sees and clicks them", () => {
  const { size, zoom, elements, text } = seen("start", "tray")[2];
  assert.deepEqual([size, zoom, elements.find((e) => e.path === "#far").rect], [[200, 100], 1.25, [150, 80, 50, 20]]);
  assert.equal(text[0].text, "Clicked at 140, 72");
});

test("typing sends real keys", () => {
  const looks = seen("keys");
  assert.ok(words(looks[2]).includes("KeyA KeyB Digit1"), words(looks[2]).join("|"));
  assert.ok(words(looks[3]).includes("KeyA KeyB Digit1 Escape"));
});

test("shadow roots and slots are read and clicked", () => {
  const [a, b] = seen("shadow").map(words);
  assert.ok(a.includes("In the shadow") && a.includes("Slotted"), a.join("|"));
  assert.ok(b.includes("Pressed"), b.join("|"));
});

test("text is read as a person sees it", () => {
  const t = words(seen("keys")[0]);
  for (const x of ["Without a box", "but not this", "İZİN", "PLAIN"]) assert.ok(t.includes(x), `${x} is not in ${t.join("|")}`);
  for (const x of ["Hidden", "Clear", "Folded", "away", "Skipped"]) assert.ok(!t.includes(x), x);
});

test("a text in capitals is read with the letters that the browser draws", () => {
  const t = words(seen("keys")[0]).join("|");
  assert.ok(t.includes("Istanbul Sign-In (Once) File.Txt Don't|F|ou|nd|3|items"), t);
});

test("texts that run from right to left say so", () => {
  const right = seen("keys")[0].text.filter((t) => t.rtl);
  assert.deepEqual(right.map((t) => t.text), ["7", "/", "9"]);
  assert.ok(right[0].rect[0] > right[2].rect[0], JSON.stringify(right));
});

test("text that a stylesheet places freely has its place", () => {
  const { text, elements } = seen("keys")[0], [x, y] = elements.find((e) => e.path === "#sale").rect;
  assert.deepEqual(text.find((t) => t.text === "Sale").rect, [x + 1 + 100 - 4 - 40, y + 1 - 3, 40, 12]);
});

test("a shadow or an outline alone is written down, and what a stylesheet puts before and after an element", () => {
  const { elements } = seen("keys")[0], [shade, line, dot, tick, house, plain] = ["shade", "line", "dot", "tick", "house", "plain"].map((id) => elements.find((e) => e.path === `#${id}`));
  assert.deepEqual([shade.shadow, line.outline, line.outlineOffset], ["rgb(1, 2, 3) 0px 1px 2px 0px", "2px solid rgb(4, 5, 6)", "3px"]);
  assert.deepEqual([dot.before.rect, dot.before.background, dot.before.radius, dot.after], [[dot.rect[0] + 2, dot.rect[1] + 1, 6, 6], "rgb(7, 8, 9)", "3px", undefined]);
  assert.deepEqual([tick.after.size, tick.after.border.map((b) => b[0]), tick.after.transform], [[7, 10], [0, 2, 2, 0], "matrix(0, 1, -1, 0, 0, 0)"]);
  assert.deepEqual([house.before.content, house.before.color], ['"\\e014"', "rgb(10, 11, 12)"]);
  assert.equal(plain, undefined);
  assert.equal(elements.find((e) => e.before?.content === '"New "')?.after.content, '" of two" / "spoken"');
  // The ring around what has the focus is an outline.
  assert.match(seen("keys")[1].elements.find((e) => e.path === "#field").outline, /^\d+px auto rgb/);
});

test("words the browser adds are read", () => {
  const t = words(seen("keys")[0]);
  for (const x of ["Izmir", "Submit", "03/05/2024", "02:30 PM", "March 2024", "03/05/2024, 02:30 PM"]) assert.ok(t.includes(x), `${x} is not in ${t.join("|")}`);
  assert.ok(t.join(" ").includes("New row of two"), t.join("|"));
  for (const x of ["Ankara", "spoken"]) assert.ok(!t.join(" ").includes(x), x);
  // Those of an empty field are only written down: Rune does not tell what its fields say.
  assert.ok(!t.includes("Your name") && seen("keys")[0].elements.some((e) => e.placeholder === "Your name"));
});

test("ordered list markers keep their browser positions, bullets stay in the picture, and check catches a wrong number", async () => {
  const look = seen("a", "list-markers")[0], markers = look.text.filter((t) => /^(?:\p{N}+|\p{L}+)[.)]$/u.test(t.text));
  assert.deepEqual(markers.map((t) => t.text), ["3.", "4.", "I.", "II.", "7."]);
  for (const word of ["Third item", "Fourth item", "Roman first", "Roman second", "Bullet first", "Bullet second", "Visible row"])
    assert.ok(look.text.some((t) => t.text === word), `${word} is missing from ${words(look).join("|")}`);
  assert.ok(!look.text.some((t) => t.text === "Clipped row" || t.text === "8."));
  assert.ok(!look.text.some((t) => t.text === "•"));
  const firstItem = look.text.find((t) => t.text === "Third item"), firstMarker = markers[0];
  assert.ok(firstMarker.rect[2] > 0 && firstMarker.rect[3] > 0, JSON.stringify(firstMarker));
  assert.ok(firstMarker.rect[0] < firstItem.rect[0] && firstMarker.rect[0] + firstMarker.rect[2] <= firstItem.rect[0] + 1, JSON.stringify([firstMarker, firstItem]));

  const plan = loadPlan(path.join(root, "list-markers", "unhusk.json")), fault = path.join(root, "list-markers", "fault.txt");
  fs.writeFileSync(fault, "none");
  assert.equal((await check(plan)).verdict, "same");
  fs.writeFileSync(fault, "wrong list number");
  const wrong = await check(plan);
  assert.equal(wrong.verdict, "different");
  assert.ok(wrong.looks[0].text.missing.includes("3."), JSON.stringify(wrong.looks[0].text));
  assert.ok(wrong.looks[0].text.extra.includes("9."), JSON.stringify(wrong.looks[0].text));
});

test("text scrolled or cut out of sight is not read", () => {
  const t = words(seen("keys")[0]);
  for (const x of ["In sight", "Also in sight", "On top"]) assert.ok(t.includes(x), `${x} is not in ${t.join("|")}`);
  // The last one is an icon: its font draws a house for the word.
  for (const x of ["Below the edge", "For screen readers", "home"]) assert.ok(!t.includes(x), x);
});

test("a slow answer from the main process is waited for", () => assert.ok(words(seen("slow-answer")[1]).includes("Answered")));

test("animations are asked to be still, as in the port", () => assert.ok(words(seen("keys")[0]).includes("Still")));

test("the first page hears once that it is there, and is the first", () => assert.equal(words(seen("keys")[0])[3], "Ready. Told once."));

test("time waits for an answer, however long it really takes", () => assert.ok(words(seen("save")[2]).includes("Saved at 12:00:01.000, closed at 12:00:01.400"), words(seen("save")[2]).join("|")));

test("page, preload and frames share one clock", () => {
  // Before Electron 35 a frame keeps the real one: see docs/limits.md.
  const frame = parseInt(lock.versions.electron) < 35 ? "\\d+" : 5;
  assert.match(words(seen("time")[2]).join("|"), new RegExp(`Page 12:00:05\\.000, preload 12:00:05 5, frame ${frame}, 12:00:05 PM`));
  if (frame === 5) has(seen("time")[2], "A frame opened at 12:00:05");
});

test("what a frame does outside the window is noted", () => assert.deepEqual(seen("time")[1].effects.map((e) => e.kind), ["open-dialog"]));

test("the next page goes on where the one before it was left", () => {
  assert.deepEqual(words(seen("next")[2]), ["Opened at 12:00:10, page 2", "0 ticks"]);
  assert.deepEqual(words(seen("next")[3]), ["Opened at 12:00:10, page 2", "3 ticks, 12:00:13"]);
  // It opens by itself in the middle of a wait.
  assert.deepEqual(words(seen("soon")[2]), ["Opened at 12:00:02, page 2", "3 ticks, 12:00:05"]);
});

test("of several windows the right one is recorded, and what went wrong names the others", async () => {
  const [main, nothing] = await Promise.all(opened);
  assert.deepEqual([main.looks[0], main.moves], [["Main"], []]);
  assert.match(nothing, /no window's address contains "Nothing", which is window\.match in unhusk\.json\. The app opened: data:text\/html,<title>(Starting|Main)</);
});

test("when the window closes, the recording goes on in the next one, and says so", async () => {
  const { looks, moves: [[from, to]] } = await opened[2];
  assert.deepEqual([looks[0], looks.at(-1), from.includes("Starting"), to.includes("Main")], [["Starting"], ["Main"], true, true]);
  const [login, , , home, later] = seen("sign-in", "signin");
  has(home, "Hello helo wrlod, page 1", "0 ticks");
  assert.deepEqual([login.elements.at(-1).placeholder, words(later)], ["Your name", ["Hello helo wrlod, page 1", "2 ticks at 12:00:03, page 2"]]);
  assert.match(said.signin, /A window closed:\n  app\/login\.html closed during "sign in", and the recording went on in app\/home\.html\?name=helo%20wrlod\nIf the first/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "signin/recording/lock.json"), "utf8")).unreached, ["home.html:6 neverCalled"]);
});

test("a word that the system does not know gets no red line", () => {
  // Which words those are depends on its languages, and the line comes at a time of its own.
  const { data } = decode(fs.readFileSync(path.join(root, "signin/recording/sign-in/2.png")));
  // The edges of letters may be a little reddish too, where each pixel is drawn in three parts.
  for (let i = 0; i < data.length; i += 4) assert.ok(data[i] - Math.max(data[i + 1], data[i + 2]) < 130, `a red pixel: ${[...data.subarray(i, i + 3)]}`);
});

const has = (look, ...all) => all.forEach((x) => assert.ok(words(look).includes(x), `"${x}" is not in ${words(look).join(" | ")}`));

test("a window that no one sees is not the one to record", () => has(seen("ask", "helpers")[0], "Add"));

test("another window and a <webview> live on the clock of the page they work for", () => {
  const looks = seen("ask", "helpers");
  has(looks[0], "Ready", "No sum");
  has(looks[1], "The sum is 6", "No news");
  has(looks[2], "5 minutes at 12:05:00");
  has(looks[3], "200 wide, 5 minutes");
  const { width, data } = decode(fs.readFileSync(path.join(root, "helpers/recording/ask/3.png"))), at = (150 * 2 * width + 100 * 2) * 4;
  assert.deepEqual([...data.subarray(at, at + 3)], [255, 204, 0]);
});

test("a file that comes in the middle of a long wait comes at once", () => has(seen("ask", "helpers")[2], "Loaded at 01:00.000"));

test("a page that lies over the window's own is in no picture, which is said", () => assert.match(said.helpers, /lays other pages over its window .*: app\/inner\.html\./));

test("an app that needs a port for itself is recorded one flow at a time", () => {
  for (const as of ["server", "server-here"]) for (const flow of ["a", "b"]) assert.deepEqual(words(seen(flow, as)[0]), ["My own server"]);
  assert.match(said.server, /The app starts Electron.*, so its flows are recorded one at a time\./i);
  assert.ok(said["server-here"].includes(`The app listens on port ${port}, so its flows are recorded one at a time.`), said["server-here"]);
});

test("a page that opens by itself opens when it was asked to, with no frame in it either", () => assert.deepEqual(words(seen("leave", "clock")[2]), ["Opened at 12:00:02", "8 seconds"]));

test("the clock waits for every answer, so what asks again and again does so on time", () => {
  const [, , first, minute] = seen("all", "clock");
  has(first, "invoked 5 times", "fetched 5 times", "saved 5 times");
  has(minute, "invoked 65 times", "fetched 65 times", "saved 65 times");
});

test("what the main process or a worker sends by itself has a moment to arrive", () => {
  const [open, went] = seen("all", "clock");
  has(open, "3 notes");
  has(went, "5 results", "Counted");
});

test("the app hears that its window is shown, and believes that it has the focus", () => {
  has(seen("all", "clock")[0], "shown");
  has(seen("all", "clock")[1], "has the focus");
});

test("timers fall where they should, between promises, whole milliseconds and those of the preload", () => {
  const [, went, later] = seen("all", "clock");
  has(went, "whole true", "a1a2a3a4a5");
  has(later, "100 steps in 3000", "aborted after 2000", "posted after 2000");
  const drawn = Number(words(later).find((w) => w.endsWith(" frames"))?.split(" ")[0]);
  assert.ok(drawn >= 58 && drawn <= 68, `${drawn} frames in a second`);
});

test("animations keep to the clock, in shadow roots too", () => {
  const [open, went, later, minute] = seen("all", "clock");
  has(open, "Item", "In the shadow");
  has(went, "Your file was saved", "Copied!", "Slide 1");
  assert.ok(!words(went).includes("Item"));
  has(later, "Your file was saved", "Slide 3", "Faded in");
  assert.ok(!words(later).includes("Copied!"));
  has(minute, "Slide 31");
  assert.ok(!words(minute).includes("Your file was saved"));
});

test("drawings that move by themselves keep to the clock too, and a GIF stands still", () => {
  const all = [0, 1, 2, 3].map((i) => {
    const { width, data } = decode(fs.readFileSync(path.join(root, `drawings/recording/a/${i}.png`)));
    /** How many points of the bar that begins at `top` are there, and whether the first one is red. */
    const row = (top) => Array.from({ length: 200 }, (_, x) => data.subarray(((top + 5) * 2 * width + x * 2) * 4).subarray(0, 3)), long = (top) => row(top).filter(([, g]) => g < 128).length;
    return { gif: [...row(0)[100]], endless: long(10), stopped: long(20), asked: long(30), short: long(40), long: long(50) };
  });
  for (const { gif } of all) assert.deepEqual(gif, [255, 0, 0]);
  // What never ends is at its beginning, and what takes up to two seconds at its end. The rest is where it is.
  assert.deepEqual(all.map((x) => [x.endless, x.stopped, x.asked, x.short]), [[50, 25, 0, 0], [50, 25, 200, 200], [50, 25, 200, 200], [50, 25, 200, 200]]);
  assert.deepEqual(all.map((x) => x.long).map((x, i) => Math.abs(x - [0, 12.5, 32.5, 200][i]) < 2), [true, true, true, true], all.map((x) => x.long).join());
});

test("an event is as old as the clock says", () => {
  has(seen("all", "clock")[1], "1 clicks");
  has(seen("all", "clock")[4], "2 clicks");
});

test("a page that waits by reading the clock gets on, and hears of its own errors", () => {
  const [, busy, fail] = seen("busy", "clock");
  has(busy, "Done for 500", "All good");
  has(fail, "Went wrong: Uncaught Error: in a timer");
  assert.ok(fail.errors.some((e) => e.startsWith("Error: in a timer")), fail.errors.join());
});

test("an app that handles its errors goes on, and so does the recording", () => assert.ok(seen("busy", "clock")[0].errors.some((e) => e.includes("handled by the app"))));

test("a date from elsewhere is a date", () => has(seen("reach", "clock")[1], "dates are dates"));

const held = (kind) => seen("reach", "clock")[1].effects.filter((e) => e.kind === kind).map((e) => e.message ?? e.path).sort();

test("a download ends up in the temporary folder, wherever the app wants it", () => {
  assert.deepEqual(held("download"), ["notes.txt"]);
  assert.ok(!fs.existsSync(path.join(root, "clock/app/downloaded.txt")));
});

test("the main process, the preload and the page share a clipboard, which is not the person's", () => {
  assert.deepEqual(held("copy"), ["text: Selected", "text: from the main process"]);
  has(seen("reach", "clock")[1], "pasted from the main process");
});

test("a sound is not heard, but the app is told that it plays, and when it ends", () => {
  const [, went, later] = seen("reach", "clock");
  assert.equal(held("sound").length, 1);
  has(went, "Playing");
  has(later, "Ended");
});

test("a picker that the app opens is noted", () => assert.deepEqual(held("picker"), ["color", "date"]));

test("a permission that the app asks for is noted and refused", () => {
  assert.deepEqual(held("permission"), ["camera or microphone"]);
  has(seen("reach", "clock")[1], "NotAllowedError");
});

test("the functions of a page with an address of its own are listed", () => {
  const { unreached, elsewhere } = JSON.parse(fs.readFileSync(path.join(root, "clock/recording/lock.json"), "utf8"));
  assert.ok(unreached.includes("home.js:5 neverCalled"), unreached.join("\n"));
  // What ran on a page counts, also when it opened another one and took that along.
  assert.deepEqual(unreached.filter((f) => f.startsWith("index.js:")), []);
  assert.deepEqual(elsewhere, []);
});

test("an app may have more functions than fit into a pipe", () => {
  const { functions, unreached } = JSON.parse(fs.readFileSync(path.join(root, "large/recording/lock.json"), "utf8"));
  assert.ok(functions > 5000 && unreached.includes("many.js:5000 many4999"), `${functions} functions`);
});

test("the same steps give the same recording", () => {
  assert.deepEqual(seen("keys"), seen("same-keys"));
  const picture = (flow, i) => decode(fs.readFileSync(path.join(dir, "recording", flow, `${i}.png`)));
  for (const i of [0, 1, 2, 3]) {
    const { pixels, blocks } = comparePixels(picture("keys", i), picture("same-keys", i), 2);
    assert.equal(pixels, 0, `look ${i} differs at ${blocks.map((b) => `${b.x}, ${b.y}`).join("; ")}`);
  }
});

test("frames from another site are in the picture, and nobody is told that they are missing", () => {
  const looks = seen("a", "frames");
  assert.deepEqual(looks.map((l) => l.late), [undefined, undefined, undefined]);
  assert.doesNotMatch(said.frames, /still loading/);
  for (const [i, many] of [[0, 2], [2, 3]]) {
    const { width, data } = decode(fs.readFileSync(path.join(root, `frames/recording/a/${i}.png`))), all = looks[i].elements.filter((e) => e.tag === "iframe");
    assert.equal(all.length, many);
    for (const { rect: [x, y, w, h] } of all) {
      const at = (Math.round(y + h / 2) * 2 * width + Math.round(x + w / 2) * 2) * 4;
      assert.deepEqual([...data.subarray(at, at + 3)], [0, 255, 0], `look ${i}, the frame at ${x}, ${y}`);
    }
  }
});

test("what is never answered is left behind, and said so", () => assert.ok(seen("never")[1].late));

test("the recording touches nothing outside itself", () => {
  const { effects } = seen("reach")[1];
  assert.deepEqual(effects.map((e) => e.kind).sort(), ["copy", "copy", "copy", "download", "menu", "open-dialog", "open-url", "open-url", "open-window", "relaunch", "speech", "trash"]);
  assert.deepEqual(effects.filter((e) => e.kind === "copy").map((e) => e.message).sort(), ["text: Still", "text: copied by the app", "text: copied by the page"]);
  assert.ok(words(seen("reach")[1]).includes("copied by the page"));
  assert.ok(!JSON.stringify(effects).includes(root), "a path of this machine is in the recording");
  assert.ok(fs.existsSync(path.join(dir, "app/main.js")));
  assert.ok(!fs.existsSync(path.join(os.homedir(), "unhusk-recorder-exam.txt")));
});

test("a recording that fails leaves the old one alone", async () => {
  const file = path.join(dir, "unhusk.json"), before = fs.readFileSync(file, "utf8");
  const lockFile = path.join(dir, "recording/lock.json"), old = fs.readFileSync(lockFile, "utf8");
  const p = JSON.parse(before);
  Object.assign(p.targets, { gone: "#gone", odd: "#:r1:", hidden: "[type=file]", city: "#city" });
  await Promise.all(Object.entries({ gone: /flow "broken": step 1 \(click gone\): target "gone": nothing matches #gone/, odd: /target "odd": #:r1: is not a valid CSS selector$/, hidden: /\(\[type=file\]\) is hidden/, city: /opens a panel of the system.*press Tab/ }).map(async ([target, says]) => {
    fs.writeFileSync(`${file}.${target}`, JSON.stringify({ ...p, flows: { broken: [`click ${target}`] } }));
    const plan = loadPlan(`${file}.${target}`);
    await assert.rejects(record({ ...plan, recording: target === "gone" ? plan.recording : `${plan.recording}-${target}` }, () => {}), says);
  }));
  assert.equal(fs.readFileSync(lockFile, "utf8"), old);
  assert.ok(!fs.existsSync(path.join(dir, "recording.new")));
});

test("a step that would open a panel of the system is refused", async () => {
  const plan = loadPlan(path.join(root, "clock/unhusk.json"));
  await Promise.all(Object.entries({ "press Tab, press Space": /"press Space" opens a panel.*first letters/, "click day, press Space": /"press Space" opens a panel.*type the date/, "click day, type 5 6": /"press Space" opens a panel.*without spaces/, "click wide": /"wide" opens a panel.*type the date/, "click colour": /"colour" opens a panel/ }).map(async ([flow, says], i) => {
    const shots = fs.mkdtempSync(path.join(root, "panel-"));
    const steps = flow.split(", ").map(parseStep).map((s) => ({ ...s, selector: s.target && `#${s.target}` }));
    await assert.rejects(runApp(plan, { steps, shots, out: path.join(shots, "seen.json") }), says);
  }));
});

test("an app that hangs is stopped, with what it started", { skip: process.platform === "win32" }, async () => {
  assert.match((await hung).message, /the app hung and was stopped after 9 s/);
  assert.ok(await gone("stuck"));
});

test("whoever stops unhusk stops the app too, and nothing is left behind", { skip: process.platform === "win32" }, async () => {
  assert.equal(await stopped, 130);
  assert.ok(await gone("interrupted"));
  assert.deepEqual(fs.readdirSync(path.join(root, "interrupted")).sort(), ["app", "unhusk.json"]);
});

test("errors of the app itself are kept", () => {
  for (const said of ["broken on purpose", "main process: Error: rejected on purpose", "main process: Error: thrown on purpose"]) assert.ok(lock.errors.some((e) => e.includes(said)), JSON.stringify(lock.errors));
  // Electron says so itself when it notices that a question will never be answered. That may be too late.
  assert.equal(lock.errors.filter((e) => !e.includes("reply was never sent")).length, 3 + 8, JSON.stringify(lock.errors));
  assert.match(said.app, new RegExp(`The app itself threw errors while it was recorded:\\n(  .*\\n){8}  and ${lock.errors.length - 8} more, in recording/lock\\.json\\n`));
});

test("the hosts and functions of both processes are listed", () => {
  assert.deepEqual(lock.hosts, ["127.0.0.1:48101", "127.0.0.1:48102", "127.0.0.1:48103"]);
  for (const f of [/^index\.html:\d+ .*onclick/, /^main\.js:\d+ .*app\.quit/]) assert.ok(lock.unreached.some((u) => f.test(u)), lock.unreached.join("\n"));
  assert.deepEqual(lock.minified, ["library.min.js"]);
});
