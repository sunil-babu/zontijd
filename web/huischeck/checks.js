/* The house check (/huischeck/): the twelve things to look at, what an answer means and what the device vault suggests.
   A self-check: nobody visits. No page, network or storage in here, and today's date is always passed in, so node can
   test it. Texts are [nl, en]. Answers: ok, todo, na (not applicable) and skip (only where doing the test can be unsafe). */
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make(require("../apparaten/vault.js"));
  else root.ZTHouse = make(root.ZV);
})(typeof self !== "undefined" ? self : this, function (V) {
  "use strict";
  var CHECKED = "2026-12-25";      // the day every link below was opened and read
  var SELF = ["Zelf gecheckt door de bewoner. Geen officiële keuring.", "Checked by the resident. Not an official inspection."];
  var BUYER = ["Geen bouwkundig rapport. Vervangt niet wat een verkoper moet melden.", "Not a survey. Does not replace what a seller has to disclose."];
  var ANSWERS = { ok: ["In orde", "In order"], todo: ["Nog doen", "Still to do"], na: ["Niet van toepassing", "Not applicable"], skip: ["Overgeslagen", "Skipped"] };
  // Same advice as on the house-sitter card (../oppaskaart/sitter.js).
  var EMERGENCY = {
    gas: ["Ruik je gas? Ga naar buiten. Gebruik geen vuur en raak geen schakelaars aan. Bel pas als je buiten bent: 0800-9009 (gratis, dag en nacht), of 112 bij gevaar.",
      "Smell gas? Go outside. No flames, and don't touch any switches. Call only once you are outside: 0800-9009 (free, day and night), or 112 if there is danger."],
    co: ["Gaat je CO-melder af? Ga direct naar buiten en waarschuw de anderen. Bel buiten 112. Ga pas weer naar binnen als het veilig is verklaard.",
      "Is your CO alarm going off? Go outside straight away and warn the others. Call 112 outside. Only go back in once it has been declared safe."]
  };

  /* key, minutes, src [name, link], title, short (for lists), how, why, next (what to do when it is still open).
     warn = read this first, before the instructions appear; help = emergency steps shown with the item. */
  var LIST = [
    { key: "smoke_alarm", min: 2, src: ["Rijksoverheid", "https://www.rijksoverheid.nl/documenten/vraag-en-antwoord/gezond-en-veilig-wonen/hoeveel-rookmelders-moet-ik-in-mijn-huis-hebben"],
      title: ["Werkt er een rookmelder op elke verdieping?", "Is there a working smoke alarm on every floor?"],
      short: ["Rookmelder op elke verdieping", "Smoke alarm on every floor"],
      how: ["Loop langs elke verdieping met een woonkamer, slaapkamer of keuken. Druk op de testknop van elke melder. Hoor je hem piepen? Dan is hij in orde.",
        "Walk past every floor with a living room, bedroom or kitchen. Press the test button on each alarm. Hear it beep? Then it is in order."],
      why: ["Als je slaapt, ruik je geen rook. Een melder maakt je wakker. Hij is verplicht op deze verdiepingen.",
        "When you are asleep, you don't smell smoke. An alarm wakes you up. It is required by law on these floors."],
      next: ["Hang een rookmelder op, of vervang de batterij, en druk nog een keer op de testknop.", "Put up a smoke alarm, or replace the battery, and press the test button again."] },
    { key: "smoke_age", min: 1, src: ["Veiligheidsregio Hollands Midden", "https://www.vrhm.nl/veelgestelde-vragen-over-brandveiligheid"],
      title: ["Zijn je rookmelders jonger dan 10 jaar?", "Are your smoke alarms less than 10 years old?"],
      short: ["Rookmelders jonger dan 10 jaar", "Smoke alarms under 10 years old"],
      how: ["Draai de melder van het plafond en kijk achterop. Daar staat vaak een productiedatum of 'vervangen vóór'. Geen datum te vinden en al lang in huis? Kies 'Nog doen'.",
        "Turn the alarm off its ceiling plate and look at the back. There is often a production date or 'replace by'. No date and it has been there for ages? Choose 'Still to do'."],
      why: ["De sensor wordt met de jaren minder gevoelig. Na 10 jaar is hij aan vervanging toe, ook als hij nog piept.",
        "The sensor gets less sensitive over the years. After 10 years it is due for replacement, even if it still beeps."],
      next: ["Vervang elke melder van 10 jaar of ouder.", "Replace every alarm that is 10 years or older."] },
    { key: "rcd", min: 2, skip: true, src: ["ABB", "https://new.abb.com/low-voltage/nl/support/hafonormid/test-uw-aardlekschakelaar"],
      warn: ["Zet computers uit. Is iemand in huis afhankelijk van elektrische medische apparatuur? Sla deze test dan over en vraag je installateur.",
        "Switch computers off. Does anyone at home depend on electrical medical equipment? Then skip this test and ask your electrician."],
      title: ["Werkt de testknop van je aardlekschakelaar?", "Does the test button of your residual-current device work?"],
      short: ["Aardlekschakelaar getest", "Residual-current device tested"],
      how: ["Zoek in de meterkast de schakelaar met een testknop, meestal met een T. Druk op de knop. De schakelaar klapt om en de stroom valt uit. Zet hem daarna weer aan. Doe dit voor elke aardlekschakelaar. Schroef niets open.",
        "In the fuse box, find the switch with a test button, usually marked T. Press the button. The switch trips and the power goes off. Then switch it back on. Do this for each device. Don't unscrew anything."],
      why: ["Hij schakelt de stroom uit als er stroom weglekt, bijvoorbeeld door jou heen. De fabrikant raadt aan om hem minstens twee keer per jaar te testen. Klokken moet je daarna misschien weer gelijkzetten.",
        "It cuts the power when current leaks away, for example through you. The maker advises testing it at least twice a year. You may have to reset some clocks afterwards."],
      next: ["Klapt hij niet om, blijft hij niet aan of heb je er geen? Vraag een erkend installateur. Schroef zelf niets open.",
        "It doesn't trip, won't stay on, or you don't have one? Ask a certified electrician. Don't unscrew anything yourself."] },
    { key: "boiler", min: 1, help: ["gas", "co"], src: ["Rijksoverheid", "https://www.rijksoverheid.nl/onderwerpen/gezond-en-veilig-wonen/vraag-en-antwoord/hoe-voorkom-ik-koolmonoxidevergiftiging-in-mijn-huis"],
      title: ["Is je cv-ketel of gastoestel de laatste 2 jaar nagekeken?", "Has your boiler or gas appliance been checked in the last 2 years?"],
      short: ["Ketel of gastoestel nagekeken", "Boiler or gas appliance checked"],
      how: ["Kijk op de factuur of de sticker van de laatste beurt. Was die minder dan 2 jaar geleden, door een CO-vrij gecertificeerd bedrijf? Dan is het in orde. Dit geldt ook voor een geiser of gashaard. Maak een toestel nooit zelf open.",
        "Look at the invoice or the sticker from the last service. Was it less than 2 years ago, by a company certified for CO safety ('CO-vrij')? Then it is in order. This also goes for a gas water heater or gas fire. Never open an appliance yourself."],
      why: ["Een slecht werkend toestel kan koolmonoxide maken. Dat ruik en zie je niet. Zelf klussen aan deze toestellen is strafbaar.",
        "An appliance that burns badly can make carbon monoxide. You can't smell or see it. Working on these appliances yourself is against the law."],
      next: ["Maak een afspraak met een CO-vrij gecertificeerd bedrijf.", "Book a company certified for CO safety ('CO-vrij')."] },
    { key: "co_alarm", min: 1, help: ["co"], src: ["Rijksoverheid", "https://www.rijksoverheid.nl/onderwerpen/gezond-en-veilig-wonen/vraag-en-antwoord/hoe-voorkom-ik-koolmonoxidevergiftiging-in-mijn-huis"],
      title: ["Hangt er een CO-melder, en werkt hij?", "Is there a carbon monoxide alarm, and does it work?"],
      short: ["CO-melder werkt", "CO alarm works"],
      how: ["Druk op de testknop. Kijk ook naar de datum: hoelang hij meegaat, staat op de melder of in de handleiding. Geen gas, kachel of open haard in huis? Kies 'Niet van toepassing'.",
        "Press the test button. Check the date too: how long it lasts is on the alarm or in the manual. No gas, stove or fireplace at home? Choose 'Not applicable'."],
      why: ["Koolmonoxide ruik en zie je niet. Een rookmelder merkt het niet op.", "You can't smell or see carbon monoxide. A smoke alarm doesn't notice it."],
      next: ["Koop een CO-melder en hang hem op zoals in de handleiding staat.", "Buy a CO alarm and put it up as the manual describes."] },
    { key: "gas_hose", min: 1, help: ["gas"], src: ["Veiligheidsregio Noord- en Oost-Gelderland", "https://www.vnog.nl/sites/default/files/2023-06/brandveilig-wonen-2020-los.pdf"],
      title: ["Is de gasslang van je kookplaat nog goed?", "Is your cooker's gas hose still good?"],
      short: ["Gasslang van de kookplaat", "Cooker's gas hose"],
      how: ["Kijk in het kastje onder of naast de kookplaat. Zie je scheurtjes, of is de datum op de slang verlopen? Kies dan 'Nog doen'. Maak de slang niet los. Kook je elektrisch? Kies 'Niet van toepassing'.",
        "Look in the cupboard under or next to the hob. See cracks, or is the date on the hose past? Choose 'Still to do'. Don't disconnect the hose. Cooking on electricity? Choose 'Not applicable'."],
      why: ["Een oude slang droogt uit en kan gaan lekken. Bronnen noemen verschillende leeftijden, dus houd de datum op de slang en de handleiding aan.",
        "An old hose dries out and can start to leak. Sources give different ages, so go by the date on the hose and the maker's instructions."],
      next: ["Laat de slang vervangen door een erkend installateur.", "Have a certified installer replace the hose."] },
    { key: "main_tap", min: 1, src: ["Volkshuisvesting Arnhem", "https://volkshuisvesting.nl/media/1714/klustips.pdf"],
      title: ["Weet je de hoofdkraan van het water, en draait hij?", "Do you know the main water tap, and does it turn?"],
      short: ["Hoofdkraan water draait", "Main water tap turns"],
      how: ["Hij zit meestal bij de watermeter. Draai hem dicht en weer open. Gaat het heel zwaar? Forceer hem niet en kies 'Nog doen'.",
        "It is usually near the water meter. Turn it off and on again. Very stiff? Don't force it, and choose 'Still to do'."],
      why: ["Bij een lek telt elke minuut. Een kraan die je nooit gebruikt, kan vast gaan zitten. Draai hem daarom elk jaar een keer.",
        "With a leak, every minute counts. A tap you never use can get stuck. So turn it once a year."],
      next: ["Laat iedereen in huis zien waar hij zit. Zit hij vast? Vraag een loodgieter, of je verhuurder.", "Show everyone at home where it is. Stuck? Ask a plumber, or your landlord."] },
    { key: "ventilation", min: 2, src: ["Milieu Centraal", "https://www.milieucentraal.nl/energie-besparen/ventilatie/balansventilatie/"],
      title: ["Zijn de ventilatieroosters en filters schoon?", "Are the ventilation grilles and filters clean?"],
      short: ["Ventilatie schoon", "Ventilation clean"],
      how: ["Veeg de roosters en ventielen af met een sopje en zet ze terug in dezelfde stand. Heb je balansventilatie (WTW)? Kijk dan ook naar de filters: stofzuigen kan, en vervang ze ongeveer twee keer per jaar.",
        "Wipe the grilles and valves with soapy water and put them back in the same position. Balanced ventilation with heat recovery? Check the filters too: you can vacuum them, and replace them about twice a year."],
      why: ["Stof houdt de lucht tegen. Je huis wordt vochtiger en de ventilator gebruikt meer stroom.", "Dust blocks the air. Your home gets damper and the fan uses more power."],
      next: ["Maak de roosters schoon en vervang de filters als ze grijs zijn.", "Clean the grilles and replace the filters if they are grey."] },
    { key: "dryer", min: 1, src: ["Consumentenbond", "https://www.consumentenbond.nl/wasdroger/brandveiligheid"],
      title: ["Zijn het filter en de condensor van je droger schoon?", "Are your dryer's filter and condenser clean?"],
      short: ["Droger schoon", "Dryer clean"],
      how: ["Haal het pluis uit het filter. Kijk in de handleiding of je ook de condensor schoon moet maken en hoe. Geen droger? Kies 'Niet van toepassing'.",
        "Take the lint out of the filter. Check the manual to see if the condenser needs cleaning too, and how. No dryer? Choose 'Not applicable'."],
      why: ["Pluis brandt makkelijk en laat de droger harder werken. Leeg het filter na elke droogbeurt.", "Lint burns easily and makes the dryer work harder. Empty the filter after every load."],
      next: ["Maak het filter schoon, en de condensor zoals in de handleiding staat.", "Clean the filter, and the condenser as the manual describes."] },
    { key: "house_number", min: 1, src: ["Veiligheidsregio Noord- en Oost-Gelderland", "https://www.vnog.nl/sites/default/files/2023-06/brandveilig-wonen-2020-los.pdf"],
      title: ["Is je huisnummer goed te zien vanaf de straat?", "Is your house number easy to see from the street?"],
      short: ["Huisnummer goed te zien", "House number easy to see"],
      how: ["Loop naar de overkant, liefst in het donker. Kun je het nummer lezen vanuit een rijdende auto? Let op planten die ervoor hangen.",
        "Walk to the other side of the street, preferably in the dark. Could you read it from a moving car? Watch out for plants in front of it."],
      why: ["Een ambulance of brandweerwagen moet je huis snel kunnen vinden.", "An ambulance or fire engine has to find your home quickly."],
      next: ["Hang een groter nummer op, of zet er een lamp bij.", "Put up a larger number, or add a light."] },
    { key: "escape", min: 1, src: ["Veiligheidsregio Noord- en Oost-Gelderland", "https://www.vnog.nl/sites/default/files/2023-06/brandveilig-wonen-2020-los.pdf"],
      title: ["Is je vluchtroute vrij, en kent iedereen hem?", "Is your escape route clear, and does everyone know it?"],
      short: ["Vluchtroute vrij en bekend", "Escape route clear and known"],
      how: ["Loop van je slaapkamer naar buiten. Staan de gang en trap leeg? Weet iedereen waar de sleutel van de deur is? Spreek ook af waar je buiten op elkaar wacht.",
        "Walk from your bedroom to the outside. Are the hall and stairs empty? Does everyone know where the door key is? Agree where you will wait for each other outside, too."],
      why: ["Bij brand zie je door de rook bijna niets. Dan moet je de weg kennen en nergens over struikelen.", "In a fire you can see almost nothing through the smoke. You need to know the way and have nothing to trip over."],
      next: ["Ruim de gang en trap leeg en loop de route een keer samen.", "Clear the hall and stairs and walk the route together once."] },
    { key: "papers", min: 1, src: ["Consumentenbond", "https://www.consumentenbond.nl/juridisch-advies/garantie-reparatie/kassabon-kwijt"],
      title: ["Heb je de facturen en garanties bewaard?", "Have you kept the invoices and warranties?"],
      short: ["Facturen en garanties bewaard", "Invoices and warranties kept"],
      how: ["Denk aan de ketel, zonnepanelen en grote apparaten. Maak van elke bon of factuur een foto. Die kun je bij het apparaat bewaren in je Apparaten.",
        "Think of the boiler, solar panels and large appliances. Take a photo of every receipt or invoice. You can keep it with the device in your Devices."],
      why: ["Gaat er iets stuk, dan kun je laten zien wanneer en waar je het kocht.", "If something breaks, you can show when and where you bought it."],
      next: ["Maak foto's van de bonnen die je nog hebt en zet ze bij het apparaat.", "Take photos of the receipts you still have and add them to the device."] }
  ];
  function item(key) { return LIST.filter(function (x) { return x.key === key; })[0] || null; }
  function say(pair, lang) { return pair[lang === "en" ? 1 : 0]; }

  // ------------------------------------------------------------ the year, and this and earlier checks

  // From 1 November the check is for next year. day = {y, m, d}, as in vault.js.
  function yearOf(day) { return day.m >= 11 ? day.y + 1 : day.y; }
  function minutes(items) {
    return LIST.reduce(function (n, x) { return n + (items && items[x.key] ? 0 : x.min); }, 0);
  }
  function current(checks, year) { return (checks || []).filter(function (c) { return c.year === year; })[0] || null; }
  // The newest check from before this year's: what was open then is shown again now.
  function before(checks, year) {
    var old = (checks || []).filter(function (c) { return c.year < year; }).sort(function (a, b) { return b.year - a.year; });
    return old[0] || null;
  }
  function lastFinished(checks) {
    var done = (checks || []).filter(function (c) { return result(c.items).finished; }).sort(function (a, b) { return b.year - a.year; });
    return done[0] || null;
  }
  // The local day of a check, whose time is kept in UTC.
  function dayOf(check) {
    var d = new Date(check.at);
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  }
  // The next check is a year later: the calendar event and the Plus email.
  function nextDay(check) { return V.addYears(dayOf(check), 1); }

  /* items {key: answer} -> what it comes to. kind: "" = not finished; "todo" = something still to do; "done" = a test was
     skipped (or nothing applied); "ok" = every item in order or not applicable. */
  function result(items) {
    var r = { kind: "", finished: false, answered: 0, total: LIST.length, checked: 0, ok: [], todo: [], na: [], skip: [], open: [] };
    LIST.forEach(function (x) {
      var a = items && items[x.key];
      if (!ANSWERS[a] || !Object.prototype.hasOwnProperty.call(ANSWERS, a)) { r.open.push(x.key); return; }
      r[a].push(x.key); r.answered++;
    });
    r.checked = r.ok.length + r.todo.length;
    r.finished = !r.open.length;
    if (r.finished) r.kind = r.todo.length ? "todo" : r.skip.length || !r.ok.length ? "done" : "ok";
    return r;
  }
  function title(r, year, lang) {
    var en = lang === "en";
    if (r.kind === "ok") return en ? "All good for " + year : "Goedgekeurd " + year;
    if (r.kind === "todo") return en ? "Almost! " + r.todo.length + " to go" : "Bijna! Nog " + r.todo.length;
    return en ? "Self-check done" : "Zelfcheck gedaan";
  }

  // ------------------------------------------------------------ what the vault suggests

  /* devices from the vault -> {answer: "ok" | "todo" | "", text} or null. Only a suggestion: the visitor answers. */
  function suggest(key, devices, day, lang) {
    var en = lang === "en", list = devices || [];
    function kind(cat) { return list.filter(function (d) { return V.category(d) === cat; }); }
    function name(d) { return d.name || say(V.CATEGORIES[V.category(d)], lang); }
    function lines(rows) {      // the item is in order only when every device is
      if (!rows.length) return null;
      var worst = rows.some(function (r) { return r[0] === "todo"; }) ? "todo" : rows.every(function (r) { return r[0] === "ok"; }) ? "ok" : "";
      return { answer: worst, text: rows.map(function (r) { return r[1]; }).join(" ") };
    }
    if (key === "boiler") return lines(kind("boiler").map(function (d) {
      var t = V.tasks(d, lang).filter(function (x) { return x.task === "service"; })[0], last = t ? t.last : V.parseDay(d.last_service);
      var start = V.parseDay(d.installed), from = last || start;
      if (!from || V.iso(from) > V.iso(day)) return ["", name(d) + (en ? ": no date of the last service." : ": geen datum van de laatste beurt.")];
      return [V.iso(V.addMonths(from, 24)) >= V.iso(day) ? "ok" : "todo",
        name(d) + (last ? (en ? ": last service on " : ": laatste beurt op ") : (en ? ": installed on " : ": geplaatst op ")) + V.longDay(from, lang) + "."];
    }));
    if (key === "ventilation") return lines(kind("ventilation").map(function (d) {
      var t = V.tasks(d, lang).filter(function (x) { return x.task === "filters"; })[0];
      if (!t || !t.next) return ["", name(d) + (en ? ": no date of the last filters." : ": geen datum van de laatste filters.")];
      var late = V.iso(t.next) <= V.iso(day);
      return [late ? "todo" : "", name(d) + (late ? (en ? ": new filters were due on " : ": nieuwe filters waren nodig op ") : (en ? ": next filters on " : ": volgende filters op ")) + V.longDay(t.next, lang) + "."];
    }));
    if (key === "dryer") return lines(kind("dryer").map(function (d) { return ["", name(d) + (en ? " is in your Devices." : " staat in je Apparaten.")]; }));
    if (key === "papers" && list.length) {
      var without = list.filter(function (d) { return !(d.files || []).some(function (f) { return f.kind === "invoice" || f.kind === "warranty"; }); }), n = without.length;
      if (!n) return { answer: "ok", text: en ? "Every device has an invoice or warranty with it." : "Bij elk apparaat zit een factuur of garantiebewijs." };
      return { answer: "todo", text: en ? n + " of your " + list.length + (list.length === 1 ? " device has" : " devices have") + " no invoice or warranty yet: " + names(without) + "."
        : "Bij " + n + " van je " + list.length + (list.length === 1 ? " apparaat" : " apparaten") + " zit nog geen factuur of garantiebewijs: " + names(without) + "." };
    }
    return null;
    function names(l) { return l.slice(0, 4).map(name).join(", ") + (l.length > 4 ? (en ? " and more" : " en meer") : ""); }
  }

  return { LIST: LIST, ANSWERS: ANSWERS, EMERGENCY: EMERGENCY, SELF: SELF, BUYER: BUYER, CHECKED: CHECKED, item: item, say: say, yearOf: yearOf, minutes: minutes,
    current: current, before: before, lastFinished: lastFinished, dayOf: dayOf, nextDay: nextDay, result: result, title: title, suggest: suggest };
});
