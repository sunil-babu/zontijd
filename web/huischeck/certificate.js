/* What comes out of the house check: the picture to share (1080 x 1350, like the card on /jaar/) and the A4 for a buyer.
   Every version says that it is a self-check. The picture and the message never get an address, a name or an open item:
   share() below is all they know. No page, network or storage in here; paint() is handed a canvas and card.js' brushes. */
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make(require("./checks.js"), require("../apparaten/vault.js"));
  else root.ZTCert = make(root.ZTHouse, root.ZV);
})(typeof self !== "undefined" ? self : this, function (H, V) {
  "use strict";
  var LINK = "zontijd.nl/huischeck";

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function counts(r, en) {
    var out = [r.checked + (en ? (r.checked === 1 ? " item checked" : " items checked") : (r.checked === 1 ? " punt nagelopen" : " punten nagelopen"))];
    if (r.na.length) out.push(r.na.length + (en ? " not applicable" : " niet van toepassing"));
    if (r.skip.length) out.push(r.skip.length + (en ? " skipped" : " overgeslagen"));
    return out;
  }

  // Everything on the picture. check = {year, at, items}; example = a made-up one, and it says so.
  function share(check, lang, example) {
    var en = lang === "en", r = H.result(check.items);
    return { kind: r.kind, year: check.year, title: H.title(r, check.year, lang), self: H.say(H.SELF, lang),
      over: (en ? "House check " : "Huischeck ") + check.year, date: V.longDay(H.dayOf(check), lang), dated: en ? "date of the check" : "datum van de check", counts: counts(r, en),
      cta: (en ? "Do the check: " : "Doe de check: ") + LINK, example: example ? (en ? "EXAMPLE" : "VOORBEELD") : "" };
  }
  // The picture in words: its text alternative.
  function words(s) { return [s.example, s.over, s.title, s.self, s.date, s.counts.join(", "), s.cta].filter(Boolean).join(". ").replace(/\.\./g, "."); }
  // The message with it. Something still open? Then it doesn't say so: that is up to the visitor.
  function message(check, lang) {
    var en = lang === "en", ok = H.result(check.items).kind === "ok", y = check.year;
    return (en ? (ok ? "My home is ready for " + y + ". I checked it myself with the house check." : "I did the house check for " + y + ".")
      : (ok ? "Mijn huis is klaar voor " + y + ". Zelf nagelopen met de huischeck." : "Ik heb de huischeck voor " + y + " gedaan.")) +
      (en ? " And your home? " : " En jouw huis? ") + "https://" + LINK + "/";
  }

  /* B = card.js' brushes: {W, H, C, font, wrap, fit, box}. Plain on purpose: nothing here may look like a seal or a stamp. */
  function paint(cv, s, B) {
    var g = cv.getContext("2d"), W = B.W, M = 72, C = B.C, y;
    var main = s.kind === "ok" ? C.teal : C.amber;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, B.H);
    g.fillStyle = C.bg; g.fillRect(0, 0, W, B.H);
    [[330, .10], [250, .16], [170, 1]].forEach(function (c) { g.globalAlpha = c[1]; g.beginPath(); g.arc(W - 90, 120, c[0], 0, 7); g.fillStyle = C.amber; g.fill(); });
    g.globalAlpha = 1; g.textBaseline = "alphabetic"; g.textAlign = "left";
    g.fillStyle = C.ink; g.font = B.font(800, 44); g.fillText("ZonTijd", M, 122);
    g.fillStyle = C.ink2; g.font = B.font(600, 34); g.fillText(s.over, M, 176);
    if (s.example) { g.font = B.font(700, 26); var ew = g.measureText(s.example).width; B.box(g, M, 206, ew + 36, 46, 23, "rgba(255,255,255,.14)"); g.fillStyle = C.ink; g.fillText(s.example, M + 18, 238); }
    // the result, and straight under it that nobody inspected anything
    g.fillStyle = main; B.fit(g, s.title, 800, 124, W - 2 * M); g.fillText(s.title, M - 4, 500);
    g.fillStyle = C.ink; g.font = B.font(700, 42);
    y = 576; B.wrap(g, s.self, W - 2 * M).forEach(function (l) { g.fillText(l, M, y); y += 56; });
    // date and count
    y = 720;
    [[s.date, s.dated], [s.counts[0], s.counts.slice(1).join(", ")]].forEach(function (row) {
      B.box(g, M, y, W - 2 * M, 160, 28, C.row); B.box(g, M, y + 26, 8, 108, 4, main);
      g.fillStyle = C.ink; B.fit(g, row[0], 800, 54, W - 2 * M - 80); g.fillText(row[0], M + 44, row[1] ? y + 76 : y + 98);
      if (row[1]) { g.fillStyle = C.ink2; g.font = B.font(500, 32); g.fillText(row[1], M + 44, y + 122); }
      y += 176;
    });
    g.font = B.font(800, 40); B.fit(g, s.cta, 800, 40, W - 2 * M - 80); var cw = g.measureText(s.cta).width;
    B.box(g, M, 1168, cw + 80, 92, 46, C.amber); g.fillStyle = C.bg; g.fillText(s.cta, M + 40, 1228);
  }

  // The page for a buyer: every item with its answer, also the open ones. address = only when the visitor asked for it.
  function buyer(check, lang, address) {
    var en = lang === "en", r = H.result(check.items);
    return '<section class="hc-paper"><p class="hc-ey">ZonTijd</p><h1>' + (en ? "Self-check " : "Zelfcheck ") + check.year + "</h1>" +
      '<p class="hc-self"><b>' + H.say(H.SELF, lang) + "</b><br>" + H.say(H.BUYER, lang) + "</p>" +
      '<p class="hc-facts">' + [address ? "<b>" + esc(address) + "</b>" : "", (en ? "Date: " : "Datum: ") + V.longDay(H.dayOf(check), lang), counts(r, en).join(", ")].filter(Boolean).join("<br>") + "</p>" +
      "<table><thead><tr><th>" + (en ? "Item" : "Punt") + "</th><th>" + (en ? "Resident's answer" : "Antwoord van de bewoner") + "</th></tr></thead><tbody>" +
      H.LIST.map(function (x) {
        var a = check.items[x.key], known = r[a] && r[a].indexOf(x.key) >= 0;
        return "<tr><td>" + esc(H.say(x.short, lang)) + '</td><td class="hc-' + (known ? a : "open") + '">' + (known ? H.say(H.ANSWERS[a], lang) : en ? "Not answered" : "Niet beantwoord") + "</td></tr>";
      }).join("") + "</tbody></table>" +
      '<p class="hc-foot">' + (en ? "Filled in by the resident with the ZonTijd house check. ZonTijd has not seen or verified the answers. " : "Ingevuld door de bewoner met de huischeck van ZonTijd. ZonTijd heeft de antwoorden niet gezien of gecontroleerd. ") + LINK + "</p></section>";
  }

  return { share: share, words: words, message: message, paint: paint, buyer: buyer, LINK: LINK };
});
