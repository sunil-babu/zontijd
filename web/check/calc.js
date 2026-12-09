/* ZonTijd "Loont het?" sums for the website. Pure functions, no page code, so the same file runs
   in the browser and in the tests (node). The rules are ports of loonhet.py (heat pumps,
   insulation, extra solar) and the template's battery.py / contract.py (typical year fitted to the
   yearly bill, battery replay, dynamic vs fixed). All money is EUR incl. VAT unless noted.
   D is the data from data.json (written by web/check_data.py from the Python tables). */
(function (root) {
  "use strict";

  const MONTH_SHARE = [0.030, 0.045, 0.080, 0.115, 0.135, 0.135, 0.135, 0.115, 0.090, 0.060, 0.035, 0.025];
  const USE_SHAPE = [2.6, 2.3, 2.2, 2.1, 2.1, 2.4, 3.4, 4.6, 4.6, 4.0, 3.8, 3.8,
                     4.0, 3.8, 3.7, 3.9, 4.6, 6.0, 7.2, 6.8, 6.0, 5.2, 4.2, 3.2];
  const USE_MONTH = [1.20, 1.12, 1.04, 0.96, 0.90, 0.86, 0.86, 0.88, 0.94, 1.02, 1.10, 1.18];
  const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  // How much outside wall and roof a home has compared with the corner house loonhet.py is based on.
  const HOUSE_SHAPE = {
    detached: { roof: 1.15, wall: 1.5, floor: 1.15, glass: 1.1 },
    semi: { roof: 1.05, wall: 1.2, floor: 1.05, glass: 1.05 },
    corner: { roof: 1, wall: 1, floor: 1, glass: 1 },
    terraced: { roof: 1, wall: 0.55, floor: 1, glass: 0.9 },
    flat: { roof: 0, wall: 0.45, floor: 0, glass: 0.8 },
  };

  const sum = (a) => a.reduce((s, x) => s + x, 0);

  // ------------------------------------------------------------ prices

  /* A tariff turns a day-ahead market price (EUR/kWh excl. VAT) into what you pay per kWh bought
     and what you get per kWh sent back, under 2027 rules (no net metering). */
  function tariff(c, D) {
    const vat = 1 + D.vat;
    const markup = c.markup != null ? c.markup : 0.016;
    const tax = c.energyTax != null ? c.energyTax : D.energy_tax;
    const fee = c.feedInFee != null ? c.feedInFee : 0;
    const exportPrice = c.exportPrice != null ? c.exportPrice : 0.03;
    if (c.type === "fixed") {
      return { buy: () => c.fixedPrice, sell: () => exportPrice, dynamic: false };
    }
    if (c.type === "dayNight") {
      const from = c.lowFrom, to = c.lowTo;
      const low = (h) => (from < to ? h >= from && h < to : h >= from || h < to);
      return { buy: (m, h) => (low(h) ? c.lowPrice : c.highPrice), sell: () => exportPrice, dynamic: false };
    }
    return {
      buy: (m) => (m + markup + tax) * vat,
      sell: (m) => (m - fee) * vat,
      dynamic: true,
    };
  }

  /* Typical Dutch day-ahead prices by hour: cheap at night and, more so in summer, at midday. */
  function typicalMarket(month, factor) {
    const f = factor || 1;
    const night = 0.08, eve = 0.13, mid = month >= 4 && month <= 9 ? 0.02 : 0.07;
    const out = [];
    for (let d = 0; d < 4; d++) {
      for (let h = 0; h < 24; h++) {
        const p = h < 6 ? night : h >= 11 && h < 16 ? mid : h >= 17 && h < 22 ? eve : (night + eve) / 2;
        out.push(p * f);
      }
    }
    return out;
  }

  function monthPrices(month, t, factor) {
    const market = typicalMarket(month, factor);
    return {
      buy: market.map((m, i) => t.buy(m, i % 24)),
      sell: market.map((m, i) => t.sell(m, i % 24)),
    };
  }

  // ------------------------------------------------------------ a typical year from the yearly bill

  function hourShape(month) {
    const daylen = 12 + 4.3 * Math.sin((2 * Math.PI * (month - 3.7)) / 12);
    const noon = month >= 4 && month <= 10 ? 13.6 : 12.6;
    const rise = noon - daylen / 2, set = noon + daylen / 2;
    const w = [];
    for (let h = 0; h < 24; h++) {
      const x = h + 0.5;
      w.push(rise < x && x < set ? Math.max(0, Math.sin((Math.PI * (x - rise)) / (set - rise))) : 0);
    }
    const s = sum(w);
    return w.map((x) => x / s);
  }

  /* Four days (sunny, grey, sunny, grey) of hourly [bought, sent back] kWh for a month. */
  function typicalMonth(month, useDay, solarYear, useShape) {
    const sDay = (solarYear * MONTH_SHARE[month - 1]) / 30.4;
    const base = useShape || USE_SHAPE;
    const tot = sum(base);
    const shape = hourShape(month);
    const out = [];
    [1.6, 0.4, 1.6, 0.4].forEach((factor) => {
      for (let h = 0; h < 24; h++) {
        const net = useDay * USE_MONTH[month - 1] * (base[h] / tot) - sDay * factor * shape[h];
        out.push([Math.max(0, net), Math.max(0, -net)]);
      }
    });
    return out;
  }

  function yearTotals(useDay, solarYear) {
    let imp = 0, exp = 0;
    for (let m = 1; m <= 12; m++) {
      const u = typicalMonth(m, useDay, solarYear);
      imp += (sum(u.map((v) => v[0])) * MONTH_DAYS[m - 1]) / 4;
      exp += (sum(u.map((v) => v[1])) * MONTH_DAYS[m - 1]) / 4;
    }
    return [imp, exp];
  }

  /* Daily use and yearly solar so the typical year matches the bill's import and export. */
  function fitYear(importKwh, exportKwh, solarGuess) {
    if (!(exportKwh > 0)) return [importKwh / 365, 0];
    let useDay = (importKwh + Math.max(solarGuess - exportKwh, 0)) / 365;
    let solar = Math.max(solarGuess, exportKwh * 1.2);
    for (let i = 0; i < 30; i++) {
      const [imp, exp] = yearTotals(useDay, solar);
      if (exp > 0) solar *= Math.pow(exportKwh / exp, 0.7);
      if (imp > 0) useDay *= Math.pow(importKwh / imp, 0.7);
    }
    return [useDay, solar];
  }

  function shiftedShape(share) {
    const s = USE_SHAPE.slice();
    let moved = 0;
    for (let h = 17; h < 22; h++) { moved += s[h] * share; s[h] *= 1 - share; }
    for (let h = 11; h < 15; h++) s[h] += moved / 4;
    return s;
  }

  function yearCost(useDay, solar, t, shape, factor) {
    let total = 0;
    for (let m = 1; m <= 12; m++) {
      const u = typicalMonth(m, useDay, solar, shape);
      const p = monthPrices(m, t, factor);
      let c = 0;
      u.forEach((v, i) => { c += v[0] * p.buy[i] - v[1] * p.sell[i]; });
      total += (c * MONTH_DAYS[m - 1]) / 4;
    }
    return total;
  }

  // ------------------------------------------------------------ battery

  function planGridCharging(dayBuy, b) {
    const nDis = Math.max(1, Math.ceil(b.kwh / (b.discharge_w / 1000)));
    const sorted = dayBuy.slice().sort((x, y) => y - x);
    const peak = sum(sorted.slice(0, nDis)) / nDis;
    const nCh = Math.max(1, Math.ceil(b.kwh / (b.charge_w / 1000)));
    const idx = dayBuy.map((p, i) => i).sort((x, y) => dayBuy[x] - dayBuy[y]).slice(0, nCh);
    return new Set(idx.filter((i) => b.eff * peak - dayBuy[i] > 0.01));
  }

  /* Replay four typical days with battery b; returns the money saved over those days. */
  function simulate(usage, p, b) {
    const eIn = Math.sqrt(b.eff), eOut = eIn;
    const ch = b.charge_w / 1000, dis = b.discharge_w / 1000;
    let soc = 0, without = 0, withB = 0;
    for (let d = 0; d < usage.length / 24; d++) {
      const hs = [];
      for (let h = 0; h < 24; h++) hs.push(d * 24 + h);
      const grid = planGridCharging(hs.map((i) => p.buy[i]), b);
      const after = {};
      let acc = 0;
      for (let k = hs.length - 1; k >= 0; k--) { after[hs[k]] = acc; acc += usage[hs[k]][1]; }
      hs.forEach((i, h) => {
        const imp0 = usage[i][0], exp0 = usage[i][1];
        let imp = imp0, exp = exp0;
        const c = Math.min(exp, ch, (b.kwh - soc) / eIn);   // store solar instead of sending it back
        soc += c * eIn;
        exp -= c;
        if (grid.has(h)) {
          const room = Math.max(0, b.kwh - soc - after[i] * eIn);   // leave room for later sun
          const g = Math.min(ch - c, room / eIn);
          if (g > 0) { soc += g * eIn; imp += g; }
        } else {
          const take = Math.min(imp, dis, soc * eOut);              // cover what the house draws
          soc -= take / eOut;
          imp -= take;
        }
        without += imp0 * p.buy[i] - exp0 * p.sell[i];
        withB += imp * p.buy[i] - exp * p.sell[i];
      });
      withB += (b.standby_w / 1000) * 24 * (sum(hs.map((i) => p.buy[i])) / 24);
    }
    return without - withB;
  }

  // ------------------------------------------------------------ subsidies (ISDE)

  function rates(D, year, overrides) {
    const years = Object.keys(D.subsidies).map(Number);
    const known = years.filter((y) => y <= year);
    const r = Object.assign({}, D.subsidies[String(known.length ? Math.max(...known) : Math.min(...years))]);
    return Object.assign(r, overrides || {});
  }

  function heatPumpSubsidy(D, kw, year, label, smart) {
    const r = rates(D, year);
    const a = r.hp_base + kw * r.hp_per_kw + (label ? r.hp_label : 0) + (smart ? r.hp_smart : 0);
    return Math.max(r.hp_min, a);
  }

  function insulationSubsidy(D, m, area, year, doubled) {
    if (area < D.min_area[m]) return 0;
    return area * rates(D, year)[m] * (doubled ? 2 : 1);
  }

  // ------------------------------------------------------------ the check

  function result(key, cost, subsidy, saving, life, extra) {
    const net = Math.max(0, cost - subsidy);
    const payback = saving > 0 ? net / saving : null;
    const paybackNoSub = saving > 0 ? cost / saving : null;
    return Object.assign({
      key, cost, subsidy, net, saving, life, payback, paybackNoSub,
      paysOff: payback != null && payback <= life,
    }, extra || {});
  }

  function verdict(r) {
    if (!r || !r.paysOff) return "no";
    return r.payback <= 10 ? "yes" : "maybe";
  }

  /* What a kWh for a heat pump costs: mostly winter, mostly from the grid. */
  function heatPumpPower(inp, D) {
    if (inp.elecPrice) return inp.elecPrice;
    const c = inp.contract;
    if (c.type === "fixed") return c.fixedPrice;
    if (c.type === "dayNight") return (c.lowPrice * 8 + c.highPrice * 16) / 24;
    return tariff(c, D).buy(0.11);
  }

  function heating(inp, D, year) {
    const out = [];
    if (!(inp.gasM3 > 0) || inp.heatPump === "allelectric") return out;
    const ep = heatPumpPower(inp, D), gp = inp.gasPrice;
    const heatGas = Math.max(0, inp.gasM3 - D.hot_water_m3);
    const cost = (k) => (inp.costs && inp.costs[k]) || D.costs[k];
    if (inp.heatPump !== "hybrid") {
      const kw = 4, saved = heatGas * 0.6, kwh = (saved * D.heat_per_m3) / 3.8;
      out.push(result("hybrid", cost("hybrid"), heatPumpSubsidy(D, kw, year), saved * gp - kwh * ep, D.life.hybrid, { kw }));
    }
    const kw = 6;
    const kwh = (heatGas * D.heat_per_m3) / 3.4 + (D.hot_water_m3 * 0.8 * D.heat_per_m3) / 2.5;
    out.push(result("allelectric", cost("allelectric"), heatPumpSubsidy(D, kw, year),
      inp.gasM3 * gp - kwh * ep, D.life.allelectric, { kw }));
    return out;
  }

  function insulation(inp, D, year) {
    if (!(inp.gasM3 > 0)) return [];
    const shape = HOUSE_SHAPE[inp.houseType] || HOUSE_SHAPE.corner;
    const todo = ["roof", "wall", "floor", "glass"].filter((m) => !inp.insulated.includes(m) && shape[m] > 0);
    const heatGas = Math.max(0, inp.gasM3 - D.hot_water_m3);
    const scale = inp.houseM2 / D.ref_m2;
    const doubled = todo.length >= 2;
    return todo.map((m) => {
      const area = inp.houseM2 * D.area_per_m2[m] * shape[m];
      const cost = (inp.costs && inp.costs[m]) || D.costs[m] * scale * shape[m];
      return result(m, cost, insulationSubsidy(D, m, area, year, doubled),
        heatGas * D.gas_share[m] * shape[m] * inp.gasPrice, D.life[m], { area, doubled });
    });
  }

  function solar(inp, D) {
    const t = tariff(inp.contract, D);
    const midday = 0.04;
    const value = (kwp, self) => kwp * 875 * (self * t.buy(midday, 13) + (1 - self) * t.sell(midday, 13));
    if (inp.solarKwp > 0) {
      const kwp = 1.6;
      return result("solarExtra", kwp * D.costs.solar_per_kwp, 0, value(kwp, 0.25), D.life.solar, { kwp });
    }
    const kwp = inp.newSolarKwp || 4;
    const perKwp = (inp.costs && inp.costs.solar_new_per_kwp) || D.costs.solar_new_per_kwp || 1300;
    return result("solarNew", kwp * perKwp, 0, value(kwp, 0.3), D.life.solar, { kwp });
  }

  function battery(inp, D, year) {
    const imp = inp.importKwh, exp = inp.exportKwh;
    if (!(imp > 0) || !(exp > 0)) return null;
    const guess = inp.solarKwp > 0 ? inp.solarKwp * 875 : exp * 1.6;
    const [useDay, sol] = fitYear(imp, exp, guess);
    const t = tariff(inp.contract, D);
    const res = D.batteries.map((b) => ({ b, saving: 0 }));
    let loss = 0;
    for (let m = 1; m <= 12; m++) {
      const u = typicalMonth(m, useDay, sol);
      const p = monthPrices(m, t);
      const scale = MONTH_DAYS[m - 1] / 4;
      u.forEach((v, i) => { loss += v[1] * (p.buy[i] - p.sell[i]) * scale; });
      res.forEach((r) => { r.saving += simulate(u, p, r.b) * scale; });
    }
    const rows = res.map((r) => result("battery", r.b.price, 0, r.saving, r.b.life_years, { battery: r.b }));
    const ok = rows.filter((r) => r.paysOff);
    const best = ok.length ? ok.reduce((a, b) => (b.payback < a.payback ? b : a))
      : rows.reduce((a, b) => (b.saving > a.saving ? b : a));
    return { rows, best, netMeteringLoss: loss };
  }

  function contract(inp, D) {
    if (!(inp.importKwh > 0)) return null;
    const exp = inp.exportKwh || 0;
    const guess = inp.solarKwp > 0 ? inp.solarKwp * 875 : exp * 1.6;
    const [useDay, sol] = fitYear(inp.importKwh, exp, guess);
    const dynC = { type: "dynamic", markup: inp.contract.markup, feedInFee: inp.contract.feedInFee };
    const dyn = tariff(dynC, D);
    const out = {
      current: inp.contract.type,
      dyn: yearCost(useDay, sol, dyn),
      dynHigh: yearCost(useDay, sol, dyn, null, 1.5),
      dynTips: yearCost(useDay, sol, dyn, shiftedShape(0.25)),
    };
    if (inp.contract.type === "dynamic") {
      out.fixedPrice = 0.26;
      out.reference = yearCost(useDay, sol, tariff({ type: "fixed", fixedPrice: 0.26, exportPrice: inp.contract.exportPrice }, D));
    } else {
      out.reference = yearCost(useDay, sol, tariff(inp.contract, D));
    }
    out.gain = out.reference - out.dynTips;
    return out;
  }

  // ------------------------------------------------------------ switch supplier? (port of overstap.py)

  function offerBuy(o, m, D) {
    return o.kind !== "dynamic" ? o.kwh : m * (1 + D.vat) + D.switch.tax + o.kwh;
  }
  function offerSell(o, m, D) {
    if (o.kind !== "dynamic") return o.feed;
    const x = m * (1 + D.vat);
    return x * (x > 0 ? 1 + o.feed_pct : 1) + o.feed;
  }
  function offerGas(o, D) {
    if (o.kind !== "dynamic") return o.gas;
    return D.switch.gas_base + (o.gas != null ? o.gas : D.switch.gas_markup_guess);
  }

  /* Yearly cost of one offer. hours: [bought kWh, sent back kWh, market €/kWh excl. VAT, weight]. */
  function offerCost(o, hours, gasM3, D) {
    let elec = 0;
    hours.forEach((h) => { elec += h[3] * (h[0] * offerBuy(o, h[2], D) - h[1] * offerSell(o, h[2], D)); });
    const g = gasM3 > 0;
    const fe = o.fee_e != null ? o.fee_e : D.switch.fee_guess;
    const fg = g ? (o.fee_g != null ? o.fee_g : D.switch.fee_guess) : 0;
    const gas = g ? gasM3 * offerGas(o, D) : 0;
    const fees = 12 * (fe + fg);
    return { offer: o, elec, gas, fees, total: elec + gas + fees, firstYear: elec + gas + fees - o.bonus };
  }

  /* A typical year fitted to the bill, priced with every supplier's offer and with your own
     contract (its fixed fees guessed at fee_guess a month per product). */
  function switchCheck(inp, D) {
    if (!(inp.importKwh > 0) || !D.offers) return null;
    const exp = inp.exportKwh || 0;
    const guess = inp.solarKwp > 0 ? inp.solarKwp * 875 : exp * 1.6;
    const [useDay, sol] = fitYear(inp.importKwh, exp, guess);
    const hours = [];
    for (let m = 1; m <= 12; m++) {
      const u = typicalMonth(m, useDay, sol);
      const raw = typicalMarket(m);
      const k = D.switch.market_avg / (sum(raw) / raw.length);
      u.forEach((v, i) => hours.push([v[0], v[1], raw[i] * k, MONTH_DAYS[m - 1] / 4]));
    }
    const gasM3 = inp.gasM3 || 0;
    const rows = D.offers.map((o) => offerCost(o, hours, gasM3, D)).sort((a, b) => a.total - b.total);
    const t = tariff(inp.contract, D);
    let elec = 0;
    hours.forEach((h, i) => { const hr = i % 24; elec += h[3] * (h[0] * t.buy(h[2], hr) - h[1] * t.sell(h[2], hr)); });
    const fees = 12 * D.switch.fee_guess * (gasM3 > 0 ? 2 : 1);
    const gas = gasM3 * (inp.gasPrice || 0);
    const current = { elec, gas, fees, total: elec + gas + fees };
    return { rows, current, gain: current.total - rows[0].total, hours };
  }

  /* Rough yearly saving from charging the car at the cheapest (or sunniest) hours. */
  function ev(inp, D) {
    if (!(inp.evKm > 0)) return null;
    const kwh = inp.evKm * 0.18;
    const c = inp.contract;
    let spread;
    if (c.type === "dynamic") spread = 0.10;
    else if (c.type === "dayNight") spread = Math.max(0, c.highPrice - c.lowPrice) * 0.7;
    else spread = inp.solarKwp > 0 ? Math.max(0, c.fixedPrice - (c.exportPrice != null ? c.exportPrice : 0.03)) * 0.25 : 0;
    return { kwh, saving: kwh * spread };
  }

  function check(inp, D, today) {
    const now = today || new Date();
    const buyBy = new Date(D.old_rate_buy_by + "T23:59:59");
    const year = now > buyBy ? now.getFullYear() : 2026;
    const out = {
      year,
      heating: heating(inp, D, year),
      insulation: insulation(inp, D, year),
      solar: solar(inp, D),
      battery: battery(inp, D, year),
      contract: contract(inp, D),
      switch: switchCheck(inp, D),
      ev: ev(inp, D),
    };
    if (now <= buyBy && out.heating.length) {
      const kw = out.heating[0].kw;
      const r26 = rates(D, 2026).hp_per_kw, r27 = rates(D, 2027).hp_per_kw;
      out.deadline = { kw, perOld: r26, perNew: r27, diff: (r26 - r27) * kw };
    }
    const all = out.heating.concat(out.insulation, [out.solar], out.battery ? [out.battery.best] : [])
      .filter((r) => r && r.paysOff);
    out.best = all.length ? all.reduce((a, b) => (b.payback < a.payback ? b : a)) : null;
    return out;
  }


  // ------------------------------------------------------------ money per month (Free tips vs Plus)

  /* Typical runs: energy per run, how long, and when people usually start them without tips. */
  const APPLIANCES = {
    washer: { kwh: 1.0, hours: 2, usual: [18, 19, 20], starts: [0, 24] },
    dryer: { kwh: 2.5, hours: 2, usual: [19, 20, 21], starts: [6, 22] },
    dish: { kwh: 1.1, hours: 3, usual: [19, 20, 21], starts: [0, 24] },
  };
  /* How often the saving actually happens when you act on the daily message yourself. An
     assumption, shown on the page. */
  const FOLLOW = {
    free: { washer: 0.4, dryer: 0.4, dish: 0.4, ev: 0.4 },
  };
  const PLUS_FEE = 2.99;   // planned ZonTijd Plus price a month
  const PLUS_YEAR = 29;    // or a year

  /* Saving per kWh for one appliance in one typical month: the usual start time against the best
     window. Running on spare solar costs what you would have been paid for sending it back. */
  function runGain(a, u, p) {
    const kw = a.kwh / a.hours;
    const eff = u.map((v, i) => p.buy[i] - Math.min(1, v[1] / kw) * (p.buy[i] - p.sell[i]));
    const days = u.length / 24;
    const at = (d, h) => eff[(d * 24 + h) % u.length];
    let usual = 0;
    for (let d = 0; d < days; d++) a.usual.forEach((h) => { usual += at(d, h); });
    usual /= days * a.usual.length;
    let best = Infinity;
    for (let s = a.starts[0]; s < a.starts[1]; s++) {
      let c = 0;
      for (let d = 0; d < days; d++) for (let k = 0; k < a.hours; k++) c += at(d, s + k);
      best = Math.min(best, c / (days * a.hours));
    }
    return Math.max(0, usual - best);
  }

  /* Car: plugged in on arrival (18:00) and charged straight away, or at the cheapest hours before 07:00. */
  function evGain(kwhSession, p) {
    const hours = Math.max(1, Math.ceil(kwhSession / 7.4));
    const days = p.buy.length / 24;
    const at = (d, h) => p.buy[(d * 24 + h) % p.buy.length];
    let usual = 0, best = 0;
    for (let d = 0; d < days; d++) {
      for (let k = 0; k < hours; k++) usual += at(d, 18 + k);
      const night = [];
      for (let h = 18; h < 31; h++) night.push(at(d, h));
      night.sort((x, y) => x - y);
      best += sum(night.slice(0, hours));
    }
    return Math.max(0, (usual - best) / (days * hours));
  }

  /* Estimated money saved each month by timing (free tips), for a typical year under 2027 rules
     (no net metering). inp: contract, importKwh, exportKwh, solarKwp, evKm, and runs per week
     (washer, dryer, dish). free = acting on 4 in 10 tips; possible = acting on every tip. */
  function monthly(inp, D) {
    const t = tariff(inp.contract, D);
    const imp = inp.importKwh > 0 ? inp.importKwh : 2800;
    let exp = inp.exportKwh || 0;
    if (!exp && inp.solarKwp > 0) exp = inp.solarKwp * 875 * 0.65;
    const guess = inp.solarKwp > 0 ? inp.solarKwp * 875 : exp * 1.6;
    const [useDay, sol] = exp > 0 ? fitYear(imp, exp, guess) : [imp / 365, 0];
    const evKwh = (inp.evKm || 0) * 0.18;
    const runs = { washer: inp.washer || 0, dryer: inp.dryer || 0, dish: inp.dish || 0 };
    const months = [];
    for (let m = 1; m <= 12; m++) {
      const u = typicalMonth(m, useDay, sol);
      const p = monthPrices(m, t);
      const weeks = MONTH_DAYS[m - 1] / 7;
      const parts = {};
      Object.keys(APPLIANCES).forEach((k) => {
        parts[k] = runs[k] * weeks * APPLIANCES[k].kwh * runGain(APPLIANCES[k], u, p);
      });
      parts.ev = evKwh > 0 ? (evKwh * MONTH_DAYS[m - 1] / 365) * evGain(Math.min(40, evKwh / 120), p) : 0;
      const f = FOLLOW.free;
      const free = parts.washer * f.washer + parts.dryer * f.dryer + parts.dish * f.dish + parts.ev * f.ev;
      months.push({ month: m, parts, possible: sum(Object.values(parts)), free });
    }
    const year = (k) => sum(months.map((x) => x[k]));
    return { months, fee: PLUS_FEE, free: year("free"), possible: year("possible") };
  }

  /* What the Plus alerts could be worth to you in a year, set against PLUS_YEAR. Only the
     contract alert has a number we can estimate from the bill: the cheapest offer for your usage.
     Subsidy, battery and rule alerts depend on what changes, so they are not counted. */
  function plusValue(inp, D) {
    const sw = switchCheck(inp, D);
    const gain = sw ? Math.max(0, sw.gain) : 0;
    const best = sw ? sw.rows[0].offer : null;
    return { fee: PLUS_YEAR, month: PLUS_FEE, switchGain: gain, best, worth: gain >= D.switch.small,
      times: gain / PLUS_YEAR };
  }

  const api = {
    check, tariff, typicalMarket, typicalMonth, fitYear, yearTotals, simulate, planGridCharging,
    heatPumpSubsidy, insulationSubsidy, heating, insulation, solar, battery, contract, ev, verdict,
    rates, HOUSE_SHAPE, monthly, plusValue, PLUS_YEAR, offerBuy, offerSell, offerGas, offerCost, switchCheck, APPLIANCES, FOLLOW, PLUS_FEE,
    MONTH_SHARE, USE_MONTH, MONTH_DAYS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ZTCalc = api;
})(this);
