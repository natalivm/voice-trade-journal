/*
 * Voice Trade Journal — ledger.
 *
 * Applies parsed commands to the journal state and computes P&L and stats.
 * Pure (no DOM, no storage) so it is tested under node.
 *
 * Model
 *   state.positions[]  one per contract you were in:
 *     { id, symbol, type: call|put|stock, strike, expiry, side: long|short,
 *       fills: [{ id, kind: open|close, qty, price, at, raw }], notes: [] }
 *   state.log[]        undo stack: { op: 'fill', posId, fillId, created } | { op: 'note', posId }
 *
 * P&L is realised per CLOSE fill against the running average cost, so
 * scaling in and trimming out both price correctly. A position's win/loss is
 * decided once it is flat, on the day it went flat.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VJJournal = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pad2 = (n) => String(n).padStart(2, '0');
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
  let seq = 0;
  const uid = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  function emptyState() {
    return { version: 1, positions: [], log: [] };
  }

  const multOf = (p) => (p.type === 'stock' ? 1 : 100);
  const sign = (p) => (p.side === 'short' ? -1 : 1);

  /**
   * Walk a position's fills in time order. Returns the running numbers plus a
   * per-fill realised P&L (gross, before fees).
   */
  function walk(p) {
    const fills = p.fills.slice().sort((a, b) => a.at - b.at);
    let qty = 0;
    let avg = 0;
    let openedQty = 0;
    let cost = 0;
    let closedQty = 0;
    let exitValue = 0;
    let gross = 0;
    const perFill = {};
    const perFillCost = {}; // cost basis of the contracts each close took off
    for (const f of fills) {
      if (f.kind === 'open') {
        avg = (avg * qty + f.price * f.qty) / (qty + f.qty);
        qty += f.qty;
        openedQty += f.qty;
        cost += f.price * f.qty * multOf(p);
        perFill[f.id] = 0;
      } else {
        const q = Math.min(f.qty, qty);
        // Rounded to the cent per fill, so sums are exact money, not float noise.
        const r = Math.round((f.price - avg) * q * multOf(p) * sign(p) * 100) / 100;
        gross += r;
        perFill[f.id] = r;
        perFillCost[f.id] = Math.round(avg * q * multOf(p) * 100) / 100;
        qty -= q;
        closedQty += q;
        exitValue += f.price * q;
        if (qty <= 0) { qty = 0; }
      }
    }
    const firstOpen = fills.find((f) => f.kind === 'open');
    const avgEntry = openedQty ? fills.filter((f) => f.kind === 'open').reduce((s, f) => s + f.price * f.qty, 0) / openedQty : 0;
    return {
      openQty: qty,
      avgEntry,
      avgExit: closedQty ? exitValue / closedQty : null,
      openedQty,
      closedQty,
      cost,
      gross,
      perFill,
      perFillCost,
      openedAt: firstOpen ? firstOpen.at : (fills[0] ? fills[0].at : 0),
      closedAt: qty === 0 && closedQty > 0 ? fills[fills.length - 1].at : null,
      fillCount: fills.length,
    };
  }

  /** Full summary for display: gross, fees, net, % return, result. */
  function summarize(p, settings) {
    const w = walk(p);
    const feePer = (settings && Number(settings.feePerContract)) || 0;
    const contracts = p.fills.reduce((s, f) => s + f.qty, 0);
    const fees = p.type === 'stock' ? 0 : feePer * contracts;
    const net = w.gross - fees;
    const closed = w.closedAt !== null;
    let result = 'open';
    if (closed) result = net > 0.005 ? 'win' : net < -0.005 ? 'loss' : 'scratch';
    return Object.assign(w, {
      fees, net, closed, result,
      pct: w.cost ? (net / w.cost) * 100 : 0,
      label: contractLabel(p),
    });
  }

  function contractLabel(p) {
    const parts = [p.symbol || '?'];
    if (p.type !== 'stock') {
      if (p.expiry) parts.push(expiryLabel(p.expiry, p.fills[0] ? p.fills[0].at : Date.now()));
      parts.push(`${p.strike != null ? fmtStrike(p.strike) : ''}${p.type === 'call' ? 'C' : p.type === 'put' ? 'P' : ''}`);
    } else parts.push('shares');
    if (p.side === 'short') parts.push('(short)');
    return parts.filter(Boolean).join(' ');
  }

  function fmtStrike(n) { return Number.isInteger(n) ? String(n) : String(n); }

  /** "0DTE" when the expiry is the trade's own day, else "12/26". */
  function expiryLabel(iso, atMs) {
    if (!iso) return '';
    const open = new Date(atMs);
    const [y, m, d] = iso.split('-').map(Number);
    const exp = new Date(y, m - 1, d);
    const o = new Date(open.getFullYear(), open.getMonth(), open.getDate());
    let td = 0;
    const cur = new Date(o);
    if (exp < o) return `${m}/${d}`;
    while (cur < exp) { cur.setDate(cur.getDate() + 1); if (cur.getDay() !== 0 && cur.getDay() !== 6) td++; }
    if (td <= 5) return `${td}DTE`;
    return `${m}/${d}`;
  }

  // ------------------------------------------------------------- matching

  const isOpen = (p) => walk(p).openQty > 0;
  const lastAt = (p) => p.fills.reduce((m, f) => Math.max(m, f.at), 0);

  function candidates(state, cmd, side) {
    let c = state.positions.filter((p) => p.side === side && isOpen(p));
    if (cmd.symbol) c = c.filter((p) => p.symbol === cmd.symbol);
    if (cmd.type) c = c.filter((p) => p.type === cmd.type);
    if (cmd.strike != null) c = c.filter((p) => p.strike == null || p.strike === cmd.strike);
    if (cmd.expiry) c = c.filter((p) => !p.expiry || p.expiry === cmd.expiry);
    return c.sort((a, b) => lastAt(b) - lastAt(a));
  }

  function sameContract(p, cmd, side) {
    return p.side === side && p.symbol === cmd.symbol && p.type === cmd.type &&
      (p.strike ?? null) === (cmd.strike ?? null) && (p.expiry ?? null) === (cmd.expiry ?? null);
  }

  function fmtMoney(n) {
    const s = n < 0 ? '-' : '+';
    return `${s}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  const fmtPrice = (n) => `$${Number(n).toFixed(2)}`;

  // ---------------------------------------------------------------- apply

  /**
   * Apply a parsed command. Mutates `state`. Returns
   *   { ok: true, action, posId, message, say } or { ok: false, message }.
   * `say` is a short phrase for spoken confirmation that deliberately avoids
   * the words buy/sell, so the mic cannot re-log its own confirmation.
   */
  function apply(state, cmd, settings, nowMs) {
    const now = nowMs || Date.now();
    const st = settings || {};
    if (cmd.kind === 'undo') return undo(state);
    if (cmd.kind === 'note') return addNote(state, cmd.text, now);
    if (cmd.kind !== 'trade') return { ok: false, message: cmd.reason || 'Not a command' };

    const defQty = Math.max(1, parseInt(st.defaultQty, 10) || 1);

    // Decide open vs close.
    let action;
    if (cmd.verb === 'buy') {
      if (cmd.intent === 'close') action = 'close-short';
      else if (cmd.intent === 'open') action = 'open-long';
      else if (!cmd.symbol && candidates(state, cmd, 'short').length) action = 'close-short';
      else action = 'open-long';
    } else {
      action = cmd.intent === 'open' ? 'open-short' : 'close-long';
    }

    if (action === 'open-long' || action === 'open-short') {
      const side = action === 'open-long' ? 'long' : 'short';
      let pos = null;
      if (!cmd.symbol) {
        // "buy 1 more at 1.80" with no ticker: add to the latest open position on that side.
        pos = candidates(state, cmd, side)[0] || null;
        if (!pos) return { ok: false, message: 'Which ticker? Try "buy AMD call 0DTE at 2.50"' };
      } else {
        if (!cmd.type) return { ok: false, message: `Call or put? Try "buy ${cmd.symbol} call at ${cmd.price}"` };
        pos = state.positions.find((p) => sameContract(p, cmd, side) && isOpen(p)) || null;
      }
      const qty = cmd.qty || defQty;
      const fill = { id: uid('f'), kind: 'open', qty, price: cmd.price, at: now, raw: cmd.raw || '' };
      let created = false;
      if (!pos) {
        pos = {
          id: uid('p'), symbol: cmd.symbol, type: cmd.type, strike: cmd.strike ?? null,
          expiry: cmd.expiry ?? null, side, fills: [], notes: [],
        };
        state.positions.push(pos);
        created = true;
      }
      pos.fills.push(fill);
      state.log.push({ op: 'fill', posId: pos.id, fillId: fill.id, created });
      const label = contractLabel(pos);
      const verb = side === 'long' ? 'BUY' : 'SELL TO OPEN';
      return {
        ok: true, action: created ? 'opened' : 'added', posId: pos.id,
        message: `${created ? '' : 'Added · '}${verb} ${qty} ${label} @ ${fmtPrice(cmd.price)}${cmd.priceInferred ? ' (heard as cents — check)' : ''}`,
        say: `${label.replace(/C$/, ' call').replace(/P$/, ' put')}, ${qty}, at ${cmd.price}`,
        inferred: !!cmd.priceInferred,
      };
    }

    // Close.
    const side = action === 'close-long' ? 'long' : 'short';
    const list = candidates(state, cmd, side);
    if (!list.length) {
      const any = state.positions.filter(isOpen).length;
      return { ok: false, message: any ? `No open ${side} position matches "${cmd.raw}"` : 'No open position to close' };
    }
    const pos = list[0];
    const w = walk(pos);
    let qty;
    if (cmd.qtyMode === 'half') qty = Math.max(1, Math.floor(w.openQty / 2));
    else if (cmd.qty && cmd.qtyMode !== 'all') qty = Math.min(cmd.qty, w.openQty);
    else qty = w.openQty;
    const fill = { id: uid('f'), kind: 'close', qty, price: cmd.price, at: Math.max(now, lastAt(pos)), raw: cmd.raw || '' };
    pos.fills.push(fill);
    state.log.push({ op: 'fill', posId: pos.id, fillId: fill.id, created: false });
    const s = summarize(pos, st);
    const realised = walk(pos).perFill[fill.id] - ((Number(st.feePerContract) || 0) * qty * (pos.type === 'stock' ? 0 : 1));
    const flat = s.closed;
    const label = contractLabel(pos);
    return {
      ok: true, action: flat ? 'closed' : 'partial', posId: pos.id,
      message: `${flat ? 'CLOSED' : 'TRIM'} ${qty} ${label} @ ${fmtPrice(cmd.price)} · ${fmtMoney(flat ? s.net : realised)}${list.length > 1 ? ` · matched the latest of ${list.length} open` : ''}${cmd.priceInferred ? ' (price heard as cents — check)' : ''}`,
      say: `${flat ? 'Closed' : 'Trimmed'}. ${(flat ? s.net : realised) >= 0 ? 'plus' : 'minus'} ${Math.abs(Math.round(flat ? s.net : realised))} dollars`,
      pnl: flat ? s.net : realised,
      inferred: !!cmd.priceInferred,
    };
  }

  function undo(state) {
    const last = state.log.pop();
    if (!last) return { ok: false, message: 'Nothing to undo' };
    const pos = state.positions.find((p) => p.id === last.posId);
    if (!pos) return { ok: true, action: 'undone', message: 'Undone' };
    if (last.op === 'note') {
      pos.notes.pop();
      return { ok: true, action: 'undone', posId: pos.id, message: `Removed note on ${contractLabel(pos)}` };
    }
    pos.fills = pos.fills.filter((f) => f.id !== last.fillId);
    if (last.created || !pos.fills.length) state.positions = state.positions.filter((p) => p.id !== pos.id);
    return { ok: true, action: 'undone', posId: pos.id, message: `Undone — ${contractLabel(pos)}`, say: 'Undone' };
  }

  function addNote(state, text, now) {
    if (!state.positions.length) return { ok: false, message: 'No trade to attach the note to' };
    const pos = state.positions.slice().sort((a, b) => lastAt(b) - lastAt(a))[0];
    pos.notes.push({ text, at: now });
    state.log.push({ op: 'note', posId: pos.id });
    return { ok: true, action: 'noted', posId: pos.id, message: `Note on ${contractLabel(pos)}: ${text}`, say: 'Noted' };
  }

  // ---------------------------------------------------------------- stats

  /**
   * Stats for fills/closes in [fromKey, toKey] (YYYY-MM-DD, inclusive).
   * Realised P&L lands on the day of each close fill (fees on the day of each
   * fill); a win/loss counts on the day the position went flat.
   */
  function stats(state, fromKey, toKey, settings) {
    const feePer = (settings && Number(settings.feePerContract)) || 0;
    const byDay = {};
    const day = (k) => (byDay[k] = byDay[k] || { pnl: 0, wins: 0, losses: 0, scratches: 0, trades: 0, cost: 0, fees: 0 });
    const closedTrades = [];
    let pnl = 0;
    let fees = 0;
    let cost = 0;
    for (const p of state.positions) {
      const w = walk(p);
      const mult = p.type === 'stock' ? 0 : 1;
      for (const f of p.fills) {
        const k = dayKey(f.at);
        if (k < fromKey || k > toKey) continue;
        const fee = feePer * f.qty * mult;
        const r = (w.perFill[f.id] || 0) - fee;
        // Return % is measured on the capital each close took off, so a
        // partial close counts its share and nothing else.
        const c = w.perFillCost[f.id] || 0;
        day(k).pnl += r;
        day(k).fees += fee;
        day(k).cost += c;
        pnl += r;
        fees += fee;
        cost += c;
      }
      if (w.closedAt !== null) {
        const k = dayKey(w.closedAt);
        if (k >= fromKey && k <= toKey) {
          const s = summarize(p, settings);
          closedTrades.push({ pos: p, s });
          const d = day(k);
          d.trades++;
          if (s.result === 'win') d.wins++;
          else if (s.result === 'loss') d.losses++;
          else d.scratches++;
        }
      }
    }
    const wins = closedTrades.filter((t) => t.s.result === 'win');
    const losses = closedTrades.filter((t) => t.s.result === 'loss');
    const sumWin = wins.reduce((a, t) => a + t.s.net, 0);
    const sumLoss = losses.reduce((a, t) => a + t.s.net, 0);
    const decided = wins.length + losses.length;
    let best = null;
    let worst = null;
    closedTrades.forEach((t) => {
      if (!best || t.s.net > best.s.net) best = t;
      if (!worst || t.s.net < worst.s.net) worst = t;
    });
    return {
      pnl, fees, cost,
      pct: cost ? (pnl / cost) * 100 : 0,
      trades: closedTrades.length,
      wins: wins.length, losses: losses.length, scratches: closedTrades.length - decided,
      winRate: decided ? (wins.length / decided) * 100 : null,
      avgWin: wins.length ? sumWin / wins.length : null,
      avgLoss: losses.length ? sumLoss / losses.length : null,
      profitFactor: sumLoss ? sumWin / Math.abs(sumLoss) : (sumWin ? Infinity : null),
      expectancy: closedTrades.length ? closedTrades.reduce((a, t) => a + t.s.net, 0) / closedTrades.length : null,
      best, worst, byDay, closedTrades,
    };
  }

  function openPositions(state) {
    return state.positions.filter(isOpen).sort((a, b) => lastAt(b) - lastAt(a));
  }

  // ---------------------------------------------------------------- export

  function toCSV(state, settings) {
    const head = ['symbol', 'type', 'strike', 'expiry', 'side', 'qty', 'avg_entry', 'avg_exit', 'opened_at',
      'closed_at', 'gross_pnl', 'fees', 'net_pnl', 'return_pct', 'result', 'notes'];
    const q = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = state.positions.slice().sort((a, b) => walk(a).openedAt - walk(b).openedAt).map((p) => {
      const s = summarize(p, settings);
      return [p.symbol, p.type, p.strike, p.expiry, p.side, s.openedQty, s.avgEntry.toFixed(4),
        s.avgExit == null ? '' : s.avgExit.toFixed(4), new Date(s.openedAt).toISOString(),
        s.closedAt ? new Date(s.closedAt).toISOString() : '', s.gross.toFixed(2), s.fees.toFixed(2),
        s.net.toFixed(2), s.cost ? ((s.net / s.cost) * 100).toFixed(2) : '', s.result,
        p.notes.map((n) => n.text).join(' | ')].map(q).join(',');
    });
    return [head.join(','), ...rows].join('\n');
  }

  return {
    emptyState, apply, undo, walk, summarize, stats, openPositions, contractLabel, expiryLabel,
    dayKey, toCSV, fmtMoney, fmtPrice, uid,
  };
});
