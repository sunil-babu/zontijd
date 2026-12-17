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
  var FILE_KINDS = { plate: ["typeplaatje", "type plate"], invoice: ["factuur", "invoice"], manual: ["handleiding", "manual"],
    service: ["bon onderhoud", "service receipt"], file: ["bestand", "file"] };

  var data = { devices: [], house: {} }, meta = {}, urls = [], openId = null;

  // ------------------------------------------------------------ storage (IndexedDB)

  var dbp = null;
  function db() {
    if (!dbp) dbp = new Promise(function (ok, fail) {
      var r = indexedDB.open("zontijd-vault", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("kv"); r.result.createObjectStore("files"); };
      r.onsuccess = function () { ok(r.result); };
      r.onerror = function () { fail(r.error); };
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (ok, fail) {
        var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
        t.oncomplete = function () { ok(out && "result" in out ? out.result : undefined); };
        t.onerror = function () { fail(t.error); };
        t.onabort = function () { fail(t.error || new Error("aborted")); };
      });
    });
  }
  var get = function (store, key) { return tx(store, "readonly", function (s) { return s.get(key); }); };
  var put = function (store, key, val) { return tx(store, "readwrite", function (s) { s.put(val, key); }); };
  var del = function (store, key) { return tx(store, "readwrite", function (s) { s["delete"](key); }); };
  function save() {
    meta.changed = new Date().toISOString();
    return put("kv", "vault", JSON.parse(JSON.stringify(data))).then(function () { return put("kv", "meta", meta); }).then(syncSoon);
  }
  function askPersist() {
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
  function flash(msg) {
    var el = $("#vmsg"); el.textContent = msg; el.hidden = false;
    clearTimeout(flash.t); flash.t = setTimeout(function () { el.hidden = true; }, 5000);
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
    if (!file || !file.size) return Promise.resolve();
    if (file.size > MAX_FILE) { flash(T("Bestand te groot (max 20 MB): ", "File too big (max 20 MB): ") + file.name); return Promise.resolve(); }
    return shrink(file).then(function (blob) {
      var orig = file.name || "photo.jpg";
      if (blob !== file) orig = orig.replace(/\.[^.]+$/, "") + ".jpg";
      var name = V.fileName(kind, orig);
      for (var n = 2; (dev.files || []).some(function (f) { return f.name === name; }); n++) name = V.fileName(kind + n, orig);
      dev.files = dev.files || [];
      dev.files.push({ name: name, kind: kind, added: V.iso(day()) });
      return put("files", dev.id + "/" + name, blob);
    });
  }

  // ------------------------------------------------------------ rendering

  function chips(dev, st) {
    var out = "", lang = LANG();
    if (!st.warranty_end) out += '<span class="badge info">' + T("Garantie: vul een aankoop- of installatiedatum in", "Warranty: add a purchase or install date") + "</span>";
    else if (st.days_left < 0) out += '<span class="badge no">' + T("Garantie verlopen op ", "Warranty ended ") + V.fmt(st.warranty_end, lang) + "</span>";
    else out += '<span class="badge ' + (st.days_left <= V.WARN_DAYS[0] ? "maybe" : "yes") + '">' + T("Garantie tot ", "Warranty until ") + V.fmt(st.warranty_end, lang) + " · " + basisLabel(st.basis) + "</span>";
    st.tasks.forEach(function (t) {
      if (!t.next) return;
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
      field(T("Geïnstalleerd op", "Installed"), "installed", d.installed, "date") +
      field(T("Gekocht op", "Bought"), "bought", d.bought, "date") +
      field(T("Prijs (€)", "Price (€)"), "price", d.price, "number") +
      field(T("Verkoper / installateur", "Seller / installer"), "seller", d.seller) +
      field(T("Garantie (jaren)", "Warranty years"), "warranty_years", d.warranty_years, "number", wy[0] + " (" + basisLabel(wy[1]) + ")") +
      field(T("Garantie tot", "Warranty ends"), "warranty_end", d.warranty_end, "date") +
      field(T("Onderhoud elke (maanden)", "Service every (months)"), "service_months", d.service_months, "number", svc ? String(svc) : T("geen", "none")) +
      (cat === "ventilation" ? field(T("Filters elke (maanden)", "Filters every (months)"), "filter_months", d.filter_months, "number", "6") : "") +
      field(T("Handleiding (link)", "Manual (link)"), "manual", d.manual, "url", "https://") +
      '<label class="f wide"><span>' + T("Notities", "Notes") + '</span><textarea class="in" name="notes" rows="2">' + esc(d.notes) + "</textarea></label>" +
      '<label class="f"><span>' + T("Foto van het typeplaatje", "Photo of the type plate") + '</span><input class="in" type="file" name="f_plate" accept="image/*" capture="environment"></label>' +
      '<label class="f"><span>' + T("Factuur (foto of PDF)", "Invoice (photo or PDF)") + '</span><input class="in" type="file" name="f_invoice" accept="image/*,application/pdf"></label>' +
      '<label class="f"><span>' + T("Handleiding (PDF)", "Manual (PDF)") + '</span><input class="in" type="file" name="f_manual" accept="application/pdf,image/*"></label>' +
      '<div class="wide row"><button class="btn primary sm" type="submit">' + (dev ? T("Opslaan", "Save changes") : T("Toevoegen", "Add device")) + "</button></div></form>";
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
      return '<button type="button" class="vfile" data-open="' + esc(dev.id) + '" data-name="' + esc(f.name) + '"><span class="thumb" data-thumb="' + esc(dev.id + "/" + f.name) + '">' + ZT.icon("doc") + "</span>" + esc(kindLabel(f.kind)) + "</button>";
    }).join("");
    if (/^https?:\/\//.test(dev.manual || "")) files += '<a class="vfile" href="' + esc(dev.manual) + '" target="_blank" rel="noopener"><span class="thumb">' + ZT.icon("ext") + "</span>" + T("handleiding online", "manual online") + "</a>";
    var note = catNote(cat);
    var today_ = V.iso(today);
    return '<article class="card vcard" id="d-' + esc(dev.id) + '"><div class="vhead"><span class="vico">' + ZT.icon(ICONS[cat] || "wrench") + "</span><div><h3>" + esc(dev.name) + '</h3><p class="hint">' + esc(catLabel(cat)) + (dev.brand ? " · " + esc(dev.brand) : "") + (dev.source && dev.source !== "you" ? T(" · uit ", " · from ") + esc(dev.source) : "") + "</p></div></div>" +
      '<div class="vchips">' + chips(dev, st) + "</div>" +
      (facts.length ? "<dl>" + facts.map(function (f) { return "<dt>" + f[0] + "</dt><dd>" + esc(f[1]) + "</dd>"; }).join("") + "</dl>" : "") +
      (files ? '<div class="vfiles">' + files + "</div>" : "") +
      (note ? '<p class="hint">' + esc(note) + "</p>" : "") +
      (hist ? '<ul class="vhist">' + hist + "</ul>" : "") +
      '<details class="more"' + (openId === dev.id ? " open" : "") + "><summary>" + T("Gegevens aanvullen", "Fill in details") + "</summary>" + deviceForm(dev) + "</details>" +
      '<details class="more"><summary>' + T("Onderhoud of reparatie noteren", "Log upkeep or a repair") + "</summary>" +
      '<form class="vform" data-form="log"><input type="hidden" name="id" value="' + esc(dev.id) + '">' +
      field(T("Datum", "Date"), "date", today_, "date") +
      '<label class="f"><span>' + T("Wat", "What") + '</span><select class="in" name="kind">' + logKinds(dev).map(function (k) { return '<option value="' + k[0] + '">' + esc(k[1]) + "</option>"; }).join("") + "</select></label>" +
      field(T("Details", "Details"), "what", "", "text", T("bijv. jaarlijkse beurt, nieuw filter", "e.g. yearly service, new filter")) +
      field(T("Kosten (€)", "Cost (€)"), "cost", "", "number") +
      '<label class="f"><span>' + T("Bon", "Receipt") + '</span><input class="in" type="file" name="f_receipt" accept="image/*,application/pdf"></label>' +
      '<div class="wide row"><button class="btn primary sm" type="submit">' + T("Noteren", "Log it") + "</button></div></form></details>" +
      '<div class="vacts"><button type="button" class="textlink" data-sheet="' + esc(dev.id) + '">' + ZT.icon("doc") + T("Onderhoudsblad voor de installateur", "Service sheet for an installer") + "</button>" +
      '<button type="button" class="textlink danger" data-remove="' + esc(dev.id) + '">' + ZT.icon("x") + T("Verwijderen", "Remove") + "</button></div></article>";
  }

  function render() {
    urls.forEach(URL.revokeObjectURL); urls = [];
    var today = day(), lang = LANG(), devs = data.devices.slice();
    devs.sort(function (a, b) {
      var x = V.status(a, today, lang).days_left, y = V.status(b, today, lang).days_left;
      return (x === null) - (y === null) || (x || 0) - (y || 0);
    });
    $("#count").hidden = !devs.length;
    $("#count").textContent = devs.length ? devs.length + " " + (devs.length === 1 ? T("apparaat", "device") : T("apparaten", "devices")) : "";
    $("#quick").innerHTML = QUICK.map(function (k) {
      var has = data.devices.some(function (d) { return d.category === k; });
      return '<button type="button" class="qpick' + (has ? " has" : "") + '" data-add="' + k + '">' + ZT.icon(ICONS[k] || "wrench") + "<span>" + esc(catLabel(k)) + "</span>" + (has ? ZT.icon("check", "ok") : "") + "</button>";
    }).join("");
    $("#empty").hidden = devs.length > 0;
    $("#have").hidden = devs.length === 0;
    $("#addtitle").innerHTML = devs.length ? T("Nog iets toevoegen?", "Add something else?") : T("Stap 1 · Wat heb je in huis?", "Step 1 · What do you have at home?");

    var up = V.upcoming(data, today, lang);
    $("#coming").innerHTML = up.length ? up.map(function (u) {
      return '<li class="' + (u.days <= 0 ? "late" : "") + '"><span class="when">' + (u.days <= 0 ? T("nu", "now") : u.days + T(" d", " d")) + "</span><span>" + esc(u.text) + "</span></li>";
    }).join("") : '<li class="none"><span>' + (devs.length ? T("Niets in de komende 90 dagen. Je krijgt een seintje in je agenda als je die hieronder toevoegt.", "Nothing in the next 90 days. Add the calendar below to get a nudge in time.") : T("Voeg eerst een apparaat toe.", "Add a device first.")) + "</span></li>";
    var missing = devs.filter(function (d) { return !V.warrantyEnd(d)[0]; }).length;
    $("#missing").hidden = !missing;
    $("#missing").textContent = missing ? T(missing + (missing === 1 ? " apparaat heeft" : " apparaten hebben") + " nog geen aankoop- of installatiedatum, dus ZonTijd weet niet wanneer de garantie afloopt. Open 'Gegevens aanvullen' en vul de datum in (staat op de factuur).",
      missing + (missing === 1 ? " device has" : " devices have") + " no purchase or install date yet, so ZonTijd can't tell when the warranty ends. Open 'Fill in details' and add the date (it's on the invoice).") : "";

    $("#devices").innerHTML = devs.map(function (d) { return card(d, today); }).join("");
    var cal = V.calendar(data, today, lang);
    $("#calcount").textContent = cal.events ? T(cal.events + " herinneringen", cal.events + " reminders") : "";
    $("#backupnote").textContent = meta.backup ? T("Laatste backup: ", "Last backup: ") + V.fmt(V.parseDay(meta.backup), lang) +
      (meta.changed && meta.changed.slice(0, 10) > meta.backup ? T(" (daarna nog gewijzigd)", " (changed since)") : "") : T("Nog geen backup gemaakt.", "No backup made yet.");
    $("#backupnote").className = "hint" + (devs.length && (!meta.backup || (meta.changed && meta.changed.slice(0, 10) > meta.backup)) ? " warn" : "");
    var h = data.house || {};
    document.querySelectorAll("#house [name]").forEach(function (el) { el.value = h[el.name] || ""; });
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
        if (!blob || !/^image\//.test(blob.type)) return;
        var u = URL.createObjectURL(blob); urls.push(u);
        el.innerHTML = '<img alt="" src="' + u + '">';
      });
    });
  }

  // ------------------------------------------------------------ actions

  // ------------------------------------------------------------ cloud backup (optional, end-to-end encrypted)
  // The cloud holds one encrypted "m-vault" object ({vault, gone, files}) plus one encrypted object per
  // photo or paper ("f-<random>"). meta.cloud remembers the version last synced, which file went where,
  // and the meta.changed stamp of that moment: a different stamp means this browser changed since.

  var cloud = null, syncing = null, syncTimer = null;
  function syncSoon() {
    if (!cloud || !window.ZB || !ZB.on()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { cloud.sync(true); }, 2500);
  }
  function fileType(name) {
    return /\.pdf$/i.test(name) ? "application/pdf" : /\.png$/i.test(name) ? "image/png" : /\.(jpe?g)$/i.test(name) ? "image/jpeg" :
      /\.webp$/i.test(name) ? "image/webp" : "application/octet-stream";
  }
  function fileKeys(v) {
    var out = [];
    v.devices.forEach(function (dev) { (dev.files || []).forEach(function (f) { out.push(dev.id + "/" + f.name); }); });
    return out;
  }
  function syncVault() {
    if (!syncing) syncing = syncOnce(0).then(function (x) { syncing = null; return x; }, function (e) { syncing = null; throw e; });
    return syncing;
  }
  function syncOnce(tries) {
    var c = meta.cloud || {}, rver = 0, r = null, files, gone, before = JSON.stringify(data), skipped = 0;
    var dirty = !c.ver || meta.changed !== c.synced;
    return ZB.getJSON("m-vault").then(function (remote) {
      if (remote && remote.data && remote.data.v === 1) { r = remote.data; rver = remote.ver; }
      files = {};
      [r && r.files, c.files].forEach(function (m) { for (var k in m || {}) files[k] = m[k]; });
      gone = (c.gone || []).concat((r && r.gone) || []).filter(function (id, i, a) { return a.indexOf(id) === i; }).slice(-500);
      if (r && rver !== c.ver) data = V.mergeVault(data, r.vault, gone, dirty);
      // Photos and papers this browser doesn't have yet come down from the cloud.
      return fileKeys(data).reduce(function (p, k) {
        return p.then(function () { return get("files", k); }).then(function (have) {
          if (have || !files[k]) return;
          return ZB.getBlob(files[k].o, files[k].type || fileType(k)).then(function (b) { if (b) return put("files", k, b); });
        });
      }, Promise.resolve());
    }).then(function () {
      var changed = JSON.stringify(data) !== before;
      if (changed) return put("kv", "vault", JSON.parse(JSON.stringify(data)));
    }).then(function () {
      var need = !r || dirty || JSON.stringify(data) !== JSON.stringify(V.cleanVault(r.vault));
      if (!need) return rver;
      var full = false;
      // New photos and papers go up first, each encrypted on its own; then the list that points to them.
      return fileKeys(data).reduce(function (p, k) {
        return p.then(function () {
          if (files[k] || full) return;
          return get("files", k).then(function (blob) {
            if (!blob) return;
            return ZB.fits(blob.size).then(function (ok) {
              if (!ok) { skipped++; return; }
              var o = ZB.fileName();
              return ZB.putBlob(o, blob).then(function () { files[k] = { o: o, type: blob.type || fileType(k) }; },
                function (e) { if (e.code === "quota" || e.code === "too_big") { skipped++; full = e.code === "quota"; } else throw e; });
            });
          });
        });
      }, Promise.resolve()).then(function () {
        var keep = {};
        fileKeys(data).forEach(function (k) { if (files[k]) keep[k] = files[k]; });
        files = keep;
        return ZB.putJSON("m-vault", { v: 1, vault: data, gone: gone, files: files, at: new Date().toISOString() }, rver);
      }).then(function (res) { return res.ver; });
    }).then(function (ver) {
      meta.cloud = { ver: ver, files: files, gone: gone, synced: meta.changed, gc: c.gc, skipped: skipped };
      return put("kv", "meta", meta).then(function () { return ver; });
    }).then(function () {
      if (JSON.stringify(data) !== before) render();
      if (skipped && skipped !== c.skipped) flash(T(skipped + (skipped === 1 ? " bestand is" : " bestanden zijn") + " te groot voor de cloud en staan alleen in deze browser.",
        skipped + (skipped === 1 ? " file is" : " files are") + " too big for the cloud and stay in this browser only."));
      return cleanCloud();
    }).catch(function (e) {
      if (e && e.code === "changed" && tries < 2) { data = JSON.parse(before); return syncOnce(tries + 1); }   // another device saved just now
      throw e;
    });
  }
  // Once a day: remove cloud files nothing points to any more (a day old, so another device's upload
  // that is still on its way is left alone).
  function cleanCloud() {
    var today = V.iso(day()), c = meta.cloud;
    if (!c || c.gc === today) return;
    var used = {};
    for (var k in c.files) used[c.files[k].o] = 1;
    return ZB.list().then(function (l) {
      var old = Date.now() / 1000 - 86400;
      return Promise.all(l.objects.filter(function (o) { return /^f-/.test(o.name) && !used[o.name] && o.updated < old; })
        .map(function (o) { return ZB.del(o.name); }));
    }).then(function () { c.gc = today; return put("kv", "meta", meta); }).catch(function () {});
  }

  function addQuick(cat) {
    var n = data.devices.filter(function (d) { return d.category === cat; }).length;
    var dev = { id: V.newId(), key: "", source: "you", category: cat, name: catLabel(cat) + (n ? " " + (n + 1) : ""), history: [], files: [] };
    data.devices.push(dev);
    openId = dev.id;
    if (data.devices.length === 1) { askPersist(); ZT.rep.count("vault"); }
    return save().then(render).then(function () { flash(T(dev.name + " toegevoegd. Vul merk en datum in voor de garantie.", dev.name + " added. Fill in brand and date for the warranty.")); });
  }

  function applyFields(fd, dev) {
    V.FIELDS.forEach(function (k) { if (fd.has(k)) { var v = String(fd.get(k)).trim().slice(0, 2000); if (v) dev[k] = v; else delete dev[k]; } });
  }

  function onSave(form) {
    var fd = new FormData(form), dev = find(fd.get("id"));
    if (!dev) return;
    applyFields(fd, dev);
    if (!dev.name) dev.name = [dev.brand, catLabel(V.category(dev)).toLowerCase()].filter(Boolean).join(" ");
    var jobs = [["f_plate", "type-plate"], ["f_invoice", "invoice"], ["f_manual", "manual"]].map(function (f) { return [fd.get(f[0]), f[1]]; });
    return jobs.reduce(function (p, j) { return p.then(function () { return storeFile(dev, j[1] === "type-plate" ? "plate" : j[1], j[0]); }); }, Promise.resolve())
      .then(save).then(render).then(function () { flash(T("Opgeslagen: ", "Saved: ") + dev.name); });
  }

  function onLog(form) {
    var fd = new FormData(form), dev = find(fd.get("id"));
    if (!dev) return;
    var d = V.parseDay(fd.get("date")) || day();
    dev.history = dev.history || [];
    dev.history.push({ date: V.iso(d), kind: String(fd.get("kind") || "service"), what: String(fd.get("what") || "").trim().slice(0, 300), cost: String(fd.get("cost") || "").trim().slice(0, 20) });
    dev.history.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return storeFile(dev, "service", fd.get("f_receipt")).then(save).then(render).then(function () {
      flash(T("Genoteerd voor ", "Logged for ") + dev.name + ". " + T("Download de agenda opnieuw zodat de volgende datum klopt.", "Download the calendar again so the next date is right."));
    });
  }

  function remove(id) {
    var dev = find(id);
    if (!dev || !confirm(T(dev.name + " en de foto's en papieren ervan verwijderen?", "Remove " + dev.name + " and its photos and papers?"))) return;
    data.devices = data.devices.filter(function (d) { return d !== dev; });
    if (meta.cloud) meta.cloud.gone = (meta.cloud.gone || []).concat(dev.id).slice(-500);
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
        data = incoming; meta.backup = V.iso(day());
        askPersist();
        return save();
      }).then(render).then(function () { flash(T("Teruggezet: " + data.devices.length + " apparaten.", "Restored: " + data.devices.length + " devices.")); });
    }).catch(function (e) {
      flash(T("Dit bestand kan ik niet lezen. Kies een ZonTijd-backup (.zip). ", "Can't read this file. Pick a ZonTijd backup (.zip). ") + "(" + e.message + ")");
    });
  }

  function wipe() {
    var withCloud = window.ZB && ZB.on();
    var v = prompt(T("Typ WISSEN om alle apparaten, foto's en papieren uit deze browser te verwijderen.", "Type DELETE to remove every device, photo and paper from this browser.") +
      (withCloud ? T(" Je wordt ook uitgelogd van de cloud-backup; die blijft bestaan.", " You are also logged out of the cloud backup; that stays.") : ""));
    if (!v || ["WISSEN", "DELETE"].indexOf(v.trim().toUpperCase()) < 0) { flash(T("Niets gewist.", "Nothing deleted.")); return; }
    Promise.all([tx("files", "readwrite", function (s) { s.clear(); }), tx("kv", "readwrite", function (s) { s.clear(); }),
      withCloud ? ZB.logout() : null]).then(function () {
      data = { devices: [], house: {} }; meta = {};
      render(); if (cloud) cloud.redraw();
      flash(T("Alles is uit deze browser gewist.", "Everything is deleted from this browser."));
    });
  }

  function saveHouse(form) {
    var fd = new FormData(form), h = {};
    V.HOUSE_FIELDS.forEach(function (k) { var v = String(fd.get(k) || "").trim().slice(0, 200); if (v) h[k] = v; });
    data.house = h;
    save().then(function () { flash(T("Huis opgeslagen.", "House saved.")); });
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
    var el = $("#sheet"); el.innerHTML = html;
    document.body.classList.add("printing");
    var done = function () { document.body.classList.remove("printing"); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
    setTimeout(done, 1500);
  }

  // ------------------------------------------------------------ wiring

  document.addEventListener("click", function (e) {
    var b;
    if ((b = e.target.closest("[data-add]"))) addQuick(b.dataset.add);
    else if ((b = e.target.closest("[data-remove]"))) remove(b.dataset.remove);
    else if ((b = e.target.closest("[data-open]"))) openFile(b.dataset.open, b.dataset.name);
    else if ((b = e.target.closest("[data-sheet]"))) sheet(b.dataset.sheet);
    else if (e.target.closest("#cal")) addCalendar();
    else if (e.target.closest("#backup")) backup();
    else if (e.target.closest("#restore")) $("#restorefile").click();
    else if (e.target.closest("#wipe")) wipe();
  });
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f.dataset.form === "save") { e.preventDefault(); onSave(f); }
    else if (f.dataset.form === "log") { e.preventDefault(); onLog(f); }
    else if (f.id === "house") { e.preventDefault(); saveHouse(f); }
  });
  document.addEventListener("change", function (e) {
    if (e.target.id === "restorefile") { restore(e.target.files[0]); e.target.value = ""; }
    // A new kind changes the defaults shown (warranty years, service months): redraw the form part.
    if (e.target.name === "category" && e.target.form && e.target.form.dataset.form === "save") {
      var dev = find(e.target.form.elements.id.value);
      if (dev) { applyFields(new FormData(e.target.form), dev); openId = dev.id; save().then(render); }
    }
  });

  if (!window.indexedDB) {
    $("#nodb").hidden = false;
    return;
  }
  Promise.all([get("kv", "vault"), get("kv", "meta")]).then(function (r) {
    if (r[0] && Array.isArray(r[0].devices)) data = r[0];
    data.house = data.house || {};
    meta = r[1] || {};
    ZT.onLang(render);
    if (window.ZB) cloud = ZB.mount($("#cloud"), { sync: syncVault, forget: function () { delete meta.cloud; return put("kv", "meta", meta); } });
  }).catch(function () { $("#nodb").hidden = false; });
})();
