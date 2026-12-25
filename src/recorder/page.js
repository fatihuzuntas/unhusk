// One page of the app. This gets it ready before its first file loads, moves its clock, clicks and
// types in it, and says what it shows.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { KEYS } from "../plan.js";
import { UNSEEN, board, divert, holdShell, note, noteLink, noted } from "./held.js";
import { startReach } from "./reach.js";

const electron = createRequire(import.meta.url)("electron");
const { app, ipcMain } = electron;
const file = (name) => fs.readFileSync(path.join(import.meta.dirname, name), "utf8");
const [CLOCK, INSIDE, LOOK] = ["clock.js", "inside.js", "look.js"].map(file);
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
/** What an evaluation says when the page it was sent to is being replaced by another. */
const GONE = /navigated or closed|context was destroyed|Cannot find (default execution )?context|__unhusk is not defined/;
/** A list marker counts as text only where the item would be seen by the page's normal walk. */
const MARKER_VISIBLE = `function ([x, y, width, height]) {
  const inside = (left, top, right, bottom) => Math.min(x + width, right) - Math.max(x, left) > 1 && Math.min(y + height, bottom) - Math.max(y, top) > 1;
  if (!inside(0, 0, innerWidth, innerHeight) || !this.checkVisibility({ opacityProperty: true, checkOpacity: true })) return false;
  const top = [":modal", ":popover-open"].filter((s) => CSS.supports("selector(" + s + ")")).join();
  for (let e = this; e; e = e.parentElement ?? e.getRootNode().host) {
    const c = getComputedStyle(e);
    if (c.display === "none" || c.visibility !== "visible" || c.opacity === "0" || c.contentVisibility === "hidden" || (e.tagName === "DETAILS" && !e.open)) return false;
    if (e !== document.body && c.display !== "contents" && c.display !== "inline" && (c.overflowX !== "visible" || c.overflowY !== "visible")) {
      const r = e.getBoundingClientRect();
      if (!inside(c.overflowX === "visible" ? -Infinity : r.left, c.overflowY === "visible" ? -Infinity : r.top, c.overflowX === "visible" ? Infinity : r.right, c.overflowY === "visible" ? Infinity : r.bottom)) return false;
    }
    if (e === document.body || (top && e.matches(top))) break;
  }
  return true;
}`;

// Elements as code for the page. Each looks into open shadow roots too.
const matching = (selector) => `(function find(root) {
  const hit = root.querySelector(${JSON.stringify(selector)});
  if (hit) return hit;
  for (const x of root.querySelectorAll("*")) {
    const y = x.shadowRoot && find(x.shadowRoot);
    if (y) return y;
  }
  return null;
})(document)`;
const under = (x, y) => `(function look(root) {
  const h = root.elementFromPoint(${x}, ${y}), i = h?.shadowRoot && h.shadowRoot !== root && look(h.shadowRoot);
  return i || h;
})(document)`;
const FOCUSED = "(function look(root) { const e = root.activeElement; return (e?.shadowRoot && look(e.shadowRoot)) || e; })(document)";

/**
 * For the first page only: in `history.length` the empty one before it (see `blank`) still counts, in
 * some versions of Electron only until the page hears that it is gone. The page's own list has no trace of it.
 */
const FIRST = `(() => {
  const { get, ...how } = Object.getOwnPropertyDescriptor(History.prototype, "length");
  Object.defineProperty(History.prototype, "length", { ...how, get() { return (self === top && navigation.entries().length) || Math.max(1, get.call(this) - 1); } });
})();`;

/** What opens a window of the system, which nobody can look into, and the keys that open it. */
const PANELS = [
  { is: "select:not([multiple]):is(:not([size]), [size='0'], [size='1'])", keys: ["Space", ...(process.platform === "darwin" ? ["ArrowUp", "ArrowDown"] : ["Enter"])], instead: 'Go to it with "press Tab" and type the first letters of the option' },
  { is: "input:is([type=date], [type=time], [type=month], [type=week], [type=datetime-local])", sign: true, keys: ["Space", "Enter"], instead: 'Go to it with "press Tab" and type the date, without spaces' },
  { is: "input[type=color]", keys: ["Space", "Enter"], instead: "Leave this step out" },
];

/** What was seen of all pages and of the main process. */
export const seen = { hosts: new Set(), thrown: [], reach: [] };
let now = 0; // Milliseconds the app has lived on the fake clock.
let end = 0; // When the step that is under way is over.
/** Every page that the app has open: windows, the views in them, and what a <webview> shows. */
const pages = new Set();

/** Puts the clock into every preload, before the app's own. `job` is the recording's settings. */
export function prepareAll(job) {
  ipcMain.on("unhusk-note", (_e, kind, detail) => note(kind, detail));
  ipcMain.on("unhusk-text", (e, text) => {
    if (text != null) board.set(text);
    e.returnValue = board.get();
  });
  // Only DevTools hears of every file that a page asks for. The page wants to know before its clock moves.
  ipcMain.on("unhusk-loads", (e, stop) => {
    const open = [...pages].find((p) => p.wc === e.sender)?.open;
    if (stop) open?.clear();
    e.returnValue = open?.size > 0;
  });
  ipcMain.on("unhusk-draws", (e) => e.sender.setImageAnimationPolicy?.("animate"));
  // A page that is left says when, so that the next one goes on from there.
  ipcMain.on("unhusk-time", (e, left = 0) => {
    if (![...pages].some((p) => p.wc === e.sender && p.follows)) now = Math.max(now, left);
    e.returnValue = now;
  });
  const preload = path.join(job.profile, "..", "preload.cjs");
  fs.writeFileSync(preload, `const electron = require("electron"), { ipcRenderer } = electron;
const note = (kind, detail) => ipcRenderer.send("unhusk-note", kind, detail);
const board = { get: () => ipcRenderer.sendSync("unhusk-text"), set: (text) => ipcRenderer.sendSync("unhusk-text", text), loads: (stop) => ipcRenderer.sendSync("unhusk-loads", stop), draws: () => ipcRenderer.send("unhusk-draws") };
(${CLOCK})(${Date.parse(job.clock)}, { note, board, time: ipcRenderer.sendSync("unhusk-time"), left: (time) => ipcRenderer.sendSync("unhusk-time", time) });
(${INSIDE})();
(${holdShell})(electron, note, board);
const { invoke } = ipcRenderer;
ipcRenderer.invoke = (...a) => globalThis.__unhusk.during(invoke.apply(ipcRenderer, a));
`);
  let downloads = 0;
  app.on("session-created", (s) => {
    s.registerPreloadScript ? s.registerPreloadScript({ type: "frame", filePath: preload }) : s.setPreloads([...s.getPreloads(), preload]);
    // What gets a red line depends on the languages of this system, and it comes at a time of its own.
    s.setSpellCheckerEnabled(false);
    s.setSpellCheckerEnabled = () => {};
    // Without a path, Electron asks the person for one.
    s.on("will-download", (_e, item) => {
      note("download", { path: item.getFilename() });
      divert(item, path.join(job.profile, "..", `download-${++downloads}`));
    });
  });
}

export class Page {
  constructor(wc, job, quit) {
    // `open` are the files that were asked for and have not come, with the frame of each.
    Object.assign(this, { wc, job, open: new Map(), frames: new Set(), preparing: true });
    pages.add(this);
    wc.once("destroyed", () => pages.delete(this));
    this.begin();
    wc.setAudioMuted(true);
    // A moving picture would be caught at another moment each time. For drawings see `begin` in clock.js.
    const hold = () => wc.setImageAnimationPolicy?.("noAnimation");
    hold();
    wc.on("did-start-navigation", (d) => d.isMainFrame && !d.isSameDocument && hold());
    wc.on("did-fail-load", (_e, code, why, url, main) => main && code !== -3 && quit(1, { error: `the window could not load ${url}: ${why}. If the app needs a development server or a build step, run that first` }));
    wc.on("render-process-gone", (_e, d) => d.reason !== "clean-exit" && quit(1, { error: `the page crashed: ${d.reason}` }));
    const load = wc.loadURL.bind(wc);
    this.ready = this.prepare(load).finally(() => (this.preparing = false));
    wc.loadURL = async (...a) => {
      await this.ready;
      return load(...a);
    };
    wc.openDevTools = wc.toggleDevTools = wc.inspectElement = wc.focus = wc.showDefinitionForSelection = () => {};
    wc.isFocused = () => true;
    wc.print = () => note("print");
    // These would go to the person's clipboard. The page has the app's own: see inside.js.
    for (const [m, what] of Object.entries({ copy: "copy", cut: "cut", paste: "paste", pasteAndMatchStyle: "paste" })) wc[m] = () => void this.js(`document.execCommand("${what}")`).catch(() => {});
    wc.copyImageAt = () => note("copy", { message: "an image" });
    // mailto: and the like leave the app for another one.
    wc.on("will-navigate", (e, url) => {
      const scheme = new URL(url).protocol.slice(0, -1), { protocol } = wc.session;
      if (/^(https?|file|about|data|blob)$/.test(scheme) || (protocol.isProtocolHandled ?? protocol.isProtocolRegistered).call(protocol, scheme)) return;
      e.preventDefault();
      noteLink(url);
    });
    const answer = wc.setWindowOpenHandler.bind(wc);
    // A window that a page opens is made by Electron itself, so it is told here to stay hidden.
    wc.setWindowOpenHandler = (theirs) => answer((details) => {
      const said = theirs(details);
      if (said?.action !== "allow") return said;
      note("open-window", { url: details.url });
      return { ...said, overrideBrowserWindowOptions: { ...said.overrideBrowserWindowOptions, ...UNSEEN } };
    });
    answer(({ url }) => (note("open-url", { url }), { action: "deny" }));
  }

  /** When a window closes or its page crashes, that is heard of a moment after the command fails, and says more. */
  cdp(method, params) {
    return this.wc.debugger.sendCommand(method, params).catch(async (e) => {
      if (/target closed/.test(e.message)) await nap(1000);
      throw e;
    });
  }

  /** The clock can only be put into a page that exists, so an empty one is loaded first. The app
   *  must not notice: it hears nothing of that page, and its preload does not run there. */
  async blank(load) {
    const { wc } = this, { emit } = wc;
    const preloads = ["_getPreloadScript", "_getPreloadPaths"].filter((m) => wc[m]);
    for (const m of preloads) wc[m] = () => (m === "_getPreloadPaths" ? [] : null);
    await new Promise((done) => {
      wc.emit = function (name, ...a) {
        if (!/^(did-(?!attach)|dom-ready|page-title)/.test(name)) return emit.call(this, name, ...a);
        if (name === "did-stop-loading") done();
        return false;
      };
      load("about:blank").catch(() => {});
    });
    for (const m of ["emit", ...preloads]) delete wc[m];
    wc.once("did-navigate", () => (wc.navigationHistory?.removeEntryAtIndex ? wc.navigationHistory.removeEntryAtIndex(0) : wc.clearHistory()));
  }

  async prepare(load) {
    const { wc, job, open, frames } = this;
    await this.blank(load);
    wc.setBackgroundThrottling(false);
    wc.debugger.attach("1.3");
    const heard = {};
    wc.debugger.on("message", (_e, method, p) => heard[method]?.(p));
    let primed = false;
    heard["Runtime.exceptionThrown"] = (p) => primed && seen.thrown.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
    // Frames inside the page have a clock of their own, which is moved along with the page's.
    heard["Runtime.executionContextCreated"] = ({ context: c }) => {
      if (!c.auxData?.isDefault || c.auxData.frameId === top) return;
      frames.add(c.id);
      this.js(`globalThis.__unhusk?.start(${now})`, c.id).catch(() => {});
    };
    heard["Runtime.executionContextDestroyed"] = (p) => frames.delete(p.executionContextId);
    heard["Runtime.executionContextsCleared"] = () => frames.clear();
    // A worker's own script has no loader, and its end is not reported here.
    heard["Network.requestWillBeSent"] = (p) => {
      if (p.loaderId) open.set(p.requestId, p.frameId);
      if (/^https?:/.test(p.request.url)) seen.hosts.add(new URL(p.request.url).host);
    };
    heard["Network.webSocketCreated"] = (p) => seen.hosts.add(new URL(p.url).host);
    heard["Network.loadingFinished"] = heard["Network.loadingFailed"] = (p) => open.delete(p.requestId);
    // A frame from another site moves to a process of its own, and its files are no longer reported here.
    heard["Page.frameDetached"] = (p) => {
      for (const [id, frame] of open) if (frame === p.frameId) open.delete(id);
      this.apart ||= p.reason === "swap";
    };
    // Electron before 35 often does not say that a script has come. A page has loaded when all of them have.
    if (parseInt(process.versions.electron) < 35) heard["Page.loadEventFired"] = () => open.clear();
    heard["Page.fileChooserOpened"] = () => note("open-dialog");
    await this.cdp("Page.enable");
    const top = (await this.cdp("Page.getFrameTree")).frameTree.frame.id;
    await this.cdp("Runtime.enable");
    await this.cdp("Accessibility.enable").catch(() => {});
    // The port is asked for reduced motion too, so both sides skip the same animations.
    await this.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    // Animations stand still like everything else, and the page's clock moves them.
    await this.cdp("Animation.enable");
    await this.cdp("Animation.setPlaybackRate", { playbackRate: 0 });
    const reach = await startReach((m, p) => this.cdp(m, p), (m, f) => (heard[m] = f), job.roots);
    seen.reach.push(reach);
    this.reach = reach;
    wc.on("did-start-navigation", (d) => d.isMainFrame && !d.isSameDocument && reach.take());
    // clock.js stops a page that is about to be left. The app's own code may have a "debugger" in it too.
    heard["Debugger.paused"] = () => reach.take().then(() => this.cdp("Debugger.resume")).catch(() => {});
    await this.cdp("Network.enable");
    await this.cdp("Page.setInterceptFileChooserDialog", { enabled: true });
    await this.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${CLOCK})(${Date.parse(job.clock)});\n(${INSIDE})();` });
    const first = await this.cdp("Page.addScriptToEvaluateOnNewDocument", { source: FIRST });
    wc.once("did-navigate", () => this.cdp("Page.removeScriptToEvaluateOnNewDocument", first).catch(() => {}));
    await this.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await this.cdp("Emulation.setLocaleOverride", { locale: job.locale }).catch(() => {});
    await this.cdp("Emulation.setTimezoneOverride", { timezoneId: job.timezone });
    // A <webview> is as large as its place on the page around it.
    const [width, height] = wc.getType() === "webview" ? [0, 0] : [job.width, job.height];
    await this.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: job.scale, mobile: false });
    primed = true;
  }

  /** Runs code in the page, or in one of its frames. */
  async js(code, contextId) {
    const r = await this.cdp("Runtime.evaluate", { expression: code, contextId, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** Resolves when it is noted which functions ran here so far. */
  async took() {
    await this.reach?.take();
  }

  /** What a step starts with: nothing was late, and there are three seconds to wait for files. */
  begin() {
    Object.assign(this, { late: false, patience: 300 });
  }

  /**
   * Asks the page's clock for something, and then the clocks of its frames. Says what time it is on
   * the page's, or nothing when the page went away. A page that waits by reading its clock is ahead.
   */
  async clock(call, inFrames = () => call) {
    let time;
    try {
      const asked = this.js(`__unhusk.${call}`);
      await this.help(asked);
      time = await asked;
    } catch (e) {
      if (GONE.test(e.message)) return;
      throw e;
    }
    now = Math.max(now, time);
    await this.inFrames(inFrames(time));
    await Promise.all(this.others().map((p) => p.follow(inFrames(time))));
    return time;
  }

  async inFrames(call) {
    for (const id of [...this.frames]) await this.js(`globalThis.__unhusk?.${call}`, id).catch(() => {});
  }

  /** The other pages of the app. Their clocks follow this one's. */
  others() {
    return [...pages].filter((p) => p !== this && !p.wc.isDestroyed());
  }

  async follow(call) {
    this.follows = true;
    await this.js(`globalThis.__unhusk?.${call}`).catch(() => {});
    await this.inFrames(call);
  }

  /**
   * The clock stands still while this page waits for an answer. When that comes from another window,
   * it may take a timer there. So the others go on meanwhile, as fast as real time.
   */
  async help(asked) {
    if (!this.others().length) return;
    let over = false;
    const end = asked.then(() => (over = true), () => (over = true));
    for (;;) {
      await Promise.race([end, nap(50)]);
      if (over) return;
      if (await this.js("__unhusk.waits()").catch(() => false)) await Promise.race([end, Promise.all(this.others().map((p) => p.follow("advance(__unhusk.time() + 50, 50)")))]);
    }
  }

  /** Something is on its way that the page's clock does not know of: a picture, a script, another page. */
  busy() {
    return this.preparing || this.open.size > 0 || this.wc.isLoadingMainFrame() || Boolean(this.apart && this.wc.isLoading());
  }

  /**
   * Files and a change of page arrive in real time. The fake clock stands still while this waits for
   * them, for `least` milliseconds or longer. Says whether there was anything to wait for.
   */
  async arrive(least = 0) {
    let any = false;
    for (let quiet = 0, from = Date.now(); quiet < 3 || Date.now() - from < least; ) {
      await nap(10);
      const busy = [this, ...this.others()].some((p) => p.busy()), there = (await this.clock("flush()")) !== undefined;
      quiet = there && !busy ? quiet + 1 : 0;
      any ||= !quiet;
      if (quiet || --this.patience > 0) continue;
      // Something that never ends, such as an event stream. It is not waited for again.
      this.late = true;
      for (const p of pages) p.open.clear(), (p.apart = false);
      break;
    }
    return any;
  }

  /** Lets the page finish drawing. A fixed number of frames, however long the replies took, so that two recordings are the same. */
  async settle(frames) {
    await this.arrive();
    for (let i = 0; i < 20; i++) {
      const there = (await this.clock(`settle(${frames})`)) !== undefined;
      if (!(await this.arrive()) && there) break;
    }
    // A blinking caret runs on the real clock, so it is left out.
    await this.js("if (!window.__unhuskCaret) { const s = new CSSStyleSheet(); s.replaceSync('*{caret-color:transparent!important}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; window.__unhuskCaret = true; }");
    await Promise.race([this.js("document.fonts.ready.then(() => 0)"), nap(3000)]);
    await this.clock("settle(1)");
  }

  /** Lets the time of a step pass. A page that opens on the way goes on from where the one before it was left. */
  async finish() {
    const ms = end - now, step = Math.max(100, ms / 500);
    // Sixty frames a second, as apps that count them expect. Fewer when there would be too many.
    const every = ms > 10000 ? Math.max(100, ms / 20000) : 1000 / 60;
    // The main process and workers live in real time. They get as much of it as passes, up to a second.
    const pace = Math.min(1, 1000 / ms);
    for (let there = false; now < end; ) {
      if (this.busy()) await this.arrive();
      there ||= (await this.clock(`start(${now})`)) !== undefined;
      const to = Math.min(end, Math.ceil(now + step));
      const at = there ? await this.clock(`advance(${to}, ${every}, ${pace})`, (time) => `advance(${time}, ${every})`) : undefined;
      if (at >= to) continue;
      // The page is being left, or is gone already.
      there = false;
      await this.arrive();
    }
  }

  /**
   * Refuses a step that would open a window of the system at this element. A date field does so only
   * from the small sign in it. The page cannot reach that sign, but DevTools can: `ask` runs on it.
   */
  async refusePanel(element, who, ask, key) {
    const is = await this.js(`((e) => ${JSON.stringify(PANELS.map((p) => p.is))}.findIndex((is) => e?.matches(is)))(${element})`);
    const panel = PANELS[is];
    if (!panel || (key && !panel.keys.includes(key))) return;
    if (panel.sign && key !== "Space") {
      const { result } = await this.cdp("Runtime.evaluate", { expression: element });
      const { node } = await this.cdp("DOM.describeNode", { objectId: result.objectId, depth: -1, pierce: true });
      const find = (n) => (n.attributes?.includes("-webkit-calendar-picker-indicator") ? n : [...(n.shadowRoots ?? []), ...(n.children ?? [])].map(find).find(Boolean));
      const sign = find(node);
      if (!sign) return;
      const { object } = await this.cdp("DOM.resolveNode", { backendNodeId: sign.backendNodeId });
      const said = await this.cdp("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: ask, returnByValue: true });
      if (!said.result.value) return;
    }
    throw new Error(`${who} opens a panel of the system, which unhusk cannot see. ${panel.instead}`);
  }

  async point(selector, name) {
    if (!(await this.js(`(() => { try { document.createDocumentFragment().querySelector(${JSON.stringify(selector)}); return true; } catch { return false; } })()`))) throw new Error(`target "${name}": ${selector} is not a valid CSS selector`);
    const p = await this.js(`(() => {
      const e = ${matching(selector)};
      if (!e) return null;
      e.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      if (!e.checkVisibility({ visibilityProperty: true })) return { hidden: true };
      // A link that goes over two lines is pointed at on its first.
      const r = e.getClientRects()[0] ?? e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      let h = document.elementFromPoint(x, y);
      while (h?.shadowRoot && h !== e) {
        const i = h.shadowRoot.elementFromPoint(x, y);
        if (!i || i === h) break;
        h = i;
      }
      const through = getComputedStyle(e).pointerEvents === "none" && h?.contains(e);
      return { x, y, hit: !!h && (e.contains(h) || through), over: h && h.tagName.toLowerCase() + (h.id ? "#" + h.id : "") };
    })()`);
    if (!p) throw new Error(`target "${name}": nothing matches ${selector}`);
    if (p.hidden) throw new Error(`target "${name}" (${selector}) is hidden`);
    if (!p.hit) throw new Error(`target "${name}" (${selector}) is covered by ${p.over ?? "nothing (off screen)"}`);
    return p;
  }

  /** One key, down and up, as a keyboard sends it, so that handlers for keys run and not only for input. */
  async key(name) {
    if (name === " ") name = "Space";
    await this.refusePanel(FOCUSED, `"press ${name}"`, 'function () { return this.matches(":focus"); }', name);
    const text = { Enter: "\r", Space: " " }[name] ?? (KEYS[name] ? undefined : name);
    const upper = name.toUpperCase();
    const e = {
      key: name === "Space" ? " " : name,
      code: KEYS[name] ? name : /^[A-Z]$/.test(upper) ? `Key${upper}` : /^\d$/.test(name) ? `Digit${name}` : "",
      windowsVirtualKeyCode: KEYS[name] ?? (/^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0),
    };
    await this.cdp("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...e });
    await this.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...e });
  }

  async act(step) {
    this.begin();
    end = now + step.ms;
    const mouse = (type, x, y, o = {}) => this.cdp("Input.dispatchMouseEvent", { type, x, y, ...o });
    if (step.target) {
      const { x, y } = await this.point(step.selector, step.target);
      if (step.do !== "hover") await this.refusePanel(under(x, y), `target "${step.target}"`, `function () { const r = this.getBoundingClientRect(); return ${x} >= r.left && ${x} <= r.right && ${y} >= r.top && ${y} <= r.bottom; }`);
      await mouse("mouseMoved", x, y);
      for (let n = 1; n <= { click: 1, "double-click": 2, hover: 0 }[step.do]; n++) {
        await mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount: n });
        await mouse("mouseReleased", x, y, { button: "left", clickCount: n });
      }
    } else if (step.do === "type") {
      for (const c of step.text) await this.key(c === "\n" ? "Enter" : c);
    } else if (step.do === "press") {
      await this.key(step.key);
    }
    // What the input set off comes first, however long it really takes. Then an action takes a
    // moment, as it does for a person. The port is given the same moment.
    await this.arrive();
    await this.finish();
  }

  /** What the page shows now. A new one gets a few frames more, as no time has passed on it yet. */
  async observe(picture, frames = 2) {
    await this.settle(frames);
    const { width, height, scale } = this.job, { elements, ...shown } = await this.js(`(${LOOK})(${scale})`);
    const { frameTree } = await this.cdp("Page.getFrameTree");
    const { nodes = [] } = await this.cdp("Accessibility.getFullAXTree", { frameId: frameTree.frame.id }).catch(() => ({}));
    const ordinal = /^(?:\p{N}+|\p{L}+)[.)]$/u;
    const parents = new Map();
    for (const n of nodes) for (const child of n.childIds ?? []) parents.set(child, n);
    const markers = await Promise.all(nodes.filter((n) => !n.ignored && n.role?.value?.toLowerCase() === "listmarker" && n.backendDOMNodeId).map(async (n) => {
      const text = n.name?.value?.replace(/[\uE000-\uF8FF]/g, "").replace(/\s+/g, " ").trim();
      if (!text || !ordinal.test(text)) return null;
      const owner = parents.get(n.nodeId);
      if (!owner?.backendDOMNodeId) return null;
      try {
        const { model } = await this.cdp("DOM.getBoxModel", { backendNodeId: n.backendDOMNodeId });
        const points = model.content, xs = [points[0], points[2], points[4], points[6]], ys = [points[1], points[3], points[5], points[7]], zoom = shown.zoom ?? 1;
        const raw = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
        const { object } = await this.cdp("DOM.resolveNode", { backendNodeId: owner.backendDOMNodeId });
        let visible;
        try {
          const { result } = await this.cdp("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: MARKER_VISIBLE, arguments: [{ value: raw }], returnByValue: true });
          visible = result.value;
        } finally {
          await this.cdp("Runtime.releaseObject", { objectId: object.objectId }).catch(() => {});
        }
        if (!visible) return null;
        const rect = raw.map((v) => Math.round(v * zoom * 100) / 100);
        return rect[2] > 0 && rect[3] > 0 ? { text, rect } : null;
      } catch {
        return null;
      }
    }));
    shown.text.push(...markers.filter(Boolean));
    const { data } = await this.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    if (picture) fs.writeFileSync(picture, Buffer.from(data, "base64"));
    const page = await this.js("({ effects: __unhusk.effects.splice(0), late: __unhusk.late() })");
    for (const id of [...this.frames]) page.effects.push(...((await this.js("globalThis.__unhusk?.effects.splice(0)", id).catch(() => null)) ?? []));
    return { elements, size: [width, height], ...shown, effects: [...noted(), ...page.effects], errors: seen.thrown.splice(0), late: this.late || page.late || undefined };
  }
}
