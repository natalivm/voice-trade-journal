/* Voice Trade Journal — UI, speech, storage and the stream overlay. */
(function () {
  'use strict';

  const P = window.VJParser;
  const J = window.VJJournal;
  const KEY_STATE = 'vtj.state.v1';
  const KEY_SET = 'vtj.settings.v1';
  const DEFAULTS = {
    wakeOn: true, wakeWord: 'log, journal', lang: 'en-US', feedback: 'chime',
    defaultQty: 1, feePerContract: 0,
    hudLayout: 'card', hudSize: 'm', hudMoney: 'both', hudHideSize: false,
    aliases: '',
  };
  // Overlay window sizes in CSS px, chosen for a 1920x1080 stream canvas at
  // 100% display scaling (README, "Stream setup", has the reasoning).
  const HUD_SIZES = {
    card: { s: [300, 260], m: [380, 330], l: [480, 420] },
    strip: { s: [720, 72], m: [960, 96], l: [1280, 124] },
  };

  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function load(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function saveState() { localStorage.setItem(KEY_STATE, JSON.stringify(state)); }
  function saveSettings() { localStorage.setItem(KEY_SET, JSON.stringify(settings)); }

  let state = load(KEY_STATE) || J.emptyState();
  let settings = Object.assign({}, DEFAULTS, load(KEY_SET) || {});
  // v1 shipped with "journal" alone; people say "log buy …", so add it.
  if (String(settings.wakeWord).trim().toLowerCase() === 'journal') settings.wakeWord = DEFAULTS.wakeWord;
  const view = { tab: 'day', anchor: J.dayKey(Date.now()) };
  const HUD_ONLY = /[?&]hud\b/.test(location.search);
  // index.html?hud=strip / ?hud=card pins that overlay window's layout.
  const HUD_FORCE = (location.search.match(/[?&]hud=(card|strip)\b/) || [])[1] || null;
  const hudLayout = () => HUD_FORCE || settings.hudLayout;

  // ------------------------------------------------------------- formatting

  const money = (n, opts) => {
    const o = opts || {};
    if (n == null || Number.isNaN(n)) return '—';
    const abs = Math.abs(n);
    const digits = o.whole ? 0 : o.compact && abs >= 1000 ? 0 : 2;
    const s = abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (o.unsigned) return `$${s}`;
    return `${n > 0.004 ? '+' : n < -0.004 ? '−' : ''}$${s}`;
  };
  const pct = (n) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0.05 ? '+' : n < -0.05 ? '−' : ''}${Math.abs(n).toFixed(1)}%`);
  const cls = (n) => (n > 0.004 ? 'up' : n < -0.004 ? 'down' : 'flat');
  const price = (n) => (n == null ? '—' : `$${Number(n).toFixed(2)}`);
  const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const ago = (ms) => {
    const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${pad2(m % 60)}`;
  };
  const pad2 = (n) => String(n).padStart(2, '0');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;
  const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const keyOf = (d) => J.dayKey(d.getTime());
  const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
  const weekStart = (k) => { const d = parseKey(k); const off = (d.getDay() + 6) % 7; d.setDate(d.getDate() - off); return keyOf(d); };
  const todayKey = () => J.dayKey(Date.now());
  const fmtDay = (k, o) => parseKey(k).toLocaleDateString('en-US', o || { weekday: 'short', month: 'short', day: 'numeric' });

  const aliasMap = () => P.parseAliases(settings.aliases);
  const wakeWords = () => String(settings.wakeWord || '').split(',').map((w) => w.trim()).filter(Boolean);

  // =================================================================== HUD

  let pip = null; // Document Picture-in-Picture window
  let popup = null; // fallback window

  function hudHTML() {
    const today = todayKey();
    const st = J.stats(state, today, today, settings);
    const wk0 = weekStart(today);
    const wst = J.stats(state, wk0, addDays(wk0, 6), settings);
    const open = J.openPositions(state);
    const recent = st.closedTrades.slice().sort((a, b) => b.s.closedAt - a.s.closedAt);
    const showUsd = settings.hudMoney !== 'pct';
    const showPct = settings.hudMoney !== 'usd';
    const size = (q) => (settings.hudHideSize ? '' : ` ×${q}`);
    const pnlText = (net, cost) => {
      const parts = [];
      if (showUsd) parts.push(money(net, { whole: true }));
      if (showPct) parts.push(pct(cost ? (net / cost) * 100 : 0));
      return parts;
    };
    const live = !!(rec && listening);
    const ctl = `<div class="hud-ctl">
      ${HUD_ONLY ? '' : `<button data-hud="mic" aria-pressed="${live}" title="Microphone">🎙</button>`}
      ${HUD_FORCE ? '' : `<button data-hud="layout" title="Card / strip">${hudLayout() === 'card' ? '▭' : '▯'}</button>`}
      ${['s', 'm', 'l'].map((s) => `<button data-hud="size" data-size="${s}" aria-pressed="${settings.hudSize === s}">${s.toUpperCase()}</button>`).join('')}
    </div>`;
    const dayPnl = pnlText(st.pnl, st.cost);
    const pips = recent.slice(0, 10).reverse().map((t) => (t.s.result === 'win' ? '<span class="pw">▲</span>' : t.s.result === 'loss' ? '<span class="pl">▼</span>' : '<span>•</span>')).join('');

    if (hudLayout() === 'strip') {
      // One line, segments in priority order. The strip wraps onto lines the
      // window cannot show, so a segment that does not fit drops out WHOLE
      // (lowest priority first) instead of being squeezed to a stub.
      const o = open[0];
      const last = recent[0];
      return `<div class="hud hud-strip">${ctl}
        <span class="seg"><span class="k">Today</span><span class="big ${cls(st.pnl)}">${esc(dayPnl[0])}</span>${dayPnl[1] ? `<span class="m">${esc(dayPnl[1])}</span>` : ''}</span>
        <span class="seg"><span class="w">${st.wins}W</span><span class="l">${st.losses}L</span>${st.winRate == null ? '' : `<span>${Math.round(st.winRate)}%</span>`}</span>
        <span class="seg"><span class="k">Open</span>${o ? (() => { const w = J.walk(o); return `<span class="c">${esc(shortLabel(o))}${esc(size(w.openQty))}</span><span class="m">@ ${esc(price(w.avgEntry))}</span>`; })() : '<span class="m">flat</span>'}</span>
        <span class="seg"><span class="k">Week</span><span class="${cls(wst.pnl)}">${esc(pnlText(wst.pnl, wst.cost)[0])}</span></span>
        ${last ? `<span class="seg"><span class="k">Last</span><span class="c">${esc(shortLabel(last.pos))}</span><span class="${cls(last.s.net)}">${esc(pnlText(last.s.net, last.s.cost)[0])}</span></span>` : ''}
      </div>`;
    }

    const openRows = open.slice(0, 2).map((p) => {
      const w = J.walk(p);
      return `<div class="hud-row openpos"><span class="c">${esc(J.contractLabel(p))}${esc(size(w.openQty))}</span><span class="m">@ ${esc(price(w.avgEntry))}</span><span class="v m">${esc(ago(w.openedAt))}</span></div>`;
    }).join('') + (open.length > 2 ? `<div class="hud-row"><span class="m">+${open.length - 2} more</span></div>` : '');
    const lastRows = recent.slice(0, 3).map((t) => {
      const v = pnlText(t.s.net, t.s.cost);
      return `<div class="hud-row"><span class="c">${esc(shortLabel(t.pos))}</span><span class="v ${cls(t.s.net)}">${esc(v[0])}</span>${v[1] ? `<span class="m">${esc(v[1])}</span>` : ''}</div>`;
    }).join('');
    return `<div class="hud hud-card">${ctl}
      <div class="hud-top"><span class="hud-dot ${live ? 'live' : ''}"></span><span>Today</span><span class="hud-date">${esc(fmtDay(today))}</span></div>
      <div class="hud-pnl ${cls(st.pnl)}">${esc(dayPnl[0])}${dayPnl[1] ? `<span class="hud-pct">${esc(dayPnl[1])}</span>` : ''}</div>
      <div class="hud-wl"><span class="w">${st.wins}W</span><span class="l">${st.losses}L</span><span class="rate">${st.winRate == null ? '' : `${Math.round(st.winRate)}%`}</span><span class="hud-pips">${pips}</span></div>
      <div class="hud-sec">Open</div>
      <div class="hud-list">${openRows || '<div class="hud-row hud-flat">Flat — no position</div>'}</div>
      ${lastRows ? `<div class="hud-sec">Last trades</div><div class="hud-list">${lastRows}</div>` : ''}
      <div class="hud-week">Week <b class="${cls(wst.pnl)}">${esc(pnlText(wst.pnl, wst.cost)[0])}</b> · ${wst.wins}W ${wst.losses}L</div>
    </div>`;
  }

  // "TSLA 420P" — the overlay's rows are narrow, so the expiry goes unless
  // it is something other than today's (0DTE is the default on this board).
  function shortLabel(p) {
    const full = J.contractLabel(p);
    return full.replace(/ 0DTE\b/, '');
  }

  function renderHud() {
    if (HUD_ONLY) { $('#hudRoot').innerHTML = hudHTML(); return; }
    if (pip && pip.document) {
      const root = pip.document.getElementById('hudRoot');
      if (root) root.innerHTML = hudHTML();
    }
  }

  function copyStyles(targetDoc) {
    // Prefer inlining the rules (no flash). A file:// page may refuse access to
    // its own stylesheet's rules; fall back to linking it.
    let inlined = false;
    for (const ss of Array.from(document.styleSheets)) {
      try {
        const css = Array.from(ss.cssRules).map((r) => r.cssText).join('\n');
        const el = targetDoc.createElement('style');
        el.textContent = css;
        targetDoc.head.appendChild(el);
        inlined = true;
      } catch (e) { /* cross-origin or file:// */ }
    }
    if (!inlined) {
      const link = targetDoc.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL('style.css', location.href).href;
      targetDoc.head.appendChild(link);
    }
  }

  async function openHud() {
    const [w, h] = HUD_SIZES[settings.hudLayout][settings.hudSize];
    if ('documentPictureInPicture' in window) {
      if (pip && !pip.closed) { closeHud(); return; }
      try {
        pip = await window.documentPictureInPicture.requestWindow({ width: w, height: h });
      } catch (e) {
        toast(`Could not open the overlay: ${e.message}`, 'err');
        return;
      }
      copyStyles(pip.document);
      pip.document.title = 'Trade overlay';
      pip.document.body.className = 'hud-body';
      const root = pip.document.createElement('div');
      root.id = 'hudRoot';
      pip.document.body.appendChild(root);
      pip.document.addEventListener('click', onHudClick);
      pip.addEventListener('pagehide', () => { pip = null; updateHudBtn(); });
      renderHud();
      updateHudBtn();
      return;
    }
    // No always-on-top API (Firefox, Safari): open a plain popup instead.
    popup = window.open('index.html?hud', 'vtj-hud', `popup,width=${w},height=${h}`);
    toast('This browser cannot keep a window on top. Opened the overlay as a popup — use Chrome or Edge for always-on-top, or pin it with PowerToys (Win+Ctrl+T).', 'warn', { ttl: 12000 });
  }

  function closeHud() { if (pip) { pip.close(); pip = null; } updateHudBtn(); }

  function updateHudBtn() {
    const b = $('#hudBtn');
    if (!b) return;
    const on = !!(pip && !pip.closed);
    b.textContent = on ? 'Close overlay' : 'Stream overlay';
    b.classList.toggle('primary', on);
  }

  function resizeHudWindow(win) {
    const [w, h] = HUD_SIZES[hudLayout()][settings.hudSize];
    try {
      // resizeTo sets the OUTER size; add the window chrome back on.
      const dw = win.outerWidth - win.innerWidth;
      const dh = win.outerHeight - win.innerHeight;
      win.resizeTo(w + dw, h + dh);
    } catch (e) { /* not allowed here: the user can drag-resize */ }
  }

  function onHudClick(e) {
    const b = e.target.closest('[data-hud]');
    if (!b) return;
    const win = HUD_ONLY ? window : pip;
    const what = b.dataset.hud;
    if (what === 'mic') { toggleMic(); return; }
    if (what === 'layout') settings.hudLayout = settings.hudLayout === 'card' ? 'strip' : 'card';
    if (what === 'size') settings.hudSize = b.dataset.size;
    saveSettings();
    if (win) resizeHudWindow(win);
    renderHud();
  }

  // ============================================================ the views

  function tiles(st, heroLabel) {
    const pf = st.profitFactor;
    return `<div class="tiles">
      <div class="tile hero"><div class="tile-label">${esc(heroLabel)}</div>
        <div class="tile-value ${cls(st.pnl)}">${esc(money(st.pnl))}</div>
        <div class="tile-sub">${st.cost ? `${esc(pct(st.pct))} on ${esc(money(st.cost, { unsigned: true }))} deployed` : 'no closed trades'}${st.fees ? ` · fees ${esc(money(st.fees, { unsigned: true }))}` : ''}</div></div>
      <div class="tile"><div class="tile-label">Win rate</div>
        <div class="tile-value">${st.winRate == null ? '—' : `${Math.round(st.winRate)}%`}</div>
        <div class="tile-sub">${plural(st.wins, 'win')} · ${plural(st.losses, 'loss', 'losses')}${st.scratches ? ` · ${st.scratches} even` : ''}</div></div>
      <div class="tile"><div class="tile-label">Avg win</div>
        <div class="tile-value ${st.avgWin ? 'up' : ''}">${esc(st.avgWin == null ? '—' : money(st.avgWin, { compact: true }))}</div>
        <div class="tile-sub">best ${esc(st.best ? money(st.best.s.net, { compact: true }) : '—')}</div></div>
      <div class="tile"><div class="tile-label">Avg loss</div>
        <div class="tile-value ${st.avgLoss ? 'down' : ''}">${esc(st.avgLoss == null ? '—' : money(st.avgLoss, { compact: true }))}</div>
        <div class="tile-sub">worst ${esc(st.worst ? money(st.worst.s.net, { compact: true }) : '—')}</div></div>
      <div class="tile"><div class="tile-label">Profit factor</div>
        <div class="tile-value">${pf == null ? '—' : pf === Infinity ? '∞' : pf.toFixed(2)}</div>
        <div class="tile-sub">${st.trades} closed · exp. ${esc(st.expectancy == null ? '—' : money(st.expectancy, { compact: true }))}</div></div>
    </div>`;
  }

  function tradesTable(positions) {
    if (!positions.length) return '<div class="empty">No trades.</div>';
    const rows = positions.map((p) => {
      const s = J.summarize(p, settings);
      const result = s.closed ? s.result : 'open';
      const chip = result === 'win' ? '<span class="chip win">▲ Win</span>' : result === 'loss' ? '<span class="chip loss">▼ Loss</span>'
        : result === 'open' ? '<span class="chip open">Open</span>' : '<span class="chip">Even</span>';
      const pl = s.closedQty ? `<span class="${cls(s.net)}">${esc(money(s.net))}</span>` : '<span class="muted">—</span>';
      return `<tr data-id="${esc(p.id)}" tabindex="0">
        <td class="num">${esc(timeOf(s.openedAt))}${s.closedAt ? `<span class="muted"> → ${esc(timeOf(s.closedAt))}</span>` : ''}</td>
        <td><strong>${esc(J.contractLabel(p))}</strong></td>
        <td class="r num">${s.openedQty}</td>
        <td class="r num">${esc(price(s.avgEntry))}</td>
        <td class="r num">${esc(price(s.avgExit))}</td>
        <td class="r num">${pl}</td>
        <td class="r num">${s.closedQty ? `<span class="${cls(s.net)}">${esc(pct(s.pct))}</span>` : ''}</td>
        <td>${chip}</td>
        <td class="note">${esc(p.notes.map((n) => n.text).join(' · '))}</td>
      </tr>`;
    }).join('');
    return `<table class="trades"><thead><tr><th>Time</th><th>Contract</th><th class="r">Qty</th><th class="r">Entry</th>
      <th class="r">Exit</th><th class="r">P&amp;L</th><th class="r">Return</th><th>Result</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function positionsTouching(fromKey, toKey) {
    return state.positions
      .filter((p) => p.fills.some((f) => { const k = J.dayKey(f.at); return k >= fromKey && k <= toKey; }))
      .sort((a, b) => J.walk(a).openedAt - J.walk(b).openedAt);
  }

  function renderDay() {
    const k = view.anchor;
    const st = J.stats(state, k, k, settings);
    $('#rangeLabel').textContent = fmtDay(k, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    $('#view').innerHTML = tiles(st, k === todayKey() ? 'Today' : 'Net P&L') +
      `<div class="card"><h3>Trades</h3>${tradesTable(positionsTouching(k, k))}</div>`;
  }

  function weekBars(days, byDay) {
    // Diverging columns from one zero baseline: ≤24px wide, 4px rounded data
    // end, square at the baseline, value at the tip.
    const W = 760;
    const H = 230;
    const top = 26;
    const bottom = 30;
    const plotH = H - top - bottom;
    const vals = days.map((k) => (byDay[k] ? byDay[k].pnl : 0));
    const maxAbs = Math.max(1, ...vals.map(Math.abs));
    const hasNeg = vals.some((v) => v < 0);
    const hasPos = vals.some((v) => v > 0);
    // Put the baseline where the data needs it.
    const posShare = hasPos && hasNeg ? Math.max(...vals) / (Math.max(...vals) - Math.min(...vals)) : hasNeg ? 0 : 1;
    const zeroY = top + plotH * posShare;
    const scale = (hasPos && hasNeg) ? plotH / (Math.max(...vals) - Math.min(...vals)) : plotH / maxAbs;
    const band = W / days.length;
    const bw = Math.min(24, band * 0.4);
    const r = 4;
    const bars = days.map((k, i) => {
      const v = vals[i];
      const d = byDay[k];
      const cx = band * i + band / 2;
      const x = cx - bw / 2;
      const h = Math.abs(v) * scale;
      let path = '';
      if (h >= 0.5) {
        const rr = Math.min(r, h);
        path = v >= 0
          ? `M${x},${zeroY} V${zeroY - h + rr} Q${x},${zeroY - h} ${x + rr},${zeroY - h} H${x + bw - rr} Q${x + bw},${zeroY - h} ${x + bw},${zeroY - h + rr} V${zeroY} Z`
          : `M${x},${zeroY} V${zeroY + h - rr} Q${x},${zeroY + h} ${x + rr},${zeroY + h} H${x + bw - rr} Q${x + bw},${zeroY + h} ${x + bw},${zeroY + h - rr} V${zeroY} Z`;
      }
      const label = d ? money(v, { whole: true }) : '';
      const ly = v >= 0 ? zeroY - h - 7 : zeroY + h + 15;
      const tipLines = d ? `${money(v)}|${fmtDay(k)} · ${d.trades} closed · ${d.wins}W ${d.losses}L` : `No trades|${fmtDay(k)}`;
      return `<g class="bar" tabindex="${d ? 0 : -1}" data-tip="${esc(tipLines)}" data-day="${k}">
        <rect x="${cx - band / 2}" y="${top - 20}" width="${band}" height="${plotH + 40}" fill="transparent"></rect>
        ${path ? `<path d="${path}" fill="var(${v >= 0 ? '--win' : '--loss'})"></path>` : ''}
        ${label ? `<text class="val" x="${cx}" y="${ly}" text-anchor="middle">${esc(label)}</text>` : ''}
        <text x="${cx}" y="${H - 8}" text-anchor="middle">${esc(fmtDay(k, { weekday: 'short' }))} ${parseKey(k).getDate()}</text>
      </g>`;
    }).join('');
    return `<div class="bars"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily net P&L for the week">
      <line x1="0" x2="${W}" y1="${zeroY}" y2="${zeroY}" stroke="var(--baseline)" stroke-width="1"></line>${bars}</svg></div>`;
  }

  function renderWeek() {
    const k0 = weekStart(view.anchor);
    const k6 = addDays(k0, 6);
    const st = J.stats(state, k0, k6, settings);
    $('#rangeLabel').textContent = `${fmtDay(k0, { month: 'short', day: 'numeric' })} – ${fmtDay(k6, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    let days = Array.from({ length: 7 }, (_, i) => addDays(k0, i));
    // Weekends only when something happened on them.
    days = days.filter((k, i) => i < 5 || st.byDay[k]);
    const rows = days.map((k) => {
      const d = st.byDay[k];
      const decided = d ? d.wins + d.losses : 0;
      return `<tr data-day="${k}" tabindex="0"><td>${esc(fmtDay(k))}</td>
        <td class="r num ${d ? cls(d.pnl) : 'muted'}">${d ? esc(money(d.pnl)) : '—'}</td>
        <td class="r num">${d ? d.trades : 0}</td>
        <td class="r num">${d ? `${d.wins}W ${d.losses}L` : '—'}</td>
        <td class="r num">${decided ? `${Math.round((d.wins / decided) * 100)}%` : '—'}</td></tr>`;
    }).join('');
    $('#view').innerHTML = tiles(st, 'Week net P&L') +
      `<div class="card"><h3>Daily P&amp;L</h3>${weekBars(days, st.byDay)}</div>
       <div class="card"><h3>By day</h3><table class="days"><thead><tr><th>Day</th><th class="r">Net P&amp;L</th>
       <th class="r">Closed</th><th class="r">W / L</th><th class="r">Win rate</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function renderMonth() {
    const a = parseKey(view.anchor);
    const first = new Date(a.getFullYear(), a.getMonth(), 1);
    const last = new Date(a.getFullYear(), a.getMonth() + 1, 0);
    const k1 = keyOf(first);
    const kN = keyOf(last);
    const st = J.stats(state, k1, kN, settings);
    $('#rangeLabel').textContent = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const gridStart = weekStart(k1);
    const maxAbs = Math.max(1, ...Object.values(st.byDay).map((d) => Math.abs(d.pnl)));
    const today = todayKey();
    const head = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Week'].map((d) => `<div class="cal-h">${d}</div>`).join('');
    let cells = '';
    for (let w = 0; w < 6; w++) {
      const ws = addDays(gridStart, w * 7);
      if (ws > kN) break;
      let wPnl = 0; let wW = 0; let wL = 0; let wT = 0;
      for (let i = 0; i < 7; i++) {
        const k = addDays(ws, i);
        const inMonth = k >= k1 && k <= kN;
        const d = inMonth ? st.byDay[k] : null;
        if (d) { wPnl += d.pnl; wW += d.wins; wL += d.losses; wT += d.trades; }
        // Diverging tint: teal up, red down, grey (the surface) at zero; the
        // strength follows the size of the day against the month's biggest.
        const t = d ? 0.14 + 0.5 * Math.min(1, Math.abs(d.pnl) / maxAbs) : 0;
        const bg = d && Math.abs(d.pnl) > 0.004 ? `background: color-mix(in srgb, var(${d.pnl > 0 ? '--win' : '--loss'}) ${Math.round(t * 100)}%, var(--surface-2));` : '';
        cells += `<div class="cal-c${inMonth ? '' : ' out'}${d ? ' has' : ''}${k === today ? ' today' : ''}" ${d ? `data-day="${k}" tabindex="0" data-tip="${esc(`${money(d.pnl)}|${fmtDay(k)} · ${d.trades} closed · ${d.wins}W ${d.losses}L`)}"` : ''} style="${bg}">
          <span class="cal-d">${parseKey(k).getDate()}</span>
          ${d ? `<span class="cal-p">${esc(money(d.pnl, { whole: true }))}</span><span class="cal-n">${d.trades} · ${d.wins}W ${d.losses}L</span>` : ''}
        </div>`;
      }
      cells += `<div class="cal-c cal-w"><span class="cal-d">Week ${w + 1}</span>${wT || wPnl ? `<span class="cal-p ${cls(wPnl)}">${esc(money(wPnl, { whole: true }))}</span><span class="cal-n">${wW}W ${wL}L</span>` : '<span class="cal-n">—</span>'}</div>`;
    }
    $('#view').innerHTML = tiles(st, 'Month net P&L') + `<div class="card"><div class="cal">${head}${cells}</div></div>`;
  }

  function renderOpen() {
    const open = J.openPositions(state);
    $('#openList').innerHTML = open.length ? open.map((p) => {
      const w = J.walk(p);
      return `<div class="pos" data-id="${esc(p.id)}">
        <span class="pos-title">${esc(J.contractLabel(p))}</span>
        <span class="num">${w.openQty} @ ${esc(price(w.avgEntry))}</span>
        <span class="pos-meta">opened ${esc(timeOf(w.openedAt))} · ${esc(ago(w.openedAt))} ago${p.notes.length ? ` · ${esc(p.notes[p.notes.length - 1].text)}` : ''}</span>
        <form class="pos-close" data-close="${esc(p.id)}">
          <input type="number" step="0.01" min="0" placeholder="Exit price" aria-label="Exit price">
          <button class="btn sm primary" type="submit">Close</button>
          <button class="btn sm ghost" type="button" data-edit="${esc(p.id)}">Edit</button>
        </form>
      </div>`;
    }).join('') : '<div class="open-empty">Flat. Say or type a buy to open a position.</div>';
  }

  function renderView() {
    $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === view.tab)));
    if (view.tab === 'day') renderDay();
    else if (view.tab === 'week') renderWeek();
    else renderMonth();
  }

  function renderAll() {
    if (HUD_ONLY) { renderHud(); return; }
    renderOpen();
    renderView();
    renderHud();
  }

  // ================================================================ actions

  function execute(cmd, heard) {
    if (cmd.kind === 'stop') { micStop(); toast('Mic off', 'ok'); return; }
    const res = J.apply(state, cmd, settings, Date.now());
    if (res.ok) {
      saveState();
      renderAll();
      toast(res.message, res.inferred ? 'warn' : 'ok', { heard, undo: res.action !== 'undone' });
      feedback(res.inferred ? 'warn' : 'ok', res.say);
    } else {
      toast(res.message, 'err', { heard });
      feedback('err', res.message);
    }
  }

  function runTyped(text) {
    const cmd = P.parse(text, { aliases: aliasMap(), now: new Date() });
    if (cmd.kind === 'none' || cmd.kind === 'wake') return;
    if (cmd.kind === 'unknown') { toast(cmd.reason, 'err'); feedback('err'); return; }
    execute(cmd, null);
  }

  // ================================================================ speech

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  let listening = false;
  let wantOn = false;
  let armedUntil = 0;
  let quietUntil = 0;
  let lastFinal = { text: '', at: 0 };
  let lastHint = 0;
  let restarts = [];

  function toggleMic() { if (wantOn) micStop(); else micStart(); }

  function micStart() {
    if (!SR) {
      toast('Voice needs Chrome or Edge (this browser has no speech recognition). Typing commands still works.', 'err', { ttl: 10000 });
      return;
    }
    ensureAudio();
    wantOn = true;
    startRec();
    updateMicUI();
  }

  function micStop() {
    wantOn = false;
    armedUntil = 0;
    if (rec) { try { rec.stop(); } catch (e) { /* already stopped */ } }
    updateMicUI();
  }

  function startRec() {
    // Chrome ends a session after a silence or about a minute; restart it,
    // but back off if it keeps dying (offline, mic unplugged).
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 10000);
    restarts.push(now);
    if (restarts.length > 6) {
      setMicState('Speech service keeps stopping — retrying…');
      setTimeout(() => { if (wantOn) { restarts = []; startRec(); } }, 4000);
      return;
    }
    rec = new SR();
    rec.lang = settings.lang || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 4;
    rec.onstart = () => { listening = true; updateMicUI(); };
    rec.onresult = onResult;
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        wantOn = false;
        toast('Microphone permission was denied. Allow it from the icon in the address bar, then press the mic again.', 'err', { ttl: 12000 });
      } else if (e.error === 'audio-capture') {
        wantOn = false;
        toast('No microphone found.', 'err');
      } else if (e.error === 'network') {
        setMicState('Speech service unreachable — check the connection');
      }
    };
    rec.onend = () => {
      listening = false;
      updateMicUI();
      if (wantOn) setTimeout(() => { if (wantOn) startRec(); }, 250);
    };
    try { rec.start(); } catch (e) { /* start() while starting: ignore */ }
  }

  const RANK = { trade: 5, undo: 4, note: 4, stop: 4, wake: 2, unknown: 1, none: 0 };

  function parseAlt(text, needWake) {
    const base = { aliases: aliasMap(), now: new Date() };
    if (!needWake) return P.parse(text, base);
    let best = { kind: 'none' };
    for (const w of wakeWords()) {
      const r = P.parse(text, Object.assign({ wakeWord: w }, base));
      if (RANK[r.kind] > RANK[best.kind]) best = r;
    }
    return best;
  }

  function onResult(e) {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) {
        const alts = Array.from(res).map((a) => a.transcript.trim()).filter(Boolean);
        if (alts.length) handleFinal(alts);
      } else interim += res[0].transcript;
    }
    $('#interim').textContent = interim;
  }

  function handleFinal(alts) {
    const now = Date.now();
    if (now < quietUntil) return; // our own spoken confirmation
    if (alts[0] === lastFinal.text && now - lastFinal.at < 1500) return;
    lastFinal = { text: alts[0], at: now };
    $('#interim').textContent = alts[0];

    const needWake = settings.wakeOn && wakeWords().length > 0;
    const armed = now < armedUntil;
    let best = null;
    for (const alt of alts) {
      let r = parseAlt(alt, needWake);
      // Wake word said on its own a moment ago: this utterance is the command.
      if (armed && (r.kind === 'none' || r.kind === 'unknown')) {
        const r2 = parseAlt(alt, false);
        if (RANK[r2.kind] > RANK[r.kind]) r = r2;
      }
      if (!best || RANK[r.kind] > RANK[best.kind]) best = r;
      if (best.kind === 'trade' && (best.symbol || best.verb === 'sell')) break;
    }
    if (!best || best.kind === 'none') {
      // A complete trade said WITHOUT the wake word: don't log it (it may be
      // chatter), but say why nothing happened instead of staying silent.
      if (needWake) {
        const bare = parseAlt(alts[0], false);
        if (bare.kind === 'trade' && bare.price && now - lastHint > 20000) {
          lastHint = now;
          toast(`Heard a trade but no wake word, so nothing was logged. Start with “${wakeWords()[0]}”: ${wakeWords()[0]} ${alts[0]}`, 'warn', { heard: alts[0], ttl: 9000 });
        }
      }
      return; // chatter
    }
    if (best.kind === 'wake') {
      armedUntil = now + 6000;
      setMicState('Listening for a command…');
      $('#micBtn').classList.add('armed');
      feedback('armed');
      setTimeout(() => { if (Date.now() >= armedUntil) { $('#micBtn').classList.remove('armed'); updateMicUI(); } }, 6100);
      return;
    }
    armedUntil = 0;
    $('#micBtn').classList.remove('armed');
    if (best.kind === 'unknown') {
      // Most "unknowns" are just talking — including the wake word said in
      // passing ("my journal is…"). Only complain when a command was started
      // (a buy/sell with no price) or the wake word was said on its own first,
      // so viewers don't hear error chimes during normal chat.
      if (best.verb || armed) { toast(best.reason, 'err', { heard: alts[0] }); feedback('err'); }
      return;
    }
    execute(best, alts[0]);
  }

  function setMicState(t) { $('#micState').textContent = t; }

  function updateMicUI() {
    if (HUD_ONLY) return;
    const b = $('#micBtn');
    b.setAttribute('aria-pressed', String(wantOn));
    $('#micLabel').textContent = wantOn ? 'Listening' : 'Start listening';
    if (!wantOn) setMicState('Mic off');
    else if (!listening) setMicState('Starting…');
    else setMicState(settings.wakeOn ? `Say “${wakeWords()[0] || 'journal'} …”` : 'Listening');
    renderHud();
  }

  // ============================================================== feedback

  let audio = null;
  function ensureAudio() {
    if (!audio && (window.AudioContext || window.webkitAudioContext)) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio && audio.state === 'suspended') audio.resume();
  }

  function tone(freqs, dur) {
    if (!audio) return;
    let t = audio.currentTime;
    freqs.forEach((f) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
      t += dur * 0.8;
    });
  }

  function feedback(kind, phrase) {
    if (settings.feedback === 'off') return;
    if (settings.feedback === 'voice' && phrase && window.speechSynthesis && kind !== 'armed') {
      const u = new SpeechSynthesisUtterance(phrase);
      u.rate = 1.15;
      quietUntil = Date.now() + 8000;
      u.onend = () => { quietUntil = Date.now() + 600; };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
      return;
    }
    if (kind === 'ok') tone([660, 990], 0.09);
    else if (kind === 'warn') tone([660, 880, 660], 0.08);
    else if (kind === 'armed') tone([880], 0.06);
    else tone([330, 220], 0.14);
  }

  // ================================================================= toasts

  function toast(msg, type, opts) {
    if (HUD_ONLY) return;
    const o = opts || {};
    const el = document.createElement('div');
    el.className = `toast ${type || ''}`;
    const m = document.createElement('div');
    m.className = 'toast-msg';
    m.textContent = msg;
    if (o.heard) {
      const h = document.createElement('span');
      h.className = 'toast-heard';
      h.textContent = `heard: “${o.heard}”`;
      m.appendChild(h);
    }
    el.appendChild(m);
    if (o.undo) {
      const b = document.createElement('button');
      b.className = 'btn sm';
      b.textContent = 'Undo';
      b.onclick = () => { execute({ kind: 'undo' }); el.remove(); };
      el.appendChild(b);
    }
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), o.ttl || (type === 'err' ? 8000 : 6000));
    while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
  }

  // ================================================================ tooltip

  function bindTips() {
    const tip = $('#tip');
    const show = (el, x, y) => {
      const [a, b] = el.dataset.tip.split('|');
      tip.innerHTML = '';
      const s = document.createElement('strong');
      s.textContent = a;
      tip.appendChild(s);
      tip.appendChild(document.createTextNode(b || ''));
      tip.hidden = false;
      const r = tip.getBoundingClientRect();
      tip.style.left = `${Math.min(window.innerWidth - r.width - 8, x + 14)}px`;
      tip.style.top = `${Math.max(8, y - r.height - 10)}px`;
    };
    document.addEventListener('pointermove', (e) => {
      const el = e.target.closest && e.target.closest('[data-tip]');
      if (el) show(el, e.clientX, e.clientY); else tip.hidden = true;
    });
    document.addEventListener('focusin', (e) => {
      const el = e.target.closest && e.target.closest('[data-tip]');
      if (el) { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top); } else tip.hidden = true;
    });
  }

  // ============================================================ edit dialog

  let editing = null;
  const toLocalInput = (ms) => { const d = new Date(ms); return `${keyOf(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

  function openEdit(id) {
    const p = state.positions.find((x) => x.id === id);
    if (!p) return;
    editing = p.id;
    const f = $('#editForm');
    f.symbol.value = p.symbol || '';
    f.type.value = p.type || 'call';
    f.strike.value = p.strike == null ? '' : p.strike;
    f.expiry.value = p.expiry || '';
    f.side.value = p.side;
    f.notes.value = p.notes.map((n) => n.text).join('\n');
    $('#fillRows').innerHTML = p.fills.slice().sort((a, b) => a.at - b.at).map((x) => `<tr data-fill="${esc(x.id)}">
      <td><select name="kind"><option value="open"${x.kind === 'open' ? ' selected' : ''}>${p.side === 'short' ? 'Sell (open)' : 'Buy (open)'}</option>
        <option value="close"${x.kind === 'close' ? ' selected' : ''}>${p.side === 'short' ? 'Buy (close)' : 'Sell (close)'}</option></select></td>
      <td><input name="qty" type="number" min="1" step="1" value="${x.qty}" class="num"></td>
      <td><input name="price" type="number" min="0" step="0.01" value="${x.price}" class="num"></td>
      <td><input name="at" type="datetime-local" value="${toLocalInput(x.at)}"></td>
      <td><button type="button" class="btn sm ghost" data-delfill="${esc(x.id)}" aria-label="Delete fill">✕</button></td>
    </tr>`).join('');
    $('#editDlg').showModal();
  }

  function saveEdit() {
    const p = state.positions.find((x) => x.id === editing);
    if (!p) return;
    const f = $('#editForm');
    p.symbol = f.symbol.value.trim().toUpperCase() || p.symbol;
    p.type = f.type.value;
    p.strike = f.strike.value === '' ? null : parseFloat(f.strike.value);
    p.expiry = f.expiry.value || null;
    p.side = f.side.value;
    const old = p.notes;
    p.notes = f.notes.value.split('\n').map((t) => t.trim()).filter(Boolean)
      .map((t, i) => ({ text: t, at: (old[i] && old[i].at) || Date.now() }));
    p.fills = $$('#fillRows tr').map((tr) => {
      const prev = p.fills.find((x) => x.id === tr.dataset.fill) || {};
      const at = new Date($('[name=at]', tr).value).getTime();
      return Object.assign({}, prev, {
        kind: $('[name=kind]', tr).value,
        qty: Math.max(1, parseInt($('[name=qty]', tr).value, 10) || 1),
        price: Math.max(0, parseFloat($('[name=price]', tr).value) || 0),
        at: Number.isFinite(at) ? at : prev.at,
      });
    });
    if (!p.fills.length) state.positions = state.positions.filter((x) => x.id !== p.id);
    // Undo works on the voice log; a hand edit makes those entries stale.
    state.log = state.log.filter((l) => l.posId !== p.id);
    saveState();
    renderAll();
    toast(`Saved ${J.contractLabel(p)}`, 'ok');
  }

  // =============================================================== settings

  function openSettings() {
    const f = $('#settingsForm');
    Object.keys(DEFAULTS).forEach((k) => {
      const el = f.elements[k];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!settings[k];
      else el.value = settings[k];
    });
    $('#settingsDlg').showModal();
  }

  function saveSettingsForm() {
    const f = $('#settingsForm');
    Object.keys(DEFAULTS).forEach((k) => {
      const el = f.elements[k];
      if (!el) return;
      if (el.type === 'checkbox') settings[k] = el.checked;
      else if (el.type === 'number') settings[k] = parseFloat(el.value) || 0;
      else settings[k] = el.value;
    });
    settings.defaultQty = Math.max(1, Math.round(settings.defaultQty || 1));
    saveSettings();
    if (rec && wantOn) { try { rec.stop(); } catch (e) { /* restarts with the new language */ } }
    if (pip) resizeHudWindow(pip);
    renderAll();
    updateMicUI();
  }

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ================================================================== boot

  function bind() {
    $('#micBtn').addEventListener('click', toggleMic);
    $('#hudBtn').addEventListener('click', openHud);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#cmdForm').addEventListener('submit', (e) => {
      e.preventDefault();
      ensureAudio();
      const t = $('#cmdInput').value.trim();
      if (!t) return;
      runTyped(t);
      $('#cmdInput').value = '';
    });
    $$('.tab').forEach((t) => t.addEventListener('click', () => { view.tab = t.dataset.tab; renderView(); }));
    $('#prevBtn').addEventListener('click', () => step(-1));
    $('#nextBtn').addEventListener('click', () => step(1));
    $('#todayBtn').addEventListener('click', () => { view.anchor = todayKey(); renderView(); });

    $('#openList').addEventListener('submit', (e) => {
      const f = e.target.closest('[data-close]');
      if (!f) return;
      e.preventDefault();
      const v = parseFloat($('input', f).value);
      if (!(v >= 0)) { toast('Enter the exit price', 'err'); return; }
      const p = state.positions.find((x) => x.id === f.dataset.close);
      const cmd = { kind: 'trade', verb: p.side === 'short' ? 'buy' : 'sell', intent: 'close', symbol: p.symbol, type: p.type,
        strike: p.strike, expiry: p.expiry, qty: null, qtyMode: 'all', price: v, raw: `close at ${v}` };
      execute(cmd, null);
    });
    $('#openList').addEventListener('click', (e) => { const b = e.target.closest('[data-edit]'); if (b) openEdit(b.dataset.edit); });
    $('#view').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-id]');
      if (row) { openEdit(row.dataset.id); return; }
      const day = e.target.closest('[data-day]');
      if (day && (day.closest('.cal') || day.closest('.days') || day.closest('.bars'))) {
        view.tab = 'day';
        view.anchor = day.dataset.day;
        renderView();
      }
    });
    $('#view').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const el = e.target.closest('[data-id],[data-day]');
      if (el) el.click();
    });

    $('#editDlg').addEventListener('close', () => { if ($('#editDlg').returnValue === 'save') saveEdit(); editing = null; });
    $('#fillRows').addEventListener('click', (e) => { const b = e.target.closest('[data-delfill]'); if (b) b.closest('tr').remove(); });
    $('#deleteTrade').addEventListener('click', () => {
      if (!editing || !confirm('Delete this trade?')) return;
      state.positions = state.positions.filter((x) => x.id !== editing);
      state.log = state.log.filter((l) => l.posId !== editing);
      saveState();
      $('#editDlg').close('deleted');
      renderAll();
    });

    $('#settingsDlg').addEventListener('close', () => { if ($('#settingsDlg').returnValue === 'save') saveSettingsForm(); });
    $('#exportCsv').addEventListener('click', () => download(`trades-${todayKey()}.csv`, J.toCSV(state, settings), 'text/csv'));
    $('#exportJson').addEventListener('click', () => download(`trade-journal-backup-${todayKey()}.json`,
      JSON.stringify({ app: 'voice-trade-journal', exportedAt: new Date().toISOString(), state, settings }, null, 2), 'application/json'));
    $('#importJson').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const s = data.state || data;
        if (!Array.isArray(s.positions)) throw new Error('not a journal backup');
        if (!confirm(`Replace the journal with ${s.positions.length} trades from this backup?`)) return;
        state = { version: 1, positions: s.positions, log: [] };
        if (data.settings) settings = Object.assign({}, DEFAULTS, data.settings);
        saveState(); saveSettings(); renderAll();
        toast('Backup restored', 'ok');
      } catch (err) {
        toast(`Could not restore: ${err.message}`, 'err');
      } finally { e.target.value = ''; }
    });
    $('#eraseAll').addEventListener('click', () => {
      if (!confirm('Erase every trade in this journal? Export a backup first if unsure.')) return;
      state = J.emptyState();
      saveState();
      renderAll();
      $('#settingsDlg').close('cancel');
    });

    document.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.querySelector('dialog[open]');
      if (typing) return;
      if (e.key === 'm' || e.key === 'M') { e.preventDefault(); toggleMic(); }
      else if (e.key === '/') { e.preventDefault(); $('#cmdInput').focus(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); execute({ kind: 'undo' }); }
    });
    bindTips();
  }

  function step(n) {
    if (view.tab === 'day') view.anchor = addDays(view.anchor, n);
    else if (view.tab === 'week') view.anchor = addDays(view.anchor, 7 * n);
    else { const d = parseKey(view.anchor); view.anchor = keyOf(new Date(d.getFullYear(), d.getMonth() + n, 1)); }
    renderView();
  }

  // Another window (the ?hud popup, or a second tab) changed the journal.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY_STATE) state = load(KEY_STATE) || J.emptyState();
    if (e.key === KEY_SET) settings = Object.assign({}, DEFAULTS, load(KEY_SET) || {});
    renderAll();
  });

  if (HUD_ONLY) {
    document.body.className = 'hud-body';
    $('#app').hidden = true;
    $('#hudRoot').hidden = false;
    document.title = 'Trade overlay';
    document.addEventListener('click', onHudClick);
    renderHud();
    setInterval(renderHud, 15000);
    return;
  }

  bind();
  renderAll();
  updateMicUI();
  updateHudBtn();
  // Keep "opened 4m ago" and the overlay's timers fresh.
  setInterval(() => { renderOpen(); renderHud(); }, 15000);
  // Roll the views over at midnight.
  let lastDay = todayKey();
  setInterval(() => { const k = todayKey(); if (k !== lastDay) { if (view.anchor === lastDay) view.anchor = k; lastDay = k; renderAll(); } }, 60000);

  // ---- Installable app (PWA). Served over http(s) only: a file:// page cannot
  // register a service worker, and works fine without one.
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* still works, just not offline */ });
  }
  // The Install button is always shown — except inside the installed app.
  // Chrome/Edge hand us a one-click prompt (beforeinstallprompt) once they
  // consider the page installable; until then, or in other browsers, the
  // button explains the menu route instead.
  let installEvt = null;
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches || navigator.standalone === true;
  $('#installBtn').hidden = standalone();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
  });
  $('#installBtn').addEventListener('click', async () => {
    if (installEvt) {
      installEvt.prompt();
      const choice = await installEvt.userChoice;
      installEvt = null;
      if (choice.outcome === 'accepted') $('#installBtn').hidden = true;
      return;
    }
    const ua = navigator.userAgent;
    let how;
    if (location.protocol === 'file:') how = 'Open the web address instead: natalivm.github.io/voice-trade-journal — a file on disk cannot be installed.';
    else if (/Edg\//.test(ua)) how = 'In Edge: … menu (top right) → Apps → Install this site as an app.';
    else if (/Chrome\//.test(ua)) how = 'In Chrome: ⋮ menu (top right) → Cast, save and share → Install page as app. (Or the install icon at the right end of the address bar.)';
    else if (/Safari\//.test(ua)) how = 'In Safari (Mac): File → Add to Dock. Voice works in Safari, but the always-on-top overlay needs Chrome or Edge.';
    else how = 'This browser cannot install apps. Open the link in Chrome or Edge to install it.';
    toast(how, 'warn', { ttl: 14000 });
  });
  window.addEventListener('appinstalled', () => {
    $('#installBtn').hidden = true;
    toast('Installed — open "Voice Trade Journal" from your Dock / Start menu next time.', 'ok', { ttl: 9000 });
  });

  // Testing hook (used by the screenshot script; harmless in normal use).
  window.__vtj = { execute: (t) => runTyped(t), hudHTML, settings: () => settings, render: renderAll };
})();
