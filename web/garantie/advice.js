/* "Kapot? Wat nu?" (/garantie/): the rules and the texts. Which outcome fits (claim, repair or replace),
   the claim email, the answers when the shop says no, and the repair-or-replace sum.
   Pure functions, no page code: nothing is read, sent or stored here, and today's date is passed in,
   so node can run it in the tests (tests/test_garantie_web.py). claims.py writes the same email on the
   phone; its LIFESPAN table and goodwill rule must stay the same as here (a test checks that).
   Dates are texts like "2026-12-25". Everything is an estimate, not legal advice. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZTAdvice = factory();
})(this, function () {
  "use strict";
  var CHECKED = "2026-12-25";   // when the rules, the table and the links below were last checked

  // ------------------------------------------------------------ appliances
  // key: [nl, en, usual warranty years, group in LIFESPAN ("" = not in the table), nl and en name inside a sentence]
  var CATS = {
    washer: ["Wasmachine", "Washing machine", 2, "large", "wasmachine", "washing machine"],
    dryer: ["Droger", "Dryer", 2, "large", "droger", "dryer"],
    dishwasher: ["Vaatwasser", "Dishwasher", 2, "large", "vaatwasser", "dishwasher"],
    fridge: ["Koelkast / vriezer", "Fridge / freezer", 2, "large", "koelkast of vriezer", "fridge or freezer"],
    oven: ["Oven / kookplaat / magnetron / afzuigkap", "Oven / hob / microwave / extractor hood", 2, "large", "keukenapparaat", "kitchen appliance"],
    tv: ["Televisie", "Television", 2, "tv", "televisie", "television"],
    computer: ["Computer, laptop, tablet, printer, monitor of spelcomputer", "Computer, laptop, tablet, printer, monitor or game console", 2, "computer", "computer of tablet", "computer or tablet"],
    coffee: ["Volautomatische koffiemachine", "Automatic coffee machine", 2, "coffee", "koffiemachine", "coffee machine"],
    small: ["Stofzuiger of klein apparaat", "Vacuum cleaner or small appliance", 2, "small", "klein huishoudelijk apparaat", "small appliance"],
    phone: ["Telefoon", "Phone", 2, "phone", "telefoon", "phone"],
    solar_inverter: ["Omvormer / micro-omvormer", "Inverter / microinverter", 10, "", "omvormer", "inverter"],
    solar_panels: ["Zonnepaneel", "Solar panel", 12, "", "zonnepaneel", "solar panel"],
    battery: ["Thuisbatterij", "Home battery", 10, "", "thuisbatterij", "home battery"],
    boiler: ["Cv-ketel", "Boiler", 2, "", "cv-ketel", "boiler"],
    heat_pump: ["Warmtepomp", "Heat pump", 5, "", "warmtepomp", "heat pump"],
    ev_charger: ["Laadpaal", "EV charger", 2, "", "laadpaal", "EV charger"],
    ventilation: ["Ventilatie-unit (WTW)", "Ventilation unit (WTW)", 2, "", "ventilatie-unit", "ventilation unit"],
    other: ["Iets anders", "Something else", 2, "", "apparaat", "device"]
  };
  var BRAND = [["solar_inverter", "enphase", 20], ["ev_charger", "zaptec", 5]];   // the brand's own standard, as in vault.py

  /* Expected years of use by purchase price: UNETO-VNI (now Techniek Nederland), "Gemiddelde
     gebruiksduurverwachting", November 2014. A guideline of the trade, not law, and still the current one:
     https://downloads.technieknederland.nl/stream/flyer-gebruiksduurverwachting.pdf
     Each row: [price below this, years]; null = and up. */
  var LIFESPAN = {
    large: [[200, 2], [300, 3], [400, 4], [500, 5], [600, 6], [700, 7], [null, 8]],
    tv: [[300, 3], [500, 4], [1000, 5], [null, 6]],
    computer: [[300, 2], [null, 3]],
    coffee: [[200, 2], [500, 3], [null, 4]],
    small: [[200, 2], [null, 3]],
    phone: [[null, 2]]
  };
  // Our own choice, not a legal rule: up to this many years past the table it is still worth asking.
  var MAYBE_YEARS = 2;
  // Our own choice too: with no table to go by, the email asks for goodwill above this age instead of
  // claiming the legal guarantee. Solar panels normally last much longer.
  var GOODWILL_AGE = 10, GOODWILL_AGE_PANELS = 25;

  function group(cat) { return CATS[cat] ? CATS[cat][3] : ""; }
  /* Years by the table; null = not in the table, or the price is needed and missing. */
  function lifespan(cat, price) {
    var rows = LIFESPAN[group(cat)];
    if (!rows) return null;
    if (rows.length === 1) return rows[0][1];
    if (!(price > 0)) return null;
    for (var i = 0; i < rows.length; i++) if (rows[i][0] === null || price < rows[i][0]) return rows[i][1];
  }

  // ------------------------------------------------------------ dates and numbers
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function isDay(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    if (!m) return false;
    var t = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
    return t.getUTCMonth() === m[2] - 1 && t.getUTCDate() === +m[3] && +m[1] > 1900;
  }
  function addYears(s, years) {   // 29 February + 1 year = 28 February
    var p = s.split("-").map(Number), n = p[1] - 1 + Math.round(years * 12), y = p[0] + Math.floor(n / 12), m = ((n % 12) + 12) % 12;
    return y + "-" + pad(m + 1) + "-" + pad(Math.min(p[2], new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
  }
  function addDays(s, n) { return new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10); }
  function ageYears(s, today) { return (Date.parse(today) - Date.parse(s)) / 3.15576e10; }
  /* "€ 1.299,00", "699,95", "699" -> a number, or null. */
  function euro(v) {
    var t = String(v == null ? "" : v).replace(/[€\s]/g, "").replace(/,-+$/, "");
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "");
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    t = t.replace(",", ".");
    return /^\d+(\.\d+)?$/.test(t) ? +t : null;
  }
  var MON = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
  var MON_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  /* Known only by year or month ("about": "year" | "month")? Then the text says no more than that. */
  function roughly(s, about, lang) { return !about || !s ? dayText(s, lang) : about === "year" ? s.slice(0, 4) : dayText(s, lang).replace(/^\d+ /, ""); }
  function ageText(start, today, about, lang) { return about ? (lang === "nl" ? "ongeveer " : "about ") + Math.max(1, Math.round(ageYears(start, today))) : dec(ageYears(start, today), lang); }
  function dayText(s, lang) {
    if (!isDay(s)) return "";
    var p = s.split("-");
    return +p[2] + " " + (lang === "nl" ? MON : MON_EN)[p[1] - 1] + " " + p[0];
  }
  function dec(x, lang) { var s = (Math.round(x * 10) / 10).toFixed(1); return lang === "nl" ? s.replace(".", ",") : s; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function kindOf(cat, lang) { return (CATS[cat] || CATS.other)[lang === "nl" ? 4 : 5]; }
  function an(word) { return (/^[aeiou]/i.test(word) ? "an " : "a ") + word; }

  // ------------------------------------------------------------ which outcome
  /* The usual maker's warranty: [years, "brand" (the brand's standard) or "typical" (a guess)]. */
  function warranty(cat, brand) {
    var b = String(brand || "").toLowerCase();
    for (var i = 0; i < BRAND.length; i++) if (BRAND[i][0] === cat && b.indexOf(BRAND[i][1]) >= 0) return [BRAND[i][2], "brand"];
    return [(CATS[cat] || CATS.other)[2], "typical"];
  }
  /* The warranty of this device: {end, years, sure}. o.years = filled in by the visitor (their papers).
     Bought second-hand, the usual term says nothing: it started when the first owner bought it. */
  function warrantyOf(o) {
    if (!isDay(o.start)) return null;
    var t = warranty(o.cat, o.brand), years = o.years > 0 ? o.years : t[0], own = o.years > 0;
    if (o.used && !own) return null;
    return { end: addYears(o.start, years), years: years, sure: own || t[1] === "brand" };
  }
  function byAge(start, years, today) {
    return today <= addYears(start, years) ? "good" : today <= addYears(start, years + MAYBE_YEARS) ? "maybe" : "low";
  }
  /* o: {cat, start (bought on), price, from: "shop"|"private"|"house", used, damage: "yes"|"no"|"unsure", brand, years}
     -> {code, need: [fields that would change the answer], life (years by the table), warranty}.
     The date and the price are only asked for when they make a difference. */
  function outcome(o, today) {
    var r = { code: "", need: [], life: lifespan(o.cat, o.price), warranty: warrantyOf(o) };
    var done = function (code) { r.code = code; return r; };
    if (o.damage === "yes") return done("damage");
    if (o.from === "private") return done("private");
    if (o.from === "house") return done("house");
    var dated = isDay(o.start) && o.start <= today, rows = LIFESPAN[group(o.cat)];
    if (!CATS[o.cat]) r.need.push("cat");
    if (!dated) r.need.push("start");
    if (!dated && rows && r.life === null) r.need.push("price");
    if (r.need.length) return done("need");
    if (today < addYears(o.start, 1)) return done("year1");
    if (r.warranty && today <= r.warranty.end) return done("maker");
    if (!rows) return done("unknown");
    if (r.life !== null) return done(byAge(o.start, r.life, today));
    var least = byAge(o.start, rows[0][1], today), most = byAge(o.start, rows[rows.length - 1][1], today);
    if (least === most) return done(least);   // the same answer at any price
    r.need.push("price");
    return done("need");
  }
  /* Should the email ask for goodwill instead of claiming the legal guarantee? Same rule as goodwill() in claims.py. */
  function goodwill(cat, price, start, today) {
    if (!isDay(start)) return false;
    var life = lifespan(cat, price), rows = LIFESPAN[group(cat)];
    var limit = life !== null ? life + MAYBE_YEARS : rows ? rows[rows.length - 1][1] + MAYBE_YEARS : cat === "solar_panels" ? GOODWILL_AGE_PANELS : GOODWILL_AGE;
    return today > addYears(start, limit);
  }

  /* The result card: {tone (badge colour), badge, title, text, notes: [..], main: "mail"|"calc", second: "mail"|"calc"}. */
  function message(o, r, lang) {
    var nl = lang === "nl", T = function (a, b) { return nl ? a : b; }, kind = kindOf(o.cat, lang), w = r.warranty;
    var life = r.life, price = o.price > 0 ? Math.round(o.price) : 0;
    var table = life ? T("Voor een " + kind + (price && LIFESPAN[group(o.cat)].length > 1 ? " van € " + price : "") + " rekent de branche met ongeveer " + life + " jaar gebruik.",
      "For " + an(kind) + (price && LIFESPAN[group(o.cat)].length > 1 ? " of €" + price : "") + " the trade counts on about " + life + " years of use.") + " " : "";
    var names = { cat: T("wat er kapot is", "what is broken"), start: T("de aankoopdatum", "the purchase date"), price: T("de prijs die je betaalde", "the price you paid") };
    var list = r.need.map(function (k) { return names[k]; }), last = list.length > 1 ? list.pop() : "";
    var M = {
      need: ["info", T("Nog even invullen", "Almost there"), T("Vul nog in: ", "Please fill in: ") + list.join(", ") + (last ? T(" en ", " and ") + last : "") + ".",
        T("Dan zie je meteen hoe je ervoor staat. Weet je het niet meer? Kijk in je mail, je bankafschrift of het klantaccount van de winkel. De e-mail schrijven kan nu ook al.",
          "Then you see right away where you stand. Can't remember? Check your email, bank statement or your account with the shop. You can write the email now too.")],
      damage: ["no", T("Kleine kans bij de winkel", "Small chance with the shop"), T("Een claim bij de winkel ligt niet voor de hand", "A claim with the shop is unlikely to work"),
        T("Schade die je zelf hebt veroorzaakt valt meestal buiten de garantie. Kijk wel of je inboedelverzekering het dekt, en reken daarna uit of repareren loont.",
          "Damage you caused yourself is usually not covered. Do check whether your home contents insurance covers it, then work out whether a repair pays off.")],
      "private": ["info", T("Andere regels", "Different rules"), T("Bij een particulier gelden de consumentenregels niet", "Consumer rules don't apply to a private sale"),
        T("De wettelijke garantie voor consumenten geldt alleen als je bij een bedrijf koopt. Kijk of er nog fabrieksgarantie loopt: vraag de vorige eigenaar om de bon.",
          "The legal guarantee for consumers only applies when you buy from a business. Check whether the maker's warranty is still running: ask the previous owner for the receipt.")],
      house: ["maybe", T("Vraag om coulance", "Ask for goodwill"), T("Zat al in het huis: vraag om een oplossing uit coulance", "Came with the house: ask for a goodwill solution"),
        T("Een apparaat dat bij het huis hoorde valt meestal niet meer onder garantie. Vraag toch om coulance of een reparatieprijs, en kijk of er nog fabrieksgarantie loopt.",
          "A device that came with the house is usually out of warranty. Ask for goodwill or a repair price anyway, and check whether the maker's warranty is still running.")],
      year1: ["yes", T("Sterke positie", "Strong position"), T("Je staat sterk: laat de winkel het oplossen", "You are in a strong position: let the shop fix it"),
        T("Je kocht het minder dan 12 maanden geleden. De verkoper moet dan laten zien dat het jouw schuld is, niet andersom.",
          "You bought it less than 12 months ago. The seller then has to show that it is your fault, not the other way round.")],
      maker: ["yes", w && w.sure ? T("Binnen de garantie", "Under warranty") : T("Waarschijnlijk binnen de garantie", "Probably under warranty"), T("Gebruik de garantie", "Use the warranty"),
        w ? (w.sure ? T("De garantie loopt tot " + roughly(w.end, o.about, lang) + ". ", "The warranty runs until " + roughly(w.end, o.about, lang) + ". ")
          : T("De garantie is voor dit soort apparaten meestal " + dec(w.years, lang).replace(",0", "") + " jaar, dus tot ongeveer " + roughly(w.end, o.about, lang) + ". Check je papieren. ",
            "The warranty on this kind of device is usually " + dec(w.years, lang).replace(".0", "") + " years, so until about " + roughly(w.end, o.about, lang) + ". Check your papers. ")) +
          T("De verkoper blijft daarnaast zelf verantwoordelijk voor een goed product.", "The seller also stays responsible for a sound product.") : ""],
      good: ["yes", T("Goede kans", "Good chance"), T("Goede kans dat de winkel dit moet oplossen", "Good chance that the shop has to fix this"),
        table + T("Daar zit je nog binnen. Omdat je het langer dan 12 maanden hebt, moet jij wel laten zien dat het aan het apparaat ligt.",
          "You are still within that. Because you have had it for more than 12 months, you do have to show that the product is at fault.")],
      maybe: ["maybe", T("Het vragen waard", "Worth asking"), T("Vraag het, maar reken op een eigen bijdrage", "Ask, but expect to pay part of it"),
        table + T("Daar zit je net overheen. Vaak betaal je dan een deel van de kosten zelf.", "You are just past that. You will often pay part of the cost yourself.")],
      low: ["no", T("Kleine kans", "Small chance"), T("Kleine kans: kijk of repareren loont", "Small chance: see if a repair pays off"),
        table + T("Daar is dit apparaat ruim overheen. Reken uit wat goedkoper is, repareren of vervangen. Een e-mail met de vraag om coulance kan altijd nog.",
          "This one is well past that. Work out which is cheaper, repair or replace. You can still send an email asking for goodwill.")],
      unknown: ["info", T("Geen vaste termijn", "No fixed term"), T("Hier bestaat geen vaste termijn voor", "There is no fixed term for this"),
        T("De wettelijke garantie duurt zo lang als je van dit product mag verwachten, en daar is voor dit soort apparaten geen tabel van. Kijk in je papieren welke garantie erbij hoort en leg het voor aan de verkoper.",
          "The legal guarantee lasts as long as you may expect of this product, and there is no table for this kind of device. Check your papers for the warranty that came with it and put it to the seller.")]
    }, m = M[r.code], notes = [];
    if (r.code === "low" && !table) m[3] = T("Dit apparaat is ouder dan wat de branche als normale gebruiksduur ziet, wat je er ook voor betaalde. ", "This one is older than what the trade sees as normal use, whatever you paid for it. ") + m[3].replace(/^[^.]*\. /, "");
    if (r.code === "good" && !table) m[3] = T("Het apparaat is nog jonger dan wat de branche als normale gebruiksduur ziet, wat je er ook voor betaalde. ", "It is still younger than what the trade sees as normal use, whatever you paid for it. ") + m[3].replace(/^[^.]*\. /, "");
    if (o.used && o.from !== "private" && o.from !== "house" && r.code !== "damage") notes.push(T("Van een tweedehands product mag je minder verwachten dan van een nieuw product.", "You may expect less from a used product than from a new one."));
    if (o.damage === "unsure") notes.push(T("Niet zeker of het je eigen schuld is? Zeg dat dan eerlijk en vraag de verkoper om het te onderzoeken.", "Not sure whether you caused it? Say so honestly and ask the seller to examine it."));
    if (o.who === "maker") notes.push(T("Is de winkel of installateur er niet meer? Schrijf dan rechtstreeks het merk.", "Is the shop or installer gone? Then write to the maker directly."));
    else notes.push(o.from === "private" || o.from === "house"
      ? T("Toch zelf bij een winkel of installateur gekocht? Ga dan naar de verkoper, niet naar de fabrikant, en meld het binnen 2 maanden nadat je het ontdekte.",
          "Bought it from a shop or installer after all? Then go to the seller, not the maker, and report it within 2 months of finding the fault.")
      : T("Ga naar de verkoper, niet naar de fabrikant, en meld het binnen 2 maanden nadat je het ontdekte.", "Go to the seller, not the maker, and report the fault within 2 months of finding it."));
    var calc = r.code === "damage" || r.code === "low" || r.code === "private";
    return { tone: m[0], badge: m[1], title: m[2], text: m[3], notes: notes, main: calc ? "calc" : "mail", second: calc ? "mail" : "calc" };
  }

  // ------------------------------------------------------------ the email (same as claims.py on the phone)
  /* o as in outcome(), plus {model, serial, installed, who: "seller"|"maker", seller, to, fault, since, addr, made (about year)}
     -> {subject, body, tips, soft (asks for goodwill)}. tips are for the visitor, not part of the email. */
  function letter(o, today, lang) {
    var nl = lang === "nl", T = function (a, b) { return nl ? a : b; }, tips = [];
    var cat = CATS[o.cat] ? o.cat : "other", kind = kindOf(cat, lang), maker = o.who === "maker";
    var brand = o.brand || "", model = o.model || "", serial = o.serial || "", seller = o.seller || "", start = isDay(o.start) ? o.start : "";
    var made = parseInt(o.made, 10) || 0, house = o.from === "house", priv = o.from === "private";
    var what = [brand, model].filter(Boolean).join(" ") || (cat === "other" ? T("Apparaat", "Device") : kind.charAt(0).toUpperCase() + kind.slice(1));
    var both = start && isDay(o.installed) && o.installed !== start;
    var facts = [
      [T("Apparaat", "Device"), what + (brand || model ? " (" + kind + ")" : "")],
      [T("Serienummer", "Serial number"), serial],
      [both ? T("Gekocht op", "Bought on") : T("Gekocht / geïnstalleerd op", "Bought / installed on"), roughly(start, o.about, lang)],
      [T("Geïnstalleerd op", "Installed on"), both ? dayText(o.installed, lang) : ""],
      [T("Gemaakt of geplaatst rond", "Made or installed around"), start ? "" : made || ""],
      [maker ? T("Geïnstalleerd door", "Installed by") : T("Gekocht bij", "Bought from"), maker && priv ? "" : seller + (maker && seller ? T(" (bestaat niet meer)", " (no longer in business)") : "")],
      [T("Adres", "Address"), o.addr]
    ].filter(function (f) { return f[1]; }).map(function (f) { return "- " + f[0] + ": " + f[1]; });

    var prob = o.fault || T("[beschrijf wat er mis is]", "[describe what is wrong]");
    if (isDay(o.since)) prob = T("Sinds ", "Since ") + dayText(o.since, lang) + ": " + prob;
    else tips.push(T("Zet erbij sinds wanneer het speelt: daar vraagt de verkoper naar.", "Add since when it happens: the seller will ask."));
    if (!/[.!?\]]$/.test(prob)) prob += ".";

    var years = o.years > 0 ? o.years : warranty(cat, brand)[0], end = start ? addYears(start, years) : "";
    var running = end && end >= today && !(o.used && !(o.years > 0));
    var soft = false, warr;
    if (o.damage === "yes") {
      soft = true;
      warr = T("De schade is door eigen toedoen ontstaan. Ik vraag u daarom om advies over een reparatie en wat die kost.", "The damage was caused on my side, so I am asking for advice on a repair and what it would cost.");
      tips.push(T("Bel ook je inboedelverzekering: soms dekt die schade door een ongelukje.", "Call your home contents insurer too: it sometimes covers accidental damage."));
    } else if (house && !running) {
      soft = true;
      warr = T((made && !start ? "Het apparaat is van rond " + made + " en zat al in het huis toen ik het kocht" : "Het apparaat zat al in het huis toen ik het kocht") + ". De fabrieksgarantie is waarschijnlijk voorbij; ik vraag u daarom om een oplossing uit coulance, of om advies over reparatie.",
        (made && !start ? "The device is from around " + made + " and was already in the house when I bought it" : "The device was already in the house when I bought it") + ". The manufacturer's warranty is probably over, so I ask you for a goodwill solution, or advice on a repair.");
      tips.push(T("Een apparaat dat bij het huis hoorde valt meestal niet meer onder garantie. Vraag toch om coulance of een reparatieprijs, en kijk of het merk een erkende onderhoudsmonteur weet.",
        "A device that came with the house is usually out of warranty. Ask for goodwill or a repair price anyway, and ask the maker for a certified service engineer."));
    } else if (!start && made > 1950 && made + years < +today.slice(0, 4)) {
      soft = true;
      warr = T("Het apparaat is van rond " + made + ". De fabrieksgarantie is waarschijnlijk voorbij; ik vraag u daarom om een oplossing uit coulance, of om advies over reparatie.",
        "The device is from around " + made + ". The manufacturer's warranty is probably over, so I ask you for a goodwill solution, or advice on a repair.");
    } else if (!start) {
      warr = T("Ik ga ervan uit dat dit onder de garantie valt.", "I assume this is covered by the warranty.");
      tips.push(T("Vul bovenaan de aankoopdatum in, dan rekent de pagina de garantie uit.", "Fill in the purchase date at the top and the page works out the warranty."));
    } else if (running) {
      warr = maker ? T("Volgens mijn gegevens valt het apparaat nog binnen uw fabrieksgarantie (tot " + roughly(end, o.about, lang) + ").", "As far as I know the device is still under your manufacturer's warranty (until " + roughly(end, o.about, lang) + ").")
        : T("Volgens mijn gegevens valt het apparaat nog binnen de garantie (tot " + roughly(end, o.about, lang) + ").", "As far as I know the device is still under warranty (until " + roughly(end, o.about, lang) + ").");
    } else if (goodwill(cat, o.price, start, today)) {
      soft = true;
      warr = T("Ik heb het apparaat ongeveer " + Math.round(ageYears(start, today)) + " jaar. Ik begrijp dat de garantie voorbij is en vraag u daarom om een oplossing uit coulance, of om advies over reparatie.",
        "I have had the device for about " + Math.round(ageYears(start, today)) + " years. I understand that the warranty is over, so I ask you for a goodwill solution, or advice on a repair.");
      tips.push(T("Op deze leeftijd is de kans op een claim klein. Daarom vraagt deze e-mail om coulance en doet hij geen beroep op de wettelijke garantie.",
        "At this age a claim has a small chance. That is why this email asks for goodwill and does not claim the legal guarantee."));
    } else if (maker && (o.used || priv)) {
      warr = T("Ik heb het apparaat tweedehands gekocht en weet niet of uw fabrieksgarantie nog loopt.", "I bought the device second-hand and don't know whether your manufacturer's warranty is still running.");
    } else if (maker) {
      warr = T("Volgens mijn gegevens liep de fabrieksgarantie tot " + roughly(end, o.about, lang) + ". Een " + kind + " hoort echter langer mee te gaan. Ik vraag u daarom om een oplossing uit coulance.",
        "As far as I know the manufacturer's warranty ran until " + roughly(end, o.about, lang) + ". " + cap(an(kind)) + " should however last longer, so I ask you for a goodwill solution.");
      tips.push(T("Garantie verlopen en de installateur weg? Vraag het merk toch om coulance: dat lukt vaker dan je denkt, zeker als het apparaat nog jong is.",
        "Warranty over and the installer gone? Ask the maker for goodwill anyway: it works more often than you'd think, especially for a young device."));
    } else if (o.used) {
      warr = T("Ik heb het apparaat tweedehands bij u gekocht. Ook dan mag ik een product verwachten dat het gewoon doet. Ik doe daarom een beroep op de wettelijke garantie (conformiteit, artikel 7:17 BW).",
        "I bought the device from you second-hand. Even then I may expect a product that simply works, so I rely on the legal guarantee (Dutch Civil Code 7:17).");
    } else {
      warr = T("De fabrieksgarantie liep volgens mijn gegevens tot " + roughly(end, o.about, lang) + ". Een " + kind + " hoort echter langer mee te gaan dan " + ageText(start, today, o.about, lang) +
          " jaar. Ik doe daarom ook een beroep op de wettelijke garantie (conformiteit, artikel 7:17 BW): het product moet de normale levensduur halen.",
        "As far as I know the maker's warranty ran until " + roughly(end, o.about, lang) + ". " + cap(an(kind)) + " should however last longer than " + ageText(start, today, o.about, lang) +
          " years, so I also rely on the legal guarantee (Dutch Civil Code 7:17): a product must last its normal lifetime.");
      tips.push(T("Garantie verlopen? Vraag het toch: veel installateurs en merken helpen uit coulance, en de wettelijke garantie geldt zolang de normale levensduur.",
        "Warranty over? Ask anyway: many installers and brands help as a goodwill gesture, and the legal guarantee lasts as long as the normal lifetime."));
    }

    var intro = soft ? T("Ik vraag uw hulp bij het volgende apparaat:", "I would like to ask for your help with the following device:")
      : T("Ik wil graag een garantieclaim indienen voor het volgende apparaat:", "I would like to make a warranty claim for the following device:");
    if (maker) {
      intro = (priv ? T("Ik heb het apparaat van een particulier gekocht en neem daarom rechtstreeks contact met u op. ", "I bought the device from a private person, so I am contacting you directly. ")
        : house ? T("Ik weet niet wie het apparaat heeft geplaatst en neem daarom rechtstreeks contact met u op. ", "I don't know who installed the device, so I am contacting you directly. ")
        : T("De installateur" + (seller ? " (" + seller + ")" : "") + " bestaat niet meer, dus ik neem rechtstreeks contact met u op over uw fabrieksgarantie. ",
          "The installer" + (seller ? " (" + seller + ")" : "") + " is no longer in business, so I am contacting you directly about your manufacturer's warranty. ")) + intro;
    }
    var ask = soft ? T("Wilt u met mij meedenken over een oplossing, bijvoorbeeld een reparatie of een tegemoetkoming in de kosten? Laat u mij vooraf weten wat het mij kost.",
        "Could you help me find a solution, for example a repair or a contribution to the cost? Please tell me beforehand what it would cost me.")
      : maker ? T("Wilt u mij laten weten hoe ik deze garantie bij u kan claimen? Kunt u ook een erkende installateur bij mij in de buurt noemen die de reparatie of vervanging namens u kan doen? Laat u mij weten of er kosten voor mij zijn, bijvoorbeeld voor arbeid.",
        "Could you tell me how to claim this warranty with you? Could you also name a certified installer near me who can do the repair or replacement on your behalf? Please let me know if any costs are involved for me, for example labour.")
      : brand.toLowerCase().indexOf("enphase") >= 0 ? T("Enphase regelt vervanging via de installateur (een RMA-aanvraag). Wilt u een RMA aanvragen en een afspraak maken om de micro-omvormer te vervangen? Laat u mij weten of er kosten voor mij zijn.",
        "Enphase handles replacements through the installer (an RMA request). Could you request an RMA and plan a visit to replace the microinverter? Please let me know if any costs are involved for me.")
      : T("Wilt u het apparaat kosteloos repareren of vervangen? Laat u mij weten wanneer u langs kunt komen of wat u verder van mij nodig heeft.",
        "Could you repair or replace it free of charge? Please let me know when you can come by or what else you need from me.");
    var papers = house ? T(" Een foto van het typeplaatje zit in de bijlage.", " A photo of the type plate is attached.")
      : T(" Een foto van het typeplaatje en de factuur zitten in de bijlage.", " A photo of the type plate and the invoice are attached.");
    var body = [greet(o, lang), "", intro, ""].concat(facts, ["", T("Wat is er aan de hand", "What is wrong"), prob, "", T("Garantie", "Warranty"), warr + papers, "", ask, "", sign(lang)]).join("\n");
    if (maker && !o.to) tips.push(T("Het e-mailadres of contactformulier van het merk staat op hun website onder 'Contact', 'Support' of 'Garantie'. Zoek op: " + (brand || "merk") + " garantie Nederland.",
      "The maker's email or contact form is on their website under 'Contact', 'Support' or 'Warranty'. Search for: " + (brand || "brand") + " warranty Netherlands."));
    else if (!o.to) tips.push(T("Geen e-mailadres? Vaak staat het op de factuur of de website van de winkel of installateur.", "No email? It is often on the invoice or the website of the shop or installer."));
    return { subject: (soft ? T("Vraag om hulp: ", "Request for help: ") : T("Garantieclaim: ", "Warranty claim: ")) + what + (serial ? T(", serienummer ", ", serial ") + serial : ""), body: body, tips: tips, soft: soft };
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function greet(o, lang) {
    var nl = lang === "nl";
    if (o.who === "maker") return nl ? "Beste klantenservice" + (o.brand ? " van " + o.brand : "") + "," : "Dear " + (o.brand ? o.brand + " " : "") + "customer service,";
    return o.seller ? (nl ? "Beste " : "Dear ") + o.seller + "," : nl ? "Geachte heer, mevrouw," : "Dear Sir or Madam,";
  }
  function sign(lang) { return lang === "nl" ? "Met vriendelijke groet,\n\n[uw naam]\n[telefoonnummer]" : "Kind regards,\n\n[your name]\n[phone number]"; }

  // ------------------------------------------------------------ "the shop says no"
  var REPLY_DAYS = 14;   // a reasonable request, not a legal deadline
  var REPLIES = {        // key: what the shop said, [nl, en]
    years: ["“De garantie is maar 2 jaar.”", "“Warranty is only 2 years.”"],
    maker: ["“U moet bij de fabrikant zijn.”", "“Go to the maker.”"],
    costs: ["“U betaalt onderzoek, voorrijden of verzenden.”", "“You must pay for examination, call-out or shipping.”"],
    fault: ["“Het is uw eigen schuld.”", "“It's your own fault.”"],
    part: ["“U krijgt maar een deel van het geld.”", "“You only get part of the money.”"]
  };
  var ACM = "https://consument.acm.nl/garantie-reparatie-geld-terug/garantie";
  var GOV = "https://www.rijksoverheid.nl/onderwerpen/bescherming-van-consumenten/vraag-en-antwoord/welke-garanties-heb-ik-op-een-product";
  var RULES = {          // the rule behind each answer, free for everyone: [nl, en, official link, its name]
    years: ["De wettelijke garantie heeft geen vaste termijn. Het hangt af van wat je van dit product mag verwachten, gezien het soort, de prijs en het merk.",
      "The legal guarantee has no fixed term. It depends on what you may expect of this product, given its type, price and brand.", GOV, "Rijksoverheid"],
    maker: ["De verkoper moet voor een oplossing zorgen, niet de fabrikant.", "The seller has to provide the solution, not the maker.", ACM, "ACM ConsuWijzer"],
    costs: ["Onder de wettelijke garantie is repareren of vervangen gratis. Vraag waarop de winkel de kosten baseert.",
      "Under the legal guarantee, repair or replacement is free. Ask the shop what the costs are based on.", ACM, "ACM ConsuWijzer"],
    fault: ["In de eerste 12 maanden moet de verkoper laten zien dat het jouw schuld is. Daarna moet jij laten zien dat het aan het product ligt.",
      "In the first 12 months the seller has to show that it is your fault. After that, you have to show that the product is at fault.", GOV, "Rijksoverheid"],
    part: ["Eerst komt repareren of vervangen aan bod, pas daarna geld terug. Vraag hoe het bedrag is berekend.",
      "Repair or replacement comes first, and only then money back. Ask how the amount was calculated.", ACM, "ACM ConsuWijzer"]
  };
  /* The full reply (Plus): {subject, body, preview}. preview = its first two sentences, which everybody sees. */
  function reply(key, o, today, lang) {
    var nl = lang === "nl", T = function (a, b) { return nl ? a : b; }, cat = CATS[o.cat] ? o.cat : "other", kind = kindOf(cat, lang);
    var name = [o.brand, o.model].filter(Boolean).join(" "), start = isDay(o.start) && o.start <= today ? o.start : "";
    var it = T("mijn ", "my ") + kind + (name ? " (" + name + (o.serial ? T(", serienummer ", ", serial ") + o.serial : "") + ")" : "");
    var bought = start ? T((o.about ? ", gekocht in " : ", gekocht op ") + roughly(start, o.about, lang) + (o.price > 0 ? " voor € " + money(o.price, lang) : ""), (o.about ? ", bought in " : ", bought on ") + roughly(start, o.about, lang) + (o.price > 0 ? " for €" + money(o.price, lang) : "")) : "";
    var P = {
      years: T("U schrijft dat de garantie maar 2 jaar is. Dat is de garantie die u of de fabrikant geeft. Daarnaast bestaat de wettelijke garantie, en die heeft geen vaste termijn. Het gaat erom wat ik van dit product mag verwachten, gezien het soort product, de prijs en het merk.\n\nWilt u mijn klacht op basis daarvan opnieuw beoordelen?",
        "You say that the warranty is only 2 years. That is the warranty you or the maker give. Besides that there is the legal guarantee, which has no fixed term. It depends on what I may expect of this product, given its type, price and brand.\n\nCould you look at my complaint again on that basis?"),
      maker: T("U verwijst mij naar de fabrikant. Ik heb het product bij u gekocht, en de verkoper is verantwoordelijk voor een oplossing. U mag de fabrikant natuurlijk zelf inschakelen, maar ik wil het graag met u regelen.\n\nWilt u mij laten weten hoe u dit oplost?",
        "You refer me to the maker. I bought the product from you, and the seller is responsible for a solution. You are of course free to involve the maker, but I would like to arrange this with you.\n\nCould you tell me how you will solve this?"),
      costs: T("U vraagt mij te betalen voor onderzoek, voorrijden of verzenden. Onder de wettelijke garantie zijn reparatie en vervanging gratis, en daar horen deze kosten bij.\n\nWilt u mij laten weten waarop u deze kosten baseert, of ze laten vervallen?",
        "You ask me to pay for examination, call-out or shipping. Under the legal guarantee, repair and replacement are free, and that includes these costs.\n\nCould you tell me what these costs are based on, or drop them?"),
      fault: start && today < addYears(start, 1)
        ? T("U schrijft dat het defect mijn eigen schuld is. Ik heb het product nog geen 12 maanden. In die periode moet de verkoper laten zien dat het defect door mij komt.\n\nWilt u mij het onderzoek sturen waaruit dat blijkt? Anders vraag ik u het product gratis te repareren of te vervangen.",
          "You say that the fault is my own doing. I have had the product for less than 12 months. In that period the seller has to show that I caused the fault.\n\nCould you send me the findings that show this? Otherwise I ask you to repair or replace the product free of charge.")
        : T("U schrijft dat het defect mijn eigen schuld is. Ik heb het product normaal gebruikt. Wilt u mij uw bevindingen op papier sturen: wat is er onderzocht, en waaruit blijkt dat het door mij komt?\n\nIk ben bereid om een onafhankelijke reparateur om een oordeel te vragen, zodat we het samen kunnen oplossen.",
          "You say that the fault is my own doing. I have used the product normally. Could you send me your findings in writing: what was examined, and what shows that I caused it?\n\nI am willing to ask an independent repairer for an opinion, so that we can settle this together."),
      part: T("U biedt mij een deel van het aankoopbedrag aan. Wilt u mij de berekening sturen: van welke gebruiksduur gaat u uit, en waarom?\n\nIk vraag u eerst om reparatie of vervanging. Pas als dat echt niet kan, wil ik praten over geld terug.",
        "You offer me part of the purchase price. Could you send me the calculation: how many years of use do you assume, and why?\n\nI ask you for a repair or a replacement first. Only if that is really not possible would I like to talk about money back.")
    };
    if (!P[key]) return null;
    var body = [o.seller ? (nl ? "Beste " : "Dear ") + o.seller + "," : nl ? "Geachte heer, mevrouw," : "Dear Sir or Madam,", "",
      T("Dank u voor uw reactie over " + it + bought + ".", "Thank you for your reply about " + it + bought + "."), "", P[key], "",
      T("Ik vraag u vriendelijk om binnen " + REPLY_DAYS + " dagen te reageren.", "I kindly ask you to respond within " + REPLY_DAYS + " days."), "", sign(lang)].join("\n");
    return { subject: T("Reactie op uw antwoord: ", "Reply to your answer: ") + (name || kind), body: body, preview: P[key].match(/[^.!?]+[.!?]+/g).slice(0, 2).join("").trim() };
  }

  // ------------------------------------------------------------ repair or replace
  var EXTRA_YEARS = 3;     // years after a repair, unless the visitor changes it
  var SAME = 0.10;         // less than 10% apart = about the same
  function money(x, lang) {
    var s = Math.abs(x - Math.round(x)) < 0.005 ? String(Math.round(x)) : x.toFixed(2);
    s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return lang === "nl" ? s.replace(/[.,]/g, function (c) { return c === "." ? "," : "."; }) : s;
  }
  /* kWh a year from an energy label: per year, or per 100 cycles with the visitor's own cycles a year. null = can't tell. */
  function yearly(kwh, per100, cycles) {
    if (!(kwh > 0)) return null;
    if (!per100) return kwh;
    return cycles > 0 ? (kwh * cycles) / 100 : null;
  }
  /* o: {repair, extra, price, years, oldKwh, newKwh, eur} (kWh a year, EUR per kWh; null = not filled in)
     -> {need: [..]} or {repair, replace (EUR a year), power (electricity included), powerNeed (both kWh known, price missing), pick}. */
  function repairOrReplace(o) {
    var need = [], num = function (v) { return typeof v === "number" && isFinite(v); };
    if (!num(o.repair) || o.repair < 0) need.push("repair");
    if (!(o.extra > 0)) need.push("extra");
    if (!(o.price > 0)) need.push("price");
    if (!(o.years > 0)) need.push("years");
    if (need.length) return { need: need };
    var kwh = o.oldKwh > 0 && o.newKwh > 0, power = kwh && o.eur > 0;
    var a = o.repair / o.extra + (power ? o.oldKwh * o.eur : 0), b = o.price / o.years + (power ? o.newKwh * o.eur : 0);
    return { need: [], repair: a, replace: b, power: power, powerNeed: kwh && !power,
      pick: Math.abs(a - b) < SAME * Math.max(a, b) ? "same" : a < b ? "repair" : "replace" };
  }
  /* The price of a kWh out of a contract (ZTEngage.contractOf): {eur, avg (day and night averaged)}; null = dynamic or unknown. */
  function kwhPrice(c) {
    if (!c) return null;
    if (c.type === "tou" && c.high > 0 && c.low > 0) return { eur: (c.high + c.low) / 2, avg: true };
    return c.type === "fixed" && c.kwh > 0 ? { eur: c.kwh, avg: false } : null;
  }

  // ------------------------------------------------------------ links from /apparaten/ and /installateur-weg/
  var EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  /* "#cat=washer&brand=.." (or the older "?cat=..") -> the form's fields. open = go straight to the email.
     New links use #, which a browser never sends to the web server. */
  function fromLink(search, hash) {
    var q = {};
    [search, hash].forEach(function (part) {
      String(part || "").replace(/^[?#]/, "").split("&").forEach(function (kv) {
        var i = kv.indexOf("=");
        if (i > 0) try { q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, " ")).slice(0, 300); } catch (e) {}
      });
    });
    var f = { open: !!(q.cat || q.brand || q.to) };
    if (/^[0-9a-f]{8}$/.test(q.id || "")) f.id = q.id;
    if (q.cat) f.cat = CATS[q.cat] ? q.cat : "other";
    ["brand", "model", "serial"].forEach(function (k) { if (q[k]) f[k] = q[k]; });
    var bought = isDay(q.bought) ? q.bought : "", start = isDay(q.start) ? q.start : "";
    if (bought || start) f.start = bought || start;
    if (bought && start && bought !== start) f.installed = start;
    if (euro(q.price) > 0) f.price = euro(q.price);
    if (/^\d{4}$/.test(q.made || "")) f.made = q.made;
    if (q.house === "1") f.from = "house";
    if (q.to === "maker") f.who = "maker";
    var m = EMAIL.exec(q.seller || "");
    if (q.seller) f.seller = m ? q.seller.replace(m[0], "").replace(/^[\s,;<>()]+|[\s,;<>()]+$/g, "") : q.seller;
    if (m && q.to !== "maker") f.to = m[0];
    if (isDay(q.end) && f.start) f.years = Math.round(ageYears(f.start, q.end) * 2) / 2;
    else if (parseFloat(q.years) > 0) f.years = parseFloat(q.years);
    if (!(f.years > 0)) delete f.years;
    return f;
  }

  // Does the price change the expected years for this kind of device?
  function byPrice(cat) { return (LIFESPAN[group(cat)] || []).length > 1; }

  return { CHECKED: CHECKED, byPrice: byPrice, CATS: CATS, LIFESPAN: LIFESPAN, MAYBE_YEARS: MAYBE_YEARS, GOODWILL_AGE: GOODWILL_AGE, GOODWILL_AGE_PANELS: GOODWILL_AGE_PANELS,
    REPLIES: REPLIES, RULES: RULES, REPLY_DAYS: REPLY_DAYS, EXTRA_YEARS: EXTRA_YEARS, lifespan: lifespan, warranty: warranty, outcome: outcome, goodwill: goodwill,
    message: message, letter: letter, reply: reply, yearly: yearly, repairOrReplace: repairOrReplace, kwhPrice: kwhPrice, fromLink: fromLink,
    isDay: isDay, addYears: addYears, addDays: addDays, dayText: dayText, euro: euro, money: money, esc: esc };
});
