/* Sums behind the Bill Guard (zontijd.nl/rekening/): where this year's energy bill is heading, what the
   monthly payment should be, and whether a yearly bill matches the contract and the meter.
   Pure functions, no page code and nothing is sent anywhere, so node runs them in tests/test_guard.py.
   Every euro figure is an estimate and is shown as one. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("../rapport/report.js"), require("./engage.js"), require("../check/calc.js"));
  else root.ZTGuard = factory(root.ZTReport, root.ZTEngage, root.ZTCalc);
})(this, function (R, E, C) {
  "use strict";
  var DAY = 864e5;
  var sum = function (a) { return a.reduce(function (s, x) { return s + x; }, 0); };

  // ------------------------------------------------------------ what everybody pays (EUR incl. VAT)
  /* Update yearly. Energy tax per kWh and per m³ and the yearly tax reduction per home: 2026 anwb.nl/huis/energie/energiebelasting,
     2027 keuze.nl/nieuws/energiebelasting-2027-stijgt-toch (Belastingplan 2027, passed Dec 2026). Read 22 Dec 2026. */
  var LAW = { 2026: { tax: 0.1108, gasTax: 0.7268, off: 628.96 }, 2027: { tax: 0.1065, gasTax: 0.7457, off: 628.69 } };
  /* Grid costs a year [power up to 3x25A, gas up to 4,000 m³], meter rent included: keuze.nl/energie/netbeheerkosten, 22 Dec 2026. */
  var GRID = {
    liander: { name: "Liander", 2026: [478.04, 266.62], 2027: [582.45, 296.35] },
    stedin: { name: "Stedin", 2026: [476.76, 274.46], 2027: [556.86, 357.62] },
    enexis: { name: "Enexis", 2026: [475.84, 266.36], 2027: [550.19, 314.23] },
    rendo: { name: "Rendo", 2026: [444.97, 262.87], 2027: [499.60, 305.40] },
    coteq: { name: "Coteq", 2026: [456.35, 258.64], 2027: [465.10, 319.15] },
    westland: { name: "Westland Infra", 2026: [500.20, 230.84], 2027: [493.29, 248.78] }
  };
  var yearKey = function (y) { return y <= 2026 ? 2026 : 2027; };     // later years: the newest we know
  function grid(op, y) {
    if (GRID[op]) return GRID[op][yearKey(y)];
    var big = ["liander", "stedin", "enexis"].map(function (k) { return GRID[k][yearKey(y)]; });   // don't know: the three big ones
    return [0, 1].map(function (i) { return sum(big.map(function (g) { return g[i]; })) / 3; });
  }

  // ------------------------------------------------------------ dates (plain YYYY-MM-DD, counted in UTC)
  var ms = function (iso) { return Date.parse(iso + "T00:00:00Z"); };
  var iso = function (t) { return new Date(t).toISOString().slice(0, 10); };
  function addYear(s) { var d = new Date(ms(s)); d.setUTCFullYear(d.getUTCFullYear() + 1); return iso(+d); }
  function addDays(s, n) { return iso(ms(s) + n * DAY); }
  var days = function (a, b) { return Math.round((ms(b) - ms(a)) / DAY); };
  /* [{y, m (1-12), part}] for every calendar month in [from, to): part = share of that month inside. */
  function months(from, to) {
    var out = [], a = new Date(ms(from)), y = a.getUTCFullYear(), m = a.getUTCMonth(), end = ms(to);
    for (var i = 0; i < 60; i++) {
      var s = Date.UTC(y, m, 1), e = Date.UTC(y, m + 1, 1);
      if (s >= end) break;
      var part = (Math.min(e, end) - Math.max(s, ms(from))) / (e - s);
      if (part > 0) out.push({ y: y, m: m + 1, part: part });
      if (++m > 11) { m = 0; y++; }
    }
    return out;
  }

  // ------------------------------------------------------------ the shape of a year
  /* The typical year fitted to this home (rapport/report.js), as kWh in and out per month. */
  function shape(b, D) {
    var yr = R.billYear({ imp: Math.max(300, b.imp), exp: b.exp, solar: b.exp > 0, ev: b.ev }, D), per = [];
    for (var m = 1; m <= 12; m++) {
      var ds = yr.days.filter(function (d) { return d.m === m; });
      per.push({ days: ds, imp: sum(ds.map(function (d) { return d.w * sum(d.h.map(function (x) { return x[0]; })); })),
        exp: sum(ds.map(function (d) { return d.w * sum(d.h.map(function (x) { return x[1]; })); })) });
    }
    var gas = E.monthShares(null).gas, ti = sum(per.map(function (p) { return p.imp; })), te = sum(per.map(function (p) { return p.exp; }));
    return { per: per, share: { imp: per.map(function (p) { return p.imp / ti; }), exp: per.map(function (p) { return te ? p.exp / te : 0; }), gas: gas } };
  }

  /* A whole bill year from last year's usage and/or what you used since `from`.
     o: {from, now, last: {imp, exp, gas} or null, used: {imp, exp, gas} or null, ev}
     Without last year's figures it extrapolates over the season; with both, the rest of the year follows last
     year, moved towards this year's pace as more of the year is behind you. */
  function project(o, D) {
    var to = addYear(o.from), n = days(o.from, o.now), used = o.used && n >= 14 ? o.used : null, last = o.last && o.last.imp > 0 ? o.last : null;
    if (!last && !used) return { error: o.used ? "early" : "need" };
    var solar = (last && last.exp > 0) || (used && used.exp > 0);
    var sh = shape({ imp: last ? last.imp : 3000, exp: last ? last.exp || 0 : solar ? 2000 : 0, ev: o.ev }, D).share;
    var win = months(o.from, o.now < to ? o.now : to), out = { to: to, days: n, share: {} }, err = null;
    ["imp", "exp", "gas"].forEach(function (k) {
      var s = Math.min(1, sum(win.map(function (w) { return w.part * sh[k][w.m - 1]; }))), u = used && used[k] != null ? +used[k] : null, p = last && last[k] != null ? +last[k] : null;
      out.share[k] = s;
      if (u == null) out[k] = p || 0;
      else if (p == null || !(p > 0)) { if (u > 0 && s < 0.08) err = "early"; out[k] = s > 0 ? u / s : 0; }
      else { var w = Math.min(1, 2 * s), r = s > 0.005 ? Math.min(3, u / (p * s)) : 1; out[k] = u + p * (1 - s) * (1 - w + w * r); }
    });
    if (err) return { error: err };
    out.basis = !used ? "bill" : last ? "both" : "pace";
    return out;
  }

  // ------------------------------------------------------------ what a bill year costs
  /* o: {from, to, imp, exp, gas, ev, contract (own rates, ZTEngage.contractOf, 2027 tax inside) or null,
         fee (feed-in fee per kWh, also paid on kWh that are netted), grid (operator or "")}
     Up to 31 Dec 2026 what you send back is netted against what you buy; from 2027 it isn't. */
  function yearBill(o, D) {
    var sh = shape(o, D), own = R.validOwn(o.contract), rows = D.offers.filter(function (x) { return x.kind === "fixed1"; }).sort(function (a, b) { return a.kwh - b.kwh; });
    var typ = rows[Math.floor(rows.length / 2)], c = own ? o.contract : { type: "fixed", kwh: typ.kwh, feed: typ.feed };
    var gasP = c.gas > 0 ? c.gas : typ.gas, hasGas = o.gas > 0;
    var fees = c.fees != null ? +c.fees : D.switch.fee_guess * (hasGas ? 2 : 1), feed = c.feed != null ? c.feed : c.type === "dynamic" ? 0 : 0.01, fee = +o.fee || 0;
    var lf = c.lowFrom != null ? c.lowFrom : 23, lt = c.lowTo != null ? c.lowTo : 7, vat = 1 + D.vat, t27 = D.switch.tax;
    var buy = function (m, h, y) {
      var base = c.type === "dynamic" ? m * vat + t27 + (c.markup != null ? c.markup : 0.02) : c.type === "tou" ? (h >= lf || h < lt ? c.low : c.high) : c.kwh;
      return base - t27 + LAW[yearKey(y)].tax;
    };
    var sell = function (m) { return c.type === "dynamic" ? m * vat + feed : feed; };
    var out = { elec: 0, gas: 0, fees: 0, grid: 0, off: 0, own: own }, seg = {};
    months(o.from, o.to).forEach(function (w) {
      var p = sh.per[w.m - 1], s = seg[w.y] = seg[w.y] || { imp: 0, exp: 0, buy: 0, sell: 0, net: 0 }, g = grid(o.grid, w.y);
      p.days.forEach(function (d) {
        d.h.forEach(function (x, h) {
          var k = d.w * w.part, b = buy(x[2], h, w.y);
          s.imp += k * x[0]; s.exp += k * x[1]; s.buy += k * x[0] * b; s.net += k * x[1] * b; s.sell += k * x[1] * sell(x[2]);
        });
      });
      out.gas += hasGas ? o.gas * sh.share.gas[w.m - 1] * w.part * gasP : 0;
      out.fees += fees * w.part;
      out.grid += ((g[0] + (hasGas ? g[1] : 0)) / 12) * w.part;
      out.off -= (LAW[yearKey(w.y)].off / 12) * w.part;
    });
    Object.keys(seg).forEach(function (y) {
      var s = seg[y], n = +y <= 2026 && s.exp > 0 ? Math.min(1, s.imp / s.exp) : 0;       // share of the export that is netted
      out.elec += s.buy - n * s.net - (1 - n) * s.sell + n * s.exp * fee;
    });
    out.total = out.elec + out.gas + out.fees + out.grid + out.off;
    return out;
  }

  // ------------------------------------------------------------ the monthly check
  /* o: project's fields + {pay (EUR a month now), paid (EUR paid this bill year so far, optional), contract, fee, grid}
     balance > 0 = you'd have to pay extra on the yearly bill; need = the payment that ends at about zero;
     set = what we advise, rest = what is then still to pay (or get back). */
  function check(o, D) {
    if (!(o.pay >= 0) || !o.from) return { error: "need" };
    var len = days(o.from, o.now);
    if (len < 0 || len > 370) return { error: "date" };
    var p = project(o, D);
    if (p.error) return p;
    var bill = yearBill({ from: o.from, to: p.to, imp: p.imp, exp: p.exp, gas: p.gas, ev: o.ev, contract: o.contract, fee: o.fee, grid: o.grid }, D);
    var done = Math.max(0, Math.min(11, Math.round(len / 30.44))), left = 12 - done, paid = o.paid != null ? +o.paid : o.pay * done;
    var need = Math.max(0, Math.ceil((bill.total - paid) / left / 5) * 5), s = p.basis === "bill" ? 0 : (p.share.imp + (p.gas > 0 ? p.share.gas : p.share.imp)) / 2;
    var balance = bill.total - paid - o.pay * left;
    var margin = Math.max(25, Math.round(((bill.elec > 0 ? bill.elec : 0) + bill.gas) * (0.05 + 0.10 * (1 - s)) / 5) * 5);
    var full = function (y) { return yearBill({ from: y + "-01-01", to: (y + 1) + "-01-01", imp: p.imp, exp: p.exp, gas: p.gas, ev: o.ev, contract: o.contract, fee: o.fee, grid: o.grid }, D); };
    var y27 = full(2027), y26 = full(2026);
    // Late in the year the catch-up payment gets silly (€500 for three months): then the level that fits all of 2027
    // is the better payment, and the rest is money to put aside.
    var month27 = Math.ceil(Math.max(0, y27.total) / 12 / 5) * 5, set = left >= 6 || need <= month27 ? need : month27;
    return { set: set, rest: bill.total - paid - set * left, from: o.from, to: p.to, year: { imp: p.imp, exp: p.exp, gas: p.gas }, basis: p.basis, share: s, bill: bill, done: done, left: left, paid: paid, pay: +o.pay,
      need: need, balance: balance, margin: margin, state: Math.abs(balance) <= margin ? "ok" : balance > 0 ? "short" : "over",
      next: { total: y27.total, month: month27, more: y27.total - y26.total } };
  }

  // ------------------------------------------------------------ is the yearly bill right?
  /* bill and deal (= your contract): prices in EUR incl. VAT, without energy tax: {kwh, high, low, markup, feeFee,
       feed, gasBase, fees (a month)}. bill also: qty {kwh, high, low, exp, gas}, months, adv (advance payments taken off).
     meter: [{key, start, end, billed}]; pay = what you paid a month; extra: {paid}.
     Returns rows [{key, bill, deal, state: "ok" | "diff" | "skip", money}]: money > 0 = you were charged too much. */
  var PRICE_TOL = 0.0011, FEE_TOL = 0.06;
  function checkBill(b) {
    var bill = b.bill || {}, deal = b.deal || {}, q = bill.qty || {}, rows = [], mo = bill.months || 12;
    var has = function (x) { return x != null && x !== "" && isFinite(x); };
    var price = function (key, qty, sign, tol) {
      if (!has(bill[key]) && !has(deal[key])) return;
      if (!has(bill[key]) || !has(deal[key])) { rows.push({ key: key, bill: has(bill[key]) ? +bill[key] : null, deal: has(deal[key]) ? +deal[key] : null, state: "skip", money: 0 }); return; }
      var d = +bill[key] - +deal[key], off = Math.abs(d) > (tol || PRICE_TOL);
      rows.push({ key: key, bill: +bill[key], deal: +deal[key], qty: has(qty) ? +qty : null, state: off ? "diff" : "ok", money: off && has(qty) ? sign * d * qty : 0 });
    };
    price("kwh", q.kwh, 1); price("high", q.high, 1); price("low", q.low, 1); price("markup", q.kwh, 1);
    price("feeFee", q.exp, 1);
    // The feed-in payment only counts for what was sent back beyond what was used (netting until 2027).
    var imp = has(q.kwh) ? +q.kwh : (+q.high || 0) + (+q.low || 0);
    price("feed", has(q.exp) ? (b.netted === false ? +q.exp : Math.max(0, q.exp - imp)) : null, -1);
    price("gasBase", q.gas, 1); price("fees", mo, 1, FEE_TOL);
    var unit = { imp: has(bill.kwh) ? +bill.kwh : has(bill.high) ? (+bill.high + +(bill.low || bill.high)) / 2 : 0, high: +bill.high || +bill.kwh || 0, low: +bill.low || +bill.kwh || 0, gas: +bill.gasBase || 0 };
    (b.meter || []).forEach(function (m) {
      if (![m.start, m.end, m.billed].every(has)) return;
      var used = m.end - m.start, d = m.billed - used, tax = LAW[yearKey(b.year || 2026)], off = Math.abs(d) > 2;
      rows.push({ key: "m_" + m.key, bill: +m.billed, deal: used, state: off ? "diff" : "ok", money: off ? (m.key === "exp" ? 0 : d * (unit[m.key] + (m.key === "gas" ? tax.gasTax : tax.tax))) : 0 });
    });
    if (has(bill.adv) && has(b.paid)) {
      var short = +b.paid - +bill.adv, o = Math.abs(short) > 1;
      rows.push({ key: "adv", bill: +bill.adv, deal: +b.paid, state: o ? "diff" : "ok", money: o ? short : 0 });
    }
    var diff = rows.filter(function (r) { return r.state === "diff"; }), done = rows.filter(function (r) { return r.state !== "skip"; });
    return { rows: rows, checked: done.length, diffs: diff.length, over: sum(diff.map(function (r) { return Math.max(0, r.money); })), under: -sum(diff.map(function (r) { return Math.min(0, r.money); })) };
  }

  // ------------------------------------------------------------ numbers from a photo of the meter
  /* A smart meter shows one register at a time, with its code: 1.8.1 / 1.8.2 = taken from the grid (off-peak /
     normal), 2.8.1 / 2.8.2 = sent back, 1.8.0 / 2.8.0 = total. text = what the OCR read; several photos may be
     joined. Only a number next to a code (or after a clear word) is used; the visitor always checks it. */
  function readMeter(text) {
    var out = {}, m, flat = String(text || "").replace(/[Oo](?=\d)|(\d)[Oo]/g, function (s, d) { return (d || "") + "0"; });
    var re = /(?:^|[^\d.])([12])[.,:\s]?8[.,:\s]?([012])(?![\d])[^\d\n]{0,12}\n?\s*(\d{1,6})(?:[.,](\d{1,3}))?(?!\d)/g;
    while ((m = re.exec(flat))) { var k = (m[1] === "1" ? "imp" : "exp") + m[2]; if (out[k] == null) out[k] = +(m[3] + "." + (m[4] || 0)); }
    var g = /gas[^\d\n]{0,20}(\d{1,6})(?:[.,](\d{1,3}))?/i.exec(flat) || /(\d{1,6})[.,](\d{3})\s*m\s?[3³]/i.exec(flat);
    var res = {}, tot = function (p) { return out[p + "1"] != null && out[p + "2"] != null ? out[p + "1"] + out[p + "2"] : out[p + "0"]; };
    ["imp", "exp"].forEach(function (p) { if (tot(p) != null) res[p] = Math.round(tot(p)); });
    if (g) res.gas = Math.round(+(g[1] + "." + (g[2] || 0)));
    res.part = ["imp", "exp"].filter(function (p) { return res[p] == null && (out[p + "1"] != null || out[p + "2"] != null); });
    return res;
  }

  /* Free: the first check, and changing your mind about it for a week. After that each new month is Plus. */
  function firstCheck(history, now) {
    var h = (history || []).map(function (x) { return x.at; }).sort();
    return !h.length || days(h[0], now) <= 7;
  }

  return { LAW: LAW, GRID: GRID, grid: grid, months: months, days: days, addYear: addYear, addDays: addDays, project: project, yearBill: yearBill, check: check,
    checkBill: checkBill, readMeter: readMeter, firstCheck: firstCheck };
});
