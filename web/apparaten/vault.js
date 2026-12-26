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
  var STREET_DAYS = 60;                      // ask the neighbours this long before a service: that takes longer than one visit
  var HOMES_MAX = 50;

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
  var HOUSE_FIELDS = ["name", "address", "postcode", "bag_id", "energy_label", "built", "homecheck_mail"];   // homecheck_mail "1" = the yearly email about /huischeck/
  var HOUSE_ID = "00000000";                 // the house itself in the email list, never a device
  var FIELDS = ["name", "category", "brand", "model", "serial", "installed", "bought", "price", "seller",
    "warranty_years", "warranty_end", "service_months", "filter_months", "last_service", "manual", "notes", "installer_status",
    "date_known", "about_year",
    "claim_check", "street_yearly", "replace_mail",   // email reminders switched on per device: "has the shop replied?" on this date; "1" = ask the street every year; "1" = 6 months before replacing is due on average
    "replace_cost"];   // what a new one would cost (euro)
  var SWITCHES = ["claim_check", "street_yearly", "replace_mail", "homecheck_mail"];   // email switches: never kept as "the other version"
  var OTHER_MAX = 20;                        // other: [{k: field, v: value}] on a device or the house = what lost when two browsers changed one field
  // The house-sitter card (/oppaskaart/): key -> longest text. Same tables as vault.py.
  var SITTER_FIELDS = { me_name: 80, me_phone: 40, second_name: 80, second_phone: 40, neighbour_name: 80, neighbour_phone: 40,
    address: 200, show_address: 1, water: 200, fuse: 200, gas: 200, boiler: 200, router: 200,
    no_heating: 600, no_hot_water: 600, no_power: 600, leak: 600, plants: 600, pets: 600, bins: 600, post: 600, asked: 1 };
  var SITTER_STEPS = ["no_heating", "no_hot_water", "no_power", "leak"];   // empty = "leave this one off", missing = the standard steps
  var SITTER_LISTS = { devices: [40, { id: 8, phone: 60 }], extra: [15, { name: 80, contact: 120 }] };   // key -> [most rows, {field: longest text}]
  var CHECK_ANSWERS = ["ok", "todo", "na", "skip"], CHECKS_MAX = 10;       // /huischeck/: one check per year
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

  // ------------------------------------------------------------ book a service: the ready-to-send email
  // Same text as booking.py on the phone (tests/test_booking.py checks both give the same email).

  var KIND_NL = { solar_inverter: "omvormer", solar_gateway: "zonnepanelen-gateway", solar_panels: "zonnepanelen",
    battery: "thuisbatterij", boiler: "cv-ketel", heat_pump: "warmtepomp", ev_charger: "laadpaal", energy_meter: "energiemeter",
    ventilation: "ventilatie-unit (WTW)", floor_heating: "vloerverwarming", dishwasher: "vaatwasser", washer: "wasmachine",
    dryer: "droger", fridge: "koelkast / vriezer", oven: "oven / kookplaat", other: "apparaat" };
  var TASK_WORDS = { service: ["onderhoudsbeurt", "service"], filters: ["nieuwe filters", "new filters"] };
  var LAST_WORDS = { service: ["Laatste onderhoudsbeurt", "Last service"], filters: ["Laatste filterwissel", "Filters last changed"] };
  var LONG_MONTHS = {
    nl: ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"],
    en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
  };
  var EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
  var SITE = "https://zontijd.nl";
  function longDay(d, lang) { return d ? d.d + " " + LONG_MONTHS[lang === "en" ? "en" : "nl"][d.m - 1] + " " + d.y : ""; }
  function kindText(cat, nl) {
    if (nl) return KIND_NL[cat] || "apparaat";
    var l = CATEGORIES[cat][1];
    return l.length > 1 && /[A-Z]/.test(l[1]) ? l : l.charAt(0).toLowerCase() + l.slice(1);
  }
  function recipient(dev) {
    var f = ["seller", "notes"];
    for (var i = 0; i < f.length; i++) { var m = EMAIL.exec(dev[f[i]] || ""); if (m) return m[0]; }
    return "";
  }
  // Upkeep due now or within SERVICE_WARN_DAYS (the same window as the reminders).
  function dueTasks(dev, day) {
    return status(dev, day, "en").tasks.filter(function (t) { return t["in"] !== null && t["in"] <= SERVICE_WARN_DAYS; });
  }

  // "Samen met de straat": the service (not a filter order) that is overdue or due within STREET_DAYS, or null.
  function streetTask(dev, day) {
    return status(dev, day, "en").tasks.filter(function (t) { return t.task === "service" && t["in"] !== null && t["in"] <= STREET_DAYS; })[0] || null;
  }
  /* The message to the neighbours, to share in your own WhatsApp group. by = answer before this day (default: in 7 days).
     Only the kind of device and the month: never a name, address, serial number or installer. */
  function streetMessage(dev, day, lang, by) {
    var nl = lang !== "en", cat = category(dev), kind = cat === "ventilation" ? (nl ? "ventilatie-unit" : "ventilation unit") : kindText(cat, nl);
    var t = streetTask(dev, day), soon = !t || t.unknown || !t.next || t["in"] <= 0, many = cat === "solar_panels";
    var when = soon ? (nl ? "binnenkort" : "soon") : "in " + LONG_MONTHS[nl ? "nl" : "en"][t.next.m - 1], until = longDay(by || addDays(day, 7), nl ? "nl" : "en");
    return nl ? "Hoi buren! Onze " + kind + (many ? " hebben " : " heeft ") + when + " onderhoud nodig. Ik vraag een groepsprijs aan. Wie doet mee? Reageer vóór " + until +
        " met je huisnummer en het merk. Je zit nog nergens aan vast.\n\nZelf bijhouden wanneer iets onderhoud nodig heeft? Gratis: " + SITE + "/apparaten/"
      : "Hi neighbours! Our " + kind + (many ? " need" : " needs") + " a service " + when + ". I'm asking for a group price. Who wants to join? Reply before " + until +
        " with your house number and the brand. You're not committed to anything yet.\n\nWant to keep track of when things need a service? Free: " + SITE + "/apparaten/";
  }
  function whatsapp(text) { return "https://wa.me/?text=" + encodeURIComponent(text); }
  function homesOf(v) { var n = Math.trunc(num(v) || 0); return n >= 2 ? Math.min(n, HOMES_MAX) : 0; }

  /* The reminders switched on per device, for the email reminder list (Plus): [[kind, date]].
     claim: until a week after its date. street: the next service; logging a service moves it along. */
  function extraReminders(dev, day) {
    var out = [], check = parseDay(dev.claim_check), t = tasks(dev, "en").filter(function (x) { return x.task === "service"; })[0];
    if (check && daysBetween(check, day) <= 7) out.push(["claim", check]);
    if (dev.street_yearly === "1" && t && t.next) out.push(["street", t.next]);
    return out;
  }

  // {to, subject, body, tips, due}. tips are for the owner, not part of the email.
  // you: optional {name, phone, address, dates}; what is missing becomes a [placeholder].
  // With {homes: 2 or more, brands} it asks a group price for the street instead of planning one visit.
  function booking(dev, day, lang, house, you) {
    var nl = lang !== "en", L = nl ? "nl" : "en", k = nl ? 0 : 1;
    var y = {}; you = you || {};
    ["name", "phone", "address", "dates"].forEach(function (f) { y[f] = String(you[f] || "").trim(); });
    var st = status(dev, day, "en"), all = st.tasks;
    var todo = all.filter(function (t) { return t["in"] !== null && t["in"] <= SERVICE_WARN_DAYS; }), due = todo.length > 0;
    var serviceTask = all.filter(function (t) { return t.task === "service"; }), homes = serviceTask.length ? homesOf(you.homes) : 0;
    if (!todo.length || homes) { todo = serviceTask; if (!todo.length) todo = all; }
    var names = todo.map(function (t) { return t.task; });
    var service = names.indexOf("service") >= 0 || !names.length;
    var cat = category(dev), kind = kindText(cat, nl);
    var brand = String(dev.brand || "").trim(), model = String(dev.model || "").trim();
    var what = [brand, model].filter(Boolean).join(" ") || String(dev.name || "").trim() || kind;
    var serial = String(dev.serial || "").trim(); if (serial.length > 60) serial = "";
    var installed = parseDay(dev.installed), bought = parseDay(dev.bought);
    var seller = String(dev.seller || "").trim();
    var sellerName = seller ? seller.replace(new RegExp(EMAIL.source, "g"), "").replace(/^[ ,;<>()]+|[ ,;<>()]+$/g, "") : "";
    var gone = dev.installer_status === "gone";
    house = house || {};
    var where = y.address || [house.address, house.postcode].filter(Boolean).join(", ");
    var start = ["", ""];
    if (installed) start = [nl ? "Geïnstalleerd op" : "Installed on", longDay(installed, L)];
    else if (bought) start = [nl ? "Gekocht op" : "Bought on", longDay(bought, L)];
    else if (dev.date_known === "house") {
      var yr = String(dev.about_year || "").trim();
      start = [nl ? "Geïnstalleerd" : "Installed", (nl ? "zat al in het huis" : "came with the house") + (/^\d+$/.test(yr) ? (nl ? ", gemaakt rond " : ", made around ") + yr : "")];
    }
    function when(t) {
      if (t.unknown) return nl ? "laatste keer niet bekend" : "last time not known";
      if (!t.next) return "";
      var d = longDay(t.next, L);
      if (t["in"] <= 0) return (nl ? "nodig sinds " : "due since ") + d;
      if (t["in"] <= SERVICE_WARN_DAYS) return (nl ? "nodig op " : "due on ") + d;
      return (nl ? "volgende keer op " : "next on ") + d;
    }
    var needs = todo.map(function (t) {
      var w = when(t), word = (TASK_WORDS[t.task] || [t.label.toLowerCase(), t.label.toLowerCase()])[k];
      return word + " (" + (nl ? "elke " + t.months + " maanden" : "every " + t.months + " months") + ")" + (w ? ", " + w : "");
    });
    var lasts = todo.map(function (t) {
      return [(LAST_WORDS[t.task] || [t.label, t.label])[k], t.last ? longDay(t.last, L) : (nl ? "niet bekend" : "not known")];
    });
    var facts = [[nl ? "Apparaat" : "Device", what === kind ? what : what + ", " + kind], [nl ? "Serienummer" : "Serial number", serial], start]
      .concat(lasts, [[nl ? "Wat er nodig is" : "What is due", needs.join("; ")],
        [nl ? "Geïnstalleerd door" : "Installed by", gone && sellerName ? sellerName + (nl ? " (bestaat niet meer)" : " (no longer in business)") : ""],
        [nl ? "Adres" : "Address", where || (nl ? "[adres]" : "[address]")]]);
    var lines = facts.filter(function (f) { return f[0] && f[1]; }).map(function (f) { return "- " + f[0] + ": " + f[1]; });
    var greet = gone || !sellerName ? (nl ? "Geachte heer, mevrouw," : "Dear Sir or Madam,") : (nl ? "Beste " : "Dear ") + sellerName + ",";
    var intro = service ? (nl ? "Graag maak ik een afspraak voor onderhoud aan het volgende apparaat:" : "I would like to book a service for the following device:")
      : (nl ? "Mijn " + kind + " heeft nieuwe filters nodig. Het gaat om dit apparaat:" : "My " + kind + " needs new filters. This is the device:");
    if (homes) intro = nl ? "Graag vraag ik een groepsprijs aan voor onderhoud. Bij mij gaat het om dit apparaat:" : "I would like to ask for a group price for a service. In my home it is this device:";
    if (gone) {
      var who = sellerName ? " (" + sellerName + ")" : "";
      intro = (nl ? "Het bedrijf dat dit apparaat installeerde" + who + " bestaat niet meer. Daarom zoek ik een nieuw bedrijf voor het onderhoud. "
        : "The company that installed this device" + who + " is no longer in business, so I am looking for a new company to service it. ") + intro;
    }
    var dates = y.dates || (nl ? "[2 of 3 dagen die mij uitkomen]" : "[2 or 3 days that suit me]"), ask;
    if (service) {
      ask = nl ? "Kunt u een afspraak met mij inplannen? Deze dagen komen mij goed uit: " + dates + ". Laat u ook weten wat de beurt kost, of dat hij onder mijn onderhoudscontract valt?"
        : "Could you schedule a visit? These days suit me: " + dates + ". Could you also tell me what the service costs, or whether it falls under my service contract?";
      if (names.indexOf("filters") >= 0) ask += nl ? " Wilt u bij de beurt ook nieuwe filters plaatsen?" : " Could you also fit new filters during the visit?";
    } else ask = nl ? "Kunt u nieuwe filters leveren? Laat u weten welk type ik nodig heb en wat ze kosten. Komt u ze liever zelf vervangen, dan komen deze dagen mij goed uit: " + dates + "."
      : "Could you supply new filters? Please let me know which type I need and what they cost. If you'd rather come and replace them, these days suit me: " + dates + ".";
    if (homes) {
      var brands = String(you.brands || "").replace(/\s+/g, " ").trim().slice(0, 300);
      ask = nl ? "We zijn met " + homes + " woningen in dezelfde straat die onderhoud willen laten doen. Merken: " + (brands || "[merken en types]") + ". Wat is uw prijs per woning als u alles op één dag doet? Kunt u al deze merken onderhouden, en blijft de fabrieksgarantie daarbij geldig? Elke woning maakt zelf de afspraak en betaalt zelf."
        : "We are " + homes + " homes in the same street that want a service. Brands: " + (brands || "[brands and types]") + ". What is your price per home if you do them all on one day? Can you service all these brands, and does the maker's warranty stay valid? Each home makes its own appointment and pays its own bill.";
    }
    var paras = [greet, "", intro, ""].concat(lines, [""]);
    if (service && st.warranty_end && st.days_left !== null && st.days_left >= 0)
      paras.push(nl ? "Het apparaat valt nog onder de garantie (tot " + longDay(st.warranty_end, L) + "). Ik laat het onderhoud graag op tijd doen, zodat die blijft gelden."
        : "The device is still under warranty (until " + longDay(st.warranty_end, L) + "). I want the service done on time so the warranty stays valid.", "");
    paras.push(ask, "", nl ? "Met vriendelijke groet," : "Kind regards,", "", y.name || (nl ? "[uw naam]" : "[your name]"), y.phone || (nl ? "[telefoonnummer]" : "[phone number]"));
    var head = service ? (nl ? "Onderhoud inplannen: " : "Booking a service: ") + what : (nl ? "Nieuwe filters: " : "New filters: ") + what;
    if (homes) head = (nl ? "Groepsprijs voor onderhoud, " + homes + " woningen: " : "Group price for a service, " + homes + " homes: ") + what;
    var subject = head + (serial ? (nl ? ", serienummer " : ", serial ") + serial : "");
    var to = gone ? "" : recipient(dev), tips = [];
    if (gone) tips.push(nl ? "Je installateur is gestopt: elk erkend installatiebedrijf in de buurt kan het onderhoud doen. Zet hun e-mailadres bij 'Aan'. Tips: " + SITE + "/installateur-weg/"
      : "Your installer has stopped: any certified installer nearby can do the service. Put their email under 'To'. Tips: " + SITE + "/installateur-weg/");
    else if (!to) tips.push(nl ? "Geen e-mailadres van de installateur bekend: zet het bij 'Verkoper' (bijv. Zon BV, info@zonbv.nl), dan staat het er de volgende keer in."
      : "No installer email yet: add it under 'Seller' (e.g. Solar Ltd, info@solar.example) and it is filled in next time.");
    if (names.indexOf("filters") >= 0) tips.push(nl ? "Filters vervangen lukt meestal ook zelf: het type staat in de handleiding of op de unit." : "You can usually replace filters yourself: the type is in the manual or on the unit.");
    if (homes) tips.push(nl ? "Vergelijk de groepsprijs met je normale prijs, en kijk eerst in je eigen onderhoudscontract." : "Compare the group price with your normal price, and check your own service contract first.");
    tips.push(nl ? "Is het gedaan? Noteer het bij het apparaat, dan rekent ZonTijd de volgende keer uit." : "Done? Log it with the device and ZonTijd works out the next one.");
    return { to: to, subject: subject, body: paras.join("\n"), tips: tips, due: due };
  }
  function mailto(d) {
    return "mailto:" + encodeURIComponent(d.to || "").replace("%40", "@") + "?subject=" + encodeURIComponent(d.subject) + "&body=" + encodeURIComponent(d.body);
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

  function icsStamp(when) { return (when || new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, ""); }
  // One all-day event as .ics lines, with an alarm the given numbers of days beforehand.
  function icsEvent(uid, d, summary, desc, rrule, alarms, dtstamp) {
    var L = ["BEGIN:VEVENT", "UID:" + uid + "@zontijd.nl", "DTSTAMP:" + dtstamp,
      "DTSTART;VALUE=DATE:" + icsDay(d), "DTEND;VALUE=DATE:" + icsDay(addDays(d, 1)),
      "SUMMARY:" + icsText(summary), "DESCRIPTION:" + icsText(desc), "TRANSP:TRANSPARENT"];
    if (rrule) L.push(rrule);
    alarms.forEach(function (days) {
      L.push("BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER;RELATED=START:-P" + days + "D", "DESCRIPTION:" + icsText(summary), "END:VALARM");
    });
    return L.concat("END:VEVENT");
  }
  function icsFile(name, events) {
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ZonTijd//Apparatenkluis//NL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:" + name]
      .concat(events, "END:VCALENDAR").map(fold).join("\r\n") + "\r\n";
  }
  // A calendar file with one reminder (also used by /garantie/ and /huischeck/), once or every year.
  function reminder(uid, d, summary, desc, stamp, yearly) { return icsFile("ZonTijd", icsEvent(uid, d, summary, desc, yearly ? "RRULE:FREQ=YEARLY" : "", [0], icsStamp(stamp))); }

  // One calendar file with every warranty end and upkeep date, each with alarms beforehand. The UIDs stay
  // the same, so importing a newer file again updates the events in most calendar apps.
  function calendar(data, day, lang, stamp) {
    var en = lang === "en", L = [], dtstamp = icsStamp(stamp);
    function event(uid, d, summary, desc, rrule, alarms) { L = L.concat(icsEvent(uid, d, summary, desc, rrule, alarms, dtstamp)); }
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
          (en ? "\nBook it with a ready-made email to your installer: " : "\nPlan het met een kant-en-klare e-mail aan je installateur: ") + SITE + "/apparaten/#book-" + dev.id +
          (en ? "\nDone? Log it in your ZonTijd device vault, then download this calendar again." : "\nGedaan? Zet het in je ZonTijd-apparatenkluis en download de agenda opnieuw."),
          "RRULE:FREQ=MONTHLY;INTERVAL=" + t.months, cmp(first, day) > 0 ? [Math.min(SERVICE_WARN_DAYS, Math.max(1, daysBetween(day, first)))] : []);
        count++;
      });
    });
    return { text: icsFile(en ? "ZonTijd devices" : "ZonTijd apparaten", L), events: count };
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
    var id = Array.prototype.map.call(b, function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
    return id === HOUSE_ID ? newId() : id;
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
  /* more: {device: [names], house: [names]} = fields that only the house passport has (/huispaspoort/). */
  function cleanVault(raw, more) {
    var DF = FIELDS.concat((more && more.device) || []), HF = HOUSE_FIELDS.concat((more && more.house) || []);
    var out = { devices: [], house: {} };
    if (!raw || !Array.isArray(raw.devices)) throw new Error("no devices list");
    var seen = {};
    raw.devices.forEach(function (d) {
      if (!d || typeof d !== "object") return;
      var id = /^[0-9a-f]{8}$/.test(d.id || "") && d.id !== HOUSE_ID && !seen[d.id] ? d.id : newId();
      seen[id] = 1;
      var dev = { id: id, key: String(d.key || ""), source: String(d.source || "you"), history: [], files: [] };
      DF.forEach(function (f) { if (d[f] != null && d[f] !== "") dev[f] = String(d[f]).slice(0, 4000); });
      if (d.extra && typeof d.extra === "object") dev.extra = d.extra;
      var o = cleanOther(d.other, DF, dev);
      if (o.length) dev.other = o;
      (Array.isArray(d.history) ? d.history : []).forEach(function (h) {
        if (h && parseDay(h.date)) dev.history.push({ date: iso(parseDay(h.date)), kind: String(h.kind || "service").slice(0, 30), what: String(h.what || "").slice(0, 300), cost: String(h.cost || "").slice(0, 20) });
      });
      (Array.isArray(d.files) ? d.files : []).forEach(function (f) {
        if (f && validFile(id, f.name)) dev.files.push({ name: f.name, kind: String(f.kind || "file").slice(0, 30), added: String(f.added || "").slice(0, 10) });
      });
      out.devices.push(dev);
    });
    var h = raw.house || {};
    HF.forEach(function (k) { if (h[k]) out.house[k] = String(h[k]).slice(0, 200); });
    var ho = cleanOther(h.other, HF, out.house);
    if (ho.length) out.house.other = ho;
    var s = cleanSitter(raw.sitter), c = cleanChecks(raw.checks);
    if (s) out.sitter = s;
    if (c.length) out.checks = c;
    return out;
  }

  // When something was last changed: an ISO time in UTC, so two of them compare as text.
  function stamp(v) { return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(v || "") ? String(v) : ""; }
  // The house-sitter card: known keys only. A card with nothing but its time is a deleted card, so the deletion syncs too.
  function cleanSitter(raw) {
    if (!raw || typeof raw !== "object" || !stamp(raw.at)) return null;
    var out = { at: stamp(raw.at) }, k;
    for (k in SITTER_FIELDS) if (typeof raw[k] === "string" && (raw[k] || SITTER_STEPS.indexOf(k) >= 0)) out[k] = raw[k].slice(0, SITTER_FIELDS[k]);
    for (k in SITTER_LISTS) {
      var rows = (Array.isArray(raw[k]) ? raw[k] : []).map(function (r) {
        var row = {}, f = SITTER_LISTS[k][1];
        for (var x in f) if (r && typeof r[x] === "string" && r[x]) row[x] = r[x].slice(0, f[x]);
        return row;
      }).filter(function (r) { return k === "devices" ? /^[0-9a-f]{8}$/.test(r.id || "") : r.name || r.contact; }).slice(0, SITTER_LISTS[k][0]);
      if (rows.length) out[k] = rows;
    }
    return out;
  }
  // Yearly house checks [{year, at, items: {check: answer}}]: one per year (the newest), the last CHECKS_MAX years.
  function cleanChecks(raw) {
    var by = {};
    (Array.isArray(raw) ? raw : []).forEach(function (c) {
      if (!c || typeof c !== "object" || !stamp(c.at) || typeof c.year !== "number" || c.year % 1 || c.year < 2020 || c.year > 2100) return;
      var items = {}, n = 0, src = c.items && typeof c.items === "object" ? c.items : {};
      for (var k in src) if (/^[a-z_]{1,30}$/.test(k) && CHECK_ANSWERS.indexOf(src[k]) >= 0 && n < 40) { items[k] = src[k]; n++; }
      if (!by[c.year] || by[c.year].at < c.at) by[c.year] = { year: c.year, at: c.at, items: items };
    });
    return Object.keys(by).sort().slice(-CHECKS_MAX).map(function (y) { return by[y]; });
  }

  // "The other version" of a field: known fields only, and gone once the field has that value after all.
  function cleanOther(raw, names, now) {
    var seen = {};
    return (Array.isArray(raw) ? raw : []).filter(function (x) {
      if (!x || names.indexOf(x.k) < 0 || SWITCHES.indexOf(x.k) >= 0 || typeof x.v !== "string" || !x.v || x.v === now[x.k] || seen[x.k + "|" + x.v]) return false;
      return (seen[x.k + "|" + x.v] = true);
    }).slice(-OTHER_MAX).map(function (x) { return { k: x.k, v: x.v.slice(0, 4000) }; });
  }

  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  // The lists of a device, and what makes two items the same one.
  var LISTS = {
    history: function (h) { return JSON.stringify([h.date, h.kind, h.what || "", h.cost || ""]); },
    files: function (f) { return f.name; },
    other: function (x) { return x.k + "|" + x.v; }
  };
  // Every item with its own key; the same line twice in one list counts as two.
  function keyed(list, key) {
    var n = {}, by = {}, order = [];
    (list || []).forEach(function (x) { var k = key(x); n[k] = (n[k] || 0) + 1; k += "#" + n[k]; by[k] = x; order.push(k); });
    return { by: by, order: order };
  }
  /* Two versions of a list, item by item: a's order, then what only b has. base = the list both started from.
     An item from base that a (or b) no longer has is left out when aGone (or bGone) says that this side really removed it. */
  function joinList(name, base, a, b, aGone, bGone) {
    var B = keyed(base, LISTS[name]), A = keyed(a, LISTS[name]), M = keyed(b, LISTS[name]), out = [], added = false;
    A.order.forEach(function (k) { if (M.by[k] || !B.by[k] || !bGone) out.push(A.by[k]); });
    M.order.forEach(function (k) { if (!A.by[k] && (!B.by[k] || !aGone)) { out.push(M.by[k]); added = true; } });
    if (name === "history" && added) out = out.map(function (x, i) { return [x, i]; }).sort(function (x, y) { return x[0].date < y[0].date ? -1 : x[0].date > y[0].date ? 1 : x[1] - y[1]; }).map(function (x) { return x[0]; });
    return out;
  }
  // Did this side change or add something to a device since base? Only taking papers away doesn't count.
  function touched(base, d, names) {
    return names.concat("key", "source").some(function (k) { return (d[k] || "") !== (base[k] || ""); }) || !same(d.extra || {}, base.extra || {}) ||
      ["history", "files"].some(function (n) { var b = keyed(base[n], LISTS[n]).by; return keyed(d[n], LISTS[n]).order.some(function (k) { return !b[k]; }); });
  }

  /* Cloud sync, three ways: base = the vault at the last sync of this browser (null = none), remote = the cloud, local = this browser.
     Per device and per field, papers and history per item. -> {vault, twice: how many fields had two versions}
     - Removed on one side stays removed, unless the other side changed that device.
     - Changed on both sides: this browser's value, and the other one is kept in "other".
     - No base: both sides are joined and nothing is dropped.
     o.trust  false = the cloud copy may miss things without anyone having removed them (written by an older script)
     o.dirty  only without a base: false = this browser has nothing new, so the cloud's value goes first
     o.gone   ids that a person removed on some device
     o.fields the device fields the writer of the cloud copy knows
     o.more   extra field names, see cleanVault
     The house-sitter card and the yearly checks have their own rule: the newest wins, and a copy without them never deletes them. */
  function mergeSync(base, remote, local, o) {
    o = o || {};
    var r = cleanVault(remote, o.more), l = cleanVault(local, o.more), b = base ? cleanVault(base, o.more) : null, twice = 0, out = { devices: [], house: {} };
    var DF = FIELDS.concat((o.more && o.more.device) || []), HF = HOUSE_FIELDS.concat((o.more && o.more.house) || []);
    var trust = !!b && o.trust !== false, gone = o.gone || [];
    function byId(v) { var x = {}; (v ? v.devices : []).forEach(function (d) { x[d.id] = d; }); return x; }
    // One set of text fields; was = the base of this device, or null.
    function fields(names, was, rem, loc, into, known) {
      var lost = [];
      names.forEach(function (k) {
        var x = rem[k] || "", y = loc[k] || "", z = was ? was[k] || "" : null, v = y;
        var sure = trust && (!known || known.indexOf(k) >= 0);    // an empty field in the cloud copy means "emptied"
        if (x !== y) {
          if (z !== null && x === z) v = y;                                    // changed (or emptied) here only
          else if (z !== null && y === z && (x || sure)) { v = x; if (!sure && y) lost.push({ k: k, v: y }); }   // changed there only
          else if (!x || !y) v = x || y;                                       // filled in beats empty
          else { v = z === null && o.dirty === false ? x : y; lost.push({ k: k, v: v === x ? y : x }); }
        }
        if (v) into[k] = v;
      });
      lost = lost.filter(function (x) { return SWITCHES.indexOf(x.k) < 0; });
      var other = joinList("other", was && was.other, rem.other, loc.other, trust, true).concat(lost);
      twice += lost.length;
      other = cleanOther(other, names, into);
      if (other.length) into.other = other;
    }
    function device(was, rem, loc) {
      var d = { id: rem.id, key: loc.key || rem.key, source: loc.source || rem.source, history: [], files: [] }, k, ex = {};
      if (was && loc.source === was.source) d.source = rem.source;
      fields(DF, was, rem, loc, d, o.fields);
      var here = was && touched(was, loc, DF), there = was && touched(was, rem, DF);
      d.history = joinList("history", was && was.history, rem.history, loc.history, trust && !here, !!was && !there);
      d.files = joinList("files", was && was.files, rem.files, loc.files, trust && !here, !!was && !there);
      var we = (was && was.extra) || {}, re = rem.extra || {}, le = loc.extra || {};
      for (k in re) {
        if (k in le) ex[k] = was && same(le[k], we[k]) ? re[k] : le[k];
        else if (!(k in we && same(re[k], we[k]))) ex[k] = re[k];              // not removed here
      }
      for (k in le) if (!(k in re) && !(trust && k in we && same(le[k], we[k]))) ex[k] = le[k];
      if (Object.keys(ex).length) d.extra = ex;
      return d;
    }
    var B = byId(b), R = byId(r), L = byId(l);
    r.devices.forEach(function (d) {
      if (L[d.id]) out.devices.push(device(B[d.id] || null, d, L[d.id]));
      else if (!B[d.id] || touched(B[d.id], d, DF)) out.devices.push(d);           // new there, or removed here but changed there
    });
    l.devices.forEach(function (d) {
      if (R[d.id]) return;
      var was = B[d.id], left = was ? !touched(was, d, DF) && (trust || gone.indexOf(d.id) >= 0) : !b && o.dirty === false && gone.indexOf(d.id) >= 0;
      if (!left) out.devices.push(d);                                          // new here, or removed there but changed here
    });
    fields(HF, b ? b.house : null, r.house, l.house, out.house);
    var sitter = newest(l.sitter, r.sitter), checks = cleanChecks((l.checks || []).concat(r.checks || []));
    if (sitter) out.sitter = sitter;
    if (checks.length) out.checks = checks;
    return { vault: cleanVault(out, o.more), twice: twice };
  }
  function newest(a, b) { return !a ? b : !b ? a : a.at >= b.at ? a : b; }

  /* Two tabs on the same browser: put what this tab changed (mine against base, what it loaded) on top of what is stored
     now, field by field. Another tab's changes stay; when both changed the same field, the one saving now wins. */
  function mergeTab(base, stored, mine) {
    function fields(b, s, m) {
      var out = {}, k;
      b = b || {}; s = s || {}; m = m || {};
      for (k in m) {
        if (LISTS[k] && Array.isArray(m[k]) && k in s && !same(m[k], b[k]) && !same(s[k], b[k])) out[k] = joinList(k, b[k], s[k], m[k], true, true);
        else if (!same(m[k], b[k]) || !(k in b)) out[k] = m[k]; else if (k in s) out[k] = s[k];
      }
      for (k in s) if (!(k in m) && !(k in b)) out[k] = s[k];
      return out;
    }
    function byId(v) { var o = {}; ((v && v.devices) || []).forEach(function (d) { o[d.id] = d; }); return o; }
    var B = byId(base), S = byId(stored), M = byId(mine), out = { devices: [], house: fields(base.house, stored.house, mine.house) };
    mine.devices.forEach(function (d) {
      if (S[d.id]) out.devices.push(fields(B[d.id], S[d.id], d));
      else if (!B[d.id] || !same(B[d.id], d)) out.devices.push(d);      // new here, or removed elsewhere but changed here
    });
    stored.devices.forEach(function (d) { if (!M[d.id] && !B[d.id]) out.devices.push(d); });
    if (mine.sitter || stored.sitter) {
      var s = !mine.sitter || same(mine.sitter, base.sitter) ? stored.sitter : fields(base.sitter, stored.sitter, mine.sitter);
      if (s) { out.sitter = s; if (stored.sitter && stored.sitter.at > s.at) s.at = stored.sitter.at; }
    }
    var checks = cleanChecks((stored.checks || []).concat(mine.checks || []));
    if (checks.length) out.checks = checks;
    return JSON.parse(JSON.stringify(out));
  }

  return {
    mergeSync: mergeSync, lastDone: lastDone, OTHER_MAX: OTHER_MAX, mergeTab: mergeTab, cleanSitter: cleanSitter, cleanChecks: cleanChecks,
    SITTER_FIELDS: SITTER_FIELDS, SITTER_STEPS: SITTER_STEPS, SITTER_LISTS: SITTER_LISTS, CHECK_ANSWERS: CHECK_ANSWERS, CHECKS_MAX: CHECKS_MAX,
    CATEGORIES: CATEGORIES, EXTRA_TASKS: EXTRA_TASKS, FIELDS: FIELDS, HOUSE_FIELDS: HOUSE_FIELDS, HOUSE_ID: HOUSE_ID, BASIS: BASIS,
    WARN_DAYS: WARN_DAYS, SERVICE_WARN_DAYS: SERVICE_WARN_DAYS,
    parseDay: parseDay, iso: iso, today: today, addYears: addYears, addMonths: addMonths, addDays: addDays, daysBetween: daysBetween, fmt: fmt,
    category: category, warrantyYears: warrantyYears, dateUnknown: dateUnknown, roughEnd: roughEnd, warrantyEnd: warrantyEnd, serviceMonths: serviceMonths,
    tasks: tasks, status: status, upcoming: upcoming, calendar: calendar, reminder: reminder, booking: booking, dueTasks: dueTasks, streetTask: streetTask, extraReminders: extraReminders, streetMessage: streetMessage, whatsapp: whatsapp, STREET_DAYS: STREET_DAYS, HOMES_MAX: HOMES_MAX, mailto: mailto, longDay: longDay,
    crc32: crc32, zip: zip, unzip: unzip, newId: newId, safeName: safeName, fileName: fileName, validFile: validFile, cleanVault: cleanVault
  };
});
