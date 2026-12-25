/* The house-sitter card (/oppaskaart/): what is on it, and where every line goes on one A4. No page code, network or
   storage here, so node can run it in the tests (tests/test_oppaskaart.py). oppaskaart.js draws the same layout twice:
   as SVG on the page and on paper, and on a canvas for the image. Sizes are in points (A4 = 595 x 842). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZTSitter = factory();
})(this, function () {
  "use strict";
  var W = 595, H = 842, M = 36, GAP = 20, SIZE = 11, LINE = 14.6;   // nothing on the card is set smaller than SIZE
  var FULL = W - 2 * M, COL = (FULL - GAP) / 2;
  var C = { ink: "#13213a", ink2: "#4d5666", line: "#cfc8ba", red: "#fbe6e0", redInk: "#a33319", teal: "#0b7068" };

  // The standard steps: what a neighbour can safely do. Never open or repair a boiler or fuse box.
  var STEPS = {
    no_heating: ["Kijk of de thermostaat aan staat en hoger dan de kamertemperatuur. Staat er een foutcode op de ketel? Maak er een foto van en bel mij. Maak de ketel niet open.",
      "Check that the thermostat is on and set above the room temperature. Error code on the boiler? Take a photo of it and call me. Don't open the boiler."],
    no_hot_water: ["Probeer een andere kraan. Overal koud? Maak een foto van het schermpje van de ketel en bel mij.",
      "Try another tap. Cold everywhere? Take a photo of the boiler's display and call me."],
    no_power: ["Hebben de buren ook geen stroom? Bel 0800-9009. Alleen hier? Bel mij. Schroef niets open in de meterkast.",
      "Neighbours without power too? Call 0800-9009. Only here? Call me. Don't unscrew anything in the fuse box."],
    leak: ["Draai de hoofdkraan dicht. Blijf weg van water bij stopcontacten, apparaten of de meterkast. Bel mij.",
      "Turn off the main water tap. Stay away from water near sockets, appliances or the fuse box. Call me."]
  };
  var LABELS = {
    who: ["Wie bel je?", "Who to call"], where: ["Waar zit het?", "Where is it?"], todo: ["Wat doe je als…", "What to do when…"],
    devices: ["Apparaten", "Devices"], away: ["Terwijl ik weg ben", "While I'm away"], pen: ["Zelf invullen met pen", "Fill in by hand"],
    me: ["Ik", "Me"], second: ["Lukt dat niet", "If that fails"], neighbour: ["Buren", "Neighbour"],
    water: ["Hoofdkraan water", "Main water tap"], fuse: ["Meterkast", "Fuse box"], gas: ["Gaskraan", "Gas tap"], boiler: ["CV-ketel", "Boiler"], router: ["Router (internet)", "Router (internet)"],
    no_heating: ["Geen verwarming", "No heating"], no_hot_water: ["Geen warm water", "No hot water"], no_power: ["Geen stroom", "No power"], leak: ["Waterlek", "Water leak"],
    plants: ["Planten", "Plants"], pets: ["Huisdieren", "Pets"], bins: ["Afval", "Bins"], post: ["Post", "Post"]
  };
  function word(k, lang) { return LABELS[k][lang === "en" ? 1 : 0]; }
  function step(k, lang) { return STEPS[k][lang === "en" ? 1 : 0]; }
  function text(v) { return String(v == null ? "" : v).replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{2,}/g, "\n").trim(); }

  function phone(v) { return text(v).replace(/(\d) (?=\d)/g, "$1\u00a0"); }   // a phone number stays on one line

  /* What goes on the card: {address, sections: [{key, title, rows: [{label, text}]}]}. Only what is named here is read from a
     device: its name, brand and installer. Never a serial number, price, note or file. */
  function card(data, lang) {
    var s = data.sitter || {}, nl = lang !== "en", house = data.house || {}, out = [], byId = {};
    function add(key, rows) {
      rows = rows.filter(function (r) { return r && (r.label || r.text); });
      if (rows.length) out.push({ key: key, title: word(key, lang), rows: rows });
    }
    function plain(k) { var t = text(s[k]); return t && { label: word(k, lang), text: t }; }
    (data.devices || []).forEach(function (d) { byId[d.id] = d; });
    add("who", ["me", "second", "neighbour"].map(function (k) {
      var t = [text(s[k + "_name"]), phone(s[k + "_phone"])].filter(Boolean).join(" · ");
      return t && { label: word(k, lang), text: t };
    }));
    add("where", ["water", "fuse", "gas", "boiler", "router"].map(plain));
    out.push({ key: "pen", title: word("pen", lang), rows: [{ label: nl ? "Alarmcode" : "Alarm code", pen: true }, { label: nl ? "Wifi" : "Wi-Fi", pen: true }] });
    add("todo", Object.keys(STEPS).map(function (k) { var t = s[k] == null ? step(k, lang) : text(s[k]); return t && { label: word(k, lang), text: t }; }));
    add("devices", (s.devices || []).map(function (x) {
      var d = byId[x.id];
      if (!d) return null;                                    // removed from the vault since
      var name = text(d.name), brand = text(d.brand), seller = d.installer_status === "gone" ? "" : phone(d.seller);
      if (name.toLowerCase().indexOf(brand.toLowerCase()) >= 0) brand = "";
      return { label: [name || (nl ? "Apparaat" : "Device"), brand].filter(Boolean).join(", "), text: [seller, phone(x.phone)].filter(Boolean).join(" · ") };
    }).concat((s.extra || []).map(function (x) { return { label: text(x.name), text: phone(x.contact) }; })));
    add("away", ["plants", "pets", "bins", "post"].map(plain));
    return { address: s.show_address === "1" ? text(s.address) || text([house.address, house.postcode].filter(Boolean).join(", ")) : "", sections: out };
  }

  // measure(text, size, bold) -> width in points. Words longer than a line are cut.
  function wrap(t, size, bold, max, measure) {
    var out = [];
    t.split("\n").forEach(function (par) {
      var line = "";
      par.split(" ").forEach(function (w) {
        if (measure(line ? line + " " + w : w, size, bold) <= max) { line = line ? line + " " + w : w; return; }
        if (line) out.push(line);
        while (measure(w, size, bold) > max && w.length > 1) {
          var n = w.length - 1;
          while (n > 1 && measure(w.slice(0, n), size, bold) > max) n--;
          out.push(w.slice(0, n)); w = w.slice(n);
        }
        line = w;
      });
      out.push(line);
    });
    return out;
  }

  // One section at x, y with width w -> the y below it. Without ops it only measures.
  function section(sec, x, y, w, measure, ops) {
    y += 17;
    if (ops) { ops.push({ t: "text", x: x, y: y, size: 14, bold: true, color: C.teal, s: sec.title }); ops.push({ t: "rect", x: x, y: y + 5, w: w, h: 1, color: C.line }); }
    y += 9;
    sec.rows.forEach(function (r) {
      if (r.pen) {
        y += 24;
        if (ops) {
          var lw = measure(r.label, SIZE, true) + 8;
          ops.push({ t: "text", x: x, y: y, size: SIZE, bold: true, color: C.ink, s: r.label }, { t: "rect", x: x + lw, y: y + 1, w: w - lw, h: .8, color: C.ink2 });
        }
        return;
      }
      // Short enough: "Fuse box: hall" on one line.
      var lead = r.label + ": ", side = r.text && r.text.indexOf("\n") < 0 ? measure(lead, SIZE, true) + 1 : 0;
      if (r.label && side && side + measure(r.text, SIZE, false) <= w) {
        y += LINE;
        if (ops) ops.push({ t: "text", x: x, y: y, size: SIZE, bold: true, color: C.ink, s: r.label + ":" }, { t: "text", x: x + side, y: y, size: SIZE, color: C.ink, s: r.text });
        y += 4;
        return;
      }
      if (r.label) wrap(r.label, SIZE, true, w, measure).forEach(function (l) { y += LINE; if (ops) ops.push({ t: "text", x: x, y: y, size: SIZE, bold: true, color: C.ink, s: l }); });
      if (r.text) wrap(r.text, SIZE, false, w, measure).forEach(function (l) { y += LINE; if (ops) ops.push({ t: "text", x: x, y: y, size: SIZE, color: C.ink, s: l }); });
      y += 4;
    });
    return y + 8;
  }

  /* Every line of text with its place: {w, h, ops, fits, long, longTitle}. fits = it is one A4; when it isn't, "long" is the
     part of the fullest column that takes the most room, and h grows so the page can show what falls off. */
  function layout(c, lang, measure) {
    var nl = lang !== "en", ops = [], y = M + 20;
    function line(t, size, bold, color, x, max) {
      wrap(t, size, bold, max, measure).forEach(function (l) { ops.push({ t: "text", x: x, y: y, size: size, bold: bold, color: color, s: l }); y += LINE; });
    }
    ops.push({ t: "text", x: M, y: y, size: 24, bold: true, color: C.ink, s: nl ? "Oppaskaart" : "House-sitter card" });
    y += 12;
    var box = { t: "rect", x: M, y: y, w: FULL, h: 0, r: 8, color: C.red }, top = y, X = M + 12, IN = FULL - 24;
    ops.push(box);
    y += 20;
    ops.push({ t: "text", x: X, y: y, size: 14, bold: true, color: C.redInk, s: nl ? "Bij nood" : "In an emergency" });
    y += 18;
    line(nl ? "112: levensgevaar, brand of inbraak" : "112: danger to life, fire or a break-in", SIZE, true, C.ink, X, IN);
    line(nl ? "0800-9009: storing aan gas of stroom (gratis, dag en nacht)" : "0800-9009: gas or power failure (free, day and night)", SIZE, true, C.ink, X, IN);
    line(nl ? "Ruik je gas? Ga naar buiten. Gebruik geen vuur en raak geen schakelaars aan. Bel pas als je buiten bent." : "Smell gas? Go outside. No flames, and don't touch any switches. Call only once you are outside.", SIZE, false, C.ink, X, IN);
    if (c.address) line((nl ? "Het adres hier: " : "The address here: ") + c.address, SIZE, true, C.ink, X, IN);
    box.h = y - top - 4;
    y += 6;

    // Two columns, read left first and then right: the split that keeps the taller one lowest. Doesn't that fit on the page?
    // Then any division of the parts over the columns, each still from top to bottom in the same order.
    var start = y, hs = c.sections.map(function (s) { return section(s, 0, 0, COL, measure) ; });
    var sum = function (a) { return a.reduce(function (p, q) { return p + q; }, 0); };
    var limit = H - M - LINE - 4, best = 0, low = Infinity, n = hs.length;
    function tryIt(right) {      // bit i set = part i goes in the right column
      var t = Math.max(sum(hs.filter(function (_, i) { return !(right >> i & 1); })), sum(hs.filter(function (_, i) { return right >> i & 1; })));
      if (t < low) { low = t; best = right; }
    }
    for (var k = 0; k <= n; k++) tryIt((1 << n) - (1 << k));
    if (start + low - 12 > limit) for (var m = 0; m < 1 << n; m++) tryIt(m);
    var ends = [start, start];
    c.sections.forEach(function (s, i) { var col = best >> i & 1; ends[col] = section(s, M + col * (COL + GAP), ends[col], COL, measure, ops); });

    var bottom = Math.max(ends[0], ends[1]) - 12, fits = bottom <= limit, h = fits ? H : Math.ceil(bottom + LINE + 4 + M);
    var foot = nl ? "Gemaakt met ZonTijd. Maak er zelf een: zontijd.nl/oppaskaart" : "Made with ZonTijd. Make your own: zontijd.nl/oppaskaart";
    ops.push({ t: "text", x: M, y: h - M, size: SIZE, color: C.ink2, s: foot });
    var full = ends[0] >= ends[1] ? 0 : 1, at = -1;
    if (!fits) for (var i = 0; i < n; i++) if ((best >> i & 1) === full && c.sections[i].key !== "pen" && (at < 0 || hs[i] > hs[at])) at = i;
    return { w: W, h: h, page: H, ops: ops, fits: fits, long: at < 0 ? "" : c.sections[at].key, longTitle: at < 0 ? "" : c.sections[at].title };
  }

  function esc(v) { return String(v).replace(/[&<>"']/g, function (x) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[x]; }); }
  function svg(l, title) {
    var r = function (n) { return Math.round(n * 100) / 100; };
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + l.w + " " + l.h + '" role="group" aria-label="' + esc(title) + '"><rect width="' + l.w + '" height="' + l.h + '" fill="#ffffff"/>' +
      l.ops.map(function (o) {
        return o.t === "rect" ? '<rect x="' + r(o.x) + '" y="' + r(o.y) + '" width="' + r(o.w) + '" height="' + r(o.h) + '" rx="' + (o.r || 0) + '" fill="' + o.color + '"/>'
          : '<text x="' + r(o.x) + '" y="' + r(o.y) + '" font-size="' + o.size + '" font-weight="' + (o.bold ? 700 : 500) + '" fill="' + o.color + '">' + esc(o.s) + "</text>";
      }).join("") + (l.fits ? "" : '<rect class="cut" x="0" y="' + l.page + '" width="' + l.w + '" height="1.5" fill="#c2452b"/>') + "</svg>";
  }
  return { W: W, H: H, SIZE: SIZE, STEPS: STEPS, step: step, word: word, card: card, layout: layout, svg: svg };
});
