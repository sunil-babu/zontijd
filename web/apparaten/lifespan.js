/* "Wat gaat er eerst stuk?" (/apparaten/#eerst): how old a device is, when replacing is due on average, and what to
   set aside for it. An estimate from age and average lifespan, never a prediction about this one device.
   No page code, so node can run it (tests/test_lifespan.py); today's date always comes in as an argument.
   This is NOT the price-based warranty table of /garantie/ (what you may expect from the seller): never use it for a claim. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./vault.js"));
  else root.ZVLife = factory(root.ZV);
})(this, function (V) {
  "use strict";

  var REPO = "https://github.com/sunil-babu/zontijd/blob/main/";
  // category -> years (lowest, highest), source, link, day we checked it, and a remark (nl, en).
  // A category that is not here has no reliable average: say so, never guess.
  var LIFE = {
    boiler: { low: 15, high: 15, source: "Consumentenbond, 2025", url: "https://www.consumentenbond.nl/cv-ketel/levensduur", checked: "2026-12-25",
      nl: "Gemiddelde volgens de meeste fabrikanten. Van ruim 7.000 mensen had de helft minstens 15 jaar plezier van de vorige.", en: "The average according to most makers. Half of over 7,000 people had their last one for at least 15 years." },
    washer: { low: 12, high: 12, source: "Consumentenbond, 2026", url: "https://www.consumentenbond.nl/wasmachine/hoe-lang-gaat-een-wasmachine-mee", checked: "2026-12-25", nl: "", en: "" },
    dishwasher: { low: 10, high: 14, source: "Consumentenbond, 2026", url: "https://www.consumentenbond.nl/vaatwasser/vaatwasser-merken", checked: "2026-12-25",
      nl: "Het verschil zit in het merk.", en: "It differs by brand." },
    dryer: { low: 8, high: 15, source: "Consumentenbond, 2026", url: "https://www.consumentenbond.nl/wasdroger/energiezuinige-wasdroger", checked: "2026-12-25",
      nl: "Het verschil zit in het merk.", en: "It differs by brand." },
    fridge: { low: 12, high: 12, source: "Consumentenbond, 2014", url: "https://www.consumentenbond.nl/nieuws/2014/miele-favoriet-in-huis", checked: "2026-12-25",
      nl: "Dit is een oudere bron.", en: "This is an older source." },
    solar_inverter: { low: 10, high: 15, source: "ANWB", url: "https://www.anwb.nl/energie/zonnepanelen/hoe-lang-gaan-zonnepanelen-mee", checked: "2026-12-25", nl: "", en: "" },
    solar_panels: { low: 25, high: 30, source: "ANWB", url: "https://www.anwb.nl/energie/zonnepanelen/hoe-lang-gaan-zonnepanelen-mee", checked: "2026-12-25",
      nl: "Daarna werken ze nog, maar ze leveren minder op.", en: "They still work after that, but give less." },
    heat_pump: { low: 15, high: 18, source: "ZonTijd", url: REPO + "loonhet.py", checked: "2026-12-25",
      nl: "Onze eigen aanname uit de Loont het?-check: hybride 15 jaar, volledig elektrisch 18 jaar.", en: "Our own assumption from the Is it worth it? check: hybrid 15 years, all-electric 18 years." },
    battery: { low: 10, high: 15, source: "ZonTijd", url: REPO + "battery.py", checked: "2026-12-25",
      nl: "Onze eigen batterijlijst: HomeWizard en Marstek 10 jaar, Sessy 12, Enphase 15.", en: "Our own battery list: HomeWizard and Marstek 10 years, Sessy 12, Enphase 15." }
  };
  // Same years as CATALOGUE in battery.py.
  var BATTERY = { homewizard: 10, marstek: 10, sessy: 12, enphase: 15 };
  // How the texts name a device: nl, en, and 1 when it is plural.
  var WORDS = { boiler: ["cv-ketel", "boiler"], washer: ["wasmachine", "washing machine"], dishwasher: ["vaatwasser", "dishwasher"], dryer: ["droger", "dryer"],
    fridge: ["koelkast of vriezer", "fridge or freezer"], solar_inverter: ["omvormer", "solar inverter"], solar_panels: ["zonnepanelen", "solar panels", 1],
    heat_pump: ["warmtepomp", "heat pump"], battery: ["thuisbatterij", "home battery"] };
  var YEARS = 5, MIN_MONTHS = 12, MAIL_DAYS = 180;

  function lifeOf(dev) {
    var cat = V.category(dev), life = LIFE[cat], brand = String(dev.brand || "").toLowerCase();
    if (!life) return null;
    if (cat === "battery") for (var k in BATTERY) if (brand.indexOf(k) >= 0) return { low: BATTERY[k], high: BATTERY[k] };
    return { low: life.low, high: life.high };
  }

  // An amount someone typed: 1.899 and 1.899,50 are Dutch thousands, 1899.50 is not. null = nothing usable.
  function euro(v) {
    var t = String(v == null ? "" : v).replace(/[€\s\u00a0]|,-$|EUR/gi, "").replace(/[,.]-+$/, "");
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    else t = t.replace(",", ".");
    return /^\d+(\.\d+)?$/.test(t) && +t > 0 && +t < 1e6 ? +t : null;
  }
  // {value, paid}: what a new one would cost, or else (paid) what this one cost. No built-in prices.
  function cost(dev) {
    var now = euro(dev.replace_cost), then = euro(dev.price);
    return now !== null ? { value: now, paid: false } : then !== null ? { value: then, paid: true } : null;
  }

  function after(a, b) { return V.daysBetween(b, a) > 0; }   // a later than b
  function started(dev, day) {
    var d = V.parseDay(dev.installed) || V.parseDay(dev.bought), y;
    if (d) return { date: d, about: false };
    y = /^\s*(\d{4})\s*$/.exec(dev.about_year || "");
    if (!y || +y[1] < 1950 || +y[1] > 2100) return null;
    return { date: { y: +y[1], m: +y[1] === day.y ? 1 : 7, d: 1 }, about: true };   // only the year is known: count from the middle
  }

  /* One device: {dev, state, ...}. state "unknown" = no reliable average, "nodate" = no date, "future" = date still to come,
     else "before" or "old" (in or past the window), with age, about, from, to (the window), life and moved (the warranty
     runs longer than the average, so the window starts when that ends). */
  function look(dev, day) {
    var life = lifeOf(dev), s = started(dev, day), out = { dev: dev, state: "unknown" };
    if (!life) return out;
    out.life = life;
    if (!s) { out.state = "nodate"; return out; }
    if (after(s.date, day)) { out.state = "future"; return out; }
    out.about = s.about;
    out.age = day.y - s.date.y;
    if (!s.about && after(V.addYears(s.date, out.age), day)) out.age--;
    out.from = V.addYears(s.date, life.low);
    out.to = V.addYears(s.date, life.high);
    var w = V.warrantyEnd(dev)[0] || V.addYears(s.date, V.warrantyYears(dev)[0]);
    out.moved = after(w, out.from);
    if (out.moved) { out.from = w; if (after(w, out.to)) out.to = w; }
    out.state = after(out.from, day) ? "before" : "old";
    out.share = V.daysBetween(s.date, day) / ((life.low + life.high) / 2);
    out.year = Math.max(out.from.y, day.y);          // the year it counts in: once, and this year when the window has begun
    out.soon = out.year < day.y + YEARS;
    out.cost = cost(dev);
    return out;
  }

  // All devices: {ranked (first to expect first), nodate, future, unknown}.
  function rank(devices, day) {
    var out = { ranked: [], nodate: [], future: [], unknown: [] };
    (devices || []).forEach(function (d) { var x = look(d, day); (out[x.state] || out.ranked).push(x); });
    out.ranked.sort(function (a, b) { return V.daysBetween(b.from, a.from) || b.share - a.share; });
    return out;
  }

  // This year and the next four: [{year, items, sum, open}]; open = devices without an amount.
  function years(ranked, day) {
    var out = [];
    for (var i = 0; i < YEARS; i++) out.push({ year: day.y + i, items: [], sum: 0, open: 0 });
    ranked.forEach(function (x) {
      if (!x.soon) return;
      var y = out[x.year - day.y];
      y.items.push(x);
      if (x.cost) y.sum += x.cost.value; else y.open++;
    });
    return out;
  }

  function monthsUntil(day, to) {
    var n = (to.y - day.y) * 12 + to.m - day.m;
    if (after(V.addMonths(day, n), to)) n--;
    return n;
  }
  // What to set aside a month: {total, items: [{x, months, amount}], open}; open = left out, no amount known.
  function monthly(ranked, day) {
    var items = [], open = [];
    ranked.forEach(function (x) {
      if (!x.cost) { open.push(x); return; }
      var m = Math.max(MIN_MONTHS, monthsUntil(day, x.from));
      items.push({ x: x, months: m, amount: x.cost.value / m });
    });
    return { items: items, open: open, total: items.reduce(function (a, b) { return a + b.amount; }, 0) };
  }

  // The date for the email 6 months ahead, or null: not known, or that age has already been reached.
  function mailDate(dev, day) { var x = look(dev, day); return x.state === "before" ? x.from : null; }

  // The one or two sentences about a device.
  function text(x, lang) {
    var en = lang === "en", w = WORDS[V.category(x.dev)], many = !!w[2], n = x.age, old = x.state === "old";
    if (en) return "Your " + w[1] + (many ? " are " : " is ") + (n < 1 ? "less than a year old" : (x.about ? "about " : "") + n + (n === 1 ? " year old" : " years old")) + ". " +
      (old ? "That's a good age already. " + (many ? "They" : "It") + " can go on for years, but keep it in mind." : "On average, replacing is due around " + x.from.y + ".");
    return "Je " + w[0] + (many ? " zijn " : " is ") + (n < 1 ? "nog geen jaar oud" : (x.about ? "ongeveer " : "") + n + " jaar") + ". " +
      (old ? "Dat is al een mooie leeftijd. " + (many ? "Ze kunnen" : "Hij kan") + " nog jaren mee, maar houd er rekening mee." : "Gemiddeld is vervangen aan de orde rond " + x.from.y + ".");
  }

  return { LIFE: LIFE, BATTERY: BATTERY, WORDS: WORDS, YEARS: YEARS, MAIL_DAYS: MAIL_DAYS, lifeOf: lifeOf, euro: euro, cost: cost, look: look, rank: rank,
    years: years, monthly: monthly, monthsUntil: monthsUntil, mailDate: mailDate, text: text };
});
