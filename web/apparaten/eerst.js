/* The section "Wat gaat er eerst stuk?" on /apparaten/ (#eerst) as HTML text, from the calculation in lifespan.js.
   Nothing here touches the page, the network or storage, so node can test exactly what a visitor gets:
   without Plus only the first device is named, the rest is a number (tests/test_lifespan.py). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./vault.js"), require("./lifespan.js"));
  else root.ZVFirst = factory(root.ZV, root.ZVLife);
})(this, function (V, L) {
  "use strict";

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  // Plus or Plus Live that is still running (the answer of /api/me), the same rule as /rekening/.
  function active(me) { return !!(me && me.status === "active"); }

  // o: {lang, plus, icon(name)}
  function kit(o) {
    var en = o.lang === "en", T = function (nl, e) { return en ? e : nl; };
    return { en: en, T: T, icon: o.icon || function () { return ""; },
      eur: function (n) { return "€\u00a0" + String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, en ? "," : "."); },
      name: function (d) { return esc(d.name || L.WORDS[V.category(d)][en ? 1 : 0]); },
      life: function (l) { return l.low === l.high ? T("ongeveer " + l.low + " jaar", "about " + l.low + " years") : T(l.low + " tot " + l.high + " jaar", l.low + " to " + l.high + " years"); },
      when: function (x) { return x.from.y === x.to.y ? T("rond ", "around ") + x.from.y : x.from.y + T(" tot ", " to ") + x.to.y; } };
  }
  function source(k, row) { return '<a href="' + row.url + '" target="_blank" rel="noopener">' + esc(row.source) + "</a>"; }

  function costText(k, x) {
    if (!x.cost) return "";
    return k.eur(x.cost.value) + (x.cost.paid ? k.T(" (wat jij toen betaalde)", " (what you paid then)") : "");
  }
  function costForm(k, dev, where) {
    var id = "cost-" + where + "-" + esc(dev.id);
    return '<form class="ecost" data-form="cost"><input type="hidden" name="id" value="' + esc(dev.id) + '"><label for="' + id + '">' + k.T("Wat zou een nieuwe kosten?", "What would a new one cost?") +
      '</label><span><input class="in" id="' + id + '" name="replace_cost" inputmode="decimal" maxlength="12" value="' + esc(dev.replace_cost) + '" placeholder="€"><button class="btn ghost sm" type="submit">' + k.T("Bewaar", "Save") + "</button></span></form>";
  }

  function firstCard(k, x, plus) {
    var T = k.T, cat = V.category(x.dev), row = L.LIFE[cat], note = row[k.en ? "en" : "nl"];
    var facts = [[T("Gaat gemiddeld mee", "Lasts on average"), k.life(x.life)], [T("Vervangen gemiddeld aan de orde", "Replacing due on average"), k.when(x)],
      [T("Bron", "Source"), source(k, row)]];
    if (x.cost) facts.splice(2, 0, [x.cost.paid ? T("Kosten", "Cost") : T("Een nieuwe kost ongeveer", "A new one costs about"), costText(k, x)]);
    return '<div class="card panel efirst"><p class="eyebrow">' + T("Waarschijnlijk als eerste aan de beurt", "Probably first in line") + "</p><h3>" + k.name(x.dev) + '</h3><p class="etext">' + esc(L.text(x, k.en ? "en" : "nl")) + "</p>" +
      (x.moved ? "<p>" + T("De garantie loopt tot ", "The warranty runs until ") + V.fmt(x.from, k.en ? "en" : "nl") + T(". Daarom begint de periode pas dan.", ". That's why the period only starts then.") + "</p>" : "") +
      "<dl>" + facts.map(function (f) { return "<dt>" + f[0] + "</dt><dd>" + f[1] + "</dd>"; }).join("") + "</dl>" + (note ? '<p class="hint">' + esc(note) + "</p>" : "") +
      (plus && x.cost && !x.cost.paid ? "" : costForm(k, x.dev, "first")) +
      '<ul class="etips"><li>' + k.icon("check") + "<span>" + T("Laat onderhoud op tijd doen.", "Have it serviced on time.") + "</span></li><li>" + k.icon("doc") + "<span>" +
      T("Bewaar je factuur en garantiebewijs, hier in de kluis.", "Keep your invoice and warranty certificate, here in the vault.") + "</span></li><li>" + k.icon("info") + "<span>" +
      T("Vergelijk voordat hij uitvalt. Dan kies je rustig.", "Compare before it fails. Then you choose calmly.") +
      ((cat === "boiler" || cat === "heat_pump") && x.soon ? " " + T('Nu <a href="../check/">vergelijken met de Loont het?-check</a> is makkelijker dan wanneer de verwarming uitvalt.', 'Comparing now with the <a href="../check/">Is it worth it? check</a> is easier than when the heating fails.') : "") + "</span></li></ul></div>";
  }

  function how(k) {
    var T = k.T, en = k.en, cats = Object.keys(L.LIFE);
    return '<details class="more ehow"><summary>' + T("Hoe rekenen we dit?", "How do we work this out?") + "</summary><p>" +
      T("We tellen het gemiddelde aantal jaren op bij de datum van installatie of aankoop. Weet je alleen het jaar, dan rekenen we vanaf het midden van dat jaar. De periode begint nooit voordat je garantie afloopt. Het is een gemiddelde: jouw apparaat kan eerder stoppen of veel langer meegaan. Gebruik deze jaren niet voor een garantieclaim, want daar gelden andere regels voor.",
        "We add the average number of years to the date it was installed or bought. If you only know the year, we count from the middle of it. The period never starts before your warranty ends. It is an average: yours can stop sooner or last much longer. Don't use these years for a warranty claim, because other rules apply there.") +
      '</p><div class="etable"><table><thead><tr><th>' + T("Apparaat", "Device") + "</th><th>" + T("Gemiddeld", "Average") + "</th><th>" + T("Bron", "Source") + "</th></tr></thead><tbody>" + cats.map(function (c) {
        var r = L.LIFE[c], note = r[en ? "en" : "nl"];
        return "<tr><td>" + esc(V.CATEGORIES[c][en ? 1 : 0]) + "</td><td>" + k.life(r) + "</td><td>" + source(k, r) + T(", bekeken op ", ", checked ") + V.fmt(V.parseDay(r.checked), en ? "en" : "nl") + (note ? "<small>" + esc(note) + "</small>" : "") + "</td></tr>";
      }).join("") + '</tbody></table></div><p class="hint">' + T("Voor de andere soorten is geen betrouwbaar gemiddelde bekend. Daar gokken we niet naar.", "For the other kinds no reliable average is known. We don't guess those.") + "</p></details>";
  }

  // What could not be ranked. Free: only how many. Plus: which ones.
  function rest(k, r, plus) {
    var T = k.T, out = [];
    function add(list, one, many) {
      if (!list.length) return;
      out.push(list.length + " " + (list.length === 1 ? one : many) + (plus ? ": " + list.map(function (x) { return x.dev.name ? esc(x.dev.name) : esc(V.CATEGORIES[V.category(x.dev)][k.en ? 1 : 0]); }).join(", ") : "") + ".");
    }
    add(r.nodate, T("apparaat heeft nog geen datum. Vul die hieronder in, dan telt het mee", "device has no date yet. Add it below and it counts too"), T("apparaten hebben nog geen datum. Vul die hieronder in, dan tellen ze mee", "devices have no date yet. Add them below and they count too"));
    add(r.future, T("apparaat heeft een datum in de toekomst. Klopt die?", "device has a date in the future. Is that right?"), T("apparaten hebben een datum in de toekomst. Klopt die?", "devices have a date in the future. Is that right?"));
    add(r.unknown, T("apparaat zonder schatting: geen betrouwbaar gemiddelde bekend", "device without an estimate: no reliable average known"), T("apparaten zonder schatting: geen betrouwbaar gemiddelde bekend", "devices without an estimate: no reliable average known"));
    return out.map(function (t) { return '<p class="hint">' + t.replace("?.", "?") + "</p>"; }).join("");
  }

  // The whole section. o: {lang, plus, icon}
  function html(devices, day, o) {
    var k = kit(o), T = k.T, r = L.rank(devices, day), first = r.ranked[0], more = r.ranked.slice(1).filter(function (x) { return x.soon; }).length, h = "";
    if (first && !first.soon) h += '<p class="note teal">' + T("Goed nieuws: de komende 5 jaar verwachten we niets groots.", "Good news: we don't expect anything big in the next 5 years.") + "</p>";
    if (first) h += firstCard(k, first, o.plus);
    else h += '<div class="card panel"><p>' + (r.nodate.length ? T("Vul bij een apparaat de datum van installatie of aankoop in, of het jaar ongeveer. Dan zie je hier wat gemiddeld als eerste aan vervanging toe is.", "Add the date a device was installed or bought, or roughly the year. Then you see here what is usually due for replacing first.")
      : T("Voor deze apparaten is geen betrouwbaar gemiddelde bekend. Voeg bijvoorbeeld je ketel, wasmachine of zonnepanelen toe.", "No reliable average is known for these devices. Add your boiler, washing machine or solar panels, for example.")) + "</p></div>";
    if (more) h += '<p class="emore">' + (more === 1 ? T("Nog <b>1 ander apparaat</b> is binnen 5 jaar gemiddeld aan vervanging toe.", "<b>1 other device</b> is due for replacing within 5 years on average.") : T("Nog <b>" + more + " andere apparaten</b> zijn binnen 5 jaar gemiddeld aan vervanging toe.", "<b>" + more + " other devices</b> are due for replacing within 5 years on average.")) + "</p>";
    h += rest(k, r, o.plus);
    return h + how(k) + '<p class="hint">' + T("Dit is hulp bij het plannen, geen financieel advies.", "This is planning help, not financial advice.") + "</p>";
  }

  return { html: html, active: active };
});
