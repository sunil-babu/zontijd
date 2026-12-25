/* Draws the shareable energy year card (1080 x 1350, fits WhatsApp and Instagram) on a canvas.
   Everything on it comes from the visitor's own numbers and engage.js; no name, no address. */
(function () {
  "use strict";
  var W = 1080, H = 1350, E = window.ZTEngage;
  var C = { bg: "#13293f", row: "rgba(255,255,255,.075)", ink: "#ffffff", ink2: "#c3ced9", amber: "#f0b437", teal: "#4fcabe", coral: "#ff8d74" };
  // key -> [nl name, en name, nl line, en line]
  var PERSONA = {
    sun: ["Zonnekampioen", "Sun Champion", "Stuurt meer stroom terug dan het van het net haalt.", "Sends back more power than it takes from the grid."],
    gasfree: ["Gasvrije Pionier", "Gas-free Pioneer", "Geen kuub gas meer nodig.", "Doesn't need any gas at all."],
    saver: ["Zuinige Topper", "Super Saver", "Minder gas én minder stroom dan de meeste.", "Less gas and less power than most."],
    cosy: ["Warme Spaarder", "Cosy Saver", "Lekker warm, met opvallend weinig gas.", "Nice and warm, with remarkably little gas."],
    watt: ["Wattenfluisteraar", "Watt Whisperer", "Haalt opvallend weinig stroom van het net.", "Takes remarkably little power from the grid."],
    driver: ["Stille Rijder", "Silent Driver", "Tankt gewoon thuis, uit het stopcontact.", "Fills up at home, from a socket."],
    panels: ["Zonnevanger", "Sun Catcher", "Laat het dak een deel van het werk doen.", "Lets the roof do some of the work."],
    lively: ["Levendig Huis", "Lively House", "Hier gebeurt altijd wat.", "There's always something going on here."],
    middle: ["Gulden Middenweg", "Golden Mean", "Precies zoals een huis hoort te zijn.", "Just what a home should be."]
  };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var num = function (x) { return Math.round(x).toLocaleString(ZT.lang() === "en" ? "en-GB" : "nl-NL"); };
  var font = function (w, s) { return w + " " + s + 'px Manrope, "Segoe UI", Roboto, sans-serif'; };

  function pctText(p) {
    if (Math.abs(p) <= 2) return T("Evenveel", "As much");
    return Math.abs(p) + "% " + (p < 0 ? T("minder", "less") : T("meer", "more"));
  }
  /* The rows on the card, also used for its text alternative and the message to share.
     c: {b: {imp, exp, gas, solar, ev}, cmp, lost (EUR a year or null)} -> [{color, big, small, exact}] */
  function rows(c) {
    var h = c.cmp.avg, home = T(h.nl, h.en), out = [], b = c.b;
    var than = function (p) { return Math.abs(p) <= 2 ? T("als een gemiddelde ", "as an average ") : T("dan een gemiddelde ", "than an average "); };
    // Neuter words take no -e in Dutch: "een gemiddeld appartement", "een gemiddeld vrijstaand huis".
    var avg = function (p) { return ZT.lang() === "nl" && (c.cmp.home === "flat" || c.cmp.home === "detached") ? than(p).replace("gemiddelde", "gemiddeld") : than(p); };
    out.push(b.gas > 0 ? { color: C.coral, big: pctText(c.cmp.gasPct), small: "gas " + avg(c.cmp.gasPct) + home, exact: num(b.gas) + " m³" }
      : { color: C.coral, big: "0 m³", small: T("gas: helemaal niets nodig", "of gas: none needed at all"), exact: "" });
    out.push({ color: C.amber, big: pctText(c.cmp.powerPct), small: T("stroom van het net ", "power from the grid ") + avg(c.cmp.powerPct) + home, exact: num(b.imp) + " kWh" });
    if (b.solar && c.lost >= 10) {
      out.push({ color: C.teal, big: "€" + num(Math.round(c.lost / 10) * 10) + T(" minder", " less"), small: T("per jaar van mijn panelen nu salderen stopt (schatting)", "a year from my panels as net metering ends (estimate)"), exact: num(b.exp) + T(" kWh terug", " kWh sent back") });
    } else {
      out.push({ color: C.teal, big: num(E.carKm(b.imp)) + " km", small: T("zo ver komt een elektrische auto op mijn stroom van een jaar", "is how far an electric car gets on my power for a year"), exact: "" });
    }
    return out;
  }

  /* The label on a card made from meter data. src: jaar.js' live numbers -> "" when the numbers were typed in. */
  function basis(src) {
    if (!src) return "";
    return src.est ? T("SCHATTING UIT ", "ESTIMATE FROM ") + src.est + T(" DAGEN METERDATA", " DAYS OF METER DATA") : src.measured && !src.bill && src.imp != null && src.gas != null ? T("GEMETEN MET MIJN EIGEN METER", "MEASURED WITH MY OWN METER") : "";
  }

  function wrap(g, text, max) {
    var out = [], line = "";
    text.split(" ").forEach(function (w) {
      var t = line ? line + " " + w : w;
      if (g.measureText(t).width > max && line) { out.push(line); line = w; } else line = t;
    });
    if (line) out.push(line);
    return out;
  }
  function fit(g, text, weight, size, max) {
    do { g.font = font(weight, size); size -= 2; } while (g.measureText(text).width > max && size > 24);
  }
  function box(g, x, y, w, h, r, fill) { g.beginPath(); g.roundRect(x, y, w, h, r); g.fillStyle = fill; g.fill(); }

  /* opt: {year, exact (show kWh and m³), example} */
  function draw(cv, c, opt) {
    var g = cv.getContext("2d"), p = PERSONA[c.persona], M = 72;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
    // the sun, half behind the top right corner
    [[330, .10], [250, .16], [170, 1]].forEach(function (s) { g.globalAlpha = s[1]; g.beginPath(); g.arc(W - 90, 120, s[0], 0, 7); g.fillStyle = C.amber; g.fill(); });
    g.globalAlpha = 1;
    g.textBaseline = "alphabetic"; g.textAlign = "left";
    g.fillStyle = C.ink; g.font = font(800, 44); g.fillText("ZonTijd", M, 122);
    g.fillStyle = C.ink2; g.font = font(600, 34); g.fillText(T("Mijn energiejaar ", "My energy year ") + opt.year, M, 176);
    var tag = opt.example ? T("VOORBEELD", "EXAMPLE") : basis(c.src);
    if (tag) { g.font = font(700, 26); var ew = g.measureText(tag).width; box(g, M, 206, ew + 36, 46, 23, "rgba(255,255,255,.14)"); g.fillStyle = C.ink; g.fillText(tag, M + 18, 238); }
    // the nickname
    g.fillStyle = C.ink2; g.font = font(600, 36); g.fillText(T("Mijn huis is een", "My home is a"), M, 372);
    var name = T(p[0], p[1]);
    g.fillStyle = C.amber; fit(g, name, 800, 112, W - 2 * M); g.fillText(name, M - 4, 482);
    g.fillStyle = C.ink; g.font = font(500, 36);
    wrap(g, T(p[2], p[3]), W - 2 * M).slice(0, 2).forEach(function (l, i) { g.fillText(l, M, 548 + i * 46); });
    // three rows
    rows(c).forEach(function (r, i) {
      var y = 632 + i * 176, x = M + 44, max = W - 2 * M - 80;
      box(g, M, y, W - 2 * M, 160, 28, C.row);
      box(g, M, y + 26, 8, 108, 4, r.color);
      g.fillStyle = C.ink; g.font = font(800, 58); g.fillText(r.big, x, y + 72);
      if (opt.exact && r.exact) { g.fillStyle = C.ink2; g.font = font(600, 32); g.textAlign = "right"; g.fillText(r.exact, W - M - 36, y + 68); g.textAlign = "left"; }
      g.fillStyle = C.ink2; g.font = font(500, 30);
      var ls = wrap(g, r.small, max);
      if (ls.length > 1) { g.font = font(500, 27); ls = wrap(g, r.small, max); }
      if (ls.length > 1) ls.slice(0, 2).forEach(function (l, k) { g.fillText(l, x, y + 109 + k * 34); });
      else g.fillText(ls[0], x, y + 120);
    });
    // the invitation
    g.fillStyle = C.ink; g.font = font(800, 42); g.fillText(T("En jouw huis?", "And your home?"), M, 1232);
    g.font = font(800, 36); var u = "zontijd.nl/jaar", uw = g.measureText(u).width;
    box(g, W - M - uw - 60, 1180, uw + 60, 78, 39, C.amber); g.fillStyle = C.bg; g.fillText(u, W - M - uw - 30, 1231);
    g.fillStyle = C.ink2; g.font = font(500, 24);
    g.fillText(T("Vergeleken met het CBS-gemiddelde van ", "Compared with the CBS average for ") + E.BENCH.year + T(" per soort huis", " per kind of home"), M, 1306);
  }

  /* The same card as one sentence: the canvas' text alternative and the message to share. */
  function words(c) {
    var p = PERSONA[c.persona], r = rows(c);
    return T("Mijn huis is een ", "My home is a ") + T(p[0], p[1]) + ". " + r.slice(0, 2).map(function (x) { return x.big + " " + x.small; }).join("\n").replace(/\n(.)/, function (m, a) { return T(" en ", " and ") + a.toLowerCase(); }) + "." +
      (c.src && c.src.est ? T(" (Schatting uit " + c.src.est + " dagen meterdata.)", " (Estimate from " + c.src.est + " days of meter data.)") : "");
  }
  function ready() {   // the canvas needs the site font loaded, or it falls back silently
    var d = document.fonts;
    return d && d.load ? Promise.all([500, 600, 700, 800].map(function (w) { return d.load(w + " 40px Manrope"); })).catch(function () {}) : Promise.resolve();
  }
  window.ZTCard = { draw: draw, rows: rows, words: words, basis: basis, ready: ready, persona: function (k) { return PERSONA[k]; },
    brush: { W: W, H: H, C: C, font: font, wrap: wrap, fit: fit, box: box } };   // for the certificate of /huischeck/
})();
