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

  // o: {lang, plus, icon(name, class)}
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

  // ------------------------------------------------------------ Plus: the 5-year plan
  function lock(k) {
    var T = k.T;
    return '<div class="card lockcard one"><div><h3>' + k.icon("lock", "t-amber") + T("Wat komt er de komende 5 jaar op je af? Dat zit in Plus.", "What's coming in the next 5 years? That's in Plus.") + "</h3><p>" +
      T("Al je apparaten op volgorde, wat het per jaar ongeveer kost en wat je per maand opzij kunt zetten.", "All your devices in order, roughly what each year costs and what to set aside a month.") +
      '</p></div><div class="pay"><a class="btn primary" href="../plus/?van=eerst#plans"><span>' + T("Bekijk Plus", "See Plus") + "</span>" + k.icon("arrow") + "</a></div></div>";
  }
  function yearTable(k, rows) {
    var T = k.T;
    return '<div class="etable"><table><thead><tr><th>' + T("Jaar", "Year") + "</th><th>" + T("Gemiddeld aan de beurt", "Due on average") + '</th><th class="n">' + T("Kosten", "Cost") + "</th></tr></thead><tbody>" + rows.map(function (y) {
      return "<tr><td>" + y.year + "</td><td>" + (y.items.map(function (x) { return k.name(x.dev) + (x.cost && x.cost.paid ? "<small>" + costText(k, x) + "</small>" : !x.cost ? "<small>" + T("kosten nog niet ingevuld", "cost not filled in yet") + "</small>" : ""); }).join("<br>") || "–") +
        '</td><td class="n">' + (y.sum ? k.eur(y.sum) + (y.open ? " + ?" : "") : y.open ? "?" : "–") + "</td></tr>";
    }).join("") + "</tbody></table></div>";
  }
  function monthBlock(k, m) {
    var T = k.T, h = "";
    if (m.items.length) h += '<p class="emonth">' + T("Zet per maand ongeveer <b>" + k.eur(m.total) + "</b> opzij", "Set aside about <b>" + k.eur(m.total) + "</b> a month") + '</p><div class="etable"><table><thead><tr><th>' + T("Apparaat", "Device") + '</th><th class="n">' + T("Kosten", "Cost") + '</th><th class="n">' + T("Maanden", "Months") + '</th><th class="n">' + T("Per maand", "A month") + "</th></tr></thead><tbody>" +
      m.items.map(function (i) { return "<tr><td>" + k.name(i.x.dev) + '</td><td class="n">' + k.eur(i.x.cost.value) + (i.x.cost.paid ? "<small>" + T("wat jij toen betaalde", "what you paid then") + "</small>" : "") + '</td><td class="n">' + i.months + '</td><td class="n">' + k.eur(i.amount) + "</td></tr>"; }).join("") + "</tbody></table></div>" +
      '<p class="hint">' + T("De kosten, gedeeld door de maanden tot vervangen gemiddeld aan de orde is. We rekenen met minstens 12 maanden.", "The cost, divided by the months until replacing is due on average. We count at least 12 months.") + "</p>";
    if (m.open.length) h += '<p class="hint">' + T("Niet meegeteld, want de kosten zijn nog niet ingevuld: ", "Not counted, because the cost isn't filled in yet: ") + m.open.map(function (x) { return k.name(x.dev); }).join(", ") + ".</p>";
    return h;
  }
  // The years and the amount per month, on the page and on paper.
  function tables(k, r, day) {
    return "<h4>" + k.T("Per jaar", "Per year") + "</h4>" + yearTable(k, L.years(r.ranked, day)) + "<h4>" + k.T("Per maand", "Per month") + "</h4>" + monthBlock(k, L.monthly(r.ranked, day));
  }
  // The email 6 months ahead, one switch per device, nothing on by default. m: {state, busy, err}; null = the Worker can't write it.
  function mails(k, r, day, m) {
    var T = k.T, h, wait = r.ranked.filter(function (x) { return x.state === "before"; });
    if (!m || !m.state || !wait.length) return "";
    h = "<h4>" + T("Een mail, 6 maanden vooraf", "An email, 6 months ahead") + "</h4>";
    if (m.state === "cloud" || m.state === "free") return h + '<p class="hint">' + (m.state === "cloud" ? T('Deze mail werkt via de <a href="#cloud">cloud-backup</a>. Zet die eerst aan.', 'This email works through the <a href="#cloud">cloud backup</a>. Turn that on first.')
      : T('Je cloud-backup kent je Plus nog niet. Koppel die <a href="#cloud">onderaan</a>, dan kun je de mail aanzetten.', 'Your cloud backup doesn\'t know your Plus yet. Link it <a href="#cloud">at the bottom</a>, then you can turn the email on.')) + "</p>";
    if (m.state === "ready") h += '<p class="hint">' + T("Hiermee zet je ook de gewone herinneringen per mail aan, over garantie en onderhoud. We bewaren daarvoor je e-mailadres, de datums en de namen van je apparaten.",
      "This also turns on the ordinary email reminders about warranty and service. For that we keep your email address, the dates and your devices' names.") + "</p>";
    h += '<ul class="emails">' + wait.map(function (x) {
      var on = m.state === "on" && x.dev.replace_mail === "1", at = V.addDays(x.from, -L.MAIL_DAYS), soon = V.daysBetween(day, at) <= 0;
      return "<li><span><b>" + k.name(x.dev) + "</b><small>" + (on ? T("Staat aan. ", "On. ") : "") + (soon ? T("De mail komt binnen een paar dagen.", "The email comes within a few days.") : T("De mail komt rond ", "The email comes around ") + V.fmt(at, k.en ? "en" : "nl") + ".") + "</small></span>" +
        '<button type="button" class="btn ghost sm" ' + (on ? "data-remoff" : "data-remon") + '="replace" data-id="' + esc(x.dev.id) + '" aria-label="' + (on ? T("Zet de mail uit voor ", "Turn off the email for ") : T("Mail me over ", "Email me about ")) + k.name(x.dev) + '"' + (m.busy ? " disabled" : "") + ">" + (on ? T("Zet uit", "Turn off") : k.icon("bell") + T("Mail me", "Email me")) + "</button></li>";
    }).join("") + "</ul>";
    return h + (m.err ? '<p class="hint warn" role="alert">' + esc(m.err) + "</p>" : "");
  }
  function plan(k, r, day, o) {
    var T = k.T;
    return '<div class="card panel eplan"><h3>' + T("Je 5-jarenplan", "Your 5-year plan") + ' <span class="badge yes">Plus</span></h3><ol class="elist">' + r.ranked.map(function (x, i) {
      return "<li><b>" + k.name(x.dev) + "</b><span>" + esc(L.text(x, k.en ? "en" : "nl")) + "</span>" + (x.cost ? "<span>" + costText(k, x) + "</span>" : "") + (i && (!x.cost || x.cost.paid) ? costForm(k, x.dev, "plan") : "") + "</li>";
    }).join("") + "</ol>" + tables(k, r, day) + mails(k, r, day, o.mail) +
      '<div><button type="button" class="btn ghost sm" data-planprint>' + k.icon("doc") + T("Print of bewaar als PDF", "Print or save as PDF") + "</button></div></div>";
  }
  // The same plan for paper (the #sheet of /apparaten/).
  function paper(devices, day, o) {
    var k = kit(o), T = k.T, r = L.rank(devices, day);
    return "<h1>" + T("5-jarenplan voor je apparaten", "5-year plan for your devices") + '</h1><p class="sub">' + V.fmt(day, k.en ? "en" : "nl") + "</p><h2>" + T("Op volgorde", "In order") + "</h2><table><tr><th>" + T("Apparaat", "Device") + "</th><th>" + T("Leeftijd", "Age") + "</th><th>" + T("Gaat gemiddeld mee", "Lasts on average") + "</th><th>" + T("Vervangen gemiddeld", "Replacing on average") + "</th></tr>" +
      r.ranked.map(function (x) { return "<tr><td>" + k.name(x.dev) + "</td><td>" + (x.about ? T("ca. ", "about ") : "") + x.age + T(" jaar", x.age === 1 ? " year" : " years") + "</td><td>" + k.life(x.life) + "</td><td>" + k.when(x) + "</td></tr>"; }).join("") + "</table>" + tables(k, r, day).replace(/(<\/?)h4>/g, "$1h2>") +
      "<footer>" + T("Gemiddelden, geen voorspelling: een apparaat kan eerder stoppen of veel langer meegaan. Hulp bij het plannen, geen financieel advies. Gemaakt met ZonTijd, zontijd.nl.", "Averages, not a prediction: a device can stop sooner or last much longer. Planning help, not financial advice. Made with ZonTijd, zontijd.nl.") + "</footer>";
  }

  // The whole section. o: {lang, plus, icon, wait, mail}. wait = still asking whether Plus runs: show neither the plan nor the lock.
  function html(devices, day, o) {
    var k = kit(o), T = k.T, r = L.rank(devices, day), first = r.ranked[0], more = r.ranked.slice(1).filter(function (x) { return x.soon; }).length, h = "";
    if (first && !first.soon) h += '<p class="note teal">' + T("Goed nieuws: de komende 5 jaar verwachten we niets groots.", "Good news: we don't expect anything big in the next 5 years.") + "</p>";
    if (first) h += firstCard(k, first, o.plus);
    else h += '<div class="card panel"><p>' + (r.nodate.length ? T("Vul bij een apparaat de datum van installatie of aankoop in, of het jaar ongeveer. Dan zie je hier wat gemiddeld als eerste aan vervanging toe is.", "Add the date a device was installed or bought, or roughly the year. Then you see here what is usually due for replacing first.")
      : T("Voor deze apparaten is geen betrouwbaar gemiddelde bekend. Voeg bijvoorbeeld je ketel, wasmachine of zonnepanelen toe.", "No reliable average is known for these devices. Add your boiler, washing machine or solar panels, for example.")) + "</p></div>";
    if (more) h += '<p class="emore">' + (more === 1 ? T("Nog <b>1 ander apparaat</b> is binnen 5 jaar gemiddeld aan vervanging toe.", "<b>1 other device</b> is due for replacing within 5 years on average.") : T("Nog <b>" + more + " andere apparaten</b> zijn binnen 5 jaar gemiddeld aan vervanging toe.", "<b>" + more + " other devices</b> are due for replacing within 5 years on average.")) + "</p>";
    h += rest(k, r, o.plus);
    if (first) h += o.plus ? plan(k, r, day, o) : o.wait ? "" : lock(k);
    return h + how(k) + '<p class="hint">' + T("Dit is hulp bij het plannen, geen financieel advies.", "This is planning help, not financial advice.") + "</p>";
  }

  return { html: html, paper: paper, active: active };
});
