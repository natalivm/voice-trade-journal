// Run: node --test voice-journal/test
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../parser.js');
const J = require('../journal.js');

const day = (d, h, m) => new Date(2026, 11, d, h, m || 0).getTime();
const run = (state, text, at, settings) => {
  const cmd = parse(text, { now: new Date(at) });
  return J.apply(state, cmd, settings || {}, at);
};

test('buy then sell: profit is (exit - entry) x qty x 100', () => {
  const s = J.emptyState();
  const a = run(s, 'buy AMD call 0dte at 2.50', day(21, 10));
  assert.equal(a.ok, true);
  assert.equal(a.action, 'opened');
  const b = run(s, 'sell at 5.00', day(21, 10, 20));
  assert.equal(b.ok, true);
  assert.equal(b.action, 'closed');
  assert.equal(b.pnl, 250);
  const st = J.stats(s, '2026-12-21', '2026-12-21', {});
  assert.equal(st.pnl, 250);
  assert.equal(st.wins, 1);
  assert.equal(st.losses, 0);
  assert.equal(st.winRate, 100);
});

test('fees per contract come off every fill', () => {
  const s = J.emptyState();
  const set = { feePerContract: 0.65 };
  run(s, 'buy 2 AMD calls at 1.00', day(21, 10), set);
  const r = run(s, 'sell at 1.50', day(21, 11), set);
  // gross 0.50 x 2 x 100 = 100; fees 4 x 0.65 = 2.60
  assert.equal(Math.round(r.pnl * 100) / 100, 97.4);
  assert.equal(Math.round(J.stats(s, '2026-12-21', '2026-12-21', set).pnl * 100) / 100, 97.4);
});

test('scaling in averages the entry; trimming realises part', () => {
  const s = J.emptyState();
  run(s, 'buy 2 SPY 590 puts at 1.00', day(21, 10));
  const add = run(s, 'buy 2 SPY 590 puts at 2.00', day(21, 10, 5));
  assert.equal(add.action, 'added');
  assert.equal(s.positions.length, 1);
  const trim = run(s, 'sell 2 at 2.00', day(21, 10, 10));
  assert.equal(trim.action, 'partial');
  assert.equal(trim.pnl, 100); // avg 1.50 -> 2.00, x2 x100
  const out = run(s, 'sell at 1.00', day(21, 10, 15));
  assert.equal(out.action, 'closed');
  const sum = J.summarize(s.positions[0], {});
  assert.equal(sum.net, 0); // +100 then -100
  assert.equal(sum.result, 'scratch');
});

test('sell closes the most recent matching position; a ticker picks one', () => {
  const s = J.emptyState();
  run(s, 'buy AMD call at 2.00', day(21, 10));
  run(s, 'buy NVDA put at 1.00', day(21, 10, 1));
  const r1 = run(s, 'sell AMD at 3', day(21, 10, 2));
  assert.match(r1.message, /AMD/);
  assert.equal(r1.pnl, 100);
  const r2 = run(s, 'sell at 0.50', day(21, 10, 3));
  assert.match(r2.message, /NVDA/);
  assert.equal(r2.pnl, -50);
  const st = J.stats(s, '2026-12-21', '2026-12-21', {});
  assert.deepEqual([st.wins, st.losses, st.pnl], [1, 1, 50]);
});

test('sell with nothing open is an error, not a phantom trade', () => {
  const s = J.emptyState();
  const r = run(s, 'sell at 5', day(21, 10));
  assert.equal(r.ok, false);
  assert.equal(s.positions.length, 0);
});

test('a buy with no call/put asks instead of guessing', () => {
  const s = J.emptyState();
  const r = run(s, 'buy AMD at 2.50', day(21, 10));
  assert.equal(r.ok, false);
  assert.match(r.message, /Call or put/);
});

test('undo removes the last fill, and the position if it created it', () => {
  const s = J.emptyState();
  run(s, 'buy AMD call at 2.50', day(21, 10));
  run(s, 'sell at 3', day(21, 10, 5));
  J.apply(s, parse('undo'), {}, day(21, 10, 6));
  assert.equal(s.positions.length, 1);
  assert.equal(J.openPositions(s).length, 1);
  J.apply(s, parse('undo'), {}, day(21, 10, 7));
  assert.equal(s.positions.length, 0);
  assert.equal(J.apply(s, parse('undo'), {}, day(21, 10, 8)).ok, false);
});

test('short: sell to open, buy to close', () => {
  const s = J.emptyState();
  run(s, 'sell to open SPY put at 1.50', day(21, 10));
  const r = run(s, 'buy to close at 0.50', day(21, 11));
  assert.equal(r.action, 'closed');
  assert.equal(r.pnl, 100);
});

test('week and month ranges: P&L lands on the close day', () => {
  const s = J.emptyState();
  run(s, 'buy AMD call at 1', day(21, 10));
  run(s, 'sell at 2', day(21, 11)); // +100 Mon
  run(s, 'buy AMD put at 2', day(22, 10));
  run(s, 'sell at 1', day(22, 11)); // -100 Tue
  run(s, 'buy SPY call at 1', day(23, 10));
  run(s, 'sell at 4', day(23, 11)); // +300 Wed
  const wk = J.stats(s, '2026-12-21', '2026-12-27', {});
  assert.deepEqual([wk.pnl, wk.wins, wk.losses, wk.trades], [300, 2, 1, 3]);
  assert.equal(Math.round(wk.winRate), 67);
  assert.equal(wk.byDay['2026-12-22'].pnl, -100);
  assert.equal(wk.profitFactor, 4);
  const one = J.stats(s, '2026-12-23', '2026-12-23', {});
  assert.equal(one.pnl, 300);
});

test('notes attach to the latest trade; CSV export escapes text', () => {
  const s = J.emptyState();
  run(s, 'buy AMD call at 1', day(21, 10));
  const n = J.apply(s, parse('note chased it, "fomo"'), {}, day(21, 10, 1));
  assert.equal(n.ok, true);
  run(s, 'sell at 2', day(21, 11));
  const csv = J.toCSV(s, {});
  assert.match(csv, /"chased it, ""fomo"""/);
  assert.match(csv.split('\n')[1], /^AMD,call,/);
});

test('day return % counts only the capital a close took off', () => {
  const s = J.emptyState();
  run(s, 'buy 2 NVDA 135 puts at 1.10', day(21, 10));
  run(s, 'sell 1 at 0.80', day(21, 10, 5)); // -30 on $110 closed
  const st = J.stats(s, '2026-12-21', '2026-12-21', {});
  assert.equal(st.pnl, -30);
  assert.equal(st.cost, 110);
  assert.equal(Math.round(st.pct * 10) / 10, -27.3);
  assert.equal(st.trades, 0); // still open: no win/loss yet
});
