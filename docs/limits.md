# What a green check does not mean

A green check means: on the screens you recorded, the port shows the same words and nearly the same pixels. That is a lot less than "the port is finished".

**It only knows your flows.** A screen you did not record is a screen nobody compared. `record` lists the functions no flow ran, and `check` lists the targets you never used. Read both. In a minified file nobody can tell which functions are the app's own, so `record` only names the file. It does not look into code that runs in a worker, and does not say so.

**It does not look at these at all:**

- the tray icon, menus, global shortcuts, window moving, resizing and focus
- the blinking caret
- things only pixels can compare: placeholders, what a week field and an empty date or time field say, the dots of a password, the rows of a list box, list bullets, CSS counters, the quotes of `<q>`, the button and the file name of a file input, a `<details>` without a summary, the text in place of a picture that did not load, icon fonts, and text inside frames, `<webview>`, `<canvas>` and closed shadow roots. One wrong digit or letter in small text often passes that way, so read these yourself. If the port draws one of them as text, `check` says that it shows extra words. Accept that screen
- whether a link, a dialog, a sound or a notification really happens in the port. It tells you that the original did it, so that you can try it
- animations while they move
- screen readers, keyboard-only use, high contrast
- what the app writes to disk or sends over the network
- any system other than the one you ran it on

**It forgives small things.** These pass:

- a shift of one pixel. That is half a point at `"scale": 2`, which `init` writes, and a full point at scale 1, which `check` and the report then say. Use 2
- a flat colour that is off by up to 8 of 255 steps, and up to 32 next to a strong edge, such as inside small text
- a mark thinner than 2 points that covers less than 12% of a 12 pt square: a strike-through on small text, a hairline shorter than 16 points, a control smaller than 16 points that sits one point off, or a round one of any usual size
- square corners where the original has round ones, up to a radius of about 10 points on a thin border and 6 on a filled box

**The comparison cuts both ways.** A port can be different and better. Use `accept`, and write down why.

**It cannot record every app.** Known gaps in 0.1:

- One window at a time: the first that the app shows, or the one that `window.match` names. When it closes, as after signing in, the recording goes on in the next one. `record` names the other windows that the app shows. An app that uses `BaseWindow` instead of `BrowserWindow` cannot be recorded. Pages that an app lays over its window with a `WebContentsView` or a `BrowserView` are in no picture, and `record` names them.
- When an app shows no window, its tray icon is clicked once. A menu bar app whose window opens on `click` works that way. Otherwise point `page` at the window's HTML file, and note that the main process does not run then.
- Drag and drop, right clicks, scrolling, key combinations and file dialogs have no step yet. Neither have the panels that belong to the system: the menu of a `<select>`, and the pickers for a date or a colour. A step that would open one is refused. Go to the field with `press Tab` and type the date, or the first letters of the option.
- The recording is not a sandbox. An app that deletes files, starts a program or calls a server does so while it is recorded. What a page asks for in a frame that is sandboxed or from another site, such as a notification, is not held back.
- The main process, web workers, video and frames that are sandboxed or from another site keep the real clock. Before Electron 35, all frames do. A long `wait` gives them a few seconds of it, so an app that counts time in its main process hardly gets further.
- What the app picks at random is different in each recording. So is what it hears over a WebSocket, and a GIF that comes into the page after an SVG drawing that moves by itself.
- The red line under a word that the system does not know is left out of the recording, as it depends on the system's languages. A port that draws one is different there. Accept that screen.
- While it is recorded, `app.isPackaged` is false. An app that loads its page from a development server because of that needs the server.
- Camera, microphone, screen recording and the like are refused, as if the person had said no.
- Rune has no flag for the time of day. `check` gives the port the recording's time zone in `TZ` and the moment it starts from in `UNHUSK_CLOCK`, such as `2026-01-01T12:00:00Z`. A port that shows a date or a time has to begin there when that variable is set, or it shows today's.
- Electron 30 is the oldest that works, and the tests pass with every version from there to 45. On Linux, 42 and older also need `xvfb`.
- Native modules must match the Electron version you record with.

**It has been tried on two apps**, on one Mac. On Linux, recording and the tests have run in a container, but no Rune port was checked there. Windows has not been tried. The apps are [Pomolectron](../examples/pomolectron), written by someone else, and [Notes](../examples/notes), written for this repository. Expect rough edges with yours, and [say so](https://github.com/fatihuzuntas/unhusk/issues).

**It does not write the port.** You or a coding agent does. For a large React app that is weeks of work, and unhusk does not make it smaller. It tells you when a screen is done.
