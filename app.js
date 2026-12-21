/* Voice Trade Journal — UI, speech, storage and the stream overlay. */
(function () {
  'use strict';

  const P = window.VJParser;
  const J = window.VJJournal;
  const KEY_STATE = 'vtj.state.v1';
  const KEY_SET = 'vtj.settings.v1';
  const DEFAULTS = {
    wakeOn: true, wakeWord: 'log, journal', pttKey: 'Space', lang: 'en-US', feedback: 'chime',
    defaultQty: 1, feePerContract: 0, dailyGoal: 500, lossLimit: 300,
    theme: 'violet', alerts: true,
    hudLayout: 'card', hudSize: 'm', hudMoney: 'both', hudHideSize: false,
    aliases: '', dockSnapped: false,
  };
  // Overlay window sizes in CSS px, chosen for a 1920x1080 stream canvas at
  // 100% display scaling (README, "Stream setup", has the reasoning).
  const HUD_SIZES = {
    card: { s: [300, 276], m: [380, 350], l: [480, 442] },
    strip: { s: [720, 72], m: [960, 96], l: [1280, 124] },
  };
  // Width the dock snaps to at the edge of the screen. Under 980 px wide the
  // page drops the journal column and shows the dock alone.
  const DOCK_W = 420;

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
  // index.html#journal is the journal's own window (opened from the dock).
  const JOURNAL_WIN = !HUD_ONLY && location.hash === '#journal';
  // Windows of this app talk over one channel: the journal window's hotkey
  // reaches the dock's mic, and alerts reach a popup overlay.
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('vtj') : null;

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
  const pad2 = (n) => String(n).padStart(2, '0');
  const dur = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
  };
  // A length of time, never mistakable for a clock time: "45s", "12m", "1h05m".
  const span = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.round(s / 60);
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${pad2(m % 60)}m`;
  };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;
  const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const keyOf = (d) => J.dayKey(d.getTime());
  const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
  const weekStart = (k) => { const d = parseKey(k); const off = (d.getDay() + 6) % 7; d.setDate(d.getDate() - off); return keyOf(d); };
  const todayKey = () => J.dayKey(Date.now());
  const fmtDay = (k, o) => parseKey(k).toLocaleDateString('en-US', o || { weekday: 'short', month: 'short', day: 'numeric' });

  const aliasMap = () => P.parseAliases(settings.aliases);
  const wakeWords = () => String(settings.wakeWord || '').split(',').map((w) => w.trim()).filter(Boolean);
  const KEY_NAMES = { Space: 'Space', Backquote: '`', F8: 'F8', F9: 'F9', F10: 'F10' };
  const pttName = () => KEY_NAMES[settings.pttKey] || '';

  // "TSLA 420P" — the overlay's rows are narrow, so the expiry goes unless
  // it is something other than today's (0DTE is the default on this board).
  const shortLabel = (p) => J.contractLabel(p).replace(/ 0DTE\b/, '');

  // Today's numbers, shared by the dock and the overlay.
  function today() {
    const k = todayKey();
    const st = J.stats(state, k, k, settings);
    const recent = st.closedTrades.slice().sort((a, b) => b.s.closedAt - a.s.closedAt);
    let n = 0;
    let kind = null;
    for (const t of recent) {
      const r = t.s.result;
      if (r === 'scratch') continue;
      if (!kind) kind = r;
      if (r !== kind) break;
      n++;
    }
    return { k, st, recent, streak: { n, kind } };
  }

  // Goal bar: one track from −max loss to +goal, zero where they meet.
  function goalModel(pnl) {
    const goal = Math.max(0, Number(settings.dailyGoal) || 0);
    const lim = Math.max(0, Number(settings.lossLimit) || 0);
    if (!goal && !lim) return null;
    const span = goal + lim;
    const up = pnl >= 0;
    return {
      goal, lim, up,
      zero: (lim / span) * 100,
      fill: ((up ? Math.min(pnl, goal) : Math.min(-pnl, lim)) / span) * 100,
      hit: goal > 0 && pnl >= goal,
      limit: lim > 0 && pnl <= -lim,
      ofGoal: goal ? Math.round((pnl / goal) * 100) : null,
    };
  }

  function goalHTML(pnl, usd) {
    const g = goalModel(pnl);
    if (!g) return '';
    const now = g.hit ? '🎯 Goal hit' : g.limit ? '⛔ Max loss' : g.ofGoal != null && pnl > 0.004 ? `${g.ofGoal}% of goal` : '';
    const left = g.lim ? (usd ? `−$${g.lim.toLocaleString('en-US')}` : 'max loss') : '';
    const right = g.goal ? (usd ? `$${g.goal.toLocaleString('en-US')} goal` : 'goal') : '';
    return `<div class="goal${g.hit ? ' hit' : ''}${g.limit ? ' limit' : ''}" style="--zero:${g.zero.toFixed(2)}%">
      <div class="goal-track"><span class="goal-fill ${g.up ? 'win' : 'loss'}" data-w="${g.up ? '+' : '-'}${g.fill.toFixed(2)}" style="width:${g.fill.toFixed(2)}%"></span><span class="goal-zero"></span></div>
      <div class="goal-labels"><span>${esc(left)}</span><span class="now">${esc(now)}</span><span>${esc(right)}</span></div></div>`;
  }

  // ------------------------------------------------------------- animation

  // Numbers count up to their new value, and the goal bar grows into it,
  // instead of jumping. `scope` keeps the dock's and the overlay's apart.
  const prevNum = {};
  const prevBar = {};

  function countUp(el, scope, to, fmt) {
    if (!el) return;
    const from = prevNum[scope];
    prevNum[scope] = to;
    if (from == null || Math.abs(from - to) < 0.005) return;
    const win = el.ownerDocument.defaultView;
    const t0 = win.performance.now();
    const D = 900;
    el.textContent = fmt(from);
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / D);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(k < 1 ? from + (to - from) * e : to);
      if (k < 1 && el.isConnected) win.requestAnimationFrame(tick);
    };
    win.requestAnimationFrame(tick);
  }

  function growBar(root, scope) {
    const el = root && root.querySelector('.goal-fill');
    if (!el) return;
    const to = el.dataset.w;
    const from = prevBar[scope];
    prevBar[scope] = to;
    if (from == null || from === to || from[0] !== to[0]) return;
    const win = el.ownerDocument.defaultView;
    el.style.width = `${from.slice(1)}%`;
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => { el.style.width = `${to.slice(1)}%`; }));
  }

  // Live "how long has it been open" timers: every [data-since] in every window.
  function tickTimers() {
    const docs = [document];
    if (pip && pip.document) docs.push(pip.document);
    const now = Date.now();
    docs.forEach((d) => $$('[data-since]', d).forEach((el) => { el.textContent = dur(now - Number(el.dataset.since)); }));
  }

  // =================================================================== HUD

  let pip = null; // Document Picture-in-Picture window
  let popup = null; // fallback window

  function hudHTML() {
    const { k, st, recent, streak } = today();
    const wk0 = weekStart(k);
    const wst = J.stats(state, wk0, addDays(wk0, 6), settings);
    const open = J.openPositions(state);
    const showUsd = settings.hudMoney !== 'pct';
    const showPct = settings.hudMoney !== 'usd';
    const size = (q) => (settings.hudHideSize ? '' : ` ×${q}`);
    const main = (net, cost) => (showUsd ? money(net, { whole: true }) : pct(cost ? (net / cost) * 100 : 0));
    const second = (net, cost) => (showUsd && showPct ? pct(cost ? (net / cost) * 100 : 0) : '');
    const live = !!(rec && listening);
    const ctl = `<div class="hud-ctl">
      ${HUD_ONLY ? '' : `<button data-hud="mic" aria-pressed="${live}" title="Microphone">🎙</button>`}
      ${HUD_FORCE ? '' : `<button data-hud="layout" title="Card / strip">${hudLayout() === 'card' ? '▭' : '▯'}</button>`}
      ${['s', 'm', 'l'].map((s) => `<button data-hud="size" data-size="${s}" aria-pressed="${settings.hudSize === s}">${s.toUpperCase()}</button>`).join('')}
    </div>`;
    const rate = st.winRate == null ? '' : `${Math.round(st.winRate)}%`;
    const hv = `<span class="hv">${esc(main(st.pnl, st.cost))}</span>`;
    const sec = second(st.pnl, st.cost);

    if (hudLayout() === 'strip') {
      // One line, segments in priority order. The strip wraps onto lines the
      // window cannot show, so a segment that does not fit drops out WHOLE
      // (lowest priority first) instead of being squeezed to a stub.
      const o = open[0];
      const last = recent[0];
      const g = goalModel(st.pnl);
      const gw = g ? (g.up ? (g.goal ? Math.min(1, st.pnl / g.goal) : 0) : (g.lim ? Math.min(1, -st.pnl / g.lim) : 0)) * 100 : 0;
      const sk = streak.n >= 2 ? `<span class="${streak.kind === 'win' ? 'hot' : 'cold'}">${streak.kind === 'win' ? '🔥' : '❄'}${streak.n}</span>` : '';
      return `<div class="hud hud-strip neon">${ctl}
        <span class="seg"><span class="live-dot ${live ? 'on' : ''}"></span><span class="k">Today</span><span class="big ${cls(st.pnl)}">${hv}</span>${sec ? `<span class="m">${esc(sec)}</span>` : ''}</span>
        <span class="seg"><span class="w">${st.wins}W</span><span class="l">${st.losses}L</span>${rate ? `<span>${rate}</span>` : ''}${sk}</span>
        ${g ? `<span class="seg"><span class="k">${g.up ? 'Goal' : 'Risk'}</span><span class="mini-goal ${g.up ? '' : 'neg'}"><i style="width:${gw.toFixed(1)}%"></i></span>${g.hit ? '<span>🎯</span>' : ''}</span>` : ''}
        <span class="seg"><span class="k">Open</span>${o ? (() => { const w = J.walk(o); return `<span class="c">${esc(shortLabel(o))}${esc(size(w.openQty))}</span><span class="m">@ ${esc(price(w.avgEntry))}</span>`; })() : '<span class="m">flat</span>'}</span>
        <span class="seg"><span class="k">Week</span><span class="${cls(wst.pnl)}">${esc(main(wst.pnl, wst.cost))}</span></span>
        ${last ? `<span class="seg"><span class="k">Last</span><span class="c">${esc(shortLabel(last.pos))}</span><span class="${cls(last.s.net)}">${esc(main(last.s.net, last.s.cost))}</span></span>` : ''}
      </div>`;
    }

    const pips = recent.slice(0, 8).reverse().map((t) => (t.s.result === 'win' ? '<span class="pw">▲</span>' : t.s.result === 'loss' ? '<span class="pl">▼</span>' : '<span class="pe">•</span>')).join('');
    const sk = streak.n >= 2 ? `<span class="chip ${streak.kind === 'win' ? 'hot' : 'cold'}">${streak.kind === 'win' ? '🔥' : '❄'} ${streak.n}</span>` : '';
    const openRows = open.slice(0, 1).map((p) => {
      const w = J.walk(p);
      return `<div class="hc-row openpos"><span class="c">${esc(shortLabel(p))}${esc(size(w.openQty))}</span><span class="m">@ ${esc(price(w.avgEntry))}</span><span class="v m" data-since="${w.openedAt}">${esc(dur(Date.now() - w.openedAt))}</span></div>`;
    }).join('') + (open.length > 1 ? `<div class="hc-row"><span class="m">+${open.length - 1} more open</span></div>` : '');
    const lastRows = recent.slice(0, 2).map((t) => `<div class="hc-row"><span class="c">${esc(shortLabel(t.pos))}</span>
      <span class="v ${cls(t.s.net)}">${esc(main(t.s.net, t.s.cost))}</span>${second(t.s.net, t.s.cost) ? `<span class="m">${esc(second(t.s.net, t.s.cost))}</span>` : ''}</div>`).join('');
    return `<div class="hud hud-card neon">${ctl}
      <div class="hc-top"><span class="live-dot ${live ? 'on' : ''}"></span><span>${live ? 'Live' : 'Today'}</span><span class="date">${esc(fmtDay(k))}</span></div>
      <div class="hc-hero ${cls(st.pnl)}">${hv}${sec ? `<span class="pct">${esc(sec)}</span>` : ''}</div>
      ${goalHTML(st.pnl, showUsd)}
      <div class="hc-chips"><span class="chip w">▲ ${st.wins}W</span><span class="chip l">▼ ${st.losses}L</span>${rate ? `<span class="chip">${rate}</span>` : ''}${sk}<span class="pips">${pips}</span></div>
      <div class="hc-sec">Open</div>
      <div class="hc-list">${openRows || '<div class="hc-row hc-flat">Flat — no position</div>'}</div>
      ${lastRows ? `<div class="hc-sec">Last</div><div class="hc-list">${lastRows}</div>` : ''}
      <div class="hc-week">Week <b class="${cls(wst.pnl)}">${esc(main(wst.pnl, wst.cost))}</b> · ${wst.wins}W ${wst.losses}L</div>
    </div>`;
  }

  function renderHud() {
    let root = null;
    if (HUD_ONLY) root = $('#hudRoot');
    else if (pip && pip.document) root = pip.document.getElementById('hudRoot');
    if (!root) return;
    root.innerHTML = hudHTML();
    if (settings.hudMoney !== 'pct') countUp($('.hv', root), 'hud', today().st.pnl, (n) => money(n, { whole: true }));
    growBar(root, 'hud');
  }

  function copyStyles(targetDoc) {
    // Inline the rules (no flash), with relative url()s made absolute: the
    // overlay is an about:blank document and would resolve them against that.
    let inlined = false;
    for (const ss of Array.from(document.styleSheets)) {
      try {
        const base = ss.href || location.href;
        const css = Array.from(ss.cssRules).map((r) => r.cssText).join('\n')
          .replace(/url\("(?!data:|https?:|blob:)([^"]+)"\)/g, (m, u) => `url("${new URL(u, base).href}")`);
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
        pip = await window.documentPictureInPicture.requestWindow({ width: w, height: h, disallowReturnToOpener: true });
      } catch (e) {
        toast(`Could not open the overlay: ${e.message}`, 'err');
        return;
      }
      copyStyles(pip.document);
      pip.document.title = 'Trade overlay';
      pip.document.documentElement.dataset.theme = settings.theme;
      pip.document.body.className = 'hud-body';
      const root = pip.document.createElement('div');
      root.id = 'hudRoot';
      const al = pip.document.createElement('div');
      al.id = 'hudAlerts';
      al.className = 'hud-alerts';
      pip.document.body.append(root, al);
      pip.document.addEventListener('click', onHudClick);
      pip.document.addEventListener('keydown', onKey);
      pip.addEventListener('pagehide', () => { pip = null; delete prevNum.hud; delete prevBar.hud; updateHudBtn(); });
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
    $('#hudLabel').textContent = on ? 'Overlay live · close' : 'Stream overlay';
    b.classList.toggle('primary', !on);
    b.classList.toggle('live', on);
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

  // ================================================================ alerts

  function alertFor(res) {
    const p = state.positions.find((x) => x.id === res.posId);
    if (!p) return null;
    const label = shortLabel(p);
    const usd = settings.hudMoney !== 'pct';
    const w = J.walk(p);
    if (res.action === 'opened' || res.action === 'added') {
      return {
        kind: 'open',
        kicker: res.action === 'added' ? 'ADDED' : p.side === 'short' ? 'NEW SHORT' : 'NEW TRADE',
        amt: label,
        sub: `${settings.hudHideSize ? '' : `${w.openQty} `}@ ${price(w.avgEntry)}`,
      };
    }
    if (res.action !== 'closed' && res.action !== 'partial') return null;
    const net = Number(res.pnl) || 0;
    const last = p.fills[p.fills.length - 1];
    const cost = res.action === 'closed' ? J.summarize(p, settings).cost : (last && w.perFillCost[last.id]) || 0;
    const pc = cost ? (net / cost) * 100 : null;
    const kind = net > 0.004 ? 'win' : net < -0.004 ? 'loss' : 'even';
    const kicker = res.action === 'partial' ? (kind === 'win' ? 'PROFIT TAKEN' : 'TRIMMED')
      : kind === 'win' ? 'WIN' : kind === 'loss' ? 'LOSS' : 'SCRATCH';
    return {
      kind, kicker,
      amt: usd ? money(net, { whole: Math.abs(net) >= 100 }) : pct(pc),
      sub: `${label}${usd && settings.hudMoney !== 'usd' && pc != null ? ` · ${pct(pc)}` : ''}`,
    };
  }

  function showAlert(box, a, strip) {
    if (!box || !a) return;
    const doc = box.ownerDocument;
    box.classList.toggle('strip', !!strip);
    box.innerHTML = '';
    const el = doc.createElement('div');
    el.className = `al ${a.kind}`;
    el.innerHTML = `<div class="al-kicker">${esc(a.kicker)}</div><div class="al-amt">${esc(a.amt)}</div>${a.sub ? `<div class="al-sub">${esc(a.sub)}</div>` : ''}`;
    if (a.kind === 'win') el.appendChild(burst(doc, box));
    box.appendChild(el);
    clearTimeout(box.vtjTimer);
    box.vtjTimer = setTimeout(() => el.remove(), 3700);
  }

  function burst(doc, box) {
    const r = box.getBoundingClientRect();
    const R = Math.max(r.width, r.height) * 0.55;
    const b = doc.createElement('div');
    b.className = 'burst';
    const cols = ['var(--win)', 'var(--win-ink)', 'var(--a1)', 'var(--a2)', '#fde047', 'var(--a3)'];
    for (let i = 0; i < 30; i++) {
      const ang = Math.random() * Math.PI * 2;
      const d = R * (0.35 + Math.random() * 0.65);
      const s = doc.createElement('i');
      s.style.cssText = `--dx:${(Math.cos(ang) * d).toFixed(0)}px;--dy:${(Math.sin(ang) * d).toFixed(0)}px;--rot:${(Math.random() * 720 - 360).toFixed(0)}deg;--pc:${cols[i % cols.length]};--pd:${(Math.random() * 0.15).toFixed(2)}s`;
      b.appendChild(s);
    }
    return b;
  }

  function playAlert(a) {
    if (!a || !settings.alerts) return;
    showAlert($('#dockAlerts'), a, false);
    if (pip && pip.document) showAlert(pip.document.getElementById('hudAlerts'), a, hudLayout() === 'strip');
    if (bc) bc.postMessage({ type: 'alert', a });
  }

  function flashHero(kind) {
    const el = $('#todayBody .hero');
    if (!el || (kind !== 'win' && kind !== 'loss')) return;
    el.classList.remove('flash-win', 'flash-loss');
    void el.offsetWidth;
    el.classList.add(kind === 'win' ? 'flash-win' : 'flash-loss');
  }

  // ============================================================ the dock

  function renderToday() {
    const { k, st, streak } = today();
    const g = goalModel(st.pnl);
    const sk = streak.n >= 2 ? `<span class="chip ${streak.kind === 'win' ? 'hot' : 'cold'}">${streak.kind === 'win' ? '🔥' : '❄'} ${streak.n} ${streak.kind === 'win' ? 'wins' : 'losses'} in a row</span>` : '';
    $('#todayBody').innerHTML = `
      <div class="eyebrow"><span>Today</span><span class="date">${esc(fmtDay(k))}</span></div>
      <div class="hero ${cls(st.pnl)}"><span class="hv">${esc(money(st.pnl, { compact: true }))}</span>${st.cost ? `<span class="pct">${esc(pct(st.pct))}</span>` : ''}</div>
      <div class="chips"><span class="chip w">▲ ${st.wins}W</span><span class="chip l">▼ ${st.losses}L</span>
        <span class="chip">${st.winRate == null ? 'no closed trades' : `${Math.round(st.winRate)}% win rate`}</span>${sk}</div>
      ${goalHTML(st.pnl, true)}
      ${g && g.limit ? '<div class="limit-banner" role="alert">⛔ Max daily loss hit — call it a day.</div>' : ''}`;
    countUp($('#todayBody .hv'), 'dock', st.pnl, (n) => money(n, { compact: true }));
    growBar($('#todayBody'), 'dock');
  }

  function renderOpen() {
    const open = J.openPositions(state);
    $('#openCount').textContent = open.length ? String(open.length) : '';
    $('#openList').innerHTML = open.length ? open.map((p) => {
      const w = J.walk(p);
      return `<div class="pos glass" data-id="${esc(p.id)}">
        <div class="pos-head"><span class="pos-name">${esc(J.contractLabel(p))}</span>
          <span class="pos-timer" title="Time in trade"><i></i><span data-since="${w.openedAt}">${esc(dur(Date.now() - w.openedAt))}</span></span></div>
        <div class="pos-meta">${p.side === 'short' ? 'short · ' : ''}<b>${w.openQty}</b> @ <b>${esc(price(w.avgEntry))}</b> · in at ${esc(timeOf(w.openedAt))}${p.notes.length ? ` · ${esc(p.notes[p.notes.length - 1].text)}` : ''}</div>
        <form class="pos-close" data-close="${esc(p.id)}">
          <input type="number" step="0.01" min="0" placeholder="Exit price" aria-label="Exit price">
          <button class="btn sm primary" type="submit">Close</button>
          <button class="btn sm ghost" type="button" data-edit="${esc(p.id)}">Edit</button>
        </form>
      </div>`;
    }).join('') : '<div class="empty-pos">Flat. Say “log buy …” or press Space and say the trade.</div>';
  }

  function renderTape() {
    const { recent } = today();
    $('#tape').innerHTML = recent.length ? recent.map(({ pos, s }) => {
      const ico = s.result === 'win' ? '▲' : s.result === 'loss' ? '▼' : '•';
      return `<div class="tape-row" data-id="${esc(pos.id)}" tabindex="0" title="Edit">
        <span class="tape-ico ${s.result}">${ico}</span>
        <span class="tape-name">${esc(J.contractLabel(pos))}</span>
        <span class="tape-sub">${s.openedQty} · ${esc(price(s.avgEntry))} → ${esc(price(s.avgExit))} · held ${esc(span(s.closedAt - s.openedAt))}</span>
        <span class="tape-pnl ${cls(s.net)}">${esc(money(s.net))}<small>${esc(pct(s.pct))}</small></span>
      </div>`;
    }).join('') : '<div class="tape-empty">No closed trades yet today.</div>';
  }

  // ============================================================ the views

  function tiles(st, heroLabel) {
    const pf = st.profitFactor;
    return `<div class="tiles">
      <div class="tile glass hero-tile"><div class="tile-label">${esc(heroLabel)}</div>
        <div class="tile-value ${cls(st.pnl)}">${esc(money(st.pnl))}</div>
        <div class="tile-sub">${st.cost ? `${esc(pct(st.pct))} on ${esc(money(st.cost, { unsigned: true }))} deployed` : 'no closed trades'}${st.fees ? ` · fees ${esc(money(st.fees, { unsigned: true }))}` : ''}</div></div>
      <div class="tile glass"><div class="tile-label">Win rate</div>
        <div class="tile-value">${st.winRate == null ? '—' : `${Math.round(st.winRate)}%`}</div>
        <div class="tile-sub">${plural(st.wins, 'win')} · ${plural(st.losses, 'loss', 'losses')}${st.scratches ? ` · ${st.scratches} even` : ''}</div></div>
      <div class="tile glass"><div class="tile-label">Avg win</div>
        <div class="tile-value ${st.avgWin ? 'up' : ''}">${esc(st.avgWin == null ? '—' : money(st.avgWin, { compact: true }))}</div>
        <div class="tile-sub">best ${esc(st.best ? money(st.best.s.net, { compact: true }) : '—')}</div></div>
      <div class="tile glass"><div class="tile-label">Avg loss</div>
        <div class="tile-value ${st.avgLoss ? 'down' : ''}">${esc(st.avgLoss == null ? '—' : money(st.avgLoss, { compact: true }))}</div>
        <div class="tile-sub">worst ${esc(st.worst ? money(st.worst.s.net, { compact: true }) : '—')}</div></div>
      <div class="tile glass"><div class="tile-label">Profit factor</div>
        <div class="tile-value">${pf == null ? '—' : pf === Infinity ? '∞' : pf.toFixed(2)}</div>
        <div class="tile-sub">${st.trades} closed · exp. ${esc(st.expectancy == null ? '—' : money(st.expectancy, { compact: true }))}</div></div>
    </div>`;
  }

  function tradesTable(positions) {
    if (!positions.length) return '<div class="empty">No trades.</div>';
    const rows = positions.map((p) => {
      const s = J.summarize(p, settings);
      const result = s.closed ? s.result : 'open';
      const chip = result === 'win' ? '<span class="res win">▲ Win</span>' : result === 'loss' ? '<span class="res loss">▼ Loss</span>'
        : result === 'open' ? '<span class="res open">Open</span>' : '<span class="res">Even</span>';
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
      `<div class="card glass"><h3>Trades</h3>${tradesTable(positionsTouching(k, k))}</div>`;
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
      return `<g class="bar" tabindex="${d ? 0 : -1}" data-tip="${esc(tipLines)}" data-day="${k}" style="color:var(${v >= 0 ? '--win' : '--loss'})">
        <rect x="${cx - band / 2}" y="${top - 20}" width="${band}" height="${plotH + 40}" fill="transparent"></rect>
        ${path ? `<path d="${path}" fill="currentColor"></path>` : ''}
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
      `<div class="card glass"><h3>Daily P&amp;L</h3>${weekBars(days, st.byDay)}</div>
       <div class="card glass"><h3>By day</h3><table class="days"><thead><tr><th>Day</th><th class="r">Net P&amp;L</th>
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
    const tk = todayKey();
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
        // Diverging tint: teal up, pink-red down, none at zero; the strength
        // follows the size of the day against the month's biggest.
        const t = d ? 0.16 + 0.5 * Math.min(1, Math.abs(d.pnl) / maxAbs) : 0;
        const bg = d && Math.abs(d.pnl) > 0.004 ? `background: color-mix(in srgb, var(${d.pnl > 0 ? '--win' : '--loss'}) ${Math.round(t * 100)}%, transparent);` : '';
        cells += `<div class="cal-c${inMonth ? '' : ' out'}${d ? ' has' : ''}${k === tk ? ' today' : ''}" ${d ? `data-day="${k}" tabindex="0" data-tip="${esc(`${money(d.pnl)}|${fmtDay(k)} · ${d.trades} closed · ${d.wins}W ${d.losses}L`)}"` : ''} style="${bg}">
          <span class="cal-d">${parseKey(k).getDate()}</span>
          ${d ? `<span class="cal-p">${esc(money(d.pnl, { whole: true }))}</span><span class="cal-n">${d.trades} · ${d.wins}W ${d.losses}L</span>` : ''}
        </div>`;
      }
      cells += `<div class="cal-c cal-w"><span class="cal-d">Week ${w + 1}</span>${wT || wPnl ? `<span class="cal-p ${cls(wPnl)}">${esc(money(wPnl, { whole: true }))}</span><span class="cal-n">${wW}W ${wL}L</span>` : '<span class="cal-n">—</span>'}</div>`;
    }
    $('#view').innerHTML = tiles(st, 'Month net P&L') + `<div class="card glass"><div class="cal">${head}${cells}</div></div>`;
  }

  function renderView() {
    $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === view.tab)));
    if (view.tab === 'day') renderDay();
    else if (view.tab === 'week') renderWeek();
    else renderMonth();
  }

  function renderAll() {
    if (HUD_ONLY) { renderHud(); return; }
    renderToday();
    renderOpen();
    renderTape();
    renderView();
    renderHud();
  }

  function applyTheme() {
    document.documentElement.dataset.theme = settings.theme;
    if (pip && pip.document) pip.document.documentElement.dataset.theme = settings.theme;
    $$('#pttKeyName, #pttKeyName2').forEach((el) => { el.textContent = pttName() || 'Space'; });
  }

  // ================================================================ actions

  function execute(cmd, heard) {
    if (cmd.kind === 'stop') { micStop(); toast('Mic off', 'ok'); return; }
    const res = J.apply(state, cmd, settings, Date.now());
    if (res.ok) {
      saveState();
      const a = alertFor(res);
      renderAll();
      if (a) { playAlert(a); flashHero(a.kind); }
      toast(res.message, res.inferred ? 'warn' : 'ok', { heard, undo: res.action !== 'undone' });
      feedback(res.inferred ? 'warn' : a && a.kind === 'win' ? 'win' : 'ok', res.say);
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
  let armPending = false;
  let armTimer = 0;
  let quietUntil = 0;
  let lastFinal = { text: '', at: 0 };
  let lastHint = 0;
  let restarts = [];

  function toggleMic() { if (wantOn) micStop(); else micStart(); }

  function micStart() {
    if (!SR) {
      toast('Voice needs Chrome or Edge (this browser has no speech recognition). Typing commands still works.', 'err', { ttl: 10000 });
      return false;
    }
    ensureAudio();
    wantOn = true;
    startRec();
    startLevel();
    updateMicUI();
    return true;
  }

  function micStop() {
    wantOn = false;
    armPending = false;
    disarm(true);
    stopLevel();
    if (rec) { try { rec.stop(); } catch (e) { /* already stopped */ } }
    updateMicUI();
  }

  // Arming = "the next thing I say is a command": the wake word said on its
  // own does it, and so does the hotkey. No wake word needed while armed.
  function arm(ms) {
    armedUntil = Date.now() + ms;
    clearTimeout(armTimer);
    armTimer = setTimeout(() => disarm(), ms + 50);
    updateMicUI();
  }

  function disarm(silent) {
    armedUntil = 0;
    clearTimeout(armTimer);
    if (!silent) updateMicUI();
  }

  function armByKey(repeat) {
    if (JOURNAL_WIN || HUD_ONLY) { if (bc) bc.postMessage({ type: 'arm' }); return; }
    if (repeat) { if (Date.now() < armedUntil) arm(8000); return; }
    if (!wantOn) {
      if (!micStart()) return;
      armPending = true; // armed once the recogniser is actually listening
      return;
    }
    feedback('armed');
    arm(8000);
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
    rec.onstart = () => {
      listening = true;
      if (armPending) { armPending = false; feedback('armed'); arm(8000); }
      updateMicUI();
    };
    rec.onresult = onResult;
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        wantOn = false;
        stopLevel();
        toast('Microphone permission was denied. Allow it from the icon in the address bar, then press the mic again.', 'err', { ttl: 12000 });
      } else if (e.error === 'audio-capture') {
        wantOn = false;
        stopLevel();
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
    const armed = now < armedUntil;
    // Chrome sometimes delivers one phrase twice; a phrase repeated after the
    // hotkey is deliberate, though.
    if (!armed && alts[0] === lastFinal.text && now - lastFinal.at < 1500) return;
    lastFinal = { text: alts[0], at: now };
    $('#interim').textContent = alts[0];

    const needWake = settings.wakeOn && wakeWords().length > 0;
    let best = null;
    for (const alt of alts) {
      let r = parseAlt(alt, needWake);
      // Armed (hotkey, or the wake word said on its own a moment ago): this
      // utterance is the command, wake word or not.
      if (armed && (r.kind === 'none' || r.kind === 'unknown' || r.kind === 'wake')) {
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
          toast(`Heard a trade but no wake word, so nothing was logged. Start with “${wakeWords()[0]}”${pttName() ? ` or press ${pttName()} first` : ''}.`, 'warn', { heard: alts[0], ttl: 9000 });
        }
      }
      return; // chatter
    }
    if (best.kind === 'wake') {
      feedback('armed');
      arm(6000);
      return;
    }
    disarm();
    if (best.kind === 'unknown') {
      // Most "unknowns" are just talking — including the wake word said in
      // passing ("my journal is…"). Only complain when a command was started
      // (a buy/sell with no price) or the mic was armed first, so viewers
      // don't hear error chimes during normal chat.
      if (best.verb || armed) { toast(best.reason, 'err', { heard: alts[0] }); feedback('err'); }
      return;
    }
    execute(best, alts[0]);
  }

  function setMicState(t, go) {
    const el = $('#micState');
    el.textContent = t;
    el.classList.toggle('go', !!go);
  }

  function updateMicUI() {
    if (HUD_ONLY) return;
    const b = $('#micBtn');
    const armed = wantOn && Date.now() < armedUntil;
    b.setAttribute('aria-pressed', String(wantOn));
    b.classList.toggle('armed', armed);
    const key = pttName();
    const ww = wakeWords()[0] || 'log';
    if (!wantOn) {
      setMicState('Mic off');
      $('#micHint').textContent = key ? `Tap the orb or press ${key} to start` : 'Tap the orb to start listening';
    } else if (!listening) {
      setMicState('Starting…');
      $('#micHint').textContent = 'Allow the microphone if asked';
    } else if (armed) {
      setMicState('Go — say the trade', true);
      $('#micHint').textContent = 'No wake word needed · Esc cancels';
    } else {
      setMicState('Listening');
      $('#micHint').textContent = settings.wakeOn ? `Say “${ww} buy …”${key ? ` or press ${key}` : ''}` : 'Say the trade';
    }
    renderHud();
  }

  // Mic level drives the orb's glow. A second, plain capture of the same mic
  // (no echo cancellation / gain control, so it cannot change how the stream
  // or the recogniser hears you). Optional: any failure just means no glow.
  let lvlStream = null;
  let lvlRaf = 0;
  async function startLevel() {
    if (lvlStream || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (!wantOn) { s.getTracks().forEach((t) => t.stop()); return; }
      lvlStream = s;
      ensureAudio();
      const an = audio.createAnalyser();
      an.fftSize = 512;
      audio.createMediaStreamSource(s).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const orb = $('#micBtn');
      let sm = 0;
      const loop = () => {
        if (!lvlStream) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
        sm = Math.max(Math.min(1, Math.sqrt(sum / buf.length) * 5), sm * 0.86);
        orb.style.setProperty('--lvl', sm.toFixed(3));
        lvlRaf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) { lvlStream = null; }
  }
  function stopLevel() {
    if (lvlStream) lvlStream.getTracks().forEach((t) => t.stop());
    lvlStream = null;
    cancelAnimationFrame(lvlRaf);
    const orb = $('#micBtn');
    if (orb) orb.style.setProperty('--lvl', '0');
  }

  // ============================================================== feedback

  let audio = null;
  function ensureAudio() {
    if (!audio && (window.AudioContext || window.webkitAudioContext)) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio && audio.state === 'suspended') audio.resume();
  }

  function tone(freqs, dur, gap) {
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
      t += dur * (gap || 0.8);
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
    if (kind === 'win') tone([523, 659, 784, 1047], 0.12, 0.6);
    else if (kind === 'ok') tone([660, 990], 0.09);
    else if (kind === 'warn') tone([660, 880, 660], 0.08);
    else if (kind === 'armed') tone([880, 1175], 0.06);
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
    applyTheme();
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

  // ============================================================== windows

  const standalone = () => window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches || navigator.standalone === true;

  // Put this window at the left or right edge of the screen, full height and
  // dock-wide, so the chart keeps the middle. Browsers only let an app move
  // its own window when it is installed (or a popup); otherwise say how.
  function snapDock(side) {
    const s = window.screen;
    const left = s.availLeft || 0;
    const top = s.availTop || 0;
    const x = side === 'left' ? left : left + s.availWidth - DOCK_W;
    try {
      window.resizeTo(DOCK_W, s.availHeight);
      window.moveTo(x, top);
    } catch (e) { /* refused: handled below */ }
    settings.dockSnapped = true;
    saveSettings();
    setTimeout(() => {
      if (Math.abs(window.outerWidth - DOCK_W) > 60) {
        toast(standalone()
          ? 'Windows/macOS would not let the app move itself. Drag it to the side of your screen and make it narrow — under ~980 px wide it becomes this dock.'
          : 'A browser tab cannot move itself. Install the app (download icon), or drag this window to the side and make it narrow — it becomes this dock.', 'warn', { ttl: 12000 });
      }
    }, 500);
  }

  function toggleDockSide() {
    const s = window.screen;
    const right = (s.availLeft || 0) + s.availWidth;
    const atRight = Math.abs(window.screenX + window.outerWidth - right) < 40 && Math.abs(window.outerWidth - DOCK_W) < 60;
    snapDock(atRight ? 'left' : 'right');
  }

  function openJournal() {
    const s = window.screen;
    const w = Math.max(900, Math.min(1320, s.availWidth - DOCK_W - 40));
    const h = Math.min(900, s.availHeight - 40);
    const jw = window.open('index.html#journal', 'vtj-journal', `popup,width=${w},height=${h}`);
    if (!jw) toast('The journal window was blocked. Allow pop-ups for this site, or widen this window to see it alongside.', 'err', { ttl: 9000 });
  }

  // ================================================================== keys

  function keyMatches(e) {
    const k = settings.pttKey;
    if (!k || k === 'off') return false;
    return e.code === k && !e.ctrlKey && !e.metaKey && !e.altKey;
  }

  function onKey(e) {
    const doc = (e.target && e.target.ownerDocument) || document;
    const ae = doc.activeElement;
    const typing = (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) || document.querySelector('dialog[open]');
    if (typing) return;
    if (keyMatches(e)) { e.preventDefault(); armByKey(e.repeat); return; }
    if (e.repeat) return;
    if (e.key === 'Escape') { if (Date.now() < armedUntil) disarm(); return; }
    if (e.key === 'm' || e.key === 'M') { e.preventDefault(); if (!JOURNAL_WIN) toggleMic(); }
    else if (e.key === '/' && !JOURNAL_WIN) { e.preventDefault(); $('#cmdInput').focus(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); execute({ kind: 'undo' }); }
  }

  // ================================================================== boot

  function bind() {
    $('#micBtn').addEventListener('click', toggleMic);
    $('#hudBtn').addEventListener('click', openHud);
    $('#journalBtn').addEventListener('click', openJournal);
    $('#dockBtn').addEventListener('click', toggleDockSide);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#undoBtn').addEventListener('click', () => execute({ kind: 'undo' }));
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
    $('#tape').addEventListener('click', (e) => { const r = e.target.closest('[data-id]'); if (r) openEdit(r.dataset.id); });
    $('#tape').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const r = e.target.closest('[data-id]'); if (r) openEdit(r.dataset.id); } });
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
      if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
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
        saveState(); saveSettings(); applyTheme(); renderAll();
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

    document.addEventListener('keydown', onKey);
    bindTips();
  }

  function step(n) {
    if (view.tab === 'day') view.anchor = addDays(view.anchor, n);
    else if (view.tab === 'week') view.anchor = addDays(view.anchor, 7 * n);
    else { const d = parseKey(view.anchor); view.anchor = keyOf(new Date(d.getFullYear(), d.getMonth() + n, 1)); }
    renderView();
  }

  // Another window (the journal window, the ?hud popup, a second tab) changed
  // the journal or the settings.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY_STATE) state = load(KEY_STATE) || J.emptyState();
    if (e.key === KEY_SET) { settings = Object.assign({}, DEFAULTS, load(KEY_SET) || {}); applyTheme(); }
    renderAll();
  });

  applyTheme();

  if (HUD_ONLY) {
    document.body.className = 'hud-body';
    $('#app').hidden = true;
    $('#hudRoot').hidden = false;
    const al = document.createElement('div');
    al.id = 'hudAlerts';
    al.className = 'hud-alerts';
    document.body.appendChild(al);
    document.title = 'Trade overlay';
    document.addEventListener('click', onHudClick);
    document.addEventListener('keydown', onKey);
    if (bc) bc.onmessage = (e) => { if (e.data && e.data.type === 'alert' && settings.alerts) showAlert(al, e.data.a, hudLayout() === 'strip'); };
    renderHud();
    setInterval(renderHud, 15000);
    setInterval(tickTimers, 1000);
    return;
  }

  if (JOURNAL_WIN) {
    document.body.classList.add('view-journal');
    document.title = 'Journal — Voice Trade Journal';
  } else if (bc) {
    // The journal window's hotkey arms this window's mic.
    bc.onmessage = (e) => { if (e.data && e.data.type === 'arm') armByKey(false); };
  }

  bind();
  renderAll();
  updateMicUI();
  updateHudBtn();
  setInterval(tickTimers, 1000);
  // Keep the overlay's week line and dates fresh.
  setInterval(renderHud, 30000);
  // Roll the views over at midnight.
  let lastDay = todayKey();
  setInterval(() => { const k = todayKey(); if (k !== lastDay) { if (view.anchor === lastDay) view.anchor = k; lastDay = k; renderAll(); } }, 60000);

  // ---- Installable app (PWA). Served over http(s) only: a file:// page cannot
  // register a service worker, and works fine without one.
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* still works, just not offline */ });
  }
  // The installed app opens as a dock at the right edge, once. The ⇥ button
  // moves it between edges after that.
  if (standalone() && !JOURNAL_WIN && !settings.dockSnapped) {
    snapDock('right');
    toast('Docked to the right edge so your chart keeps the middle. The panel button at the top switches sides.', 'ok', { ttl: 9000 });
  }
  // The Install button is always shown — except inside the installed app.
  // Chrome/Edge hand us a one-click prompt (beforeinstallprompt) once they
  // consider the page installable; until then, or in other browsers, the
  // button explains the menu route instead.
  let installEvt = null;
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
  window.__vtj = {
    execute: (t) => runTyped(t), hudHTML, settings: () => settings, render: renderAll,
    handleFinal, armByKey, openHud, isArmed: () => Date.now() < armedUntil,
  };
})();
