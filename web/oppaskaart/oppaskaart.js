/* The page around the house-sitter card: the form, the live A4, and print, image and share. The card is kept with the device
   vault in this browser (../apparaten/store.js). This page sends nothing; /apparaten/ puts the card in the encrypted cloud
   backup when that is on. */
(function () {
  "use strict";
  var V = window.ZV, S = window.ZVStore, K = window.ZTSitter, T = function (nl, en) { return ZT.T(nl, en); };
  var $ = function (id) { return document.getElementById(id); };
  var data = { devices: [], house: {}, sitter: { at: "" } }, kept = true, dirty = false, busy = null, lay = null, blob = null, drawn = 0;
  var FILE = "zontijd-oppaskaart.png", SCALE = 3;

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  // ------------------------------------------------------------ keeping it

  function adopt(next) { data = next; if (!data.sitter) data.sitter = { at: "" }; }
  var saved = null;          // null = nothing changed yet, else whether the last save worked
  function state() {
    $("kept").textContent = saved == null ? "" : saved ? T("Bewaard in deze browser.", "Kept in this browser.") : T("Bewaren lukte niet. Print de kaart of bewaar hem als afbeelding.", "Couldn't save. Print the card or save it as an image.");
    $("kept").className = "hint" + (saved === false ? " warn" : "");
  }
  function changed() {
    data.sitter.at = new Date().toISOString();
    dirty = true; keep();
    draw();
  }
  // At every key, so nothing is lost when the page is closed right after typing; one save at a time.
  function keep() {
    if (!kept || busy || !dirty) return;
    dirty = false;
    busy = S.save(function () { return data; }, adopt).then(function () { saved = true; }, function () { saved = false; })
      .then(function () { state(); busy = null; keep(); });
  }
  function noStore() { kept = false; $("nodb").hidden = false; $("kept").hidden = true; }

  // ------------------------------------------------------------ the form

  function input(k, label, hint, type) {
    return '<label class="f"><span>' + label + '</span><input class="in" data-k="' + k + '" value="' + esc(data.sitter[k]) + '" maxlength="' + V.SITTER_FIELDS[k] + '"' +
      (type ? ' type="' + type + '"' : "") + ' autocomplete="off"' + (hint ? ' placeholder="' + esc(hint) + '"' : "") + "></label>";
  }
  function area(k, label, value, rows, hint) {
    return '<label class="f"><span>' + label + '</span><textarea class="in" data-k="' + k + '" rows="' + rows + '" maxlength="' + V.SITTER_FIELDS[k] + '"' +
      (hint ? ' placeholder="' + esc(hint) + '"' : "") + ">" + esc(value) + "</textarea></label>";
  }
  function person(k, label) {
    return '<div class="pair">' + input(k + "_name", label, T("Naam", "Name")) + input(k + "_phone", T("Telefoon", "Phone"), "06 …", "tel") + "</div>";
  }
  function ticked(id) { return (data.sitter.devices || []).filter(function (x) { return x.id === id; })[0]; }
  function drawForm() {
    var s = data.sitter, lang = ZT.lang(), w = function (k) { return K.word(k, lang); };
    $("f-who").innerHTML = person("me", T("Jij", "You")) + person("second", T("Tweede persoon", "Second person")) + person("neighbour", T("Buren", "Neighbour"));
    $("f-where").innerHTML = ["water", "fuse", "gas", "boiler", "router"].map(function (k, i) {
      return input(k, w(k), [T("bijv. kast onder de trap", "e.g. cupboard under the stairs"), T("bijv. hal, naast de voordeur", "e.g. hall, next to the front door"), T("bijv. in de meterkast", "e.g. in the meter cupboard"),
        T("bijv. zolder", "e.g. attic"), T("bijv. woonkamer, achter de tv", "e.g. living room, behind the TV")][i]);
    }).join("");
    $("f-todo").innerHTML = V.SITTER_STEPS.map(function (k) { return area(k, w(k), s[k] == null ? K.step(k, lang) : s[k], 4); }).join("");
    $("f-away").innerHTML = ["plants", "pets", "bins", "post"].map(function (k, i) {
      return area(k, w(k), s[k], 2, [T("bijv. woonkamer 1x per week water", "e.g. water the living room once a week"), T("bijv. kat: 2x per dag 1 schepje brokjes", "e.g. cat: 1 scoop of dry food twice a day"),
        T("bijv. grijze bak dinsdagavond aan de weg", "e.g. grey bin out on Tuesday evening"), T("bijv. post op de keukentafel", "e.g. post on the kitchen table")][i]);
    }).join("");
    var h = data.house || {}, addr = s.address || [h.address, h.postcode].filter(Boolean).join(", ");
    $("f-addr").innerHTML = '<label class="tick"><input type="checkbox" id="showaddr"' + (s.show_address === "1" ? " checked" : "") + "><span>" + T("Zet het adres op de kaart", "Put the address on the card") + "</span></label>" +
      '<p class="hint">' + T("Handig als iemand 112 moet bellen. Raakt de kaart kwijt, dan staat je adres er wel op.", "Useful when someone has to call 112. But if the card gets lost, your address is on it.") + "</p>" +
      (s.show_address === "1" ? '<label class="f"><span>' + T("Adres", "Address") + '</span><input class="in" data-k="address" maxlength="200" autocomplete="off" value="' + esc(addr) + '"></label>' : "");
    drawDevices();
  }
  function drawDevices() {
    var s = data.sitter;
    $("f-devices").innerHTML = data.devices.map(function (d) {
      var x = ticked(d.id), gone = d.installer_status === "gone", id = esc(d.id);
      return '<div class="dev"><label class="tick"><input type="checkbox" data-dev="' + id + '"' + (x ? " checked" : "") + "><span><b>" + esc(d.name || T("Apparaat", "Device")) + "</b>" +
        (d.brand ? " · " + esc(d.brand) : "") + (gone ? "<small>" + T("Installateur gestopt: die laten we weg", "Installer stopped: left off the card") + "</small>" : d.seller ? "<small>" + esc(d.seller) + "</small>" : "") + "</span></label>" +
        (x ? '<label class="f"><span>' + T("Telefoon voor dit apparaat", "Phone for this device") + '</span><input class="in" type="tel" data-phone="' + id + '" maxlength="60" autocomplete="off" value="' + esc(x.phone) + '"></label>' : "") + "</div>";
    }).join("") + (s.extra || []).map(function (x, i) {
      return '<div class="dev pair"><label class="f"><span>' + T("Apparaat", "Device") + '</span><input class="in" data-x="' + i + '" data-xk="name" maxlength="80" autocomplete="off" value="' + esc(x.name) + '" placeholder="' + T("bijv. Cv-ketel Remeha", "e.g. Remeha boiler") + '"></label>' +
        '<label class="f"><span>' + T("Installateur, telefoon", "Installer, phone") + '</span><input class="in" data-x="' + i + '" data-xk="contact" maxlength="120" autocomplete="off" value="' + esc(x.contact) + '"></label>' +
        '<button type="button" class="textlink" data-xdel="' + i + '">' + ZT.icon("x") + T("Weghalen", "Remove") + "</button></div>";
    }).join("") + ((s.extra || []).length < V.SITTER_LISTS.extra[0] ? '<button type="button" class="btn ghost sm" id="addx">' + (data.devices.length ? T("Nog een apparaat, met de hand", "Another device, by hand") : T("Voeg een apparaat toe", "Add a device")) + "</button>" : "");
    $("novault").hidden = data.devices.length > 0;
  }

  // ------------------------------------------------------------ the card

  var pen = document.createElement("canvas").getContext("2d");
  function font(size, bold) { return (bold ? 700 : 500) + " " + size + 'px Manrope, "Segoe UI", Roboto, sans-serif'; }
  function measure(t, size, bold) { pen.font = font(size, bold); return pen.measureText(t).width; }
  function draw() {
    lay = K.layout(K.card(data, ZT.lang()), ZT.lang(), measure);
    $("a4").innerHTML = K.svg(lay, T("Oppaskaart", "House-sitter card"));
    $("long").hidden = lay.fits;
    if (!lay.fits) $("long").textContent = T("De kaart past niet op één A4. Het deel \"" + lay.longTitle + "\" neemt de meeste ruimte in: maak dat korter. Onder de rode lijn valt het van het papier.",
      "The card doesn't fit on one A4. The part \"" + lay.longTitle + "\" takes the most room: make it shorter. Below the red line it falls off the paper.");
    ["print", "save", "share"].forEach(function (id) { $(id).disabled = !lay.fits; });
    blob = null;
    var job = ++drawn;
    clearTimeout(draw.t); draw.t = setTimeout(function () { if (job === drawn && lay.fits) image(job); }, 300);
  }
  function image(job) {   // made ahead: the share menu only opens straight from the tap
    var cv = document.createElement("canvas"), g = cv.getContext("2d");
    cv.width = lay.w * SCALE; cv.height = lay.h * SCALE;
    g.scale(SCALE, SCALE); g.fillStyle = "#ffffff"; g.fillRect(0, 0, lay.w, lay.h);
    lay.ops.forEach(function (o) {
      g.fillStyle = o.color;
      if (o.t === "rect") { g.beginPath(); if (o.r) g.roundRect(o.x, o.y, o.w, o.h, o.r); else g.rect(o.x, o.y, o.w, o.h); g.fill(); }
      else { g.font = font(o.size, o.bold); g.fillText(o.s, o.x, o.y); }
    });
    return new Promise(function (ok) { cv.toBlob(function (b) { if (job === drawn) blob = b; ok(b); }, "image/png"); });
  }
  function save() {
    (blob ? Promise.resolve(blob) : image(drawn)).then(function (b) {
      if (!b) return;
      var a = document.createElement("a"), u = URL.createObjectURL(b);
      a.href = u; a.download = FILE; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
      done();
    });
  }
  // The card is out. Made without a vault: offer it, once.
  function done() {
    if (data.devices.length || data.sitter.asked) return;
    data.sitter.asked = "1"; changed();
    $("offer").hidden = false;
  }

  // ------------------------------------------------------------ wiring

  document.addEventListener("input", function (e) {
    var el = e.target, s = data.sitter, k = el.dataset.k, v = el.value;
    if (k) {
      if (V.SITTER_STEPS.indexOf(k) >= 0) { if (K.STEPS[k].indexOf(v) >= 0) delete s[k]; else s[k] = v; }   // the standard steps follow the language
      else if (v) s[k] = v; else delete s[k];
    } else if (el.dataset.phone) { var x = ticked(el.dataset.phone); if (!x) return; if (v) x.phone = v; else delete x.phone; }
    else if (el.dataset.xk) s.extra[+el.dataset.x][el.dataset.xk] = v;
    else return;
    changed();
  });
  document.addEventListener("change", function (e) {
    var s = data.sitter, id = e.target.dataset.dev;
    if (e.target.id === "showaddr") {
      if (e.target.checked) s.show_address = "1"; else delete s.show_address;
      drawForm(); $("showaddr").focus();
    } else if (id) {
      s.devices = (s.devices || []).filter(function (x) { return x.id !== id; });
      if (e.target.checked) s.devices.push({ id: id });
      if (!s.devices.length) delete s.devices;
      drawDevices(); document.querySelector('[data-dev="' + id + '"]').focus();
    } else return;
    changed();
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button"), s = data.sitter;
    if (!b) return;
    if (b.id === "addx") {
      s.extra = (s.extra || []).concat({ name: "", contact: "" });
      drawDevices(); document.querySelector('[data-x="' + (s.extra.length - 1) + '"]').focus();
    } else if (b.dataset.xdel) {
      s.extra.splice(+b.dataset.xdel, 1); if (!s.extra.length) delete s.extra;
      drawDevices(); changed(); $("addx").focus();
    } else if (b.id === "print") { window.print(); done(); }
    else if (b.id === "save") save();
    else if (b.id === "share") {
      if (!blob) return save();
      navigator.share({ files: [new File([blob], FILE, { type: "image/png" })] }).then(done, function (x) { if (x && x.name !== "AbortError") save(); });
    } else if (b.id === "clear") {
      if (!confirm(T("Alles op deze kaart wissen? Je apparaten blijven staan.", "Delete everything on this card? Your devices stay."))) return;
      data.sitter = { at: "" }; changed(); drawForm();
    }
  });
  // Coming back after adding devices in the vault.
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") refresh(); });
  addEventListener("pageshow", function (e) { if (e.persisted) refresh(); });
  var ready = false;
  function refresh() {
    if (!kept || !ready || busy) return;
    var was = JSON.stringify(data);
    S.save(function () { return data; }, adopt).then(function () { if (JSON.stringify(data) !== was) { drawForm(); draw(); } }).catch(function () {});
  }

  var file = null; try { file = new File([new Blob(["x"])], "a.png", { type: "image/png" }); } catch (e) {}
  $("share").hidden = !(file && navigator.canShare && navigator.canShare({ files: [file] }));
  var fonts = document.fonts && document.fonts.load ? Promise.all([document.fonts.load("500 11px Manrope"), document.fonts.load("700 11px Manrope")]).catch(function () {}) : Promise.resolve();
  var stored = window.indexedDB ? S.load().then(adopt).catch(noStore) : Promise.resolve(noStore());
  Promise.all([fonts, stored]).then(function () { ready = true; ZT.onLang(function () { drawForm(); draw(); state(); }); });
})();
