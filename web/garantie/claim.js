/* ZonTijd warranty claim drafter for anyone (no phone, no account). Same email as claims.py on the
   phone, but typed in by hand. Runs only in the browser: nothing is sent or stored. */
(function () {
  "use strict";
  // key: [nl, en, typical warranty years]; typical values as in vault.py (Dec 2026)
  var CATS = {
    solar_inverter: ["Omvormer / micro-omvormer", "Inverter / microinverter", 10],
    solar_panels: ["Zonnepaneel", "Solar panel", 12],
    battery: ["Thuisbatterij", "Home battery", 10],
    boiler: ["Cv-ketel", "Boiler", 2],
    heat_pump: ["Warmtepomp", "Heat pump", 5],
    ev_charger: ["Laadpaal", "EV charger", 2],
    ventilation: ["Ventilatie-unit (WTW)", "Ventilation unit (WTW)", 2],
    washer: ["Wasmachine", "Washing machine", 2],
    dryer: ["Droger", "Dryer", 2],
    dishwasher: ["Vaatwasser", "Dishwasher", 2],
    fridge: ["Koelkast / vriezer", "Fridge / freezer", 2],
    oven: ["Oven / kookplaat", "Oven / hob", 2],
    other: ["Iets anders", "Something else", 2]
  };
  var BRAND = [["solar_inverter", "enphase", 20], ["ev_charger", "zaptec", 5]];
  var MON = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober",
             "november", "december"];
  var MON_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
                "November", "December"];
  var $ = function (id) { return document.getElementById(id); };
  var touchedYears = false, edited = false, madeYear = "", cameWithHouse = false;

  function lang() { return window.ZT && ZT.lang ? ZT.lang() : "nl"; }
  function day(s, nl) {
    if (!s) return "";
    var p = s.split("-");
    if (p.length !== 3) return s;
    return +p[2] + " " + (nl ? MON : MON_EN)[+p[1] - 1] + " " + p[0];
  }
  function addYears(s, y) {
    var p = s.split("-").map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    d.setUTCMonth(d.getUTCMonth() + Math.round(y * 12));
    return d.toISOString().slice(0, 10);
  }
  function typical() {
    var c = $("cat").value, b = $("brand").value.toLowerCase();
    for (var i = 0; i < BRAND.length; i++) if (BRAND[i][0] === c && b.indexOf(BRAND[i][1]) >= 0) return [BRAND[i][2], "brand"];
    return [CATS[c][2], "typical"];
  }
  function num(x, nl) { var s = (Math.round(x * 10) / 10).toFixed(1); return nl ? s.replace(".", ",") : s; }

  function fillCats() {
    var nl = lang() === "nl", sel = $("cat"), cur = sel.value || "solar_inverter", who = $("who"), w = who.value || "seller";
    who.innerHTML = '<option value="seller">' + (nl ? "Installateur of winkel" : "Installer or shop") + '</option><option value="maker">' +
      (nl ? "Fabrikant (installateur is weg)" : "The maker (installer is gone)") + "</option>";
    who.value = w;
    sel.innerHTML = Object.keys(CATS).map(function (k) {
      return '<option value="' + k + '">' + CATS[k][nl ? 0 : 1] + "</option>";
    }).join("");
    sel.value = cur;
    var f = $("fault"); f.placeholder = f.dataset[nl ? "phNl" : "phEn"];
  }

  function build() {
    var nl = lang() === "nl", c = $("cat").value, kind = CATS[c][nl ? 0 : 1].toLowerCase();
    var brand = $("brand").value.trim(), model = $("model").value.trim(), serial = $("serial").value.trim();
    var start = $("start").value, seller = $("seller").value.trim(), addr = $("addr").value.trim();
    var fault = $("fault").value.trim(), since = $("since").value, maker = $("who").value === "maker";
    $("toL").textContent = maker ? (nl ? "E-mailadres van het merk" : "The maker's email") : (nl ? "Hun e-mailadres" : "Their email");
    $("whoHint").innerHTML = maker
      ? (nl ? 'De fabrieksgarantie is een belofte van het merk zelf en loopt meestal gewoon door. <a class="textlink" href="../installateur-weg/">Wat kun je nog meer doen?</a>'
            : 'The maker\'s warranty is the brand\'s own promise and usually carries on. <a class="textlink" href="../installateur-weg/">What else can you do?</a>')
      : (nl ? "Installateur gestopt of failliet? Kies de fabrikant." : "Installer stopped or bankrupt? Pick the maker.");
    var t = typical();
    if (!touchedYears) $("years").value = t[0];
    $("yearsHint").textContent = t[1] === "brand"
      ? (nl ? "Standaard van het merk; check je papieren." : "The brand's standard; check your papers.")
      : (nl ? "Gebruikelijk voor dit soort apparaat; check je papieren." : "Typical for this kind of device; check your papers.");
    var years = parseFloat($("years").value) || t[0];
    var what = [brand, model].filter(Boolean).join(" ") || CATS[c][nl ? 0 : 1];
    var tips = [], today = new Date().toISOString().slice(0, 10);
    var facts = [
      [nl ? "Apparaat" : "Device", what + (brand || model ? " (" + kind + ")" : "")],
      [nl ? "Serienummer" : "Serial number", serial],
      [nl ? "Gekocht / geïnstalleerd op" : "Bought / installed on", day(start, nl)],
      [nl ? "Gemaakt of geplaatst rond" : "Made or installed around", start ? "" : madeYear],
      [maker ? (nl ? "Geïnstalleerd door" : "Installed by") : (nl ? "Gekocht bij" : "Bought from"), seller + (maker && seller ? (nl ? " (bestaat niet meer)" : " (no longer in business)") : "")],
      [nl ? "Adres" : "Address", addr]
    ].filter(function (f) { return f[1]; }).map(function (f) { return "- " + f[0] + ": " + f[1]; });

    var prob = fault || (nl ? "[beschrijf wat er mis is]" : "[describe what is wrong]");
    if (since) prob = (nl ? "Sinds " : "Since ") + day(since, nl) + ": " + prob;
    if (!/[.!?\]]$/.test(prob)) prob += ".";
    if (!since) tips.push(nl ? "Zet erbij sinds wanneer het speelt: daar vraagt de installateur naar." : "Add since when it happens: installers ask.");

    var warr;
    var made = parseInt(madeYear, 10);
    if (!start && made > 1950 && made + years < +today.slice(0, 4)) {
      warr = nl ? "Het apparaat is van rond " + made + (cameWithHouse ? " en zat al in het huis toen ik het kocht" : "") + ". De fabrieksgarantie is waarschijnlijk voorbij; ik vraag u daarom om een oplossing uit coulance, of om advies over reparatie."
                : "The device is from around " + made + (cameWithHouse ? " and was already in the house when I bought it" : "") + ". The manufacturer's warranty is probably over, so I ask you for a goodwill solution, or advice on a repair.";
      tips.push(nl ? "Een apparaat dat bij het huis hoorde valt meestal niet meer onder garantie. Vraag toch om coulance of een reparatieprijs, en kijk of het merk een erkende onderhoudsmonteur weet."
                   : "A device that came with the house is usually out of warranty. Ask for goodwill or a repair price anyway, and ask the maker for a certified service engineer.");
    } else if (!start) {
      warr = nl ? "Ik ga ervan uit dat dit onder de garantie valt." : "I assume this is covered by the warranty.";
      tips.push(nl ? "Vul de aankoop- of installatiedatum in, dan rekent de pagina de garantie uit." : "Fill in the purchase or install date and the page works out the warranty.");
    } else {
      var end = addYears(start, years);
      if (end >= today && maker) {
        warr = nl ? "Volgens mijn gegevens valt het apparaat nog binnen uw fabrieksgarantie (tot " + day(end, nl) + ")."
                  : "As far as I know the device is still under your manufacturer's warranty (until " + day(end, nl) + ").";
      } else if (maker) {
        warr = nl ? "Volgens mijn gegevens liep de fabrieksgarantie tot " + day(end, nl) + ". Een " + kind + " hoort echter langer mee te gaan. Ik vraag u daarom om een oplossing uit coulance."
                  : "As far as I know the manufacturer's warranty ran until " + day(end, nl) + ". A " + kind + " should however last longer, so I ask you for a goodwill solution.";
        tips.push(nl ? "Garantie verlopen en de installateur weg? Vraag het merk toch om coulance: dat lukt vaker dan je denkt, zeker als het apparaat nog jong is."
                     : "Warranty over and the installer gone? Ask the maker for goodwill anyway: it works more often than you'd think, especially for a young device.");
      } else if (end >= today) {
        warr = nl ? "Volgens mijn gegevens valt het apparaat nog binnen de garantie (tot " + day(end, nl) + ")."
                  : "As far as I know the device is still under warranty (until " + day(end, nl) + ").";
      } else {
        var age = (Date.parse(today) - Date.parse(start)) / 3.15576e10;
        warr = nl ? "De fabrieksgarantie liep volgens mijn gegevens tot " + day(end, nl) + ". Een " + kind +
                    " hoort echter langer mee te gaan dan " + num(age, true) + " jaar. Ik doe daarom ook een beroep op de wettelijke garantie (conformiteit, artikel 7:17 BW): het product moet de normale levensduur halen."
                  : "As far as I know the maker's warranty ran until " + day(end, nl) + ". A " + kind + " should however last longer than " +
                    num(age, false) + " years, so I also rely on the legal guarantee (Dutch Civil Code 7:17): a product must last its normal lifetime.";
        tips.push(nl ? "Garantie verlopen? Vraag het toch: veel installateurs en merken helpen uit coulance, en de wettelijke garantie geldt zolang de normale levensduur."
                     : "Warranty over? Ask anyway: many installers and brands help as a goodwill gesture, and the legal guarantee lasts as long as the normal lifetime.");
      }
    }
    var enphase = brand.toLowerCase().indexOf("enphase") >= 0;
    var gone = nl ? "De installateur" + (seller ? " (" + seller + ")" : "") + " bestaat niet meer, dus ik neem rechtstreeks contact met u op over uw fabrieksgarantie."
                  : "The installer" + (seller ? " (" + seller + ")" : "") + " is no longer in business, so I am contacting you directly about your manufacturer's warranty.";
    var ask = maker
      ? (nl ? "Wilt u mij laten weten hoe ik deze garantie bij u kan claimen? Kunt u ook een erkende installateur bij mij in de buurt noemen die de reparatie of vervanging namens u kan doen? Laat u mij weten of er kosten voor mij zijn, bijvoorbeeld voor arbeid."
            : "Could you tell me how to claim this warranty with you? Could you also name a certified installer near me who can do the repair or replacement on your behalf? Please let me know if any costs are involved for me, for example labour.")
      : enphase
      ? (nl ? "Enphase regelt vervanging via de installateur (een RMA-aanvraag). Wilt u een RMA aanvragen en een afspraak maken om de micro-omvormer te vervangen? Laat u mij weten of er kosten voor mij zijn."
            : "Enphase handles replacements through the installer (an RMA request). Could you request an RMA and plan a visit to replace the microinverter? Please let me know if any costs are involved for me.")
      : (nl ? "Wilt u het apparaat kosteloos repareren of vervangen? Laat u mij weten wanneer u langs kunt komen of wat u verder van mij nodig heeft."
            : "Could you repair or replace it free of charge? Please let me know when you can come by or what else you need from me.");
    var body = [
      maker ? (nl ? "Beste klantenservice" + (brand ? " van " + brand : "") + "," : "Dear " + (brand ? brand + " " : "") + "customer service,")
        : seller ? (nl ? "Beste " : "Dear ") + seller + "," : (nl ? "Geachte heer, mevrouw," : "Dear Sir or Madam,"), "",
      (maker ? gone + " " : "") + (nl ? "Ik wil graag een garantieclaim indienen voor het volgende apparaat:" : "I would like to make a warranty claim for the following device:"), ""
    ].concat(facts, ["", nl ? "Wat is er aan de hand" : "What is wrong", prob, "",
      nl ? "Garantie" : "Warranty", warr + (nl ? " Een foto van het typeplaatje en de factuur zitten in de bijlage." : " A photo of the type plate and the invoice are attached."), "",
      ask, "", nl ? "Met vriendelijke groet," : "Kind regards,", "", nl ? "[uw naam]\n[telefoonnummer]" : "[your name]\n[phone number]"]).join("\n");
    var subj = (nl ? "Garantieclaim: " : "Warranty claim: ") + what + (serial ? (nl ? ", serienummer " : ", serial ") + serial : "");
    if (!edited) { $("subj").value = subj; $("body").value = body; }
    if (maker && !$("to").value) tips.push(nl ? "Het e-mailadres of contactformulier van het merk staat op hun website onder 'Contact', 'Support' of 'Garantie'. Zoek op: " + (brand || "merk") + " garantie Nederland."
                                              : "The maker's email or contact form is on their website under 'Contact', 'Support' or 'Warranty'. Search for: " + (brand || "brand") + " warranty Netherlands.");
    else if (!$("to").value) tips.push(nl ? "Geen e-mailadres? Vaak staat het op de factuur of de website van de installateur." : "No email? It is often on the invoice or the installer's website.");
    $("tips").innerHTML = tips.map(function (x) { return "<p>" + x.replace(/</g, "&lt;") + "</p>"; }).join("");
    $("tips").hidden = !tips.length;
    link();
  }
  function link() {
    $("go").href = "mailto:" + encodeURIComponent($("to").value.trim()).replace("%40", "@") + "?subject=" +
      encodeURIComponent($("subj").value) + "&body=" + encodeURIComponent($("body").value);
  }

  // Filled in from the device vault (/apparaten/): ?cat=&brand=&model=&serial=&start=&years=&end=&seller=&to=maker
  function prefill() {
    var q = {};
    location.search.replace(/^\?/, "").split("&").forEach(function (kv) {
      var i = kv.indexOf("="); if (i > 0) try { q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, " ")).slice(0, 300); } catch (e) {}
    });
    if (/^\d{4}$/.test(q.made || "")) madeYear = q.made;
    cameWithHouse = q.house === "1";
    if (q.cat) $("cat").value = CATS[q.cat] ? q.cat : "other";
    ["brand", "model", "serial", "seller"].forEach(function (k) { if (q[k]) $(k).value = q[k]; });
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.start || "")) $("start").value = q.start;
    var m = EMAIL.exec(q.seller || "");
    if (m && q.to !== "maker") $("to").value = m[0];
    if (m) $("seller").value = q.seller.replace(m[0], "").replace(/^[\s,;<>()]+|[\s,;<>()]+$/g, "");
    if (q.to === "maker") $("who").value = "maker";
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.end || "") && q.start && /^\d{4}-\d{2}-\d{2}$/.test(q.start)) {
      q.years = String(Math.round((Date.parse(q.end) - Date.parse(q.start)) / 3.15576e10 * 2) / 2);
    }
    if (parseFloat(q.years) > 0) { $("years").value = parseFloat(q.years); touchedYears = true; }
  }
  var EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

  fillCats();
  prefill();
  $("gform").addEventListener("input", function (e) {
    if (e.target.id === "years") touchedYears = true;
    if (e.target.id === "cat" || e.target.id === "brand") touchedYears = touchedYears && e.target.id !== "cat";
    edited = false;
    build();
  });
  $("gform").addEventListener("change", function () { build(); });
  ["subj", "body"].forEach(function (id) { $(id).addEventListener("input", function () { edited = true; link(); }); });
  $("copy").addEventListener("click", function () {
    var b = this, txt = $("subj").value + "\n\n" + $("body").value;
    var done = function () { b.querySelectorAll("span").forEach(function (s) { s.textContent = s.dataset.l === "nl" ? "Gekopieerd" : "Copied"; }); };
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(done, function () { $("body").select(); document.execCommand("copy"); done(); });
    else { $("body").select(); document.execCommand("copy"); done(); }
  });
  if (window.ZT && ZT.onLang) ZT.onLang(function () { fillCats(); edited = false; build(); });
  build();
})();
