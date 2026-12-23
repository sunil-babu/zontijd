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
  var today = function () { var d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10); };
  var v = function (id) { var x = $(id).value; return x === "" ? null : +x; };
  var plus = function () { return SAMPLE || !!(ME && ME.status === "active"); };
  var read = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } };
  var write = function (k, o) { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} };
  var history = function () { return (read(KEY) || {}).history || []; };
  var mode = function () { return document.querySelector("[name=how]:checked").value; };
  function err(id, text) { $(id).hidden = !text; $(id).textContent = text || ""; }

  // ------------------------------------------------------------ the form
  function show() {
    var t = $("type").value, m = mode(), sun = $("solar").checked;
    document.querySelectorAll("[data-t]").forEach(function (el) { el.hidden = el.dataset.t.split(" ").indexOf(t) < 0; });
    document.querySelectorAll("[data-how]").forEach(function (el) { el.hidden = el.dataset.how !== m; });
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
    $("forget").hidden = false;
  }
  function load() {
    var c = read(CKEY), g = read(KEY);
    if (c) {
      CF.forEach(function (id) { if (c[id] != null) $(id).value = c[id]; });
      $("solar").checked = !!c.solar; $("ev").checked = !!c.ev; $("taxIn").checked = !!c.taxIn;
    }
    if (g) {
      GF.forEach(function (id) { if (g[id] != null) $(id).value = g[id]; });
      if (g.how) document.querySelector('[name=how][value="' + g.how + '"]').checked = true;
    }
    if (!$("type").value) $("type").value = "unknown";
    $("forget").hidden = !(c || g);
  }
  function clear() {
    CF.concat(GF).forEach(function (id) { $(id).value = ""; });
    $("type").value = "unknown"; $("solar").checked = $("ev").checked = $("taxIn").checked = false;
    document.querySelector("[name=how][value=bill]").checked = true;
  }
  function own() {
    var f = { type: $("type").value, taxIn: $("taxIn").checked };
    CF.slice(4).forEach(function (k) { f[k] = $(k).value; });
    return ZTEngage.contractOf(f, D.switch.tax);
  }

  // ------------------------------------------------------------ reading a bill or the meter
  function progress(box) {
    var bar = $(box), txt = $(box + "Text");
    bar.hidden = txt.hidden = false;
    return { say: function (st, x, i, n) {
      bar.firstElementChild.style.width = Math.round((((i || 0) + (x || 0)) / (n || 1)) * 100) + "%";
      txt.textContent = st === "load" ? T("Leesprogramma laden (eenmalig, ongeveer 10 MB)…", "Loading the reader (once, about 10 MB)…") : T("Lezen…", "Reading…");
    }, done: function () { bar.hidden = txt.hidden = true; } };
  }
  function files(input, box, errId, then) {
    var list = Array.prototype.slice.call(input.files || []); input.value = "";
    if (!list.length) return;
    err(errId, "");
    if (list.some(function (f) { return f.size > 30e6; })) { err(errId, T("Dit bestand is te groot (meer dan 30 MB).", "This file is too big (over 30 MB).")); return; }
    var p = progress(box); p.say("load", 0);
    ZBill.read(list, p.say, "../").then(function (res) { p.done(); then(res); }).catch(function (e) {
      p.done();
      err(errId, e && e.code === "type" ? T("Kies een PDF of een foto (JPG, PNG), of vul het zelf in.", "Choose a PDF or a photo (JPG, PNG), or type it in yourself.")
        : T("Lezen lukte niet. Vul het zelf in, of probeer het zo opnieuw.", "Reading failed. Type it in yourself, or try again shortly."));
    });
  }
  function fromBill(res) {
    var f = res.fields, y = ZBill.yearly(f);
    if (!res.bill && !res.found.length) { err("err", T("We vonden geen getallen. Is dit je jaarafrekening? Vul het anders zelf in.", "We found no numbers. Is this your yearly bill? Otherwise type it in yourself.")); return; }
    if (SAMPLE) { SAMPLE = false; clear(); }
    if (y.imp != null) $("imp").value = y.imp;
    if (y.exp > 0) { $("exp").value = y.exp; $("solar").checked = true; }
    if (y.gas != null) $("gas").value = y.gas;
    $("type").value = f.type === "variable" || f.type === "dynamic" ? f.type : f.high != null && f.low != null ? "tou" : f.type === "fixed" || f.kwh != null ? "fixed" : "unknown";
    ["kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"].forEach(function (k) { if (f[k] != null) $(k).value = f[k]; });
    // A bill that lists the gas price without its energy tax: add this year's.
    if (f.gasPrice == null && f.gasBase > 0) $("gasPrice").value = Math.round((f.gasBase + G.LAW[2026].gasTax) * 1e4) / 1e4;
    if (f.kwh != null || f.high != null) $("taxIn").checked = !!f.taxIncluded;
    if (f.to) { var s = G.addDays(f.to, 1), n = 0; while (G.days(s, today()) > 366 && n++ < 10) s = G.addYear(s); $("from").value = s; }
    (f.meter || []).forEach(function (m) { if (m.key === "gas") $("sGas").value = m.end; });
    ["imp", "exp"].forEach(function (k) {
      var rows = (f.meter || []).filter(function (m) { return k === "exp" ? m.key === "exp" : ["imp", "high", "low"].indexOf(m.key) >= 0; });
      if (rows.length) $(k === "imp" ? "sImp" : "sExp").value = rows.reduce(function (a, m) { return a + m.end; }, 0);
    });
    show(); keep();
    $("readNote").hidden = false;
    $("readNote").textContent = T("Gelezen van je rekening. Controleer de getallen: tekstherkenning kan zich vergissen. Vul nog je termijnbedrag in.", "Read from your bill. Check the numbers: text recognition can make mistakes. Then fill in your monthly payment.");
    $("pay").focus();
  }
  function fromMeter(res) {
    var m = G.readMeter((res.texts || []).join("\n")), got = [];
    if (m.imp != null) { $("nImp").value = m.imp; got.push(T("van het net ", "from the grid ") + num(m.imp) + " kWh"); }
    if (m.exp != null) { $("nExp").value = m.exp; $("solar").checked = true; got.push(T("teruggeleverd ", "sent back ") + num(m.exp) + " kWh"); }
    if (m.gas != null) { $("nGas").value = m.gas; got.push("gas " + num(m.gas) + " m³"); }
    show();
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
  function run(scroll) {
    if (!D) return;
    err("err", ""); $("res").hidden = true; RES = null;
    var u = used(), sun = $("solar").checked;
    var bad = v("pay") == null ? T("Vul in wat je nu per maand betaalt.", "Fill in what you pay a month now.")
      : !$("from").value ? T("Vul in wanneer je rekeningjaar begon: de dag na je laatste jaarafrekening, of de startdatum van je contract.", "Fill in when your bill year started: the day after your last yearly bill, or your contract's start date.")
      : u === false ? T("Vul je verbruik of je meterstanden in, of kies 'Weet ik niet'.", "Fill in your usage or meter readings, or choose 'Don't know'.")
      : u === "neg" ? T("Een stand van nu is lager dan die van het begin. Controleer de meterstanden.", "A reading now is lower than the one at the start. Check the readings.")
      : !(v("imp") >= 300) && !u ? T("Vul in hoeveel kWh stroom je per jaar van het net haalt (minstens 300).", "Fill in how many kWh you take from the grid a year (at least 300).")
      : sun && v("imp") && v("exp") == null ? T("Vul ook in hoeveel kWh je per jaar teruglevert, of zet het vinkje bij zonnepanelen uit.", "Also fill in how many kWh you send back a year, or untick solar panels.") : "";
    if (bad) { err("err", bad); return; }
    var c = own(), last = v("imp") >= 300 ? { imp: v("imp"), exp: sun ? v("exp") || 0 : 0, gas: v("gas") || 0 } : null;
    var r;
    try {
      r = G.check({ pay: v("pay"), from: $("from").value, now: today(), paid: v("paid"), last: last, used: u, ev: $("ev").checked, contract: c, fee: v("feeFee") || 0, grid: $("grid").value }, D);
    } catch (e) { r = { error: "need" }; }
    if (r.error) {
      err("err", r.error === "early" ? T("Je rekeningjaar is nog te kort bezig om alleen hieruit een jaar te schatten. Vul ook je verbruik van vorig jaar in.", "Your bill year is too young to estimate a whole year from this alone. Fill in last year's usage too.")
        : r.error === "date" ? T("Het begin van je rekeningjaar moet in het afgelopen jaar liggen.", "Your bill year must have started within the past year.")
        : T("Er ontbreekt nog een getal. Controleer je verbruik.", "A number is still missing. Check your usage."));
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
    if (scroll) $("res").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function kpi(icon, cls, label, value, note) {
    return '<div class="card"><span class="k"><i data-i="' + icon + '" class="' + cls + '"></i>' + label + '</span><div class="v">' + value + "</div><p>" + note + "</p></div>";
  }
  function render() {
    var r = RES; if (!r) return;
    $("res").hidden = false; $("sampleNote").hidden = !SAMPLE;
    if (r.locked) {
      $("out").innerHTML = '<div class="headline"><span class="kicker">' + T("Je gratis check is gebruikt", "You've used your free check") + '</span><div class="big">' + T("Elke maand meekijken zit in Plus.", "Watching every month comes with Plus.") + "</div><p>" +
        T("Je eerste check deed je op " + day(history()[0].at) + ". Met Plus check je zo vaak je wilt en sturen we elke vier weken een herinnering.", "You did your first check on " + day(history()[0].at) + ". With Plus you check as often as you like, and we remind you every four weeks.") + "</p></div>";
      lock(true); $("watch").innerHTML = ""; ZT.paintIcons($("res")); return;
    }
    var b = Math.abs(r.balance), amt = eur(r10(b)), end = day(G.addDays(r.to, -1));
    var big = r.state === "ok" ? T("Je zit goed: je termijnbedrag past bij je verbruik.", "You're on track: your monthly payment fits your usage.")
      : r.state === "short" ? T("Je koerst af op ongeveer <em class=bad>" + amt + " bijbetalen</em>.", "You're heading for about <em class=bad>" + amt + " extra to pay</em>.")
      : T("Je koerst af op ongeveer <em>" + amt + " terug</em>.", "You're heading for about <em>" + amt + " back</em>.");
    var late = r.set < r.need;
    var tip = r.state === "ok" ? T("Laat je termijnbedrag op " + eur(r.pay) + " staan.", "Keep your monthly payment at " + eur(r.pay) + ".")
      : T("Zet je termijnbedrag op <b>" + eur(r.set) + "</b> in plaats van " + eur(r.pay) + ".", "Set your monthly payment to <b>" + eur(r.set) + "</b> instead of " + eur(r.pay) + ".") +
        (late ? " " + T("Dan blijft er bij de afrekening nog ongeveer " + eur(r10(r.rest)) + " over om te betalen: zet dat vast opzij.", "That still leaves about " + eur(r10(r.rest)) + " to pay on the bill: put that aside now.") : "");
    var h = '<div class="headline"><span class="kicker">' + T("Je rekeningjaar tot en met " + end, "Your bill year up to " + end) + '</span><div class="big">' + big + '</div><p class="tip">' + tip + "</p><p>" +
      T("Reken op een marge van ongeveer " + eur(r.margin) + " naar beide kanten: het weer en je gebruik bepalen de rest.", "Allow for about " + eur(r.margin) + " either way: the weather and your use decide the rest.") + " " +
      (r.basis === "bill" ? T("Dit rekent met je verbruik van vorig jaar. Vul je verbruik van dit jaar in voor een preciezer getal.", "This uses last year's usage. Fill in this year's usage for a more precise figure.") : "") +
      (r.bill.own ? "" : " " + T("Je tarieven kennen we niet, dus we rekenen met een gewoon vast contract van nu. Vul je eigen tarieven in: dat scheelt veel.", "We don't know your rates, so we use a typical fixed contract from today. Fill in your own rates: it makes a big difference.")) + "</p></div>";
    h += '<div class="kp">' +
      kpi("euro", "t-teal", T("Advies per maand", "Advised payment"), eur(r.state === "ok" ? r.pay : r.set), T("Voor de " + r.left + " termijnen die nog komen. Aanpassen doe je in de app van je leverancier.", "For the " + r.left + " payments still to come. You change it in your supplier's app.")) +
      kpi("sun", "t-amber", T("Heel 2027 kost ongeveer", "All of 2027 costs about"), eur(r10(r.next.total)), T("Dat is " + eur(r.next.month) + " per maand", "That's " + eur(r.next.month) + " a month") + (r.next.more > 25 ? T(", " + eur(r10(r.next.more)) + " meer dan met de regels van 2026" + (r.year.exp > 0 ? ", vooral doordat salderen stopt." : ", vooral door hogere netbeheerkosten."), ", " + eur(r10(r.next.more)) + " more than under the 2026 rules" + (r.year.exp > 0 ? ", mostly because net metering ends." : ", mostly from higher grid costs.")) : ".")) +
      kpi("doc", "t-coral", T("Een beter passend contract scheelt", "A better-fitting contract saves"), !r.bill.own ? T("Nog onbekend", "Not known yet") : GAIN >= 25 ? eur(r10(GAIN)) + T(" per jaar", " a year") : T("Bijna niets", "Almost nothing"), !r.bill.own ? T("Vul je eigen tarieven in, dan rekenen we uit wat een ander contract jou scheelt.", "Fill in your own rates and we work out what another contract saves you.") : GAIN >= 25 ? T("Op dit verbruik, in 2027. Dat verlaagt je rekening echt; je termijnbedrag verschuift hem alleen.", "On this usage, in 2027. That really lowers your bill; the monthly payment only spreads it.") + ' <a href="../contract/">' + T("Bekijk", "See it") + "</a>" : T("Je contract past al goed bij dit verbruik.", "Your contract already fits this usage well.")) + "</div>";
    var x = r.bill, row = function (a, n) { return "<tr><td>" + a + '</td><td class="n">' + eur(n) + "</td></tr>"; };
    h += '<details class="more part"><summary>' + T("Hoe komen we aan " + eur(r10(x.total)) + " voor dit rekeningjaar?", "How do we get to " + eur(r10(x.total)) + " for this bill year?") + '</summary><div class="tabwrap"><table class="tab"><tbody>' +
      row(T("Stroom: " + num(r.year.imp) + " kWh van het net" + (r.year.exp ? ", " + num(r.year.exp) + " kWh terug" : ""), "Power: " + num(r.year.imp) + " kWh from the grid" + (r.year.exp ? ", " + num(r.year.exp) + " kWh back" : "")), x.elec) +
      (r.year.gas > 0 ? row("Gas: " + num(r.year.gas) + " m³", x.gas) : "") + row(T("Vaste leveringskosten", "Fixed supply fees"), x.fees) + row(T("Netbeheer en meter", "Grid and meter"), x.grid) +
      row(T("Belastingkorting (vermindering energiebelasting)", "Energy tax reduction"), x.off) + '<tr class="me"><td>' + T("Samen", "Total") + '</td><td class="n">' + eur(x.total) + "</td></tr>" +
      row(T("Al betaald (" + r.done + " termijnen)", "Already paid (" + r.done + " payments)"), -r.paid) + row(T("Nog te betalen termijnen (" + r.left + " × " + eur(r.pay) + ")", "Payments to come (" + r.left + " × " + eur(r.pay) + ")"), -r.pay * r.left) +
      row("<b>" + (r.balance >= 0 ? T("Bijbetalen", "Extra to pay") : T("Terug", "Back")) + "</b>", Math.abs(r.balance)) + '</tbody></table></div><p class="hint">' +
      T("Schatting, inclusief btw. Tot en met 31 december 2026 is je teruglevering gesaldeerd; vanaf 1 januari 2027 niet meer.", "Estimate, incl. VAT. Up to 31 December 2026 what you send back is netted; from 1 January 2027 it isn't.") + "</p></details>";
    $("out").innerHTML = h;
    lock(!plus()); watch(); ZT.paintIcons($("res"));
  }
  function lock(on) {
    $("lock").hidden = !on;
    $("lockMine").innerHTML = on && GAIN >= 25 && !(RES && RES.locked) ? T("Jouw check vond al ongeveer <b>" + eur(r10(GAIN)) + " per jaar</b> aan contractbesparing.", "Your check already found about <b>" + eur(r10(GAIN)) + " a year</b> in contract savings.") : "";
  }
  /* Plus: earlier checks and the switch for the monthly reminder. */
  function watch() {
    if (!plus()) { $("watch").innerHTML = ""; return; }
    var hist = SAMPLE ? [[-56, 120, r10(RES.set * 0.96) - 10, RES.balance - 90], [-28, 120, r10(RES.set * 0.96), RES.balance - 40]].map(function (x) { return { at: G.addDays(today(), x[0]), pay: x[1], set: x[2], balance: x[3] }; }).concat({ at: today(), pay: RES.pay, set: RES.set, balance: RES.balance }) : history();
    var on = !SAMPLE && ME && ME.guard;
    var h = '<div class="part"><h3><i data-i="bell" class="t-teal"></i>' + T("Wij houden je rekening in de gaten", "We watch your bill") + ' <span class="badge yes">Plus</span></h3>';
    if (hist.length > 1) h += '<div class="tabwrap"><table class="tab"><thead><tr><th>' + T("Check", "Check") + '</th><th class="n">' + T("Je betaalde", "You paid") + '</th><th class="n">' + T("Advies", "Advice") + '</th><th class="n">' + T("Koers", "Heading for") + "</th></tr></thead><tbody>" +
      hist.slice(-12).reverse().map(function (x) { return "<tr><td>" + day(x.at) + '</td><td class="n">' + eur(x.pay) + '</td><td class="n">' + eur(x.set) + '</td><td class="n">' + eur(r10(Math.abs(x.balance))) + " " + (x.balance > 0 ? T("bij", "extra") : T("terug", "back")) + "</td></tr>"; }).join("") + "</tbody></table></div>";
    h += "<p>" + T("Elke vier weken krijg je een herinnering met je laatste stand, en na je rekeningjaar eentje om de jaarafrekening te checken. Je eerdere checks staan alleen in deze browser.", "Every four weeks you get a reminder with your last outcome, and after your bill year one to check the yearly bill. Your earlier checks are only kept in this browser.") + "</p>";
    if (!SAMPLE) h += '<div class="row2"><button type="button" class="btn primary" id="watchBtn"><i data-i="bell"></i><span>' + (on ? T("Werk mijn herinnering bij", "Update my reminder") : T("Zet mijn rekeningwacht aan", "Watch my bill")) + "</span></button>" + (on ? '<button type="button" class="btn ghost" id="watchOff">' + T("Zet uit", "Switch off") + "</button>" : "") + '</div><p class="hint" id="watchMsg">' + (on ? T("Aan sinds je check van " + day(ME.guard.at) + ".", "On since your check of " + day(ME.guard.at) + ".") : "") + "</p>";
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
  var BILLF = null, DEALF = null;
  var unit = function (r) { return typeof r[3] === "string" ? r[3] : " " + T(r[3].nl, r[3].en); };
  /* Prices without energy tax, whatever the paper gave. */
  function plain(f, side) {
    var o = {}, tax = f.taxIncluded ? (f.tax || G.LAW[side === "deal" || !(f.to > "2027-06-30") ? 2026 : 2027].tax) : 0;
    ["kwh", "high", "low"].forEach(function (k) { if (f[k] != null) o[k] = Math.round((f[k] - tax) * 1e4) / 1e4; });
    ["feeFee", "feed", "gasBase", "fees"].forEach(function (k) { if (f[k] != null) o[k] = f[k]; });
    return o;
  }
  function yearForm() {
    var b = BILLF ? plain(BILLF, "bill") : {}, d = DEALF ? plain(DEALF, "deal") : {}, tou = b.high != null || d.high != null;
    var box = function (id, val, step, ph) { return '<input class="in" id="' + id + '" type="number" inputmode="decimal" step="' + step + '" value="' + (val == null ? "" : val) + '"' + (ph ? ' aria-label="' + ph + '"' : "") + ">"; };
    var have = function (id, val) { return $(id) && $(id).value !== "" ? $(id).value : val; };
    $("yRows").innerHTML = '<div class="yr yh"><span></span><b>' + T("Op je rekening", "On your bill") + "</b><b>" + T("In je contract", "In your contract") + "</b></div>" +
      ROWS.filter(function (r) { return r[0] === "kwh" ? !tou : r[0] === "high" || r[0] === "low" ? tou : true; }).map(function (r) {
        var n = T(r[1], r[2]) + " (€" + unit(r) + ")";
        return '<div class="yr"><span>' + n + "</span>" + box("b_" + r[0], b[r[0]], "0.0001", n + ", " + T("rekening", "bill")) + box("d_" + r[0], have("d_" + r[0], d[r[0]]), "0.0001", n + ", contract") + "</div>";
      }).join("");
    var mt = (BILLF && BILLF.meter && BILLF.meter.length ? BILLF.meter : [{ key: tou ? "high" : "imp" }].concat(tou ? [{ key: "low" }] : [], [{ key: "gas" }]));
    $("yMeter").innerHTML = '<div class="yr y4 yh"><span></span><b>' + T("Beginstand", "Start") + "</b><b>" + T("Eindstand", "End") + "</b><b>" + T("Berekend verbruik", "Usage billed") + "</b></div>" + mt.map(function (m) {
      var r = METERS.filter(function (x) { return x[0] === m.key; })[0], n = T(r[1], r[2]) + (m.key === "gas" ? " (m³)" : " (kWh)");
      return '<div class="yr y4" data-m="' + m.key + '"><span>' + n + "</span>" + box("s_" + m.key, m.start, "1", n) + box("e_" + m.key, m.end, "1", n) + box("u_" + m.key, m.billed, "1", n) + "</div>";
    }).join("");
    if (BILLF) {
      var q = BILLF.qty || {};
      if (q.kwh != null) $("yImp").value = q.kwh; if (q.exp != null) $("yExp").value = q.exp; if (q.gas != null) $("yGas").value = q.gas;
      if (BILLF.adv != null) $("yAdv").value = BILLF.adv;
      if (BILLF.days) $("yMonths").value = Math.max(1, Math.round(BILLF.days / 30.44));
    }
    $("yForm").hidden = false;
  }
  function runYear(scroll) {
    err("yErr", "");
    var val = function (id) { var e = $(id); return !e || e.value === "" ? null : +e.value; }, bill = {}, deal = {};
    ROWS.forEach(function (r) { bill[r[0]] = val("b_" + r[0]); deal[r[0]] = val("d_" + r[0]); });
    var q = (BILLF && BILLF.qty) || {}, imp = val("yImp"), tou = bill.high != null || bill.low != null;
    var mUse = function (k) { return val("u_" + k); };
    bill.qty = { kwh: tou ? null : imp, high: mUse("high") != null ? mUse("high") : q.high, low: mUse("low") != null ? mUse("low") : q.low, exp: val("yExp"), gas: val("yGas") };
    bill.months = val("yMonths") || 12; bill.adv = val("yAdv");
    var meter = []; document.querySelectorAll("#yMeter [data-m]").forEach(function (el) { var k = el.dataset.m; meter.push({ key: k, start: val("s_" + k), end: val("e_" + k), billed: val("u_" + k) }); });
    var to = BILLF && BILLF.to;
    YB = G.checkBill({ bill: bill, deal: deal, meter: meter, paid: val("yPaid"), year: to ? +to.slice(0, 4) : 2026, netted: !(to && BILLF.from >= "2027-01-01") });
    if (!YB.checked) { YB = null; $("yRes").hidden = true; err("yErr", T("Er valt nog niets te vergelijken. Vul van minstens één regel beide kanten in: wat op je rekening staat en wat in je contract staat.", "There's nothing to compare yet. Fill in both sides of at least one line: what your bill says and what your contract says.")); return; }
    if (!SAMPLE) ZT.rep.count("result");
    renderYear();
    if (scroll) $("yRes").scrollIntoView({ behavior: "smooth", block: "start" });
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
    var y = YB, p = plus(), net = y.over - y.under, skip = y.rows.filter(function (r) { return r.state === "skip"; }).length;
    var bad = y.rows.some(function (r) { return r.state === "diff" && r.money >= 0; });
    $("yRes").hidden = false; $("ySample").hidden = !SAMPLE;
    var big = !y.diffs ? T("Alles wat we konden vergelijken, klopt.", "Everything we could compare is right.")
      : y.over >= 1 ? T("Je betaalde ongeveer <em class=bad>" + eurc(y.over) + " te veel</em>.", "You were charged about <em class=bad>" + eurc(y.over) + " too much</em>.")
      : y.under >= 1 ? T("Er zit een verschil in, maar in jouw voordeel.", "There's a difference, but in your favour.") : T("Er zit een verschil tussen je rekening en je contract of meter.", "There's a difference between your bill and your contract or meter.");
    var h = '<div class="headline"><span class="kicker">' + T("Je jaarafrekening", "Your yearly bill") + '</span><div class="big">' + big + "</div><p>" +
      T(y.checked + (y.checked === 1 ? " regel" : " regels") + " vergeleken, " + y.diffs + " met een verschil.", y.checked + (y.checked === 1 ? " line" : " lines") + " compared, " + y.diffs + " with a difference.") +
      (skip ? " " + T(skip + " kon" + (skip === 1 ? "" : "den") + " we niet vergelijken, omdat één kant leeg is.", skip + " couldn't be compared because one side is empty.") : "") +
      (y.over >= 1 && y.under >= 1 ? " " + T("Daar staat ongeveer " + eurc(y.under) + " in jouw voordeel tegenover, dus per saldo " + eurc(net) + ".", "Against that, about " + eurc(y.under) + " is in your favour, so " + eurc(net) + " on balance.") : "") +
      " " + (y.diffs ? T("Controleer eerst of we de getallen goed lazen, en of je tarief tijdens het jaar veranderde: dan mogen er twee prijzen op je rekening staan.", "First check that we read the numbers right, and whether your rate changed during the year: then two prices on your bill can be correct.") : T("Met een slimme meter klopt een rekening bijna altijd.", "With a smart meter a bill is almost always right.")) + "</p></div>";
    if (p) {
      h += '<div class="part"><h3><i data-i="doc" class="t-teal"></i>' + T("Regel voor regel", "Line by line") + ' <span class="badge yes">Plus</span></h3><div class="tabwrap"><table class="tab"><thead><tr><th>' + T("Regel", "Line") + '</th><th class="n">' + T("Rekening", "Bill") + '</th><th class="n">' + T("Contract / meter", "Contract / meter") + '</th><th class="n">' + T("Verschil", "Difference") + "</th></tr></thead><tbody>" +
        y.rows.map(function (r) { return '<tr class="' + (r.state === "diff" ? "bad" : r.state === "skip" ? "cur" : "") + '"><td>' + rowName(r) + '</td><td class="n">' + rowVal(r, r.bill) + '</td><td class="n">' + rowVal(r, r.deal) + '</td><td class="n">' + (r.state === "ok" ? "✓" : r.state === "skip" ? "?" : Math.abs(r.money) < 0.5 ? T("wijkt af", "differs") : r.money > 0 ? "+" + eurc(r.money) : eurc(r.money)) + "</td></tr>"; }).join("") + '</tbody></table></div><p class="hint">' +
        T("+ = je betaalde te veel. Prijzen inclusief btw, zonder energiebelasting.", "+ = you were charged too much. Prices incl. VAT, without energy tax.") + "</p></div>";
      if (bad) h += '<div class="part"><h3><i data-i="chat" class="t-teal"></i>' + T("Je mail aan je leverancier, al geschreven", "Your email to your supplier, already written") + ' <span class="badge yes">Plus</span></h3><p>' +
        T("Vul je naam en klantnummer in en verstuur hem. ", "Written in Dutch, as your supplier will read it. Add your name and customer number and send it. ") +
        T('Geen antwoord binnen 4 weken, of kom je er niet uit? Dan kun je naar de <a href="https://www.degeschillencommissie.nl">Geschillencommissie Energie</a> (€52,50 in 2026, terug als je wint).', 'No answer within 4 weeks, or no agreement? Then you can go to the <a href="https://www.degeschillencommissie.nl">Geschillencommissie Energie</a> disputes board (€52.50 in 2026, refunded if you win).') +
        '</p><label class="f" style="margin-top:12px"><textarea class="in mail" id="mailText" lang="nl">' + esc(letter()) + '</textarea></label><div class="row2"><button type="button" class="btn primary sm" id="copyMail"><i data-i="copy"></i><span>' + T("Kopieer", "Copy") + '</span></button><a class="btn ghost sm" id="openMail" href="#"><i data-i="chat"></i><span>' + T("Open in mijn mail", "Open in my email") + "</span></a></div></div>";
    } else if (y.diffs) h += '<div class="card lockcard one"><div><h3><i data-i="lock" class="t-amber"></i>' + T("Welke regels, en je klachtmail? Dat zit in Plus.", "Which lines, and your complaint email? That's in Plus.") + "</h3><p>" +
        T("Je ziet per regel wat er niet klopt en krijgt een mail aan je leverancier die je alleen nog hoeft te versturen.", "You see line by line what doesn't match and get an email to your supplier that only needs sending.") + '</p></div><div class="pay"><a class="btn primary" href="../plus/?van=rekening#plans"><span>' + T("Bekijk Plus", "See Plus") + '</span><i data-i="arrow"></i></a></div></div>';
    $("yOut").innerHTML = h; ZT.paintIcons($("yRes"));
  }

  // ------------------------------------------------------------ the example (a made-up home)
  function sample() {
    SAMPLE = true; clear(); err("err", "");
    var d = new Date(today() + "T00:00:00Z"), start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 5, 1)).toISOString().slice(0, 10);
    var set = { pay: 120, from: start, imp: 3200, exp: 2200, gas: 1050, type: "fixed", kwh: 0.155, feeFee: 0.06, feed: 0.01, gasPrice: 1.38, fees: 13 };
    Object.keys(set).forEach(function (k) { $(k).value = set[k]; });
    $("solar").checked = true; show(); run(true);
  }
  var SBILL = ["Jaarafrekening", "Afrekenperiode 01-12-2025 t/m 30-11-2026", "Levering normaal 14.210 15.850 1.640 kWh", "Levering dal 11.930 13.490 1.560 kWh", "Teruglevering 9.100 11.300 2.200 kWh", "Gas 6.120 7.170 1.050 m³",
    "Leveringstarief normaal 1.640 kWh x € 0,11210", "Leveringstarief dal 1.560 kWh x € 0,10050", "Terugleverkosten 2.200 kWh x € 0,07500", "Leveringstarief gas 1.050 m³ x € 0,68000", "Vaste leveringskosten 12 mnd x € 6,61", "Betaalde voorschotten € 1.740,00", "Alle bedragen excl. btw"].join("\n");
  var SDEAL = ["Uw contract: vast 1 jaar", "Leveringstarief normaal € 0,11210 per kWh", "Leveringstarief dal € 0,10050 per kWh", "Terugleverkosten € 0,05500 per kWh", "Leveringstarief gas € 0,68000 per m³", "Vaste leveringskosten € 6,61 per maand", "Alle bedragen excl. btw"].join("\n");
  function sampleYear() {
    SAMPLE = true; BILLF = ZBill.parse(SBILL).fields; DEALF = ZBill.parse(SDEAL).fields; $("yRows").innerHTML = "";
    yearForm(); $("yPaid").value = 1740; runYear(true);
  }
  function leaveSample() { if (SAMPLE) { SAMPLE = false; $("sampleNote").hidden = $("ySample").hidden = true; } }

  // ------------------------------------------------------------ wiring
  $("form").addEventListener("submit", function (e) { e.preventDefault(); leaveSample(); keep(); run(true); });
  $("form").addEventListener("change", function () { leaveSample(); show(); });
  $("yForm").addEventListener("submit", function (e) { e.preventDefault(); leaveSample(); runYear(true); });
  $("billFile").addEventListener("change", function () { files(this, "prog", "err", fromBill); });
  $("meterFile").addEventListener("change", function () { files(this, "mprog", "err", fromMeter); });
  $("yBill").addEventListener("change", function () { files(this, "yprog", "yErr", function (r) { if (SAMPLE) { DEALF = null; $("yRows").innerHTML = ""; } leaveSample(); BILLF = r.fields; yearForm(); yNote(r, T("je rekening", "your bill")); }); });
  $("yDeal").addEventListener("change", function () { files(this, "yprog", "yErr", function (r) { if (SAMPLE) BILLF = null; leaveSample(); $("yRows").innerHTML = ""; DEALF = r.fields; yearForm(); yNote(r, T("je contract", "your contract")); }); });
  function yNote(r, what) {
    $("yNote").hidden = false;
    $("yNote").textContent = r.found.length ? T("Gelezen van " + what + ". Controleer de getallen en vul aan wat leeg is.", "Read from " + what + ". Check the numbers and fill in what's empty.") : T("We vonden geen getallen in dit bestand. Vul ze hieronder zelf in.", "We found no numbers in this file. Type them in below.");
  }
  $("yHand").addEventListener("click", function () { if (SAMPLE) { BILLF = DEALF = null; $("yRows").innerHTML = ""; } leaveSample(); yearForm(); });
  ["sample", "heroSample"].forEach(function (id) { $(id).addEventListener("click", sample); });
  $("ySampleBtn").addEventListener("click", sampleYear);
  $("forget").addEventListener("click", function () {
    try { [KEY, CKEY, "zt-found"].forEach(function (k) { localStorage.removeItem(k); }); } catch (e) {}
    clear(); show(); RES = null; $("res").hidden = true; $("forget").hidden = true; $("readNote").hidden = true;
  });
  document.addEventListener("click", function (e) {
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
    sel.value = was; render(); renderYear();
  });

  Promise.all([
    fetch("../check/data.json").then(function (r) { return r.json(); }),
    ZTPlus.token() ? ZTPlus.call("/api/me").then(function (r) { return r.ok ? r.body : null; }) : Promise.resolve(null)
  ]).then(function (x) {
    D = x[0]; ME = x[1]; load(); show();
    if (/[?&](voorbeeld|example)\b/.test(location.search)) { sample(); sampleYear(); scrollTo(0, 0); }
  }).catch(function () { err("err", T("De prijzen konden niet laden. Ververs de pagina.", "The prices couldn't load. Refresh the page.")); });
})();
