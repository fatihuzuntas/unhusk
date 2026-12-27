# How it works

unhusk runs the original once, writes down what it showed, and then holds the port to that. It never translates code.

## Recording

`unhusk record` starts Electron with its own entry file (`src/recorder/main.mjs`), which then loads your app's real main process. It loads the `main` file of `package.json` directly, not `npm start`. Your preload scripts, IPC, file access and network requests run as they always do. What changes:

- **No window appears.** Every window starts hidden and stays hidden, so nothing takes the keyboard from you while you work on. The app is told that its windows are on screen. Tray icons stay out of the menu bar. On Linux the windows are drawn to a screen that exists only in memory: Electron 43 and later bring their own, older ones need `xvfb`.
- **Time is fake.** In the page, its frames and its preload script, `Date`, timers, animation frames and CSS animations follow one clock that moves only when a step says so. The app's other windows and what a `<webview>` shows go along. `wait 25m` takes a moment. A page that opens later goes on from there. The clock stands still while the page waits for a file, a server, a database or an answer to `ipcRenderer.invoke`, up to three seconds for each and ten for a step. It does not wait for what comes over a WebSocket. So the same steps give the same recording, unless the app picks something at random or listens to a WebSocket. The main process keeps the real clock.
- **Movement is held for the picture.** This goes for CSS transitions and animations, and for SVG drawings on the page that move by themselves (`<animate>`). One that takes up to two seconds is shown at its end, one that never ends at its beginning, and a longer one where it is. A GIF stands still. What a script moves bit by bit is shown where it is too.
- **Motion is reduced.** The page is told that the person prefers reduced motion, and so is the port.
- **Input is real.** Clicks and keys go through Chromium's input system at the element's position. A click on something that is hidden or covered fails, as it would for a person.
- **Effects are held back.** Opening links, menus, dialogs and pickers, notifications, sounds, speech, the clipboard, downloads, the trash, updates, restarting and quitting are written down instead of done, whether the main process, a preload script or a page asks for them. Permissions such as the camera are refused. None of this reaches into a frame that is sandboxed or from another site, or into a program that the app starts: a link that it opens with `open` or `xdg-open` really opens. This is not a sandbox: what the app writes to disk itself or sends over the network does happen. `record` prints the hosts that it saw, from pages and from the main process. It does not see those that a worker, such a frame or such a program reaches, nor HTTP/2 and raw sockets.
- **The profile is empty.** Each flow starts from a first launch, with its own home folder. Three flows are recorded at a time, or one when the app listens on a port of its own or starts a program that goes on running.
- **Errors are kept.** What the app throws while it is recorded, in a page or in the main process, is printed and stored, and the recording goes on. Only an error in the main process before the app has a window ends it. What goes wrong in a worker, or in a frame that is sandboxed or from another site, is not seen.

After every step it stores a screenshot, the visible words with their positions, and the computed styles of everything painted (`seen.json`). Those include what a stylesheet puts before and after an element, such as a dot or an icon, and the placeholders of empty fields. The styles are not compared. They are there for whoever writes the port: exact colours, sizes and fonts, without guessing from a picture.

For numbered and lettered list markers, Electron's accessibility tree supplies the text and its drawn box. List bullets stay in the screenshot and are compared as pixels.

V8's coverage shows which of the app's functions no flow ran. That list is the best hint for the next flow to write. Code that runs in a worker is not in it.

`lock.json` holds a hash of every recorded file, of the app, and of what `unhusk.json` says about the recording: the window, the clock, the targets and the flows. All files of the app count, also built ones, linked files, and linked folders that lie next to the app. When `page` lies outside the app's folder, everything in the folder of that page counts too. `node_modules`, the port and what Cargo builds do not. If anything changes, `check` refuses to go on. When the app is not there at all, it goes on and says that nobody can tell. An app whose code, pictures or fonts change while it is recorded is not recorded. When other files in its folder do, such as data that it writes there itself, `record` says so.

## Checking

Rune's debug builds can already draw a scripted session to a file. unhusk turns each flow into such a script and asks for the picture and the element tree at the same moments. The port needs no test code, only an element key for each thing you click. The flags it uses are `--script --at --snap --tree --size --scale --theme --prefer reduce-motion --font-smoothing`, tried with Rune at commit `fe9b5cf`. From the tree it reads `viewport`, and for each element `path`, `text`, `value`, `rect`, `opacity`, `layerOpacity`, `clips`, `focused` and `caret`.

A text counts as visible, on both sides, when more than a pixel of it is inside the window and inside every box around it that cuts. A row that is half scrolled away counts with all its words. So does text that something else covers: unhusk does not know what lies on top.

Every look starts the port again with an empty home folder, in the recording's time zone. If the port draws a picture and then fails, that is an error and not a result.

Every step except `wait` takes 630 ms on both sides, so that fades have ended. The port is looked at 40 ms later than the original, because it draws what a step did a frame or two after it.

A screen is different when any of these is true (the first is exact, the others have limits):

1. **Words.** A word is visible on one side only, or not in the same place, or in another order. Two values that changed places are two mistakes. It does not matter how a line is cut into pieces.
2. **Pixels.** More than 1% of pixels differ.
3. **One square.** More than 12% of any 12 × 12 pt square differs. This is what catches a missing button or icon on an otherwise empty screen.
4. **One line.** Wrong pixels form an unbroken straight line of 16 pt or more: a missing border, rule or underline.
5. **One spot.** Wrong pixels fill a square of 2 × 2 pt: a missing dot, a chevron, a round corner of a filled box drawn square. It is never less than 3 × 3 pixels, which is 3 × 3 pt at scale 1.

A pixel differs when its colour is outside everything the other picture has within one pixel around it, in either direction. At scale 2 a pixel is half a point, so a half point shift passes, and a full point is red for anything with a straight edge of 16 pt. How far outside depends on the place: 8 of 255 steps on a flat surface, up to 32 next to a strong edge, where two engines smooth text differently. The blinking caret of the element with the focus is left out, unless it is larger than 4 × 64 pt.

The limits are in `unhusk.json` under `limits` (`pixels`, `block`, `line`, `spot`). `check` and the report say so when they are looser than usual.

The result is tied to the recording, the port's binary, the limits and the acceptances it used. If one of them changed since, `report` and `accept` refuse it. A port that is built again while it is checked gives no result.

Results are kept in `results/`, which unhusk also keeps out of git. A folder of that name with other files in it is left alone, and so is a `recording/` with files that `record` did not write.

## Accepting

Some differences are right: a bug you did not copy, a font you replaced. `unhusk accept ID --reason "…"` writes the reason into `accepted.json` and keeps both pictures in `accepted/`. The acceptance holds while each side still looks like its picture. If either changes, the screen is red again.

## Measuring

`unhusk measure` opens both apps in turn, ten times each, and swaps the order every time. On macOS it takes the time until the first window is on screen, and memory as Activity Monitor counts it, over all processes. On Linux it takes memory only. Every run is kept in `measure.json`, along with how busy the machine was.

The size of the original is its Electron, its own files and the packages in `dependencies` with what those need. `devDependencies` do not ship, so they do not count.

## unhusk.json

To record, only `app` and `flows` are needed. Paths start from the folder of `unhusk.json`.

| | |
|---|---|
| `app` | The app's folder, with its `package.json` |
| `page` | An HTML file to record instead. The app's main process does not run then |
| `electron` | The Electron program, when it is not installed in the app |
| `window` | `width`, `height` and `scale` (800, 600 and 2 when left out). `match` is a part of the address of the window to record, for an app that opens several |
| `clock`, `timezone`, `locale` | When and where the app believes to be: `"2026-01-01T12:00:00Z"`, `"UTC"` and `"en-US"` when left out |
| `dark` | `true` records on a system in dark mode, and asks the port for its dark theme. This computer's own setting does not count |
| `targets` | A name for each element that a step uses: a CSS selector, or `{ "electron": "#add", "port": "plus" }` when the port's key is not that name |
| `flows` | Lists of steps: `click NAME`, `double-click NAME`, `hover NAME`, `type TEXT`, `press KEY`, and `wait` with `ms`, `s`, `m` or `h` |
| `port` | `check` is the debug build, `release` the one to measure, and `args` a list of arguments that both get |
| `measure` | For `unhusk measure` alone: `electron` is another file to start than the app's folder, `port` a list of more arguments |
| `limits` | How much may differ: `pixels` (1) and `block` (12) in percent, `line` (16) and `spot` (2) in points |
