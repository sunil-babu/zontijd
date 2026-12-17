/* ZonTijd device vault, the web version: the rules (warranty, upkeep, reminders), the calendar file
   and the zip backup. No page code here, so node can run it in the tests (tests/test_vault_web.py
   checks it against vault.py, the phone version). Everything runs in the visitor's browser. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZV = factory();
})(this, function () {
  "use strict";

  var WARN_DAYS = [90, 30];
  var SERVICE_WARN_DAYS = 30;

  // Same table as CATEGORIES in vault.py: key -> [nl, en, typical warranty years, service every N months, note nl, note en]
  var CATEGORIES = {
    solar_inverter: ["Omvormer zonnepanelen", "Solar inverter", 10, 0, "Micro-omvormers hebben vaak 20–25 jaar: kijk in je papieren.", "Microinverters often 20–25 years: check your papers."],
    solar_gateway: ["Gateway zonnepanelen", "Solar gateway", 2, 0, "", ""],
    solar_panels: ["Zonnepanelen", "Solar panels", 12, 0, "Productgarantie; het vermogen is vaak 25 jaar gegarandeerd.", "Product warranty; power output is often guaranteed for 25 years."],
    battery: ["Thuisbatterij", "Home battery", 10, 0, "", ""],
    boiler: ["CV-ketel", "Boiler", 2, 12, "Warmtewisselaar vaak 10–15 jaar. De garantie vraagt vaak om onderhoud elke 1–2 jaar.", "Heat exchanger often 10–15 years. Warranty terms often require a service every 1–2 years."],
    heat_pump: ["Warmtepomp", "Heat pump", 5, 12, "", ""],
    ev_charger: ["Laadpaal", "EV charger", 2, 0, "", ""],
    energy_meter: ["Energiemeter / P1", "Energy meter / P1", 2, 0, "", ""],
    ventilation: ["Ventilatie (WTW)", "Ventilation (WTW)", 2, 24, "Nieuwe filters ongeveer elk half jaar; een volledige beurt (unit en warmtewisselaar schoonmaken, ventilatoren nakijken) ongeveer elke 2 jaar.", "New filters about every 6 months; a full service (clean the unit and heat exchanger, check the fans) about every 2 years."],
    floor_heating: ["Vloerverwarming", "Floor heating", 2, 0, "", ""],
    dishwasher: ["Vaatwasser", "Dishwasher", 2, 0, "", ""],
    washer: ["Wasmachine", "Washing machine", 2, 0, "", ""],
    dryer: ["Droger", "Dryer", 2, 0, "", ""],
    fridge: ["Koelkast / vriezer", "Fridge / freezer", 2, 0, "", ""],
    oven: ["Oven / kookplaat", "Oven / hob", 2, 0, "", ""],
    other: ["Overig", "Other", 2, 0, "", ""]
  };
  // Upkeep besides the service: category -> [[task, nl, en, months, override field, tip nl, tip en]]
  var EXTRA_TASKS = {
    ventilation: [["filters", "Nieuwe filters", "New filters", 6, "filter_months",
      "Een vol filter laat de ventilatoren harder werken en meer stroom gebruiken.",
      "A clogged filter makes the fans work harder and use more power."]]
  };
  var SERVICE_TIPS = {
    boiler: ["Overslaan kan de garantie op de ketel kosten.", "Skipping it can void the boiler warranty."],
    heat_pump: ["Overslaan kan de garantie op de warmtepomp kosten.", "Skipping it can void the heat pump warranty."]
  };
  var BRAND_WARRANTY = [["solar_inverter", "enphase", 20], ["ev_charger", "zaptec", 5]];
  var HOUSE_FIELDS = ["name", "address", "postcode", "bag_id", "energy_label", "built"];
  var FIELDS = ["name", "category", "brand", "model", "serial", "installed", "bought", "price", "seller",
    "warranty_years", "warranty_end", "service_months", "filter_months", "last_service", "manual", "notes", "installer_status",
    "date_known", "about_year"];
  var BASIS = { papers: ["je papieren", "your papers"], maker: ["standaard van de fabrikant", "maker's standard"], estimate: ["schatting", "estimate"] };

  // ------------------------------------------------------------ dates (plain y-m-d, no time zones)

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(d) { return d ? d.y + "-" + pad(d.m) + "-" + pad(d.d) : ""; }
  function valid(y, m, d) {
    var t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }
  function parseDay(text) {
    var t = String(text == null ? "" : text).trim(), m;
    if (!t) return null;
    if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)) && valid(+m[1], +m[2], +m[3])) return { y: +m[1], m: +m[2], d: +m[3] };
    if ((m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/.exec(t)) && valid(+m[3], +m[2], +m[1])) return { y: +m[3], m: +m[2], d: +m[1] };
    return null;
  }
  function toUTC(d) { return Date.UTC(d.y, d.m - 1, d.d); }
  function fromUTC(ms) { var t = new Date(ms); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; }
  function daysBetween(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 864e5); }
  function addDays(d, n) { return fromUTC(toUTC(d) + n * 864e5); }
  function today(now) { var t = now || new Date(); return { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() }; }
  function cmp(a, b) { return toUTC(a) - toUTC(b); }

  function addYears(d, years) {
    var whole = Math.trunc(years), out = { y: d.y + whole, m: d.m, d: d.d };
    if (!valid(out.y, out.m, out.d)) out.d = 28;   // 29 Feb
    return addDays(out, Math.round((years - whole) * 365.25));
  }
  function addMonths(d, months) {
    var t = d.m - 1 + months, y = d.y + Math.floor(t / 12), m = ((t % 12) + 12) % 12 + 1;
    var days = [d.d, 30, 29, 28];
    for (var i = 0; i < days.length; i++) if (valid(y, m, days[i])) return { y: y, m: m, d: days[i] };
    return { y: y, m: m, d: 28 };
  }
  function num(v) {
    if (v == null) return null;
    var t = String(v).replace(",", ".").replace("€", "").trim();
    if (!t || isNaN(Number(t))) return null;
    return Number(t);
  }

  // ------------------------------------------------------------ warranty and upkeep (same rules as vault.py)

  function category(dev) { return CATEGORIES[dev.category] ? dev.category : "other"; }

  function warrantyYears(dev) {
    var own = num(dev.warranty_years);
    if (own) return [own, "papers"];
    var brand = String(dev.brand || "").trim().toLowerCase(), cat = category(dev);
    for (var i = 0; i < BRAND_WARRANTY.length; i++) {
      var b = BRAND_WARRANTY[i];
      if (b[0] === cat && brand.indexOf(b[1]) >= 0) return [b[2], "maker"];
    }
    return [CATEGORIES[cat][2], "estimate"];
  }

  function warrantyEnd(dev) {
    var own = parseDay(dev.warranty_end);
    if (own) return [own, "papers"];
    var start = parseDay(dev.bought) || parseDay(dev.installed);
    if (!start) return [null, ""];
    var w = warrantyYears(dev);
    return [addYears(start, w[0]), w[1]];
  }

  function serviceMonths(dev) {
    var own = num(dev.service_months);
    if (own !== null) return Math.trunc(own);
    return CATEGORIES[category(dev)][3];
  }

  function lastDone(dev, task) {
    task = task || "service";
    var days = (dev.history || []).filter(function (h) { return (h.kind || "service") === task; })
      .map(function (h) { return parseDay(h.date); });
    if (task === "service") days.push(parseDay(dev.last_service));
    days = days.filter(Boolean).sort(cmp);
    return days.length ? days[days.length - 1] : null;
  }

  function tasks(dev, lang) {
    var en = lang === "en" ? 1 : 0, cat = category(dev);
    var list = [["service", ["Onderhoud", "Service"][en], serviceMonths(dev), (SERVICE_TIPS[cat] || ["", ""])[en]]];
    (EXTRA_TASKS[cat] || []).forEach(function (t) {
      var own = num(dev[t[4]]);
      list.push([t[0], t[1 + en], own !== null ? Math.trunc(own) : t[3], t[5 + en]]);
    });
    var start = parseDay(dev.installed) || parseDay(dev.bought);
    return list.filter(function (t) { return t[2] > 0; }).map(function (t) {
      var last = lastDone(dev, t[0]), base = last || start;
      return { task: t[0], label: t[1], months: t[2], tip: t[3], last: last, next: base ? addMonths(base, t[2]) : null };
    });
  }

  // "It came with the house" or "I don't know": no warranty countdown, and upkeep with no date to count from
  // is due now (unknown = do it and log it), so the cycle starts from the day it is logged.
  function dateUnknown(dev) {
    return (dev.date_known === "house" || dev.date_known === "unknown") && !parseDay(dev.installed) && !parseDay(dev.bought);
  }
  // A rough warranty end from "made or installed around YEAR" (only for the text, never a reminder).
  function roughEnd(dev) {
    var y = Math.trunc(num(dev.about_year) || 0);
    if (y < 1950 || y > 2100) return null;
    return y + warrantyYears(dev)[0];
  }

  function status(dev, day, lang) {
    var w = warrantyEnd(dev), todo = tasks(dev, lang), unknown = dateUnknown(dev);
    todo.forEach(function (t) {
      if (!t.next && unknown) { t.next = day; t.unknown = true; }
      t["in"] = t.next ? daysBetween(day, t.next) : null;
    });
    var svc = todo.filter(function (t) { return t.task === "service"; })[0];
    return { warranty_end: w[0], basis: w[1], days_left: w[0] ? daysBetween(day, w[0]) : null,
      next_service: svc ? svc.next : null, tasks: todo, unknown: unknown, rough_end: unknown ? roughEnd(dev) : null };
  }

  var MONTHS = {
    nl: ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
    en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  };
  function fmt(d, lang, noYear) {
    if (!d) return "";
    return d.d + " " + MONTHS[lang === "en" ? "en" : "nl"][d.m - 1] + (noYear ? "" : " " + d.y);
  }

  // What is coming up, soonest first: [{dev, kind: "warranty"|task, date, days, text}]
  function upcoming(data, day, lang, horizon) {
    var en = lang === "en", out = [];
    horizon = horizon == null ? WARN_DAYS[0] : horizon;
    (data.devices || []).forEach(function (dev) {
      var st = status(dev, day, lang), name = dev.name || (en ? "A device" : "Een apparaat");
      if (st.days_left !== null && st.days_left >= 0 && st.days_left <= horizon) {
        var sure = st.basis === "papers" ? "" : st.basis === "maker" ? (en ? " (maker's standard warranty)" : " (standaardgarantie van de fabrikant)")
          : (en ? " (an estimate: check your papers)" : " (een schatting: kijk in je papieren)");
        out.push({ dev: dev, kind: "warranty", date: st.warranty_end, days: st.days_left,
          text: en ? "The warranty on " + name + " ends " + (st.days_left === 0 ? "today" : "in " + st.days_left + " days") + ", on " + fmt(st.warranty_end, lang) + sure + ". Anything not working well? Report it to the seller or maker before then."
            : "De garantie op " + name + " loopt " + (st.days_left === 0 ? "vandaag" : "over " + st.days_left + " dagen") + " af, op " + fmt(st.warranty_end, lang) + sure + ". Werkt iets niet goed? Meld het vóór die tijd bij de verkoper of fabrikant." });
      }
      st.tasks.forEach(function (t) {
        if (t["in"] === null || t["in"] > SERVICE_WARN_DAYS) return;
        var late = t["in"] <= 0, text;
        if (t.unknown) text = en ? "Not known when " + name + " last had " + (t.task === "filters" ? "new filters" : "a service") + ": " + (t.task === "filters" ? "replace them" : "book one") + " now and log it, then ZonTijd keeps track."
          : "Niet bekend wanneer " + name + " voor het laatst " + (t.task === "filters" ? "nieuwe filters kreeg" : "onderhoud had") + ": " + (t.task === "filters" ? "vervang ze" : "plan een beurt") + " nu en noteer het, dan houdt ZonTijd het bij.";
        else if (t.task === "service") text = en ? (late ? name + " is due for its service (since " + fmt(t.next, lang, 1) + ")." : name + " is due for its service on " + fmt(t.next, lang, 1) + ": book it now.")
          : (late ? name + " moet een onderhoudsbeurt (sinds " + fmt(t.next, lang, 1) + ")." : name + " moet op " + fmt(t.next, lang, 1) + " een onderhoudsbeurt: plan hem nu in.");
        else if (t.task === "filters") text = en ? (late ? "Time for new filters in " + name + " (due " + fmt(t.next, lang, 1) + ")." : name + " needs new filters on " + fmt(t.next, lang, 1) + ": order them now.")
          : (late ? "Tijd voor nieuwe filters in " + name + " (sinds " + fmt(t.next, lang, 1) + ")." : name + " heeft op " + fmt(t.next, lang, 1) + " nieuwe filters nodig: bestel ze nu.");
        else text = name + ": " + t.label.toLowerCase() + " " + fmt(t.next, lang, 1) + ".";
        if (t.tip) text += " " + t.tip;
        out.push({ dev: dev, kind: t.task, date: t.next, days: t["in"], text: text });
      });
    });
    return out.sort(function (a, b) { return a.days - b.days; });
  }

  // ------------------------------------------------------------ calendar file (.ics): the reminders

  function icsText(s) {
    return String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }
  function fold(line) {   // RFC 5545: lines of at most 75 octets, continued with a space
    var out = [], cur = "", len = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i], code = line.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < line.length) ch += line[++i];
      var n = encodeURIComponent(ch).replace(/%../g, "x").length;
      if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; len = 0; }
      cur += ch; len += n;
    }
    out.push(cur);
    return out.join("\r\n ");
  }
  function icsDay(d) { return String(d.y) + pad(d.m) + pad(d.d); }

  // One calendar file with every warranty end and upkeep date, each with alarms beforehand. The UIDs stay
  // the same, so importing a newer file again updates the events in most calendar apps.
  function calendar(data, day, lang, stamp) {
    var en = lang === "en", L = [], now = stamp || new Date();
    var dtstamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    function alarm(days, text) {
      L.push("BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER;RELATED=START:-P" + days + "D", "DESCRIPTION:" + icsText(text), "END:VALARM");
    }
    function event(uid, d, summary, desc, rrule, alarms) {
      L.push("BEGIN:VEVENT", "UID:" + uid + "@zontijd.nl", "DTSTAMP:" + dtstamp,
        "DTSTART;VALUE=DATE:" + icsDay(d), "DTEND;VALUE=DATE:" + icsDay(addDays(d, 1)),
        "SUMMARY:" + icsText(summary), "DESCRIPTION:" + icsText(desc), "TRANSP:TRANSPARENT");
      if (rrule) L.push(rrule);
      alarms.forEach(function (a) { alarm(a, summary); });
      L.push("END:VEVENT");
    }
    L.push("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ZonTijd//Apparatenkluis//NL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
      "X-WR-CALNAME:" + (en ? "ZonTijd devices" : "ZonTijd apparaten"));
    var count = 0;
    (data.devices || []).forEach(function (dev) {
      var st = status(dev, day, lang), name = dev.name || (en ? "Device" : "Apparaat");
      if (st.warranty_end && st.days_left >= 0) {
        var basis = { papers: ["Volgens je papieren.", "From your papers."], maker: ["Standaardgarantie van de fabrikant.", "The maker's standard warranty."],
          estimate: ["Geschatte datum: kijk in je papieren.", "An estimated date: check your papers."] }[st.basis][en ? 1 : 0];
        event(dev.id + "-warranty", st.warranty_end, (en ? "Warranty ends: " : "Garantie loopt af: ") + name,
          basis + (en ? " Anything not working well? Report it to the seller or maker before this date."
            : " Werkt iets niet goed? Meld het vóór deze datum bij de verkoper of fabrikant.") +
          (dev.seller ? "\n" + (en ? "Seller: " : "Verkoper: ") + dev.seller : "") + (dev.serial && dev.serial.length <= 60 ? "\n" + (en ? "Serial: " : "Serienummer: ") + dev.serial : ""),
          "", WARN_DAYS.filter(function (w) { return w <= st.days_left; }));
        count++;
      }
      st.tasks.forEach(function (t) {
        if (!t.next) return;
        var first = t.next;   // a missed date moves to today, so the series doesn't start in the past
        if (cmp(first, day) < 0) first = day;
        event(dev.id + "-" + t.task, first, t.label + ": " + name,
          (en ? "Every " + t.months + " months." : "Elke " + t.months + " maanden.") + (t.tip ? " " + t.tip : "") +
          (en ? " Done? Log it in your ZonTijd device vault, then download this calendar again." : " Gedaan? Zet het in je ZonTijd-apparatenkluis en download de agenda opnieuw."),
          "RRULE:FREQ=MONTHLY;INTERVAL=" + t.months, cmp(first, day) > 0 ? [Math.min(SERVICE_WARN_DAYS, Math.max(1, daysBetween(day, first)))] : []);
        count++;
      });
    });
    L.push("END:VCALENDAR");
    return { text: L.map(fold).join("\r\n") + "\r\n", events: count };
  }

  // ------------------------------------------------------------ the zip backup (same layout as the phone's export)

  var CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) {
    var c = 0xffffffff;
    for (var i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function utf8(s) { return new TextEncoder().encode(s); }

  // entries: [{name, data: Uint8Array}] -> Uint8Array (stored, no compression: photos and PDFs are packed already)
  function zip(entries, when) {
    var t = when || new Date();
    var dosTime = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1);
    var dosDate = ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
    var parts = [], central = [], offset = 0;
    entries.forEach(function (e) {
      var name = utf8(e.name), data = e.data, crc = crc32(data);
      var h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
      h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      var c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(10, 0, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + data.length;
    });
    var size = central.reduce(function (s, p) { return s + p.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, size, true); end.setUint32(16, offset, true);
    var all = parts.concat(central, [new Uint8Array(end.buffer)]);
    var out = new Uint8Array(all.reduce(function (s, p) { return s + p.length; }, 0)), at = 0;
    all.forEach(function (p) { out.set(p, at); at += p.length; });
    return out;
  }

  // Uint8Array -> Promise<[{name, data}]>. Reads stored and deflated entries (the phone's zip is deflated).
  function unzip(u8) {
    var v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), e = -1;
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) return Promise.reject(new Error("not a zip file"));
    var n = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true), jobs = [];
    var dec = new TextDecoder();
    for (var k = 0; k < n; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) return Promise.reject(new Error("broken zip file"));
      var method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
      var nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
      var local = v.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      var start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      var raw = u8.subarray(start, start + csize);
      if (!/\/$/.test(name)) jobs.push(inflate(method, raw).then(function (nm) { return function (data) { return { name: nm, data: data }; }; }(name)));
      p += 46 + nlen + xlen + clen;
    }
    return Promise.all(jobs);
  }
  function inflate(method, raw) {
    if (method === 0) return Promise.resolve(raw.slice());
    if (method !== 8 || typeof DecompressionStream === "undefined") return Promise.reject(new Error("unsupported zip"));
    var stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  // ------------------------------------------------------------ ids and file names (same shape as vault.py)

  function newId() {
    var b = new Uint8Array(4);
    (typeof crypto !== "undefined" ? crypto : require("crypto").webcrypto).getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
  }
  function safeName(name) {
    var base = String(name || "").replace(/\\/g, "/").split("/").pop();
    base = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, "") || "file";
    return base.slice(-80);
  }
  function fileName(kind, original, when) {
    var t = when || new Date();
    return String(t.getFullYear()) + pad(t.getMonth() + 1) + pad(t.getDate()) + "-" + pad(t.getHours()) + pad(t.getMinutes()) + pad(t.getSeconds()) +
      "-" + kind + "-" + safeName(original);
  }
  function validFile(devId, name) { return /^[0-9a-f]{8}$/.test(devId || "") && safeName(name) === name; }

  // Clean up a vault.json from a zip: only known fields, ids the right shape.
  function cleanVault(raw) {
    var out = { devices: [], house: {} };
    if (!raw || !Array.isArray(raw.devices)) throw new Error("no devices list");
    var seen = {};
    raw.devices.forEach(function (d) {
      if (!d || typeof d !== "object") return;
      var id = /^[0-9a-f]{8}$/.test(d.id || "") && !seen[d.id] ? d.id : newId();
      seen[id] = 1;
      var dev = { id: id, key: String(d.key || ""), source: String(d.source || "you"), history: [], files: [] };
      FIELDS.forEach(function (f) { if (d[f] != null && d[f] !== "") dev[f] = String(d[f]).slice(0, 4000); });
      if (d.extra && typeof d.extra === "object") dev.extra = d.extra;
      (Array.isArray(d.history) ? d.history : []).forEach(function (h) {
        if (h && parseDay(h.date)) dev.history.push({ date: iso(parseDay(h.date)), kind: String(h.kind || "service").slice(0, 30), what: String(h.what || "").slice(0, 300), cost: String(h.cost || "").slice(0, 20) });
      });
      (Array.isArray(d.files) ? d.files : []).forEach(function (f) {
        if (f && validFile(id, f.name)) dev.files.push({ name: f.name, kind: String(f.kind || "file").slice(0, 30), added: String(f.added || "").slice(0, 10) });
      });
      out.devices.push(dev);
    });
    var h = raw.house || {};
    HOUSE_FIELDS.forEach(function (k) { if (h[k]) out.house[k] = String(h[k]).slice(0, 200); });
    return out;
  }

  // Cloud sync: join this browser's vault with the cloud copy. Devices are matched by id; a device in both
  // keeps this browser's version when it changed here since the last sync (preferLocal), else the cloud's.
  // gone = ids removed on any device, so a removed device doesn't come back from the other copy.
  function mergeVault(local, remote, gone, preferLocal) {
    var dead = {}, byId = {}, order = [], out = { devices: [], house: {} };
    (gone || []).forEach(function (id) { dead[id] = 1; });
    var r = cleanVault(remote), l = cleanVault(local);
    if (!preferLocal) l = { devices: [], house: {} };
    r.devices.forEach(function (d) { byId[d.id] = d; order.push(d.id); });
    l.devices.forEach(function (d) { if (!byId[d.id]) order.push(d.id); byId[d.id] = d; });
    order.forEach(function (id) { if (!dead[id]) out.devices.push(byId[id]); });
    out.house = preferLocal && Object.keys(l.house).length ? l.house : r.house;
    return out;
  }

  return {
    mergeVault: mergeVault,
    CATEGORIES: CATEGORIES, EXTRA_TASKS: EXTRA_TASKS, FIELDS: FIELDS, HOUSE_FIELDS: HOUSE_FIELDS, BASIS: BASIS,
    WARN_DAYS: WARN_DAYS, SERVICE_WARN_DAYS: SERVICE_WARN_DAYS,
    parseDay: parseDay, iso: iso, today: today, addYears: addYears, addMonths: addMonths, daysBetween: daysBetween, fmt: fmt,
    category: category, warrantyYears: warrantyYears, dateUnknown: dateUnknown, roughEnd: roughEnd, warrantyEnd: warrantyEnd, serviceMonths: serviceMonths,
    tasks: tasks, status: status, upcoming: upcoming, calendar: calendar,
    crc32: crc32, zip: zip, unzip: unzip, newId: newId, safeName: safeName, fileName: fileName, validFile: validFile, cleanVault: cleanVault
  };
});
