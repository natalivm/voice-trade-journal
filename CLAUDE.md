# Voice Trade Journal

Static web app (PWA) for logging options trades by voice, with an always-on-top
stream overlay. Plain HTML/CSS/JS, no dependencies. Every push to `main` is a
release: `.github/workflows/deploy.yml` runs the tests, copies the browser files
into `dist/`, stamps `sw.js`'s cache name with the commit, and deploys to
GitHub Pages (Source: GitHub Actions). https://natalivm.github.io/voice-trade-journal/
A new browser-side file must be added to that workflow's `cp` line AND to
`SHELL` in `sw.js`, or the live app will 404 on it.

- `parser.js` / `journal.js` are pure UMD modules (browser global + `require`).
  Keep them DOM-free, so `node --test test/*.test.js` covers the parsing and the money.
- A trade command must carry a price. That rule keeps stream chatter out of the
  journal, so don't relax it to "fix" a phrase. Add the phrase to the parser and a test.
- Spoken confirmations (`res.say` in `journal.js`) must never contain
  buy/sell: the mic would hear them and log them again.
- Overlay (HUD) sizes in `HUD_SIZES` (`app.js`) and the table in README.md are one
  decision. Change both together.
- Win/loss colours (`--win` / `--loss`) were picked with the dataviz palette
  validator for colour-blind separation. Plain green/red fails it, so don't swap them back.
- `sw.js` is network-first. Bump its `VERSION` when the precached file list
  changes. Users' trades live in localStorage for this origin, so never change the
  storage keys (`vtj.state.v1`, `vtj.settings.v1`) without a migration.
- Layout: the app window is a narrow **dock** for the screen edge (the chart keeps
  the middle); the journal opens as `index.html#journal` in its own window, or sits
  beside the dock when the window is wider than 980 px. Windows talk over a
  `BroadcastChannel('vtj')`: alerts to a `?hud` popup, the hotkey from the journal
  window to the dock's mic.
- `fonts/SpaceGrotesk.woff2` is a Latin subset of the FULL font from github.com/google/fonts
  (the Google Fonts CSS copy drops the `zero` feature, and without it 0 and O are the
  same shape — "0DTE" read "ODTE"). Rebuild with
  `pyftsubset 'SpaceGrotesk[wght].ttf' --flavor=woff2 --layout-features='*' --unicodes=…`
  (needs `fonttools` and `brotli`), keeping `--layout-features='*'`.
