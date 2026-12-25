/* ZonTijd bill reader: the numbers from a Dutch (or English) yearly energy bill, read in the visitor's
   own browser. read() hands the photo or PDF to the free reader of the Devices page (apparaten/reader.js:
   Tesseract OCR and pdf.js, loaded from a pinned CDN only when someone adds a bill), so nothing is uploaded
   and no AI is used. parse() turns the text into the numbers the contract check needs:
     imp / exp      kWh from and to the grid in the bill's period (normal + off-peak together)
     gas            m³ gas
     days           how many days the bill covers (to scale to a year)
     type           fixed | tou (day/night) | variable | dynamic, when the bill says so
     kwh, high, low price per kWh incl. VAT (delivery only; energy tax is added by the check, 2027 rate)
     markup         dynamic: the supplier's purchase fee per kWh incl. VAT
     feed, feeFee   what you get per kWh sent back, and the feed-in fee you pay per kWh, incl. VAT
     gasPrice       gas per m³ incl. energy tax and VAT, when both parts are on the bill
     fees           fixed supplier fees per month (power and gas, no grid costs)
     end            the date the contract (or its fixed price) ends, YYYY-MM-DD
     billDate       the bill's date, YYYY-MM-DD
   Every number is a suggestion that the page shows for the visitor to check: OCR can misread.
   parse() has no page code, so node runs it in tests/test_bill_web.py. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZBill = factory();
})(this, function () {
  "use strict";

  var MONTHS = { jan: 1, januari: 1, january: 1, feb: 2, febr: 2, februari: 2, february: 2, mrt: 3, maart: 3, mar: 3, march: 3, apr: 4, april: 4,
    mei: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, aug: 8, augustus: 8, august: 8, sep: 9, sept: 9, september: 9,
    okt: 10, oktober: 10, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(y, m, d) { return y + "-" + pad(m) + "-" + pad(d); }
  function valid(y, m, d) {
    var t = new Date(Date.UTC(y, m - 1, d));
    return y >= 2000 && y <= 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }
  // Every full date in a piece of text, day first (Dutch order): [{iso, at}].
  function dates(s) {
    var out = [], m, t = String(s || "");
    var re = /(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g;
    while ((m = re.exec(t))) if (valid(+m[1], +m[2], +m[3])) out.push({ iso: iso(+m[1], +m[2], +m[3]), at: m.index });
    re = /(?:^|[^\d])(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?!\d)/g;
    while ((m = re.exec(t))) {
      var y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      if (valid(y, +m[2], +m[1])) out.push({ iso: iso(y, +m[2], +m[1]), at: m.index });
    }
    re = /(\d{1,2})\s+([a-z]{3,9})\.?\s+(\d{4})/gi;
    while ((m = re.exec(t))) { var mo = MONTHS[m[2].toLowerCase()]; if (mo && valid(+m[3], mo, +m[1])) out.push({ iso: iso(+m[3], mo, +m[1]), at: m.index }); }
    re = /([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/gi;
    while ((m = re.exec(t))) { var mo2 = MONTHS[m[1].toLowerCase()]; if (mo2 && valid(+m[3], mo2, +m[2])) out.push({ iso: iso(+m[3], mo2, +m[2]), at: m.index }); }
    return out.sort(function (a, b) { return a.at - b.at; });
  }
  function dayDiff(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

  // A quantity as bills write it: 1.850 · 1,850 · 1850 · 1.850,5 · 3 270 (Dutch thousands dot, English comma).
  function qty(s) {
    s = String(s).replace(/\s/g, "");
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return +s.replace(/\./g, "").replace(",", ".");
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return +s.replace(/,/g, "");
    if (/^\d+,\d+$/.test(s)) return +s.replace(",", ".");
    return +s;
  }
  // A price: € 0,12345 · 0.12345 · €1,23.
  function price(s) { return +String(s).replace(/\s/g, "").replace(",", "."); }

  var NUM = "(\\d{1,3}(?:[.,]\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?)";
  // The quantity right before a unit (kWh or m³), never a price (€ ... or "per kWh").
  function qtyBefore(line, unit) {
    var re = new RegExp(NUM + "\\s*" + unit, "gi"), m, out = [];
    while ((m = re.exec(line))) {
      var before = line.slice(Math.max(0, m.index - 4), m.index);
      if (/€\s*$|eur\s*$|per\s*$|\/\s*$/i.test(before)) continue;
      out.push(qty(m[1]));
    }
    return out;
  }
  // A unit price on a line: the € amount with 3+ decimals, or the one after "x €", or before "/kWh" / "per m³".
  function unitPrice(line, unit) {
    var m = new RegExp("(?:x|×|à|a)\\s*€?\\s*(\\d+[.,]\\d{2,6})", "i").exec(line) ||
      new RegExp("€\\s*(\\d+[.,]\\d{2,6})\\s*(?:per|\\/|p\\.?)\\s*" + unit, "i").exec(line) ||
      new RegExp("(\\d+[.,]\\d{2,6})\\s*(?:€|eur)?\\s*(?:per|\\/)\\s*" + unit, "i").exec(line) ||
      /€\s*(\d+[.,]\d{3,6})(?!\d)/.exec(line) || /(?:^|\s)(0[.,]\d{4,6})(?!\d)/.exec(line);
    return m ? price(m[1]) : null;
  }

  function lines(text) {
    return String(text || "").replace(/\r/g, "").split("\n").map(function (l) { return l.replace(/[|_~¦]+/g, " ").replace(/\s+/g, " ").trim(); }).filter(Boolean);
  }

  var KWH = "k\\s?wh";
  var M3 = "(?:m³|m3|m\\^3|kubieke\\s*meter)";
  var EXPORT = /terug\s*-?\s*(?:lever|gelever)|teruglevering|opwek|export|naar\s*het\s*net|aan\s*het\s*net|injectie|feed[\s-]*in|returned|sent\s*back/i;
  var SKIP_QTY = /belasting|\beb\b|saldering|gesaldeerd|salderen|netto|vermindering|voorschot|termijn|verwacht|prognose|schatting|vorig|gemiddeld|vergelijk|budget|teller|meterstand\s*(?:begin|oud)|capaciteit|ode\b|tax|estimated|average/i;
  var LOW = /\bdal\b|daltarief|laag|\blow\b|off[\s-]*peak|\bt1\b|nacht|night/i;
  var HIGH = /normaal|\bnormal\b|piek|\bhoog\b|\bhigh\b|\bpeak\b|\bt2\b|\bdag\b|\bday\b/i;
  var SINGLE = /enkel|single/i;
  var TOTAL = /totaal|total|samen|together/i;

  function parse(text, now) {
    now = now || new Date();
    var ls = lines(text), flat = ls.join("\n"), low = flat.toLowerCase(), f = {}, got = {};
    var q = { imp: {}, exp: {} }, gasQ = [], fallbackImp = null;

    // ---------------------------------------------------------------- kWh and m³
    ls.forEach(function (l) {
      var k = qtyBefore(l, KWH);
      if (k.length) {
        var v = k[0];
        if (SKIP_QTY.test(l)) {
          if (/verwacht|prognose|schatting|estimated/i.test(l) && !EXPORT.test(l) && fallbackImp == null && v >= 300) fallbackImp = v;
        } else if (v > 0 && v < 100000) {
          var dir = EXPORT.test(l) ? "exp" : /lever|verbruik|afname|afgenomen|import|stroom|elektriciteit|electricity|usage|consumption|delivered|delivery|normaal|dal/i.test(l) ? "imp" : null;
          if (dir) {
            var t = TOTAL.test(l) ? "tot" : LOW.test(l) ? "low" : HIGH.test(l) ? "high" : SINGLE.test(l) ? "single" : "plain";
            if (q[dir][t] == null) q[dir][t] = v;
          }
        }
      }
      var g = qtyBefore(l, M3);
      if (g.length && !SKIP_QTY.test(l) && g[0] > 0 && g[0] < 20000) gasQ.push({ v: g[0], tot: TOTAL.test(l), gas: /gas|verbruik|levering|usage/i.test(l) });
    });
    function sumOf(o) {
      if (o.tot != null) return o.tot;
      var parts = ["low", "high", "single"].filter(function (k) { return o[k] != null; });
      if (parts.length) return parts.reduce(function (a, k) { return a + o[k]; }, 0);
      return o.plain != null ? o.plain : null;
    }
    var imp = sumOf(q.imp), exp = sumOf(q.exp);
    if (imp == null && fallbackImp != null) { imp = fallbackImp; got.impGuess = true; }
    if (imp != null) f.imp = Math.round(imp);
    if (exp != null) f.exp = Math.round(exp);
    var gq = gasQ.filter(function (x) { return x.tot; })[0] || gasQ.filter(function (x) { return x.gas; })[0] || gasQ[0];
    if (gq) f.gas = Math.round(gq.v);

    // For the bill check (/rekening/): kWh per rate, and the meter readings printed on the bill
    // ("Levering normaal 12.345 14.195 1.850 kWh": begin, end, used).
    f.qty = {};
    if (q.imp.high != null) f.qty.high = q.imp.high;
    if (q.imp.low != null) f.qty.low = q.imp.low;
    if (imp != null) f.qty.kwh = imp;
    if (exp != null) f.qty.exp = exp;
    if (gq) f.qty.gas = gq.v;
    f.meter = [];
    ls.forEach(function (l) {
      if (/€|eur\b/i.test(l)) return;
      var three = new RegExp(NUM + "\\s+" + NUM + "\\s+" + NUM + "\\s*(kwh|m³|m3)", "i").exec(l);
      if (!three) return;
      var gasRow = /^m/i.test(three[4]), row = { start: qty(three[1]), end: qty(three[2]), billed: qty(three[3]) };
      row.key = gasRow ? "gas" : EXPORT.test(l) ? "exp" : LOW.test(l) ? "low" : HIGH.test(l) ? "high" : "imp";
      if (row.end >= row.start && f.meter.length < 6) f.meter.push(row);
    });

    // ---------------------------------------------------------------- the period and the bill date
    var per = null;
    ls.some(function (l, i) {
      if (!/periode|period|afrekenperiode|van\b.*\b(?:t\/m|tot|tm|until|to)\b|from\b.*\bto\b|leveringsperiode/i.test(l)) return false;
      var ds = dates(l + " " + (ls[i + 1] || ""));
      if (ds.length >= 2 && ds[1].iso > ds[0].iso) { per = [ds[0].iso, ds[1].iso]; return true; }
      return false;
    });
    if (per) { f.from = per[0]; f.to = per[1]; f.days = dayDiff(per[0], per[1]) + 1; }
    ls.some(function (l, i) {
      if (!/factuurdatum|datum\s*(?:factuur|afrekening|nota)|nota\s*datum|invoice\s*date|bill\s*date|datum\s*:/i.test(l)) return false;
      var d = dates(l + " " + (ls[i + 1] || ""))[0];
      if (d) f.billDate = d.iso;
      return !!d;
    });
    if (!f.billDate && f.to) f.billDate = f.to;

    // ---------------------------------------------------------------- the contract: type and end date
    if (/dynamisch|dynamic|uurprijs|uurtarief|day[\s-]*ahead|epex|inkoopvergoeding/i.test(low)) f.type = "dynamic";
    else if (/variabel|variable|modelcontract|onbepaalde\s*tijd/i.test(low)) f.type = "variable";
    else if (/vast\s*(?:contract|tarief|prijs)|vaste\s*(?:prijs|tarieven|looptijd)|vast\s*\d\s*jaar|fixed\s*(?:price|rate|term|contract)|\d\s*jaar\s*vast|bepaalde\s*tijd/i.test(low)) f.type = "fixed";
    var endRe = /einddatum|eind\s*datum|loopt\s*(?:af|tot|t\/m)|looptijd\s*(?:tot|t\/m)|vast\s*tot|staan?\s*vast\s*tot|tarieven?\s*(?:geldig|vast)\s*(?:tot|t\/m)|geldig\s*tot|einde\s*(?:contract|looptijd)|contract\s*(?:eindigt|end(?:s|\s*date)?)|ends?\s*on|end\s*date|fixed\s*until|valid\s*until/i;
    ls.some(function (l, i) {
      var m = endRe.exec(l);
      if (!m) return false;
      var after = l.slice(m.index) + " " + (ls[i + 1] || "");
      var d = dates(after)[0];
      if (d && d.iso >= "2020-01-01") { f.end = d.iso; return true; }
      return false;
    });

    // ---------------------------------------------------------------- prices
    // Excl. or incl. VAT: a line can say so itself; otherwise the bill's habit (a separate 21% VAT line = prices excl.).
    var exclDoc = (low.match(/excl\.?\s*(?:btw|vat)|exclusief\s*btw|zonder\s*btw/g) || []).length;
    var inclDoc = (low.match(/incl\.?\s*(?:btw|vat)|inclusief\s*btw/g) || []).length;
    var docExcl = exclDoc > inclDoc || (exclDoc === inclDoc && /(?:btw|vat)\s*(?:21|9)\s*%/.test(low));
    function vat(l) {
      if (/incl/i.test(l)) return 1;
      if (/excl/i.test(l)) return 1.21;
      return docExcl ? 1.21 : 1;
    }
    var p = { kwh: {}, tax: null, gasD: null, gasTax: null, feed: null, feeFee: null, markup: null };
    var fees = { e: null, g: null };
    ls.forEach(function (l) {
      var isKwh = new RegExp(KWH, "i").test(l), isM3 = new RegExp(M3, "i").test(l);
      var isFee = /vast(?:e)?\s*(?:lever(?:ings)?kosten|kosten|recht)|vastrecht|abonnement|servicekosten|fixed\s*(?:supply\s*)?(?:fee|charge|cost)|standing\s*charge|maandbedrag\s*vast/i.test(l) &&
        !/netbeheer|transport|aansluit|capaciteit|meterhuur|grid|network/i.test(l);
      if (isFee) {
        var who = /gas/i.test(l) ? "g" : "e", per = null, m;
        if ((m = /(?:\d+\s*(?:mnd|maanden|maand|months?))\s*(?:x|×)\s*€?\s*(\d+[.,]\d{2,5})/i.exec(l)) ||
          (m = /€?\s*(\d+[.,]\d{2,5})\s*(?:per|\/|p\.?)\s*(?:mnd|maand|month)/i.exec(l))) per = price(m[1]);
        else if ((m = /(?:\d+\s*(?:dagen|days?))\s*(?:x|×)\s*€?\s*(\d+[.,]\d{2,6})/i.exec(l)) ||
          (m = /€?\s*(\d+[.,]\d{2,6})\s*(?:per|\/|p\.?)\s*(?:dag|day)/i.exec(l))) per = price(m[1]) * 365 / 12;
        else if ((m = /€?\s*(\d+[.,]\d{2,5})\s*(?:per|\/|p\.?)\s*(?:jaar|year|jr)/i.exec(l))) per = price(m[1]) / 12;
        if (per != null) { per *= vat(l); if (per > 0 && per < 60 && fees[who] == null) fees[who] = per; }
        return;
      }
      if (isKwh) {
        var up = unitPrice(l, KWH);
        if (up == null || !(up > 0 && up < 1.5)) return;
        up *= vat(l);
        var allIn = /(?:incl\.?|inclusief|including)[^€]*(?:belasting|\beb\b|tax)/i.test(l);
        if (!allIn && /belasting|\beb\b|energy\s*tax/i.test(l)) { if (p.tax == null) p.tax = up; return; }
        if (/terugleverkosten|terugleverings?kosten|terugleverbijdrage|feed[\s-]*in\s*(?:fee|cost|charge)|kosten\s*(?:voor\s*)?terug/i.test(l)) { if (p.feeFee == null) p.feeFee = up; return; }
        if (/inkoopvergoeding|opslag|purchase\s*fee|markup|mark-up|handelskosten/i.test(l) && !EXPORT.test(l)) { if (p.markup == null) p.markup = up; return; }
        if (EXPORT.test(l) && /vergoeding|tarief|prijs|payment|rate|price|ontvangt/i.test(l)) { if (p.feed == null) p.feed = up; return; }
        if (EXPORT.test(l) || SKIP_QTY.test(l) && !/levering|tarief|prijs/i.test(l)) return;
        var t = LOW.test(l) ? "low" : HIGH.test(l) ? "high" : "single";
        if (p.kwh[t] == null) p.kwh[t] = up;
        return;
      }
      if (isM3) {
        var gp = unitPrice(l, M3);
        if (gp == null || !(gp > 0 && gp < 5)) return;
        gp *= vat(l);
        if (/belasting|\beb\b|energy\s*tax/i.test(l)) { if (p.gasTax == null) p.gasTax = gp; }
        else if (!/netbeheer|transport|regio|toeslag/i.test(l) && p.gasD == null) p.gasD = gp;
      }
    });
    var r4 = function (x) { return Math.round(x * 10000) / 10000; };
    if (p.kwh.high != null && p.kwh.low != null && Math.abs(p.kwh.high - p.kwh.low) > 0.003) { f.high = r4(p.kwh.high); f.low = r4(p.kwh.low); if (f.type !== "dynamic") f.type = "tou"; }
    else { var one = p.kwh.single != null ? p.kwh.single : p.kwh.high != null ? p.kwh.high : p.kwh.low; if (one != null) f.kwh = r4(one); }
    // A delivery price above €0.20 already holds the energy tax (some bills give one all-in price).
    f.taxIncluded = (f.kwh || f.high || 0) >= 0.2;
    if (p.tax != null) f.tax = r4(p.tax);
    if (p.markup != null) f.markup = r4(p.markup);
    if (p.feed != null) f.feed = r4(p.feed);
    if (p.feeFee != null) f.feeFee = r4(p.feeFee);
    if (p.gasD != null) {
      var gAll = p.gasD + (p.gasTax || 0);
      if (gAll >= 0.6 && gAll <= 3.5 && (p.gasTax != null || p.gasD >= 0.9)) f.gasPrice = r4(gAll);
    }
    if (p.gasD != null) f.gasBase = r4(p.gasD);
    ls.some(function (l) {                               // what you already paid, taken off the bill
      if (!/voorschot|termijnbedrag|reeds\s*(?:betaald|voldaan|in\s*rekening)|al\s*betaald|advance|instal?lments?/i.test(l) || /nieuw|new|wordt|per\s*maand|a\s*month/i.test(l)) return false;
      var a = l.match(/€\s*-?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})|\d+[.,]\d{2})(?!\d)/g);
      if (!a) return false;
      var t = a[a.length - 1].replace(/[^\d.,]/g, ""), cents = t.slice(-2), whole = t.slice(0, -3).replace(/[.,]/g, "");
      f.adv = +(whole + "." + cents);
      return true;
    });
    if (fees.e != null || fees.g != null) f.fees = Math.round(((fees.e || 0) + (fees.g || 0)) * 100) / 100;

    // Is this a bill at all? Count the energy-bill words.
    var score = (low.match(/jaarafrekening|jaarnota|eindafrekening|afrekening|kwh|m³|m3|levering|teruglevering|energiebelasting|leverancier|annual\s*statement|energy\s*bill/g) || []).length;
    return { fields: f, bill: score >= 2, found: Object.keys(f).filter(function (k) { return ["imp", "exp", "gas", "kwh", "high", "low", "end", "fees", "feed", "feeFee", "markup", "gasPrice", "type"].indexOf(k) >= 0; }) };
  }

  /* Merge what several pages or files said: the first value for each field wins (page 1 of a bill
     beats page 3), except that a field found later fills a gap. */
  function merge(list) {
    var out = { fields: {}, bill: false, found: [] };
    list.forEach(function (r) {
      if (!r) return;
      out.bill = out.bill || r.bill;
      Object.keys(r.fields).forEach(function (k) {
        var have = out.fields[k], v = r.fields[k];
        if (have == null) out.fields[k] = k === "qty" ? Object.assign({}, v) : k === "meter" ? v.slice() : v;
        else if (k === "qty") Object.keys(v).forEach(function (q) { if (have[q] == null) have[q] = v[q]; });
        else if (k === "meter") v.forEach(function (m) { if (!have.some(function (x) { return x.key === m.key; })) have.push(m); });
      });
    });
    out.found = Object.keys(out.fields).filter(function (k) { return ["imp", "exp", "gas", "kwh", "high", "low", "end", "fees", "feed", "feeFee", "markup", "gasPrice", "type"].indexOf(k) >= 0; });
    return out;
  }

  /* Numbers for one whole year: a bill over 300 days instead of 365 is scaled (electricity evenly;
     gas too, as a rough figure, and the page says so). */
  function yearly(f) {
    var k = f.days && (f.days < 330 || f.days > 400) && f.days >= 60 ? 365 / f.days : 1;
    return { imp: f.imp != null ? Math.round(f.imp * k) : null, exp: f.exp != null ? Math.round(f.exp * k) : null,
      gas: f.gas != null ? Math.round(f.gas * k) : null, scaled: k !== 1 };
  }

  /* The bill's rates as the report's "own rates" (web/rapport/report.js ownOffer), for 2027:
     delivery price + the 2027 energy tax (tax: incl. VAT, from data.json), unless the bill's price already holds it. */
  function ownRates(f, tax2027) {
    var type = f.type === "dynamic" ? "dynamic" : f.high != null && f.low != null ? "tou" : "fixed";
    var add = f.taxIncluded ? 0 : tax2027;
    var c = { type: type };
    if (type === "dynamic") { if (f.markup != null) c.markup = f.markup; c.feed = f.feeFee != null ? -f.feeFee : 0; }
    else {
      if (type === "tou") { c.high = round3(f.high + add); c.low = round3(f.low + add); }
      else if (f.kwh != null) c.kwh = round3(f.kwh + add);
      if (f.feed != null || f.feeFee != null) c.feed = round3((f.feed || 0) - (f.feeFee || 0));
    }
    if (f.gasPrice != null) c.gas = f.gasPrice;
    if (f.fees != null) c.fees = f.fees;
    return c;
  }
  function round3(x) { return Math.round(x * 1000) / 1000; }

  // ---------------------------------------------------------------- reading files (browser only)
  // The Devices page's reader does the OCR and PDF text; loaded on first use, from the same site.
  var readerP = null;
  function reader(base) {
    if (typeof window !== "undefined" && window.ZR) return Promise.resolve(window.ZR);
    if (!readerP) readerP = new Promise(function (ok, fail) {
      var s = document.createElement("script");
      s.src = (base || "../") + "apparaten/reader.js?v=20261225e";
      s.onload = function () { ok(window.ZR); };
      s.onerror = function () { readerP = null; s.remove(); fail(Object.assign(new Error("reader"), { code: "load" })); };
      document.head.appendChild(s);
    });
    return readerP;
  }
  /** Read one or more bill files (PDF or photos). progress(stage "load"|"read", 0..1, index, count).
      Returns Promise of the merged parse result plus the raw texts (kept only in memory). */
  function read(files, progress, base) {
    files = Array.prototype.slice.call(files || []).filter(Boolean);
    return reader(base).then(function (ZR) {
      var texts = [], i = 0;
      function next() {
        if (i >= files.length) return Promise.resolve();
        var file = files[i], n = i;
        if (!ZR.canRead(file)) return Promise.reject(Object.assign(new Error("type"), { code: "type" }));
        return ZR.read(file, function (st, x) { if (progress) progress(st, x, n, files.length); }).then(function (t) { texts.push(t); i++; return next(); });
      }
      return next().then(function () {
        var res = merge(texts.map(function (t) { return parse(t); }));
        res.texts = texts;
        return res;
      });
    });
  }

  return { parse: parse, merge: merge, yearly: yearly, ownRates: ownRates, read: read, dates: dates, qty: qty };
});
