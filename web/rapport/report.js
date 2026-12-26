/* ZonTijd 2027 report: reads a year of the buyer's own meter data and replays it under the 2027
   rules (no net metering). Pure functions, no page code, so the same file runs in the browser
   and in the tests (node). Everything happens on the buyer's device; nothing is sent anywhere.

   Steps:  parse(text)            CSV export (P1 reader, Home Assistant, supplier) -> hourly kWh
           buildYear(hours, ...)  one year of days; months without data filled with a typical
                                  month fitted to the months that do have data
           report(year, D, opts)  cheapest of ~25 contracts, gas contract, battery yes/no and size,
                                  hybrid / all-electric heat pump, 3 habits, what the end of net
                                  metering costs, total found (EUR/year)
   Prices: real Dutch day-ahead prices per hour where prices.json has them, else typical prices.
   The contract and battery maths are calc.js (the /check/ page), same tables as the phone. */
(function (root) {
  "use strict";
  const C = typeof module !== "undefined" && module.exports ? require("../check/calc.js") : root.ZTCalc;
  const H = 3600000, DAY = 24 * H;
  const sum = (a) => a.reduce((s, x) => s + x, 0);
  const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

  class ReportError extends Error {
    constructor(code, extra) { super(code); this.code = code; this.extra = extra || {}; }
  }

  // ------------------------------------------------------------ Dutch clock time

  /* Summer time in the Netherlands: last Sunday of March 01:00 UTC to last Sunday of October 01:00 UTC. */
  function lastSunday(y, month) {
    const d = new Date(Date.UTC(y, month + 1, 0));
    return Date.UTC(y, month, d.getUTCDate() - d.getUTCDay(), 1);
  }
  function offsetAt(utc) {
    const y = new Date(utc).getUTCFullYear();
    return utc >= lastSunday(y, 2) && utc < lastSunday(y, 9) ? 2 * H : H;
  }
  /* "local" = Dutch wall-clock time written as if it were UTC (so hours and days are easy sums). */
  function localToUtc(local) {
    const u = local - H;
    return offsetAt(u) === 2 * H ? local - 2 * H : u;
  }
  function utcToLocal(utc) { return utc + offsetAt(utc); }

  // ------------------------------------------------------------ parsing

  const MONTHS = { jan: 1, feb: 2, mrt: 3, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dec: 12 };

  /* A time in a cell -> local ms, or null. Knows ISO (with or without zone), 2025-01-31 13:00,
     31-01-2025 13:00, 31/01/2025, 31 jan 2025 13:00 and unix seconds / milliseconds. */
  function parseTime(s) {
    s = String(s).trim().replace(/^"|"$/g, "");
    if (!s) return null;
    if (/^\d{10}(\.\d+)?$/.test(s)) return utcToLocal(Math.floor(parseFloat(s)) * 1000);
    if (/^\d{13}$/.test(s)) return utcToLocal(parseInt(s, 10));
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
    if (m) {
      const local = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
      if (!m[7]) return local;
      if (/z/i.test(m[7])) return utcToLocal(local);
      const sign = m[7][0] === "-" ? -1 : 1, hh = +m[7].slice(1, 3), mm = +m[7].slice(-2);
      return utcToLocal(local - sign * (hh * 60 + mm) * 60000);
    }
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    m = s.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/i);
    if (m && MONTHS[m[2].toLowerCase()]) return Date.UTC(+m[3], MONTHS[m[2].toLowerCase()] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
    return null;
  }

  function splitLine(line, delim) {
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (ch === delim && !q) { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  const SKIP = /gas|water|max|volt|amp|stroomsterkte|vermogen|power|tarief|tariff|price|prijs|cost|kost|eur|€|temp|solar|zon|opbrengst|produc|opwek|generat|status|unit|eenheid|l1|l2|l3/;
  const EXPORT = /export|terug|return|inject|feed|to.?grid|sent|out\b/;
  // Gas in m³ ("(m³)", "m3", or "(m?)" when a Windows-1252 file is read as UTF-8, as grid-operator exports are).
  const GAS = /m³|\bm3\b|\(m[^a-z0-9)]?\)|kubieke/;
  // A running meter reading next to a per-interval column ("Meterstand levering" + "Verbruik"): use the interval one.
  const STAND = /stand|reading|cumul|teller|total/;
  const IMPORT = /import|lever|afname|verbruik|consum|usage|delivered|from.?grid|bought|bezogen|normaal|dal|piek|\bt[12]\b|kwh|\bin\b|energy/;

  /* Which column is what. Returns {time, date, clock, imp: [i], exp: [i], wh: {i: true}, gas}. */
  function columns(head, first) {
    const h = head.map((x) => x.toLowerCase().replace(/^"|"$/g, ""));
    const out = { time: -1, clock: -1, imp: [], exp: [], wh: {}, gas: false };
    const gas = [];
    for (let i = 0; i < h.length; i++) {
      if (out.time < 0 && /time|tijd|date|datum|timestamp|periode|period|moment|start|van\b|from\b/.test(h[i]) && first[i] != null && parseTime(first[i]) != null) out.time = i;
    }
    if (out.time < 0) out.time = first.findIndex((c) => parseTime(c) != null);
    if (out.time < 0) return out;
    // A date column with the clock time in the next column ("Datum;Tijd;...").
    const nx = out.time + 1;
    if (/tijd|time/.test(h[nx] || "") && /^\d{1,2}:\d{2}/.test(first[nx] || "")) out.clock = nx;
    for (let i = 0; i < h.length; i++) {
      if (i === out.time || i === out.clock || !h[i]) continue;
      if (GAS.test(h[i]) && !/kwh/.test(h[i])) { if (!EXPORT.test(h[i])) gas.push(i); continue; }
      if (SKIP.test(h[i])) continue;
      if (/(^|[^k])wh\b/.test(h[i])) out.wh[i] = true;
      if (EXPORT.test(h[i])) out.exp.push(i);
      else if (IMPORT.test(h[i])) out.imp.push(i);
    }
    if (!out.imp.length && gas.length) { out.gas = true; out.imp = gas; }
    const perStep = (a) => { const n = a.filter((i) => !STAND.test(h[i])); return n.length ? n : a; };
    out.imp = perStep(out.imp); out.exp = perStep(out.exp);
    return out;
  }

  /* CSV text -> {hours: Map(localHour -> [import kWh, export kWh]), step, cumulative, names}. */
  function parse(text) {
    const lines = String(text).replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 3) throw new ReportError("empty");
    let hi = -1, delim = ",", col = null;
    for (let i = 0; i < Math.min(lines.length - 1, 40) && hi < 0; i++) {
      const counts = [",", ";", "\t"].map((d) => splitLine(lines[i], d).length);
      const d = [",", ";", "\t"][counts.indexOf(Math.max(...counts))];
      if (Math.max(...counts) < 2 || !/[a-z]/i.test(lines[i])) continue;
      const head = splitLine(lines[i], d), first = splitLine(lines[i + 1], d);
      const c = columns(head, first);
      if (c.time >= 0 && c.imp.length) { hi = i; delim = d; col = c; }
    }
    if (hi < 0) throw new ReportError("columns");
    const head = splitLine(lines[hi], delim);
    const body = lines.slice(hi + 1).map((l) => splitLine(l, delim));
    // Decimal comma? Look at rows that have a value (exports often start with empty rows for the rest of today).
    const filled = body.filter((r) => col.imp.some((i) => (r[i] || "").trim() !== "")).slice(0, 50);
    const decComma = delim !== "," && filled.some((r) => col.imp.some((i) => /^-?\d{1,3}(\.\d{3})*,\d+$|^-?\d+,\d+$/.test(r[i] || "")));
    const num = (s) => {
      if (s == null) return NaN;
      s = String(s).replace(/^"|"$/g, "").trim();
      if (decComma) s = s.replace(/\./g, "").replace(",", ".");
      return s === "" ? NaN : Number(s);
    };
    const rows = [];
    body.forEach((r) => {
      let t = parseTime(col.clock >= 0 ? r[col.time] + " " + r[col.clock] : r[col.time]);
      if (t == null) return;
      const v = (idx) => {
        let s = 0, ok = false;
        idx.forEach((i) => { const x = num(r[i]); if (isFinite(x)) { s += col.wh[i] ? x / 1000 : x; ok = true; } });
        return ok ? s : NaN;
      };
      const imp = v(col.imp), exp = col.exp.length ? v(col.exp) : 0;
      if (isFinite(imp)) rows.push([t, imp, isFinite(exp) ? exp : 0]);
    });
    if (rows.length < 3) throw new ReportError("empty");
    rows.sort((a, b) => a[0] - b[0]);
    const steps = [];
    for (let i = 1; i < rows.length; i++) if (rows[i][0] > rows[i - 1][0]) steps.push(rows[i][0] - rows[i - 1][0]);
    const step = median(steps);
    if (step >= 20 * H) throw new ReportError("daily");
    if (step > H) throw new ReportError("coarse", { minutes: Math.round(step / 60000) });
    // Meter readings (always going up) or kWh per interval?
    const d = [];
    for (let i = 1; i < rows.length; i++) d.push(rows[i][1] - rows[i - 1][1]);
    const down = d.filter((x) => x < -1e-9).length / Math.max(1, d.length);
    const cumulative = down < 0.02 && median(rows.map((r) => r[1])) > 10 * Math.max(1e-6, median(d.map(Math.abs)));
    const hours = new Map();
    const add = (t, imp, exp) => {
      const k = Math.floor(t / H);
      const cur = hours.get(k) || [0, 0];
      cur[0] += imp; cur[1] += exp;
      hours.set(k, cur);
    };
    if (cumulative) {
      for (let i = 0; i + 1 < rows.length; i++) {
        const gap = rows[i + 1][0] - rows[i][0];
        if (gap <= 0) continue;
        if (gap > Math.max(2 * step, H)) continue;            // missing data: leave the hours out
        add(rows[i][0], Math.max(0, rows[i + 1][1] - rows[i][1]), Math.max(0, rows[i + 1][2] - rows[i][2]));
      }
    } else {
      rows.forEach((r) => add(r[0], Math.max(0, r[1]), Math.max(0, r[2])));
    }
    return {
      hours, step, cumulative, gas: col.gas,
      names: { imp: col.imp.map((i) => head[i]), exp: col.exp.map((i) => head[i]) },
    };
  }

  // ------------------------------------------------------------ prices

  /* prices.json -> function(utc ms) giving EUR/kWh excl. VAT, or null when unknown. */
  function priceLookup(P) {
    if (!P || !P.p || !P.p.length) return () => null;
    const start = P.start * 1000;
    return (utc) => {
      const i = Math.round((utc - start) / H);
      const v = i >= 0 && i < P.p.length ? P.p[i] : null;
      return v == null ? null : v / 1000;
    };
  }

  /* Typical market price for an hour of a month, scaled to the average the switch check assumes. */
  function typicalPrices(D) {
    const out = {};
    for (let m = 1; m <= 12; m++) {
      const raw = C.typicalMarket(m).slice(0, 24);
      const k = D.switch.market_avg / (sum(raw) / raw.length);
      out[m] = raw.map((x) => x * k);
    }
    return out;
  }

  // ------------------------------------------------------------ one year of days

  /* hours (from parse) -> {days: [{m, w, real, date, h: [[imp, exp, market] x24]}], info}.
     Uses the last 365 days. A month with 5+ full days is replayed hour by hour (its days weighted up
     to the whole month); a month without enough data gets four typical days fitted to the rest. */
  function buildYear(hours, D, P) {
    const keys = Array.from(hours.keys()).sort((a, b) => a - b);
    if (!keys.length) throw new ReportError("empty");
    const lastDay = Math.floor(keys[keys.length - 1] / 24);
    const firstDay = Math.max(Math.floor(keys[0] / 24), lastDay - 364);
    const price = priceLookup(P), typ = typicalPrices(D);
    const byMonth = {};
    let realPrices = 0, allHours = 0;
    for (let day = firstDay; day <= lastDay; day++) {
      const hs = [];
      let have = 0, impSum = 0;
      for (let h = 0; h < 24; h++) {
        const v = hours.get(day * 24 + h);
        if (v) { have++; impSum += v[0]; }
        hs.push(v ? [v[0], v[1]] : null);
      }
      if (have < 22) continue;   // a day with a gap of more than 2 hours: leave it out
      const date = new Date(day * DAY);
      const m = date.getUTCMonth() + 1;
      const fill = impSum / have;
      const rows = hs.map((v, h) => {
        const [imp, exp] = v || [fill, 0];
        let mk = price(localToUtc(day * DAY + h * H));
        allHours++;
        if (mk == null) mk = typ[m][h]; else realPrices++;
        return [imp, exp, mk];
      });
      (byMonth[m] = byMonth[m] || []).push({ m, real: true, date: day * DAY, h: rows });
    }
    const realDays = sum(Object.values(byMonth).map((a) => a.length));
    if (realDays < 28) throw new ReportError("short", { days: realDays });
    const realMonths = Object.keys(byMonth).map(Number).filter((m) => byMonth[m].length >= 5);
    const days = [];
    let obsImp = 0, obsExp = 0;
    realMonths.forEach((m) => {
      const w = C.MONTH_DAYS[m - 1] / byMonth[m].length;
      byMonth[m].forEach((d) => {
        d.w = w;
        days.push(d);
        obsImp += w * sum(d.h.map((x) => x[0]));
        obsExp += w * sum(d.h.map((x) => x[1]));
      });
    });
    const missing = [];
    for (let m = 1; m <= 12; m++) if (!realMonths.includes(m)) missing.push(m);
    if (missing.length) {
      const useW = (m) => C.USE_MONTH[m - 1] * C.MONTH_DAYS[m - 1];
      const impShare = sum(realMonths.map(useW)) / sum(C.MONTH_DAYS.map((d, i) => useW(i + 1)));
      const expShare = sum(realMonths.map((m) => C.MONTH_SHARE[m - 1]));
      const yImp = obsImp / impShare, yExp = expShare > 0 ? obsExp / expShare : 0;
      const [useDay, sol] = C.fitYear(yImp, yExp, yExp * 1.6);
      missing.forEach((m) => {
        const u = C.typicalMonth(m, useDay, sol);
        for (let k = 0; k < 4; k++) {
          days.push({ m, real: false, w: C.MONTH_DAYS[m - 1] / 4,
            h: u.slice(k * 24, k * 24 + 24).map((v, h) => [v[0], v[1], typ[m][h]]) });
        }
      });
    }
    days.sort((a, b) => a.m - b.m || (a.date || 0) - (b.date || 0));
    const imp = sum(days.map((d) => d.w * sum(d.h.map((x) => x[0]))));
    const exp = sum(days.map((d) => d.w * sum(d.h.map((x) => x[1]))));
    return {
      days,
      info: { first: firstDay * DAY, last: lastDay * DAY, realDays, realMonths, missing, imp, exp,
        realPriceShare: allHours ? realPrices / allHours : 0 },
    };
  }

  // ------------------------------------------------------------ a year from the yearly bill (no file)

  /* No meter file: three numbers from the yearly bill (kWh bought, kWh sent back, gas) and whether
     there is solar and an electric car. Builds four typical days a month fitted to those totals, the
     same way buildYear fills a month without data. Good for a first idea; a year of hourly data is
     what makes the report exact. b: {imp, exp, solar (bool), ev (bool)}. */
  function billYear(b, D) {
    const imp = +b.imp || 0, exp = b.solar ? +b.exp || 0 : 0;
    if (!(imp >= 300) || imp > 100000 || exp < 0 || exp > 100000) throw new ReportError("bill");
    if (b.solar && !(exp > 0)) throw new ReportError("billexp");
    const typ = typicalPrices(D);
    // A car: about a third of what you buy (at most 3,000 kWh), charged in the evening on 2 of 4 days.
    const evKwh = b.ev ? Math.min(3000, imp * 0.35) : 0;
    const [useDay, sol] = C.fitYear(imp - evKwh, exp, exp * 1.6);
    const days = [];
    for (let m = 1; m <= 12; m++) {
      const u = C.typicalMonth(m, useDay, sol);
      for (let k = 0; k < 4; k++) {
        const car = evKwh > 0 && k % 2 === 0 ? (evKwh / 365) * 2 / 3 : 0;
        days.push({ m, real: false, bill: true, w: C.MONTH_DAYS[m - 1] / 4,
          h: u.slice(k * 24, k * 24 + 24).map((v, h) => [v[0] + (h >= 18 && h < 21 ? car : 0), v[1], typ[m][h]]) });
      }
    }
    const yImp = sum(days.map((d) => d.w * sum(d.h.map((x) => x[0]))));
    const yExp = sum(days.map((d) => d.w * sum(d.h.map((x) => x[1]))));
    return { days, info: { bill: true, first: null, last: null, realDays: 0, realMonths: [], missing: [],
      imp: yImp, exp: yExp, realPriceShare: 0, ev: !!b.ev, solar: !!b.solar } };
  }

  // ------------------------------------------------------------ the report

  function flat(days) {
    const out = [];
    days.forEach((d) => d.h.forEach((x) => out.push([x[0], x[1], x[2], d.w])));
    return out;
  }

  /* Your own rates (all optional except the price): {type: "fixed" | "tou" | "dynamic",
       kwh (fixed), low, high, lowFrom, lowTo (day/night: cheap hours lowFrom..lowTo),
       markup (dynamic: supplier's markup per kWh on top of market price, tax and VAT),
       feed (fixed / day-night: what you get per kWh sent back in 2027, net of any fee;
             dynamic: added to the market price per kWh sent back, so a fee is negative),
       gas (EUR per m3), fees (fixed supplier fees per month for power and gas, no grid costs)}.
     Becomes an offer with its own buy/sell per hour, so every sum below can use it. */
  function ownOffer(c, D, rows) {
    const type = c.type || "fixed";
    const fixed = rows.filter((r) => r.offer.kind === "fixed1").map((r) => r.offer).sort((a, b) => a.gas - b.gas);
    const typicalGas = fixed.length ? fixed[Math.floor(fixed.length / 2)].gas : 1.70;
    const vat = 1 + D.vat;
    const from = c.lowFrom != null ? c.lowFrom : 23, to = c.lowTo != null ? c.lowTo : 7;
    const low = (h) => (from < to ? h >= from && h < to : h >= from || h < to);
    const feed = c.feed != null && isFinite(c.feed) ? c.feed : (type === "dynamic" ? 0 : 0.01);
    let buyAt, sellAt;
    if (type === "dynamic") {
      const markup = c.markup != null && isFinite(c.markup) ? c.markup : 0.02;
      buyAt = (m) => m * vat + D.switch.tax + markup;
      sellAt = (m) => m * vat + feed;
    } else if (type === "tou") {
      buyAt = (m, h) => (low(h) ? c.low : c.high);
      sellAt = () => feed;
    } else {
      buyAt = () => c.kwh;
      sellAt = () => feed;
    }
    return { key: "own", own: true, type, supplier: "", kind: type === "dynamic" ? "dynamic" : "fixed1",
      buyAt, sellAt, gas: c.gas > 0 ? c.gas : typicalGas, gasGuessed: !(c.gas > 0),
      fees: c.fees >= 0 && c.fees !== "" && c.fees != null && isFinite(c.fees) ? +c.fees : null, bonus: 0 };
  }
  function validOwn(c) {
    if (!c || typeof c !== "object") return false;
    const t = c.type || "fixed";
    if (t === "tou") return c.low > 0 && c.high > 0;
    if (t === "dynamic") return true;
    return c.kwh > 0;
  }

  /* The contract you have now: your own rates, one of the table, or a typical fixed one. */
  function currentOffer(opts, D, rows) {
    if (validOwn(opts.current)) return ownOffer(opts.current, D, rows);
    const o = D.offers.find((x) => x.key === opts.current);
    if (o) return o;
    // Don't know: the middle fixed 1-year offer stands in.
    const fixed = rows.filter((r) => r.offer.kind === "fixed1").sort((a, b) => a.total - b.total);
    return Object.assign({}, fixed[Math.floor(fixed.length / 2)].offer, { typical: true });
  }

  const buyOf = (o, x, i, D) => (o.buyAt ? o.buyAt(x[2], i % 24) : C.offerBuy(o, x[2], D));
  const sellOf = (o, x, i, D) => (o.sellAt ? o.sellAt(x[2], i % 24) : C.offerSell(o, x[2], D));

  /* Yearly cost of the contract you have now (hours are whole days, so i % 24 is the clock hour). */
  function currentCost(o, hours, gasM3, D) {
    if (!o.own) return C.offerCost(o, hours, gasM3, D);
    let elec = 0;
    hours.forEach((x, i) => { elec += x[3] * (x[0] * buyOf(o, x, i, D) - x[1] * sellOf(o, x, i, D)); });
    const gas = gasM3 > 0 ? gasM3 * o.gas : 0;
    const fees = 12 * (o.fees != null ? o.fees : D.switch.fee_guess * (gasM3 > 0 ? 2 : 1));
    return { offer: o, elec, gas, fees, total: elec + gas + fees, firstYear: elec + gas + fees, feesGuessed: o.fees == null };
  }

  function batteryFor(year, D, o) {
    const res = D.batteries.map((b) => ({ b, saving: 0 }));
    const groups = {};
    year.days.forEach((d) => { const k = d.m + (d.real ? "r" : "t"); (groups[k] = groups[k] || []).push(d); });
    Object.values(groups).forEach((g) => {
      const usage = [], p = { buy: [], sell: [] };
      g.forEach((d) => d.h.forEach((x) => {
        usage.push([x[0], x[1]]);
        p.buy.push(C.offerBuy(o, x[2], D));
        p.sell.push(C.offerSell(o, x[2], D));
      }));
      res.forEach((r) => { r.saving += C.simulate(usage, p, r.b) * g[0].w; });
    });
    return res;
  }

  /* Habits worth money for this home, valued with the offer o you'd pick. The price-timing habits
     (cheapest hours, car at night) only count on a dynamic offer, where hours differ in price. */
  function habits(year, D, o) {
    const dyn = o;
    const out = [];
    const buy = (x, of) => C.offerBuy(of || o, x[2], D), sell = (x, of) => C.offerSell(of || o, x[2], D);
    // 1. Use spare sun: move some evening use (washing, dishes, car) into hours you send power back.
    let sunKwh = 0, sunVal = 0;
    year.days.forEach((d) => {
      const spare = sum(d.h.slice(10, 17).map((x) => x[1]));
      const eve = d.h.slice(17, 23);
      const move = Math.min(spare, 0.3 * sum(eve.map((x) => x[0])), 2);
      if (move <= 0) return;
      const vBuy = sum(eve.map((x) => buy(x))) / eve.length;
      const vSell = sum(d.h.slice(10, 17).map((x) => sell(x))) / 7;
      sunKwh += d.w * move;
      sunVal += d.w * move * Math.max(0, vBuy - vSell);
    });
    out.push({ key: "sun", value: sunVal, kwh: sunKwh });
    // 2. Cheapest hours (dynamic): move ~1.5 kWh a day from the priciest hours to the cheapest.
    let cheapVal = 0;
    year.days.forEach((d) => {
      const idx = d.h.map((x, i) => i);
      const byPrice = idx.slice().sort((a, b) => buy(d.h[b], dyn) - buy(d.h[a], dyn));
      const top = byPrice.slice(0, 3), low = byPrice.slice(-3);
      const move = Math.min(1.5, sum(top.map((i) => d.h[i][0])));
      const gap = sum(top.map((i) => buy(d.h[i], dyn))) / 3 - sum(low.map((i) => buy(d.h[i], dyn))) / 3;
      cheapVal += d.w * move * Math.max(0, gap);
    });
    out.push({ key: "cheap", value: cheapVal, offer: dyn });
    // 3. Always-on use: what the home draws at night, every night.
    const nights = year.days.filter((d) => d.real).map((d) => Math.min(...d.h.slice(1, 6).map((x) => x[0])));
    const base = median(nights);
    let avgBuy = 0, impTot = 0;
    year.days.forEach((d) => d.h.forEach((x) => { avgBuy += d.w * x[0] * buy(x); impTot += d.w * x[0]; }));
    avgBuy = impTot ? avgBuy / impTot : 0.3;
    if (base > 0.12) out.push({ key: "base", value: base / 4 * 8760 * avgBuy, watts: Math.round(base * 1000) });
    // 4. A car (or other big load): hours drawing more than 3 kWh, moved to the cheapest night hours.
    let evHours = 0, evKwh = 0, evVal = 0;
    year.days.filter((d) => d.real || d.bill).forEach((d) => {
      const night = Math.min(...d.h.slice(0, 7).map((x) => buy(x, dyn)));
      d.h.forEach((x, i) => {
        if (x[0] < 3 || i < 7) return;
        evHours += d.w; evKwh += d.w * (x[0] - 0.5);
        evVal += d.w * (x[0] - 0.5) * Math.max(0, buy(x, dyn) - night);
      });
    });
    if (evHours >= 20) out.push({ key: "car", value: evVal, kwh: evKwh, offer: dyn });
    // The car habit is the cheapest-hours habit for the biggest load: don't count both.
    if (out.some((x) => x.key === "car" && x.value >= 5)) out.splice(out.findIndex((x) => x.key === "cheap"), 1);
    return out.filter((x) => x.value >= 5).sort((a, b) => b.value - a.value).slice(0, 3);
  }

  /* Gas on its own: your gas price now against every supplier's gas price (incl. their fixed gas fee).
     extra = what taking gas from the cheapest gas supplier adds on top of the best power+gas contract
     (in the Netherlands power and gas may come from different suppliers). */
  function gasCheck(gasM3, nowPrice, best, D) {
    if (!(gasM3 > 0)) return null;
    const fee = (o) => 12 * (o.fee_g != null ? o.fee_g : D.switch.fee_guess);
    const rows = D.offers.map((o) => { const price = C.offerGas(o, D); return { offer: o, price, cost: gasM3 * price + fee(o) }; })
      .sort((a, b) => a.cost - b.cost);
    const cheap = rows[0];
    const fixed = rows.find((x) => x.offer.kind !== "dynamic" && x.offer.kind !== "variable");
    const inBest = rows.find((x) => x.offer.key === best.offer.key);
    return { m3: gasM3, nowPrice, nowCost: gasM3 * nowPrice + 12 * D.switch.fee_guess, cheap, fixed, rows,
      gain: Math.max(0, gasM3 * (nowPrice - cheap.price)),
      extra: inBest ? Math.max(0, inBest.cost - cheap.cost) : 0 };
  }

  /* Average price of a kWh bought in the heating months (October to March) on offer o: a heat pump
     mostly runs then, and without net metering every kWh it uses is bought at that price. */
  function winterPrice(year, D, o) {
    let p = 0, w = 0;
    year.days.forEach((d) => {
      if (d.m > 3 && d.m < 10) return;
      d.h.forEach((x, h) => { p += d.w * C.offerBuy(o, x[2], D); w += d.w; });
    });
    return w ? p / w : 0.3;
  }

  /* Hybrid and all-electric heat pump on your gas use, with the gas and power prices of the best
     contract for you (a heat pump only pays off against gas you'd pay a fair price for).
     heat: what heats the house now ("gas" | "hybrid" | "allelectric"). Uses the /check/ maths. */
  function heatPumps(year, D, gasM3, best, heat) {
    if (!(gasM3 > 0) || !D.costs || !D.costs.hybrid || heat === "allelectric") return [];
    const elecPrice = winterPrice(year, D, best.offer);
    const gasPrice = C.offerGas(best.offer, D);
    return C.heating({ gasM3, gasPrice, elecPrice, heatPump: heat === "hybrid" ? "hybrid" : "none" }, D, 2027)
      .map((r) => Object.assign(r, { verdict: C.verdict(r), elecPrice, gasPrice,
        yearly: r.saving - r.net / r.life }));
  }

  // The heat pump that leaves the most a year after its own cost, or null when none pays off.
  const bestHeat = (list) => list.filter((x) => C.verdict(x) !== "no" && x.saving > x.net / x.life)
    .reduce((a, b) => (!a || b.saving - b.net / b.life > a.saving - a.net / a.life ? b : a), null);
  const batteryVerdict = (x) => (!x.paysOff ? "no" : x.payback <= 0.7 * x.battery.life_years ? "yes" : "maybe");

  /* opts: {current: offer key | "unknown" | own rates (see ownOffer), gasM3, gasPrice (your gas price now,
     optional), heat ("gas" | "hybrid" | "allelectric")}. Money in EUR incl. VAT a year. */
  function report(year, D, opts) {
    opts = opts || {};
    const hours = flat(year.days);
    const gasM3 = opts.gasM3 || 0;
    const rows = D.offers.map((o) => C.offerCost(o, hours, gasM3, D)).sort((a, b) => a.total - b.total);
    const cur = currentOffer(opts, D, rows);
    const current = currentCost(cur, hours, gasM3, D);
    // Your own gas price now (if given) beats a guess: own rates without gas, a table offer, or "don't know".
    if (gasM3 > 0 && opts.gasPrice > 0 && !(cur.own && !cur.gasGuessed)) {
      current.gas = gasM3 * opts.gasPrice;
      current.total = current.elec + current.gas + current.fees;
      current.firstYear = current.total;
      if (cur.own) cur.gasGuessed = false;
    }
    const gasNow = gasM3 > 0 ? current.gas / gasM3 : 0;
    const best = rows[0];
    const bestFixed = rows.find((r) => r.offer.kind !== "dynamic");
    const bestDyn = rows.find((r) => r.offer.kind === "dynamic");
    // End of net metering, with your contract: what the solar you send back was worth before
    // (offset against what you buy, up to what you buy) against what it earns in 2027.
    let lost = 0, impT = 0, expT = 0;
    hours.forEach((x, i) => {
      impT += x[3] * x[0]; expT += x[3] * x[1];
      lost += x[3] * x[1] * (buyOf(cur, x, i, D) - sellOf(cur, x, i, D));
    });
    lost *= expT > 0 ? Math.min(1, impT / expT) : 0;
    // Battery: on the cheapest fixed and the cheapest dynamic offer, against the best without battery.
    const options = [];
    [bestFixed, bestDyn].filter(Boolean).forEach((r) => {
      batteryFor(year, D, r.offer).forEach((x) => {
        const gain = best.total - (r.total - x.saving);
        const payback = gain > 0 ? x.b.price / gain : null;
        options.push({ battery: x.b, offer: r.offer, saving: x.saving, gain, payback,
          paysOff: payback != null && payback <= x.b.life_years,
          yearly: gain - x.b.price / x.b.life_years });
      });
    });
    const good = options.filter((x) => x.paysOff);
    const bat = {
      options,
      best: good.length ? good.reduce((a, b) => (b.payback < a.payback ? b : a)) : options.reduce((a, b) => (b.gain > a.gain ? b : a)),
    };
    // Pays back well within its life = yes; only just (last 30% of its life) = maybe.
    bat.verdict = batteryVerdict(bat.best);
    const hab = habits(year, D, best.offer);
    const switchGain = Math.max(0, current.total - best.total);
    const batteryGain = bat.verdict !== "no" ? Math.max(0, bat.best.yearly) : 0;
    const habitsGain = sum(hab.map((x) => x.value));
    const gas = gasCheck(gasM3, gasNow, best, D);
    const gasGain = gas && gas.extra >= 10 ? gas.extra : 0;
    const heat = heatPumps(year, D, gasM3, best, opts.heat);
    const heatBest = bestHeat(heat);
    const heatGain = heatBest ? heatBest.yearly : 0;     // one heat pump, never both
    const total = switchGain + gasGain + batteryGain + habitsGain + heatGain;
    // What one contract saves on its own (gas not taken elsewhere), by what you have to accept for it:
    // a price that changes every hour, or a fixed one.
    const saves = (x) => (x ? { offer: x.offer, total: x.total, gain: Math.max(0, current.total - x.total) } : null);
    const choice = { dynamic: saves(bestDyn), fixed: saves(rows.find((r) => /^fixed/.test(r.offer.kind))) };
    return {
      info: year.info, rows, choice, current, currentOffer: cur, best, bestFixed, bestDyn, lost,
      battery: bat, habits: hab, switchGain, batteryGain, habitsGain, total,
      gas, gasGain, heat, heatBest, heatGain, heatNow: opts.heat || "gas",
      refund: total < 50, gasM3,
    };
  }

  // ------------------------------------------------------------ the whole home (/check/, /plus/)

  /* The answers of /check/ and /plus/ -> the contract you have now, as report() wants it ("unknown" without a price).
     c: {type: "fixed" | "dayNight" | "dynamic" | "unknown", fixedPrice, lowPrice, highPrice, lowFrom, lowTo,
     markup (excl. VAT), exportPrice, gas, fees}; null = not filled in. */
  function ownContract(c, D) {
    const o = { type: { fixed: "fixed", dayNight: "tou", dynamic: "dynamic" }[c.type], gas: c.gas, fees: c.fees };
    if (c.type === "dynamic") { if (c.markup != null) o.markup = c.markup * (1 + D.vat); }
    else if (c.exportPrice != null) o.feed = c.exportPrice;
    if (c.type === "fixed") o.kwh = c.fixedPrice;
    if (c.type === "dayNight") { o.low = c.lowPrice; o.high = c.highPrice; o.lowFrom = c.lowFrom; o.lowTo = c.lowTo; }
    return o.type && validOwn(o) ? o : "unknown";
  }

  /* Everything /check/ answers: contract, battery and heat pumps exactly as in the 2027 report, plus insulation,
     panels and the car. inp is the calc.js input; contract as in ownContract. */
  function home(inp, D, today) {
    const exp = inp.exportKwh > 0 ? inp.exportKwh : 0, c = inp.contract;
    const year = billYear({ imp: inp.importKwh, exp, solar: exp > 0, ev: inp.evKm > 0 }, D);
    const r = report(year, D, { current: ownContract(c, D), gasM3: inp.gasM3 || 0, gasPrice: c.gas || 0,
      heat: !inp.heatPump || inp.heatPump === "none" ? "gas" : inp.heatPump });
    // Panels and the car are valued on your own contract; without its price, on the same typical one as the report.
    const cur = r.currentOffer;
    const own = cur.own ? Object.assign({}, c, { exportPrice: c.exportPrice != null ? c.exportPrice : 0.01, markup: c.markup != null ? c.markup : 0.02 / (1 + D.vat) })
      : { type: "fixed", fixedPrice: cur.kwh, exportPrice: cur.feed };
    const out = C.check(Object.assign({}, inp, { contract: own, gasPrice: C.offerGas(r.best.offer, D),
      elecPrice: r.heat.length ? r.heat[0].elecPrice : winterPrice(year, D, r.best.offer) }), D, today);
    out.report = r;
    out.heatBest = bestHeat(out.heating);
    out.battery = null;
    if (exp > 0) {
      const row = (x) => C.result("battery", x.battery.price, 0, x.gain, x.battery.life_years, { battery: x.battery, offer: x.offer, verdict: batteryVerdict(x) });
      const rows = D.batteries.map((b) => row(r.battery.options.filter((x) => x.battery.key === b.key).reduce((a, x) => (x.gain > a.gain ? x : a))));
      out.battery = { rows, best: row(r.battery.best), netMeteringLoss: r.lost };
    }
    const all = out.heating.concat(out.insulation, [out.solar], out.battery ? [out.battery.best] : []).filter((x) => C.verdict(x) !== "no");
    out.best = all.length ? all.reduce((a, b) => (b.payback < a.payback ? b : a)) : null;
    return out;
  }

  // ------------------------------------------------------------ a sample year (for "try an example")

  /* A made-up home (about 3,300 kWh bought, 4 kWp of solar, an electric car twice a week) as a
     HomeWizard-style CSV: meter readings every 15 minutes for the last full year. */
  /* Gas hours (m³) -> {m3 a year, days of data, estimated}. Less than ~11 months is scaled up with a typical
     Dutch heating year (share per month), so half a year of summer and autumn still gives a fair yearly figure. */
  const GAS_SHARE = [0.17, 0.15, 0.13, 0.08, 0.04, 0.025, 0.02, 0.02, 0.03, 0.07, 0.12, 0.155];
  function gasYear(hours) {
    const keys = Array.from(hours.keys()).sort((a, b) => a - b);
    if (!keys.length) throw new ReportError("empty");
    const last = keys[keys.length - 1], from = last - 365 * 24 + 1;
    let m3 = 0, share = 0;
    const seen = new Set();
    keys.forEach((k) => {
      if (k < from) return;
      m3 += hours.get(k)[0];
      seen.add(Math.floor(k / 24));
    });
    const tot = GAS_SHARE.reduce((a, b) => a + b, 0);
    seen.forEach((day) => {
      const d = new Date(day * 24 * H), dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      share += GAS_SHARE[d.getUTCMonth()] / tot / dim;
    });
    const days = seen.size;
    if (days < 28) throw new ReportError("short", { days });
    const estimated = days < 335;
    return { m3: Math.round(estimated ? m3 / Math.max(share, 0.05) : m3), days, estimated };
  }

  function sampleCsv(endYear) {
    const y = endYear || 2026;
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const [useDay, sol] = [8.2, 3900];
    let imp = 12345.678, exp = 6789.012;
    const lines = ["time,Import T1 kWh,Import T2 kWh,Export T1 kWh,Export T2 kWh"];
    const pad = (n) => String(n).padStart(2, "0");
    const start = Date.UTC(y - 1, 11, 1), end = Date.UTC(y, 10, 30, 23, 45);
    let dayRows = null;
    for (let t = start; t <= end; t += 15 * 60000) {
      const dt = new Date(t), m = dt.getUTCMonth() + 1, h = dt.getUTCHours(), q = dt.getUTCMinutes() / 15;
      if (h === 0 && q === 0) {
        const sunny = rnd() < 0.45 ? 0 : 1;
        dayRows = C.typicalMonth(m, useDay * (0.85 + rnd() * 0.3), sol).slice(sunny * 24, sunny * 24 + 24);
        const car = dt.getUTCDay() === 2 || dt.getUTCDay() === 5;
        if (car) dayRows = dayRows.map((v, i) => (i >= 18 && i < 21 ? [v[0] + 3.5, v[1]] : v));
      }
      const v = dayRows[h];
      lines.push(`${dt.getUTCFullYear()}-${pad(m)}-${pad(dt.getUTCDate())} ${pad(h)}:${pad(q * 15)},` +
        `${(imp * 0.4).toFixed(3)},${(imp * 0.6).toFixed(3)},${(exp * 0.4).toFixed(3)},${(exp * 0.6).toFixed(3)}`);
      imp += v[0] / 4; exp += v[1] / 4;
    }
    return lines.join("\n");
  }

  // ------------------------------------------------------------ the Plus year summary

  /* What "Add Plus alerts" sends: per month an average sunny day and an average grey day (24 hours of
     kWh in and out, rounded), how many days each stands for, plus gas and your contract. No dates, no
     single days, no meter readings: about 6 KB. extra: {house_m2, insulated: ["roof", ...], contract: {kind, end, bill}}. */
  function summary(year, opts, extra) {
    opts = opts || {}; extra = extra || {};
    const r3 = (x) => Math.round(x * 1000) / 1000;
    const days = [];
    for (let m = 1; m <= 12; m++) {
      const ds = year.days.filter((d) => d.m === m).map((d) => ({ d, exp: sum(d.h.map((x) => x[1])) })).sort((a, b) => b.exp - a.exp);
      if (!ds.length) continue;
      const half = ds.length >= 2 ? Math.ceil(ds.length / 2) : 1;
      [ds.slice(0, half), ds.slice(half)].filter((g) => g.length).forEach((g) => {
        const w = sum(g.map((x) => x.d.w));
        const avg = (k) => Array.from({ length: 24 }, (_, h) => r3(sum(g.map((x) => x.d.w * x.d.h[h][k])) / w));
        days.push({ m, w: Math.round(w * 100) / 100, imp: avg(0), exp: avg(1) });
      });
    }
    let current = opts.current || "unknown";
    if (current && typeof current === "object") {
      const keep = {};
      ["type", "kwh", "high", "low", "lowFrom", "lowTo", "markup", "feed", "gas", "fees"].forEach((k) => {
        if (k === "type") keep.type = current.type || "fixed";
        else if (current[k] != null && isFinite(current[k])) keep[k] = +current[k];
      });
      current = keep;
    } else current = String(current).replace(/[^a-z0-9_]/g, "").slice(0, 40) || "unknown";
    const out = { v: 1, days, gasM3: Math.max(0, Math.round(+opts.gasM3 || 0)), current };
    if (extra.house_m2 > 0) out.house_m2 = Math.min(2000, Math.max(10, Math.round(+extra.house_m2)));
    if (Array.isArray(extra.insulated) && extra.insulated.length) out.insulated = extra.insulated.filter((x) => ["roof", "wall", "floor", "glass"].includes(x));
    // The contract's end date and the bill's date (from /contract/ or the report's own-rates box), for the
    // Plus heads-ups before the end date and the yearly re-check (plus_cloud.py contract_alerts).
    const c = extra.contract, day = (d) => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d);
    if (c && (day(c.end) || day(c.bill))) {
      out.contract = { kind: ["fixed", "tou", "variable", "dynamic"].includes(c.kind) ? c.kind : "unknown" };
      if (day(c.end)) out.contract.end = c.end;
      if (day(c.bill)) out.contract.bill = c.bill;
    }
    return out;
  }

  const api = { gasYear, summary, billYear, parse, parseTime, buildYear, report, home, validOwn, sampleCsv, priceLookup, localToUtc, utcToLocal, ReportError };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZTReport = api;
})(this);
