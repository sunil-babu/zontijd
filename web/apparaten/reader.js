/* ZonTijd device vault: read a type plate or an invoice in the visitor's own browser, for free.
   Photos go through Tesseract (OCR, Dutch + English), PDFs through pdf.js (the text layer; a scanned
   PDF gets OCR on page 1). Both are loaded only when someone adds a paper, from a pinned CDN version.
   Nothing is uploaded: the file never leaves the browser, only the reading code is downloaded.
   parse() turns the text into suggestions (brand, model, serial, dates, seller, price, warranty) that the
   page shows for the visitor to confirm. parse() has no page code, so node runs it in the tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZR = factory();
})(this, function () {
  "use strict";

  // ------------------------------------------------------------ what we look for

  // Brands people have at home in the Netherlands (appliances, heating, ventilation, solar, chargers).
  // Longer names first, so "Itho Daalderop" wins over "Itho" and "Stiebel Eltron" over nothing.
  var BRANDS = ["Itho Daalderop", "Stiebel Eltron", "Alpha Innotec", "Mitsubishi Electric", "Canadian Solar", "JA Solar", "Q CELLS", "Meyer Burger",
    "Fisher & Paykel", "De Dietrich", "Elco", "Bosch", "Siemens", "Neff", "Gaggenau", "Constructa", "Balay", "Miele", "AEG", "Electrolux", "Zanussi",
    "Samsung", "LG", "Whirlpool", "Bauknecht", "Beko", "Grundig", "Indesit", "Hotpoint", "Liebherr", "Haier", "Hisense", "Smeg", "ATAG", "Etna", "Pelgrim",
    "Inventum", "Candy", "Hoover", "Sharp", "Panasonic", "Philips", "Dyson", "Asko", "Gorenje", "Ignis", "Vaillant", "Remeha", "Nefit", "Intergas",
    "Bulex", "Daikin", "Mitsubishi", "Toshiba", "Fujitsu", "Viessmann", "Buderus", "Junkers", "Atlantic", "Ariston", "Nibe", "Quatt", "Elga", "Weheat",
    "Itho", "Zehnder", "Brink", "Orcon", "J.E. StorkAir", "StorkAir", "Enphase", "SolarEdge", "SMA", "Growatt", "Huawei", "GoodWe", "Fronius", "APsystems",
    "Hoymiles", "Sungrow", "Solis", "Victron", "BYD", "Sessy", "Tesla", "Zaptec", "Alfen", "Wallbox", "Easee", "Peblar", "ABB", "Ratio", "HomeWizard",
    "Jinko", "JinkoSolar", "LONGi", "Trina", "Trina Solar", "REC", "Aiko", "DMEGC", "Sunpower", "Magnum", "Gree", "Midea", "Tado", "Honeywell"];
  // The same house appliance makers number their plates in one way (FD code = production month).
  var BSH = /^(bosch|siemens|neff|gaggenau|constructa|balay)$/i;
  // Shops and web shops that sell these things: on an invoice these are the seller, never the brand.
  var SHOPS = ["Coolblue", "MediaMarkt", "Media Markt", "bol.com", "Bol.com", "Expert", "EP:", "BCC", "Wehkamp", "Amazon", "Electro World", "Witgoedhuis",
    "Krëfel", "Praxis", "Gamma", "Karwei", "Hornbach", "IKEA", "Blokker", "HEMA", "Megekko", "Alternate", "Plentyparts", "Fixpart", "Kieskeurig",
    "Eneco", "Essent", "Vattenfall", "Vandebron", "Zonneplan", "Feenstra", "HomeEnergy", "Wocozon", "Solarclarity", "Breman"];

  var MONTHS = { jan: 1, januari: 1, january: 1, januar: 1, feb: 2, febr: 2, februari: 2, february: 2, februar: 2, mrt: 3, maa: 3, maart: 3, mar: 3, march: 3,
    mär: 3, märz: 3, maerz: 3, apr: 4, april: 4, mei: 5, may: 5, mai: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, aug: 8, augustus: 8,
    august: 8, sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12, dez: 12, dezember: 12 };

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function valid(y, m, d) {
    var t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }
  function year4(y) { y = +y; return y < 100 ? (y > 70 ? 1900 + y : 2000 + y) : y; }

  // Every date in a piece of text, in Dutch order (day first) unless that can't be: {y, m, d|null, at}.
  function dates(text, now) {
    var out = [], t = String(text || ""), m, maxY = (now || new Date()).getFullYear() + 12;
    function add(y, mo, d, at, len) {
      y = year4(y); mo = +mo; d = d == null ? null : +d;
      if (y < 1970 || y > maxY || mo < 1 || mo > 12 || (d !== null && !valid(y, mo, d))) return;
      out.push({ y: y, m: mo, d: d, at: at, len: len });
    }
    var re = /(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?!\d)/g;
    while ((m = re.exec(t))) add(m[1], m[2], m[3], m.index, m[0].length);
    re = /(?:^|[^\d])(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?![\d])/g;
    while ((m = re.exec(t))) {
      var a = +m[1], b = +m[2], at = m.index + m[0].indexOf(m[1]);
      if (out.some(function (o) { return at >= o.at && at < o.at + o.len; })) continue;
      if (b > 12 && a <= 12) add(m[3], a, b, at, m[0].length); else add(m[3], b, a, at, m[0].length);
    }
    re = /(\d{1,2})\.?\s*(?:van\s+)?([a-zäë]{3,9})\.?\s*,?\s*(\d{4})/gi;
    while ((m = re.exec(t))) if (MONTHS[m[2].toLowerCase()]) add(m[3], MONTHS[m[2].toLowerCase()], m[1], m.index, m[0].length);
    re = /([a-zäë]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/gi;
    while ((m = re.exec(t))) if (MONTHS[m[1].toLowerCase()]) add(m[3], MONTHS[m[1].toLowerCase()], m[2], m.index, m[0].length);
    // Month and year only, as on type plates: 08/2014, 2014-08, aug 2014.
    re = /(?:^|[^\d\/.\-])(\d{1,2})[\/.\-](\d{4})(?![\d\/.\-])/g;
    while ((m = re.exec(t))) add(m[2], m[1], null, m.index, m[0].length);
    re = /(?:^|[^\d\/.\-])(\d{4})[\/.\-](\d{1,2})(?![\d\/.\-])/g;
    while ((m = re.exec(t))) add(m[1], m[2], null, m.index, m[0].length);
    re = /(?:^|[^a-z])([a-zäë]{3,9})\.?\s+(\d{4})(?!\d)/gi;
    while ((m = re.exec(t))) if (MONTHS[m[1].toLowerCase()]) add(m[2], MONTHS[m[1].toLowerCase()], null, m.index, m[0].length);
    return out.sort(function (a, b) { return a.at - b.at; });
  }
  function isoDay(d) { return d.y + "-" + pad(d.m) + "-" + pad(d.d); }

  // Money as people write it on Dutch and English bills: € 1.234,56 · 1,234.56 · 899,- · 899.
  function amount(s) {
    var m = /(\d{1,3}(?:[.\s]\d{3})+|\d+)(?:([.,])(\d{2}|-{1,2}))?(?!\d)/.exec(String(s).replace(/€\s*/g, ""));
    if (!m) return null;
    var whole = m[1].replace(/[.\s]/g, ""), cents = m[3] && /\d/.test(m[3]) ? m[3] : "";
    if (/,/.test(m[1])) return null;
    var v = Number(whole + (cents ? "." + cents : ""));
    return isFinite(v) ? v : null;
  }
  function amountsIn(line) {
    var out = [], re = /(?:€\s*)?-?(\d{1,3}(?:[.,\s]\d{3})*(?:[.,](?:\d{2}|-{1,2}))|\d+[.,](?:\d{2}|-))(?![\d%])/g, m;
    while ((m = re.exec(line))) {
      var raw = m[1], v;
      // 1,234.56 (English) or 1.234,56 (Dutch): the last separator before two digits is the decimal mark.
      var dm = /[.,](\d{2}|-{1,2})$/.exec(raw), body = dm ? raw.slice(0, dm.index) : raw;
      v = Number(body.replace(/[.,\s]/g, "") + (dm && /\d/.test(dm[1]) ? "." + dm[1] : ""));
      if (isFinite(v)) out.push(v);
    }
    return out;
  }
  function money(v) { return (Math.round(v * 100) % 100 ? v.toFixed(2) : String(Math.round(v))).replace(".", ","); }

  // ------------------------------------------------------------ labels on type plates and bills

  var SEP = "[\\s:.#=\\-/]*";
  var L_SERIAL = "(?:serial[\\s\\-.]*(?:no|nr|number|num)?|s\\s*/\\s*n|ser\\.?\\s*(?:no|nr)|serien?(?:ummer|nr|-?nr|nummer)|seriennummer|serie\\s*nr|fabr(?:ikations)?\\.?\\s*-?\\s*nr|f\\s*-?\\s*nr|z\\s*-?\\s*nr|sn)";
  var L_MODEL = "(?:model(?:l)?\\s*(?:no|nr|number|nummer|code)?|modelnummer|mod|type\\s*(?:no|nr|nummer|code)?|typ|e\\s*-?\\s*nr|product\\s*(?:code|no|nr)|art(?:ikel)?\\.?\\s*-?\\s*(?:nr|no|nummer)|part\\s*no|ref)";
  var L_MADE = "(?:bj|bouwjaar|baujahr|prod(?:uction|uctie|\\.)?\\s*(?:date|datum|year|jaar)|productiedatum|productiejaar|mfg\\.?\\s*(?:date)?|mfd|manufactured(?:\\s*(?:on|in))?|date\\s*of\\s*manufacture|year\\s*of\\s*manufacture|herstell(?:datum|ungsdatum|jahr|ungsjahr)|fabricagedatum|fabricagejaar|fabr\\.?\\s*jahr|build\\s*date|made\\s*on)";
  var L_BOUGHT = [["(?:aankoopdatum|aankoop\\s*datum|purchase\\s*date|date\\s*of\\s*purchase|kaufdatum|gekocht\\s*op)", 5],
    ["(?:factuurdatum|factuur\\s*datum|datum\\s*factuur|invoice\\s*date|date\\s*of\\s*invoice|rechnungsdatum|bondatum)", 4],
    ["(?:afleverdatum|leverdatum|leveringsdatum|bezorgdatum|delivery\\s*date|delivered\\s*on|geleverd\\s*op)", 3],
    ["(?:besteldatum|orderdatum|order\\s*date|bestelling\\s*geplaatst\\s*op|ordered\\s*on)", 2],
    ["(?:datum|date|dd)", 1]];
  var L_INSTALLED = "(?:installatiedatum|datum\\s*(?:installatie|oplevering|montage)|opleverdatum|geinstalleerd\\s*op|geïnstalleerd\\s*op|installed\\s*on|installation\\s*date|date\\s*of\\s*installation|montagedatum|inbedrijfstelling|in\\s*bedrijf\\s*gesteld)";

  function lines(text) {
    return String(text || "").replace(/\r/g, "").split("\n").map(function (l) { return l.replace(/[|_~¦]+/g, " ").replace(/\s+/g, " ").trim(); }).filter(Boolean);
  }
  // The value after a label: the rest of the line, or the next line when the label stands alone.
  function after(ls, label) {
    var re = new RegExp("(?:^|[^a-z0-9])" + label + "(?![a-z])" + SEP + "(.*)$", "i"), out = [];
    ls.forEach(function (l, i) {
      var m = re.exec(l);
      if (!m) return;
      var v = m[1].trim();
      out.push({ v: v || (ls[i + 1] || ""), line: i, own: !!v });
    });
    return out;
  }
  // A code like SMV4HVX33E/18, CW-12F, 123456789: letters/digits with a few joiners, no spaces.
  function code(v, needDigit) {
    var t = String(v || "").replace(/^[^A-Za-z0-9]+/, "").replace(/^(?:nr|no|number|nummer)\b[\s:.#=\-]*/i, "").split(/\s{2,}|\s(?=[A-Za-z]{2,}\s*[:.])/)[0].trim();
    var m = /^[A-Za-z0-9][A-Za-z0-9\-\/.+]*(?:\s[A-Za-z0-9][A-Za-z0-9\-\/.+]*){0,2}/.exec(t);
    if (!m) return "";
    var c = m[0].replace(/[.\-\/+]+$/, "");
    // Stop before the next label on the same line ("Typ X Serial Y" on one row).
    c = c.split(/\s+(?=(?:s\/?n|serial|ser|serie|type|typ|model|mod|e-?nr|fd|bj|prod|mfg|art)\b)/i)[0];
    c = c.split(" ").filter(function (w, i) { return i === 0 || /\d/.test(w) || w.length <= 4; }).join(" ").trim();
    if (c.length < 3 || c.length > 40) return "";
    if (needDigit && !/\d/.test(c)) return "";
    if (/^(?:nr|no|number|nummer|datum|date|type|model)$/i.test(c)) return "";
    return c;
  }

  function findBrand(text, ls) {
    var best = null, low = text.toLowerCase();
    BRANDS.forEach(function (b) {
      var re = new RegExp("(?:^|[^a-z0-9])" + b.toLowerCase().replace(/[.&+]/g, "\\$&").replace(/\s+/g, "\\s*") + "(?![a-z0-9])", "g"), m, n = 0, first = -1;
      while ((m = re.exec(low))) { n++; if (first < 0) first = m.index; }
      if (!n) return;
      var score = n * 10 - first / 1000 + b.length / 100;
      if (!best || score > best.score) best = { name: b, score: score, at: first };
    });
    return best;
  }

  // On a bill the model is usually right after the brand on the product line: "Bosch SMV4HVX33E Serie 4".
  function modelNear(ls, brand) {
    var re = new RegExp(brand.replace(/[.&+]/g, "\\$&").replace(/\s+/g, "\\s*") + "\\s+(.*)$", "i");
    for (var i = 0; i < ls.length; i++) {
      var m = re.exec(ls[i]);
      if (!m) continue;
      var words = m[1].split(/\s+/);
      for (var j = 0; j < words.length && j < 6; j++) {
        var w = words[j].replace(/[,;()]+$/, "").replace(/^[(]/, "");
        if (/[A-Za-z]/.test(w) && /\d/.test(w) && w.length >= 4 && w.length <= 30 && !/^\d+[.,]\d{2}$/.test(w) && !/^(?:\d+(?:kg|l|cm|w|kw|kwh|wp|v|jaar|mnd))$/i.test(w)) return w;
      }
    }
    return "";
  }

  function findSeller(ls, brand) {
    var text = ls.join("\n");
    for (var i = 0; i < SHOPS.length; i++) {
      var s = SHOPS[i], re = new RegExp("(?:^|[^a-z])" + s.toLowerCase().replace(/[.:]/g, "\\$&") + "(?![a-z])", "i");
      if (re.test(text)) return s.replace(/:$/, "");
    }
    // A company name in the letterhead (top of the bill): "Installatiebedrijf Jansen B.V.".
    var head = ls.slice(0, 14);
    for (var j = 0; j < head.length; j++) {
      var l = head[j];
      if (/\b(?:b\.?\s?v\.?|v\.?o\.?f\.?|installatie\w*|techniek|solar|energie|zonne\w*|witgoed|elektro\w*|services?|gmbh|ltd)\b/i.test(l) &&
        !/\b(?:aan|t\.?a\.?v|klant|customer|factuur\s*aan|bill\s*to|kvk|btw|iban|bic)\b/i.test(l) && l.length <= 60 && !/@/.test(l)) {
        var name = l.replace(/\s*(?:kvk|btw|tel|iban).*$/i, "").trim();
        if (brand && name.toLowerCase() === brand.toLowerCase()) continue;
        if (name.length >= 3) return name;
      }
    }
    return "";
  }

  // Is this text a bill (invoice, receipt) or a type plate? Counts the words that only show up on one.
  function looksLike(text) {
    var bill = (text.match(/factuur|invoice|rechnung|totaal|total|btw|vat|bedrag|te betalen|kassabon|bon\b|receipt|klantnummer|ordernummer|order|iban|aantal|prijs|subtotaal|bestelling/gi) || []).length;
    var plate = (text.match(/\bbj\b|baujahr|serial|s\/n|e-?nr|\bfd\b|\bip\s?x?\d|\bhz\b|\d\s?v\s?[~∼]|\bkw\b|\bbar\b|mpa|\bkg\b|made in|\bce\b|refrigerant|r\d{3}a?\b|pms|pmw|\bclass\b|klasse/gi) || []).length;
    return { invoice: bill, plate: plate };
  }
  function kindOf(text, kind) {
    var n = looksLike(text), own = kind === "plate" ? "plate" : /^(invoice|warranty|receipt|service)$/.test(kind || "") ? "invoice" : "";
    var other = own === "plate" ? "invoice" : "plate";
    // The kind the visitor picked counts, unless the text clearly says otherwise (a plate photo added as "invoice").
    if (own && !(n[other] >= n[own] + 3)) return own;
    return n.invoice > n.plate ? "invoice" : "plate";
  }

  /** Read the useful facts out of the text of one paper.
      kind: the paper kind the visitor picked (plate, invoice, warranty, photo, file...).
      Returns { as: "plate"|"invoice", fields: {brand, model, serial, made_year, bought, installed, price, seller, warranty_years, warranty_end} } */
  function parse(text, kind, now) {
    text = String(text || "");
    now = now || new Date();
    var ls = lines(text), flat = ls.join("\n"), f = {};
    var as = kindOf(flat, kind);
    var nowIso = isoDay({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });

    var b = findBrand(flat, ls);
    if (b) f.brand = b.name;

    var labelled = after(ls, L_MODEL).map(function (x) { return code(x.v, true); }).filter(Boolean);
    if (labelled.length) f.model = labelled[0];
    else if (b) { var near = modelNear(ls, b.name); if (near) f.model = near; }

    var serial = after(ls, L_SERIAL).map(function (x) { return code(x.v, true); }).filter(function (s) { return s && s !== f.model; });
    if (serial.length) f.serial = serial[0].replace(/\s+/g, "");

    // When it was made: a labelled date or year on the plate, or the FD code on Bosch/Siemens plates.
    after(ls, L_MADE).some(function (x) {
      var d = dates(x.v, now)[0], y = /(?:^|[^\d])((?:19[7-9]|20[0-9])\d)(?!\d)/.exec(x.v);
      if (d) { f.made_year = String(d.y); if (d.d) f.made = isoDay(d); return true; }
      if (y && +y[1] <= now.getFullYear()) { f.made_year = y[1]; return true; }
      return false;
    });
    if (!f.made_year && b && BSH.test(b.name)) {
      var fd = /\bFD\s*[:.]?\s*(\d{2})(\d{2})\b/i.exec(flat);
      if (fd && +fd[2] >= 1 && +fd[2] <= 12) {
        var fy = +fd[1] >= 50 ? 1920 + +fd[1] : 2020 + +fd[1];
        if (fy <= now.getFullYear()) f.made_year = String(fy);
      }
    }

    if (as === "invoice") {
      // The purchase date: the strongest label wins (aankoopdatum > factuurdatum > leverdatum > besteldatum > datum).
      var best = null;
      L_BOUGHT.forEach(function (l) {
        after(ls, l[0]).forEach(function (x) {
          var d = dates(x.v, now).filter(function (d) { return d.d && isoDay(d) <= nowIso; })[0];
          if (d && (!best || l[1] > best.w)) best = { w: l[1], d: d };
        });
      });
      if (!best) {
        var all = dates(flat, now).filter(function (d) { return d.d && isoDay(d) <= nowIso; });
        if (all.length) best = { d: all[0] };
      }
      if (best) f.bought = isoDay(best.d);
      after(ls, L_INSTALLED).some(function (x) {
        var d = dates(x.v, now).filter(function (d) { return d.d; })[0];
        if (d) f.installed = isoDay(d);
        return !!d;
      });

      // The total paid: the biggest amount on a "totaal / te betalen / total" line, not a subtotal or the VAT alone.
      var totals = [];
      ls.forEach(function (l, i) {
        if (!/(totaal|total|te\s*betalen|amount\s*due|gesamt|bedrag|betaald|paid|summe)/i.test(l)) return;
        if (/(sub\s*-?\s*tot|excl|exkl|zonder\s*btw|netto|btw\s*$|^btw|vat\s*$|^vat|korting|discount|aantal|artikelen)/i.test(l) && !/incl/i.test(l)) return;
        var v = amountsIn(l);
        if (!v.length && ls[i + 1]) v = amountsIn(ls[i + 1]);
        v.forEach(function (x) { if (x > 0 && x < 100000) totals.push({ v: x, strong: /incl|te\s*betalen|amount\s*due|grand|totaalbedrag|betaald|paid/i.test(l) }); });
      });
      var strong = totals.filter(function (t) { return t.strong; }), pick = (strong.length ? strong : totals).sort(function (a, b) { return b.v - a.v; })[0];
      if (pick) f.price = money(pick.v);

      var seller = findSeller(ls, f.brand);
      if (seller) f.seller = seller;
    }

    // Warranty written on the bill or certificate: "5 jaar garantie", "garantie: 10 jaar", "warranty until 01-03-2031".
    var wy = /(\d{1,2})\s*(?:jaar|jr\.?|years?|yrs?|jahre)\s*(?:\w+\s){0,2}?(?:fabrieks|volledige\s*|extra\s*)?(?:garantie|warranty|garantiezeit|gewährleistung)/i.exec(flat) ||
      /(?:garantie|warranty|garantietermijn|garantieperiode)(?!\s*(?:tot|until|t\/m|geldig))[^\n\d]{0,24}?(\d{1,2})\s*(?:jaar|jr\.?|years?|yrs?|jahre)/i.exec(flat);
    if (wy && +wy[1] >= 1 && +wy[1] <= 30) f.warranty_years = wy[1];
    var we = after(ls, "(?:garantie\\s*(?:tot|t/m|tot\\s*en\\s*met|geldig\\s*tot|einddatum)|warranty\\s*(?:until|valid\\s*until|expires|end(?:s|\\s*date)?))");
    we.some(function (x) { var d = dates(x.v, now).filter(function (d) { return d.d; })[0]; if (d) f.warranty_end = isoDay(d); return !!d; });

    return { as: as, fields: f };
  }

  // ------------------------------------------------------------ reading files (browser only)

  // Pinned versions on jsDelivr. Only code comes from there; the paper itself stays in the browser.
  var CDN = "https://cdn.jsdelivr.net/npm/";
  var TESS = "tesseract.js@7.0.0", CORE = "tesseract.js-core@7.0.0", PDFJS = "pdfjs-dist@4.10.38";
  var TESS_SRI = "sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM";
  function cdn() { return (typeof window !== "undefined" && window.ZR_CDN) || CDN; }

  var tessP = null, workerP = null, pdfP = null, onProg = null;
  function script(src, sri) {
    return new Promise(function (ok, fail) {
      var s = document.createElement("script");
      s.src = src; s.async = true;
      if (sri && !window.ZR_CDN) { s.integrity = sri; s.crossOrigin = "anonymous"; }
      s.onload = function () { ok(); };
      s.onerror = function () { s.remove(); var e = new Error("load " + src); e.code = "load"; fail(e); };
      document.head.appendChild(s);
    });
  }
  function tesseract() {
    if (!tessP) tessP = script(cdn() + TESS + "/dist/tesseract.min.js", TESS_SRI).then(function () { return window.Tesseract; }, function (e) { tessP = null; throw e; });
    return tessP;
  }
  // One OCR worker, made once and kept: the second paper reads much faster than the first.
  function ocrWorker() {
    if (!workerP) workerP = tesseract().then(function (T) {
      var opts = { workerPath: cdn() + TESS + "/dist/worker.min.js", corePath: cdn() + CORE,
        logger: function (m) { if (onProg) onProg(m); } };
      if (window.ZR_LANGS) opts.langPath = window.ZR_LANGS;
      return T.createWorker(["nld", "eng"], 1, opts);
    }).catch(function (e) { workerP = null; throw e; });
    return workerP;
  }
  function pdfjs() {
    if (!pdfP) pdfP = import(cdn() + PDFJS + "/build/pdf.min.mjs").then(function (lib) {
      lib.GlobalWorkerOptions.workerSrc = cdn() + PDFJS + "/build/pdf.worker.min.mjs";
      return lib;
    }).catch(function (e) { pdfP = null; e = new Error("load pdf reader: " + e); e.code = "load"; throw e; });
    return pdfP;
  }

  // A photo made ready for OCR: upright (the browser applies the camera's rotation), at most 2400 px,
  // grey and with the contrast stretched so faded stickers read better.
  function prepare(src) {
    var w = src.width, h = src.height, k = Math.min(1, 2400 / Math.max(w, h));
    if (Math.max(w, h) < 1000) k = Math.min(2, 1400 / Math.max(w, h));
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    var g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(src, 0, 0, c.width, c.height);
    try {
      var img = g.getImageData(0, 0, c.width, c.height), p = img.data, hist = new Uint32Array(256), n = p.length / 4, i;
      for (i = 0; i < p.length; i += 4) { var v = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000 | 0; p[i] = v; hist[v]++; }
      var lo = 0, hi = 255, acc = 0;
      for (i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.01) { lo = i; break; } }
      for (acc = 0, i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.01) { hi = i; break; } }
      var span = Math.max(1, hi - lo);
      for (i = 0; i < p.length; i += 4) { var x = Math.max(0, Math.min(255, (p[i] - lo) * 255 / span)); p[i] = p[i + 1] = p[i + 2] = x; }
      g.putImageData(img, 0, 0);
    } catch (e) {}
    return c;
  }
  function ocr(canvas, progress) {
    onProg = function (m) {
      if (!progress) return;
      if (m.status === "recognizing text") progress("read", 0.35 + 0.65 * (m.progress || 0));
      else progress("load", 0.35 * (/traineddata/.test(m.status) ? 0.4 + 0.6 * (m.progress || 0) : /core/.test(m.status) ? 0.4 * (m.progress || 0) : 0.4));
    };
    return ocrWorker().then(function (w) { return w.recognize(canvas); }).then(function (r) { onProg = null; return r.data.text || ""; },
      function (e) { onProg = null; throw e; });
  }
  // The words of a PDF page, in reading order, one line per row.
  function pageText(page) {
    return page.getTextContent().then(function (tc) {
      var rows = [];
      tc.items.forEach(function (it) {
        if (!it.str || !it.str.trim()) return;
        var y = it.transform[5], x = it.transform[4], row = rows.filter(function (r) { return Math.abs(r.y - y) < 3; })[0];
        if (!row) { row = { y: y, items: [] }; rows.push(row); }
        row.items.push({ x: x, s: it.str });
      });
      rows.sort(function (a, b) { return b.y - a.y; });
      return rows.map(function (r) { return r.items.sort(function (a, b) { return a.x - b.x; }).map(function (i) { return i.s; }).join(" "); }).join("\n");
    });
  }
  function readPdf(blob, progress) {
    if (progress) progress("load", 0.05);
    return Promise.all([pdfjs(), blob.arrayBuffer()]).then(function (r) {
      return r[0].getDocument({ data: new Uint8Array(r[1]), isEvalSupported: false, disableFontFace: true }).promise;
    }).then(function (doc) {
      var pages = [], n = Math.min(doc.numPages, 3);
      for (var i = 1; i <= n; i++) pages.push(doc.getPage(i).then(pageText));
      return Promise.all(pages).then(function (texts) {
        var text = texts.join("\n");
        if (text.replace(/\s/g, "").length >= 40) { if (progress) progress("read", 1); return text; }
        // A scan: no text layer, so draw page 1 as a picture and read that.
        return doc.getPage(1).then(function (page) {
          var vp1 = page.getViewport({ scale: 1 }), scale = Math.min(3, 2400 / Math.max(vp1.width, vp1.height));
          var vp = page.getViewport({ scale: scale }), c = document.createElement("canvas");
          c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
          return page.render({ canvasContext: g, viewport: vp }).promise.then(function () { return ocr(prepare(c), progress); });
        });
      });
    });
  }
  function readImage(blob, progress) {
    if (progress) progress("load", 0.02);
    var bmp = window.createImageBitmap ? createImageBitmap(blob) : new Promise(function (ok, fail) {
      var im = new Image(), u = URL.createObjectURL(blob);
      im.onload = function () { URL.revokeObjectURL(u); ok(im); }; im.onerror = function () { URL.revokeObjectURL(u); fail(new Error("image")); }; im.src = u;
    });
    return bmp.then(function (b) { return ocr(prepare(b), progress); });
  }
  /** Read the text of one paper (photo or PDF). progress(stage, 0..1), stage "load" or "read". */
  function read(blob, progress) {
    if (/pdf/i.test(blob.type) || /\.pdf$/i.test(blob.name || "")) return readPdf(blob, progress);
    if (/^image\//i.test(blob.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(blob.name || "")) return readImage(blob, progress);
    return Promise.reject(new Error("not a photo or PDF"));
  }
  function canRead(blob) {
    return !!blob && (/pdf|^image\/(jpeg|png|webp|gif|bmp)/i.test(blob.type || "") || /\.(pdf|jpe?g|png|webp)$/i.test(blob.name || ""));
  }

  return { parse: parse, dates: dates, amountsIn: amountsIn, kindOf: kindOf, read: read, canRead: canRead, BRANDS: BRANDS };
});
