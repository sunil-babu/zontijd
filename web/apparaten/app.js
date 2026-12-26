/* ZonTijd device vault on the website (/apparaten/). Devices, photos and papers are kept in this
   browser (IndexedDB). Reminders go into the visitor's own calendar as a .ics file; the backup is a zip in
   the same layout as the phone vault (vault.py), so the two can swap. The optional cloud backup
   (assets/backup.js) uploads them only encrypted with the visitor's recovery code: ZonTijd can't read them. */
(function () {
  "use strict";
  var V = window.ZV, ZT = window.ZT;
  var T = function (nl, en) { return ZT.T(nl, en); };
  var LANG = function () { return ZT.lang(); };
  var MAX_FILE = 20 * 1024 * 1024;
  var ICONS = { solar_inverter: "sun", solar_gateway: "sun", solar_panels: "sun", battery: "battery", boiler: "flame",
    heat_pump: "flame", ev_charger: "car", energy_meter: "bolt", ventilation: "home", floor_heating: "flame",
    dishwasher: "dish", washer: "washer", dryer: "dryer", fridge: "home", oven: "flame", other: "wrench" };
  // The quick picks shown first: what most Dutch homes with solar have.
  var QUICK = ["solar_panels", "solar_inverter", "boiler", "heat_pump", "ventilation", "ev_charger", "battery",
    "dishwasher", "washer", "dryer", "fridge", "oven", "energy_meter", "other"];
  var FILE_KINDS = { plate: ["typeplaatje", "type plate"], "type-plate": ["typeplaatje", "type plate"], invoice: ["factuur", "invoice"],
    warranty: ["garantiebewijs", "warranty certificate"], manual: ["handleiding", "manual"], report: ["onderhoudsrapport", "service report"],
    service: ["bon onderhoud", "service receipt"], receipt: ["bon", "receipt"], photo: ["foto", "photo"], file: ["bestand", "file"] };
  // What people can pick when they add papers; several files at once all get the kind picked.
  var PAPER_KINDS = ["invoice", "warranty", "manual", "report", "plate", "photo", "file"];
  // The cloud backup keeps each file encrypted as text, about 4/3 of its size: 50 MB holds about 37 MB of files,
  // and one file can be up to 15 MB stored, so about 11 MB before.
  var CLOUD_MB = 50, CLOUD_FILE = 15 * 1048576 * 3 / 4;

  var data = { devices: [], house: {} }, meta = {}, urls = [], openId = null;
  // Book a service: which devices have the email panel open, the days typed there, and edited drafts.
  var booking = {}, bookDates = {}, bookEdited = {};
  var street = {}, claimDay = {};   // open panels: {by, msg (edited), homes, brands} and the date from /garantie/; never stored
  // Reading papers (reader.js): per device, either busy {busy, pct, what} or done {fields, from} until confirmed.
  var reads = {}, R = window.ZR;
  var READ_KINDS = ["plate", "invoice", "warranty", "photo", "file"];
  // What reader.js finds, mapped to the device fields, in the order shown.
  var READ_FIELDS = [["brand", "brand", "Merk", "Brand"], ["model", "model", "Model / type", "Model / type"], ["serial", "serial", "Serienummer", "Serial number"],
    ["bought", "bought", "Gekocht op", "Bought"], ["installed", "installed", "Geïnstalleerd op", "Installed"], ["made_year", "about_year", "Gemaakt in (jaar)", "Made in (year)"],
    ["seller", "seller", "Verkoper / installateur", "Seller / installer"], ["price", "price", "Prijs (€)", "Price (€)"],
    ["warranty_years", "warranty_years", "Garantie (jaren)", "Warranty years"], ["warranty_end", "warranty_end", "Garantie tot", "Warranty ends"]];

  // ------------------------------------------------------------ storage (IndexedDB)

  // In store.js, shared with /oppaskaart/. A save puts only this tab's changes on top of what is stored.
  // While the example is open (EX) nothing is read from or written to the visitor's list: the made-up home is in memory only.
  var S = window.ZVStore, EX = false, mine = null, tool = null, isOpen = {};
  var guarded = function (fn, out) { return function () { return EX ? Promise.resolve(out) : fn.apply(null, arguments); }; };
  var tx = guarded(S.tx), get = guarded(S.get), put = guarded(S.put), del = guarded(S.del);
  function keepVault() { if (EX) return Promise.resolve(); return S.save(function () { return mine ? mine.data : data; }, function (v) { if (mine) mine.data = v; else adopt(v); }); }
  // Take over a vault that another tab changed too. Devices keep their object, because forms may still hold on to one.
  function adopt(next) {
    next.devices = next.devices.map(function (d) {
      var old = find(d.id), k;
      if (!old) return d;
      for (k in old) if (!(k in d)) delete old[k];
      for (k in d) old[k] = d[k];
      return old;
    });
    data = next;
  }
  function save() {
    meta.changed = new Date().toISOString();
    return keepVault().then(function () { return put("kv", "meta", meta); }).then(syncSoon);
  }
  function askPersist() {
    if (EX) return;
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  }

  // ------------------------------------------------------------ helpers

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function catLabel(k) { var c = V.CATEGORIES[k] || V.CATEGORIES.other; return LANG() === "en" ? c[1] : c[0]; }
  function catNote(k) { var c = V.CATEGORIES[k] || V.CATEGORIES.other; return LANG() === "en" ? c[5] : c[4]; }
  function basisLabel(b) { return (V.BASIS[b] || ["", ""])[LANG() === "en" ? 1 : 0]; }
  function find(id) { return data.devices.filter(function (d) { return d.id === id; })[0]; }
  function day() { return V.today(); }
  function flash(msg, ms) {
    var el = $("#vmsg"); el.textContent = msg; el.hidden = false;
    clearTimeout(flash.t); flash.t = setTimeout(function () { el.hidden = true; }, ms || 5000);
  }
  function download(name, blob) {
    var a = document.createElement("a"), u = URL.createObjectURL(blob);
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  }
  function kindLabel(k) { return (FILE_KINDS[k] || [k.replace(/-/g, " "), k.replace(/-/g, " ")])[LANG() === "en" ? 1 : 0]; }
  function logKinds(dev) {
    var extra = (V.EXTRA_TASKS[V.category(dev)] || []).map(function (t) { return [t[0], LANG() === "en" ? t[2] : t[1]]; });
    return [["service", T("Onderhoud", "Service")]].concat(extra, [["repair", T("Reparatie", "Repair")], ["note", T("Notitie", "Note")]]);
  }

  // Photos are made smaller (long side 1800 px, JPEG) so a phone's 5 MB pictures don't fill the browser.
  function shrink(file) {
    if (!/^image\/(jpeg|png|webp|heic|heif)/.test(file.type) || !window.createImageBitmap) return Promise.resolve(file);
    return createImageBitmap(file).then(function (bmp) {
      var k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (ok) { c.toBlob(function (b) { ok(b && b.size < file.size ? b : file); }, "image/jpeg", 0.84); });
    }).catch(function () { return file; });
  }
  function storeFile(dev, kind, file) {
    if (!file || !file.size) return Promise.resolve(0);
    if (file.size > MAX_FILE) { flash(T("Bestand te groot (max 20 MB): ", "File too big (max 20 MB): ") + file.name); return Promise.resolve(0); }
    return shrink(file).then(function (blob) {
      if (blob.size > CLOUD_FILE) flash(T(file.name + " is groter dan 11 MB: dat blijft alleen in deze browser, niet in de cloud-backup. Tip: zet bij een handleiding liever de link erin.",
        file.name + " is over 11 MB: it stays in this browser only, not in the cloud backup. Tip: for a manual, add the link instead."));
      var orig = file.name || "photo.jpg";
      if (blob !== file) orig = orig.replace(/\.[^.]+$/, "") + ".jpg";
      var name = V.fileName(kind, orig);
      for (var n = 2; (dev.files || []).some(function (f) { return f.name === name; }); n++) name = V.fileName(kind + n, orig);
      dev.files = dev.files || [];
      dev.files.push({ name: name, kind: kind, added: V.iso(day()) });
      return put("files", dev.id + "/" + name, blob).then(function () { return 1; });
    });
  }
  // Several photos or PDFs at once, one after the other (IndexedDB and the phone's memory stay calm).
  function storeFiles(dev, kind, files) {
    var n = 0;
    return Array.prototype.reduce.call(files || [], function (p, f) {
      return p.then(function () { return storeFile(dev, kind, f); }).then(function (k) { n += k || 0; });
    }, Promise.resolve()).then(function () { return n; });
  }
  function mb(n) { var v = n / 1048576; return (v >= 10 ? Math.round(v) : (Math.round(v * 10) / 10)).toString().replace(".", LANG() === "en" ? "." : ",") + " MB"; }
  function size(n) { return n >= 1048576 ? mb(n) : Math.max(1, Math.round(n / 1024)) + " kB"; }
  // Link into "Kapot? Wat nu?" (/garantie/), filled in from this device. After a # and not a ?, because a browser
  // never sends that part to the web server: the serial number and the shop stay in this browser.
  function claimLink(dev, toMaker) {
    var q = { id: dev.id, cat: V.category(dev), brand: dev.brand, model: dev.model, serial: dev.serial && dev.serial.length <= 60 ? dev.serial : "",
      start: (V.parseDay(dev.installed) || V.parseDay(dev.bought)) ? V.iso(V.parseDay(dev.installed) || V.parseDay(dev.bought)) : "",
      bought: V.parseDay(dev.bought) ? V.iso(V.parseDay(dev.bought)) : "", price: dev.price,
      years: dev.warranty_years, end: dev.warranty_end, seller: dev.seller, to: toMaker ? "maker" : "",
      made: dev.about_year && /^\d{4}$/.test(String(dev.about_year).trim()) ? String(dev.about_year).trim() : "", house: dev.date_known === "house" ? "1" : "" };
    var parts = [];
    for (var k in q) if (q[k]) parts.push(k + "=" + encodeURIComponent(q[k]));
    return "../garantie/" + (parts.length ? "#" + parts.join("&") : "");
  }

  // ------------------------------------------------------------ rendering

  function chips(dev, st) {
    var out = "", lang = LANG();
    var yr = day().y;
    if (!st.warranty_end && st.unknown) out += '<span class="badge info">' + (dev.date_known === "house" ? T("Zat al in het huis", "Came with the house") : T("Datum onbekend", "Date unknown")) +
      (st.rough_end ? (st.rough_end < yr ? T(" · garantie zo goed als zeker voorbij", " · warranty almost surely over") : T(" · garantie misschien tot ca. ", " · warranty maybe until about ") + st.rough_end) : T(" · geen garantie-aftelling", " · no warranty countdown")) + "</span>" +
      (dev.about_year ? '<span class="badge info">' + T("ca. ", "about ") + Math.max(0, yr - Math.trunc(parseFloat(dev.about_year) || yr)) + T(" jaar oud", " years old") + "</span>" : "");
    else if (!st.warranty_end) out += '<span class="badge info">' + T("Garantie: vul een aankoop- of installatiedatum in", "Warranty: add a purchase or install date") + "</span>";
    else if (st.days_left < 0) out += '<span class="badge no">' + T("Garantie verlopen op ", "Warranty ended ") + V.fmt(st.warranty_end, lang) + "</span>";
    else out += '<span class="badge ' + (st.days_left <= V.WARN_DAYS[0] ? "maybe" : "yes") + '">' + T("Garantie tot ", "Warranty until ") + V.fmt(st.warranty_end, lang) + " · " + basisLabel(st.basis) + "</span>";
    st.tasks.forEach(function (t) {
      if (!t.next) return;
      if (t.unknown) { out += '<span class="badge maybe">' + esc(t.label) + T(": laatste keer onbekend, doe het nu en noteer het", ": last time unknown, do it now and log it") + "</span>"; return; }
      var soon = t["in"] <= V.SERVICE_WARN_DAYS;
      out += '<span class="badge ' + (soon ? "maybe" : "info") + '">' + esc(t.label) + " " + (t["in"] <= 0 ? T("nodig sinds ", "due since ") : T("volgende ", "next ")) + V.fmt(t.next, lang) + "</span>";
    });
    return out;
  }

  function field(label, name, value, type, hint, extra) {
    var t = type === "number" ? "text" : type || "text";
    return '<label class="f"><span>' + label + "</span><input class=\"in\" type=\"" + t + '" name="' + name + '" value="' + esc(value) + '"' +
      (type === "number" ? ' inputmode="decimal"' : "") + (hint ? ' placeholder="' + esc(hint) + '"' : "") + (extra || "") + "></label>";
  }

  function deviceForm(dev) {
    var d = dev || {}, cat = dev ? V.category(d) : "other";
    var opts = Object.keys(V.CATEGORIES).map(function (k) { return '<option value="' + k + '"' + (k === cat ? " selected" : "") + ">" + esc(catLabel(k)) + "</option>"; }).join("");
    var wy = V.warrantyYears({ category: cat, brand: d.brand });
    var svc = V.CATEGORIES[cat][3];
    return '<form class="vform" data-form="save"><input type="hidden" name="id" value="' + esc(d.id) + '">' +
      '<label class="f"><span>' + T("Soort", "Kind") + '</span><select class="in" name="category">' + opts + "</select></label>" +
      field(T("Naam", "Name"), "name", d.name, "text", T("bijv. Vaatwasser keuken", "e.g. Dishwasher kitchen")) +
      field(T("Merk", "Brand"), "brand", d.brand) +
      field(T("Model / type", "Model / type"), "model", d.model) +
      field(T("Serienummer", "Serial number"), "serial", d.serial) +
      '<label class="f"><span>' + T("Weet je wanneer het kwam?", "Do you know when it came?") + '</span><select class="in" name="date_known">' +
        [["", T("Ja, ik weet de datum", "Yes, I know the date")], ["house", T("Nee, het zat al in het huis", "No, it came with the house")], ["unknown", T("Nee, weet ik niet", "No, I don't know")]]
          .map(function (o) { return '<option value="' + o[0] + '"' + ((d.date_known || "") === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select></label>" +
      (d.date_known || d.about_year ? field(T("Gemaakt of geplaatst rond (jaar)", "Made or installed around (year)"), "about_year", d.about_year, "number", T("bijv. 2012", "e.g. 2012")) +
        '<p class="hint wide vyear">' + T("Tip: het bouwjaar staat vaak op het typeplaatje (de sticker), bij 'Bj', 'Baujahr', 'Prod. date' of 'Mfg'. Soms zit het jaar in het serienummer, zoals 1408 voor 2014 week 8. De installateur of het merk kan het ook opzoeken met het serienummer.",
          "Tip: the year is often on the type plate (the sticker), next to 'Bj', 'Baujahr', 'Prod. date' or 'Mfg'. Sometimes the year is in the serial number, like 1408 for 2014 week 8. An installer or the maker can also look it up from the serial number.") + "</p>" : "") +
      field(T("Geïnstalleerd op", "Installed"), "installed", d.installed, "date") +
      field(T("Gekocht op", "Bought"), "bought", d.bought, "date") +
      field(T("Prijs (€)", "Price (€)"), "price", d.price, "number") +
      field(T("Een nieuwe kost nu ongeveer (€)", "A new one costs about (€)"), "replace_cost", d.replace_cost, "number") +
      field(T("Verkoper / installateur", "Seller / installer"), "seller", d.seller, "text", T("naam, e-mail", "name, email")) +
      '<label class="f"><span>' + T("Bestaat de installateur nog?", "Is the installer still in business?") + '</span><select class="in" name="installer_status">' +
        '<option value="">' + T("Ja, of weet ik niet", "Yes, or not sure") + "</option>" +
        '<option value="gone"' + (d.installer_status === "gone" ? " selected" : "") + ">" + T("Nee, gestopt of failliet", "No, stopped or bankrupt") + "</option></select></label>" +
      field(T("Garantie (jaren)", "Warranty years"), "warranty_years", d.warranty_years, "number", wy[0] + " (" + basisLabel(wy[1]) + ")") +
      field(T("Garantie tot", "Warranty ends"), "warranty_end", d.warranty_end, "date") +
      field(T("Onderhoud elke (maanden)", "Service every (months)"), "service_months", d.service_months, "number", svc ? String(svc) : T("geen", "none")) +
      (cat === "ventilation" ? field(T("Filters elke (maanden)", "Filters every (months)"), "filter_months", d.filter_months, "number", "6") : "") +
      field(T("Handleiding (link)", "Manual (link)"), "manual", d.manual, "url", "https://") +
      '<label class="f wide"><span>' + T("Notities", "Notes") + '</span><textarea class="in" name="notes" rows="2">' + esc(d.notes) + "</textarea></label>" +
      '<div class="wide row"><button class="btn ghost sm" type="submit">' + (dev ? T("Opslaan", "Save changes") : T("Toevoegen", "Add device")) + "</button></div></form>";
  }

  // ------------------------------------------------------------ reading type plates and invoices (reader.js)

  function readable(dev) {
    return (dev.files || []).filter(function (f) { return READ_KINDS.indexOf(f.kind) >= 0 && /\.(pdf|jpe?g|png|webp)$/i.test(f.name); });
  }
  function readFrom(kind) {
    return { plate: T("je typeplaatje", "your type plate"), invoice: T("je factuur", "your invoice"), warranty: T("je garantiebewijs", "your warranty certificate") }[kind] ||
      T("je papieren", "your papers");
  }
  function same(a, b) { return String(a || "").replace(/[\s.,€-]/g, "").toLowerCase() === String(b || "").replace(/[\s.,€-]/g, "").toLowerCase(); }
  function suggestions(dev, found) {
    return READ_FIELDS.filter(function (f) { return found[f[0]] && !same(found[f[0]], dev[f[1]]); }).map(function (f) {
      return { key: f[1], label: T(f[2], f[3]), value: found[f[0]], now: dev[f[1]] || "", date: /^(bought|installed|warranty_end)$/.test(f[1]) };
    });
  }
  function readBox(dev) {
    var r = reads[dev.id];
    if (!r) return "";
    var id = esc(dev.id);
    if (r.busy) return '<div class="vread" id="r-' + id + '" role="status"><p class="vptitle">' + T("Bezig met lezen: ", "Reading ") + esc(r.what) + "…</p>" +
      '<div class="vbar"><i style="width:' + Math.round(r.pct * 100) + '%"></i></div><p class="hint vrstage">' + esc(r.stage || "") + "</p></div>";
    var close = '<button type="button" class="btn ghost sm" data-readclose="' + id + '">' + T("Sluiten", "Close") + "</button>";
    if (r.error) return '<div class="vread"><p>' + T("Lezen lukte niet", "Couldn't read it") + " (" + esc(r.error) + "). " +
      T("Je papier is wel bewaard. Probeer het later opnieuw, of vul de gegevens zelf in.", "Your paper is saved. Try again later, or fill in the details yourself.") + '</p><p class="vracts">' + close + "</p></div>";
    var rows = suggestions(dev, r.fields);
    if (!rows.length) return '<div class="vread"><p><b>' + (Object.keys(r.fields).length ? T("Alles klopt al.", "Everything already matches.") : T("Ik kon er geen gegevens uit halen.", "I couldn't find any details in it.")) + "</b> " +
      (Object.keys(r.fields).length ? T("Wat in " + readFrom(r.from) + " staat, staat al bij dit apparaat.", "What's in " + readFrom(r.from) + " is already on this device.")
        : T("Tip: fotografeer het plaatje recht van voren, scherp en met goed licht (geen flits op glimmende stickers), of kies een PDF van de factuur.",
          "Tip: take the photo straight on, sharp and in good light (no flash on shiny stickers), or pick the invoice as a PDF.")) + '</p><p class="vracts">' + close + "</p></div>";
    return '<div class="vread" id="r-' + id + '"><p class="vptitle">' + T("Gelezen uit " + readFrom(r.from) + ". Klopt dit?", "Read from " + readFrom(r.from) + ". Is this right?") + "</p>" +
      '<p class="hint">' + T("Vink aan wat je wilt invullen. Pas het eerst aan als het niet klopt; computers lezen soms een 0 als O.",
        "Tick what you want to fill in. Fix it first if it's wrong; computers sometimes read a 0 as an O.") + "</p>" +
      '<div class="vrows" data-readform="' + id + '">' + rows.map(function (s) {
        return '<div class="vrow"><label class="vrcheck"><input type="checkbox" data-use="' + s.key + '"' + (s.now ? "" : " checked") + "><span>" + esc(s.label) + "</span></label>" +
          '<input class="in" data-val="' + s.key + '" type="' + (s.date ? "date" : "text") + '" value="' + esc(s.value) + '" aria-label="' + esc(s.label) + '">' +
          (s.now ? '<small class="vrnow">' + T("Nu: ", "Now: ") + esc(s.date && V.parseDay(s.now) ? V.fmt(V.parseDay(s.now), LANG()) : s.now) + T(" (blijft staan als je niet aanvinkt)", " (kept unless you tick it)") + "</small>" : "") + "</div>";
      }).join("") + "</div>" +
      '<p class="vracts"><button type="button" class="btn ghost sm" data-readapply="' + id + '">' + ZT.icon("check") + T("Invullen", "Fill in") + "</button>" + close + "</p></div>";
  }
  function readProgress(id, stage, pct) {
    var r = reads[id]; if (!r || !r.busy) return;
    r.pct = Math.max(r.pct || 0, pct);
    r.stage = stage === "load" ? T("Leeshulp laden (alleen de eerste keer, een paar MB). Je papier blijft op dit apparaat.", "Loading the reader (first time only, a few MB). Your paper stays on this device.")
      : T("Tekst herkennen…", "Recognising text…");
    var el = document.querySelector("#r-" + id + " .vbar i"), st = document.querySelector("#r-" + id + " .vrstage");
    if (el) el.style.width = Math.round(r.pct * 100) + "%";
    if (st) st.textContent = r.stage;
  }
  // Read papers one after the other and put what they say side by side with the device's own details.
  function readPapers(dev, items) {
    if (!R || !items.length) return Promise.resolve();
    var found = {}, from = items[0].kind, first = true, failed = "";
    reads[dev.id] = { busy: true, pct: 0, what: readFrom(from) };
    render();
    return items.reduce(function (p, it, i) {
      return p.then(function () {
        reads[dev.id].what = readFrom(it.kind) + (items.length > 1 ? " (" + (i + 1) + "/" + items.length + ")" : "");
        return R.read(it.blob, function (stage, pct) { readProgress(dev.id, stage, (i + pct) / items.length); }).then(function (text) {
          var got = R.parse(text, it.kind).fields;
          if (got.bought || got.price) from = first ? it.kind : from;
          for (var k in got) if (!found[k]) found[k] = got[k];
          first = false;
        }, function (e) { failed = (e && e.message) || String(e); });
      });
    }, Promise.resolve()).then(function () {
      reads[dev.id] = Object.keys(found).length || !failed ? { fields: found, from: from } : { error: /load|fetch|network|import/i.test(failed) ? T("geen internet?", "no internet?") : failed };
      ZT.rep.count("vault-read");
      render();
      var box = document.getElementById("r-" + dev.id);
      if (box) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }
  function readStored(id) {
    var dev = find(id); if (!dev) return;
    var fs = readable(dev);
    Promise.all(fs.map(function (f) { return get("files", dev.id + "/" + f.name).then(function (b) { return b ? { blob: b, kind: f.kind } : null; }); }))
      .then(function (items) {
        items = items.filter(Boolean);
        // Type plates first, then bills: the plate names the device, the bill the date and price.
        items.sort(function (a, b) { return (a.kind === "plate" ? 0 : 1) - (b.kind === "plate" ? 0 : 1); });
        return readPapers(dev, items.slice(0, 4));
      });
  }
  function applyRead(id) {
    var dev = find(id), box = document.querySelector('[data-readform="' + id + '"]');
    if (!dev || !box) return;
    var done = [];
    box.querySelectorAll("[data-use]").forEach(function (c) {
      if (!c.checked) return;
      var k = c.dataset.use, v = String((box.querySelector('[data-val="' + k + '"]') || {}).value || "").trim().slice(0, 200);
      if (!v) return;
      dev[k] = v;
      done.push(c.parentNode.textContent.trim());
    });
    delete reads[id];
    if (!done.length) { render(); flash(T("Niets ingevuld.", "Nothing filled in.")); return; }
    return save().then(render).then(function () { flash(T("Ingevuld: ", "Filled in: ") + done.join(", ").toLowerCase() + "."); });
  }

  // ------------------------------------------------------------ book a service (the ready-to-send email)

  function you(id) {
    var y = meta.you || {};
    return { name: y.name || "", phone: y.phone || "", dates: bookDates[id] || "", homes: (street[id] || {}).homes || "", brands: (street[id] || {}).brands || "" };
  }
  function dueText(t) {
    if (t.unknown) return esc(t.label) + T(": laatste keer onbekend", ": last time not known");
    return esc(t.label) + " " + (t["in"] <= 0 ? T("nodig sinds ", "due since ") : T("nodig op ", "due on ")) + V.fmt(t.next, LANG());
  }
  function bookPanel(dev) {
    var id = esc(dev.id), d = V.booking(dev, day(), LANG(), data.house, you(dev.id)), y = you(dev.id), group = +y.homes >= 2;
    function inp(label, name, value, hint, type) {
      return '<label class="f"><span>' + label + '</span><input class="in" data-bk="' + name + '" value="' + esc(value) + '"' +
        (hint ? ' placeholder="' + esc(hint) + '"' : "") + (type ? ' type="' + type + '" autocomplete="' + (name === "name" ? "name" : "tel") + '"' : "") + "></label>";
    }
    return '<div class="vbook" data-bkpanel="' + id + '">' +
      '<p class="vbtitle"><b>' + (group ? T("Kant-en-klare aanvraag voor een groepsprijs", "A ready-made request for a group price") : T("Kant-en-klare e-mail om het onderhoud in te plannen", "A ready-made email to book the service")) + "</b>" +
      '<button type="button" class="vdel" data-bkclose="' + id + '" aria-label="' + esc(T("Sluiten", "Close")) + '" title="' + esc(T("Sluiten", "Close")) + '">' + ZT.icon("x") + "</button></p>" +
      '<p class="hint">' + T("Vul eerst je gegevens in, ze komen meteen in de tekst. Daarna kun je de tekst nog aanpassen.", "Fill in your details first, they go straight into the text. Then change the text if you like.") + "</p>" +
      '<div class="vbfields">' + inp(T("Je naam", "Your name"), "name", y.name, "", "text") + inp(T("Telefoon", "Phone"), "phone", y.phone, "", "tel") +
      (group ? "" : inp(T("Dagen die je uitkomen", "Days that suit you"), "dates", y.dates, T("bijv. di 13 jan ochtend, do 15 jan", "e.g. Tue 13 Jan morning, Thu 15 Jan"))) + "</div>" +
      '<label class="f"><span>' + T("Aan", "To") + '</span><input class="in" data-bkto type="email" value="' + esc(d.to) + '" placeholder="' + esc(T("e-mail van de installateur", "installer email")) + '"></label>' +
      '<label class="f"><span>' + T("Onderwerp", "Subject") + '</span><input class="in" data-bksub value="' + esc(d.subject) + '"></label>' +
      '<label class="f"><span>' + T("Bericht (pas aan wat je wilt)", "Message (change what you like)") + '</span><textarea class="in" data-bkbody rows="14">' + esc(d.body) + "</textarea></label>" +
      '<div class="vbacts"><a class="btn ghost sm" data-bkgo href="' + esc(V.mailto(d)) + '">' + ZT.icon("open") + T("Open in mijn mail-app", "Open in my mail app") + "</a>" +
      '<button type="button" class="btn ghost sm" data-bkcopy="' + id + '">' + ZT.icon("copy") + "<span>" + T("Kopieer de tekst", "Copy the text") + "</span></button>" +
      (V.streetTask(dev, day()) && !street[dev.id] ? streetButton(id) : "") + "</div>" +
      (d.tips.length ? '<div class="vbtips">' + d.tips.map(function (t) {
        return "<p>" + esc(t).replace(/https:\/\/zontijd\.nl\/installateur-weg\//, '<a class="textlink" href="../installateur-weg/">zontijd.nl/installateur-weg</a>') + "</p>";
      }).join("") + "</div>" : "") + "</div>";
  }
  // ------------------------------------------------------------ with your street: a message to the neighbours, then a group price
  // Only texts: the neighbours answer in their own WhatsApp group, so ZonTijd never sees who joins.
  function streetButton(id, plain) {
    return '<button type="button" class="' + (plain ? "textlink" : "btn ghost sm") + '" data-street="' + id + '">' + ZT.icon("home") + T("Vraag de straat ook", "Ask your street too") + "</button>";
  }
  function streetText(dev) {
    var s = street[dev.id];
    return s.msg != null ? s.msg : V.streetMessage(dev, day(), LANG(), V.parseDay(s.by));
  }
  function streetPanel(dev) {
    var id = esc(dev.id), s = street[dev.id], msg = streetText(dev);
    return '<div class="vbook vstreet" data-stpanel="' + id + '">' +
      '<p class="vbtitle"><b tabindex="-1">' + T("Samen met de straat", "With your street") + "</b>" +
      '<button type="button" class="vdel" data-stclose="' + id + '" aria-label="' + esc(T("Sluiten", "Close")) + '" title="' + esc(T("Sluiten", "Close")) + '">' + ZT.icon("x") + "</button></p>" +
      "<p><b>1 · " + T("Vraag wie er meedoet", "Ask who wants to join") + '</b></p><p class="hint">' + T("Deel dit in je buurtapp. De buren antwoorden daar, ZonTijd ziet niets.", "Share this in your neighbourhood group. They answer there, ZonTijd sees nothing.") + "</p>" +
      '<label class="f"><span>' + T("Reageren vóór", "Reply before") + '</span><input class="in" type="date" data-st="by" min="' + V.iso(day()) + '" value="' + esc(s.by) + '"></label>' +
      '<label class="f"><span>' + T("Bericht (pas aan wat je wilt)", "Message (change what you like)") + '</span><textarea class="in" data-st="msg" rows="7">' + esc(msg) + "</textarea></label>" +
      '<div class="vbacts"><a class="btn ghost sm" data-stwa target="_blank" rel="noopener" href="' + esc(V.whatsapp(msg)) + '">' + ZT.icon("chat") + T("Deel via WhatsApp", "Share on WhatsApp") + "</a>" +
      '<button type="button" class="btn ghost sm" data-stcopy="' + id + '">' + ZT.icon("copy") + "<span>" + T("Kopieer", "Copy") + "</span></button></div>" +
      "<p><b>2 · " + T("Vraag de groepsprijs", "Ask for the group price") + "</b></p>" +
      '<div class="vbfields"><label class="f"><span>' + T("Hoeveel woningen, met die van jou?", "How many homes, including yours?") + '</span><input class="in" data-st="homes" type="number" inputmode="numeric" min="2" max="' + V.HOMES_MAX + '" value="' + esc(s.homes) + '"></label>' +
      '<label class="f"><span>' + T("Welke merken? (optioneel)", "Which brands? (optional)") + '</span><input class="in" data-st="brands" maxlength="300" value="' + esc(s.brands) + '" placeholder="Remeha, Nefit, Vaillant"></label></div>' +
      '<p class="hint">' + T("Vul geen namen of adressen van buren in. Dit wordt niet bewaard.", "Don't fill in names or addresses of neighbours. This isn't kept.") + "</p>" +
      '<div class="vbacts"><button type="button" class="btn ghost sm" data-stmail="' + id + '"' + (+s.homes >= 2 ? "" : " disabled") + ">" + ZT.icon("doc") + T("Maak de groepsaanvraag", "Write the group request") + "</button></div>" +
      '<div class="vrem" data-rem="street" data-id="' + id + '"></div>' +
      '<p class="hint">' + T("ZonTijd krijgt hier niets voor.", "ZonTijd earns nothing from this.") + "</p>" +
      '<p class="hint" data-street-on><a href="../straatdeal/">' + T("Zonnepanelen, dakgoten of ramen? Bekijk de Straatdeal", "Solar panels, gutters or windows? See the street deal") + "</a></p></div>";
  }
  function streetOpen(id) {
    if (!find(id)) return;
    street[id] = street[id] || { by: V.iso(V.addDays(day(), 7)), msg: null, homes: "", brands: "" };
    render();
    var el = document.querySelector('[data-stpanel="' + id + '"]');
    if (el) { el.scrollIntoView({ block: "start", behavior: "smooth" }); el.querySelector("b").focus({ preventScroll: true }); }
  }
  function streetInput(el) {
    var panel = el.closest("[data-stpanel]"), id = panel.dataset.stpanel, dev = find(id), s = street[id], k = el.dataset.st;
    if (!dev || !s || !k) return;
    s[k] = el.value;
    if (k === "by") { s.msg = null; panel.querySelector('[data-st="msg"]').value = streetText(dev); }
    if (k === "by" || k === "msg") panel.querySelector("[data-stwa]").href = V.whatsapp(streetText(dev));
    else {
      panel.querySelector("[data-stmail]").disabled = !(+s.homes >= 2);
      var mail = document.querySelector('[data-bkpanel="' + id + '"]');
      if (mail) bookUpdate(mail, true);
    }
  }
  // The package block at the top: open the street panel of the device whose service is due first.
  function streetFirst() {
    var today = day(), best = data.devices.map(function (d) { return { d: d, t: V.streetTask(d, today) }; }).filter(function (x) { return x.t; })
      .sort(function (a, b) { return a.t["in"] - b.t["in"]; })[0];
    if (best) return streetOpen(best.d.id);
    flash(data.devices.length ? T("Nog geen onderhoud binnen 60 dagen. Zodra dat zo is, staat 'Vraag de straat ook' bij het apparaat.", "No service due within 60 days yet. Once there is, 'Ask your street too' appears with the device.")
      : T("Voeg eerst een apparaat toe dat onderhoud nodig heeft, zoals je ketel.", "First add a device that needs a service, such as your boiler."));
  }

  // ------------------------------------------------------------ the two email reminders you switch on per device (Plus)
  function mailState() {
    var pl = cloud && cloud.info && cloud.info();
    return !window.ZB || !cloud ? "" : !ZB.on() || !pl ? "cloud" : pl.plan === "free" ? "free" : pl.reminders ? "on" : "ready";
  }
  function claimBox(dev) {
    return '<div class="vbook" data-claim="' + esc(dev.id) + '"><p><b tabindex="-1">' + T("Wachten op antwoord van de winkel", "Waiting for the shop's reply") + "</b></p>" +
      '<div class="vrem" data-rem="claim" data-id="' + esc(dev.id) + '"></div></div>';
  }
  function drawRems() {
    drawFirst();      // its emails follow the same switch
    var st = mailState();
    document.querySelectorAll("[data-rem]").forEach(function (el) {
      var dev = find(el.dataset.id), claim = el.dataset.rem === "claim", h = ""; if (!dev) return;
      var id = esc(dev.id), set = claim ? !!V.parseDay(dev.claim_check) : dev.street_yearly === "1", live = set && st === "on";
      var date = claim ? dev.claim_check || claimDay[dev.id] || V.iso(V.addDays(day(), 14)) : "";
      var svc = V.status(dev, day(), LANG()), next = !claim && !svc.unknown && svc.next_service;
      if (claim) h += '<label class="f"><span>' + T("Datum waarop je antwoord verwacht", "Date by which you expect a reply") + '</span><input class="in" type="date" data-claimdate="' + id + '" min="' + V.iso(day()) + '" value="' + esc(date) + '"></label>';
      if (st === "free") h += ZB.upsell(claim ? "claim" : "street");
      else if (st === "cloud" || !st) h += '<p class="hint">' + (claim ? T("Met Plus mailen we je op deze dag als je nog niets hebt gehoord.", "With Plus we email you on this day if you have heard nothing yet.")
        : T("Met Plus mailen we je elk jaar 60 dagen vooraf om je straat weer te vragen.", "With Plus we email you every year, 60 days ahead, to ask your street again.")) + " " +
        T('Dat werkt via de <a href="#cloud">cloud-backup</a>.', 'It works through the <a href="#cloud">cloud backup</a>.') + "</p>";
      else if (live) h += "<p>" + (claim ? T("Staat aan: we mailen je op ", "On: we email you on ") + "<b>" + V.fmt(V.parseDay(dev.claim_check), LANG()) + "</b>."
        : T("Staat aan: we mailen je elk jaar 60 dagen voor het onderhoud", "On: we email you every year, 60 days before the service") + (next ? T(". Volgende beurt: ", ". Next service: ") + "<b>" + V.fmt(next, LANG()) + "</b>" : "") + ".") + "</p>";
      else h += '<p class="hint">' + (claim ? T("We mailen je op deze dag, met wat je dan kunt doen.", "We email you on this day, with what you can do then.")
        : T("We mailen je elk jaar 60 dagen voor het onderhoud om je straat weer te vragen.", "We email you every year, 60 days before the service, to ask your street again.")) +
        (st === "ready" ? " " + T("Hiermee zet je ook de gewone herinneringen per mail aan, over garantie en onderhoud. We bewaren daarvoor je e-mailadres, de datums en de namen van je apparaten.",
          "This also turns on the ordinary email reminders about warranty and service. For that we keep your email address, the dates and your devices' names.") : "") + "</p>" +
        '<div class="vbacts"><button type="button" class="btn ghost sm" data-remon="' + el.dataset.rem + '" data-id="' + id + '"' + (remBusy ? " disabled" : "") + ">" + ZT.icon("bell") +
        (claim ? T("Mail me als ik niets hoor", "Email me if I hear nothing") : T("Mail me elk jaar", "Email me every year")) + "</button></div>";
      if (set || claim) h += '<div class="vbacts"><button type="button" class="textlink" data-remoff="' + el.dataset.rem + '" data-id="' + id + '">' + (claim ? (set ? T("Opgelost", "Solved") : T("Sluiten", "Close")) : T("Zet uit", "Turn off")) + "</button></div>";
      if (remErr) h += '<p class="hint warn" role="alert">' + esc(remErr) + "</p>";
      el.innerHTML = h;
    });
  }
  function setRem(id, kind, on) {
    var dev = find(id), el = document.querySelector('[data-claimdate="' + id + '"]'); if (!dev) return;
    if (kind === "claim") {
      var d = on && V.parseDay(el && el.value);
      if (on && !d) return flash(T("Kies eerst een datum.", "Pick a date first."));
      if (d) dev.claim_check = V.iso(d); else delete dev.claim_check;
      delete claimDay[id];
    } else {
      var key = kind === "replace" ? "replace_mail" : "street_yearly";
      if (on) dev[key] = "1"; else delete dev[key];
    }
    var start = on && mailState() === "ready";
    save().then(function () { if (start) return mailRem(true); return pushReminders(); }).then(render)
      .then(function () { var b = kind === "replace" && document.querySelector('#first [data-id="' + id + '"][data-remon],#first [data-id="' + id + '"][data-remoff]'); if (b) b.focus({ preventScroll: true }); })
      .then(function () { if (!start) flash(on ? T("De mail staat aan.", "The email is on.") : T("De mail staat uit.", "The email is off.")); });
  }

  function bookUpdate(panel, fromField) {
    var id = panel.dataset.bkpanel, dev = find(id); if (!dev) return;
    var to = panel.querySelector("[data-bkto]"), sub = panel.querySelector("[data-bksub]"), body = panel.querySelector("[data-bkbody]");
    if (fromField && !bookEdited[id]) {
      var d = V.booking(dev, day(), LANG(), data.house, you(id));
      sub.value = d.subject; body.value = d.body;
    }
    panel.querySelector("[data-bkgo]").href = V.mailto({ to: to.value.trim(), subject: sub.value, body: body.value });
  }
  function bookInput(el) {
    var panel = el.closest("[data-bkpanel]"); if (!panel) return;
    var id = panel.dataset.bkpanel;
    if (el.dataset.bk) {
      if (el.dataset.bk === "dates") bookDates[id] = el.value;
      else {
        meta.you = meta.you || {}; meta.you[el.dataset.bk] = el.value.slice(0, 120);
        clearTimeout(bookInput.t); bookInput.t = setTimeout(function () { put("kv", "meta", meta); }, 600);   // this browser only
      }
      bookUpdate(panel, true);
    } else {
      if (el.hasAttribute("data-bksub") || el.hasAttribute("data-bkbody")) bookEdited[id] = true;
      bookUpdate(panel, false);
    }
  }
  function bookOpen(id) {
    if (!find(id)) return;
    booking[id] = true;
    render();
    var el = document.querySelector('[data-bkpanel="' + id + '"]');
    if (el) { el.scrollIntoView({ block: "start", behavior: "smooth" }); var f = el.querySelector('[data-bk="name"]'); if (f && !f.value) setTimeout(function () { f.focus({ preventScroll: true }); }, 400); }
  }
  function bookCopy(btn) {   // the email, or the message to the street
    var panel = btn.closest(".vbook"), mail = panel.querySelector("[data-bkbody]"), area = mail || panel.querySelector('[data-st="msg"]');
    var txt = (mail ? panel.querySelector("[data-bksub]").value + "\n\n" : "") + area.value;
    var done = function () { btn.querySelector("span").textContent = T("Gekopieerd", "Copied"); };
    var fallback = function () { area.select(); document.execCommand("copy"); done(); };
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(done, fallback); else fallback();
  }
  function bookFromHash() {
    if (location.hash === "#addtitle") { if (tool.at().s !== 1) tool.show(1); return; }
    if (location.hash === "#cloud") $("#kopie").open = true;
    var c = /^#claim-([0-9a-f]{8})-(\d{4}-\d{2}-\d{2})$/.exec(location.hash || "");   // from /garantie/: email me if I hear nothing
    if (c && find(c[1]) && V.parseDay(c[2])) {
      claimDay[c[1]] = c[2]; render();
      var box = document.querySelector('[data-claim="' + c[1] + '"]');
      if (box) { box.scrollIntoView({ block: "center" }); box.querySelector("b").focus({ preventScroll: true }); }
      return;
    }
    if (location.hash && !/^#(book|claim)-/.test(location.hash)) return ZT.openHash();   // #eerst, #score, #mailrem, #cloud: the parts are there only after the list is read
    var m = /^#(?:book|claim)-([0-9a-f]{8})/.exec(location.hash || "");
    if (m && find(m[1])) bookOpen(m[1]);
    else if (m) flash(T("Deze herinnering hoort bij een kluis in een andere browser. Open de link daar, of zet hier je backup terug.",
      "This reminder belongs to a vault in another browser. Open the link there, or restore your backup here."));
  }

  // One line under the name in the list.
  function shortState(st) {
    var due = st.tasks.filter(function (t) { return t["in"] !== null && t["in"] <= V.SERVICE_WARN_DAYS; })[0];
    if (due) return due.unknown ? T("Laatste onderhoud onbekend", "Last service unknown") : due["in"] <= 0 ? T("Onderhoud nodig", "Service due") : T("Onderhoud over ", "Service in ") + due["in"] + T(" dagen", " days");
    if (!st.warranty_end) return T("Garantie onbekend", "Warranty unknown");
    return (st.days_left < 0 ? T("Garantie voorbij sinds ", "Warranty over since ") : T("Garantie tot ", "Warranty until ")) + V.fmt(st.warranty_end, LANG());
  }

  function card(dev, today) {
    var st = V.status(dev, today, LANG()), lang = LANG(), cat = V.category(dev);
    var facts = [[T("Model", "Model"), dev.model], [T("Serienummer", "Serial"), dev.serial && dev.serial.length > 60 ? dev.serial.split(",").length + T(" serienummers", " serial numbers") : dev.serial],
      [T("Geïnstalleerd", "Installed"), dev.installed && V.fmt(V.parseDay(dev.installed), lang)], [T("Gekocht", "Bought"), dev.bought && V.fmt(V.parseDay(dev.bought), lang)],
      [T("Verkoper", "Seller"), dev.seller], [T("Prijs", "Price"), dev.price && "€ " + dev.price]].filter(function (f) { return f[1]; });
    var kinds = {}; logKinds(dev).forEach(function (k) { kinds[k[0]] = k[1]; });
    var hist = (dev.history || []).slice().reverse().map(function (h) {
      return "<li>" + esc(V.fmt(V.parseDay(h.date), lang)) + " · " + esc(kinds[h.kind || "service"] || h.kind) + (h.what ? " · " + esc(h.what) : "") + (h.cost ? " · €" + esc(h.cost) : "") + "</li>";
    }).join("");
    var files = (dev.files || []).map(function (f) {
      return '<span class="vfile"><button type="button" class="vopen" data-open="' + esc(dev.id) + '" data-name="' + esc(f.name) + '"><span class="thumb" data-thumb="' + esc(dev.id + "/" + f.name) + '">' + ZT.icon("doc") + "</span><span class=\"vfname\">" + esc(kindLabel(f.kind)) +
        '<small data-size="' + esc(dev.id + "/" + f.name) + '">' + esc(f.added ? V.fmt(V.parseDay(f.added), lang) : "") + "</small></span></button>" +
        '<button type="button" class="vdel" data-delfile="' + esc(dev.id) + '" data-name="' + esc(f.name) + '" aria-label="' + esc(T("Verwijder ", "Remove ") + kindLabel(f.kind)) + '" title="' + esc(T("Verwijderen", "Remove")) + '">' + ZT.icon("x") + "</button></span>";
    }).join("");
    if (/^https?:\/\//.test(dev.manual || "")) files += '<a class="vfile vopen" href="' + esc(dev.manual) + '" target="_blank" rel="noopener"><span class="thumb">' + ZT.icon("ext") + '</span><span class="vfname">' + T("handleiding online", "manual online") + "</span></a>";
    var papers = '<form class="vpapers" data-form="papers" onsubmit="return false"><input type="hidden" name="id" value="' + esc(dev.id) + '">' +
      '<p class="vptitle">' + T("Foto's en papieren", "Photos and papers") + "</p>" +
      (files ? '<div class="vfiles">' + files + "</div>" : '<p class="hint">' + T("Nog niets. Begin met een foto van het typeplaatje (de sticker op het apparaat) of de factuur: ZonTijd leest merk, model, serienummer en datum er zelf uit.",
        "Nothing yet. Start with a photo of the type plate (the sticker on the device) or the invoice: ZonTijd reads the brand, model, serial number and date from it.") + "</p>") +
      '<div class="vpadd"><select class="in sm" name="kind" aria-label="' + esc(T("Wat voeg je toe?", "What are you adding?")) + '">' +
      PAPER_KINDS.map(function (k) { return '<option value="' + k + '">' + esc(kindLabel(k).charAt(0).toUpperCase() + kindLabel(k).slice(1)) + "</option>"; }).join("") + "</select>" +
      '<label class="btn ghost sm vpick">' + ZT.icon("doc") + T("Kies foto's of PDF's", "Choose photos or PDFs") +
      '<input type="file" name="f" multiple accept="image/*,application/pdf" class="vhide"></label></div>' +
      '<p class="hint vptip">' + T("Je kunt er meerdere tegelijk kiezen. Een typeplaatje of factuur wordt hier in je browser gelezen; er gaat niets naar ZonTijd.",
        "You can pick several at once. A type plate or invoice is read here in your browser; nothing goes to ZonTijd.") + "</p>" +
      (!reads[dev.id] && readable(dev).length ? '<p class="vptip"><button type="button" class="textlink vreadbtn" data-readall="' + esc(dev.id) + '">' + ZT.icon("doc") +
        T("Gegevens uit je typeplaatje of factuur halen", "Fill in from your type plate or invoice") + "</button></p>" : "") +
      readBox(dev) + "</form>";
    var gone = dev.installer_status === "gone";
    var due = st.tasks.filter(function (t) { return t["in"] !== null && t["in"] <= V.SERVICE_WARN_DAYS; });
    var goneBox = gone ? '<div class="vgone"><p><b>' + T("Installateur gestopt of failliet?", "Installer stopped or bankrupt?") + "</b> " +
      T("De garantie van de fabrikant geldt meestal gewoon. Die claim je dan rechtstreeks bij het merk.", "The maker's warranty usually still applies. You then claim it from the brand directly.") + "</p>" +
      '<p class="vgacts"><a class="btn ghost sm" href="' + esc(claimLink(dev, true)) + '">' + ZT.icon("doc") + T("Schrijf het merk", "Write to the maker") + "</a>" +
      '<a class="textlink" href="../installateur-weg/">' + T("Wat kun je nog meer doen?", "What else can you do?") + "</a></p></div>" : "";
    var note = catNote(cat), askStreet = V.streetTask(dev, today) && !street[dev.id];
    var today_ = V.iso(today);
    var open = isOpen[dev.id] || openId === dev.id || booking[dev.id] || street[dev.id] || claimDay[dev.id] || reads[dev.id] || (dev.other && isOpen[dev.id] !== false);
    return '<details class="fold dev" data-dev="' + esc(dev.id) + '" id="d-' + esc(dev.id) + '"' + (open ? " open" : "") + '><summary><span class="tile">' + ZT.icon(ICONS[cat] || "wrench") + "</span><span>" + esc(dev.name) + "<small>" + shortState(st) +
      '</small></span></summary><div class="vcard"><p class="hint">' + esc(catLabel(cat)) + (dev.brand ? " · " + esc(dev.brand) : "") + (dev.source && dev.source !== "you" ? T(" · uit ", " · from ") + esc(dev.source) : "") + "</p>" +
      '<div class="vchips">' + chips(dev, st) + (gone ? '<span class="badge no">' + T("Installateur gestopt", "Installer stopped") + "</span>" : "") + "</div>" + otherBox(dev.id, dev) +
      (due.length && !booking[dev.id] ? '<div class="vdue"><p><b>' + due.map(dueText).join(" · ") + ".</b> " +
        T("Plan het in met een kant-en-klare e-mail aan je installateur: alle gegevens staan er al in.", "Book it with a ready-made email to your installer: all the details are already in it.") + "</p>" +
        '<p class="vgacts"><button type="button" class="btn ghost sm" data-book="' + esc(dev.id) + '">' + ZT.icon("doc") +
        (due.every(function (t) { return t.task === "filters"; }) ? T("Filters bestellen", "Order filters") : T("Onderhoud inplannen", "Book a service")) + "</button>" + (askStreet ? streetButton(esc(dev.id)) : "") + "</p></div>" : "") +
      (dev.claim_check || claimDay[dev.id] ? claimBox(dev) : "") + (street[dev.id] ? streetPanel(dev) : "") + (booking[dev.id] ? bookPanel(dev) : "") + goneBox +
      (facts.length ? "<dl>" + facts.map(function (f) { return "<dt>" + f[0] + "</dt><dd>" + esc(f[1]) + "</dd>"; }).join("") + "</dl>" : "") +
      papers +
      (note ? '<p class="hint">' + esc(note) + "</p>" : "") +
      (hist ? '<ul class="vhist">' + hist + "</ul>" : "") +
      '<details class="more"' + (openId === dev.id ? " open" : "") + "><summary>" + T("Gegevens aanvullen", "Fill in details") + "</summary>" + deviceForm(dev) + "</details>" +
      '<details class="more"><summary>' + T("Onderhoud of reparatie noteren", "Log upkeep or a repair") + "</summary>" +
      '<form class="vform" data-form="log"><input type="hidden" name="id" value="' + esc(dev.id) + '">' +
      field(T("Datum", "Date"), "date", today_, "date") +
      '<label class="f"><span>' + T("Wat", "What") + '</span><select class="in" name="kind">' + logKinds(dev).map(function (k) { return '<option value="' + k[0] + '">' + esc(k[1]) + "</option>"; }).join("") + "</select></label>" +
      field(T("Details", "Details"), "what", "", "text", T("bijv. jaarlijkse beurt, nieuw filter", "e.g. yearly service, new filter")) +
      field(T("Kosten (€)", "Cost (€)"), "cost", "", "number") +
      '<label class="f"><span>' + T("Bon", "Receipt") + '</span><input class="in" type="file" name="f_receipt" multiple accept="image/*,application/pdf"></label>' +
      '<div class="wide row"><button class="btn ghost sm" type="submit">' + T("Noteren", "Log it") + "</button></div></form></details>" +
      '<div class="vacts"><button type="button" class="textlink" data-sheet="' + esc(dev.id) + '">' + ZT.icon("doc") + T("Onderhoudsblad voor de installateur", "Service sheet for an installer") + "</button>" +
      (st.tasks.length && !due.length && !booking[dev.id] ? '<button type="button" class="textlink" data-book="' + esc(dev.id) + '">' + ZT.icon("bell") + T("Onderhoud inplannen (e-mail)", "Book a service (email)") + "</button>" : "") +
      (askStreet && !booking[dev.id] && !due.length ? streetButton(esc(dev.id), true) : "") +
      (gone ? "" : '<a class="textlink" href="' + esc(claimLink(dev, false)) + '">' + ZT.icon("wrench") + T("Kapot? Wat nu?", "Broken? What now?") + "</a>") +
      '<button type="button" class="textlink danger" data-remove="' + esc(dev.id) + '">' + ZT.icon("x") + T("Verwijderen", "Remove") + "</button></div></div></details>";
  }

  // ------------------------------------------------------------ house score (assets/engage.js score())
  // How complete and on time this house's paperwork is, worked out here from the vault and the numbers the
  // visitor gave the contract check and /jaar/. Stays in this browser (localStorage zt-score, for /vandaag/).
  function stored(k) { if (EX) return {}; try { return JSON.parse(localStorage.getItem(k) || "null") || {}; } catch (e) { return {}; } }
  function drawScore() {
    var el = $("#scorebox"); if (!el || !window.ZTEngage) return;
    var today = day(), c = stored("zt-contract"), y = stored("zt-year"), ids = {};
    var devs = data.devices.map(function (d) {
      var st = V.status(d, today, LANG()), n = d.name || catLabel(V.category(d)); ids[n] = ids[n] || d.id;
      return { name: n, dated: !!V.warrantyEnd(d)[0] || !!d.date_known, papers: !!(d.files || []).length,
        tasks: st.tasks.map(function (t) { return { label: t.label.toLowerCase(), known: !!t.last || (!!t.next && !t.unknown && t["in"] > 0), late: !t.unknown && t["in"] !== null && t["in"] <= 0 }; }) };
    });
    var mail = cloud && cloud.info && cloud.info();
    var s = ZTEngage.score(devs, { energy: +c.imp > 0, contract: !!c.type && c.type !== "unknown", end: !!c.end || c.type === "dynamic" || c.type === "variable", home: !!y.home,
      reminders: !!meta.cal || !!(mail && mail.reminders), backup: !!meta.backup || !!(window.ZB && ZB.on()) });
    var text = function (p) {
      var n = esc(p.name), dev = ids[p.name] ? "#d-" + ids[p.name] : "#addtitle";
      return { device: ["#addtitle", T("Voeg een apparaat toe", "Add a device")], date: [dev, n + T(": vul de aankoopdatum in", ": add the purchase date")],
        papers: [dev, n + T(": bewaar de factuur of een foto", ": keep the invoice or a photo")], last: [dev, n + T(": wanneer was de laatste keer ", ": when was the last ") + esc(p.task) + "?"],
        late: [dev, n + ": " + esc(p.task) + T(" is aan de beurt", " is due")], energy: ["../jaar/", T("Vul je stroom en gas per jaar in", "Fill in your yearly power and gas")],
        contract: ["../contract/#up", T("Vul in wat voor energiecontract je hebt", "Fill in what kind of energy contract you have")], end: ["../contract/#up", T("Vul de einddatum van je contract in", "Fill in your contract's end date")],
        home: ["../jaar/", T("Kies wat voor huis je hebt", "Pick what kind of home you have")], reminders: ["#cal", T("Zet de herinneringen in je agenda", "Put the reminders in your calendar")], backup: ["#backup", T("Maak een backup", "Make a backup")] }[p.key];
    };
    var t = s.total, R0 = 58, len = 2 * Math.PI * R0;
    var word = t >= 90 ? T("Alles op orde", "All in order") : t >= 65 ? T("Bijna op orde", "Nearly there") : t >= 30 ? T("Goed op weg", "Well on your way") : T("Een mooi begin", "A good start");
    if (!t) word = T("Hoe goed is jouw huis op orde?", "How well is your house in order?");
    el.innerHTML = '<div class="ring" role="img" aria-label="' + T("Huisscore ", "House score ") + t + T(" van 100", " out of 100") + '"><svg viewBox="0 0 132 132" aria-hidden="true"><circle cx="66" cy="66" r="58"/>' +
      (t ? '<circle class="v" cx="66" cy="66" r="58" stroke-dasharray="' + len.toFixed(1) + '" stroke-dashoffset="' + (len * (1 - t / 100)).toFixed(1) + '"/>' : "") + "</svg><b>" + t + "<small>" + T("van 100", "out of 100") + "</small></b></div>" +
      "<div><h2>" + word + "</h2><p>" + T("Je huisscore telt wat je hebt vastgelegd en of het onderhoud bij is. Het is geen energielabel.", "Your house score counts what you've recorded and whether upkeep is on time. It's not an energy label.") + "</p></div>" +
      (s.steps.length ? "<ul>" + s.steps.slice(0, 3).map(function (p) { var x = text(p); return '<li><a href="' + x[0] + '"><b>+' + p.pts + "</b><span>" + x[1] + "</span>" + ZT.icon("arrow") + "</a></li>"; }).join("") + "</ul>"
        : "<p>" + T("Niets meer te doen. Wij houden de datums in de gaten.", "Nothing left to do. We keep an eye on the dates.") + "</p>");
    if (!EX) try { localStorage.setItem("zt-score", JSON.stringify({ s: t })); } catch (e) {}
  }

  // One line about the yearly house check (/huischeck/). It has nothing to do with the score's points.
  function drawCheck() {
    var year = ZTHouse.yearOf(day()), now = ZTHouse.current(data.checks, year), r = ZTHouse.result(now && now.items);
    $("#hcline").innerHTML = ZT.icon("home") + "<span><b>" + T("Huischeck ", "House check ") + year + ": " +
      (r.finished ? ZTHouse.title(r, year, LANG()) : r.answered ? T("nog " + r.open.length + " punten", r.open.length + " items to go") : T("nog niet gedaan", "not done yet")) + ".</b> " +
      T("De huisscore telt je papieren, de huischeck loopt je huis zelf na.", "The house score counts your paperwork, the house check goes round the house itself.") +
      '</span><a class="textlink" href="../huischeck/">' + (r.finished ? T("Bekijk", "View") : r.answered ? T("Ga verder", "Carry on") : T("Doe de check", "Do the check")) + ZT.icon("arrow") + "</a>";
  }

  // ------------------------------------------------------------ "Wat gaat er eerst stuk?" (lifespan.js, eerst.js)
  // The 5-year plan is for a running Plus or Plus Live. No personal link in this browser = no question to the server.
  var ME = null, meWait = !!(window.ZTPlus && ZTPlus.token());
  if (meWait) ZTPlus.call("/api/me").then(function (r) { ME = r.ok ? r.body : null; meWait = false; drawFirst(); });
  function firstOpts() { return { lang: LANG(), icon: ZT.icon, plus: ZVFirst.active(ME), wait: meWait,
    lock: function () { return ZT.lock({ from: "eerst", line: ["Met Plus zie je de komende 5 jaar voor al je apparaten.", "With Plus you see the next 5 years for all your devices."] }); },
    mail: canReplace ? { state: mailState(), busy: remBusy, err: remErr } : null }; }
  function drawFirst() {
    var typing = document.activeElement, id = typing && typing.name === "replace_cost" && typing.closest("#first") && typing.id, text = id && typing.value, how = $("#first .ehow");
    var opened = how && how.open;
    $("#first").innerHTML = ZVFirst.html(data.devices, day(), firstOpts());
    if (opened) $("#first .ehow").open = true;
    if (id && (typing = document.getElementById(id))) { typing.value = text; typing.focus({ preventScroll: true }); }   // a sync may redraw while someone types
  }
  function onCost(form) {
    var dev = find(form.elements.id.value), v = form.elements.replace_cost.value.trim(), id = form.elements.replace_cost.id;
    if (!dev) return;
    if (v && ZVLife.euro(v) === null) { flash(T("Vul een bedrag in, zoals 1500.", "Fill in an amount, such as 1500.")); return; }
    if (v) dev.replace_cost = v; else delete dev.replace_cost;
    return save().then(render).then(function () {
      var el = document.getElementById(id); if (el) el.focus({ preventScroll: true });
      flash(T("Opgeslagen.", "Saved."));
    });
  }

  function render() {
    redraw = false;
    urls.forEach(URL.revokeObjectURL); urls = [];
    var today = day(), lang = LANG(), devs = data.devices.slice();
    devs.sort(function (a, b) {
      var x = V.status(a, today, lang).days_left, y = V.status(b, today, lang).days_left;
      return (x === null) - (y === null) || (x || 0) - (y || 0);
    });
    var up = V.upcoming(data, today, lang), n = up.length, book = up.filter(function (u) { return u.kind !== "warranty"; })[0];
    $("#count").textContent = !n ? T("Je hebt nu niets te doen", "Nothing to do right now") : n === 1 ? T("Je hebt 1 ding te doen", "You have 1 thing to do") : T("Je hebt " + n + " dingen te doen", "You have " + n + " things to do");
    $("#coming").innerHTML = (n ? up.map(function (u) { return [esc(u.dev.name) + ": " + (u.kind === "warranty" ? T("de garantie stopt", "the warranty ends") : u.kind === "filters" ? T("nieuwe filters", "new filters") : T("onderhoud", "service")) + (u.days > 0 ? T(" over " + u.days + (u.days === 1 ? " dag" : " dagen"), " in " + u.days + (u.days === 1 ? " day" : " days")) : ""), esc(u.text)]; })
      : [[T("Zet de datums in je agenda", "Put the dates in your calendar"), T("Dan krijg je op tijd een seintje.", "Then you get a nudge in time.")], [T("Bewaar je bonnen hier", "Keep your receipts here"), T("Tik op een apparaat en voeg een foto toe.", "Tap a device and add a photo.")], [T("Maak een reservekopie", "Make a backup"), T("Voor als je telefoon stukgaat.", "In case your phone breaks.")]])
      .map(function (x) { return "<li><b>" + x[0] + "</b><span>" + x[1] + "</span></li>"; }).join("");
    // One dark button: the email for the first job, the claim help when a warranty ends, or the calendar.
    var btn = $("#mainbtn");
    btn.dataset.book = book ? book.dev.id : ""; btn.dataset.claim = !book && n ? up[0].dev.id : "";
    btn.textContent = book ? T("Bekijk de e-mail", "See the email") : n ? T("Werkt het niet goed? Bekijk de e-mail", "Not working well? See the email") : T("Zet in mijn agenda", "Add to my calendar");
    var missing = devs.filter(function (d) { return !V.warrantyEnd(d)[0] && !d.date_known; }).length;
    $("#missing").hidden = !missing;
    $("#missing").textContent = missing ? T(missing + (missing === 1 ? " apparaat heeft" : " apparaten hebben") + " nog geen aankoop- of installatiedatum, dus ZonTijd weet niet wanneer de garantie afloopt. Tik op het apparaat, open 'Gegevens aanvullen' en vul de datum in (staat op de factuur). Weet je het niet, of zat het al in het huis? Kies dat daar.",
      missing + (missing === 1 ? " device has" : " devices have") + " no purchase or install date yet, so ZonTijd can't tell when the warranty ends. Tap the device, open 'Fill in details' and add the date (it's on the invoice). Don't know it, or did it come with the house? Pick that there instead.") : "";

    $("#devices").innerHTML = devs.map(function (d) { return card(d, today); }).join("");
    var cal = V.calendar(data, today, lang);
    $("#calcount").textContent = cal.events ? T(cal.events + " herinneringen", cal.events + " reminders") : "";
    var last = [meta.changed || "", (data.sitter || {}).at || ""].concat((data.checks || []).map(function (c) { return c.at; })).sort().pop().slice(0, 10);   // the card and the house check count as a change too
    $("#backupnote").textContent = meta.backup ? T("Laatste reservekopie: ", "Last backup: ") + V.fmt(V.parseDay(meta.backup), lang) +
      (last > meta.backup ? T(" (daarna nog gewijzigd)", " (changed since)") : "") : T("Nog geen reservekopie gemaakt.", "No backup made yet.");
    $("#backupnote").className = "hint" + (devs.length && (!meta.backup || last > meta.backup) ? " warn" : "");
    var h = data.house || {};
    document.querySelectorAll("#house [name]").forEach(function (el) { el.defaultValue = el.value = h[el.name] || ""; });
    $("#houseother").innerHTML = otherBox(V.HOUSE_ID, h);
    drawScore(); drawCheck();
    drawFirst(); drawRems();
    $("#own").hidden = !devs.length;
    thumbs();
    if (openId) {
      var el = document.getElementById("d-" + openId);
      if (el) { el.scrollIntoView({ block: "start", behavior: "smooth" }); var inp = el.querySelector('details[open] input[name="brand"]'); if (inp) setTimeout(function () { inp.focus({ preventScroll: true }); }, 350); }
      openId = null;
    }
  }

  function thumbs() {
    document.querySelectorAll("[data-thumb]").forEach(function (el) {
      get("files", el.dataset.thumb).then(function (blob) {
        if (!blob) return;
        var s = document.querySelector('[data-size="' + el.dataset.thumb + '"]');
        if (s) s.textContent = (s.textContent ? s.textContent + " · " : "") + size(blob.size);
        if (!/^image\//.test(blob.type)) return;
        var u = URL.createObjectURL(blob); urls.push(u);
        el.innerHTML = '<img alt="" src="' + u + '">';
      });
    });
    space();
  }
  // How much the photos and papers take, next to the 50 MB of the cloud backup.
  function space() {
    var keys = fileKeys(data), el = $("#space");
    if (!el) return;
    if (!keys.length) { el.hidden = true; return; }
    Promise.all(keys.map(function (k) { return get("files", k).then(function (b) { return b ? b.size : 0; }); })).then(function (sizes) {
      var total = sizes.reduce(function (a, b) { return a + b; }, 0), cloudUse = Math.ceil(total * 4 / 3);
      var pct = Math.round(cloudUse / (CLOUD_MB * 1048576) * 100);
      el.hidden = false;
      el.className = "hint" + (pct >= 80 ? " warn" : "");
      el.textContent = T(keys.length + (keys.length === 1 ? " foto of papier, " : " foto's en papieren, ") + mb(total) + ". In de cloud-backup is dat ongeveer " + mb(cloudUse) + " van de " + CLOUD_MB + " MB (" + pct + "%).",
        keys.length + (keys.length === 1 ? " photo or paper, " : " photos and papers, ") + mb(total) + ". In the cloud backup that is about " + mb(cloudUse) + " of the " + CLOUD_MB + " MB (" + pct + "%).") +
        (pct >= 80 ? T(" Bijna vol: zet bij handleidingen liever de link van het merk, dat kost geen ruimte.", " Nearly full: for manuals, add the maker's link instead, which takes no space.") : "");
    });
  }

  // ------------------------------------------------------------ actions

  // ------------------------------------------------------------ cloud backup (optional, end-to-end encrypted)
  // How it is stored and joined: sync.js. This part only connects it to the page.

  var cloud = null, syncing = null, syncTimer = null;
  function syncSoon() {
    if (!cloud || !window.ZB || !ZB.on()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { cloud.sync(true); }, 2500);
  }
  var fileKeys = ZVSync.fileKeys, redraw = false;
  var syncer = window.ZB && ZVSync.create({ V: V, ZB: ZB, get: get, put: put, del: del,
    swap: function (key, blob, newKey, newBlob) { return tx("files", "readwrite", function (s) { s.put(blob, key); s.put(newBlob, newKey); }); },
    data: function () { return data; }, adopt: adopt, keep: keepVault, meta: function () { return meta; },
    limit: function () { var p = cloud && cloud.info && cloud.info(); return p ? p.limit : null; },
    changed: function (twice) {
      renderCalm();
      if (twice) flash(T("Je hebt iets op twee toestellen aangepast. Bij het apparaat staan beide versies.", "You changed something on two devices. Both versions are shown with the appliance."), 12000);
    },
    skipped: function (n) {
      flash(T(n + (n === 1 ? " bestand is" : " bestanden zijn") + " te groot voor de cloud en staan alleen in deze browser.",
        n + (n === 1 ? " file is" : " files are") + " too big for the cloud and stay in this browser only."));
    } });
  function syncVault() {
    if (EX) return Promise.resolve();
    if (!syncing) syncing = syncer.sync().then(function (x) {
      return Promise.all([syncer.clean(V.iso(day())), pushReminders()]).then(function () { syncing = null; return x; });
    }).catch(function (e) { syncing = null; throw e; });
    return syncing;
  }
  // A sync never wipes what someone is typing: the list is drawn again as soon as they are done.
  function changedInput(el) {
    if (!el.name || el.type === "hidden") return false;
    if (el.type === "file") return !!(el.files && el.files.length);
    if (el.tagName !== "SELECT") return el.value !== el.defaultValue;
    var was = Array.prototype.map.call(el.options, function (x) { return x.defaultSelected; }).lastIndexOf(true);
    return el.selectedIndex !== Math.max(0, was);
  }
  function typing() {
    var a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.closest("#devices,#house")) return true;
    return Array.prototype.some.call(document.querySelectorAll("#devices [data-form] [name],#house [name]"), changedInput);
  }
  function renderCalm() { if (EX) return; if (typing()) redraw = true; else render(); }
  document.addEventListener("focusout", function () { setTimeout(function () { if (redraw && !EX && !typing()) render(); }, 300); });

  // ------------------------------------------------------------ "the other version": one field changed on two devices
  function fieldLabel(k) {
    return { name: T("Naam", "Name"), category: T("Soort", "Kind"), brand: T("Merk", "Brand"), model: T("Model / type", "Model / type"), serial: T("Serienummer", "Serial number"),
      installed: T("Geïnstalleerd op", "Installed"), bought: T("Gekocht op", "Bought"), price: T("Prijs (€)", "Price (€)"), seller: T("Verkoper / installateur", "Seller / installer"),
      warranty_years: T("Garantie (jaren)", "Warranty years"), warranty_end: T("Garantie tot", "Warranty ends"), service_months: T("Onderhoud elke (maanden)", "Service every (months)"),
      filter_months: T("Filters elke (maanden)", "Filters every (months)"), last_service: T("Laatste beurt", "Last service"), manual: T("Handleiding (link)", "Manual (link)"),
      notes: T("Notities", "Notes"), installer_status: T("Installateur", "Installer"), date_known: T("Datum bekend", "Date known"), about_year: T("Gemaakt rond (jaar)", "Made around (year)"),
      replace_cost: T("Een nieuwe kost ongeveer (€)", "A new one costs about (€)"), address: T("Adres", "Address"), postcode: T("Postcode", "Postcode"),
      energy_label: T("Energielabel", "Energy label"), built: T("Bouwjaar", "Built") }[k] || k;
  }
  function fieldText(k, v) {
    if (k === "category") return catLabel(v);
    if (/^(installed|bought|warranty_end|last_service)$/.test(k) && V.parseDay(v)) return V.fmt(V.parseDay(v), LANG());
    if (k === "installer_status") return v === "gone" ? T("gestopt of failliet", "stopped or bankrupt") : v;
    if (k === "date_known") return v === "house" ? T("zat al in het huis", "came with the house") : v === "unknown" ? T("weet ik niet", "I don’t know") : v;
    return v.length > 160 ? v.slice(0, 160) + "…" : v;
  }
  function otherBox(id, now) {
    if (!(now.other || []).length) return "";
    return '<div class="vread vother">' + now.other.map(function (x, i) {
      var q = function (v) { return "“" + esc(fieldText(x.k, v)) + "”"; };
      return "<p><b>" + esc(fieldLabel(x.k)) + ":</b> " + (now[x.k] ? T("we houden ", "we keep ") + q(now[x.k]) + ". " : "") + T("Op je andere toestel stond ", "Your other device had ") + q(x.v) + ".</p>" +
        '<p class="vracts"><button type="button" class="btn ghost sm" data-other="use" data-id="' + esc(id) + '" data-i-n="' + i + '">' + T("Gebruik ", "Use ") + (x.v.length > 40 ? T("die versie", "that version") : q(x.v)) + "</button>" +
        '<button type="button" class="textlink" data-other="drop" data-id="' + esc(id) + '" data-i-n="' + i + '">' + T("Weghalen", "Dismiss") + "</button></p>";
    }).join("") + "</div>";
  }
  function pickOther(b) {
    var on = b.dataset.id === V.HOUSE_ID ? data.house : find(b.dataset.id), x = on && (on.other || [])[+b.dataset.iN];
    if (!x) return;
    if (b.dataset.other === "use") on[x.k] = x.v;
    on.other = on.other.filter(function (y) { return y !== x; });
    if (!on.other.length) delete on.other;
    if (on !== data.house) isOpen[on.id] = true;
    save().then(render).then(function () { flash(b.dataset.other === "use" ? T("Opgeslagen.", "Saved.") : T("Weggehaald.", "Dismissed.")); });
  }

  // ------------------------------------------------------------ email reminders (Plus)
  // Only dates, kinds and device names go to the server (not encrypted: needed to send the mail), and only
  // after the person switches them on. Sent again whenever they change.
  function remItems() {
    var today = day(), out = [];
    data.devices.forEach(function (dev) {
      var st = V.status(dev, today, "en"), n = String(dev.name || "").slice(0, 80);
      if (st.warranty_end && st.days_left >= 0) out.push({ id: dev.id, k: "warranty", d: V.iso(st.warranty_end), n: n, b: st.basis });
      st.tasks.forEach(function (t) { if (t.next && !t.unknown) out.push({ id: dev.id, k: t.task, d: V.iso(t.next), n: n }); });
      V.extraReminders(dev, today).forEach(function (x) { out.push({ id: dev.id, k: x[0], d: V.iso(x[1]), n: n }); });
      var old = dev.replace_mail === "1" && canReplace && ZVLife.mailDate(dev, today);
      if (old) out.push({ id: dev.id, k: "replace", d: V.iso(old), n: n });
    });
    // The yearly house check: only its date, and never an answer. Already passed = nothing to mail.
    var next = (data.house || {}).homecheck_mail === "1" && canHome && nextCheck();
    if (next && V.iso(next) >= V.iso(today)) out.push({ id: V.HOUSE_ID, k: "homecheck", d: V.iso(next), n: "" });
    return out;
  }
  function nextCheck() { var c = ZTHouse.lastFinished(data.checks); return c && ZTHouse.nextDay(c); }
  // The backup Worker says which emails it can write. An older one would turn "replace" into "book a service": then it isn't offered.
  var canReplace = false, canHome = false, kindsAsked = !window.ZB ? Promise.resolve(false) : ZB.config().then(function (c) {
    canReplace = (c.kinds || []).indexOf("replace") >= 0;
    canHome = (c.kinds || []).indexOf("homecheck") >= 0;
    return !!c.open;      // no answer from the Worker: leave the list there as it is
  });
  function pushReminders() { return kindsAsked.then(function (known) { return known ? pushList() : null; }); }
  function pushList() {
    var pl = cloud && cloud.info && cloud.info();
    if (!pl || !pl.reminders || pl.plan === "free") return Promise.resolve();
    var items = remItems(), h = JSON.stringify(items) + LANG();
    if (meta.remSent === h) return Promise.resolve();
    return ZB.reminders(items).then(function () { meta.remSent = h; return put("kv", "meta", meta); }).catch(function () {});
  }
  var remBusy = false, remErr = "";
  function drawMailRem() {
    drawRems();
    var el = $("#mailrem");
    if (!el) return;
    var pl = cloud && cloud.info && cloud.info();
    if (EX || !window.ZB || !cloud) { el.hidden = true; return; }
    el.hidden = false;
    var h = '<h3><i data-i="bell"></i>' + T("Herinneringen per mail", "Reminders by email") + ' <span class="badge info">Plus</span></h3>';
    if (!ZB.on() || !pl) {
      h += "<p>" + T("Liever een mail dan een agenda-afspraak? Met Plus mailen we je 90 en 30 dagen voordat een garantie afloopt, en voor elke onderhoudsbeurt. Dat werkt via de cloud-backup (onderaan).",
        "Rather have an email than a calendar event? With Plus we email you 90 and 30 days before a warranty ends, and before every service. It works through the cloud backup (at the bottom).") + "</p>" +
        '<a class="btn ghost sm" href="#cloud">' + T("Naar de cloud-backup", "Go to the cloud backup") + "</a>";
    } else if (pl.plan === "free") {
      h += ZB.upsell("email");
    } else if (pl.reminders) {
      h += "<p>" + T("Staat aan. We mailen naar ", "On. We email ") + "<b>" + esc(ZB.state().email || "") + "</b>" +
        T(": 90 en 30 dagen voor het einde van een garantie, 30 dagen voor onderhoud en op de dag zelf.", ": 90 and 30 days before a warranty ends, 30 days before upkeep and on the day.") + "</p>" +
        '<button class="btn ghost sm" type="button" data-mailrem="off"' + (remBusy ? " disabled" : "") + ">" + T("Mail uitzetten", "Turn email off") + "</button>";
      if (canHome) {
        var on = (data.house || {}).homecheck_mail === "1", next = nextCheck(), soon = next && V.iso(next) >= V.iso(day());
        h += '<label class="hcmail"><input type="checkbox" id="hcmail"' + (on ? " checked" : "") + "><span><b>" + T("Mail me ook elk jaar voor de huischeck", "Also email me every year about the house check") + "</b><small>" +
          (soon ? T("Eén mail, een jaar na je laatste check: ", "One email, a year after your last check: ") + V.longDay(next, LANG()) + "."
            : T("Eén mail, een jaar na je laatste check. ", "One email, a year after your last check. ") + '<a href="../huischeck/">' + T("Doe eerst de huischeck", "Do the house check first") + "</a>.") + "</small></span></label>";
      }
    } else {
      h += "<p>" + T("We mailen naar je inlogadres ", "We email your login address ") + "<b>" + esc(ZB.state().email || "") + "</b>" +
        T(". Daarvoor bewaren we dat adres, de datums en de namen van je apparaten (niet versleuteld, anders kunnen we niet mailen). Uitzetten wist ze.",
          ". For that we keep that address, the dates and your devices' names (not encrypted, or we couldn't send the mail). Turning it off deletes them.") + "</p>" +
        '<button class="btn ghost sm" type="button" data-mailrem="on"' + (remBusy ? " disabled" : "") + ">" + T("Mail me herinneringen", "Email me reminders") + "</button>";
    }
    if (remErr) h += '<p class="hint warn" role="alert">' + esc(remErr) + "</p>";
    el.innerHTML = h;
    if (ZT.paintIcons) ZT.paintIcons(el);
  }
  function setHomeMail(on) {
    if (!data.house) data.house = {};
    if (on) data.house.homecheck_mail = "1"; else delete data.house.homecheck_mail;
    save().then(pushReminders).then(function () {
      drawMailRem(); if ($("#hcmail")) $("#hcmail").focus({ preventScroll: true });
      flash(on ? T("De mail voor de huischeck staat aan.", "The house check email is on.") : T("De mail voor de huischeck staat uit.", "The house check email is off."));
    });
  }
  kindsAsked.then(drawFirst);
  function mailRem(onOff) {
    remBusy = true; remErr = ""; drawMailRem();
    return kindsAsked.then(function () { return ZB.reminders(onOff ? remItems() : null); }).then(function () {
      meta.remSent = onOff ? JSON.stringify(remItems()) + LANG() : ""; put("kv", "meta", meta);
      remBusy = false; drawMailRem();
      flash(onOff ? T("Herinneringen per mail staan aan.", "Email reminders are on.") : T("Herinneringen per mail staan uit; je adres en datums zijn gewist.", "Email reminders are off; your address and dates are deleted."));
    }).catch(function (e) { remBusy = false; remErr = ZB.errText(e); drawMailRem(); });
  }

  // ------------------------------------------------------------ add a device: one question per screen (ZT.tool)
  var COMMON = ["washer", "dishwasher", "boiler", "fridge", "solar_panels", "ventilation", "other"], allCats = false, paper = null;
  var EXTRA = ["brand", "model", "serial", "bought", "installed", "about_year", "seller", "price", "warranty_years", "warranty_end"];
  var val = function (id) { return document.getElementById(id).value.trim(); };
  function fillCats() {
    var sel = $("#cat"), cur = sel.value;
    sel.innerHTML = '<option value=""></option>' + COMMON.slice(0, -1).concat(QUICK.filter(function (k) { return k !== "other" && COMMON.indexOf(k) < 0; }), "other").map(function (k) { return '<option value="' + k + '"' + (allCats || COMMON.indexOf(k) >= 0 || k === cur ? "" : " hidden") + ">" + esc(catLabel(k)) + "</option>"; }).join("");
    sel.value = cur; $("#moreCats").hidden = allCats;
    if (sel._paint) sel._paint();
  }
  function readList() {
    var none = T("Niet gevonden", "Not found"), when = val("bought") || val("installed");
    $("#readList").innerHTML = [["cat", T("Apparaat", "Device"), val("cat") ? catLabel(val("cat")) : none], ["brand", T("Merk", "Brand"), val("brand") || none], ["known", T("Gekocht op", "Bought on"), when ? V.fmt(V.parseDay(when), LANG()) : none]]
      .map(function (r) { return "<li><span><span>" + r[1] + "</span><b>" + esc(r[2]) + '</b></span><button type="button" class="linkbtn" data-edit="' + r[0] + '">' + T("Aanpassen", "Change") + '<span class="sr"> ' + r[1] + "</span></button></li>"; }).join("") +
      [["price", T("Prijs", "Price")], ["serial", T("Serienummer", "Serial number")], ["seller", T("Gekocht bij", "Bought from")]].filter(function (r) { return val(r[0]); }).map(function (r) { return "<li><span><span>" + r[1] + "</span><b>" + esc(val(r[0])) + "</b></span></li>"; }).join("");
  }
  function clearAdd() {
    document.querySelectorAll("#cform input[id],#cform select[id]").forEach(function (x) { x.value = ""; delete x.dataset.picked; });
    paper = null; allCats = false; fillCats(); $("#dateBox").hidden = true;
  }
  function readFirst(file) {
    var bad = function (kind) { ZT.fail(kind, { file: "file", other: [["Zelf invullen", "Fill it in myself"], tool.begin], safe: true }); };
    if (!file) return;
    if (file.size > MAX_FILE) { bad("big"); return; }
    tool.own();
    var w = ZT.wait(["We lezen je foto", "We’re reading your photo"], tool.begin);
    w.set(0, T("Dit gebeurt op je eigen toestel. De eerste keer halen we het leesprogramma op (ongeveer 10 MB).", "This happens on your own device. The first time we get the reader (about 10 MB)."));
    R.read(file, function (st, x) { w.set(x || 0, ""); }).then(function (text) {
      if (!w.end()) return;
      var got = R.parse(text), f = got.fields;
      if (!Object.keys(f).length) { bad("receipt"); return; }
      ZT.rep.count("vault-read");
      clearAdd();
      EXTRA.forEach(function (k) { var v = f[k === "about_year" ? "made_year" : k]; if (v) document.getElementById(k).value = v; });
      if (f.bought || f.installed) { if (!f.bought) $("#bought").value = f.installed; $("#known").value = "date"; }
      $("#photo").value = "1"; paper = { file: file, kind: got.as };
      tool.show(2, "cat");
    }).catch(function (e) { if (w.end()) bad(e && e.code === "load" ? "server" : "receipt"); });
  }
  function addDevice() {
    var cat = val("cat"), n = data.devices.filter(function (d) { return d.category === cat; }).length, known = val("known"), got = paper;
    var dev = { id: V.newId(), key: "", source: "you", category: cat, name: catLabel(cat) + (n ? " " + (n + 1) : ""), history: [], files: [] };
    EXTRA.forEach(function (k) { if (val(k) && !(k === "bought" && known !== "date")) dev[k] = val(k).slice(0, 2000); });
    if (known === "house" || known === "unknown") { dev.date_known = known; delete dev.installed; }
    if (val("service")) dev.history.push({ date: val("service"), kind: "service", what: "", cost: "" });
    data.devices.push(dev);
    if (data.devices.length === 1) { askPersist(); ZT.rep.count("vault"); }
    var pl = cloud && cloud.info && cloud.info(), over = window.ZB && ZB.on() && pl && pl.limit != null && data.devices.length > pl.limit;
    return (got ? storeFiles(dev, got.kind, [got.file]) : Promise.resolve()).then(save).then(function () {
      clearAdd(); render(); tool.home();
      flash(over ? T(dev.name + " staat op je lijst, in deze browser. De gratis cloud-backup houdt " + pl.limit + " apparaten; zie “Reservekopie” voor Plus.",
          dev.name + " is on your list, in this browser. The free cloud backup keeps " + pl.limit + " devices; see “backup” for Plus.")
        : T(dev.name + " staat op je lijst.", dev.name + " is on your list."));
    }).catch(function () { ZT.fail("storage", { go: function () {}, other: [["Hulp", "Help"], "../start/#apparaten"], safe: true }); });
  }
  function makeTool() {
    fillCats();
    tool = ZT.tool({
      name: "apparaten", base: function () { return data.devices.length ? 3 : 1; },
      skip: function (q) { var c = val("cat"); return q === "check" ? !val("photo") : q === "service" ? !(c && V.CATEGORIES[c] && V.CATEGORIES[c][3]) : false; },
      // After a photo: only what the photo didn't say, then "Klopt dit?".
      after: function (q) {
        if (!val("photo")) return "";
        if (q === "check") return "done";
        return q === "cat" && !val("bought") && !val("known") ? "known" : q === "cat" || q === "known" ? (val("brand") ? "check" : "brand") : q === "service" ? "check" : "check";
      },
      check: function (q) {
        if (q === "cat" && !val("cat")) return T("Kies een apparaat. Staat het er niet bij? Kies “Overig”.", "Pick a device. Not in the list? Pick “Other”.");
        if (q === "known" && val("known") === "date" && !(V.parseDay(val("bought")) && val("bought") <= V.iso(day()))) return T("Kies de dag waarop je het kocht. Die mag niet in de toekomst liggen.", "Pick the day you bought it. It can’t be in the future.");
        if (q === "service" && !(V.parseDay(val("service")) && val("service") <= V.iso(day()))) return T("Kies de dag van de laatste beurt. Weet je die niet? Kies “Weet ik niet”.", "Pick the day of the last service. Don’t know? Pick “I don’t know”.");
        return "";
      },
      changed: function () { $("#dateBox").hidden = val("known") !== "date"; if (val("photo")) readList(); },
      done: function (again) { if (again) tool.answer(true); else addDevice(); },
      sample: function () {
        if (syncing) { var again = function () { if (tool.isSample()) sample(); }; syncing.then(again, again); return; }   // never swap the list under a running backup
        sample();
      },
      clear: function () {
        if (EX) { EX = false; data = mine.data; meta = mine.meta; mine = null; isOpen = {}; booking = {}; street = {}; bookEdited = {}; bookDates = {}; $("#shared").hidden = false; render(); drawMailRem(); }
        else clearAdd();
      }
    });
    $("#addnew").addEventListener("click", function () { if (EX) example(); else tool.show(1); });
    $("#moreCats").addEventListener("click", function () { allCats = true; fillCats(); });
    $("#file").addEventListener("change", function () { readFirst(this.files[0]); this.value = ""; });
  }
  function sample() {
    if (!EX) mine = { data: data, meta: meta };
    EX = true; data = ZTExample.vault(null, LANG() === "en"); meta = {}; isOpen = {}; booking = {}; street = {};
    render(); drawMailRem(); $("#shared").hidden = true; tool.answer();
  }
  function example() { flash(T("Dit is een voorbeeld. Hier wordt niets bewaard.", "This is an example. Nothing is kept here.")); }

  // Only what was changed in the form: a sync may have brought newer values for the rest while it was open.
  function applyFields(form, dev) {
    V.FIELDS.forEach(function (k) {
      var el = form.elements[k]; if (!el || !changedInput(el)) return;
      var v = String(el.value).trim().slice(0, 2000); if (v) dev[k] = v; else delete dev[k];
    });
  }

  function onSave(form) {
    var fd = new FormData(form), dev = find(fd.get("id"));
    if (!dev) return;
    applyFields(form, dev);
    if (!dev.name) dev.name = [dev.brand, catLabel(V.category(dev)).toLowerCase()].filter(Boolean).join(" ");
    return save().then(render).then(function () {
      flash(T("Opgeslagen: ", "Saved: ") + dev.name + (dev.installer_status === "gone" ? T(". Bij het apparaat staat nu wat je kunt doen nu de installateur weg is.", ". The device now shows what to do now the installer is gone.") : ""));
    });
  }

  function onLog(form) {
    var fd = new FormData(form), dev = find(fd.get("id"));
    if (!dev) return;
    var d = V.parseDay(fd.get("date")) || day();
    dev.history = dev.history || [];
    dev.history.push({ date: V.iso(d), kind: String(fd.get("kind") || "service"), what: String(fd.get("what") || "").trim().slice(0, 300), cost: String(fd.get("cost") || "").trim().slice(0, 20) });
    dev.history.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return storeFiles(dev, "service", fd.getAll("f_receipt")).then(save).then(render).then(function () {
      flash(T("Genoteerd voor ", "Logged for ") + dev.name + ". " + T("Download de agenda opnieuw zodat de volgende datum klopt.", "Download the calendar again so the next date is right."));
    });
  }

  function onPapers(input) {
    var form = input.form, dev = find(form.elements.id.value), kind = form.elements.kind.value, files = Array.prototype.slice.call(input.files || []);
    input.value = "";
    if (!dev || !files.length) return;
    if (PAPER_KINDS.indexOf(kind) < 0) kind = "file";
    flash(T("Bezig met " + files.length + (files.length === 1 ? " bestand…" : " bestanden…"), "Adding " + files.length + (files.length === 1 ? " file…" : " files…")));
    return storeFiles(dev, kind, files).then(function (n) {
      if (!n) return;
      return save().then(render).then(function () {
        // A type plate or bill: read it (the original file, sharper than the stored copy) and suggest the details.
        var todo = READ_KINDS.indexOf(kind) >= 0 && R ? files.filter(R.canRead).slice(0, 4).map(function (f) { return { blob: f, kind: kind }; }) : [];
        if (todo.length) { $("#vmsg").hidden = true; return readPapers(dev, todo); }
        flash(T(n + (n === 1 ? " bestand" : " bestanden") + " toegevoegd aan " + dev.name + ".", n + (n === 1 ? " file" : " files") + " added to " + dev.name + "."));
      });
    }).catch(function (e) { flash(T("Opslaan lukte niet: ", "Couldn't save: ") + (e && e.message || e)); });
  }

  function removeFile(id, name) {
    var dev = find(id), f = dev && (dev.files || []).filter(function (x) { return x.name === name; })[0];
    if (!f || !confirm(T(kindLabel(f.kind) + " van " + dev.name + " verwijderen?", "Remove this " + kindLabel(f.kind) + " from " + dev.name + "?"))) return;
    dev.files = dev.files.filter(function (x) { return x !== f; });
    del("files", id + "/" + name).then(save).then(render);
  }

  // Remember which devices a person took away: only then may the cloud copy lose them all.
  function removed(ids) { if (meta.cloud) meta.cloud.gone = (meta.cloud.gone || []).concat(ids).slice(-500); }

  function remove(id) {
    var dev = find(id);
    if (!dev || !confirm(T(dev.name + " en de foto's en papieren ervan verwijderen?", "Remove " + dev.name + " and its photos and papers?"))) return;
    data.devices = data.devices.filter(function (d) { return d !== dev; });
    removed([dev.id]);
    Promise.all((dev.files || []).map(function (f) { return del("files", dev.id + "/" + f.name); })).then(save).then(render);
  }

  function openFile(id, name) {
    var w = window.open("", "_blank");
    get("files", id + "/" + name).then(function (blob) {
      if (!blob) { if (w) w.close(); flash(T("Bestand niet gevonden.", "File not found.")); return; }
      var u = URL.createObjectURL(blob);
      if (w) w.location = u; else download(name, blob);
      setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
    });
  }

  function addCalendar() {
    if (!data.devices.length) { flash(T("Voeg eerst een apparaat toe.", "Add a device first.")); return; }
    var cal = V.calendar(data, day(), LANG());
    if (!cal.events) { flash(T("Nog geen datums: vul bij je apparaten een aankoop- of installatiedatum in.", "No dates yet: add a purchase or install date to your devices.")); return; }
    var blob = new Blob([cal.text], { type: "text/calendar;charset=utf-8" });
    var file = typeof File === "function" ? new File([blob], "zontijd-apparaten.ics", { type: "text/calendar" }) : null;
    // On phones the share sheet lets people pick their calendar app directly.
    if (file && navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/.test(navigator.userAgent)) {
      navigator.share({ files: [file], title: T("ZonTijd herinneringen", "ZonTijd reminders") }).catch(function () { download("zontijd-apparaten.ics", blob); });
    } else download("zontijd-apparaten.ics", blob);
    ZT.rep.count("vault-cal");
    meta.cal = V.iso(day()); put("kv", "meta", meta); drawScore();
  }

  function backup() {
    var entries = [{ name: "vault.json", data: new TextEncoder().encode(JSON.stringify(data, null, 1)) }];
    var jobs = [];
    data.devices.forEach(function (dev) {
      (dev.files || []).forEach(function (f) {
        jobs.push(get("files", dev.id + "/" + f.name).then(function (blob) {
          if (!blob) return;
          return blob.arrayBuffer().then(function (b) { entries.push({ name: "files/" + dev.id + "/" + f.name, data: new Uint8Array(b) }); });
        }));
      });
    });
    return Promise.all(jobs).then(function () {
      download("zontijd-apparaten-" + V.iso(day()) + ".zip", new Blob([V.zip(entries)], { type: "application/zip" }));
      meta.backup = V.iso(day());
      return put("kv", "meta", meta);
    }).then(render);
  }

  function restore(file) {
    if (!file) return;
    file.arrayBuffer().then(function (b) { return V.unzip(new Uint8Array(b)); }).then(function (entries) {
      var json = entries.filter(function (e) { return e.name === "vault.json"; })[0];
      if (!json) throw new Error("no vault.json");
      var incoming = V.cleanVault(JSON.parse(new TextDecoder().decode(json.data)));
      if (data.devices.length && !confirm(T("Dit vervangt de " + data.devices.length + " apparaten hier door de " + incoming.devices.length + " uit de backup. Doorgaan?",
        "This replaces the " + data.devices.length + " devices here with the " + incoming.devices.length + " from the backup. Continue?"))) return;
      var files = {};
      entries.forEach(function (e) { var m = /^files\/([0-9a-f]{8})\/([^\/]+)$/.exec(e.name); if (m) files[m[1] + "/" + m[2]] = e.data; });
      return tx("files", "readwrite", function (s) { s.clear(); }).then(function () {
        var jobs = [];
        incoming.devices.forEach(function (dev) {
          dev.files = dev.files.filter(function (f) { return files[dev.id + "/" + f.name]; });
          dev.files.forEach(function (f) {
            var type = /\.pdf$/i.test(f.name) ? "application/pdf" : /\.png$/i.test(f.name) ? "image/png" : /\.(jpe?g)$/i.test(f.name) ? "image/jpeg" : /\.webp$/i.test(f.name) ? "image/webp" : "application/octet-stream";
            jobs.push(put("files", dev.id + "/" + f.name, new Blob([files[dev.id + "/" + f.name]], { type: type })));
          });
        });
        return Promise.all(jobs);
      }).then(function () {
        // An older backup has no house-sitter card: keep the one here. Put back on purpose = newest, also for the cloud copy.
        if (incoming.sitter) incoming.sitter.at = new Date().toISOString();
        else if (data.sitter) incoming.sitter = data.sitter;
        if (data.checks) incoming.checks = V.cleanChecks((incoming.checks || []).concat(data.checks));   // the newest per year
        removed(data.devices.map(function (d) { return d.id; }).filter(function (id) { return !incoming.devices.some(function (d) { return d.id === id; }); }));
        data = incoming; meta.backup = V.iso(day());
        askPersist();
        return save();
      }).then(render).then(function () { tool.home(); flash(T("Teruggezet: " + data.devices.length + " apparaten.", "Restored: " + data.devices.length + " devices.")); });
    }).catch(function (e) {
      flash(T("Dit bestand kan ik niet lezen. Kies een ZonTijd-backup (.zip). ", "Can't read this file. Pick a ZonTijd backup (.zip). ") + "(" + e.message + ")");
    });
  }

  function wipe() {
    var withCloud = window.ZB && ZB.on();
    var v = prompt(T("Typ WISSEN om alle apparaten, foto's en papieren, je oppaskaart en je huischecks uit deze browser te verwijderen.", "Type DELETE to remove every device, photo and paper, your house-sitter card and your house checks from this browser.") +
      (withCloud ? T(" Je wordt ook uitgelogd van de cloud-backup; die blijft bestaan.", " You are also logged out of the cloud backup; that stays.") : ""));
    if (!v || ["WISSEN", "DELETE"].indexOf(v.trim().toUpperCase()) < 0) { flash(T("Niets gewist.", "Nothing deleted.")); return; }
    Promise.all([S.wipe(), withCloud ? ZB.logout() : null]).then(function () {
      data = { devices: [], house: {} }; meta = {};
      render(); tool.home(); if (cloud) cloud.redraw();
      flash(T("Alles is uit deze browser gewist.", "Everything is deleted from this browser."));
    });
  }

  function saveHouse(form) {
    var h = data.house || (data.house = {});
    V.HOUSE_FIELDS.forEach(function (k) {
      var el = form.elements[k]; if (!el || !changedInput(el)) return;                      // only what was changed here
      var v = String(el.value).trim().slice(0, 200); if (v) h[k] = v; else delete h[k];
    });
    save().then(render).then(function () { flash(T("Huis opgeslagen.", "House saved.")); });
  }

  // One printable page per device, the same as the phone's /vault/sheet.
  function sheet(id) {
    var dev = find(id); if (!dev) return;
    var today = day(), lang = LANG(), st = V.status(dev, today, lang), h = data.house || {};
    var where = [h.address, h.postcode].filter(Boolean).join(", ");
    var rows = [[T("Soort", "Kind"), catLabel(V.category(dev))], [T("Merk", "Brand"), dev.brand], [T("Model / type", "Model / type"), dev.model],
      [T("Serienummer", "Serial number"), dev.serial], [T("Geïnstalleerd", "Installed"), dev.installed], [T("Gekocht", "Bought"), dev.bought],
      [T("Verkoper / installateur", "Seller / installer"), dev.seller],
      [T("Garantie tot", "Warranty until"), st.warranty_end ? V.fmt(st.warranty_end, lang) + " (" + basisLabel(st.basis) + ")" : T("onbekend (geen aankoopdatum)", "unknown (no purchase date)")],
      [T("Handleiding", "Manual"), dev.manual]].filter(function (r) { return r[1]; });
    var kinds = {}; logKinds(dev).forEach(function (k) { kinds[k[0]] = k[1]; });
    var html = "<h1>" + esc(dev.name) + '</h1><p class="sub">' + T("Onderhoudsblad", "Service sheet") + (h.name ? " · " + esc(h.name) : "") + (where ? " · " + esc(where) : "") + "</p>" +
      "<h2>" + T("Apparaat", "Device") + '</h2><table class="facts">' + rows.map(function (r) { return "<tr><th>" + r[0] + "</th><td>" + esc(r[1]) + "</td></tr>"; }).join("") + "</table>";
    if (st.tasks.length) html += "<h2>" + T("Onderhoud", "Upkeep") + "</h2><table><tr><th>" + T("Wat", "What") + "</th><th>" + T("Hoe vaak", "How often") + "</th><th>" + T("Laatst gedaan", "Last done") + "</th><th>" + T("Volgende", "Next due") + "</th></tr>" +
      st.tasks.map(function (t) { return "<tr><td>" + esc(t.label) + "</td><td>" + T("elke ", "every ") + t.months + T(" maanden", " months") + "</td><td>" + (t.last ? V.fmt(t.last, lang) : T("niet genoteerd", "not logged")) + "</td><td" + (t["in"] !== null && t["in"] <= V.SERVICE_WARN_DAYS ? ' class="due"' : "") + ">" + (t.next ? V.fmt(t.next, lang) : T("onbekend", "unknown")) + "</td></tr>"; }).join("") + "</table>";
    var hist = (dev.history || []).slice().reverse();
    html += "<h2>" + T("Geschiedenis", "History") + "</h2>" + (hist.length ? "<table><tr><th>" + T("Datum", "Date") + "</th><th>" + T("Wat", "What") + "</th><th>Details</th><th>" + T("Kosten", "Cost") + "</th></tr>" +
      hist.map(function (x) { return "<tr><td>" + esc(x.date) + "</td><td>" + esc(kinds[x.kind || "service"] || x.kind) + "</td><td>" + esc(x.what) + "</td><td>" + (x.cost ? "€" + esc(x.cost) : "") + "</td></tr>"; }).join("") + "</table>" : '<p class="sub">' + T("Nog niets genoteerd.", "Nothing logged yet.") + "</p>");
    if ((dev.files || []).length) html += "<h2>" + T("Papieren", "Papers on file") + "</h2><p>" + dev.files.map(function (f) { return esc(kindLabel(f.kind)) + " (" + esc(f.added) + ")"; }).join(", ") + "</p>";
    if (dev.notes) html += "<h2>" + T("Notities", "Notes") + "</h2><p>" + esc(dev.notes) + "</p>";
    html += "<footer>" + T("Gemaakt met ZonTijd op ", "Made with ZonTijd on ") + V.fmt(today, lang) + ". " + T("Installateur: geef de eigenaar de datum en wat je hebt gedaan, zodat de volgende beurt daarop wordt gepland.", "Installer: please give the owner the date and what you did, so the next service is planned from it.") + "</footer>";
    printSheet(html);
  }
  function printSheet(html) {
    $("#sheet").innerHTML = html;
    document.body.classList.add("printing");
    var done = function () { document.body.classList.remove("printing"); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
    setTimeout(done, 1500);
  }

  // ------------------------------------------------------------ wiring

  // In the example you can look around, but not change, save or send anything.
  document.addEventListener("click", function (e) {
    if (EX && e.target.closest("[data-remove],[data-delfile],[data-mailrem],[data-remon],[data-remoff],[data-readall],[data-stmail],.vpick,#cal,#wipe,[data-form] [type=submit],#house [type=submit]")) { e.preventDefault(); e.stopImmediatePropagation(); example(); }
  }, true);
  document.addEventListener("toggle", function (e) { var d = e.target.dataset && e.target.dataset.dev; if (d) isOpen[d] = e.target.open; }, true);
  document.addEventListener("click", function (e) {
    var b;
    if ((b = e.target.closest("#mainbtn"))) {
      if (b.dataset.book) bookOpen(b.dataset.book); else if (b.dataset.claim) location.assign(claimLink(find(b.dataset.claim), false)); else if (EX) example(); else addCalendar();
    } else if ((b = e.target.closest('a[href="#addtitle"]'))) { e.preventDefault(); if (EX) example(); else tool.show(1); }
    else if ((b = e.target.closest("[data-edit]"))) tool.show(2, b.dataset.edit);
    else if ((b = e.target.closest("[data-other]"))) pickOther(b);
    else if ((b = e.target.closest("[data-mailrem]"))) mailRem(b.dataset.mailrem === "on");
    else if ((b = e.target.closest("[data-remove]"))) remove(b.dataset.remove);
    else if ((b = e.target.closest("[data-open][data-name]"))) openFile(b.dataset.open, b.dataset.name);
    else if ((b = e.target.closest("[data-delfile]"))) removeFile(b.dataset.delfile, b.dataset.name);
    else if ((b = e.target.closest("[data-sheet]"))) sheet(b.dataset.sheet);
    else if (e.target.closest("[data-planprint]")) printSheet(ZVFirst.paper(data.devices, day(), firstOpts()));
    else if ((b = e.target.closest("[data-book]"))) bookOpen(b.dataset.book);
    else if ((b = e.target.closest("[data-bkclose]"))) { delete booking[b.dataset.bkclose]; delete bookEdited[b.dataset.bkclose]; render(); }
    else if ((b = e.target.closest("[data-bkcopy],[data-stcopy]"))) bookCopy(b);
    else if ((b = e.target.closest("[data-street]"))) streetOpen(b.dataset.street);
    else if ((b = e.target.closest("[data-stclose]"))) { delete street[b.dataset.stclose]; delete bookEdited[b.dataset.stclose]; render(); }
    else if ((b = e.target.closest("[data-stmail]"))) { delete bookEdited[b.dataset.stmail]; bookOpen(b.dataset.stmail); }
    else if ((b = e.target.closest("[data-remon]"))) setRem(b.dataset.id, b.dataset.remon, true);
    else if ((b = e.target.closest("[data-remoff]"))) setRem(b.dataset.id, b.dataset.remoff, false);
    else if ((b = e.target.closest("[data-gostreet]"))) { e.preventDefault(); streetFirst(); }
    else if ((b = e.target.closest("[data-readall]"))) readStored(b.dataset.readall);
    else if ((b = e.target.closest("[data-readapply]"))) applyRead(b.dataset.readapply);
    else if ((b = e.target.closest("[data-readclose]"))) { delete reads[b.dataset.readclose]; render(); }
    else if (e.target.closest("#cal")) addCalendar();
    else if (e.target.closest("#backup")) backup();
    else if (e.target.closest("#restore")) $("#restorefile").click();
    else if (e.target.closest("#wipe")) wipe();
  });
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f.dataset.form === "save") { e.preventDefault(); onSave(f); }
    else if (f.dataset.form === "cost") { e.preventDefault(); onCost(f); }
    else if (f.dataset.form === "log") { e.preventDefault(); onLog(f); }
    else if (f.id === "house") { e.preventDefault(); saveHouse(f); }
  });
  document.addEventListener("input", function (e) {
    if (e.target.closest && e.target.closest("[data-bkpanel]")) bookInput(e.target);
    else if (e.target.dataset && e.target.dataset.st) streetInput(e.target);
  });
  window.addEventListener("hashchange", bookFromHash);
  document.addEventListener("change", function (e) {
    if (e.target.id === "hcmail") setHomeMail(e.target.checked);
    if (e.target.id === "restorefile") { restore(e.target.files[0]); e.target.value = ""; }
    if (e.target.name === "f" && e.target.form && e.target.form.dataset.form === "papers") onPapers(e.target);
    // Another date for "email me if I hear nothing": when it is on already, it moves along.
    if (e.target.dataset.claimdate) { claimDay[e.target.dataset.claimdate] = e.target.value; if ((find(e.target.dataset.claimdate) || {}).claim_check) setRem(e.target.dataset.claimdate, "claim", true); }
    // A new kind changes the defaults shown (warranty years, service months): redraw the form part.
    if ((e.target.name === "category" || e.target.name === "date_known") && e.target.form && e.target.form.dataset.form === "save") {
      var dev = find(e.target.form.elements.id.value);
      if (dev) { applyFields(e.target.form, dev); openId = dev.id; save().then(render); }
    }
  });

  // Back from /oppaskaart/ or another page with the browser's Back button: pick up what was saved there.
  window.addEventListener("pageshow", function (e) { if (e.persisted && tool) keepVault().then(render).catch(function () {}); });
  if (!window.indexedDB) {
    $("#nodb").hidden = false;
    return;
  }
  Promise.all([S.load(), get("kv", "meta")]).then(function (r) {
    data = r[0];
    meta = r[1] || {};
    $("#bar3").innerHTML = ZT.progressBar(3);
    makeTool(); render(); tool.start();
    ZT.onLang(function () { bookEdited = {}; Object.keys(street).forEach(function (k) { street[k].msg = null; }); fillCats(); if (EX) data = ZTExample.vault(null, LANG() === "en"); render(); });
    bookFromHash();
    if (window.ZB) cloud = ZB.mount($("#cloud"), { sync: syncVault, forget: function () { delete meta.cloud; delete meta.remSent; return del("kv", "synced").then(function () { return put("kv", "meta", meta); }); },
      count: function () { return data.devices.length; }, onPlan: drawMailRem });
    drawMailRem();
  }).catch(function () { $("#nodb").hidden = false; });
})();
