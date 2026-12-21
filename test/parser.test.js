// Run: node --test voice-journal/test
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, parseAliases } = require('../parser.js');

// Monday 2026-12-21, 10:00 local
const now = new Date(2026, 11, 21, 10, 0, 0);
const P = (s, o) => parse(s, Object.assign({ now }, o || {}));

function trade(s, o) {
  const r = P(s, o);
  assert.equal(r.kind, 'trade', `expected a trade from "${s}", got ${JSON.stringify(r)}`);
  return r;
}

test('the example command', () => {
  const r = trade('buy amd call 0dte at 2.50');
  assert.equal(r.verb, 'buy');
  assert.equal(r.symbol, 'AMD');
  assert.equal(r.type, 'call');
  assert.equal(r.dte, 0);
  assert.equal(r.expiry, '2026-12-21');
  assert.equal(r.price, 2.5);
  assert.equal(r.qty, null);
});

test('ways a speech engine writes the same command', () => {
  for (const s of [
    'Buy AMD call 0DTE at $2.50',
    'buy AMD call zero DTE at 2.50',
    'buy a m d call 0 d t e at 2.50',
    'By AMD call ODTE at 2:50',
    'buy AMD call zero dte at two fifty',
    'buy AMD call 0 DTE at 250',
    'buy AMD calls 0dte at 2 50',
    'buy AMD call same day at 2.5',
    'buy a.m.d. call 0dte @ 2.50.',
    'Okay so I\'m gonna buy AMD call 0DTE at 2.50',
  ]) {
    const r = trade(s);
    assert.equal(r.symbol, 'AMD', s);
    assert.equal(r.type, 'call', s);
    assert.equal(r.price, 2.5, s);
    assert.equal(r.expiry, '2026-12-21', s);
  }
});

test('"250" for an option is read as 2.50 — the normal case, not flagged', () => {
  const r = trade('buy AMD call at 250');
  assert.equal(r.price, 2.5);
  assert.equal(r.priceInferred, false);
  assert.equal(trade('sell at 500').price, 5);
  assert.equal(trade('buy SPY 590 call at 125').price, 1.25);
  // Four digits is over $10: still read as cents, but flagged for a check.
  const big = trade('buy SPX call at 1250');
  assert.equal(big.price, 12.5);
  assert.equal(big.priceInferred, true);
  // Said as dollars, it is dollars.
  assert.equal(trade('buy AMD call at 250 dollars').price, 250);
  const st = trade('buy AMD shares at 250');
  assert.equal(st.price, 250);
  assert.equal(st.type, 'stock');
  assert.equal(st.priceInferred, false);
});

test('strike, quantity and puts', () => {
  let r = trade('buy 2 AMD 150 calls 0dte at 2.50');
  assert.deepEqual([r.qty, r.symbol, r.strike, r.type, r.price], [2, 'AMD', 150, 'call', 2.5]);
  r = trade('buy AMD 150c at 1.20');
  assert.deepEqual([r.strike, r.type], [150, 'call']);
  r = trade('buy 3 contracts NVDA put 135 strike at 0.85');
  assert.deepEqual([r.qty, r.symbol, r.type, r.strike, r.price], [3, 'NVDA', 'put', 135, 0.85]);
  r = trade('buy SPY 590 puts zero DTE at 1.05');
  assert.deepEqual([r.symbol, r.strike, r.type, r.price, r.dte], ['SPY', 590, 'put', 1.05, 0]);
  r = trade('buy AMD call 0DTE 150 at 2.50');
  assert.equal(r.strike, 150, 'a number after the DTE is a strike, not a size');
  assert.equal(r.qty, null);
  r = trade('buy five AMD calls at 2.50');
  assert.equal(r.qty, 5);
});

test('company names and spoken tickers map to symbols', () => {
  assert.equal(trade('buy Nvidia call at 1.10').symbol, 'NVDA');
  assert.equal(trade('buy Tesla puts at 3.20').symbol, 'TSLA');
  assert.equal(trade('buy triple Q call at 0.95').symbol, 'QQQ');
  assert.equal(trade('buy spy put at 0.80').symbol, 'SPY');
  assert.equal(trade('buy META call at 4').symbol, 'META');
  assert.equal(trade('buy PLTR call at 1.15').symbol, 'PLTR');
  const custom = parseAliases('rocket lab = RKLB\nhims=HIMS');
  assert.equal(trade('buy rocket lab call at 0.60', { aliases: custom }).symbol, 'RKLB');
});

test('price phrasings', () => {
  assert.equal(trade('sell at 5').price, 5);
  assert.equal(trade('sell at 5.00').price, 5);
  assert.equal(trade('sell at five').price, 5);
  assert.equal(trade('sell at 50 cents').price, 0.5);
  assert.equal(trade('sell at .45').price, 0.45);
  assert.equal(trade('sell at two dollars and fifty cents').price, 2.5);
  assert.equal(trade('sell at two point five').price, 2.5);
  assert.equal(trade('sell at 12 50').price, 12.5);
  assert.equal(trade('sell 4.80').price, 4.8);
});

test('sell variants', () => {
  let r = trade('sell at 5.00');
  assert.deepEqual([r.verb, r.symbol, r.qty, r.qtyMode], ['sell', null, null, null]);
  r = trade('cell at 5');
  assert.equal(r.verb, 'sell');
  r = trade('sell 1 at 4.20');
  assert.equal(r.qty, 1);
  r = trade('sell half at 4');
  assert.equal(r.qtyMode, 'half');
  r = trade('trim at 4');
  assert.equal(r.qtyMode, 'half');
  r = trade('sell all at 3');
  assert.equal(r.qtyMode, 'all');
  r = trade('sell the AMD call at 5');
  assert.deepEqual([r.symbol, r.type], ['AMD', 'call']);
  r = trade('stopped out at 1.20');
  assert.deepEqual([r.verb, r.price], ['sell', 1.2]);
  r = trade('take profit at 6');
  assert.deepEqual([r.verb, r.price], ['sell', 6]);
  r = trade('sell to open SPY put at 1.50');
  assert.deepEqual([r.verb, r.intent, r.symbol], ['sell', 'open', 'SPY']);
  r = trade('buy to close at 0.40');
  assert.deepEqual([r.verb, r.intent], ['buy', 'close']);
});

test('expiry words', () => {
  assert.equal(trade('buy AMD call 1DTE at 1').expiry, '2026-12-22');
  assert.equal(trade('buy AMD call friday at 1').expiry, '2026-12-25');
  assert.equal(trade('buy AMD call tomorrow at 1').expiry, '2026-12-22');
  assert.equal(trade('buy AMD call january 16 at 1').expiry, '2027-01-16');
  assert.equal(trade('buy AMD call 1/16 at 1').expiry, '2027-01-16');
  // Friday 2026-12-25 -> 1DTE skips the weekend
  const fri = new Date(2026, 11, 25, 10);
  assert.equal(parse('buy AMD call 1dte at 1', { now: fri }).expiry, '2026-12-28');
});

test('chatter without a price is not a trade', () => {
  for (const s of [
    "I'd buy AMD here honestly",
    'if it breaks I will sell',
    'chat says buy the dip',
    'what a day',
  ]) {
    assert.notEqual(P(s).kind, 'trade', s);
  }
});

test('wake word', () => {
  const o = { wakeWord: 'journal' };
  assert.equal(P('buy AMD call at 2.50', o).kind, 'none');
  const r = P('journal buy AMD call at 2.50', o);
  assert.equal(r.kind, 'trade');
  assert.equal(r.symbol, 'AMD');
  assert.equal(P('Journal', o).kind, 'wake');
  assert.equal(P('so yeah Journal, sell at 5', o).price, 5);
  assert.equal(P('journal undo', o).kind, 'undo');
  // "log" — what people actually say
  const l = P('log buy amd call at 2.50', { wakeWord: 'log' });
  assert.deepEqual([l.kind, l.symbol, l.type, l.price], ['trade', 'AMD', 'call', 2.5]);
  assert.equal(P('Log, sell at $5.', { wakeWord: 'log' }).price, 5);
  assert.equal(P('I logged into my broker', { wakeWord: 'log' }).kind, 'none');
});

test('other commands', () => {
  assert.equal(P('undo').kind, 'undo');
  assert.equal(P('scratch that').kind, 'undo');
  assert.equal(P('stop listening').kind, 'stop');
  const n = P('note chased the breakout, should have waited');
  assert.equal(n.kind, 'note');
  assert.equal(n.text, 'chased the breakout, should have waited');
});
