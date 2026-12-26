/* ZonTijd Bill Guard / Rekeningwacht (zontijd.nl/rekening/). Two checks, both run in the visitor's browser:
   1. the monthly check: where this year's bill is heading and what the monthly payment should be;
   2. the yearly bill check: do the readings, prices, feed-in costs and advance payments on the bill match
      the contract and the meter? With a ready-written Dutch letter to the supplier when they don't.
   Free: the first monthly check in full, and for the yearly bill whether something is off and by how much.
   Plus: every next month with a reminder (sent by plus_cloud.guard_alerts), the line-by-line table and the letter.
   Sums: assets/guard.js. Nothing leaves the browser, except for Plus subscribers who press "Watch my bill":
   the outcome of the last check and, if there is none yet, the same year summary as /contract/. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var esc = function (x) { return String(x).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var G = window.ZTGuard, D = null, ME = null, RES = null, YB = null, SAMPLE = false, GAIN = 0, YEAR = null, OPTS = null;
  var KEY = "zt-guard", CKEY = "zt-contract";
  var CF = ["imp", "exp", "gas", "type", "kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"];   // shared with /contract/
  var GF = ["pay", "from", "paid", "grid", "uImp", "uExp", "uGas", "sImp", "nImp", "sExp", "nExp", "sGas", "nGas"];
  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var num = function (x, d) { return (+x).toLocaleString(loc(), { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
  var eur = function (x) { return (x < 0 ? "−" : "") + "€" + num(Math.abs(Math.round(x))); };
  var eurc = function (x, d) { return (x < 0 ? "−" : "") + "€" + num(Math.abs(x), d == null ? 2 : d); };
  var r10 = function (x) { return Math.round(x / 10) * 10; };
  var day = function (s) { return new Date(s + "T12:00:00Z").toLocaleDateString(loc(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };
  // The energy tax of the year this day (YYYY-MM-DD) falls in; no day = 2026, later years = the newest we know.
  var law = function (d) { return G.LAW[d >= "2027-01-01" ? 2027 : 2026]; };
  var today = function () { var d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10); };
  var v = function (id) { var x = $(id).value; return x === "" ? null : +x; };
  var plus = function () { return SAMPLE || !!(ME && ME.status === "active"); };
  var read = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } };
  var write = function (k, o) { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} };
  var history = function () { return (read(KEY) || {}).history || []; };
  var mode = function () { return $("how").value; };

  // ------------------------------------------------------------ the form
  function show() {
    var t = $("type").value, m = mode(), sun = $("solar").checked;
    document.querySelectorAll("[data-t]").forEach(function (el) { el.hidden = el.dataset.t.split(" ").indexOf(t) < 0; });
    document.querySelectorAll("div[data-how]").forEach(function (el) { el.hidden = el.dataset.how !== m; });
    document.querySelectorAll("[data-sun]").forEach(function (el) { el.hidden = !sun; });
  }
  function keep() {
    if (SAMPLE) return;
    var c = read(CKEY) || {}, g = read(KEY) || {};
    CF.forEach(function (id) { c[id] = $(id).value; });
    c.solar = $("solar").checked; c.ev = $("ev").checked; c.taxIn = $("taxIn").checked;
    write(CKEY, c);
    GF.forEach(function (id) { g[id] = $(id).value; });
    g.how = mode(); write(KEY, g);
  }
  function load() {
    var c = read(CKEY), g = read(KEY);
    if (c) {
      CF.forEach(function (id) { if (c[id] != null) $(id).value = c[id]; });
      $("solar").checked = !!c.solar; $("ev").checked = !!c.ev; $("taxIn").checked = !!c.taxIn;
      if (c.imp) $("solar").dataset.picked = $("ev").dataset.picked = "1";
    }
    if (g) {
      GF.forEach(function (id) { if (g[id] != null) $(id).value = g[id]; });
      if (g.how) $("how").value = g.how;
    }
    if (!$("type").value) $("type").value = "unknown";
  }
  function clear() {
    CF.concat(GF, "photo", "billDate").forEach(function (id) { $(id).value = ""; });
    $("type").value = "unknown"; $("how").value = "bill"; delete $("type").dataset.picked; delete $("how").dataset.picked;
    ["solar", "ev", "taxIn"].forEach(function (id) { $(id).checked = false; delete $(id).dataset.picked; });
  }
  function own() {
    var f = { type: $("type").value, taxIn: $("taxIn").checked };
    CF.slice(4).forEach(function (k) { f[k] = $(k).value; });
    return ZTEngage.contractOf(f, D.switch.tax);
  }

  // ------------------------------------------------------------ reading a bill or the meter
  var hand = function (t) { return [["Zelf invullen", "Fill it in myself"], t.begin]; };
  // "Er is niets kwijt" is only said when that was checked.
  function kept(name) { return function () { var d = read("zt-draft") || {}; return !!d[name] || !!read(KEY) || (name === "rekening" && !$("pay").value && !$("imp").value); }; }
  function fromBill(res, bad) {
    var f = res.fields, y = ZBill.yearly(f);
    if (!res.bill && !res.found.length) { bad("notbill"); return; }
    if (y.imp == null && y.gas == null && y.exp == null && f.kwh == null && f.high == null) { bad("photo"); return; }
    if (y.imp != null) $("imp").value = y.imp;
    if (y.exp != null) { $("solar").dataset.picked = "1"; $("solar").checked = y.exp > 0; if (y.exp > 0) $("exp").value = y.exp; }
    if (y.gas != null) $("gas").value = y.gas;
    $("type").value = f.type === "variable" || f.type === "dynamic" ? f.type : f.high != null && f.low != null ? "tou" : f.type === "fixed" || f.kwh != null ? "fixed" : "unknown";
    ["kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"].forEach(function (k) { if (f[k] != null) $(k).value = f[k]; });
    // A bill that lists the gas price without its energy tax: add this year's.
    if (f.gasPrice == null && f.gasBase > 0) $("gasPrice").value = Math.round((f.gasBase + law(today()).gasTax) * 1e4) / 1e4;
    if (f.kwh != null || f.high != null) $("taxIn").checked = !!f.taxIncluded;
    if (f.to) { var s = G.addDays(f.to, 1), n = 0; while (G.days(s, today()) > 366 && n++ < 10) s = G.addYear(s); $("from").value = s; }
    (f.meter || []).forEach(function (m) { if (m.key === "gas") $("sGas").value = m.end; });
    ["imp", "exp"].forEach(function (k) {
      var rows = (f.meter || []).filter(function (m) { return k === "exp" ? m.key === "exp" : ["imp", "high", "low"].indexOf(m.key) >= 0; });
      if (rows.length) $(k === "imp" ? "sImp" : "sExp").value = rows.reduce(function (a, m) { return a + m.end; }, 0);
    });
    $("photo").value = y.scaled ? String(f.days) : "1";
    show(); readList();
    tool.show(2, "check");
  }
  var readList = function () { ZTEnergy.list(["from", T("Je rekeningjaar begon op", "Your bill year started on"), $("from").value]); };
  function fromMeter(res) {
    var m = G.readMeter((res.texts || []).join("\n")), got = [];
    if (m.imp != null) { $("nImp").value = m.imp; got.push(T("van het net ", "from the grid ") + num(m.imp) + " kWh"); }
    if (m.exp != null) { $("nExp").value = m.exp; $("solar").checked = true; $("solar").dataset.picked = "1"; got.push(T("teruggeleverd ", "sent back ") + num(m.exp) + " kWh"); }
    if (m.gas != null) { $("nGas").value = m.gas; got.push("gas " + num(m.gas) + " m³"); }
    show(); tool.keep();
    $("meterNote").hidden = false;
    $("meterNote").textContent = got.length ? T("Gelezen: ", "Read: ") + got.join(", ") + ". " + T("Vergelijk het met je meter voor je verder gaat.", "Compare it with your meter before you go on.")
      : m.part.length ? T("We lazen maar één van de twee tellerstanden. Voeg ook een foto toe van de andere (1.8.1 en 1.8.2), of typ de som.", "We read only one of the two registers. Add a photo of the other one too (1.8.1 and 1.8.2), or type the sum.")
      : T("We konden je meter niet lezen; dat lukt bij schermpjes niet altijd. Typ de standen over: 1.8.1 + 1.8.2 is van het net, 2.8.1 + 2.8.2 is teruggeleverd.", "We couldn't read your meter; displays don't always work. Type the readings: 1.8.1 + 1.8.2 is from the grid, 2.8.1 + 2.8.2 is sent back.");
  }

  // ------------------------------------------------------------ the monthly check
  function used() {
    var m = mode(), sun = $("solar").checked;
    if (m === "bill") return null;
    if (m === "app") return v("uImp") == null ? false : { imp: v("uImp"), exp: sun ? v("uExp") : 0, gas: v("uGas") };
    var d = function (a, b) { return v(a) == null || v(b) == null ? null : v(b) - v(a); }, u = { imp: d("sImp", "nImp"), exp: sun ? d("sExp", "nExp") : 0, gas: d("sGas", "nGas") };
    if (u.imp == null) return false;
    return u.imp < 0 || u.exp < 0 || u.gas < 0 ? "neg" : u;
  }
  var APPUSE = [["uImp", "use"], ["uGas", "use"]];
  function run(again) {
    if (!D) { getData(function () { run(again); }); return; }
    var ask = function (q, text) { tool.show(2, q); tool.say(text); };
    if (ZTEnergy.stop(tool, ZTEnergy.USE.concat([["how", APPUSE]]), function (q) { if ($("photo").value) editing = q; })) return;
    RES = null;
    var u = used(), sun = $("solar").checked;
    if (v("pay") == null) { ask("pay", needPay()); return; }
    if (!$("from").value) { ask("from", needFrom()); return; }
    var c = own(), last = v("imp") >= 300 ? { imp: v("imp"), exp: sun ? v("exp") || 0 : 0, gas: v("gas") || 0 } : null;
    var r;
    try {
      r = G.check({ pay: v("pay"), from: $("from").value, now: today(), paid: v("paid"), last: last, used: u, ev: $("ev").checked, contract: c, fee: v("feeFee") || 0, grid: $("grid").value }, D);
    } catch (e) { r = { error: "need" }; }
    if (r.error) {
      if (r.error === "early") ask("imp", T("Je rekeningjaar is nog te kort bezig om een heel jaar te schatten. Vul ook in hoeveel stroom je vorig jaar gebruikte.", "Your bill year is too young to estimate a whole year. Also fill in how much power you used last year."));
      else if (r.error === "date") ask("from", T("Deze datum kan niet. Je rekeningjaar moet in het afgelopen jaar zijn begonnen.", "This date can’t be right. Your bill year must have started within the past year."));
      else ask("imp", ZTEnergy.imp());
      return;
    }
    RES = r;
    // A better-fitting contract, on the same numbers as /contract/.
    GAIN = 0;
    try {
      YEAR = ZTReport.billYear({ imp: Math.max(300, r.year.imp), exp: r.year.exp, solar: r.year.exp > 0, ev: $("ev").checked }, D);
      OPTS = { current: c && ZTReport.validOwn(c) ? c : "unknown", gasM3: Math.round(r.year.gas), gasPrice: v("gasPrice") || 0, heat: "gas" };
      var rep = ZTReport.report(YEAR, D, OPTS); GAIN = r.bill.own ? rep.switchGain + rep.gasGain : 0;   // without your own rates there is no saving to claim
    } catch (e) {}
    if (!SAMPLE) {
      keep();
      RES.locked = !plus() && !G.firstCheck(history(), today());
      if (!RES.locked) {
        var g = read(KEY) || {}, h = (g.history || []).filter(function (x) { return x.at !== today(); });
        h.push({ at: today(), pay: r.pay, set: r.set, balance: Math.round(r.balance), total: Math.round(r.bill.total) });
        g.history = h.slice(-36); write(KEY, g);
        if (r.bill.own) write("zt-found", { at: today(), contract: Math.round(GAIN), own: r.bill.own });
        ZT.rep.count("result");
      }
    }
    render();
    tool.answer(again);
  }
  var needPay = function () { return T("Vul je maandbedrag in, bijvoorbeeld 145.", "Fill in your monthly amount, for example 145."); };
  var needFrom = function () { return T("Vul de begindatum in, bijvoorbeeld 1 juli 2026.", "Fill in the start date, for example 1 July 2026."); };

  function kpi(icon, cls, label, value, note) {
    return '<div class="card"><span class="k"><i data-i="' + icon + '" class="' + cls + '"></i>' + label + '</span><div class="v">' + value + "</div><p>" + note + "</p></div>";
  }
  function render() {
    var r = RES; if (!r) return;
    var folds = [], lock = plus() ? "" : ZT.lock({ from: "rekening", line: ["Met Plus check je zo vaak je wilt, en herinneren we je.", "With Plus you check as often as you like, and we remind you."] });
    var cond = T("Dit is een schatting. Het weer en je gebruik bepalen de rest.", "This is an estimate. The weather and your use decide the rest.");
    var put = function (o) {
      o.cond = cond; $("res").innerHTML = ZT.answer(o);
      document.querySelectorAll("#res [data-ex]").forEach(function (x) { x.hidden = !SAMPLE; });
      if ($("watch")) watch();
      ZT.paintIcons($("res"));
    };
    if (r.locked) {
      put({ title: T("Je gratis check is gebruikt", "You’ve used your free check"), text: T("Je eerste check deed je op " + day(history()[0].at) + ".", "You did your first check on " + day(history()[0].at) + "."),
        steps: [[T("Kijk zelf in de app van je leverancier", "Look in your supplier’s app yourself"), T("Daar staat vaak hoeveel je tot nu toe gebruikte.", "It often shows how much you used so far.")],
          [T("Vergelijk dat met vorig jaar", "Compare that with last year"), T("Gebruik je meer? Verhoog dan je maandbedrag.", "Using more? Then raise your monthly amount.")],
          [T("Of laat Plus meekijken", "Or let Plus watch"), T("Met Plus check je zo vaak je wilt. Elke vier weken krijg je een herinnering.", "With Plus you check as often as you like. Every four weeks you get a reminder.")]],
        button: lock });
      return;
    }
    var amt = eur(r10(Math.abs(r.balance))), end = day(G.addDays(r.to, -1));
    var late = r.set < r.need, ok = r.state === "ok", short = r.state === "short";
    var h = "<p>" + T("Je rekeningjaar loopt tot en met " + end + ". Het kan ongeveer " + eur(r.margin) + " hoger of lager uitkomen.", "Your bill year runs up to " + end + ". It can turn out about " + eur(r.margin) + " higher or lower.") + " " +
      (r.basis === "bill" ? T("We rekenen met je verbruik van vorig jaar. Met cijfers van dit jaar wordt het preciezer.", "We use last year’s usage. With figures from this year it gets more precise.") : "") + "</p>";
    h += '<div class="kp">' +
      kpi("euro", "t-teal", T("Advies per maand", "Advised payment"), eur(r.state === "ok" ? r.pay : r.set), T("Voor de " + r.left + " termijnen die nog komen. Aanpassen doe je in de app van je leverancier.", "For the " + r.left + " payments still to come. You change it in your supplier's app.")) +
      kpi("sun", "t-amber", T("Heel 2027 kost ongeveer", "All of 2027 costs about"), eur(r10(r.next.total)), T("Dat is " + eur(r.next.month) + " per maand", "That's " + eur(r.next.month) + " a month") + (r.next.more > 25 ? T(", " + eur(r10(r.next.more)) + " meer dan met de regels van 2026" + (r.year.exp > 0 ? ", vooral doordat salderen stopt." : ", vooral door hogere netbeheerkosten."), ", " + eur(r10(r.next.more)) + " more than under the 2026 rules" + (r.year.exp > 0 ? ", mostly because net metering ends." : ", mostly from higher grid costs.")) : ".")) +
      kpi("doc", "t-coral", T("Een beter passend contract scheelt", "A better-fitting contract saves"), !r.bill.own ? T("Nog onbekend", "Not known yet") : GAIN >= 25 ? eur(r10(GAIN)) + T(" per jaar", " a year") : T("Bijna niets", "Almost nothing"), !r.bill.own ? T("Vul je eigen tarieven in, dan rekenen we uit wat een ander contract jou scheelt.", "Fill in your own rates and we work out what another contract saves you.") : GAIN >= 25 ? T("Op dit verbruik, in 2027. Dat verlaagt je rekening echt; je termijnbedrag verschuift hem alleen.", "On this usage, in 2027. That really lowers your bill; the monthly payment only spreads it.") + ' <a href="../contract/">' + T("Bekijk", "See it") + "</a>" : T("Je contract past al goed bij dit verbruik.", "Your contract already fits this usage well.")) + "</div>";
    var x = r.bill, row = function (a, n) { return "<tr><td>" + a + '</td><td class="n">' + eur(n) + "</td></tr>"; };
    h += "<p><b>" + T("Zo komen we aan " + eur(r10(x.total)) + " voor dit rekeningjaar:", "This is how we get to " + eur(r10(x.total)) + " for this bill year:") + '</b></p><div class="tabwrap"><table class="tab"><tbody>' +
      row(T("Stroom: " + num(r.year.imp) + " kWh van het net" + (r.year.exp ? ", " + num(r.year.exp) + " kWh terug" : ""), "Power: " + num(r.year.imp) + " kWh from the grid" + (r.year.exp ? ", " + num(r.year.exp) + " kWh back" : "")), x.elec) +
      (r.year.gas > 0 ? row("Gas: " + num(r.year.gas) + " m³", x.gas) : "") + row(T("Vaste leveringskosten", "Fixed supply fees"), x.fees) + row(T("Netbeheer en meter", "Grid and meter"), x.grid) +
      row(T("Belastingkorting (vermindering energiebelasting)", "Energy tax reduction"), x.off) + '<tr class="me"><td>' + T("Samen", "Total") + '</td><td class="n">' + eur(x.total) + "</td></tr>" +
      row(T("Al betaald (" + r.done + " termijnen)", "Already paid (" + r.done + " payments)"), -r.paid) + row(T("Nog te betalen termijnen (" + r.left + " × " + eur(r.pay) + ")", "Payments to come (" + r.left + " × " + eur(r.pay) + ")"), -r.pay * r.left) +
      row("<b>" + (r.balance >= 0 ? T("Bijbetalen", "Extra to pay") : T("Terug", "Back")) + "</b>", Math.abs(r.balance)) + '</tbody></table></div><p class="hint">' +
      T("Schatting, inclusief btw. Tot en met 31 december 2026 is je teruglevering gesaldeerd; vanaf 1 januari 2027 niet meer.", "Estimate, incl. VAT. Up to 31 December 2026 what you send back is netted; from 1 January 2027 it isn't.") + "</p>";
    h = h.replace("Schatting, inclusief btw. Tot en met 31 december 2026 is je teruglevering gesaldeerd; vanaf 1 januari 2027 niet meer.", "Met btw. Tot en met 31 december 2026 mag je zonnestroom die je teruglevert wegstrepen tegen stroom die je koopt (salderen). Vanaf 1 januari 2027 niet meer.");
    folds = [[T("Hoe rekenen we dit?", "How do we work this out?"), h], plus() ? [T("Wij houden je rekening in de gaten", "We watch your bill"), '<div id="watch"></div>', "watchFold"] : null];
    var open = [T("Open de app van je leverancier", "Open your supplier’s app"), T("Of bel de klantenservice. Vraag naar je termijnbedrag.", "Or call customer service. Ask about your monthly amount (termijnbedrag).")];
    var again = [T("Check het over een maand opnieuw", "Check again in a month"), plus() ? T("Plus stuurt je een herinnering.", "Plus sends you a reminder.") : T("Dat zit in Plus. De eerste check is gratis.", "That is in Plus. The first check is free.")];
    put({ title: ok ? T("Ja, je betaalt genoeg", "Yes, you pay enough") : short ? T("Je moet straks bijbetalen", "You will have to pay extra") : T("Je krijgt straks geld terug", "You will get money back"),
      pre: ok ? "" : T("Ongeveer", "About"), amount: ok ? "" : amt, unit: ok ? "" : short ? T("bijbetalen", "extra") : T("terug", "back"),
      text: ok ? T("Je maandbedrag past bij je verbruik.", "Your monthly amount fits your usage.") : r.bill.own ? "" : T("Je eigen prijs kennen we niet. Daarom rekenen we met een gewoon vast contract van nu.", "We don’t know your own price. So we use a normal fixed contract from today."),
      steps: ok ? [[T("Laat je maandbedrag op " + eur(r.pay) + " staan", "Keep your monthly amount at " + eur(r.pay)), T("Je hoeft nu niets te doen.", "You don’t need to do anything now.")], again, [T("Bewaar je jaarafrekening", "Keep your yearly bill"), T("Dan kun je hem straks ook controleren.", "Then you can check it later too.")]]
        : [open, [T("Zet je maandbedrag op " + eur(r.set), "Set your monthly amount to " + eur(r.set)), T("Je betaalt nu " + eur(r.pay) + ".", "You now pay " + eur(r.pay) + ".") + (late ? " " + T("Bij de afrekening betaal je dan nog ongeveer " + eur(r10(r.rest)) + ". Zet dat vast opzij.", "You will still pay about " + eur(r10(r.rest)) + " on the bill. Put that aside now.") : "")], again],
      button: plus() ? '<button type="button" class="btn primary" data-open="watchFold">' + T("Bekijk mijn herinnering", "See my reminder") + "</button>" : lock, folds: folds });
  }
  /* Plus: earlier checks and the switch for the monthly reminder. */
  function watch() {
    if (!plus()) { $("watch").innerHTML = ""; return; }
    var hist = SAMPLE ? [[-56, 120, r10(RES.set * 0.96) - 10, RES.balance - 90], [-28, 120, r10(RES.set * 0.96), RES.balance - 40]].map(function (x) { return { at: G.addDays(today(), x[0]), pay: x[1], set: x[2], balance: x[3] }; }).concat({ at: today(), pay: RES.pay, set: RES.set, balance: RES.balance }) : history();
    var on = !SAMPLE && ME && ME.guard;
    var h = '<div class="part"><p><span class="badge yes">Plus</span></p>';
    if (hist.length > 1) h += '<div class="tabwrap"><table class="tab"><thead><tr><th>' + T("Check", "Check") + '</th><th class="n">' + T("Je betaalde", "You paid") + '</th><th class="n">' + T("Advies", "Advice") + '</th><th class="n">' + T("Koers", "Heading for") + "</th></tr></thead><tbody>" +
      hist.slice(-12).reverse().map(function (x) { return "<tr><td>" + day(x.at) + '</td><td class="n">' + eur(x.pay) + '</td><td class="n">' + eur(x.set) + '</td><td class="n">' + eur(r10(Math.abs(x.balance))) + " " + (x.balance > 0 ? T("bij", "extra") : T("terug", "back")) + "</td></tr>"; }).join("") + "</tbody></table></div>";
    h += "<p>" + T("Elke vier weken krijg je een herinnering met je laatste stand, en na je rekeningjaar eentje om de jaarafrekening te checken. Je eerdere checks staan alleen in deze browser.", "Every four weeks you get a reminder with your last outcome, and after your bill year one to check the yearly bill. Your earlier checks are only kept in this browser.") + "</p>";
    if (!SAMPLE) h += '<div class="row2"><button type="button" class="btn ghost" id="watchBtn"><i data-i="bell"></i><span>' + (on ? T("Werk mijn herinnering bij", "Update my reminder") : T("Zet mijn rekeningwacht aan", "Watch my bill")) + "</span></button>" + (on ? '<button type="button" class="btn ghost" id="watchOff">' + T("Zet uit", "Switch off") + "</button>" : "") + '</div><p class="hint" id="watchMsg">' + (on ? T("Aan sinds je check van " + day(ME.guard.at) + ".", "On since your check of " + day(ME.guard.at) + ".") : "") + "</p>";
    $("watch").innerHTML = h + "</div>";
  }
  function setWatch(off) {
    var msg = $("watchMsg"), r = RES; msg.textContent = T("Bezig…", "Working…");
    var guard = { at: today(), to: r.to, pay: r.pay, set: r.set, balance: Math.round(r.balance) };
    // The daily Plus run needs a year summary; one made from real meter data is never replaced.
    var first = off || ME.alerts_on || !YEAR ? Promise.resolve({ ok: true }) : ZTPlus.call("/api/plus", "PUT", { summary: ZTReport.summary(YEAR, OPTS, { contract: { kind: $("type").value, end: (read(CKEY) || {}).end || null } }), lang: ZT.lang() });
    first.then(function (a) { return a.ok ? ZTPlus.call("/api/guard", off ? "DELETE" : "PUT", off ? null : { guard: guard, lang: ZT.lang() }) : a; }).then(function (x) {
      if (x.ok) { ME = x.body; watch(); ZT.paintIcons($("watch")); $("watchMsg").textContent = off ? T("Uit. Je krijgt geen maandherinnering meer.", "Off. You won't get the monthly reminder any more.")
        : T("✅ Aan. Je krijgt je herinnering " + (ME.alerts === "email" ? "per e-mail" : ME.alerts === "both" ? "per e-mail en in de ntfy-app" : "in de ntfy-app") + ". Wijzigen kan op Mijn Plus.", "✅ On. You get your reminder " + (ME.alerts === "email" ? "by email" : ME.alerts === "both" ? "by email and in the ntfy app" : "in the ntfy app") + ". Change it on My Plus."); return; }
      msg.textContent = x.status === 409 ? T("Met Plus Live rekent je apparaat thuis; de maandherinnering werkt alleen met Plus.", "With Plus Live your home device does the sums; the monthly reminder only works with Plus.")
        : x.status === 404 ? T("De maandherinnering wordt nog aangezet. Probeer het later vandaag opnieuw; je check is bewaard.", "The monthly reminder is still being switched on. Try again later today; your check is saved.")
        : x.status === 402 || x.status === 401 ? T("Je Plus is niet actief op dit toestel. Open Mijn Plus.", "Your Plus isn't active on this device. Open My Plus.") : T("Dat lukte niet. Probeer het zo opnieuw.", "That didn't work. Try again shortly.");
    });
  }

  // ------------------------------------------------------------ the yearly bill check
  var ROWS = [ // key, NL, EN, unit, decimals
    ["kwh", "Stroom, één tarief", "Power, single rate", "/kWh", 4], ["high", "Stroom normaal", "Power, normal rate", "/kWh", 4], ["low", "Stroom dal", "Power, off-peak", "/kWh", 4],
    ["feeFee", "Terugleverkosten", "Feed-in costs", "/kWh", 4], ["feed", "Terugleververgoeding", "Feed-in payment", "/kWh", 4], ["gasBase", "Gas", "Gas", "/m³", 4], ["fees", "Vaste leveringskosten", "Fixed supply fees", T0("per maand", "a month"), 2]];
  function T0(nl, en) { return { nl: nl, en: en }; }
  var METERS = [["imp", "Stroom van het net", "Power from the grid"], ["high", "Stroom normaal", "Power, normal"], ["low", "Stroom dal", "Power, off-peak"], ["exp", "Teruggeleverd", "Sent back"], ["gas", "Gas", "Gas"]];
  var BILLF = null, DEALF = null, YS = false;
  var unit = function (r) { return typeof r[3] === "string" ? r[3] : " " + T(r[3].nl, r[3].en); };
  /* Prices without energy tax, whatever the paper gave. A contract holds the tax of the year it was drawn up:
     its own date, else the start of the bill it is compared with. */
  function plain(f, side) {
    var o = {}, tax = f.taxIncluded ? (f.tax || law(side === "deal" ? f.billDate || (BILLF && BILLF.from) : f.to > "2027-06-30" ? f.to : "").tax) : 0;
    ["kwh", "high", "low"].forEach(function (k) { if (f[k] != null) o[k] = Math.round((f[k] - tax) * 1e4) / 1e4; });
    ["feeFee", "feed", "gasBase", "fees"].forEach(function (k) { if (f[k] != null) o[k] = f[k]; });
    return o;
  }
  function yearForm() {
    var b = BILLF ? plain(BILLF, "bill") : {}, d = DEALF ? plain(DEALF, "deal") : {}, tou = b.high != null || d.high != null;
    if (!BILLF && !DEALF && $("yTou").value) tou = $("yTou").value === "1";
    $("yTou").value = tou ? "1" : "0";
    var box = function (id, val, step, label) { return "<label>" + label + '<input class="in" id="' + id + '" type="number" inputmode="decimal" step="' + step + '" value="' + (val == null ? "" : val) + '"></label>'; };
    var have = function (id, val) { return $(id) && $(id).value !== "" ? $(id).value : val; };
    $("yRows").innerHTML = ROWS.filter(function (r) { return r[0] === "kwh" ? !tou : r[0] === "high" || r[0] === "low" ? tou : true; }).map(function (r) {
      return '<div class="yr"><span>' + T(r[1], r[2]) + " (€" + unit(r) + ")</span>" + box("b_" + r[0], have("b_" + r[0], b[r[0]]), "0.0001", T("Op je rekening", "On your bill")) + box("d_" + r[0], have("d_" + r[0], d[r[0]]), "0.0001", T("In je contract", "In your contract")) + "</div>";
    }).join("");
    var keys = $("yKeys").value ? $("yKeys").value.split(",").map(function (k) { return { key: k }; }) : null;
    var mt = BILLF && BILLF.meter && BILLF.meter.length ? BILLF.meter : keys || [{ key: tou ? "high" : "imp" }].concat(tou ? [{ key: "low" }] : [], [{ key: "gas" }]);
    $("yKeys").value = mt.map(function (m) { return m.key; }).join(",");
    $("yMeter").innerHTML = mt.map(function (m) {
      var r = METERS.filter(function (x) { return x[0] === m.key; })[0], n = T(r[1], r[2]) + (m.key === "gas" ? " (m³)" : " (kWh)");
      return '<div class="yr y4" data-m="' + m.key + '"><span>' + n + "</span>" + box("s_" + m.key, have("s_" + m.key, m.start), "1", T("Begin", "Start")) + box("e_" + m.key, have("e_" + m.key, m.end), "1", T("Eind", "End")) + box("u_" + m.key, have("u_" + m.key, m.billed), "1", T("Verbruik", "Usage")) + "</div>";
    }).join("");
    if (BILLF) {
      var q = BILLF.qty || {}, put = function (id, x) { if (x != null && $(id).value === "") $(id).value = x; };
      put("yImp", q.kwh); put("yExp", q.exp); put("yGas", q.gas); put("yAdv", BILLF.adv);
      if (BILLF.days) put("yMonths", Math.max(1, Math.round(BILLF.days / 30.44)));
    }
  }
  function clearYear() { BILLF = DEALF = YB = null; ["yTou", "yKeys", "yImp", "yExp", "yGas", "yMonths", "yAdv", "yPaid"].forEach(function (id) { $(id).value = ""; }); $("yRows").innerHTML = $("yMeter").innerHTML = $("yRes").innerHTML = ""; $("yNote").hidden = true; yearForm(); }
  var YPRICES = [["kwh", "kwh"], ["high", "kwh"], ["low", "kwh"], ["feeFee", "net"], ["feed", "net"], ["gasBase", "gas"]].reduce(function (a, r) { return a.concat([["b_" + r[0], r[1]], ["d_" + r[0], r[1]]]); }, []);
  var YUSE = [["yprice", YPRICES], ["ymeter", [["u_imp", "use"], ["u_high", "use"], ["u_low", "use"], ["u_gas", "use"]]], ["yuse", [["yImp", "use"], ["yGas", "use"]]]];
  function runYear(again) {
    if (ZTEnergy.stop(ytool, YUSE)) return;
    var val = function (id) { var e = $(id); return !e || e.value === "" ? null : +e.value; }, bill = {}, deal = {};
    ROWS.forEach(function (r) { bill[r[0]] = val("b_" + r[0]); deal[r[0]] = val("d_" + r[0]); });
    var q = (BILLF && BILLF.qty) || {}, imp = val("yImp"), tou = bill.high != null || bill.low != null;
    var mUse = function (k) { return val("u_" + k); };
    bill.qty = { kwh: tou ? null : imp, high: mUse("high") != null ? mUse("high") : q.high, low: mUse("low") != null ? mUse("low") : q.low, exp: val("yExp"), gas: val("yGas") };
    bill.months = val("yMonths") || 12; bill.adv = val("yAdv");
    var meter = []; document.querySelectorAll("#yMeter [data-m]").forEach(function (el) { var k = el.dataset.m; meter.push({ key: k, start: val("s_" + k), end: val("e_" + k), billed: val("u_" + k) }); });
    var to = BILLF && BILLF.to;
    YB = G.checkBill({ bill: bill, deal: deal, meter: meter, paid: val("yPaid"), year: to ? +to.slice(0, 4) : 2026, netted: !(to && BILLF.from >= "2027-01-01") });
    if (!YB.checked) { YB = null; ytool.show(2, "yprice"); ytool.say(T("Vul van minstens één regel beide kanten in, bijvoorbeeld 0,12 op je rekening en 0,11 in je contract.", "Fill in both sides of at least one line, for example 0.12 on your bill and 0.11 in your contract.")); return; }
    YS = ytool.isSample();
    if (!YS) ZT.rep.count("result");
    renderYear();
    ytool.answer(again);
  }
  function rowName(r, nl) {
    var m = /^m_(.*)/.exec(r.key), pick = function (x) { return nl ? x[1] : T(x[1], x[2]); };
    if (m) return (nl ? "Verbruik volgens de meterstanden, " : T("Verbruik volgens de meterstanden, ", "Usage by the readings, ")) + pick(METERS.filter(function (x) { return x[0] === m[1]; })[0]).toLowerCase();
    if (r.key === "adv") return nl ? "Betaalde voorschotten" : T("Betaalde voorschotten", "Advance payments");
    return pick(ROWS.filter(function (x) { return x[0] === r.key; })[0]);
  }
  function rowVal(r, x, nl) {
    if (x == null) return "–";
    if (/^m_/.test(r.key)) return num(x) + (r.key === "m_gas" ? " m³" : " kWh");
    if (r.key === "adv") return eurc(x);
    var u = ROWS.filter(function (z) { return z[0] === r.key; })[0];
    return eurc(x, u[4]) + (typeof u[3] === "string" ? u[3] : " " + (nl ? u[3].nl : T(u[3].nl, u[3].en)));
  }
  function letter() {
    var nlEur = function (x) { return "€ " + x.toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
    var lang = ZT.lang; ZT.lang = function () { return "nl"; };           // the letter is always Dutch, numbers too
    try {
      var bad = YB.rows.filter(function (r) { return r.state === "diff" && r.money >= 0; });
      return "Onderwerp: Klacht over mijn jaarafrekening (klantnummer: …)\n\nBeste klantenservice,\n\nIk heb mijn jaarafrekening" + (BILLF && BILLF.from && BILLF.to ? " over de periode " + BILLF.from.split("-").reverse().join("-") + " tot en met " + BILLF.to.split("-").reverse().join("-") : "") +
        " vergeleken met mijn contract en mijn meterstanden. Op deze punten kloppen ze volgens mij niet met elkaar:\n\n" +
        bad.map(function (r, i) { return (i + 1) + ". " + rowName(r, true) + ": op de rekening " + rowVal(r, r.bill, true) + ", volgens mij " + rowVal(r, r.deal, true) + (r.money > 0.5 ? " (verschil ongeveer " + nlEur(r.money) + ")" : "") + "."; }).join("\n") +
        "\n\n" + (YB.over > 0.5 ? "Samen gaat het om ongeveer " + nlEur(YB.over) + " inclusief btw. " : "") + "Wilt u dit controleren en mij een gecorrigeerde rekening sturen, of uitleggen waarom de bedragen wel kloppen?\n\n" +
        "Ik ontvang graag binnen 4 weken uw antwoord. Komen we er samen niet uit, dan kan ik het voorleggen aan de Geschillencommissie Energie.\n\nMet vriendelijke groet,\n[je naam]\n[klantnummer]\n[adres]";
    } finally { ZT.lang = lang; }
  }
  function renderYear() {
    if (!YB) return;
    var y = YB, p = YS || !!(ME && ME.status === "active"), net = y.over - y.under, skip = y.rows.filter(function (r) { return r.state === "skip"; }).length;
    var bad = y.rows.some(function (r) { return r.state === "diff" && r.money >= 0; });
    var how = "<p>" + T(y.checked + (y.checked === 1 ? " regel" : " regels") + " vergeleken, " + y.diffs + " met een verschil.", y.checked + (y.checked === 1 ? " line" : " lines") + " compared, " + y.diffs + " with a difference.") +
      (skip ? " " + T(skip + " kon" + (skip === 1 ? "" : "den") + " we niet vergelijken, omdat één kant leeg is.", skip + " couldn't be compared because one side is empty.") : "") +
      (y.over >= 1 && y.under >= 1 ? " " + T("Daar staat ongeveer " + eurc(y.under) + " in jouw voordeel tegenover, dus samen " + eurc(net) + ".", "Against that, about " + eurc(y.under) + " is in your favour, so " + eurc(net) + " together.") : "") + "</p><p>" +
      T("Met een slimme meter klopt een rekening bijna altijd. Prijzen zijn met btw en zonder energiebelasting.", "With a smart meter a bill is almost always right. Prices include VAT and leave out energy tax.") + "</p>";
    var h = "", folds = [[T("Hoe rekenen we dit?", "How do we work this out?"), how]];
    if (p) {
      h = '<div class="part"><p><span class="badge yes">Plus</span></p><div class="tabwrap"><table class="tab"><thead><tr><th>' + T("Regel", "Line") + '</th><th class="n">' + T("Rekening", "Bill") + '</th><th class="n">' + T("Contract / meter", "Contract / meter") + '</th><th class="n">' + T("Verschil", "Difference") + "</th></tr></thead><tbody>" +
        y.rows.map(function (r) { return '<tr class="' + (r.state === "diff" ? "bad" : r.state === "skip" ? "cur" : "") + '"><td>' + rowName(r) + '</td><td class="n">' + rowVal(r, r.bill) + '</td><td class="n">' + rowVal(r, r.deal) + '</td><td class="n">' + (r.state === "ok" ? "✓" : r.state === "skip" ? "?" : Math.abs(r.money) < 0.5 ? T("wijkt af", "differs") : r.money > 0 ? "+" + eurc(r.money) : eurc(r.money)) + "</td></tr>"; }).join("") + '</tbody></table></div><p class="hint">' +
        T("+ = je betaalde te veel. Prijzen inclusief btw, zonder energiebelasting.", "+ = you were charged too much. Prices incl. VAT, without energy tax.") + "</p></div>";
      folds.push([T("Regel voor regel", "Line by line"), h]);
      if (bad) { h = '<div class="part"><p><span class="badge yes">Plus</span></p><p>' +
        T("Vul je naam en klantnummer in en verstuur hem. ", "Written in Dutch, as your supplier will read it. Add your name and customer number and send it. ") +
        T('Geen antwoord binnen 4 weken, of kom je er niet uit? Dan kun je naar de <a href="https://www.degeschillencommissie.nl">Geschillencommissie Energie</a> (€52,50 in 2026, terug als je wint).', 'No answer within 4 weeks, or no agreement? Then you can go to the <a href="https://www.degeschillencommissie.nl">Geschillencommissie Energie</a> disputes board (€52.50 in 2026, refunded if you win).') +
        '</p><label class="f" style="margin-top:12px"><textarea class="in mail" id="mailText" lang="nl">' + esc(letter()) + '</textarea></label><div class="row2"><button type="button" class="btn ghost sm" id="copyMail"><i data-i="copy"></i><span>' + T("Kopieer", "Copy") + '</span></button><a class="btn ghost sm" id="openMail" href="#"><i data-i="chat"></i><span>' + T("Open in mijn mail", "Open in my email") + "</span></a></div></div>"; folds.push([T("Je e-mail aan je leverancier", "Your email to your supplier"), h, "yMail"]); }
    }
    var over = y.over >= 1;
    $("yRes").innerHTML = ZT.answer({
      title: !y.diffs ? T("Ja, je rekening klopt", "Yes, your bill is right") : over ? T("Je betaalde te veel", "You paid too much") : y.under >= 1 ? T("Er zit een verschil in, in jouw voordeel", "There’s a difference, in your favour") : T("Er zit een verschil in je rekening", "There’s a difference in your bill"),
      pre: over ? T("Ongeveer", "About") : "", amount: over ? eur(y.over) : "", unit: over ? T("te veel", "too much") : "",
      text: !y.diffs ? T("Alles wat we konden vergelijken, klopt.", "Everything we could compare is right.") : "",
      steps: !y.diffs ? [[T("Je hoeft niets te doen", "You don’t need to do anything")], [T("Bewaar je rekening", "Keep your bill"), T("Je hebt hem volgend jaar weer nodig.", "You need it again next year.")], [T("Check volgend jaar opnieuw", "Check again next year"), T("Vooral als je overstapt of nieuwe prijzen krijgt.", "Mostly if you switch or get new prices.")]]
        : [[T("Kijk of we de getallen goed lazen", "Check that we read the numbers right"), T("Veranderde je prijs tijdens het jaar? Dan mogen er twee prijzen op je rekening staan.", "Did your price change during the year? Then your bill may show two prices.")],
          [T("Vraag je leverancier om uitleg", "Ask your supplier to explain"), T("Stuur een e-mail met de regels die niet kloppen.", "Send an email with the lines that don’t match.")],
          [T("Geen antwoord binnen 4 weken?", "No answer within 4 weeks?"), T('Dan kun je naar de <a href="https://www.degeschillencommissie.nl">Geschillencommissie Energie</a>.', 'Then you can go to the <a href="https://www.degeschillencommissie.nl">Geschillencommissie Energie</a> (disputes board).')]],
      button: !y.diffs ? '<a class="btn primary" href="../contract/">' + T("Betaal ik te veel voor energie?", "Am I paying too much for energy?") + "</a>" : p && bad ? '<button type="button" class="btn primary" data-open="yMail">' + T("Bekijk de e-mail", "See the email") + "</button>" : p ? ""
        : ZT.lock({ from: "rekening", line: bad ? ["Met Plus zie je welke regels niet kloppen, en ligt je klachtmail klaar.", "With Plus you see which lines are wrong, and your complaint email is ready."] : ["Met Plus zie je welke regels niet kloppen.", "With Plus you see which lines are wrong."] }),
      folds: folds, cond: T("Dit is een schatting, geen juridisch advies.", "This is an estimate, not legal advice.") });
    document.querySelectorAll("#yRes [data-ex]").forEach(function (x) { x.hidden = !YS; });
    ZT.paintIcons($("yRes"));
  }

  // ------------------------------------------------------------ the example (a made-up home)
  function sample() {
    SAMPLE = true; clear();
    var d = new Date(today() + "T00:00:00Z"), start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 5, 1)).toISOString().slice(0, 10), E = ZTExample.use;
    var set = { pay: ZTExample.pay, from: start, imp: E.imp, exp: E.exp, gas: E.gas, type: "fixed", kwh: 0.155, feeFee: 0.06, feed: 0.01, gasPrice: 1.38, fees: 13 };
    Object.keys(set).forEach(function (k) { $(k).value = set[k]; });
    $("solar").checked = true; show(); run();
  }
  var SBILL = ["Jaarafrekening", "Afrekenperiode 01-12-2025 t/m 30-11-2026", "Levering normaal 14.210 15.850 1.640 kWh", "Levering dal 11.930 13.490 1.560 kWh", "Teruglevering 9.100 11.300 2.200 kWh", "Gas 6.120 7.170 1.050 m³",
    "Leveringstarief normaal 1.640 kWh x € 0,11210", "Leveringstarief dal 1.560 kWh x € 0,10050", "Terugleverkosten 2.200 kWh x € 0,07500", "Leveringstarief gas 1.050 m³ x € 0,68000", "Vaste leveringskosten 12 mnd x € 6,61", "Betaalde voorschotten € 1.740,00", "Alle bedragen excl. btw"].join("\n");
  var SDEAL = ["Uw contract: vast 1 jaar", "Leveringstarief normaal € 0,11210 per kWh", "Leveringstarief dal € 0,10050 per kWh", "Terugleverkosten € 0,05500 per kWh", "Leveringstarief gas € 0,68000 per m³", "Vaste leveringskosten € 6,61 per maand", "Alle bedragen excl. btw"].join("\n");
  function sampleYear() {
    clearYear(); BILLF = ZBill.parse(SBILL).fields; DEALF = ZBill.parse(SDEAL).fields; $("yRows").innerHTML = $("yMeter").innerHTML = ""; $("yKeys").value = "";
    yearForm(); $("yPaid").value = 1740; runYear();
  }

  // ------------------------------------------------------------ the two tools: every month, and once a year (#jaar)
  var READ = ["imp", "gas", "solar", "ev", "type", "price"], editing = "";
  var tool = ZT.tool({
    name: "rekening",
    skip: function (q) {
      if (q === "check") return !$("photo").value;
      if (q === "price" && $("type").value === "unknown") return true;
      return !!$("photo").value && q !== editing && (READ.indexOf(q) >= 0 || (q === "from" && !!$("from").value));
    },
    after: function (q) { if ($("photo").value && q === editing) { editing = ""; return "check"; } return ""; },
    changed: function () { show(); if ($("photo").value) readList(); },
    check: function (q) {
      if (q === "pay" && !(v("pay") > 0)) return needPay();
      if (q === "from" && !$("from").value) return needFrom();
      if (q === "check") return $("solar").checked ? ZTEnergy.check("solar") : "";
      if (q === "how") {
        var u = used(), w = ZTEnergy.wrong(APPUSE);
        if (w) return w;
        if (u === false) return mode() === "app" ? T("Vul in hoeveel stroom je dit jaar gebruikte, bijvoorbeeld 1400.", "Fill in how much power you used this year, for example 1400.") : T("Vul de stand aan het begin en de stand van nu in, bijvoorbeeld 26140 en 27540.", "Fill in the reading at the start and the reading now, for example 26140 and 27540.");
        if (u === "neg") return T("Een stand van nu is lager dan die van het begin. Kijk ze nog een keer na.", "A reading now is lower than the one at the start. Check them again.");
        if (!u && !(v("imp") >= 300)) return T("Zonder je verbruik van vorig jaar hebben we cijfers van dit jaar nodig. Kies je verbruik of je meterstanden.", "Without last year’s usage we need figures from this year. Pick your usage or your meter readings.");
      }
      return ZTEnergy.check(q);
    },
    done: function (again) { SAMPLE = tool.isSample(); run(again); },
    sample: sample,
    clear: function (all) {
      SAMPLE = false; RES = null; $("res").innerHTML = ""; clear();
      if (all) { try { [CKEY, "zt-found"].forEach(function (k) { localStorage.removeItem(k); }); } catch (e) {} var h = history(); if (h.length) write(KEY, { history: h }); }
      else load();
      show();
    }
  });
  yearForm();
  var ytool = ZT.tool({
    name: "jaar", prefix: "y",
    prepare: function (f) { if (f.yKeys) { BILLF = DEALF = null; $("yTou").value = f.yTou; $("yKeys").value = f.yKeys; $("yRows").innerHTML = $("yMeter").innerHTML = ""; yearForm(); } },
    check: function (q) { return YUSE.reduce(function (t, x) { return t || (x[0] === q ? ZTEnergy.wrong(x[1]) : ""); }, ""); },
    done: runYear, sample: sampleYear,
    clear: function () { clearYear(); }
  });
  // zontijd.nl/rekening/#jaar shows the yearly check; without it the monthly one.
  function which() { var y = location.hash === "#jaar"; $("jaar").hidden = !y; $("maand").hidden = y; (y ? ytool : tool).paint(); }
  window.addEventListener("hashchange", function () { which(); scrollTo(0, 0); });

  $("billFile").addEventListener("change", function () { tool.own(); ZTEnergy.read(this.files, { input: "billFile", other: hand(tool), safe: kept("rekening") }, fromBill); this.value = ""; });
  $("meterFile").addEventListener("change", function () {
    ZTEnergy.read(this.files, { input: "meterFile", other: [["Zelf invullen", "Fill it in myself"], function () { tool.paint(); }], safe: kept("rekening"), title: ["We lezen je meter", "We’re reading your meter"] }, fromMeter); this.value = "";
  });
  $("yBill").addEventListener("change", function () {
    ytool.own();
    ZTEnergy.read(this.files, { input: "yBill", other: hand(ytool), safe: kept("jaar") }, function (r, bad) { if (!r.found.length) { bad(r.bill ? "photo" : "notbill"); return; } var deal = DEALF; clearYear(); DEALF = deal; BILLF = r.fields; $("yRows").innerHTML = $("yMeter").innerHTML = ""; $("yKeys").value = ""; yearForm(); ytool.show(2, "ydeal"); });
    this.value = "";
  });
  $("yDeal").addEventListener("change", function () {
    ZTEnergy.read(this.files, { input: "yDeal", other: [["Zelf invullen", "Fill it in myself"], function () { ytool.show(2, "yprice"); }], safe: kept("jaar"), title: ["We lezen je contract", "We’re reading your contract"] }, function (r, bad) {
      if (!r.found.length) { bad("photo"); return; }
      DEALF = r.fields; yearForm(); ytool.keep();
      $("yNote").hidden = false; $("yNote").textContent = T("Gelezen. Kijk de prijzen op het volgende scherm even na.", "Read. Please check the prices on the next screen.");
    });
    this.value = "";
  });
  document.addEventListener("click", function (e) {
    var ed = e.target.closest("[data-edit]"); if (ed) { editing = ed.dataset.edit; tool.show(2, editing); }
    if (e.target.closest("#watchBtn")) setWatch(false);
    if (e.target.closest("#watchOff")) setWatch(true);
    var b = e.target.closest("#copyMail"), t = $("mailText");
    if (b) (navigator.clipboard ? navigator.clipboard.writeText(t.value) : Promise.resolve((t.select(), document.execCommand("copy")))).then(function () { b.querySelector("span").textContent = T("Gekopieerd", "Copied"); });
    var o = e.target.closest("#openMail");
    if (o) { var m = /^Onderwerp: (.*)\n\n/.exec(t.value); o.href = "mailto:?subject=" + encodeURIComponent(m ? m[1] : "") + "&body=" + encodeURIComponent(m ? t.value.slice(m[0].length) : t.value); }
  });
  ZT.onLang(function () {
    var sel = $("grid"), was = sel.value;
    sel.innerHTML = '<option value="">' + T("Weet ik niet", "Don't know") + "</option>" + Object.keys(G.GRID).map(function (k) { return '<option value="' + k + '">' + G.GRID[k].name + "</option>"; }).join("");
    sel.value = was; render(); renderYear(); yearForm(); if ($("photo").value) readList();
  });

  // The free check is used (and its week to improve it is over): say so before anyone fills everything in.
  function used() {
    var h = history(); if (plus() || !h.length || G.firstCheck(h, today())) return;
    var at = function (l) { return new Date(h[0].at + "T12:00:00Z").toLocaleDateString(l, { day: "numeric", month: "long", timeZone: "UTC" }); };
    $("firstFree").innerHTML = '<span data-l="nl">Je gratis check deed je op ' + at("nl-NL") + '. Opnieuw checken zit in Plus.</span><span data-l="en">You did your free check on ' + at("en-GB") + ". Checking again is in Plus.</span>";
  }

  function getData(then) {
    fetch("../check/data.json").then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (d) { D = d; then(); })
      .catch(function () { ZT.fail("server", { go: function () { getData(then); }, other: [["Hulp", "Help"], "../start/#rekening"], safe: !SAMPLE && kept("rekening")() }); });
  }
  (ZTPlus.token() ? ZTPlus.call("/api/me").then(function (r) { return r.ok ? r.body : null; }).catch(function () { return null; }) : Promise.resolve(null)).then(function (me) {
    ME = me; load(); show(); used();
    tool.start(); ytool.start(); which();
    if (/[?&](voorbeeld|example)\b/.test(location.search)) (location.hash === "#jaar" ? ytool : tool).sample();
  });
})();
