/* "Loont een batterij, warmtepomp of isolatie?": one question per screen, then one clear answer.
   The sums are in calc.js; this file asks, answers and keeps the answers in this browser (zt-check). */
(function () {
  "use strict";
  var LANG = ZT.lang(), D = null, B = null, EDIT = null, R = null;
  var $ = function(id){ return document.getElementById(id); };
  var T = function(nl, en){ return LANG === "en" ? en : nl; };
  var L = function(nl, en){ return '<span data-l="nl">' + nl + '</span><span data-l="en">' + en + "</span>"; };
  var I = ZT.icon;
  var loc = function(){ return LANG === "en" ? "en-GB" : "nl-NL"; };
  var eur = function(x){ return "€" + Math.round(x).toLocaleString(loc()); };
  var yrs = function(x){ return x == null ? "–" : (x >= 50 ? "50+" : Math.round(x)) + T(" jaar", " years"); };
  var yr = T("/jaar", "/year");
  var esc = function(s){ return String(s).replace(/[&<>"]/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }); };
  var KEY = "zt-check";

  // The names in zt-check stay what they were: the Plus page reads them too.
  var FIELDS = ["houseM2","houseType","built","solarKwp","heatPump","boilerAge","evKm","ctype","fixedPrice","lowPrice","highPrice",
    "lowFrom","lowTo","markup","importKwh","exportKwh","gasM3","gasPrice","exportPrice","c-hybrid","c-allelectric","c-solar_new_per_kwp"];
  // Until 25 Dec 2026 the page saved its own example values on every visit. Those are nobody's answers.
  var OLD_EXAMPLE = { houseM2: "120", houseType: "terraced", built: "1985", solarKwp: "3.6", heatPump: "none", boilerAge: "11", evKm: "12000",
    ctype: "dayNight", importKwh: "3200", exportKwh: "2100", gasM3: "1100" };
  var num = function(id){ var v = parseFloat(String($(id).value).replace(",", ".")); return isNaN(v) ? null : v; };
  var has = function(id){ return $(id).checked; };
  var INS = ["roof","wall","floor","glass"];
  var insulated = function(){ return INS.filter(function(i){ return has("i-" + i); }); };
  var pick = function(id, on){ $(id).checked = on; $(id).dataset.picked = "1"; };

  function save(){
    var s = {}; FIELDS.forEach(function(f){ s[f] = $(f).value; });
    if (!has("solar")) { s.solarKwp = "0"; s.exportKwh = "0"; }
    if (!has("ev")) s.evKm = "0";
    if (s.ctype === "unknown") s.ctype = "fixed";
    s.ins = insulated();
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
  }
  // Answers from an earlier visit, in the boxes. True when there were any.
  function load(){
    var s = null; try { s = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) {}
    if (!s || !s.importKwh || Object.keys(OLD_EXAMPLE).every(function(k){ return String(s[k]) === OLD_EXAMPLE[k]; })) return false;
    FIELDS.forEach(function(f){ if (s[f] != null) $(f).value = s[f]; });
    ["houseType","heatPump","ctype"].forEach(function(f){ $(f).dataset.picked = "1"; });
    INS.forEach(function(i){ pick("i-" + i, (s.ins || []).indexOf(i) >= 0); });
    pick("solar", num("solarKwp") > 0); pick("ev", num("evKm") > 0);
    return true;
  }
  function clearForm(){
    document.querySelectorAll("#form input, #form select, #extra input").forEach(function(x){ if (x.type === "file") return; if (x.type === "checkbox") x.checked = false; else x.value = ""; delete x.dataset.picked; });
    EDIT = null;
  }

  // Prices and use that can't be right (assets/energy.js). The last two are under the answer, not a question.
  var CHECKS = [["imp", [["importKwh", "use"]]], ["gas", [["gasM3", "use"]]], ["price", [["fixedPrice", "kwh"], ["highPrice", "kwh"], ["lowPrice", "kwh"], ["markup", "markup"]]]];
  var EXTRA = [["gasPrice", "gas"], ["exportPrice", "net"]];
  function inputs(){
    var sure = function(id, kind){ var v = num(id); return ZTEnergy.judge(kind, v) == null ? v : null; };
    var costs = {}, type = $("ctype").value, or = function(id, d){ var v = num(id); return v == null ? d : v; };
    ["hybrid","allelectric","solar_new_per_kwp"].forEach(function(k){ var v = num("c-" + k); if (v) costs[k] = v; });
    return {
      houseM2: num("houseM2") || 100, houseType: $("houseType").value || "terraced", insulated: insulated(),
      solarKwp: has("solar") ? num("solarKwp") || 4 : 0, heatPump: $("heatPump").value || "none", boilerAge: num("boilerAge"), evKm: has("ev") ? num("evKm") || 0 : 0,
      importKwh: num("importKwh") || 0, exportKwh: has("solar") ? num("exportKwh") || 0 : 0, gasM3: num("gasM3") || 0,
      gasPrice: sure("gasPrice", "gas") || 1.26, costs: costs,
      contract: { type: type === "dynamic" || type === "dayNight" ? type : "fixed", fixedPrice: num("fixedPrice") || 0.27, lowPrice: num("lowPrice") || 0.21,
        highPrice: num("highPrice") || 0.27, lowFrom: or("lowFrom", 23), lowTo: or("lowTo", 7), markup: or("markup", 0.016), exportPrice: sure("exportPrice", "net") == null ? 0.03 : num("exportPrice"), feedInFee: 0 }
    };
  }

  var NAMES = {
    hybrid: ["Hybride warmtepomp", "Hybrid heat pump"], allelectric: ["Volledig elektrische warmtepomp", "All-electric heat pump"],
    roof: ["Dakisolatie", "Roof insulation"], wall: ["Spouwmuurisolatie", "Cavity wall insulation"],
    floor: ["Vloerisolatie", "Floor insulation"], glass: ["HR++ glas", "HR++ glass"],
    solarExtra: ["Extra zonnepanelen", "More solar panels"], solarNew: ["Zonnepanelen", "Solar panels"], battery: ["Thuisbatterij", "Home battery"]
  };
  var CATS = { hybrid: "heating", allelectric: "heating", roof: "insulation", wall: "insulation", floor: "insulation", glass: "insulation",
    solarExtra: "solar", solarNew: "solar", battery: "battery" };
  var ICON = { heating: ["flame", "t-coral"], insulation: ["home", "t-coral"], solar: ["sun", "t-amber"], battery: ["battery", "t-teal"],
    contract: ["doc", "t-teal"], ev: ["car", "t-teal"] };
  var name = function(r){ var n = NAMES[r.key]; return T(n[0], n[1]); };
  var badge = function(v, txt, ico){ return '<span class="badge ' + v + '">' + (ico ? I(ico) : "") + txt + "</span>"; };
  function verdictBadge(r){
    var v = ZTCalc.verdict(r);
    return v === "yes" ? badge("yes", T("Loont", "Pays off"), "check") : v === "maybe" ? badge("maybe", T("Loont langzaam", "Pays off slowly")) : badge("no", T("Loont niet", "Doesn't pay off"));
  }
  function head(cat, title, right){
    var ic = ICON[cat];
    return '<div class="item-h"><h3>' + I(ic[0], ic[1]) + esc(title) + "</h3>" + (right || "") + "</div>";
  }
  function open(id, cat){ return '<div class="item"' + (id ? ' id="' + id + '"' : "") + ">"; }
  function brandList(key){
    if (!B || !B[key]) return "";
    var items = B[key].map(function(b){ return "<li><b>" + esc(b.name) + "</b>: " + esc(b[LANG]) + "</li>"; }).join("");
    return '<details class="brands"><summary>' + T("Merken en types", "Brands and types") + "</summary><ul>" + items + "</ul>" +
      '<p class="hint" style="margin-top:8px">' + esc(B.note[LANG]) + "</p></details>";
  }
  function item(r, opts){
    opts = opts || {};
    var cat = opts.cat || CATS[r.key];
    var html = open(opts.id || "r-" + r.key, cat) + head(cat, opts.title || name(r), verdictBadge(r)) +
      '<div class="nums3"><div><span>' + T("Netto investering", "Net investment") + "</span><b>" + eur(r.net) + "</b></div>" +
      "<div><span>" + T("Besparing per jaar", "Annual saving") + "</span><b>" + eur(Math.max(0, r.saving)) + "</b></div>" +
      "<div><span>" + T("Terugverdientijd", "Payback") + "</span><b>" + (r.payback == null ? T("nooit", "never") : yrs(r.payback)) + "</b></div></div>";
    var line = (r.subsidy > 0 ? eur(r.cost) + " − " + eur(r.subsidy) + T(" subsidie", " subsidy") : (opts.costNote || "")) +
      (r.subsidy > 0 || opts.costNote ? " · " : "") + T("gaat naar schatting ", "estimated lifespan ") + yrs(r.life) + (opts.extra ? " · " + opts.extra : "") + ".";
    html += "<p>" + line + "</p>";
    if (r.subsidy > 0 && r.paybackNoSub != null) {
      html += '<p class="sub">' + T("Subsidie maakt de terugverdientijd ", "Subsidy cuts the payback from ") + yrs(r.paybackNoSub) + T(" → ", " to ") + yrs(r.payback) +
        (r.paybackNoSub > r.life && r.paysOff ? T(": zonder subsidie loont het niet.", ": without it, it would not pay off.") : ".") + "</p>";
    }
    if (opts.note) html += "<p>" + opts.note + "</p>";
    if (opts.brands) html += brandList(opts.brands);
    return html + (opts.tail || "") + "</div>";
  }

  function facts(){
    var r26 = D.subsidies["2026"], r27 = D.subsidies["2027"] || r26;
    var h =
      '<div class="note amber">' + T("Warmtepompsubsidie: €", "Heat pump subsidy: €") + r26.hp_per_kw + " → €" + r27.hp_per_kw +
        T(" per kW in 2027. Een getekende offerte vóór 31 december houdt het oude bedrag. Check of je in aanmerking komt bij RVO voordat je tekent.", " per kW in 2027. A signed quote before 31 December keeps the old amount. Confirm eligibility with RVO before committing.") + "</div>" +
      '<div class="note amber">' + T("Salderen stopt op 1 januari 2027. Teruggeleverde zonnestroom is dan veel minder waard; zelf gebruiken wordt belangrijk.", "Net metering ends on 1 January 2027. Solar you send back is then worth much less; using it yourself matters.") + "</div>" +
      '<div class="note amber">' + T("Isolatiesubsidie verdubbelt bij 2 of meer maatregelen binnen 24 maanden.", "Insulation subsidy doubles for 2 or more measures within 24 months.") + "</div>";
    return h + '<p class="hint">' + T("Subsidies en prijzen gecheckt ", " Subsidies and prices checked: ") + D.checked +
      T("; batterijprijzen ", "; battery prices: ") + D.battery_checked + (B ? T("; merken ", "; brands: ") + B.checked : "") + ".</p>";
  }

  // Every sum on one list, for the folded part of the answer.
  function everything(r, inp){
    var kpis = [], out = [];

    // contract
    if (r.contract) {
      var k = r.contract;
      var v = Math.abs(k.gain) < 50 ? "info" : k.gain > 0 ? "yes" : "no";
      var advice = Math.abs(k.gain) < 50 ? T("Weinig verschil (minder dan €50 per jaar). Vast geeft zekerheid, dynamisch beloont slim verbruik.", "Little difference (under €50 a year). Fixed gives certainty, dynamic rewards smart use.")
        : k.gain > 0 ? (k.current === "dynamic" ? T("Dynamisch blijft voor jou het goedkoopst.", "Dynamic stays your cheapest option.") : T("Dynamisch loont waarschijnlijk, vooral als je de tips volgt.", "Dynamic probably pays, especially if you follow the tips."))
        : T("Vast is voor jou waarschijnlijk goedkoper of even duur, en geeft zekerheid.", "Fixed is probably cheaper or about the same for you, and gives certainty.");
      var lbl = k.gain > 50 ? T("Dynamisch −", "Dynamic −") + eur(k.gain) + yr : Math.abs(k.gain) < 50 ? T("Weinig verschil", "Little difference") : T("Blijf vast", "Stay fixed");
      out.push(open("r-contract", "contract") + head("contract", T("Dynamisch of vast?", "Dynamic or fixed?"), badge(v, lbl)) +
        '<table class="ctab"><tr class="me"><td>' + (k.current === "dynamic" ? T("Vast contract (€0,26/kWh)", "Fixed contract (€0.26/kWh)") : T("Je huidige contract", "Your current contract")) + "</td><td>" + eur(k.reference) + "</td></tr>" +
        "<tr><td>" + T("Dynamisch contract", "Dynamic contract") + "</td><td>" + eur(k.dyn) + "</td></tr>" +
        "<tr><td>" + T("Dynamisch + tijd-tips", "Dynamic + timing tips") + "</td><td>" + eur(k.dynTips) + "</td></tr>" +
        "<tr><td>" + T("Dynamisch in een duur jaar", "Dynamic in an expensive year") + "</td><td>" + eur(k.dynHigh) + "</td></tr></table>" +
        "<p>" + advice + " " + T("Stroomkosten per jaar onder de regels van 2027, zonder vaste kosten per maand.", "Electricity costs a year under the 2027 rules, without monthly fixed fees.") + "</p></div>");
      kpis.push([T("Dynamisch + tips vs nu", "Dynamic + tips vs now"), (k.gain >= 0 ? "−" : "+") + eur(Math.abs(k.gain)), "contract"]);
    }

    // switch supplier?
    if (r.switch) {
      var sw = r.switch, KN = { fixed1: T("vast 1 jaar", "fixed 1 yr"), fixed3: T("vast 3 jaar", "fixed 3 yr"), variable: T("variabel", "variable"), dynamic: T("dynamisch", "dynamic") };
      var oname = function(o){ return esc(o.supplier) + " " + KN[o.kind]; };
      var sv = sw.gain >= D.switch.small ? "yes" : "info";
      var slbl = sw.gain >= D.switch.small ? T("Tot −", "Up to −") + eur(sw.gain) + yr : sw.gain <= 0 ? T("Blijf", "Stay") : T("Weinig verschil", "Little difference");
      var top = sw.rows.slice(0, 5).map(function(x){
        return "<tr><td>" + oname(x.offer) + (x.offer.bonus ? " <small>(+" + eur(x.offer.bonus) + T(" welkomstkorting", " welcome bonus") + ")</small>" : "") + "</td><td>" + eur(x.total) + "</td></tr>";
      }).join("");
      var fx = sw.rows.filter(function(x){ return x.offer.kind.indexOf("fixed") === 0; })[0];
      var all = sw.rows.map(function(x){ return "<li><b>" + oname(x.offer) + "</b><span>" + eur(x.total) + yr + "</span><small>" +
        T("stroom ", "electricity ") + eur(x.elec) + " · " + T("gas ", "gas ") + eur(x.gas) + " · " + T("vaste kosten ", "fixed fees ") + eur(x.fees) + "</small></li>"; }).join("");
      out.push(open("r-switch", "contract") + head("contract", T("Overstappen?", "Switch supplier?"), badge(sv, slbl)) +
        '<table class="ctab"><tr class="me"><td>' + T("Je huidige contract", "Your current contract") + "</td><td>" + eur(sw.current.total) + "</td></tr>" + top +
        (fx && sw.rows.indexOf(fx) >= 5 ? "<tr><td>" + T("Goedkoopste vaste prijs: ", "Cheapest fixed price: ") + oname(fx.offer) + "</td><td>" + eur(fx.total) + "</td></tr>" : "") + "</table>" +
        "<p>" + (sw.gain >= D.switch.small ? oname(sw.rows[0].offer) + T(" scheelt je ongeveer ", " would save you about ") + eur(sw.gain) + T(" per jaar.", " a year.")
          : sw.gain <= 0 ? T("Je huidige contract is goedkoper dan alles wat nu te koop is: houd het zolang het loopt.", "Your current contract is cheaper than anything on offer now: keep it while it runs.")
          : T("Je zit dicht bij het goedkoopste aanbod; overstappen levert weinig op.", "You're close to the cheapest offer; switching gains little.")) + " " +
        T("Per jaar onder de regels van 2027, incl. gas en vaste leveringskosten (die van jouw contract geschat op €", "A year under the 2027 rules, incl. gas and fixed supply fees (yours guessed at €") + D.switch.fee_guess +
        T(" per maand per product). Netbeheer en belastingkorting zijn overal gelijk en tellen niet mee. Aanbod gecheckt ", " a month per product). Grid costs and the tax refund are the same everywhere and left out. Offers checked ") + esc(D.switch.checked) +
        T("; check het aanbod voor je tekent.", "; check the offer before you sign.") + "</p>" +
        '<p><a class="textlink" href="../contract/">' + T("Preciezer met je eigen tarieven: upload je jaarafrekening", "More precise with your own rates: upload your yearly bill") + ZT.icon("arrow") + "</a></p></div>");
      out.push('<details class="more"><summary>' + T("Alle ", "All ") + sw.rows.length + T(" aanbiedingen", " offers") + "</summary><ul>" + all + "</ul></details>");
      if (sw.gain >= D.switch.small) kpis.push([T("Overstappen scheelt", "Switching saves"), "−" + eur(sw.gain), "contract"]);
    }

    // battery and net metering
    if (r.battery) {
      var bt = r.battery, best = bt.best;
      kpis.push([T("Einde salderen kost je", "End of net metering costs you"), "~" + eur(bt.netMeteringLoss), "battery"]);
      var rows = bt.rows.slice().sort(function(a, b){ return (a.payback || 999) - (b.payback || 999); }).map(function(x){
        return "<li><b>" + esc(x.battery.name) + "</b><span>" + eur(x.cost) + " · " + (x.payback ? yrs(x.payback) : T("nooit terug", "never pays back")) + "</span>" +
          "<small>~" + eur(Math.max(0, x.saving)) + yr + (x.paysOff ? "" : " · " + T("loont niet binnen de levensduur", "doesn't pay off within its life")) + (x.battery.note ? " · " + esc(x.battery.note) : "") + "</small></li>";
      }).join("");
      out.push(item(best, { id: "r-battery", cat: "battery", title: best.battery.name, costNote: T("Geen subsidie, 21% btw", "No subsidy, 21% VAT"),
        note: T("Salderen stopt, dus je verliest ~", "Net metering ends, so you lose ~") + eur(bt.netMeteringLoss) +
          T(" per jaar op teruglevering. Eerst zelf meer zonnestroom gebruiken (wassen, vaatwasser, auto overdag) is gratis en wint daarvan het meeste terug.", " a year on what you send back. Using more of your own solar first (laundry, dishwasher, car in daytime) is free and wins most of that back.") }));
      out.push('<details class="more"><summary>' + T("Vergelijk alle ", "Compare all ") + bt.rows.length + T(" batterijen", " batteries") + "</summary><ul>" + rows + "</ul></details>");
    } else {
      out.push(open("r-battery", "battery") + head("battery", T("Thuisbatterij", "Home battery"), badge("info", T("Vul verbruik in", "Enter your use"))) +
        "<p>" + T("Vul stroom van het net en teruglevering in. Zonder zonnepanelen verdient een batterij alleen aan prijsverschillen met een dynamisch contract en loont hij zelden.", "Enter electricity from the grid and sent back. Without solar panels a battery only earns from price swings on a dynamic contract and rarely pays off.") + "</p></div>");
    }

    // heating
    r.heating.forEach(function(x){
      out.push(item(x, { title: name(x) + " (" + x.kw + " kW)", brands: x.key,
        note: x.key === "allelectric" ? T("Werkt het best in een goed geïsoleerd huis. Daarna de gasaansluiting eraf scheelt nog ~€360 per jaar vaste kosten (niet meegeteld).", "Works best in a well-insulated home. Removing the gas connection afterwards saves another ~€360 a year in fixed costs (not counted).")
          : T("Neemt ~60% van de verwarming over; de cv-ketel doet de koudste dagen en warm water.", "Covers about 60% of heating. Your boiler handles cold days and hot water.") }));
    });
    if (r.deadline) {
      out.push('<div class="item"><p class="sub" style="margin:0">' + T("Warmtepomp? Teken de offerte vóór 31 december: dan €", "Heat pump? Sign the quote before 31 December to keep €") + r.deadline.perOld +
        T(" per kW subsidie in plaats van €", " per kW subsidy instead of €") + r.deadline.perNew + T(" (scheelt ~", " (about ") + eur(r.deadline.diff) + T(" bij ", " at ") + r.deadline.kw + " kW).</p></div>");
    }
    if (inp.heatPump === "none" && inp.boilerAge >= 12) {
      out.push(open("r-boiler", "heating") + head("heating", T("Je cv-ketel is ", "Your boiler is ") + inp.boilerAge + T(" jaar oud", " years old"), badge("info", "Tip")) +
        "<p>" + T("Cv-ketels gaan zo'n 15 jaar mee. Moet hij binnenkort vervangen worden, kies dan een ketel die later een hybride warmtepomp kan aansturen, of combineer het meteen. Een nieuwe HR-ketel kost ruwweg €1.800–2.800 en heeft geen subsidie.", "Boilers last about 15 years. If yours needs replacing soon, pick one that can later run a hybrid heat pump, or combine both now. A new HR boiler costs roughly €1,800–2,800 and gets no subsidy.") + "</p>" + brandList("boiler") + "</div>");
    }

    // insulation
    if (r.insulation.length) {
      r.insulation.forEach(function(x, i){
        out.push(item(x, { title: name(x) + " (~" + Math.round(x.area) + " m²)",
          extra: x.doubled ? T("subsidie verdubbeld bij 2 of meer maatregelen", "subsidy doubled for two or more measures") : "",
          brands: i === r.insulation.length - 1 ? "insulation" : "" }));
      });
    } else if (inp.gasM3 > 0) {
      out.push('<div class="item">' + head("insulation", T("Isolatie", "Insulation"), badge("yes", T("Al op orde", "Already done"), "check")) + "</div>");
    }

    // solar
    var s = r.solar;
    out.push(item(s, { title: name(s) + " (" + s.kwp.toFixed(1).replace(".", LANG === "nl" ? "," : ".") + " kWp)", brands: "solar",
      costNote: T("0% btw", "0% VAT"),
      note: T("Gerekend zonder salderen (na 2027). Panelen lonen dan vooral als je de stroom zelf gebruikt.", "Worked out without net metering (after 2027). Panels then pay mostly when you use the power yourself.") }));

    // EV
    if (r.ev) {
      out.push(open("r-ev", "ev") + head("ev", T("Slim laden", "Smart charging"), badge(r.ev.saving >= 50 ? "yes" : "info", "~" + eur(r.ev.saving) + yr)) +
        "<p>" + T("Ongeveer ", "About ") + Math.round(r.ev.kwh).toLocaleString(LANG === "en" ? "en-GB" : "nl-NL") + T(" kWh per jaar. Laden op de goedkoopste uren of op je eigen zon scheelt ongeveer ", " kWh a year. Charging at cheaper hours or with your own solar saves about ") + eur(r.ev.saving) + yr +
        T("; met een dynamisch contract het meest. ZonTijd zegt je elke dag wanneer.", "; most on a dynamic contract. ZonTijd tells you when every day.") + "</p></div>");
      kpis.push([T("Slim auto laden", "Smart car charging"), eur(r.ev.saving), "ev"]);
    }

    return { kpis: kpis, html: out.join("") };
  }

  // ------------------------------------------------------------ the answer
  var many = { solarExtra: 1, solarNew: 1 };
  var ISDE = "https://www.rvo.nl/subsidies-financiering/isde";
  function best(list){
    var rank = { yes: 0, maybe: 1, no: 2 };
    return list.slice().sort(function(a, b){ return rank[ZTCalc.verdict(a)] - rank[ZTCalc.verdict(b)] || (a.payback || 999) - (b.payback || 999); })[0];
  }
  var link = function(href, nl, en, out){ return '<a class="btn primary" href="' + href + '"' + (out ? ' target="_blank" rel="noopener"' : "") + ">" + T(nl, en) + "</a>"; };
  var TIPS = function(){ return link("../setup/", "Mail mij de goedkope uren", "Email me the cheap hours"); };

  // About one measure: does it pay, what does it cost, what do you do now.
  function measure(x){
    var v = ZTCalc.verdict(x), n = x.battery ? T("Een batterij", "A battery") : CATS[x.key] === "heating" ? T("Een ", x.key === "allelectric" ? "An " : "A ") + name(x).toLowerCase() : name(x), p = many[x.key], o = {};
    var after = x.subsidy > 0 ? T(" na ", " after ") + eur(x.subsidy) + T(" subsidie", " subsidy") : "";
    o.title = v === "yes" ? T(n + (p ? " lonen" : " loont") + " voor jouw huis", n + (p ? " pay off" : " pays off") + " for your home")
      : v === "maybe" ? T(n + (p ? " lonen" : " loont") + ", maar langzaam", n + (p ? " pay off" : " pays off") + ", but slowly")
      : T(n + (p ? " lonen" : " loont") + " nu niet voor jou", n + (p ? " don’t" : " doesn’t") + " pay off for you now");
    if (v !== "no") { o.pre = T("ongeveer", "about"); o.amount = eur(Math.max(0, x.saving)); o.unit = T("minder per jaar", "less a year"); }
    o.text = T("Je betaalt ongeveer ", "You pay about ") + eur(x.net) + after + ". " + (v !== "no" ? T("Dat heb je terug in ", "You earn that back in ") + yrs(x.payback) + "."
      : T("Dat verdien je niet terug in de " + yrs(x.life) + " dat het meegaat.", "You don’t earn that back in the " + yrs(x.life) + " it lasts."));
    if (x.battery) o.text = T("Bijvoorbeeld de ", "For example the ") + esc(x.battery.name) + ". " + o.text;
    if (v === "no") {
      o.steps = x.battery ? [[T("Koop nu geen batterij", "Don’t buy a battery now"), T("Prijzen dalen. Kijk over een jaar nog eens.", "Prices are falling. Look again in a year.")],
          [T("Gebruik je zonnestroom zelf", "Use your own solar power"), T("Was en laad overdag. Dat is gratis.", "Wash and charge in the daytime. That is free.")]]
        : [[T("Wacht er nog mee", "Wait with this"), T("Het kost je nu meer dan het oplevert.", "It costs you more than it brings now.")],
          [T("Kijk wat wel loont", "See what does pay off"), T("Open hieronder “Alles voor jouw huis”.", "Open “Everything for your home” below.")]];
      o.steps.push([T("Gebruik stroom op de goedkope uren", "Use power at the cheap hours"), T("We mailen je elke dag wanneer dat is.", "We email you every day when that is.")]);
      o.button = TIPS();
      return o;
    }
    o.steps = [[T("Vraag twee offertes", "Ask for two quotes"), T("Dan weet je de echte prijs.", "Then you know the real price.")],
      x.key === "hybrid" || x.key === "allelectric" || p ? [T("Vul die prijs hier in", "Fill in that price here"), T("Open hieronder “Prijzen en offertes”. Je ziet dan of het nog loont.", "Open “Prices and quotes” below. You then see if it still pays off.")]
        : [T("Vergelijk die prijs met " + eur(x.cost), "Compare that price with " + eur(x.cost)), T("Is de offerte veel hoger? Dan duurt terugverdienen langer.", "Is the quote much higher? Then it takes longer to earn back.")]];
    if (x.battery || p) { o.steps.push([T("Gebruik je zonnestroom zelf", "Use your own solar power"), T("Dan verdien je het sneller terug.", "Then you earn it back faster.")]); o.button = TIPS(); }
    else {
      o.steps.splice(1, 0, [T("Kijk of je subsidie krijgt", "Check if you get the subsidy"), T("Doe dit voordat je tekent.", "Do this before you sign.")]);
      o.button = link(ISDE, "Bekijk de subsidie", "See the subsidy", true);
    }
    return o;
  }
  var enough = function(t, en){ return { title: T(t, en) }; };
  function result(r, inp){
    var c = $("cat").value || "all", o;
    var tips = [T("Gebruik stroom op de goedkope uren", "Use power at the cheap hours"), T("We mailen je elke dag wanneer dat is.", "We email you every day when that is.")];
    if (c === "contract") {
      var k = r.contract, dyn = k && k.gain >= 50, same = k && Math.abs(k.gain) < 50;
      o = { title: !k ? T("Je hebt eerst je verbruik nodig", "You need your usage first") : same ? T("Vast of dynamisch: het scheelt weinig", "Fixed or dynamic: little difference") : dyn ? T("Een dynamisch contract is voor jou goedkoper", "A dynamic contract is cheaper for you") : T("Een vaste prijs past beter bij jou", "A fixed price suits you better"),
        text: !k ? T("Vul in hoeveel stroom je per jaar gebruikt.", "Fill in how much power you use a year.") : same ? T("Vast geeft zekerheid. Dynamisch loont als je op de goedkope uren let.", "Fixed gives certainty. Dynamic pays off if you watch the cheap hours.") : dyn ? T("Dat is als je op de goedkope uren let. In een duur jaar kan het meer kosten.", "That is if you watch the cheap hours. In an expensive year it can cost more.") : T("Dynamisch is voor jou waarschijnlijk niet goedkoper.", "Dynamic is probably not cheaper for you."),
        steps: [[T("Zoek wanneer je contract stopt", "Find when your contract ends"), T("Eerder stoppen kan geld kosten.", "Ending early can cost money.")], [T("Doe de contractcheck", "Do the contract check"), T("Die rekent met alle contracten en je eigen prijzen.", "It uses all contracts and your own prices.")], tips],
        button: link("../contract/", "Check mijn contract", "Check my contract") };
      if (dyn) { o.pre = T("ongeveer", "about"); o.amount = eur(k.gain); o.unit = T("minder per jaar", "less a year"); }
      return o;
    }
    if (c === "ev") return { title: r.ev ? T("Laden op de goedkope uren loont", "Charging at the cheap hours pays off") : T("Je hebt geen elektrische auto ingevuld", "You didn’t fill in an electric car"),
      pre: r.ev && T("ongeveer", "about"), amount: r.ev ? eur(r.ev.saving) : "", unit: T("minder per jaar", "less a year"), text: r.ev ? T("Met een dynamisch contract scheelt het het meest.", "It saves the most with a dynamic contract.") : T("Pas dat aan bij “Wat je invulde”.", "Change that under “What you filled in”."),
      steps: [[T("Laad ’s nachts of als de zon schijnt", "Charge at night or when the sun shines"), T("Dan is stroom meestal het goedkoopst.", "Power is usually cheapest then.")], [T("Stel de tijd in", "Set the time"), T("Dat kan in de app van je auto of laadpaal.", "You can do that in the app of your car or charger.")], tips], button: TIPS() };
    var x = c === "all" ? r.best : c === "battery" ? r.battery && r.battery.best : c === "heating" ? best(r.heating) : c === "insulation" ? best(r.insulation) : r.solar;
    if (x) return measure(x);
    o = c === "battery" ? { title: T("Een batterij loont zelden zonder zonnepanelen", "A battery rarely pays off without solar panels"), text: T("Je verdient dan alleen aan het verschil tussen dure en goedkope uren.", "You then only earn from the gap between expensive and cheap hours.") }
      : c === "heating" ? { title: T("Je hebt al een warmtepomp", "You already have a heat pump"), text: T("Of je gebruikt geen gas. Dan valt hier niets te winnen.", "Or you use no gas. Then there is nothing to gain here.") }
      : c === "insulation" ? { title: T("Je huis is al goed geïsoleerd", "Your home is already well insulated"), text: T("Er is niets over wat nog loont.", "Nothing is left that still pays off.") }
      : { title: T("Je hoeft nu niets te kopen", "You don’t need to buy anything now"), text: T("Niets verdient zich voor jouw huis snel genoeg terug.", "Nothing pays for itself fast enough for your home.") };
    o.steps = [[T("Koop nu niets", "Buy nothing now"), ""], tips, [T("Kijk over een jaar nog eens", "Look again in a year"), T("Prijzen en subsidies veranderen.", "Prices and subsidies change.")]];
    o.button = TIPS();
    return o;
  }

  function list(){
    var opt = function(id){ var o = $(id).selectedOptions[0]; return o && o.value ? T(o.dataset.nl, o.dataset.en) : "–"; }, n = function(id, u){ return num(id) == null ? T("Weet ik niet", "I don’t know") : num(id).toLocaleString(loc(), { useGrouping: u.trim() !== "" }) + u; };
    var rows = [["cat", T("Je vraag", "Your question"), opt("cat")], ["home", T("Huis", "Home"), opt("houseType")], ["m2", T("Oppervlak", "Area"), n("houseM2", " m²")], ["built", T("Bouwjaar", "Year built"), n("built", "")],
      ["ins", T("Geïsoleerd", "Insulated"), insulated().map(function(k){ return T(NAMES[k][0].replace("isolatie", ""), NAMES[k][1].replace(" insulation", "")); }).join(", ") || T("Niets", "Nothing")], ["heat", T("Verwarming", "Heating"), opt("heatPump")],
      ["solar", T("Zonnepanelen", "Solar panels"), has("solar") ? n("solarKwp", " kWp") : T("Geen", "None")], ["ev", T("Elektrische auto", "Electric car"), has("ev") ? n("evKm", " km") : T("Nee", "No")]].concat(billRows());
    return '<ul class="read">' + rows.map(row).join("") + "</ul>";
  }
  function billRows(){
    var k = function(id, u){ return num(id) == null ? T("Niet gevonden", "Not found") : num(id).toLocaleString(loc()) + u; }, o = $("ctype").selectedOptions[0];
    return [["imp", T("Stroom per jaar", "Power a year"), k("importKwh", " kWh")]].concat(has("solar") ? [["exp", T("Teruggeleverd", "Sent back"), k("exportKwh", " kWh")]] : [],
      [["gas", T("Gas per jaar", "Gas a year"), k("gasM3", " m³")], ["type", T("Soort contract", "Kind of contract"), o && o.value ? T(o.dataset.nl, o.dataset.en) : T("Weet ik niet", "I don’t know")]]);
  }
  function row(r){ return "<li><span><span>" + r[1] + "</span><b>" + esc(r[2]) + '</b></span><button type="button" class="linkbtn" data-edit="' + r[0] + '">' + T("Aanpassen", "Change") + '<span class="sr"> ' + r[1] + "</span></button></li>"; }
  function readList(){ $("readList").innerHTML = billRows().map(row).join(""); }

  function render(){
    if (!D) return;
    var inp = inputs(), r = ZTCalc.check(inp, D, new Date()), o = result(r, inp), all = everything(r, inp), extra = $("extra");
    R = r;
    document.body.appendChild(extra); extra.hidden = true;   // the price boxes stay the same boxes
    o.folds = [[T("Hoe rekenen we dit?", "How do we work this out?"), $("how").innerHTML + '<div class="facts">' + facts() + "</div>", "sum"],
      [T("Alles voor jouw huis", "Everything for your home"), '<ul class="rows" id="sumlist">' + all.kpis.map(function(t){ return "<li><span>" + t[0] + "</span><b>" + t[1] + yr + "</b></li>"; }).join("") + "</ul>" + all.html, "results"],
      [T("Prijzen en offertes", "Prices and quotes"), '<div id="slot"></div>', "prices"], [T("Wat je invulde", "What you filled in"), list(), "filled"],
      [T("Reken met je eigen meterdata", "Use your own meter data"), "<p>" + T("Het 2027-rapport rekent met jouw eigen uren: wel of geen batterij, welke maat, en het goedkoopste contract.", "The 2027 report uses your own hours: battery or not, which size, and the cheapest contract.") + '</p><p><a class="btn ghost" href="../rapport/">' + T("Bekijk het rapport", "See the report") + "</a></p>"]];
    o.cond = T("Dit is een schatting met de regels van 2027, geen financieel advies.", "This is an estimate with the 2027 rules, not financial advice.");
    $("res").innerHTML = ZT.answer(o);
    $("slot").appendChild(extra); extra.hidden = false;
    ZT.setLang(LANG);
  }

  // ------------------------------------------------------------ the questions
  function showType(){
    var c = $("ctype").value;
    document.querySelectorAll("[data-c]").forEach(function(el){ el.hidden = el.dataset.c !== c; });
    $("kmBox").hidden = !has("ev");
  }
  var BILL = { imp: "importKwh", exp: "exportKwh", gas: "gasM3" };
  function check(q){
    var over = function(id, lo, hi){ var v = num(id); return $(id).validity.badInput || (v != null && (v < lo || v > hi)); };
    for (var i = 0; i < CHECKS.length; i++) if (CHECKS[i][0] === q) { var w = ZTEnergy.wrong(CHECKS[i][1]); if (w) return w; }
    if (q === "imp" && (num("importKwh") == null || over("importKwh", 0, 1e5))) return T("Vul in hoeveel stroom je per jaar gebruikt, bijvoorbeeld 3300.", "Fill in how much power you use a year, for example 3300.");
    if (q === "exp" && (num("exportKwh") == null || over("exportKwh", 0, 1e5))) return T("Vul in hoeveel stroom je teruglevert, bijvoorbeeld 1900.", "Fill in how much power you send back, for example 1900.");
    if (q === "gas" && (num("gasM3") == null || over("gasM3", 0, 2e4))) return T("Vul in hoeveel gas je per jaar gebruikt, bijvoorbeeld 1100. Geen gas? Vul 0 in.", "Fill in how much gas you use a year, for example 1100. No gas? Fill in 0.");
    if (q === "m2" && (num("houseM2") == null || over("houseM2", 20, 600))) return T("Vul het aantal vierkante meters in, bijvoorbeeld 120.", "Fill in the number of square metres, for example 120.");
    if (q === "built" && (num("built") == null || over("built", 1500, 2030))) return T("Vul een jaartal in, bijvoorbeeld 1985.", "Fill in a year, for example 1985.");
    if (q === "boiler" && (num("boilerAge") == null || over("boilerAge", 0, 60))) return T("Vul de leeftijd in jaren in, bijvoorbeeld 11.", "Fill in the age in years, for example 11.");
    if (q === "kwp" && (!(num("solarKwp") > 0) || over("solarKwp", 0, 100))) return T("Vul het vermogen in, bijvoorbeeld 3,6. Staat er 3600 Wp? Vul dan 3,6 in.", "Fill in the power, for example 3.6. Does it say 3600 Wp? Then fill in 3.6.");
    if ((q === "solar" || q === "ev") && !$(q).dataset.picked) return T("Kies ja of nee.", "Pick yes or no.");
    if (q === "ev" && has("ev") && !(num("evKm") > 0)) return T("Vul in hoeveel je per jaar rijdt, bijvoorbeeld 12000.", "Fill in how far you drive a year, for example 12000.");
    if (q === "price" && (over("fixedPrice", 0.01, 1) || over("highPrice", 0.01, 1) || over("lowPrice", 0.01, 1) || over("markup", 0, 0.2))) return T("Deze prijs klopt niet. Vul euro’s in, bijvoorbeeld 0,27 voor 27 cent.", "This price is not right. Fill in euros, for example 0.27 for 27 cents.");
    return "";
  }
  var kept = function(){ try { return !num("importKwh") || !!localStorage.getItem("zt-draft") || !!localStorage.getItem(KEY); } catch (e) { return false; } };
  var tool = ZT.tool({
    name: "check", also: "#extra input",
    skip: function(q){
      if (EDIT && EDIT.q === q) return false;
      var photo = $("photo").value;
      return q === "check" ? !photo : q === "boiler" ? $("heatPump").value === "allelectric" : q === "kwp" ? !has("solar") : q === "exp" && !has("solar") ? true
        : q === "price" ? !$("ctype").value || $("ctype").value === "unknown" : photo ? BILL[q] ? num(BILL[q]) != null : q === "type" ? !!$("ctype").value : false : false;
    },
    check: check,
    changed: function(){ showType(); if ($("photo").value) readList(); },
    // After "Aanpassen": back to the list it was opened from.
    after: function(){ var b = EDIT && EDIT.back; EDIT = null; return b; },
    next: function(q){
      // Built 1992 or later: roof, wall and floor were insulated when built (Bouwbesluit); a sensible default.
      if (q === "built" && !INS.some(function(i){ return $("i-" + i).dataset.picked; })) ["roof","wall","floor"].forEach(function(i){ $("i-" + i).checked = num("built") >= 1992; });
    },
    unknown: function(q){ if (q === "m2") $("houseM2").value = "100"; if (q === "kwp") $("solarKwp").value = "4"; },
    done: function(again){ if (ZTEnergy.stop(tool, CHECKS, function(q){ EDIT = { q: q, back: "done" }; })) return; getData(function(){ render(); if (!tool.isSample()) { save(); ZT.rep.count("check"); } tool.answer(again); }); },
    sample: function(){
      var u = ZTExample.use; clearForm();
      var v = { cat: "all", houseType: u.home, houseM2: u.m2, built: u.built, heatPump: "none", boilerAge: 12, solarKwp: u.kwp, importKwh: u.imp, exportKwh: u.exp, gasM3: u.gas, ctype: "dayNight" };
      for (var k in v) $(k).value = v[k];
      if (q0) $("cat").value = q0;
      pick("solar", true); pick("ev", q0 === "ev"); if (q0 === "ev") $("evKm").value = 12000; pick("i-glass", true);
      getData(function(){ render(); tool.answer(); });
    },
    clear: function(all){ clearForm(); R = null; if (all) { try { localStorage.removeItem(KEY); } catch (e) {} } else load(); showType(); }
  });

  $("file").addEventListener("change", function(){
    var files = Array.prototype.slice.call(this.files); this.value = "";
    tool.own();
    ZTEnergy.read(files, { input: "file", other: [["Zelf invullen", "Fill it in myself"], tool.begin], safe: kept }, function(res, bad){
      var f = res.fields, y = ZBill.yearly(f);
      if (!res.bill && !res.found.length) { bad("notbill"); return; }
      if (y.imp == null && y.gas == null) { bad("photo"); return; }
      if (y.imp != null) $("importKwh").value = y.imp;
      if (y.gas != null) $("gasM3").value = y.gas;
      if (y.exp > 0) { $("exportKwh").value = y.exp; pick("solar", true); }
      if (f.type === "dynamic") $("ctype").value = "dynamic"; else if (f.high != null && f.low != null) $("ctype").value = "dayNight"; else if (f.kwh != null) $("ctype").value = "fixed";
      $("photo").value = "1"; readList(); showType();
      tool.show(2, "check");
    });
  });
  document.addEventListener("click", function(e){
    var b = e.target.closest("[data-edit]"); if (!b) return;
    EDIT = { q: b.dataset.edit, back: tool.at().s === 3 ? "done" : "check" };
    tool.show(2, EDIT.q);
  });
  // A quote filled in below the answer: the answer changes with it, and the box stays open.
  document.querySelectorAll("#extra input").forEach(function(x){
    x.addEventListener("change", function(){ if (!ZTEnergy.near(EXTRA)) return; render(); $("prices").open = true; if (!tool.isSample()) save(); });
  });

  // Old links to one subject: /check/#battery.
  var q0 = (location.hash.match(/^#(battery|contract|heating|solar|insulation|ev)$/) || [])[1];

  // Report test (see interest.py): one anonymous "visit" and one "check" per browser.
  ZT.rep.count("visit");
  function getData(then){
    if (D) { then(); return; }
    Promise.all([fetch("data.json").then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); }), fetch("brands.json").then(function(r){ return r.json(); }).catch(function(){ return null; })])
      .then(function(x){ D = x[0]; B = x[1]; then(); })
      .catch(function(){ ZT.fail("server", { go: function(){ getData(then); }, other: [["Hulp", "Help"], "../start/"], safe: !tool.isSample() && kept() }); });
  }
  // Coming back: what was being typed goes first, then the answers of an earlier visit.
  var typing = false; try { typing = !!JSON.parse(localStorage.getItem("zt-draft") || "{}").check; } catch (e) {}
  if (!typing && load()) tool.keep();
  if (q0 && !$("cat").value) $("cat").value = q0;
  showType();
  tool.start();
  ZT.onLang(function(l){ if (l === LANG) return; LANG = l; yr = T("/jaar", "/year"); if (R) render(); if ($("photo").value) readList(); });
})();
