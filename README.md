<p align="center">
  <img src="docs/assets/logo.svg" width="148" alt="">
</p>
<h1 align="center">unhusk</h1>
<p align="center"><b>Electron to Rune: check that your port is still the same app.</b></p>
<p align="center">
  <a href="https://github.com/fatihuzuntas/unhusk/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/fatihuzuntas/unhusk/ci.yml?style=flat&label=ci&colorA=2b0f2e&colorB=5d9600"></a>
  <a href="https://www.npmjs.com/package/unhusk"><img alt="npm" src="https://img.shields.io/npm/v/unhusk?style=flat&colorA=2b0f2e&colorB=5d9600"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-5d9600?style=flat&colorA=2b0f2e"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/film-still.webp">
    <img src="docs/assets/film.webp" width="880" alt="The Electron app and its Rune port side by side, playing the same steps. Every screen is the same until the timer is resumed at 24:05: the original jumps to 2400:04, the port goes on to 24:04.">
  </picture>
</p>
<p align="center"><sub>Pomolectron, by Amit Merchant, and its port. These are the recorded screens.</sub></p>

You want your Electron app without the browser inside it, so you, or a coding agent, rewrite it in [Rune](https://github.com/anomalyco/rune). Then comes the hard question: is it still the same app?

unhusk answers that part. It plays your Electron app through a list of steps, hidden and on a fake clock, and keeps every screen, word and style. Then it plays the same steps on the native version and shows you each difference. It does **not** translate code.

![The report: the original and the port side by side, with every step listed](docs/assets/report.png)

<p align="center"><sub>The report, one second after resuming at 24:05. The original's bug was not copied, and the report says so.</sub></p>

## What it did to a real app

[Pomolectron](https://github.com/amitmerchant1990/pomolectron) is a pomodoro timer for the menu bar, written by someone else in 2016. Its port is in [examples/pomolectron](examples/pomolectron).

|  | Electron | Rune port |
|---|---:|---:|
| Size on disk | 266 MB | **26 MB** |
| Compressed | 124 MB | **13 MB** |
| Screens compared | 25 | 21 the same, 4 different on purpose |

The first complete port looked finished to us. unhusk then found a missing focus outline, a tab that turned the wrong colour under the pointer, focus that jumped to the wrong button after a click, a missing border on a tab, and a button that did not stay lit once clicked.

It was recorded from its window's page alone, without its main process, so that the example needs none of the app's own packages. [What that leaves out](docs/limits.md).

Sizes are the unpackaged app with its Electron 45.8.2 against the stripped release binary, on an Apple silicon Mac. Memory and launch time depend on your machine: `unhusk measure` takes them on yours.

## Start

You need Node 22.13 or later, and the app needs Electron 30 or later. unhusk starts the `main` file from the app's `package.json` itself, so if the app has a build step, run that first. While it is recorded, `NODE_ENV` is `production` but `app.isPackaged` is false, as under `electron .`: if the app then loads its page from a development server, keep that server running.

```sh
npx unhusk scan path/to/app        # which Electron APIs it uses, and what Rune has for each
mkdir my-port && cd my-port
npx unhusk init ../path/to/app     # writes unhusk.json with the window size and controls it found
```

Say what to do in `unhusk.json`, in plain steps:

```json
{
  "app": "../path/to/app",
  "window": { "width": 360, "height": 420, "scale": 2 },
  "port": { "check": "port/target/debug/notes" },
  "targets": { "new": "#new", "add": "#add" },
  "flows": {
    "write a note": ["click new", "type Buy milk", "click add", "wait 5s"]
  }
}
```

```sh
npx unhusk record                  # play the original once
npx unhusk check                   # play the port and compare
npx unhusk report                  # one HTML file with everything
```

A target is a CSS selector in the original and an element `.key("new")` in the port. That key is all the port has to do, unless it shows [a date or the time of day](docs/limits.md). Steps are `click`, `double-click`, `hover`, `type`, `press` and `wait`; `wait 25m` takes a moment.

**The port has to be a Rune debug build.** unhusk drives it through the flags Rune's debug builds have, so no test code is needed. [Which flags](docs/how-it-works.md#checking).

**With a coding agent:** give it [skills/unhusk/SKILL.md](skills/unhusk/SKILL.md). The recording holds exact colours, sizes and fonts, and `check` exits with 1 until the screens match, so "it looks the same" is something the agent has to show. The agent can still accept differences or loosen limits, and both are printed by `check` and in the report. Read them.

## Commands

| | |
|---|---|
| `scan [APP]` | List the Electron APIs an app uses and what Rune has for each |
| `init APP` | Write `unhusk.json` for an app. `--force` looks at the app again and keeps what you wrote, except the window's size |
| `record` | Run the Electron app and record every flow. Lists the functions no flow ran |
| `check` | Run the same flows on the port and compare |
| `accept ID --reason "…"` | Keep a difference on purpose. It ends if either side changes |
| `measure` | Compare size, memory and launch time. Opens windows; `--size` opens none |
| `report` | Write `results/report.html` |

`-C DIR` picks the folder. `--json` works with `scan`, `check` and `measure`. Exit codes: 0 fine, 1 something differs, 2 a mistake to fix.

## What a green check does not mean

It means the screens you recorded show the same words and nearly the same pixels: a rectangular button one point off, or a flat colour 9 steps of 255 off, is already red. It says nothing about the tray, menus, sound, animations, screen readers, or a screen you did not record. `check` and every report print that list, and the report names the code your flows never reached.

unhusk is young. It has been tried on two small apps on one Mac; on Linux only recording has been tried, and on Windows nothing. [All known limits](docs/limits.md), [how it works](docs/how-it-works.md), and [every setting](docs/how-it-works.md#unhuskjson).

The checker is tested against itself: a missing button, a missing hairline, a wrong colour, a control out of place, one wrong word, a frozen app, a port that crashes after drawing, an edited recording. All of them have to be caught before a change goes in.

## Is Rune ready for your app?

Ask `unhusk scan`, and read Rune's own [ELECTRON.md](https://github.com/anomalyco/rune/blob/dev/ELECTRON.md). Rune is new and changes often. A small utility is a good first try. A large app is weeks of work, and unhusk does not make that smaller.

## Contributing

The [open issues](https://github.com/fatihuzuntas/unhusk/issues) say what to do, where, and when it is done. Take one, alone or with a coding agent: [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © [Fatih Uzuntaş](https://fatihuzuntas.me). The examples carry other people's work under their own terms: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Unofficial. Electron is a trademark of the OpenJS Foundation, and Rune is a project of Anomaly. unhusk is not affiliated with either.
