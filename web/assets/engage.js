/* Sums behind the "come back" features: the energy year card and "homes like yours" (/jaar/), the
   "money leaking" counter (/contract/), the house score (/apparaten/) and today's tip, streak and
   monthly badges (/vandaag/). Pure functions, no page code and nothing is sent anywhere, so node can
   run them in the tests (tests/test_engage.py). Every euro figure is an estimate and is shown as one. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("../check/calc.js"), require("./energy.js"));
  else root.ZTEngage = factory(root.ZTCalc, root.ZTEnergy);
})(this, function (C, P) {
  "use strict";
  var sum = function (a) { return a.reduce(function (s, x) { return s + x; }, 0); };
  var DAY = 864e5;

  // ------------------------------------------------------------ homes like yours
  /* CBS StatLine table 81528NED "Energieverbruik particuliere woningen; woningtype en regio's",
     the Netherlands, 2025 (provisional), read 22 Dec 2026. Averages per home a year:
     gas = m³ delivered, power = kWh taken from the grid (what homes send back is NOT subtracted, so it
     is the same number as "levering" on a bill). CBS counts homes without a gas connection too, which
     pulls the gas average down. Update yearly: https://www.cbs.nl/nl-nl/cijfers/detail/81528NED */
  var BENCH = {
    year: 2025, source: "https://www.cbs.nl/nl-nl/cijfers/detail/81528NED",
    homes: {
      flat: { nl: "appartement", en: "flat", nls: "appartementen", ens: "flats", gas: 550, power: 1830 },
      terraced: { nl: "tussenwoning", en: "terraced house", nls: "tussenwoningen", ens: "terraced houses", gas: 770, power: 2550 },
      corner: { nl: "hoekwoning", en: "end-of-terrace house", nls: "hoekwoningen", ens: "end-of-terrace houses", gas: 890, power: 2760 },
      semi: { nl: "2-onder-1-kap", en: "semi-detached house", nls: "2-onder-1-kapwoningen", ens: "semi-detached houses", gas: 1010, power: 3220 },
      detached: { nl: "vrijstaand huis", en: "detached house", nls: "vrijstaande huizen", ens: "detached houses", gas: 1260, power: 4160 }
    }
  };
  /* Your year against the average home of the same type. pct: -17 = 17% less than average. */
  function compare(b, home) {
    var h = BENCH.homes[home];
    if (!h) return null;
    var pct = function (x, avg) { return Math.round((x / avg - 1) * 100); };
    return { home: home, avg: h, gas: +b.gas || 0, power: +b.imp || 0, gasPct: pct(+b.gas || 0, h.gas), powerPct: pct(+b.imp || 0, h.power) };
  }

  /* The nickname on the card. Friendly for everybody: using more than average is never called bad. */
  function persona(b, cmp) {
    if (b.solar && +b.exp >= +b.imp) return "sun";
    if (!(+b.gas > 0)) return "gasfree";
    if (cmp.gasPct <= -15 && cmp.powerPct <= -15) return "saver";
    if (cmp.gasPct <= -15) return "cosy";
    if (cmp.powerPct <= -15) return "watt";
    if (b.ev) return "driver";
    if (b.solar) return "panels";
    if (cmp.gasPct >= 15 && cmp.powerPct >= 15) return "lively";
    return "middle";
  }
  // An electric car uses about 0.18 kWh a km (same figure as calc.js ev()).
  var KM_PER_KWH = 1 / 0.18;
  function carKm(kwh) { return Math.round((kwh * KM_PER_KWH) / 100) * 100; }

  /* The year a bill filled in today is about: this year from November on, else last year. */
  function cardYear(now) { return now.getMonth() >= 10 ? now.getFullYear() : now.getFullYear() - 1; }

  // ------------------------------------------------------------ your contract, from the /contract/ form
  /* f: the fields as /contract/ keeps them (strings or numbers). tax = energy tax per kWh incl. VAT. */
  function contractOf(f, tax) {
    f = P.clean(f);   // a saved price that cannot be right (33 for 33 cents) counts as not filled in
    var v = function (k) { return f[k] === "" || f[k] == null ? null : +f[k]; };
    var t = f.type, add = f.taxIn ? 0 : tax, c = { type: "fixed" }, fee = v("feeFee"), pay = v("feed");
    if (t === "dynamic") { c.type = "dynamic"; if (v("markup") != null) c.markup = v("markup"); c.feed = -(fee || 0); }
    else if (t === "tou") { if (v("high") == null || v("low") == null) return null; c.type = "tou"; c.high = v("high") + add; c.low = v("low") + add; }
    else if (t === "fixed" || t === "variable") { if (v("kwh") == null) return null; c.kwh = v("kwh") + add; }
    else return null;
    if (t !== "dynamic" && (fee != null || pay != null)) c.feed = (pay || 0) - (fee || 0);
    if (v("gasPrice") != null) c.gas = v("gasPrice");
    if (v("fees") != null) c.fees = v("fees");
    return c;
  }

  /* What the bill reader found (ZBill.parse(...).fields and ZBill.yearly) -> the contract on that bill, for
     ZTReport.report. The De Vries example goes through here on every page, so they all start from the same family. */
  function billContract(f, tax) {
    var type = f.type === "variable" || f.type === "dynamic" ? f.type : f.high != null && f.low != null ? "tou" : "fixed";
    return contractOf({ type: type, taxIn: !!f.taxIncluded, kwh: f.kwh, high: f.high, low: f.low, markup: f.markup,
      feeFee: f.feeFee, feed: f.feed, gasPrice: f.gasPrice, fees: f.fees }, tax);
  }

  // ------------------------------------------------------------ money leaking
  /* What not being on the best-fitting contract has cost since 1 January. gain = EUR a year (2027 rules,
     so the count never starts before 1 January 2027), spread evenly over the year.
     end = contract end date: until then leaving may cost an exit fee, so that money isn't simply yours. */
  var LEAK_FROM = 2027, LEAK_MIN = 25;
  function leak(gain, now, end) {
    if (!(gain >= LEAK_MIN)) return null;
    var y = Math.max(LEAK_FROM, now.getFullYear()), start = new Date(y, 0, 1), next = new Date(y + 1, 0, 1);
    var perDay = gain / Math.round((next - start) / DAY), ms = now - start;
    return { year: y, started: ms >= 0, perDay: perDay, perMonth: gain / 12, sofar: ms > 0 ? (gain * ms) / (next - start) : 0,
      days: ms >= 0 ? 0 : Math.ceil(-ms / DAY), locked: !!end && new Date(end + "T23:59:59") > now };
  }

  // ------------------------------------------------------------ house score
  /* How well your house's paperwork is in order, 0-100. NOT an energy label: it only looks at what is
     filled in and on time. devices: [{name, dated, papers, tasks: [{label, known, late}]}];
     x: {energy, home, contract, end, reminders, backup} (true/false).
     40 devices (up to 5: there 3, date 3, papers 2) + 20 upkeep + 25 energy + 15 safety net. */
  function score(devices, x) {
    var steps = [], parts = { devices: 0, upkeep: 0, energy: 0, safe: 0 };
    var step = function (key, pts, name, task) { steps.push({ key: key, pts: pts, name: name || "", task: task || "" }); };
    var ranked = devices.map(function (d) { return { d: d, p: 3 + (d.dated ? 3 : 0) + (d.papers ? 2 : 0) }; })
      .sort(function (a, b) { return b.p - a.p; }).slice(0, 5);
    ranked.forEach(function (r) {
      parts.devices += r.p;
      if (!r.d.dated) step("date", 3, r.d.name);
      if (!r.d.papers) step("papers", 2, r.d.name);
    });
    if (devices.length < 5) step("device", 3);
    var tasks = [];
    devices.forEach(function (d) { d.tasks.forEach(function (t) { tasks.push({ d: d, t: t }); }); });
    if (devices.length) {
      var ok = tasks.filter(function (q) { return q.t.known && !q.t.late; }).length;
      parts.upkeep = tasks.length ? Math.round((20 * ok) / tasks.length) : 20;
      tasks.forEach(function (q) {
        if (q.t.known && !q.t.late) return;
        step(q.t.known ? "late" : "last", Math.max(1, Math.round(20 / tasks.length)), q.d.name, q.t.label);
      });
    }
    [["energy", 10], ["contract", 5], ["end", 5], ["home", 5]].forEach(function (k) { if (x[k[0]]) parts.energy += k[1]; else step(k[0], k[1]); });
    [["reminders", 8], ["backup", 7]].forEach(function (k) { if (x[k[0]]) parts.safe += k[1]; else if (devices.length) step(k[0], k[1]); });
    steps.sort(function (a, b) { return b.pts - a.pts; });
    return { total: parts.devices + parts.upkeep + parts.energy + parts.safe, parts: parts, steps: steps };
  }

  // ------------------------------------------------------------ today's tip
  /* kWh for one run and how long it takes: round figures for ordinary machines (a wash about 0.5 kWh:
     ANWB, 180 kWh a year for 7 washes a week). The page says they are assumptions. */
  var LOADS = {
    dish: { kwh: 1.0, hours: 3, icon: "dish", nl: "de vaatwasser", en: "the dishwasher" },
    wash: { kwh: 0.5, hours: 2, icon: "washer", nl: "de wasmachine", en: "the washing machine" },
    dry: { kwh: 1.5, hours: 2, icon: "dryer", nl: "de droger", en: "the dryer" },
    car: { kwh: 10, hours: 3, icon: "car", nl: "de auto", en: "the car" }
  };
  // Tips that don't depend on the hour, for a fixed price without solar. save(price of a kWh) = EUR, or null = no figure.
  var HABITS = [
    { key: "line", icon: "dryer", save: function (p) { return 1.5 * p; } },      // one dryer run less
    { key: "shower", icon: "flame", gas: true, save: function () { return 0.10; } }, // Milieu Centraal: 7.4 -> 5 min = €36 per person a year
    { key: "eco", icon: "dish", save: function (p) { return 0.3 * p; } },        // HIER: eco about 30% less, on about 1 kWh
    { key: "cold", icon: "washer", save: function () { return null; } },
    { key: "nineteen", icon: "flame", gas: true, save: function () { return null; } },
    { key: "standby", icon: "plug", save: function () { return null; } }
  ];
  /* Market price list (EUR/kWh excl. VAT, 24 hours) -> what a dynamic customer pays per kWh. */
  function allIn(market, sw, markup) { return market.map(function (m) { return m * 1.21 + sw.tax + (markup != null ? markup : 0.02); }); }
  var avgOver = function (p, from, n) { return sum(p.slice(from, from + n)) / n; };
  /* Cheapest start for a run of n hours that starts at `from` or later, and is done by midnight. */
  function cheapest(p, n, from) {
    var best = null;
    for (var h = Math.max(6, from); h + n <= 24; h++) { var a = avgOver(p, h, n); if (!best || a < best.avg - 1e-9) best = { start: h, avg: a }; }
    return best;
  }
  /* o: {kind: "dynamic"|"tou"|"fixed", solar, loads: [keys], gas}, day = whole days since 1970 (picks which
     tip), hour = now, prices = 24 all-in prices (dynamic), kwh/high/low/sell = your own rates if known.
     Usual moment to compare with: right after dinner, 18:00. */
  function tip(o, day, hour, prices, r) {
    var USUAL = 18, loads = (o.loads || []).filter(function (k) { return LOADS[k]; });
    r = r || {};
    if (o.kind === "dynamic" && prices && loads.length) {
      var L = loads[day % loads.length], l = LOADS[L], c = cheapest(prices, l.hours, hour);
      if (!c) return { type: "tomorrow" };
      var usual = avgOver(prices, USUAL, l.hours);
      return { type: "price", load: L, start: c.start, end: c.start + l.hours, save: Math.max(0, usual - c.avg) * l.kwh, flat: usual - c.avg < 0.03 };
    }
    if (o.solar && loads.length) {
      var S = loads[day % loads.length], s = LOADS[S];
      return { type: "sun", load: S, start: 12, end: 12 + s.hours, save: r.buy != null && r.sell != null ? Math.max(0, r.buy - r.sell) * s.kwh : null, late: hour >= 14 };
    }
    if (o.kind === "tou" && loads.length) {
      var N = loads[day % loads.length], n = LOADS[N];
      return { type: "night", load: N, start: 23, save: r.high != null && r.low != null ? Math.max(0, r.high - r.low) * n.kwh : null };
    }
    var list = HABITS.filter(function (h) { return !h.gas || o.gas !== false; }), H = list[day % list.length];
    return { type: "habit", key: H.key, icon: H.icon, save: H.save(r.buy != null ? r.buy : 0.27) };
  }

  // ------------------------------------------------------------ the streak
  /* done: {"2026-12-22": EUR or 0, ...}. A week (Monday to Sunday) counts with 3 tips done, so one busy
     day never breaks a streak; the current week only adds, it never breaks it. */
  var WEEK_GOAL = 3;
  var pad = function (n) { return (n < 10 ? "0" : "") + n; };
  function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function monday(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)); }
  function streak(done, now) {
    var m = monday(now), week = [], i;
    var day = function (base, n) { return iso(new Date(base.getFullYear(), base.getMonth(), base.getDate() + n)); };
    for (i = 0; i < 7; i++) week.push({ date: day(m, i), done: done[day(m, i)] != null, today: day(m, i) === iso(now), future: day(m, i) > iso(now) });
    var count = function (base) { var n = 0; for (var k = 0; k < 7; k++) if (done[day(base, k)] != null) n++; return n; };
    var here = week.filter(function (w) { return w.done; }).length, weeks = here >= WEEK_GOAL ? 1 : 0;
    for (var b = new Date(m.getFullYear(), m.getMonth(), m.getDate() - 7); count(b) >= WEEK_GOAL; b = new Date(b.getFullYear(), b.getMonth(), b.getDate() - 7)) weeks++;
    var keys = Object.keys(done);
    return { week: week, here: here, goal: WEEK_GOAL, weeks: weeks, total: keys.length, saved: sum(keys.map(function (k) { return +done[k] || 0; })) };
  }

  // ------------------------------------------------------------ beat last month
  // Share of a year's gas per month (same table as GAS_SHARE in rapport/report.js).
  var GAS_SHARE = [0.17, 0.15, 0.13, 0.08, 0.04, 0.025, 0.02, 0.02, 0.03, 0.07, 0.12, 0.155];
  /* What share of a year a month normally takes. Power from the grid with solar panels follows the sun
     too, so it comes from the same typical year as the contract check, fitted to your bill. */
  function monthShares(b) {
    var p = C.USE_MONTH.map(function (u, i) { return u * C.MONTH_DAYS[i]; });
    if (b && b.solar && +b.imp > 0 && +b.exp > 0) {
      var fit = C.fitYear(+b.imp, +b.exp, +b.exp * 1.6);
      p = C.MONTH_DAYS.map(function (n, i) { return (sum(C.typicalMonth(i + 1, fit[0], fit[1]).map(function (v) { return v[0]; })) * n) / 4; });
    }
    var norm = function (a) { var s = sum(a); return a.map(function (x) { return x / s; }); };
    return { power: norm(p), gas: norm(GAS_SHARE) };
  }
  /* months: {"2026-11": {power, gas}, ...}. Each month against the one before it, corrected for the season
     (December is always colder than October): -8 = 8% less than you'd expect after last month. */
  function months(all, b) {
    var sh = monthShares(b), keys = Object.keys(all).sort(), run = { power: 0, gas: 0 };
    return keys.map(function (k) {
      var y = +k.slice(0, 4), m = +k.slice(5), pk = m === 1 ? y - 1 + "-12" : y + "-" + pad(m - 1), pm = m === 1 ? 12 : m - 1;
      var out = { key: k, power: null, gas: null, now: all[k] }, prev = all[pk];
      ["power", "gas"].forEach(function (f) {
        if (prev && all[k][f] != null && prev[f] > 0) {
          out[f] = Math.round((all[k][f] / sh[f][m - 1] / (prev[f] / sh[f][pm - 1]) - 1) * 100);
          run[f] = out[f] <= -WIN ? run[f] + 1 : 0;
        } else run[f] = 0;
        out[f + "Run"] = run[f];
      });
      return out;
    });
  }
  var WIN = 3;   // less than 3% is noise, not a win
  /* Which badges are earned: [{key, got}] in a fixed order. */
  function badges(rows, st) {
    var any = function (f) { return rows.some(f); };
    return [
      { key: "start", got: rows.length > 0 },
      { key: "power", got: any(function (r) { return r.power != null && r.power <= -WIN; }) },
      { key: "gas", got: any(function (r) { return r.gas != null && r.gas <= -WIN; }) },
      { key: "ten", got: any(function (r) { return (r.power != null && r.power <= -10) || (r.gas != null && r.gas <= -10); }) },
      { key: "three", got: any(function (r) { return r.powerRun >= 3 || r.gasRun >= 3; }) },
      { key: "weeks", got: !!st && st.weeks >= 4 }
    ];
  }

  return { BENCH: BENCH, compare: compare, persona: persona, carKm: carKm, cardYear: cardYear, contractOf: contractOf, billContract: billContract, leak: leak, score: score,
    LOADS: LOADS, allIn: allIn, cheapest: cheapest, tip: tip, streak: streak, iso: iso, monthShares: monthShares, months: months, badges: badges, WIN: WIN };
});
