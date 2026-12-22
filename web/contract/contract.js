/* ZonTijd contract check (zontijd.nl/contract/): upload a yearly bill, read it in the browser
   (assets/bill.js → apparaten/reader.js), let the visitor check the numbers, then run the same
   contract sums as the 2027 report (rapport/report.js billYear + report) on ~25 offers (check/data.json).
   Free: one headline (what a better-fitting contract saves a year), the kind of contract that fits,
   the end date and what the end of net metering costs. Plus (or a bought 2027 report, for the table):
   the full comparison, a ready-written email to the supplier + switching steps, and alerts before
   the contract ends and when the next yearly bill is due (sent with the Plus year summary; plus_cloud.py).
   Nothing is uploaded except, for Plus subscribers who press the button, the same year summary as /rapport/. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var esc = function (x) { return String(x).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var rep = ZT.rep, D = null, R = null, Y = null, OPTS = null, ME = null, isSample = false, readInfo = null;
  var KEY = "zt-contract";
  var IDS = ["imp", "exp", "gas", "type", "end", "kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"];
  var reportOpen = false;
  try { reportOpen = !!localStorage.getItem("zt-rep-open"); } catch (e) {}

  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var eur = function (x) { return "€" + Math.round(x).toLocaleString(loc()); };
  var num = function (x, d) { return (+x).toLocaleString(loc(), { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
  var day = function (s) { return new Date(s + "T12:00:00Z").toLocaleDateString(loc(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };
  var KN = function (k) { return { fixed1: T("vast 1 jaar", "fixed 1 yr"), fixed3: T("vast 3 jaar", "fixed 3 yr"), variable: T("variabel", "variable"), dynamic: T("dynamisch", "dynamic") }[k] || k; };
  var KIND = function (k) { return { fixed1: T("Vast", "Fixed"), fixed3: T("Vast, 3 jaar", "Fixed, 3 years"), variable: T("Variabel", "Variable"), dynamic: T("Dynamisch", "Dynamic") }[k] || k; };
  var yr = function () { return T(" per jaar", " a year"); };

  // In the example, suppliers get letters: made-up usage never stands next to a real name.
  var LETTERS = {};
  function sup(o) {
    if (!isSample) return esc(o.supplier);
    if (!LETTERS[o.supplier]) LETTERS[o.supplier] = String.fromCharCode(65 + Object.keys(LETTERS).length);
    return T("Leverancier ", "Supplier ") + LETTERS[o.supplier];
  }
  function oname(o) {
    if (o.own) return T("je huidige contract", "your current contract");
    if (o.typical) return T("een gewoon vast contract", "a typical fixed contract");
    return sup(o) + " " + KN(o.kind);
  }

  // ------------------------------------------------------------ a made-up bill for "Try an example"
  var SAMPLE = [
    "Jaarafrekening", "Energieleverancier (voorbeeld)", "Factuurdatum: 14-01-2027", "Afrekenperiode 01-01-2026 t/m 31-12-2026",
    "Uw contract: Vast 1 jaar, dag- en nachttarief", "Uw tarieven staan vast tot 31-03-2027",
    "Elektriciteit", "Levering normaal 1.640 kWh", "Levering dal 1.560 kWh", "Teruglevering normaal 1.780 kWh", "Teruglevering dal 420 kWh",
    "Leveringstarief normaal 1.640 kWh x € 0,11210", "Leveringstarief dal 1.560 kWh x € 0,10050", "Energiebelasting 1.000 kWh x € 0,10154",
    "Terugleverkosten 2.200 kWh x € 0,05500", "Vaste leveringskosten 12 mnd x € 6,61",
    "Gas", "Verbruik gas 1.050 m³", "Leveringstarief gas 1.050 m³ x € 0,68000", "Energiebelasting gas 1.050 m³ x € 0,57816",
    "Vaste leveringskosten gas 12 mnd x € 6,61", "Netbeheerkosten 12 mnd x € 38,20", "Alle bedragen excl. btw", "Btw 21% € 402,18"
  ].join("\n");

  // ------------------------------------------------------------ the form
  function v(id) { var x = $(id).value; return x === "" ? null : +x; }
  function showType() {
    var t = $("type").value;
    document.querySelectorAll("[data-t]").forEach(function (el) { el.hidden = el.dataset.t.split(" ").indexOf(t) < 0; });
    $("expBox").hidden = !$("solar").checked;
  }
  function keep() {
    if (isSample) return;
    var o = { solar: $("solar").checked, ev: $("ev").checked, taxIn: $("taxIn").checked };
    IDS.forEach(function (id) { o[id] = $(id).value; });
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {}
    $("forget").hidden = false;
  }
  function load() {
    try {
      var o = JSON.parse(localStorage.getItem(KEY) || "null"); if (!o) return false;
      IDS.forEach(function (id) { if (o[id] != null) $(id).value = o[id]; });
      $("solar").checked = !!o.solar; $("ev").checked = !!o.ev; $("taxIn").checked = !!o.taxIn;
      $("forget").hidden = false;
      return !!o.imp;
    } catch (e) { return false; }
  }
  function clearForm() {
    IDS.forEach(function (id) { $(id).value = ""; });
    $("type").value = "unknown"; $("solar").checked = $("ev").checked = $("taxIn").checked = false;
    document.querySelectorAll("#form .got").forEach(function (g) { g.remove(); });
  }
  function mark(id) {
    var lab = $(id).closest("label"); if (!lab || lab.querySelector(".got")) return;
    var s = lab.querySelector("span"); if (!s) return;
    var g = document.createElement("span"); g.className = "got"; g.textContent = T("gelezen", "read");
    s.parentNode.insertBefore(g, s.nextSibling.nextSibling || null);
  }

  /* Put what the bill said into the boxes, and say what we found (and what not). */
  function fill(res) {
    clearForm();
    var f = res.fields, y = ZBill.yearly(f), got = [];
    if (y.imp != null) { $("imp").value = y.imp; mark("imp"); got.push(num(y.imp) + T(" kWh van het net", " kWh from the grid")); }
    if (y.exp != null && y.exp > 0) { $("exp").value = y.exp; $("solar").checked = true; mark("exp"); got.push(num(y.exp) + T(" kWh teruggeleverd", " kWh sent back")); }
    if (y.gas != null) { $("gas").value = y.gas; mark("gas"); got.push(num(y.gas) + T(" m³ gas", " m³ gas")); }
    var type = f.type === "variable" ? "variable" : f.type === "dynamic" ? "dynamic" : f.high != null && f.low != null ? "tou" : f.type === "fixed" || f.kwh != null ? "fixed" : "unknown";
    $("type").value = type;
    if (type !== "unknown") { mark("type"); got.push({ fixed: T("vast contract", "fixed contract"), tou: T("dag- en nachttarief", "day and night rate"), variable: T("variabel contract", "variable contract"), dynamic: T("dynamisch contract", "dynamic contract") }[type]); }
    [["kwh", "kwh"], ["high", "high"], ["low", "low"], ["markup", "markup"], ["feeFee", "feeFee"], ["feed", "feed"], ["gasPrice", "gasPrice"], ["fees", "fees"]].forEach(function (p) {
      if (f[p[0]] != null) { $(p[1]).value = f[p[0]]; mark(p[1]); }
    });
    if (f.kwh != null || f.high != null) { $("taxIn").checked = !!f.taxIncluded; got.push(T("je tarieven", "your rates")); }
    if (f.end) { $("end").value = f.end; mark("end"); got.push(T("einddatum ", "end date ") + day(f.end)); }
    readInfo = { billDate: f.billDate || null, scaled: y.scaled, days: f.days || null };
    showType();
    $("form").hidden = false;
    if (!got.length) {
      $("readNote").hidden = true;
      err(T("We vonden geen getallen op deze rekening. Is het je jaarafrekening (niet een maandfactuur)? Probeer de PDF of een scherpe foto van de bladzijde met je verbruik, of vul het hieronder zelf in.",
        "We found no numbers on this bill. Is it your yearly bill (not a monthly invoice)? Try the PDF or a sharp photo of the page with your usage, or type it in below."));
      return false;
    }
    $("readNote").hidden = false;
    $("readNote").textContent = (isSample ? T("Voorbeeldrekening gelezen: ", "Example bill read: ") : T("We lazen: ", "We read: ")) + got.join(", ") + ". " +
      (y.scaled ? T("Je rekening besloeg " + num(f.days) + " dagen; we hebben omgerekend naar een jaar. ", "Your bill covered " + num(f.days) + " days; we scaled it to a year. ") : "") +
      (y.imp == null ? T("Je stroom van het net vonden we niet: vul die zelf in. ", "We didn't find your power from the grid: please fill it in. ") : "") +
      T("Controleer de vakjes met 'gelezen': tekstherkenning kan zich vergissen.", "Check the boxes marked 'read': text recognition can make mistakes.");
    return true;
  }
  function err(text) { $("err").hidden = !text; $("err").textContent = text || ""; }

  // ------------------------------------------------------------ reading files
  function readFiles(list) {
    var files = Array.prototype.slice.call(list || []).filter(Boolean);
    if (!files.length) return;
    if (files.some(function (f) { return f.size > 30e6; })) { err(T("Dit bestand is te groot (meer dan 30 MB).", "This file is too big (over 30 MB).")); return; }
    err(""); isSample = false; LETTERS = {};
    $("prog").hidden = $("progText").hidden = false;
    var bar = $("prog").firstElementChild;
    var say = function (st, x, i, n) {
      bar.style.width = Math.round(((i + (x || 0)) / n) * 100) + "%";
      $("progText").textContent = st === "load" ? T("Leesprogramma laden (eenmalig, ongeveer 10 MB)…", "Loading the reader (once, about 10 MB)…")
        : T("Rekening lezen" + (n > 1 ? " (" + (i + 1) + " van " + n + ")" : "") + "…", "Reading the bill" + (n > 1 ? " (" + (i + 1) + " of " + n + ")" : "") + "…");
    };
    say("load", 0, 0, files.length);
    ZBill.read(files, say, "../").then(function (res) {
      $("prog").hidden = $("progText").hidden = true;
      rep.count("contract-read");
      if (!res.bill && !res.found.length) {
        clearForm(); $("form").hidden = false; showType();
        err(T("Dit lijkt geen energierekening. Kies je jaarafrekening (PDF of foto), of vul het hieronder zelf in.", "This doesn't look like an energy bill. Choose your yearly bill (PDF or photo), or type it in below."));
        return;
      }
      if (fill(res)) keep();
      $("form").scrollIntoView({ behavior: "smooth", block: "start" });
    }).catch(function (e) {
      $("prog").hidden = $("progText").hidden = true;
      $("form").hidden = false; showType();
      err(e && e.code === "type" ? T("Kies een PDF of een foto (JPG, PNG). Je kunt ook hieronder zelf invullen.", "Choose a PDF or a photo (JPG, PNG). You can also type it in below.")
        : T("Lezen lukte niet (geen internet om het leesprogramma te laden?). Vul het hieronder zelf in, of probeer het zo opnieuw.", "Reading failed (no internet to load the reader?). Type it in below, or try again shortly."));
    });
  }

  // ------------------------------------------------------------ the sums
  function current() {
    var f = { type: $("type").value, taxIn: $("taxIn").checked };
    ["kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"].forEach(function (k) { f[k] = $(k).value; });
    return ZTEngage.contractOf(f, D.switch.tax);
  }
  function run(scroll) {
    if (!D) return;
    err("");
    var b = { imp: v("imp") || 0, exp: $("solar").checked ? v("exp") || 0 : 0, solar: $("solar").checked, ev: $("ev").checked };
    try { Y = ZTReport.billYear(b, D); }
    catch (e) {
      err(e.code === "billexp" ? T("Vul ook in hoeveel kWh je per jaar teruglevert, of zet het vinkje bij zonnepanelen uit.", "Also fill in how many kWh you send back a year, or untick solar panels.")
        : T("Vul in hoeveel kWh stroom je per jaar van het net haalt (minstens 300).", "Fill in how many kWh of power you take from the grid a year (at least 300)."));
      $("res").hidden = true; return;
    }
    var c = current();
    OPTS = { current: c && ZTReport.validOwn(c) ? c : "unknown", gasM3: v("gas") || 0, gasPrice: v("gasPrice") || 0, heat: "gas" };
    R = ZTReport.report(Y, D, OPTS);
    render();
    if (!isSample) {
      rep.count("contract"); rep.count("result");
      // The Plus page shows this saving next to its price (only in this browser).
      try { localStorage.setItem("zt-found", JSON.stringify({ at: new Date().toISOString().slice(0, 10), contract: Math.round(gain()), own: !!R.currentOffer.own })); } catch (e) {}
    }
    if (scroll) $("res").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ------------------------------------------------------------ the page
  function kpi(icon, cls, label, value, note) {
    return '<div class="card"><span class="k"><i data-i="' + icon + '" class="' + cls + '"></i>' + label + '</span><div class="v">' + value + "</div>" + (note ? "<p>" + note + "</p>" : "") + "</div>";
  }
  function gain() { return R ? R.switchGain + R.gasGain : 0; }
  function endInfo() {
    var e = $("end").value;
    if (!e) return { text: T("Niet gevonden", "Not found"), note: T("Staat meestal op je contract of in de app van je leverancier, bij 'Mijn contract'. Vul hem in voor een seintje op tijd (Plus).", "Usually on your contract or in your supplier's app, under 'My contract'. Fill it in for a timely heads-up (Plus).") };
    var days = Math.round((Date.parse(e) - Date.now()) / 86400000);
    if (days < 0) return { text: day(e), note: T("Al voorbij: je zit nu waarschijnlijk op het doorlooptarief, en overstappen kan zonder opzegvergoeding.", "Already passed: you're probably on the roll-over rate now, and you can switch without an exit fee.") };
    return { text: day(e), note: days <= 90 ? T("Over " + days + " dagen. Kies nu: daarna loopt je contract meestal door tegen het variabele tarief.", "In " + days + " days. Choose now: after that your contract usually carries on at the variable rate.")
      : T("Over " + Math.round(days / 30.4) + " maanden. Eerder overstappen kan een opzegvergoeding kosten.", "In " + Math.round(days / 30.4) + " months. Switching earlier may cost an exit fee.") };
  }
  /* The leak counter: what not being on the best-fitting contract costs, counted from 1 January. The sums
     are for the 2027 rules, so before 2027 it only says what will start (ZTEngage.leak). */
  function cents(x) { return "€" + num(x, 2); }
  function leakPart(g, unknown) {
    var now = new Date(), l = ZTEngage.leak(g, now, $("end").value);
    if (!l) return "";
    var why = unknown ? T("Gerekend met een gewoon vast contract, want je eigen tarieven kennen we niet. ", "Based on a typical fixed contract, as we don't know your own rates. ") : "";
    var lock = l.locked ? T("Je contract loopt nog tot " + day($("end").value) + ": eerder weg kan een opzegvergoeding kosten, dus vergelijk die eerst.", "Your contract runs until " + day($("end").value) + ": leaving earlier may cost an exit fee, so compare that first.")
      : T("Overstappen kan het hele jaar door.", "You can switch at any time of the year.");
    return '<div class="leak"><i data-i="euro"></i><div><span class="k">' + (l.started ? T("Weggelekt sinds 1 januari " + l.year, "Leaked away since 1 January " + l.year) : T("Dit begint op 1 januari " + l.year + " te lekken", "This starts leaking on 1 January " + l.year)) + "</span>" +
      '<b id="leakNow">' + (l.started ? cents(l.sofar) : cents(l.perDay) + T(" per dag", " a day")) + "</b>" +
      "<p>" + (l.started ? T("Dat is ongeveer " + cents(l.perDay) + " per dag die je met een beter passend contract had gehouden. ", "That's about " + cents(l.perDay) + " a day you'd have kept with a better-fitting contract. ")
        : T("Ongeveer " + eur(l.perMonth) + " per maand, elke maand dat je niets doet. " + (l.days === 1 ? "Nog 1 dag. " : "Nog " + l.days + " dagen. "), "About " + eur(l.perMonth) + " a month, every month you do nothing. " + (l.days === 1 ? "1 day to go. " : l.days + " days to go. "))) +
      why + lock + " " + T("Schatting, gelijk verdeeld over het jaar.", "Estimate, spread evenly over the year.") + "</p></div></div>";
  }
  var leakTimer = null;
  function tickLeak(g) {
    clearInterval(leakTimer);
    leakTimer = setInterval(function () {
      var l = ZTEngage.leak(g, new Date(), $("end").value), el = $("leakNow");
      if (l && l.started && el) el.textContent = cents(l.sofar);
    }, 5000);
  }
  function render() {
    if (!R) return;
    var r = R, g = gain(), g10 = Math.round(g / 10) * 10, inf = r.info, unknown = !r.currentOffer.own;
    var plus = isSample || (ME && ME.status === "active"), table = plus || reportOpen;
    $("res").hidden = false;
    $("sampleNote").hidden = !isSample;
    var use = num(inf.imp) + T(" kWh van het net", " kWh from the grid") + (inf.solar ? ", " + num(inf.exp) + T(" kWh terug", " kWh back") : "") + (r.gasM3 ? ", " + num(r.gasM3) + " m³ gas" : "");
    var h = '<div class="headline"><span class="kicker">' + T("Jouw uitkomst · gratis", "Your result · free") + "</span>" +
      '<div class="big">' + (g >= 25 ? T("Een contract dat beter bij je past, scheelt je ongeveer <em>" + eur(g10) + " per jaar</em>.", "A contract that fits you better saves you about <em>" + eur(g10) + " a year</em>.")
        : T("Je contract past al goed bij je verbruik.", "Your contract already fits your usage well.")) + "</div>" +
      "<p>" + (g >= 25 ? "" : T("Overstappen scheelt minder dan €25 per jaar. Blijf gerust zitten; kijk opnieuw als je contract afloopt. ", "Switching saves less than €25 a year. Feel free to stay; look again when your contract ends. ")) +
      T("Gerekend voor 2027 op jouw verbruik (" + use + "), tegen " + D.offers.length + " contracten met prijzen van " + esc(D.switch.checked) + ", inclusief btw, energiebelasting en terugleverkosten. Netbeheer is overal gelijk en telt niet mee.",
        "Worked out for 2027 on your usage (" + use + "), against " + D.offers.length + " contracts with prices from " + esc(D.switch.checked) + ", incl. VAT, energy tax and feed-in fees. Grid costs are the same everywhere and left out.") +
      (unknown ? " " + T("Je huidige tarieven kennen we niet, dus we vergelijken met een gewoon vast contract. Vul je prijs per kWh in voor een preciezer getal.", "We don't know your current rates, so we compare with a typical fixed contract. Fill in your price per kWh for a more precise figure.") : "") + "</p></div>";
    var e = endInfo();
    h += leakPart(g, unknown) + '<div class="kp">' +
      kpi("doc", "t-teal", T("Past het best bij jou", "Fits you best"), KIND(r.best.offer.kind),
        r.best.offer.kind === "dynamic" ? T("Uurprijzen: goedkoop als je veel op zonnige of nachtelijke uren gebruikt.", "Hourly prices: cheap if you use a lot at sunny or night hours.") : T("Zekerheid: één prijs, wat er ook gebeurt op de markt.", "Certainty: one price, whatever the market does.")) +
      kpi("bell", "t-coral", T("Je contract loopt af", "Your contract ends"), e.text, e.note) +
      (inf.solar ? kpi("sun", "t-amber", T("Einde salderen kost je", "End of net metering costs you"), eur(r.lost) + yr(),
        T("met je huidige contract, omdat je " + num(inf.exp) + " kWh teruglevering niet meer wegstreept.", "on your current contract, as your " + num(inf.exp) + " kWh sent back no longer offsets what you buy.")) : "") +
      "</div>" +
      '<p class="hint" style="margin-top:12px">' + T("Schatting: je jaarverbruik verdeeld over typische uren. Voor precieze uren (batterij, dynamisch) upload je een jaar meterdata in het ", "Estimate: your yearly usage spread over typical hours. For exact hours (battery, dynamic) upload a year of meter data in the ") +
      '<a href="../rapport/">' + T("2027-rapport", "2027 report") + "</a>.</p>" +
      (isSample ? "" : '<a class="promo" href="../jaar/" style="margin:18px 0 0"><i data-i="star"></i><div><b>' + T("Hoe doet jouw huis het naast huizen zoals dat van jou?", "How does your home compare with homes like yours?") + '</b><span class="s">' +
        T("Je getallen staan klaar. Maak je energiejaar in één kaart en deel hem als je wilt.", "Your numbers are ready. Make your energy year in one card, and share it if you like.") + '</span></div><span class="btn primary sm">' + T("Maak mijn kaart", "Make my card") + ZT.icon("arrow") + "</span></a>" +
        '<a class="promo" href="../rekening/" style="margin:18px 0 0"><i data-i="shield"></i><div><b>' + T("Betaal je per maand genoeg voor 2027?", "Do you pay enough a month for 2027?") + '</b><span class="s">' +
        T("Je getallen staan klaar. Zie of je moet bijbetalen en wat je termijnbedrag moet zijn.", "Your numbers are ready. See whether you'll have to pay extra and what your monthly payment should be.") + '</span></div><span class="btn primary sm">' + T("Doe de gratis check", "Do the free check") + ZT.icon("arrow") + "</span></a>");
    $("free").innerHTML = h;
    tickLeak(g);
    $("lock").hidden = plus;
    $("lockMath").textContent = g >= 60 ? T("Jouw besparing: ongeveer " + eur(g10) + " per jaar.", "Your saving: about " + eur(g10) + " a year.") : T("Voor de besparing alleen heb je Plus nu niet nodig: je contract zit al goed.", "For the saving alone you don't need Plus now: your contract is already fine.");
    $("full").innerHTML = (table ? tablePart(r) : "") + (plus ? mailPart(r) + stepsPart() + remindPart() : "");
    ZT.paintIcons($("res"));
    if (plus && !isSample) wireRemind();
  }

  function tablePart(r) {
    var best = r.best, h = '<div class="part"><h3><i data-i="doc" class="t-teal"></i>' + T("De volledige vergelijking", "The full comparison") +
      (!isSample && !(ME && ME.status === "active") ? ' <span class="badge info">' + T("uit je 2027-rapport", "from your 2027 report") + "</span>" : ' <span class="badge yes">Plus</span>') + "</h3>";
    h += "<p>" + (r.switchGain >= 10 ? T("<b>" + oname(best.offer) + "</b> past het best: " + eur(best.total) + " per jaar, " + eur(r.switchGain) + " minder dan " + oname(r.currentOffer) + ".",
      "<b>" + oname(best.offer) + "</b> fits best: " + eur(best.total) + " a year, " + eur(r.switchGain) + " less than " + oname(r.currentOffer) + ".")
      : T("Je huidige contract is al ongeveer het goedkoopste voor jouw verbruik.", "Your current contract is already about the cheapest for your usage.")) +
      (best.offer.kind === "dynamic" && r.bestFixed ? " " + T("Liever zekerheid? Het beste vaste contract is " + oname(r.bestFixed.offer) + " (" + eur(r.bestFixed.total) + ").", "Prefer certainty? The best fixed contract is " + oname(r.bestFixed.offer) + " (" + eur(r.bestFixed.total) + ").") : "") +
      (r.gasGain >= 10 && r.gas ? " " + T("Neem je gas apart bij " + oname(r.gas.cheap.offer) + ", dan scheelt dat nog " + eur(r.gasGain) + " per jaar.", "Take your gas separately from " + oname(r.gas.cheap.offer) + " to save another " + eur(r.gasGain) + " a year.") : "") + "</p>";
    h += '<div class="tabwrap"><table class="tab"><thead><tr><th>' + T("Contract", "Contract") + '</th><th class="n">' + T("Stroom", "Power") + "</th>" + (r.gasM3 ? '<th class="n">Gas</th>' : "") +
      '<th class="n sm-hide">' + T("Vaste kosten", "Fixed fees") + '</th><th class="n">' + T("Per jaar", "A year") + "</th></tr></thead><tbody>";
    r.rows.slice(0, 8).forEach(function (x, i) {
      h += '<tr class="' + (i === 0 ? "me" : "") + '"><td>' + oname(x.offer) + '</td><td class="n">' + eur(x.elec) + "</td>" + (r.gasM3 ? '<td class="n">' + eur(x.gas) + "</td>" : "") +
        '<td class="n sm-hide">' + eur(x.fees) + '</td><td class="n">' + eur(x.total) + "</td></tr>";
    });
    var c = r.current;
    h += '<tr class="cur"><td>' + T("Nu: ", "Now: ") + oname(r.currentOffer) + '</td><td class="n">' + eur(c.elec) + "</td>" + (r.gasM3 ? '<td class="n">' + eur(c.gas) + "</td>" : "") +
      '<td class="n sm-hide">' + eur(c.fees) + '</td><td class="n">' + eur(c.total) + "</td></tr></tbody></table></div>";
    h += '<p class="hint" style="margin-top:10px">' + T("Top 8 van " + D.offers.length + " contracten. Welkomstkortingen tellen niet mee (die gelden één jaar). Prijzen veranderen vaak: check het aanbod bij de leverancier voor je tekent.",
      "Top 8 of " + D.offers.length + " contracts. Welcome discounts are left out (they last one year). Prices change often: check the offer with the supplier before you sign.") + "</p></div>";
    return h;
  }

  function mailText(r) {
    var e = $("end").value, best = r.best, inf = r.info;
    var use = T(num(inf.imp) + " kWh stroom van het net", num(inf.imp) + " kWh of power from the grid") + (inf.solar ? T(", " + num(inf.exp) + " kWh teruggeleverd", ", " + num(inf.exp) + " kWh sent back") : "") + (r.gasM3 ? T(" en " + num(r.gasM3) + " m³ gas", " and " + num(r.gasM3) + " m³ of gas") : "");
    var target = r.switchGain >= 10 ? eur(best.total) : eur(r.current.total);
    return T(
      "Onderwerp: Vraag over mijn energiecontract (klantnummer: …)\n\nBeste klantenservice,\n\n" +
      "Ik vergelijk mijn opties voor 2027, nu salderen stopt. Mijn verbruik per jaar is " + use + ".\n\nKunt u mij laten weten:\n" +
      "1. Wat is de precieze einddatum van mijn contract" + (e ? " (volgens mij " + day(e) + ")" : "") + "?\n" +
      "2. Betaal ik een opzegvergoeding als ik eerder overstap? Zo ja, hoeveel precies?\n" +
      "3. Wat is uw beste aanbod voor mijn verbruik vanaf " + (e ? day(e) : "mijn einddatum") + ", inclusief terugleverkosten in 2027?\n\n" +
      "Ter vergelijking: ik heb een aanbod gezien van ongeveer " + target + " per jaar voor stroom" + (r.gasM3 ? " en gas" : "") + ", zonder netbeheerkosten.\n\n" +
      "Met vriendelijke groet,\n[je naam]\n[klantnummer]\n[adres]",
      "Subject: Vraag over mijn energiecontract (klantnummer: …)\n\n(Dutch suppliers answer fastest in Dutch; the Dutch email is on the NL page. In English:)\n\nDear customer service,\n\n" +
      "I'm comparing my options for 2027, now that net metering ends. My usage per year is " + use + ".\n\nCould you tell me:\n" +
      "1. What is the exact end date of my contract" + (e ? " (I believe " + day(e) + ")" : "") + "?\n" +
      "2. Do I pay an exit fee if I switch earlier? If so, exactly how much?\n" +
      "3. What is your best offer for my usage from " + (e ? day(e) : "my end date") + ", including feed-in fees in 2027?\n\n" +
      "For comparison: I've seen an offer of about " + target + " a year for power" + (r.gasM3 ? " and gas" : "") + ", without grid costs.\n\n" +
      "Kind regards,\n[your name]\n[customer number]\n[address]");
  }
  function mailPart(r) {
    var text = mailText(r);
    return '<div class="part" id="mailPart"><h3><i data-i="chat" class="t-teal"></i>' + T("Je mail aan je leverancier, al geschreven", "Your email to your supplier, already written") + ' <span class="badge yes">Plus</span></h3>' +
      "<p>" + T("Vraag eerst je einddatum, de opzegvergoeding en hun beste aanbod. Vaak komt je eigen leverancier met een beter bod zodra je laat zien dat je vergelijkt.", "First ask for your end date, the exit fee and their best offer. Your own supplier often comes back with a better deal once you show you're comparing.") + "</p>" +
      '<label class="f" style="margin-top:12px"><textarea class="in mail" id="mailText">' + esc(text) + "</textarea></label>" +
      '<div class="row2"><button type="button" class="btn primary sm" id="copyMail" data-copy><i data-i="copy"></i><span>' + T("Kopieer", "Copy") + "</span></button>" +
      '<a class="btn ghost sm" id="openMail" href="#"><i data-i="chat"></i><span>' + T("Open in mijn mail", "Open in my email") + "</span></a></div></div>";
  }
  function stepsPart() {
    return '<div class="part"><h3><i data-i="check" class="t-teal"></i>' + T("Zo stap je over", "How to switch") + ' <span class="badge yes">Plus</span></h3><ol>' +
      "<li>" + T("<b>Ken je einddatum.</b> Na de einddatum betaal je geen opzegvergoeding. Ervoor kan het geld kosten; je leverancier moet vooraf zeggen hoeveel (zie de mail hierboven).", "<b>Know your end date.</b> After it you pay no exit fee. Before it, switching may cost money; your supplier must tell you how much in advance (see the email above).") + "</li>" +
      "<li>" + T("<b>Meld je aan bij de nieuwe leverancier</b>, op hun eigen website, met als startdatum de dag na je einddatum. De nieuwe leverancier zegt je oude contract voor je op.", "<b>Sign up with the new supplier</b>, on their own website, with the day after your end date as the start date. The new supplier cancels your old contract for you.") + "</li>" +
      "<li>" + T("<b>Bedenktijd:</b> je kunt binnen 14 dagen kosteloos terug.", "<b>Cooling-off:</b> you can back out free of charge within 14 days.") + "</li>" +
      "<li>" + T("<b>Meterstanden:</b> met een slimme meter gaan die vanzelf door.", "<b>Meter readings:</b> with a smart meter they're passed on automatically.") + "</li>" +
      "<li>" + T("<b>Eindafrekening:</b> je oude leverancier stuurt die binnen 6 weken na de overstap.", "<b>Final bill:</b> your old supplier sends it within 6 weeks of the switch.") + "</li>" +
      '</ol><p class="hint" style="margin-top:10px">' + T("Regels voor opzegvergoedingen: ", "Rules on exit fees: ") +
      '<a href="https://www.acm.nl/nl/publicaties/acm-publiceert-nieuwe-regels-voor-opzeggen-vaste-energiecontracten">ACM</a>. ' +
      T("ZonTijd verkoopt geen contracten en krijgt geen geld van leveranciers.", "ZonTijd sells no contracts and gets no money from suppliers.") + "</p></div>";
  }
  function remindPart() {
    var e = $("end").value;
    var h = '<div class="part" id="remindPart"><h3><i data-i="bell" class="t-coral"></i>' + T("Seintjes op tijd", "Heads-ups in time") + ' <span class="badge yes">Plus</span></h3>' +
      "<p>" + T("We sturen je een seintje 60 en 14 dagen vóór je einddatum, en een jaar na deze rekening een herinnering om je nieuwe jaarafrekening te checken. Tussendoor hoor je het als een ander contract je €75 per jaar of meer scheelt.",
        "We send you a heads-up 60 and 14 days before your end date, and a year after this bill a reminder to check your new yearly bill. In between, you hear when another contract saves you €75 a year or more.") + "</p>";
    if (isSample) return h + '<p class="hint">' + T("In het voorbeeld zie je alleen hoe het werkt.", "In the example you only see how it works.") + "</p></div>";
    h += (e ? "" : '<p class="note amber">' + T("Vul hierboven je einddatum in, dan weten we wanneer.", "Fill in your end date above, so we know when.") + "</p>") +
      (ME && ME.alerts_on ? '<p class="hint">' + T("Let op: dit vervangt het jaaroverzicht dat je eerder stuurde (bijvoorbeeld vanuit het 2027-rapport). Had je daar een jaar meterdata? Stuur het dan liever daar opnieuw, met je einddatum ingevuld.", "Note: this replaces the year summary you sent earlier (for example from the 2027 report). Did that use a year of meter data? Then rather send it again there, with your end date filled in.") + "</p>" : "") +
      '<div class="row2"><button type="button" class="btn primary" id="remindBtn"><i data-i="bell"></i><span>' + T("Zet mijn seintjes aan", "Switch on my heads-ups") + "</span></button></div>" +
      '<p class="hint" id="remindMsg" hidden></p></div>';
    return h;
  }
  function contractInfo() {
    var o = { kind: $("type").value };
    if ($("end").value) o.end = $("end").value;
    if (readInfo && readInfo.billDate) o.bill = readInfo.billDate;
    else o.bill = new Date().toISOString().slice(0, 10);
    return o;
  }
  function wireRemind() {
    var btn = $("remindBtn"); if (!btn) return;
    btn.addEventListener("click", function () {
      var body = { summary: ZTReport.summary(Y, OPTS, { contract: contractInfo() }), lang: ZT.lang() };
      btn.disabled = true; $("remindMsg").hidden = false; $("remindMsg").textContent = T("Versturen…", "Sending…");
      ZTPlus.call("/api/plus", "PUT", body).then(function (r) {
        btn.disabled = false;
        $("remindMsg").textContent = r.ok ? T("✅ Aan. Je krijgt je seintjes " + (r.body.alerts === "email" ? "per e-mail" : r.body.alerts === "both" ? "per e-mail en in de ntfy-app" : "in de ntfy-app") + ". Wijzigen of wissen kan op Mijn Plus.",
            "✅ On. You get your heads-ups " + (r.body.alerts === "email" ? "by email" : r.body.alerts === "both" ? "by email and in the ntfy app" : "in the ntfy app") + ". Change or delete on My Plus.")
          : r.status === 409 ? T("Je hebt Plus Live: je apparaat thuis rekent dit al. Vul je einddatum in op je apparaat.", "You have Plus Live: your device at home already does this. Fill in your end date on your device.")
          : r.status === 401 ? T("Deze link kennen we niet meer. Open Mijn Plus.", "We don't know this link any more. Open My Plus.")
          : r.status === 402 ? T("Je abonnement is niet actief. Kijk op Mijn Plus.", "Your subscription isn't active. See My Plus.")
          : T("Versturen lukte niet. Probeer het zo opnieuw.", "Sending failed. Try again shortly.");
      });
    });
  }

  // ------------------------------------------------------------ wiring
  var drop = $("drop");
  $("file").addEventListener("change", function () { readFiles(this.files); this.value = ""; });
  ["dragenter", "dragover"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); }); });
  ["dragleave", "drop"].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); }); });
  drop.addEventListener("drop", function (e) { readFiles(e.dataTransfer.files); });
  function sample() {
    isSample = true; LETTERS = {}; err("");
    fill(ZBill.parse(SAMPLE));
    $("ev").checked = false;
    run(true);
  }
  $("sample").addEventListener("click", sample);
  $("heroSample").addEventListener("click", sample);
  $("byhand").addEventListener("click", function () { isSample = false; $("form").hidden = false; $("readNote").hidden = true; showType(); $("imp").focus(); });
  $("forget").addEventListener("click", function () {
    try { localStorage.removeItem(KEY); localStorage.removeItem("zt-found"); } catch (e) {}
    clearForm(); showType(); $("form").hidden = true; $("res").hidden = true; $("forget").hidden = true; R = null; err("");
  });
  $("form").addEventListener("submit", function (e) { e.preventDefault(); if (isSample) { isSample = false; LETTERS = {}; } keep(); run(true); });
  $("form").addEventListener("change", function (e) {
    showType();
    if (isSample && e.target.id) { isSample = false; LETTERS = {}; }
  });
  document.addEventListener("click", function (e) {
    if (e.target.closest("#copyMail")) {
      var t = $("mailText"), b = e.target.closest("#copyMail");
      (navigator.clipboard ? navigator.clipboard.writeText(t.value) : Promise.resolve((t.select(), document.execCommand("copy")))).then(function () {
        b.querySelector("span").textContent = T("Gekopieerd", "Copied");
        setTimeout(function () { b.querySelector("span").textContent = T("Kopieer", "Copy"); }, 1600);
      });
    }
    var om = e.target.closest("#openMail");
    if (om) {
      var text = $("mailText").value, m = /^(?:Onderwerp|Subject): (.*)\n\n/.exec(text);
      om.href = "mailto:?subject=" + encodeURIComponent(m ? m[1] : "") + "&body=" + encodeURIComponent(m ? text.slice(m[0].length) : text);
    }
  });
  ZT.onLang(function () { if (R) render(); else showType(); });

  Promise.all([
    fetch("../check/data.json").then(function (r) { return r.json(); }),
    ZTPlus.token() ? ZTPlus.call("/api/me").then(function (r) { return r.ok ? r.body : null; }) : Promise.resolve(null)
  ]).then(function (x) {
    D = x[0]; ME = x[1];
    showType();
    if (load()) { $("form").hidden = false; showType(); run(false); }
    if (/[?&]voorbeeld\b|[?&]example\b/.test(location.search)) sample();
  }).catch(function () { err(T("De prijzen konden niet laden. Ververs de pagina.", "The prices couldn't load. Refresh the page.")); });
})();
