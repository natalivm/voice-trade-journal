# Voice Trade Journal

Say your trades out loud while you trade. The journal logs each fill, closes the
position when you sell, works out the P&L, and keeps your win/loss record by
day, week and month. A small always-on-top overlay shows today's numbers to
your stream, with a daily goal bar and animated WIN / LOSS alerts.

Everything runs in the browser and is stored on your own computer. There is no
server and no account.

## Open it

**https://natalivm.github.io/voice-trade-journal/**

Open that link in **Chrome or Edge**. These are the browsers with speech
recognition and the always-on-top overlay window.

### Install it as a desktop app

1. Open the link above in Chrome or Edge.
2. Click the **install** button (the ⤓ arrow at the top of the panel), or the
   install icon at the right end of the address bar.
3. It opens in its own window, with no tabs or address bar, and gets an icon in your
   Dock (Mac) or Start menu and taskbar (Windows). From then on, launch it like
   any other app. It updates itself whenever you open it online.

The first time you tap the mic orb (or press `Space` or `M`), allow the
microphone. Because the app has a web address, the browser remembers that choice.

## Where it sits on your screen

Streamers keep the chart in the middle and the controls off to the side: a panel
at the screen edge, an OBS dock, or a second monitor. The viewers get a small
overlay in a corner. The app follows that:

- **The dock** is the app window itself: a slim panel (420 px wide) with the mic,
  today's P&L, the goal bar, open positions and today's trades. The installed app
  **snaps to the right edge of the screen** the first time it opens; the ▯ button at
  the top moves it to the other edge. On a second monitor, just put it there.
  Any window under ~980 px wide shows the dock layout, so you can also drag it
  narrow yourself.
- **The journal** (day / week / month) opens in its own window from the
  **Journal** button. In a wide window it sits beside the dock instead.
- **The stream overlay** is a separate always-on-top window for viewers (below).
  You don't need to show the dock on stream.

`open-mac.command` and `open-windows.bat` do the same as the link: double-click
to open it in an app window without installing.

## Talking to it

Start each command with the **wake word** — `log` (or `journal`) — so nothing
you say to chat gets logged by accident. Or **press `Space`, then just say the
trade**: the orb turns amber for 8 seconds and the next thing you say is taken as
a command, no wake word needed (`Esc` cancels; Settings → Hotkey picks another
key such as F8):

| You say | It logs |
|---|---|
| `log buy AMD call 0DTE at 2.50` | opens 1 AMD 0DTE call @ $2.50 |
| `log buy 2 NVDA 135 puts at 1.10` | 2 contracts, strike 135 |
| `log buy SPY 590c 1DTE at 0.85` | `590c` / `590p` shorthand works |
| `log sell at 5` | closes the latest open position → **+$250** |
| `log sell AMD at 5` | closes the AMD one when several are open |
| `log sell 1 at 4.20` · `sell half at 4` · `trim at 4` | partial close |
| `log stopped out at 1.20` · `take profit at 6` | same as sell |
| `log buy 1 more at 1.80` | adds to the latest position, averaging the entry |
| `log sell to open SPY put at 1.50` … `buy to close at 0.50` | short premium |
| `log undo` · `scratch that` | removes the last thing logged |
| `log note waited for the reclaim` | note on the latest trade |
| `log stop listening` | mic off |

You can also pause after the wake word: say `log`, hear the short tone,
then the command. Typing a command into the box at the top works exactly the
same, without the wake word.

**How it stays out of the way of normal talk.** A trade needs a price
("at 2.50"), so "I'd buy AMD here" is ignored. With the wake word on, nothing
without it is acted on at all. Every logged trade shows a note with an **Undo**
button and plays a tone (or speaks it back, if you choose that in Settings).

**Prices.** Speech engines write "two fifty" as `2.50`, `2:50`, `2 50` or
`250`. All of them become **$2.50** — for options a 3-digit number is always read
as dollars and cents (`250` = $2.50, `125` = $1.25), since a contract is rarely over
$10. A 4-digit one (`1250` = $12.50) is over $10, so it is logged but flagged in
orange to check. Under a dollar, say `point 25` or `25 cents` ($0.25); a bare `25`
means $25. Say `dollars` to mean dollars (`250 dollars`). Shares are never
converted.

**Tickers.** Company names work (`Nvidia`, `Tesla`, `triple Q`, `spy`…). If one
keeps being heard wrong, add it under Settings → Ticker names, e.g.
`rocket lab = RKLB`.

**Mistakes.** Click any trade (or **Edit** on an open position) to fix the
ticker, strike, expiry, fills or notes, or to delete it.

## The numbers

- **P&L** = (exit − entry) × contracts × 100, minus your per-contract fee
  (Settings). Scaling in averages the entry; each partial close realises its share.
- **Win / loss** is decided when a position is fully closed, on the day it closed.
  Breakeven counts as "even", not a win.
- **Return %** is P&L divided by the premium you paid for the contracts that were closed.
- **Day / Week / Month** tabs: stat tiles (net P&L, win rate, average win and loss,
  profit factor, expectancy), the trade list, a daily P&L chart for the week, and
  a month calendar with weekly totals. Click a day to open it.
- **Daily goal and max loss** (Settings → Day, default $500 / $300): one bar
  from −max loss to +goal. It glows at the goal, and at the max loss the dock
  shows a red "call it a day" banner.
- **Streak**: 🔥 for two or more wins in a row today, ❄ for losses.
- Wins are teal and losses pink-red, and every number also has a +/− sign and ▲/▼, so
  the colours still read for colour-blind viewers.

## Stream overlay

Click **Stream overlay**. In Chrome and Edge it opens a small window that
**stays on top of every other window**, your trading platform included. It
updates live as you log trades. Hover over it to get the controls (mic, card or
strip, S/M/L). Viewers don't see them unless your mouse is over the window.

Two layouts:

- **Card** — a corner panel: today's P&L as the headline, the goal bar, W/L, win
  rate and streak, the open position with a live timer, the last two trades, and
  the week total.
- **Strip** — one line: Today · W/L · Goal · Open (· Week · Last, if there is room).
  Segments that don't fit drop out whole, least important first.

**Alerts.** Every trade pops a 3-second animation over the overlay (and the
dock's Today card): **WIN** with confetti, **LOSS** with a shake, **NEW TRADE** with
the contract. Turn them off in Settings → Look & stream overlay. The theme there
(neon violet, electric blue, gold rush) recolours the app and the overlay.

### Size and placement for viewers

The presets are sized for a **1920×1080 stream canvas**:

| Preset | Window | Share of the frame | Headline / body text in the stream |
|---|---|---|---|
| Card S | 300×276 | 16% × 26% | 36 px / 14 px |
| **Card M** (default) | **380×350** | **20% × 32%** | **46 px / 18 px** |
| Card L | 480×442 | 25% × 41% | 58 px / 23 px |
| Strip S | 720×72 | 38% × 7% | 22 px / 17 px |
| **Strip M** | **960×96** | **50% × 9%** | **30 px / 22 px** |
| Strip L | 1280×124 | 67% × 11% | 38 px / 28 px |

Why those numbers: most viewers watch a 1080p stream scaled down, on a laptop
or phone. The headline needs to be about 40 px or more in the 1080p frame to be
read at a glance, and body text about 18–20 px. Below roughly 16 px it blurs on a
phone. Card M and Strip M are the smallest sizes that meet both.

**Which one:** use the **strip** when the chart is the show; it costs 9% of the
frame height. Use the **card** when the P&L is part of the show.

**Where to put it:**

- Keep it **off the right edge**, where the chart's price axis is, and away from your webcam corner.
- **Strip: along the top**, over your platform's toolbar, which viewers don't need.
- **Card: bottom-left**, over the oldest candles. Keep it at least **80 px above
  the bottom edge**: Twitch and YouTube cover the bottom of the player with their
  controls when a viewer moves the mouse.
- Leave a 24 px margin from the frame edges.

**If your monitor isn't 1080p:** when OBS captures your whole screen, it scales
everything to fit 1920 wide, so the overlay shrinks or grows with it.

| Your display | Use |
|---|---|
| 1920×1080 at 100% scaling | **M** |
| 2560×1440 at 100% | **L** (M would come out at 75% size) |
| 2560×1440 at 125% | M |
| 3840×2160 (4K) at 150% | L |
| 3840×2160 at 200% | M |

**Best of all: capture the overlay window separately.** Add the overlay as
its own OBS **Window Capture** source. You can then keep it small on your own
screen and place and scale it in the scene wherever you like. Crop off its title
bar by Alt-dragging the source's top edge, about 30 px.

**Privacy for the stream:** in Settings → Stream overlay you can show P&L as
**% only** (no dollar amounts) and hide your contract count.

`index.html?hud=card` or `?hud=strip` opens just the overlay in a normal window
or tab (it reads the same journal and updates live). That is the fallback for
browsers without the always-on-top window. On Windows you can still pin it with
PowerToys → Always on Top (Win+Ctrl+T).

## Your data

Trades live in this browser's local storage, on this computer only.
Settings → Data has **Export CSV** (for a spreadsheet), **Back up (JSON)** and
**Restore**. Back up now and then: clearing the browser's site data erases the
journal. Opening the app in a different browser starts an empty journal.

## Limits worth knowing

- **Voice needs Chrome or Edge and an internet connection.** Their speech
  recognition is a cloud service: Chrome sends the audio to Google, Edge to
  Microsoft. Firefox has no speech recognition, so only typed commands work there.
- **Keep the dock window open.** It can sit behind other windows, but
  closing it closes the overlay and stops the mic. If you minimise it, some
  browser versions pause the mic.
- Your journal is stored by the browser for the web address it was opened from.
  Always open it the same way (the link, the launchers or the installed app all use
  the same address). Opening `index.html` as a local file starts a separate, empty journal.
- **The hotkey works only while the dock, the journal or the overlay window is
  focused.** Browsers can't listen to keys while another app (your broker) has
  focus — there, say "log …" instead.
- **Moving the window**: browsers let an installed app move and resize itself, but
  not a browser tab. If the dock button can't move the window, drag it to the edge.
- 1DTE/2DTE count weekdays only; market holidays are not skipped.

## Development

Plain HTML/CSS/JS with no build step and no dependencies.

- `parser.js` — speech transcript → command. Pure, unit-tested.
- `journal.js` — the ledger: fills, P&L, undo, stats, CSV. Pure, unit-tested.
- `app.js` — UI, speech loop, storage and the overlay window.
- `style.css` — app and overlay styles.
- `fonts/` — Space Grotesk (SIL Open Font License, `fonts/OFL.txt`), self-hosted so
  the app works offline.
- `sw.js` — service worker: installable, opens offline (bump `VERSION` when the file list changes).

Every push to `main` runs the tests, then `.github/workflows/deploy.yml` publishes the app to
GitHub Pages (Settings → Pages → Source: **GitHub Actions**). A failing test blocks the deploy.

```bash
node --test test/*.test.js
```
