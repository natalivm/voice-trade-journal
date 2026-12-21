/*
 * Voice Trade Journal — command parser.
 *
 * Turns one speech-recognition transcript into a structured command. Pure:
 * no DOM, no storage, no clock except the `now` passed in — so it runs the
 * same in the browser and under `node --test`.
 *
 * Speech engines are messy with exactly the things a trade command is made
 * of, so most of this file is normalisation:
 *   "two fifty" -> "250" or "2:50" or "2 50"  (all mean $2.50)
 *   "A M D" / "a.m.d." -> AMD,  "Nvidia" -> NVDA,  "triple Q" -> QQQ
 *   "zero DTE" / "0 d t e" / "ODTE" -> 0DTE
 *   "by" / "bye" -> buy,  "cell" / "sale" -> sell
 *
 * A trade command must carry a PRICE. That is the main guard against logging
 * chatter: "I'd buy AMD here" is not a fill, "buy AMD call at 2.50" is.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VJParser = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Spoken names -> tickers. Users extend this in Settings ("phrase = TICKER").
  const DEFAULT_ALIASES = {
    'nvidia': 'NVDA', 'invidia': 'NVDA', 'n video': 'NVDA', 'envy dia': 'NVDA',
    'tesla': 'TSLA', 'apple': 'AAPL', 'amazon': 'AMZN', 'microsoft': 'MSFT',
    'google': 'GOOGL', 'alphabet': 'GOOGL', 'meta': 'META', 'facebook': 'META',
    'netflix': 'NFLX', 'palantir': 'PLTR', 'coinbase': 'COIN', 'micron': 'MU',
    'broadcom': 'AVGO', 'intel': 'INTC', 'super micro': 'SMCI', 'supermicro': 'SMCI',
    'marvell': 'MRVL', 'marvel': 'MRVL', 'oracle': 'ORCL', 'robinhood': 'HOOD',
    'microstrategy': 'MSTR', 'micro strategy': 'MSTR', 'shopify': 'SHOP',
    'salesforce': 'CRM', 'adobe': 'ADBE', 'qualcomm': 'QCOM', 'boeing': 'BA',
    'disney': 'DIS', 'walmart': 'WMT', 'costco': 'COST', 'snowflake': 'SNOW',
    'crowdstrike': 'CRWD', 'crowd strike': 'CRWD', 'advanced micro devices': 'AMD',
    'advanced micro': 'AMD', 'a md': 'AMD', 'am d': 'AMD', 'amd': 'AMD',
    'spy': 'SPY', 'spey': 'SPY', 'spx': 'SPX', 'the spx': 'SPX', 'spx w': 'SPX',
    'triple q': 'QQQ', 'triple qs': 'QQQ', 'qqq': 'QQQ', 'cues': 'QQQ', 'queues': 'QQQ',
    'the qs': 'QQQ', 'qs': 'QQQ', 'iwm': 'IWM', 'russell': 'IWM', 'nasdaq': 'QQQ',
    'nasdaq 100': 'NDX', 'ndx': 'NDX', 'dow': 'DIA', 'smh': 'SMH', 'soxl': 'SOXL',
    'tqqq': 'TQQQ', 'arm holdings': 'ARM', 'uber': 'UBER', 'rivian': 'RIVN',
    'sofi': 'SOFI', 'so fi': 'SOFI', 'gamestop': 'GME', 'game stop': 'GME',
    'servicenow': 'NOW', 'service now': 'NOW', 'on semi': 'ON', 'unitedhealth': 'UNH',
    'jpmorgan': 'JPM', 'jp morgan': 'JPM', 'goldman': 'GS', 'eli lilly': 'LLY', 'lilly': 'LLY',
  };

  const UNITS = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
    nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

  const BUY_WORDS = new Set(['buy', 'by', 'bye', 'bought', 'buying', 'long']);
  const SELL_WORDS = new Set(['sell', 'cell', 'sale', 'sail', 'sel', 'sold', 'selling', 'close', 'closed',
    'closing', 'exit', 'exited', 'out', 'trim', 'trimmed', 'short', 'shorted', 'stopped', 'stop', 'take', 'took',
    'cover', 'covered']);
  const FILLER = new Set(['ok', 'okay', 'so', 'um', 'uh', 'umm', 'uhh', 'and', 'then', 'now', 'alright',
    'all', 'right', 'i', "i'm", 'im', "i'll", 'ill', 'we', "we're", "let's", 'lets', 'just', 'gonna', 'going',
    'to', 'want', 'wanna', 'hey', 'yeah', 'yes', 'please', 'also', 'like']);
  const CALL_WORDS = new Set(['call', 'calls', 'cal', 'cole', 'caul', 'col', 'kohl']);
  const PUT_WORDS = new Set(['put', 'puts', 'putt', 'putts']);
  const STOCK_WORDS = new Set(['share', 'shares', 'stock', 'stocks', 'equity']);
  const QTY_UNITS = new Set(['contract', 'contracts', 'lot', 'lots', 'x', 'times', 'cons']);
  const STOP = new Set([
    'the', 'a', 'an', 'of', 'on', 'in', 'to', 'at', 'for', 'my', 'it', 'its', "it's", 'some', 'more', 'position',
    'and', 'then', 'please', 'now', 'here', 'again', 'back', 'just', 'strike', 'expiry', 'expiring', 'exp',
    'expiration', 'this', 'that', 'week', 'weekly', 'weeklies', 'option', 'options', 'open', 'close', 'all',
    'half', 'rest', 'everything', 'remaining', 'stop', 'out', 'loss', 'profit', 'profits', 'take', 'took',
    'limit', 'market', 'order', 'fill', 'filled', 'got', 'price', 'premium', 'with', 'i', 'we', 'them', 'those',
    'these', 'dollars', 'dollar', 'cents', 'cent', 'bucks', 'buck', 'lotto', 'lottos', 'today', 'tomorrow',
    'day', 'days', 'dte', 'contract', 'contracts', 'lots', 'lot', 'x', 'times', 'more', 'another', 'other',
    'one', 'from', 'is', 'was', 'be', 'me', 'you', 'up', 'down', 'off', 'about', 'around', 'like', 'by',
    'call', 'calls', 'put', 'puts', 'share', 'shares', 'stock', 'friday', 'monday', 'tuesday', 'wednesday',
    'thursday', 'saturday', 'sunday', 'next', 'trade', 'entry', 'exit', 'avg', 'average', 'each', 'per',
    'but', 'so', 'okay', 'ok', 'um', 'uh', 'yeah', 'gonna', 'going', 'want', 'into', 'shot', 'scalp',
  ]);
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
    'september', 'october', 'november', 'december'];
  const MONTH_ABBR = { jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

  // ---------------------------------------------------------------- helpers

  const isNum = (s) => /^\d+(\.\d+)?$/.test(s) || /^\.\d+$/.test(s);
  const pad2 = (n) => String(n).padStart(2, '0');
  const isoDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  function addTradingDays(from, n) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    let left = n;
    while (left > 0) {
      d.setDate(d.getDate() + 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) left--;
    }
    return d;
  }

  function nextWeekday(from, wd) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    while (d.getDay() !== wd) d.setDate(d.getDate() + 1);
    return d;
  }

  /** "nvidia = NVDA" lines -> {nvidia: 'NVDA'} merged over the defaults. */
  function parseAliases(text) {
    const out = {};
    String(text || '').split(/\n|;/).forEach((line) => {
      const m = line.match(/^\s*(.+?)\s*(?:=|->|:)\s*\$?([A-Za-z.]{1,6})\s*$/);
      if (m) out[normPhrase(m[1])] = m[2].toUpperCase();
    });
    return out;
  }

  function normPhrase(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // --------------------------------------------------------- tokenisation

  /**
   * Split a transcript into tokens {t: lowercase, o: original-case}. Handles
   * the formats speech engines actually emit for prices and tickers.
   */
  function tokenize(text) {
    let s = ' ' + String(text) + ' ';
    s = s
      .replace(/(\d),(\d{3})(?!\d)/g, '$1$2') // 1,250 -> 1250
      .replace(/(\d):(\d\d)(?!\d)/g, '$1.$2') // "2:50" (heard as a time) -> 2.50
      .replace(/\$/g, ' ')
      .replace(/@/g, ' at ')
      .replace(/(\d)\s*%/g, '$1 percent')
      .replace(/[“”"!?;()[\]{}]/g, ' ')
      .replace(/,/g, ' ')
      .replace(/[–—-]/g, ' ')
      // "150c" / "150 c" / "152.5p" stay attached; "0dte" too.
      .replace(/\s+/g, ' ');
    const out = [];
    s.trim().split(' ').forEach((w) => {
      let x = w.replace(/[.]+$/, ''); // sentence-final period: "2.50." -> "2.50"
      if (/^([a-z]\.){2,}[a-z]?$/i.test(x + '.')) x = x.replace(/\./g, ''); // "a.m.d" -> "amd"
      x = x.replace(/^['"]+|['"]+$/g, '');
      if (/^\.\d+$/.test(x)) x = '0' + x;
      if (!x) return;
      out.push({ t: x.toLowerCase(), o: x });
    });
    return out;
  }

  /** "two fifty" -> 2, 50 ; "twenty five" -> 25 ; "two point five" -> 2.5 ; "one hundred fifty" -> 150 */
  function wordsToNumbers(toks) {
    const out = [];
    let i = 0;
    const isUnit = (w) => Object.prototype.hasOwnProperty.call(UNITS, w);
    const isTen = (w) => Object.prototype.hasOwnProperty.call(TENS, w);
    while (i < toks.length) {
      const w = toks[i].t;
      if (!(isUnit(w) || isTen(w) || (w === 'hundred' && out.length && isNum(out[out.length - 1].t)))) {
        out.push(toks[i]);
        i++;
        continue;
      }
      // Build one number from a run, stopping where English wouldn't combine.
      let val = 0;
      let last = null; // 'unit' | 'teen' | 'ten' | 'hundred'
      let j = i;
      if (w === 'hundred') {
        // "1 hundred" with digit before it
        const prev = out.pop();
        val = parseFloat(prev.t) * 100;
        last = 'hundred';
        j = i + 1;
      }
      for (; j < toks.length; j++) {
        const x = toks[j].t;
        if (isTen(x) && (last === null || last === 'hundred')) { val += TENS[x]; last = 'ten'; continue; }
        if (isUnit(x) && UNITS[x] < 10 && (last === null || last === 'ten' || last === 'hundred')) {
          if (last === 'ten' && UNITS[x] === 0) break;
          val += UNITS[x]; last = 'unit'; continue;
        }
        if (isUnit(x) && UNITS[x] >= 10 && (last === null || last === 'hundred')) { val += UNITS[x]; last = 'teen'; continue; }
        if (x === 'hundred' && (last === 'unit' || last === 'teen') && val < 100) { val *= 100; last = 'hundred'; continue; }
        break;
      }
      out.push({ t: String(val), o: String(val) });
      i = j;
    }
    // "2 point 5" / "point 5" -> decimals
    const res = [];
    for (let k = 0; k < out.length; k++) {
      const x = out[k].t;
      if ((x === 'point' || x === 'dot') && k + 1 < out.length && /^\d+$/.test(out[k + 1].t)) {
        let digits = out[k + 1].t;
        let m = k + 2;
        // "two point five zero" -> 2.50
        while (m < out.length && /^\d$/.test(out[m].t) && digits.length < 2) { digits += out[m].t; m++; }
        const prev = res.length && /^\d+$/.test(res[res.length - 1].t) ? res.pop().t : '0';
        res.push({ t: `${prev}.${digits}`, o: `${prev}.${digits}` });
        k = m - 1;
        continue;
      }
      res.push(out[k]);
    }
    return res;
  }

  /** Join runs of single letters: "a m d" -> "amd", "d t e" -> "dte". */
  function joinLetters(toks) {
    const out = [];
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        const word = run.map((r) => r.t).join('');
        out.push({ t: word, o: word.toUpperCase(), spelled: true });
      } else out.push(...run);
      run = [];
    };
    toks.forEach((tk) => {
      if (/^[a-z]$/.test(tk.t)) run.push(tk);
      else { flush(); out.push(tk); }
    });
    flush();
    return out;
  }

  // ---------------------------------------------------------------- price

  /**
   * Read a price starting at index `i`. Returns {value, used, inferred} or null.
   * `option` enables the "250 means 2.50" rule: engines print "two fifty" as
   * 250, and an option premium is rarely over $10. Three digits is the normal
   * case and is not flagged; four digits ("1250" = $12.50) is over $10, so it
   * is kept but flagged for a check.
   */
  function readPrice(toks, i, option) {
    const nums = [];
    let j = i;
    let cents = false;
    let dollars = false;
    for (; j < toks.length && nums.length < 2; j++) {
      const x = toks[j].t;
      if (isNum(x)) { nums.push({ v: parseFloat(x), s: x, idx: j }); continue; }
      if (x === 'dollars' || x === 'dollar' || x === 'bucks' || x === 'buck') { dollars = true; continue; }
      if (x === 'cents' || x === 'cent') { cents = true; j++; break; }
      if (x === 'and' && nums.length === 1 && dollars) continue;
      break;
    }
    // "two dollars and fifty cents": the loop stops at the second number, so
    // the trailing "cents" is still ahead of us.
    if (!cents && toks[j] && /^cents?$/.test(toks[j].t)) { cents = true; j++; }
    if (!nums.length) return null;
    const a = nums[0];
    const b = nums[1];
    if (cents) {
      if (b) return { value: a.v + b.v / 100, used: j - i, inferred: false };
      return { value: a.v / 100, used: j - i, inferred: false };
    }
    // "2 50" -> 2.50 (two separately-recognised words); only when the second
    // is exactly two digits and the first is a plain integer.
    if (b && /^\d+$/.test(a.s) && /^\d\d$/.test(b.s) && b.idx === a.idx + 1 + (dollars ? 1 : 0)) {
      return { value: a.v + b.v / 100, used: b.idx - i + 1, inferred: false };
    }
    const used = a.idx - i + 1 + (toks[a.idx + 1] && /^(dollars?|bucks?)$/.test(toks[a.idx + 1].t) ? 1 : 0);
    if (option && /^\d{3,4}$/.test(a.s) && !dollars) {
      return { value: a.v / 100, used, inferred: a.s.length === 4 };
    }
    return { value: a.v, used, inferred: false };
  }

  // ---------------------------------------------------------------- parse

  /**
   * Parse a transcript.
   * opts: { wakeWord?: string, aliases?: object, now?: Date }
   * Returns one of:
   *   { kind: 'none' }                       wake word required and absent
   *   { kind: 'wake' }                       only the wake word was heard
   *   { kind: 'trade', verb, intent, symbol, type, strike, expiry, dte, qty, qtyMode, price, priceInferred, raw }
   *   { kind: 'undo' } | { kind: 'note', text } | { kind: 'stop' }
   *   { kind: 'unknown', reason, raw }
   */
  function parse(transcript, opts) {
    const o = opts || {};
    const raw = String(transcript || '').trim();
    const wake = normPhrase(o.wakeWord || '');
    if (!raw) return { kind: 'none' };

    if (wake) {
      // Use the LAST mention of the wake word that yields a command, so
      // "...journal, uh, journal buy AMD..." still works.
      const lower = raw.toLowerCase();
      const re = new RegExp(`\\b${wake.replace(/ /g, '\\s+')}\\b[\\s,.:!-]*`, 'gi');
      const hits = [];
      let m;
      while ((m = re.exec(lower))) hits.push(m.index + m[0].length);
      if (!hits.length) return { kind: 'none' };
      for (let h = hits.length - 1; h >= 0; h--) {
        const rest = raw.slice(hits[h]).trim();
        if (!rest) {
          if (h === hits.length - 1) return { kind: 'wake' };
          continue;
        }
        const r = parseCommand(rest, o);
        if (r.kind !== 'unknown' || h === 0) return r;
      }
    }
    return parseCommand(raw, o);
  }

  function parseCommand(text, o) {
    const now = o.now || new Date();
    const aliases = Object.assign({}, DEFAULT_ALIASES, o.aliases || {});
    let toks = joinLetters(wordsToNumbers(tokenize(text)));
    const raw = text;

    // Drop leading fillers ("okay so I'm gonna buy ...").
    let s = 0;
    while (s < toks.length && FILLER.has(toks[s].t) && !BUY_WORDS.has(toks[s].t) && !SELL_WORDS.has(toks[s].t)) s++;
    // "to" is a filler but also part of "going to"; already skipped above.
    toks = toks.slice(s);
    if (!toks.length) return { kind: 'unknown', reason: 'Nothing after the wake word', raw };

    const joined = toks.map((t) => t.t).join(' ');

    // ---- non-trade commands
    if (/^(undo|scratch that|cancel( that| last)?|delete( that| the)? last|remove( that| the)? last|oops|never ?mind)\b/.test(joined)) {
      return { kind: 'undo' };
    }
    if (/^(stop listening|mic off|microphone off|pause listening|go to sleep)\b/.test(joined)) return { kind: 'stop' };
    const noteM = raw.match(/\b(?:note|memo|comment)\b[\s,:-]*(.+)$/i);
    if (/^(note|memo|comment)\b/.test(joined) && noteM) return { kind: 'note', text: noteM[1].trim() };

    // ---- verb
    let verb = null;
    let intent = null;
    let qtyMode = null;
    let k = 0;
    const t0 = toks[0] && toks[0].t;
    const t1 = toks[1] && toks[1].t;
    const t2 = toks[2] && toks[2].t;
    if (BUY_WORDS.has(t0)) {
      verb = 'buy'; k = 1;
      if (t1 === 'to' && (t2 === 'close' || t2 === 'cover')) { intent = 'close'; k = 3; }
      else if (t1 === 'to' && t2 === 'open') { intent = 'open'; k = 3; }
      else if (t1 === 'back') { intent = 'close'; k = 2; }
    } else if (t0 === 'cover' || t0 === 'covered') {
      verb = 'buy'; intent = 'close'; k = 1;
    } else if (t0 === 'short' || t0 === 'shorted') {
      verb = 'sell'; intent = 'open'; k = 1;
    } else if (SELL_WORDS.has(t0)) {
      verb = 'sell'; k = 1;
      if ((t0 === 'stopped' || t0 === 'stop') && t1 === 'out') k = 2;
      else if ((t0 === 'take' || t0 === 'took') && (t1 === 'profit' || t1 === 'profits')) k = 2;
      else if (t0 === 'stop' || t0 === 'take' || t0 === 'took' || t0 === 'stopped') {
        return { kind: 'unknown', reason: `Heard "${raw}" — not a command`, raw };
      }
      if (t0 === 'trim' || t0 === 'trimmed') qtyMode = 'half';
      if (toks[k] && toks[k].t === 'to' && toks[k + 1] && toks[k + 1].t === 'open') { intent = 'open'; k += 2; }
      else if (toks[k] && toks[k].t === 'to' && toks[k + 1] && toks[k + 1].t === 'close') { intent = 'close'; k += 2; }
    }
    if (!verb) return { kind: 'unknown', reason: `Heard "${raw}" — not a command`, raw };

    const rest = toks.slice(k);
    const used = new Array(rest.length).fill(false);
    const words = rest.map((x) => x.t);

    // ---- instrument type (needed before price: it switches the 250 -> 2.50 rule)
    let type = null;
    let strike = null;
    let typeIdx = -1;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      let m;
      const before = type;
      if (CALL_WORDS.has(w)) { type = 'call'; used[i] = true; }
      else if (PUT_WORDS.has(w)) { type = 'put'; used[i] = true; }
      else if (STOCK_WORDS.has(w)) { type = 'stock'; used[i] = true; }
      else if ((m = w.match(/^(\d+(?:\.\d+)?)(c|p)$/))) {
        type = m[2] === 'c' ? 'call' : 'put'; strike = parseFloat(m[1]); used[i] = true;
      } else if (/^\d+(\.\d+)?$/.test(w) && (words[i + 1] === 'c' || words[i + 1] === 'p') && !used[i]) {
        type = words[i + 1] === 'c' ? 'call' : 'put'; strike = parseFloat(w); used[i] = used[i + 1] = true;
      }
      if (before === null && type !== null && typeIdx < 0) typeIdx = i;
    }

    // ---- price: last "at/for/price/@" followed by a number
    let price = null;
    let priceInferred = false;
    for (let i = words.length - 1; i >= 0; i--) {
      if (used[i]) continue;
      const w = words[i];
      const marker = w === 'at' || w === 'for' || w === 'price' || w === 'filled' || w === 'fill' ||
        (w === 'of' && words[i - 1] === 'price');
      if (!marker) continue;
      let start = i + 1;
      if (words[start] === 'at') start++; // "filled at"
      const p = readPrice(rest, start, type !== 'stock');
      if (p) {
        price = p.value; priceInferred = p.inferred;
        for (let u = i; u < start + p.used; u++) used[u] = true;
        break;
      }
    }
    if (price === null) {
      // No marker: accept the last decimal number ("sell 5.00", "sell AMD 4.5").
      for (let i = words.length - 1; i >= 0; i--) {
        if (!used[i] && /^\d*\.\d+$/.test(words[i]) && !/^(c|p|strike|dte|day|days|contracts?|x)$/.test(words[i + 1] || '')) {
          price = parseFloat(words[i]); used[i] = true; break;
        }
      }
    }
    if (price === null || !(price > 0)) {
      return { kind: 'unknown', reason: 'No price heard — say "at 2.50"', raw, verb };
    }

    // ---- quantity words
    let qty = null;
    for (let i = 0; i < words.length; i++) {
      if (used[i]) continue;
      const w = words[i];
      if (w === 'half') { qtyMode = 'half'; used[i] = true; }
      else if ((w === 'all' || w === 'everything' || w === 'rest' || w === 'remaining' || w === 'whole') && verb === 'sell') {
        qtyMode = 'all'; used[i] = true;
      } else if (/^\d+x$/.test(w)) { qty = parseInt(w, 10); used[i] = true; }
      else if (/^\d+$/.test(w) && QTY_UNITS.has(words[i + 1] || '')) {
        qty = parseInt(w, 10); used[i] = used[i + 1] = true;
      }
    }

    // ---- expiry: 0DTE / N dte / today / tomorrow / friday / dec 26 / 12/26
    let dte = null;
    let expiry = null;
    for (let i = 0; i < words.length; i++) {
      if (used[i]) continue;
      const w = words[i];
      const n = words[i + 1];
      let m;
      if ((m = w.match(/^(\d+)dte$/)) || w === 'odte' || w === 'zdte') {
        dte = m ? parseInt(m[1], 10) : 0; used[i] = true;
      } else if (/^\d+$/.test(w) && (n === 'dte' || n === 'dt' || n === 'dtes' ||
        n === 'day' || n === 'days')) {
        dte = parseInt(w, 10); used[i] = used[i + 1] = true;
        if (words[i + 2] === 'dte') used[i + 2] = true;
      } else if (w === 'same' && n === 'day') { dte = 0; used[i] = used[i + 1] = true; }
      else if (w === 'today' || w === "today's" || w === 'todays') { dte = 0; used[i] = true; }
      else if (w === 'tomorrow' || w === "tomorrow's") { dte = 1; used[i] = true; }
      else if (WEEKDAYS.includes(w.replace(/s$|'s$/, '')) && w !== 'sunday' && w !== 'saturday') {
        expiry = isoDate(nextWeekday(now, WEEKDAYS.indexOf(w.replace(/s$|'s$/, '')))); used[i] = true;
      } else if (MONTHS.includes(w) || Object.prototype.hasOwnProperty.call(MONTH_ABBR, w)) {
        const mo = MONTHS.includes(w) ? MONTHS.indexOf(w) : MONTH_ABBR[w];
        const dm = (n || '').match(/^(\d{1,2})(st|nd|rd|th)?$/);
        if (dm) {
          let d = new Date(now.getFullYear(), mo, parseInt(dm[1], 10));
          if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d = new Date(now.getFullYear() + 1, mo, parseInt(dm[1], 10));
          expiry = isoDate(d); used[i] = used[i + 1] = true;
        }
      } else if ((m = w.match(/^(\d{1,2})\/(\d{1,2})$/))) {
        let d = new Date(now.getFullYear(), parseInt(m[1], 10) - 1, parseInt(m[2], 10));
        if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d.setFullYear(now.getFullYear() + 1);
        expiry = isoDate(d); used[i] = true;
      } else if (w === 'dte' || w === 'dt') {
        used[i] = true;
      }
    }
    if (dte !== null && !expiry) expiry = isoDate(addTradingDays(now, dte));

    // ---- strike: a number beside call/put/strike, or a lone leftover number
    if (strike === null) {
      for (let i = 0; i < words.length; i++) {
        if (used[i] || !/^\d+(\.\d+)?$/.test(words[i])) continue;
        const prev = rest[i - 1] && rest[i - 1].t;
        const next = words[i + 1];
        if (CALL_WORDS.has(next) || PUT_WORDS.has(next) || next === 'strike' ||
          CALL_WORDS.has(prev) || PUT_WORDS.has(prev) || prev === 'strike' || next === 'dollar') {
          strike = parseFloat(words[i]); used[i] = true;
          if (next === 'strike' || next === 'dollar') used[i + 1] = true;
          break;
        }
      }
    }

    // ---- symbol: aliases (longest phrase first), then caps, then leftovers
    let symbol = null;
    let symIdx = -1;
    const free = rest.map((x, i) => (used[i] ? '' : x.t)).join(' ').replace(/\s+/g, ' ').trim();
    const phrases = Object.keys(aliases).sort((a, b) => b.length - a.length);
    for (const ph of phrases) {
      if (!ph) continue;
      const re = new RegExp(`(^|\\s)${ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`);
      if (re.test(free)) {
        symbol = aliases[ph];
        // consume tokens in the phrase
        const parts = ph.split(' ');
        for (let i = 0; i + parts.length <= words.length; i++) {
          if (parts.every((p, q) => !used[i + q] && words[i + q] === p)) {
            for (let q = 0; q < parts.length; q++) used[i + q] = true;
            symIdx = i;
            break;
          }
        }
        break;
      }
    }
    if (!symbol) {
      for (let i = 0; i < rest.length; i++) {
        if (used[i]) continue;
        const ow = rest[i].o.replace(/^\$/, '');
        if ((/^[A-Z]{1,5}$/.test(ow) && ow !== 'I' && ow !== 'DTE' && ow !== 'OK' && ow !== 'A') || rest[i].spelled) {
          if (!STOP.has(ow.toLowerCase()) || rest[i].spelled) { symbol = ow.toUpperCase(); used[i] = true; symIdx = i; break; }
        }
      }
    }
    if (!symbol) {
      for (let i = 0; i < rest.length; i++) {
        if (used[i]) continue;
        const w = words[i];
        if (/^[a-z]{1,5}$/.test(w) && !STOP.has(w) && !FILLER.has(w) && !BUY_WORDS.has(w) && !SELL_WORDS.has(w)) {
          symbol = w.toUpperCase(); used[i] = true; symIdx = i; break;
        }
      }
    }

    // ---- quantity fallback: a bare integer BEFORE the symbol/type ("buy 2 AMD
    // calls"), or any leftover integer when neither was said ("sell 2 at 5").
    // A number after them is a strike, never a size.
    if (qty === null) {
      const anchors = [symIdx, typeIdx].filter((x) => x >= 0);
      const limit = anchors.length ? Math.min(...anchors) : words.length;
      for (let i = 0; i < limit; i++) {
        if (used[i]) continue;
        if (/^\d+$/.test(words[i]) && parseInt(words[i], 10) > 0 && parseInt(words[i], 10) <= 10000) {
          qty = parseInt(words[i], 10); used[i] = true; break;
        }
      }
    }

    // A leftover number after a strike-less option with a known qty: treat as strike.
    if (strike === null && (type === 'call' || type === 'put')) {
      for (let i = 0; i < words.length; i++) {
        if (!used[i] && /^\d+(\.\d+)?$/.test(words[i])) { strike = parseFloat(words[i]); used[i] = true; break; }
      }
    }

    return {
      kind: 'trade', verb, intent, symbol, type, strike, expiry, dte, qty, qtyMode,
      price: Math.round(price * 10000) / 10000, priceInferred, raw,
    };
  }

  return { parse, parseAliases, tokenize, DEFAULT_ALIASES, isoDate, addTradingDays };
});
