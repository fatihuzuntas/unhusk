#!/usr/bin/env node
// Stands in for a port: shows what was recorded, with one planted fault.
import fs from "node:fs";
import path from "node:path";
import { decode, encode } from "../../src/png.js";

const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const fault = process.argv.includes("--fault-file") ? fs.readFileSync(path.resolve(arg("--fault-file")), "utf8").trim() : arg("--fault");
const snap = arg("--snap"), i = path.basename(snap, ".png"), flow = path.basename(path.dirname(snap));
const rec = path.join(process.cwd(), "recording", flow);
const seen = JSON.parse(fs.readFileSync(path.join(rec, "seen.json"), "utf8"))[i];
const img = decode(fs.readFileSync(path.join(rec, `${i}.png`)));
let text = seen.text;

/** Where the port says that its carets blink. */
let carets = [];
let tree = () => JSON.stringify({ viewport: [360, 420], elements: [...text.map((t) => ({ text: t.text, rect: t.rect ?? [0, 0, 10, 10] })), ...carets.map((caret) => ({ rect: [0, 0, 360, 420], focused: true, caret }))] }), picture = () => encode(img);

const each = ([x, y, w, h], f) => {
  for (let j = y * 2; j < (y + h) * 2; j++) for (let k = x * 2; k < (x + w) * 2; k++) f(img.data, (j * img.width + k) * 4, k, j);
};
const ADD = [282, 68, 58, 40];
const faults = {
  none() {},
  "missing button": () => each(ADD, (d, p) => d.set([250, 250, 249], p)),
  "wrong colour": () => each(ADD, (d, p) => d[p] < 60 && d.set([28, 25, 120], p)),
  "moved 4 pt": () => {
    const old = Buffer.from(img.data);
    each([20, 60, 330, 60], (d, p, x, y) => old.copy(d, p, ((y - 8) * img.width + x) * 4, ((y - 8) * img.width + x) * 4 + 4));
  },
  "missing title": () => each([20, 20, 80, 32], (d, p) => d.set([250, 250, 249], p)),
  "wrong word": () => (text = text.map((t) => (t.text === "Notes" ? { ...t, text: "Note" } : t))),
  "wrong list number": () => {
    const i = text.findIndex((t) => /^(?:\p{N}+|\p{L}+)[.)]$/u.test(t.text));
    if (i < 0) throw new Error("the recording has no numbered list marker");
    text = text.map((t, n) => n === i ? { ...t, text: "9." } : t);
  },
  // Every word is there, but two of them changed places.
  "swapped values": () => (text = text.map((t, i) => (i < 2 ? { ...t, text: text[1 - i].text } : t))),
  "hidden text only": () => (text = [...text, { text: "Extra", rect: [0, 0, 10, 10] }]),
  "does not react": () => {
    const zero = decode(fs.readFileSync(path.join(rec, "0.png")));
    zero.data.copy(img.data);
    text = JSON.parse(fs.readFileSync(path.join(rec, "seen.json"), "utf8"))[0].text;
  },
  "missing border": () => {
    for (const r of [[20, 68, 254, 1], [20, 107, 254, 1], [20, 68, 1, 40], [273, 68, 1, 40]]) each(r, (d, p) => d.set([255, 255, 255], p));
  },
  "a caret": () => ((carets = [[30, 80, 2, 17]]), each([30, 80, 2, 17], (d, p) => d.set([28, 25, 23], p))),
  // Nothing that is called a caret may hide a missing button.
  "a caret as large as the window": () => ((carets = [[0, 0, 360, 420]]), faults["missing button"]()),
  "carets all over a button": () => ((carets = Array.from({ length: 29 }, (_, i) => [282 + i * 2, 68, 2, 40])), faults["missing button"]()),
  "wrong colour again": () => each(ADD, (d, p) => d[p] < 60 && d.set([28, 120, 25], p)),
  // Saves something on every start, and shows it when it finds it again.
  "remembers": () => {
    const f = path.join(process.env.HOME, "state.txt");
    if (fs.existsSync(f)) text = [...text, { text: "Remembered", rect: [0, 0, 10, 10] }];
    fs.writeFileSync(f, "x");
  },
  "ignores --scale": () => {
    const [w, h] = [img.width / 2, img.height / 2], data = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.data.copy(data, (y * w + x) * 4, (y * 2 * img.width + x * 2) * 4, (y * 2 * img.width + x * 2) * 4 + 4);
    picture = () => encode({ width: w, height: h, data });
  },
  "fails after drawing": () => (process.exitCode = 1, console.error("panicked at the end")),
  crash: () => process.exit(3),
  hangs: () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0),
  "empty tree": () => (tree = () => "{}"),
  "half a tree": () => (tree = () => '{"viewport": [360,'),
  "half a picture": () => (picture = () => encode(img).subarray(0, 2000)),
};
faults[fault]();
// The time of day of the recording, for a port that shows it.
if (process.env.TZ !== "UTC" || process.env.UNHUSK_CLOCK !== "2026-01-01T12:00:00Z") throw new Error("no clock");
fs.writeFileSync(snap, picture());
fs.writeFileSync(arg("--tree"), tree());
