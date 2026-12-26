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
  var rep = ZT.rep, D = null, R = null, Y = null, OPTS = null, ME = null, isSample = false;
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
  }
  function load() {
    try {
      var o = JSON.parse(localStorage.getItem(KEY) || "null"); if (!o) return false;
      IDS.forEach(function (id) { if (o[id] != null) $(id).value = o[id]; });
      ["solar", "ev", "taxIn"].forEach(function (id) { $(id).checked = !!o[id]; });
      if (o.imp) $("solar").dataset.picked = $("ev").dataset.picked = "1";
      return !!o.imp;
    } catch (e) { return false; }
  }
  function clearForm() {
    IDS.concat("photo", "billDate").forEach(function (id) { $(id).value = ""; });
    $("type").value = "unknown"; delete $("type").dataset.picked;
    ["solar", "ev", "taxIn"].forEach(function (id) { $(id).checked = false; delete $(id).dataset.picked; });
  }
  /* Put what the bill said into the boxes. The visitor checks them on one screen ("Klopt dit?"). */
  function fill(res) {
    clearForm();
    var f = res.fields, y = ZBill.yearly(f), n = 0;
    if (y.imp != null) { $("imp").value = y.imp; n++; }
    if (y.exp != null) { $("solar").dataset.picked = "1"; if (y.exp > 0) { $("exp").value = y.exp; $("solar").checked = true; n++; } }
    if (y.gas != null) { $("gas").value = y.gas; n++; }
    $("type").value = f.type === "variable" ? "variable" : f.type === "dynamic" ? "dynamic" : f.high != null && f.low != null ? "tou" : f.type === "fixed" || f.kwh != null ? "fixed" : "unknown";
    if ($("type").value !== "unknown") n++;
    ["kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"].forEach(function (k) { if (f[k] != null) { $(k).value = f[k]; n++; } });
    if (f.kwh != null || f.high != null) $("taxIn").checked = !!f.taxIncluded;
    if (f.end) { $("end").value = f.end; n++; }
    $("photo").value = y.scaled ? String(f.days) : "1"; $("billDate").value = f.billDate || "";
    showType();
    return n;
  }
  var readList = function () { ZTEnergy.list(["end", T("Contract stopt op", "Contract ends on"), $("end").value]); };

  // ------------------------------------------------------------ reading files
  function readFiles(list) {
    tool.own();
    ZTEnergy.read(list, { input: "file", other: [["Zelf invullen", "Fill it in myself"], tool.begin], safe: kept }, function (res, bad) {
      rep.count("contract-read");
      if (!res.bill && !res.found.length) { bad("notbill"); return; }
      if (!fill(res)) { clearForm(); bad("photo"); return; }
      tool.show(2, "check");
    });
  }
  // "Er is niets kwijt" is only said when that was checked.
  function kept() { try { var d = JSON.parse(localStorage.getItem("zt-draft") || "{}"); return !$("imp").value || !!(d.contract && d.contract.f.imp) || !!localStorage.getItem(KEY); } catch (e) { return false; } }

  // ------------------------------------------------------------ the sums
  function current() {
    var f = { type: $("type").value, taxIn: $("taxIn").checked };
    ["kwh", "high", "low", "markup", "feeFee", "feed", "gasPrice", "fees"].forEach(function (k) { f[k] = $(k).value; });
    return ZTEngage.contractOf(f, D.switch.tax);
  }
  function run(again) {
    if (!D) { getData(function () { run(again); }); return; }
    if (ZTEnergy.stop(tool, ZTEnergy.USE)) return;
    var b = { imp: v("imp") || 0, exp: $("solar").checked ? v("exp") || 0 : 0, solar: $("solar").checked, ev: $("ev").checked };
    try { Y = ZTReport.billYear(b, D); }
    catch (e) { tool.show(2, e.code === "billexp" ? "solar" : "imp"); return; }
    var c = current();
    OPTS = { current: c && ZTReport.validOwn(c) ? c : "unknown", gasM3: v("gas") || 0, gasPrice: v("gasPrice") || 0, heat: "gas" };
    R = ZTReport.report(Y, D, OPTS);
    render();
    if (!isSample) {
      keep(); rep.count("contract"); rep.count("result");
      // The Plus page shows this saving next to its price (only in this browser).
      try { localStorage.setItem("zt-found", JSON.stringify({ at: new Date().toISOString().slice(0, 10), contract: Math.round(gain()), own: !!R.currentOffer.own, dyn: R.best.offer.kind === "dynamic" })); } catch (e) {}
    }
    tool.answer(again);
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
  // Without Plus: the saving is free, which contract is Plus. Someone who bought the 2027 report sees the table; for them it is a closed fold.
  function lock(g, yes) {
    if (reportOpen) return ZT.lock({ from: "contract", ghost: true, line: ["Met Plus ligt ook je mail klaar, en krijg je een seintje voor je contract afloopt.", "With Plus your email is ready too, and you get an alert before your contract ends."] });
    return ZT.lock({ from: "contract", ghost: !yes, line: ["Met Plus zie je welk contract, en ligt je mail klaar.", "With Plus you see which contract, and your email is ready."],
      note: g >= 60 ? null : ["Voor de besparing alleen heb je Plus nu niet nodig: je contract zit al goed.", "For the saving alone you don’t need Plus now: your contract is already fine."] });
  }
  function render() {
    if (!R) return;
    var r = R, g = gain(), a = ZTEnergy.contract(r), inf = r.info, unknown = !a.known, yes = a.yes;
    var plus = isSample || (ME && ME.status === "active"), table = plus || reportOpen, e = endInfo(), date = $("end").value;
    var use = num(inf.imp) + T(" kWh van het net", " kWh from the grid") + (inf.solar ? ", " + num(inf.exp) + T(" kWh terug", " kWh back") : "") + (r.gasM3 ? ", " + num(r.gasM3) + " m³ gas" : "");
    var how = "<p>" + T("We rekenen voor 2027 met jouw verbruik (" + use + "). We vergelijken " + D.offers.length + " contracten met prijzen van " + esc(D.switch.checked) + ". Btw, energiebelasting en terugleverkosten (wat je betaalt voor zonnestroom die je teruglevert) zitten erin. De kosten voor de kabels en leidingen zijn overal gelijk en tellen niet mee.",
        "We calculate for 2027 with your usage (" + use + "). We compare " + D.offers.length + " contracts with prices from " + esc(D.switch.checked) + ". VAT, energy tax and feed-in fees (what you pay for solar power you send back) are included. The costs for cables and pipes are the same everywhere and left out.") +
        (r.gasGain ? " " + T("In het bedrag zit " + eur(r.gasGain) + " omdat je gas bij een andere leverancier nog goedkoper kan.", "The amount includes " + eur(r.gasGain) + " because your gas can be cheaper still with another supplier.") : "") + "</p>" +
      '<div class="kp">' + kpi("doc", "t-teal", T("Past het best bij jou", "Fits you best"), KIND(r.best.offer.kind),
        r.best.offer.kind === "dynamic" ? T("Een prijs die elk uur of kwartier anders is. Goedkoop als je veel stroom gebruikt op zonnige uren of ’s nachts.", "A price that is different every hour or quarter of an hour. Cheap if you use a lot at sunny hours or at night.") : T("Eén prijs, wat er ook gebeurt op de markt.", "One price, whatever the market does.")) +
      kpi("bell", "t-coral", T("Je contract stopt", "Your contract ends"), e.text, e.note) +
      (inf.solar ? kpi("sun", "t-amber", T("Dit kost het einde van salderen je", "What the end of net metering costs you"), eur(r.lost) + yr(),
        T("Salderen is wegstrepen: zonnestroom die je teruglevert tegen stroom die je koopt. Dat stopt op 1 januari 2027. Je levert " + num(inf.exp) + " kWh terug.", "Net metering means offsetting: solar power you send back against power you buy. That stops on 1 January 2027. You send back " + num(inf.exp) + " kWh.")) : "") +
      "</div>" + leakPart(g, unknown) +
      "<p>" + T("We verdelen je jaarverbruik over gewone uren. Wil je het precies weten? Gebruik dan een jaar meterdata in het ", "We spread your yearly usage over typical hours. Want it exact? Use a year of meter data in the ") +
      '<a href="../rapport/">' + T("2027-rapport", "2027 report") + "</a>.</p>";
    var text = a.text + (!yes || !table ? "" : " " + T("Nu betaal je " + eur(r.current.total) + ". Het beste contract kost " + eur(r.current.total - g) + ".", "You now pay " + eur(r.current.total) + ". The best contract costs " + eur(r.current.total - g) + "."));
    if (unknown) text += " " + T("Je eigen prijs kennen we niet. Daarom vergelijken we met een gewoon vast contract.", "We don’t know your own price. So we compare with a normal fixed contract.");
    var stop = [T("Kijk wanneer je contract stopt", "Check when your contract ends"), (date ? T("Volgens jou op " + day(date) + ". ", "On " + day(date) + ", you told us. ") : "") + T("Eerder weggaan kan geld kosten.", "Leaving earlier can cost money.")];
    $("res").innerHTML = ZT.answer({
      title: a.title, pre: a.pre, amount: a.amount, unit: a.unit, text: text,
      steps: yes ? [unknown ? [T("Vul je eigen prijs in", "Fill in your own price"), T("Die staat op je rekening. Pas dan weten we het zeker. ", "It is on your bill. Only then do we know for sure. ") + '<button type="button" class="linkbtn" data-edit="type">' + T("Prijs invullen", "Fill in the price") + "</button>"] : stop, [T("Vraag de prijs op bij de aanbieder", "Ask the supplier for a price"), T("Prijzen kunnen elke dag anders zijn.", "Prices can change every day.")],
          [T("Stap over", "Switch"), T("Je nieuwe leverancier regelt het opzeggen.", "Your new supplier cancels the old contract for you.")]]
        : [[T("Blijf bij je contract", "Stay with your contract"), T("Je hoeft nu niets te doen.", "You don’t need to do anything now.")], stop, [T("Kijk dan opnieuw", "Look again then"), T("Doe deze check nog een keer als je contract stopt.", "Do this check again when your contract ends.")]],
      button: table ? '<button type="button" class="btn primary" data-open="contracts">' + T("Bekijk de contracten", "See the contracts") + "</button>"
        : yes ? lock(g, yes)
        : '<a class="btn primary" href="../rekening/">' + T("Klopt mijn maandbedrag?", "Is my monthly amount right?") + "</a>" + (plus ? "" : lock(g, yes)),
      folds: [[T("Hoe rekenen we dit?", "How do we work this out?"), how, "howres"], table && [T("De contracten", "The contracts"), tablePart(r), "contracts"],
        plus && [T("Je e-mail aan je leverancier", "Your email to your supplier"), mailPart(r), "mailPart"], plus && [T("Zo stap je over", "How to switch"), stepsPart()],
        plus && [T("Seintjes op tijd", "Heads-ups in time"), remindPart(), "remindPart"], !plus && reportOpen && [T("Wat krijg je met Plus?", "What do you get with Plus?"), lock(g, yes)]],
      cond: T("Dit is een schatting. Je echte kosten hangen af van je verbruik en de prijzen.", "This is an estimate. Your real costs depend on your use and the prices.") + (isSample ? " " + T("Leveranciers heten in dit voorbeeld A, B en C.", "In this example suppliers are called A, B and C.") : "")
    });
    tickLeak(g);
    document.querySelectorAll("#res [data-ex]").forEach(function (x) { x.hidden = !isSample; });
    ZT.paintIcons($("res"));
    if (plus && !isSample) wireRemind();
  }

  function tablePart(r) {
    var best = r.best, h = '<div class="part"><p>' +
      (!isSample && !(ME && ME.status === "active") ? '<span class="badge info">' + T("uit je 2027-rapport", "from your 2027 report") + "</span>" : '<span class="badge yes">Plus</span>') + "</p>";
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
    return '<div class="part"><p><span class="badge yes">Plus</span></p>' +
      "<p>" + T("Vraag eerst je einddatum, de opzegvergoeding en hun beste aanbod. Vaak komt je eigen leverancier met een beter bod zodra je laat zien dat je vergelijkt.", "First ask for your end date, the exit fee and their best offer. Your own supplier often comes back with a better deal once you show you're comparing.") + "</p>" +
      '<label class="f" style="margin-top:12px"><textarea class="in mail" id="mailText">' + esc(text) + "</textarea></label>" +
      '<div class="row2"><button type="button" class="btn ghost sm" id="copyMail" data-copy><i data-i="copy"></i><span>' + T("Kopieer", "Copy") + "</span></button>" +
      '<a class="btn ghost sm" id="openMail" href="#"><i data-i="chat"></i><span>' + T("Open in mijn mail", "Open in my email") + "</span></a></div></div>";
  }
  function stepsPart() {
    return '<div class="part"><p><span class="badge yes">Plus</span></p><ol>' +
      "<li>" + T("<b>Ken je einddatum.</b> Na de einddatum betaal je geen opzegvergoeding. Ervoor kan het geld kosten; je leverancier moet vooraf zeggen hoeveel (vraag het in de e-mail).", "<b>Know your end date.</b> After it you pay no exit fee. Before it, switching may cost money; your supplier must tell you how much in advance (ask in the email).") + "</li>" +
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
    var h = '<div class="part"><p><span class="badge yes">Plus</span></p>' +
      "<p>" + T("We sturen je een seintje 60 en 14 dagen vóór je einddatum, en een jaar na deze rekening een herinnering om je nieuwe jaarafrekening te checken. Tussendoor hoor je het als een ander contract je €75 per jaar of meer scheelt.",
        "We send you a heads-up 60 and 14 days before your end date, and a year after this bill a reminder to check your new yearly bill. In between, you hear when another contract saves you €75 a year or more.") + "</p>";
    if (isSample) return h + '<p class="hint">' + T("In het voorbeeld zie je alleen hoe het werkt.", "In the example you only see how it works.") + "</p></div>";
    h += (e ? "" : '<p class="note amber">' + T("Vul eerst je einddatum in, dan weten we wanneer.", "Fill in your end date first, so we know when.") + "</p>") +
      (ME && ME.alerts_on ? '<p class="hint">' + T("Let op: dit vervangt het jaaroverzicht dat je eerder stuurde (bijvoorbeeld vanuit het 2027-rapport). Had je daar een jaar meterdata? Stuur het dan liever daar opnieuw, met je einddatum ingevuld.", "Note: this replaces the year summary you sent earlier (for example from the 2027 report). Did that use a year of meter data? Then rather send it again there, with your end date filled in.") + "</p>" : "") +
      '<div class="row2"><button type="button" class="btn ghost" id="remindBtn"><i data-i="bell"></i><span>' + T("Zet mijn seintjes aan", "Switch on my heads-ups") + "</span></button></div>" +
      '<p class="hint" id="remindMsg" hidden></p></div>';
    return h;
  }
  function contractInfo() {
    var o = { kind: $("type").value };
    if ($("end").value) o.end = $("end").value;
    if ($("billDate").value) o.bill = $("billDate").value;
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
  var tool = ZT.tool({
    name: "contract",
    skip: function (q) { return q === "check" ? !$("photo").value : q === "price" && $("type").value === "unknown"; },
    changed: function () { showType(); if ($("photo").value) readList(); },
    // After a change from "Klopt dit?", back to that list.
    after: function (q) { return q === "check" ? "done" : $("photo").value ? "check" : ""; },
    check: function (q) { return q === "check" ? ZTEnergy.check("imp") || ($("solar").checked ? ZTEnergy.check("solar") : "") : ZTEnergy.check(q); },
    done: function (again) { isSample = tool.isSample(); if (!isSample) LETTERS = {}; run(again); },
    sample: function () { isSample = true; LETTERS = {}; fill(ZBill.parse(ZTExample.bill)); run(); },
    clear: function (all) {
      isSample = false; LETTERS = {}; R = null; $("res").innerHTML = ""; clearForm();
      if (all) { try { localStorage.removeItem(KEY); localStorage.removeItem("zt-found"); } catch (e) {} } else load();
      showType();
    }
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-edit]"); if (b) tool.show(2, b.dataset.edit);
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
  ZT.onLang(function () { if (R) render(); if ($("photo").value) readList(); });

  // The prices come from this site; Plus is asked only when this browser knows a Plus link.
  function getData(then) {
    fetch("../check/data.json").then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (d) { D = d; then(); })
      .catch(function () { ZT.fail("server", { go: function () { getData(then); }, other: [["Hulp", "Help"], "../start/#contract"], safe: !isSample && kept() }); });
  }
  (ZTPlus.token() ? ZTPlus.call("/api/me").then(function (r) { return r.ok ? r.body : null; }).catch(function () { return null; }) : Promise.resolve(null)).then(function (me) {
    ME = me; load(); showType();
    if (/[?&](voorbeeld|example)\b/.test(location.search)) tool.sample(); else tool.start();
  });
})();
