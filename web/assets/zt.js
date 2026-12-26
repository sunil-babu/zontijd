/* ZonTijd shared page script: icons, the top (Terug, Hulp), the menu, the footer, the NL/EN switch,
   and the three steps every tool has: Vraag, Invullen, Antwoord (ZT.tool, ZT.answer, ZT.fail, ZT.wait).
   Pages mark the top with <header class="nav" data-page="home|contract|rekening|..."></header>
   and the footer with <footer class="foot"></footer>. ZT.onLang(fn) runs fn(lang) on every switch. */
(function () {
  "use strict";
  // Feedback lands in the owner's ntfy app (a separate topic from the daily messages).
  var FEEDBACK_TOPIC = "zontijd-feedback-7f3k9q2m";
  // Report test (see interest.py): anonymous counts to a public ntfy topic, once per browser per kind.
  // Counts carry p=10 (the €9.99 report price). ?test on any URL = never count this browser.
  var INTEREST_TOPIC = "zontijd-interest-3b385324";
  // Visitor stats: a GoatCounter site code, filled in at deploy from the GOATCOUNTER repo variable (pages.yml).
  // Empty = no stats. GoatCounter counts page views without cookies and without storing IP addresses.
  var STATS = "__GOATCOUNTER__";
  // Free daily tips by email (self sign-up on /setup/): "on" once the site knows the ZonTijd Worker (pages.yml, MAIL_API).
  var FREE_TIPS = "__FREE_TIPS__" === "on";
  var CONTACT = "hallo@zontijd.nl";   // public contact address (questions, refunds)
  // PLACEHOLDER, to be filled in by the owner: the trade name exactly as registered at KVK and the 8-digit KVK number.
  // Fill in both, or nothing shows. They appear in the footer of every page and under "Wie verkoopt" on /voorwaarden/
  // (tests/test_business.py). Never put a home address here: this repository is public.
  var BUSINESS = { name: "", kvk: "" };

  var P = {
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    ext: '<path d="M7 17 17 7M8 7h9v9"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    bell: '<path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10.3 20a1.9 1.9 0 0 0 3.4 0"/>',
    cloudsun: '<path d="M8 3.5v1.2M3.7 5.2l.9.9M2 9.5h1.2M12.3 5.2l-.9.9"/><path d="M5.6 11.7A3.5 3.5 0 0 1 11.5 8"/><path d="M17 20H8.5a3.5 3.5 0 1 1 .9-6.9A5 5 0 0 1 19 14.5 2.75 2.75 0 0 1 17 20z"/>',
    washer: '<rect x="4" y="3" width="16" height="18" rx="2.5"/><circle cx="12" cy="13" r="4.5"/><path d="M7.5 6.5h.01M10 6.5h.01"/><path d="M10 14.2c1-.9 2.9-.9 4 0"/>',
    dryer: '<path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5M3 12h16a2.5 2.5 0 1 1-2.5 2.5M3 16h8a2 2 0 1 1-2 2"/>',
    dish: '<path d="M4 3v7a2 2 0 0 0 4 0V3M6 3v18M14 3v18M14 3c3 0 4 2.5 4 6s-1 4-4 4"/>',
    car: '<path d="M5 16H3.5a1 1 0 0 1-1-1v-3.2a2 2 0 0 1 .6-1.4L6 7.5A3 3 0 0 1 8.1 6.6h6.3a3 3 0 0 1 2.3 1.1L19 10.5l2 .7a1.5 1.5 0 0 1 1 1.4V15a1 1 0 0 1-1 1h-1.5"/><circle cx="7.5" cy="16.5" r="2"/><circle cx="16.5" cy="16.5" r="2"/><path d="M9.5 16.5h5"/>',
    flame: '<path d="M12 21a6 6 0 0 0 6-6c0-3.5-2.5-5.5-3.5-8-1 1.5-1.5 2.5-3 3-.5-2-1-4-3-6.5C8 7 6 10 6 15a6 6 0 0 0 6 6z"/><path d="M12 21a2.5 2.5 0 0 1-2.5-2.5c0-1.6 1.2-2.4 2.5-4 1.3 1.6 2.5 2.4 2.5 4A2.5 2.5 0 0 1 12 21z"/>',
    phone: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6M9 9h1"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.2 7.5 9.5 4.3-1.3 7.5-5 7.5-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
    copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>',
    home: '<path d="M3.5 10.5 12 3.5l8.5 7V19a1.5 1.5 0 0 1-1.5 1.5h-4v-6h-6v6H5A1.5 1.5 0 0 1 3.5 19z"/>',
    battery: '<rect x="2.5" y="7" width="16" height="10" rx="2"/><path d="M21.5 10.5v3M10.5 9.5 8.5 12h4l-2 2.5"/>',
    trend: '<path d="m3 7 6.5 6.5 4-4L21 17"/><path d="M15 17h6v-6"/>',
    trenddown: '<path d="m3 8 5 5 3-3 5 5"/><path d="M12 15h4v-4"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    chat: '<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.1A8 8 0 1 1 20 12z"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    euro: '<path d="M17.5 6.5A7 7 0 1 0 17.5 17.5"/><path d="M4 10.5h9M4 13.5h9"/>',
    bolt: '<path d="M13 2.5 4.5 13.5H12l-1 8 8.5-11H12z"/>',
    plug: '<path d="M9 2.5v5M15 2.5v5M6 7.5h12v4a6 6 0 0 1-12 0zM12 17.5v4"/>',
    star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    chevl: '<path d="m15 5-7 7 7 7"/>',
    chevr: '<path d="m9 5 7 7-7 7"/>',
    chev: '<path d="m6 9 6 6 6-6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    camera: '<path d="M4 7.5h3.2L9 5h6l1.8 2.5H20a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5V9A1.5 1.5 0 0 1 4 7.500z"/><circle cx="12" cy="13" r="3.5"/>',
    pencil: '<path d="M4 20l1-4.5L16.500 4a1.8 1.8 0 0 1 2.5 0l1 1a1.8 1.8 0 0 1 0 2.5L8.500 19z"/><path d="M14.5 6l3.5 3.5"/>',
    receipt: '<path d="M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21z"/><path d="M9 8h6M9 12h6"/>',
    list: '<path d="M4 6h9M4 12h9M4 18h9"/><path d="m16.500 6.500 1.5 1.5 3-3M16.500 16.500l1.5 1.5 3-3"/>',
    calcheck: '<rect x="4" y="5" width="16" height="16" rx="2.5"/><path d="M4 10h16M8.500 3v4M15.500 3v4"/><path d="m9 15 2 2 4-4"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3.5 17.5l3 3 5.8-5.8a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'
  };
  function icon(name, cls) {
    return '<svg class="ico' + (cls ? " " + cls : "") + '" viewBox="0 0 24 24" aria-hidden="true">' + (P[name] || "") + "</svg>";
  }
  function paintIcons(root) {
    (root || document).querySelectorAll("i[data-i]").forEach(function (el) {
      el.outerHTML = icon(el.dataset.i, el.className);
    });
  }

  var h = document.documentElement, base = h.dataset.base || "../";
  var LANG = (navigator.language || "nl").toLowerCase().indexOf("nl") === 0 ? "nl" : "en";
  try { LANG = localStorage.getItem("zt-lang") || LANG; } catch (e) {}
  var q = location.search.match(/[?&]lang=(nl|en)/); if (q) LANG = q[1];
  var hooks = [];
  var T = function (nl, en) { return LANG === "en" ? en : nl; };
  var L = function (nl, en) { return '<span data-l="nl">' + nl + '</span><span data-l="en">' + en + "</span>"; };

  var esc = function (x) { return String(x).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };

  // Every page: [subject, path, NL link text, EN link text]. The subject gives the colour, the lit menu item
  // and the list at the end of the page. A page that is not in one of the four subjects is on /alles/ and Hulp.
  var PAGES = {
    contract: ["energy", "contract/", "Betaal ik te veel voor energie?", "Am I paying too much for energy?"],
    rekening: ["energy", "rekening/", "Klopt mijn maandbedrag of jaarafrekening?", "Is my monthly amount or yearly bill right?"],
    check: ["energy", "check/", "Loont een batterij, warmtepomp of isolatie?", "Is a battery, heat pump or insulation worth it?"],
    jaar: ["energy", "jaar/", "Mijn huis naast huizen zoals dat van mij", "My home next to homes like mine"],
    vandaag: ["energy", "vandaag/", "Tip van vandaag", "Today’s tip"],
    setup: ["energy", "setup/", "Elke dag een mail met de goedkope uren", "A daily email with the cheap hours"],
    rapport: ["energy", "rapport/", "Wat kost 2027 mij precies?", "What will 2027 cost me exactly?"],
    garantie: ["broken", "garantie/", "Er is iets kapot. Wat nu?", "Something is broken. What now?"],
    installateur: ["broken", "installateur-weg/", "Installateur failliet of gestopt?", "Installer bankrupt or stopped?"],
    apparaten: ["house", "apparaten/", "Mijn apparaten, garantie en onderhoud", "My devices, warranties and service"],
    huischeck: ["house", "huischeck/", "Huischeck", "House check"],
    oppaskaart: ["house", "oppaskaart/", "Kaart voor de oppas", "Card for the house-sitter"],
    huispaspoort: ["house", "huispaspoort/", "Papieren voor de verkoop", "Papers for the sale"],
    straatdeal: ["house", "straatdeal/"],   // no link text yet: Straatdeal is switched off, see setup_straatdeal.sh
    makelaars: ["house", "makelaars/"],   // no link text: for estate agents, so only in the list of all pages in the footer
    insights: ["energy", "demo/"], home: ["start", ""], start: ["start", "start/"], alles: ["start", "alles/"], over: ["start", "over/"], plus: ["start", "plus/"]
  };
  var TITLES = { energy: ["Meer over energie", "More about energy"], broken: ["Meer hulp bij kapot", "More help with broken things"], house: ["Meer over je huis", "More about your house"] };
  var HELP = ["contract", "rekening", "garantie", "apparaten", "check"];   // these have their own part on the help page
  var subject = function (page) { return (PAGES[page] || ["start"])[0]; };

  // The menu: four items with the same names on phones (bottom bar) and computers (top).
  function menu() {
    return [["start", "", "Start", "Start", "home"], ["energy", "contract/", "Energie", "Energy", "bolt"],
      ["broken", "garantie/", "Kapot?", "Broken?", "washer"], ["house", "apparaten/", "Mijn huis", "My house", "list"]];
  }
  function menuLinks(page, icons) {
    var s = subject(page);
    return menu().map(function (m) {
      var here = m[0] === "start" ? page === "home" : m[0] === s, exact = here && (PAGES[page] || [])[1] === m[1];
      return '<a href="' + (base + m[1] || "./") + '"' + (exact ? ' aria-current="page"' : "") + (here ? ' class="here"' : "") + ">" + (icons ? icon(m[4]) : "") + L(m[2], m[3]) + "</a>";
    }).join("");
  }
  // NL | EN, at the top of every page. The look is 34px high, the part you can tap 48px.
  function langSwitch() {
    return '<span class="lang" role="group" aria-label="Taal / Language">' + [["nl", "Nederlands"], ["en", "English"]].map(function (l) {
      return '<button type="button" data-setlang="' + l[0] + '" lang="' + l[0] + '" aria-pressed="' + (LANG === l[0]) + '" aria-label="' + l[0].toUpperCase() + ", " + l[1] + '"><span>' + l[0].toUpperCase() + "</span></button>";
    }).join("") + "</span>";
  }
  // The sun that is a clock. Same drawing as favicon.svg.
  var LOGO = '<svg class="logo" viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="9" fill="#13213a"/><circle cx="18" cy="18" r="7.6" fill="#ffd257"/>' +
    '<path d="M18 4.9v2.9M18 28.2v2.9M4.9 18h2.9M28.2 18h2.9M8.7 8.7l2 2M25.3 25.3l2 2M8.7 27.3l2-2M25.3 10.7l2-2" fill="none" stroke="#ffd257" stroke-width="2.3" stroke-linecap="round"/>' +
    '<path d="M18 13.4V18l3 2.6" fill="none" stroke="#13213a" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function nav(page) {
    var home = page === "home", help = base + "start/" + (HELP.indexOf(page) >= 0 ? "#" + page : "");
    return '<div class="wrap">' + (home ? "" : '<button type="button" class="back" data-back>' + icon("chevl") + L("Terug", "Back") + "</button>") +
      '<a class="brand' + (home ? "" : " sub") + '" href="' + (base || "./") + '" aria-label="ZonTijd, start">' + LOGO + '<b>ZonTijd</b></a>' +
      '<nav class="links" aria-label="Menu">' + menuLinks(page) + '<a class="end" href="' + help + '">' + L("Hulp", "Help") + '</a><a href="' + base + 'plus/"' + (page === "plus" ? ' aria-current="page"' : "") + ">Plus</a></nav>" +
      '<a class="help" href="' + help + '">' + L("Hulp", "Help") + "</a>" + langSwitch() + "</div>";
  }

  // The other tools of the same subject, as a list with lines at the end of the page.
  function moreList(page) {
    var s = subject(page);
    if (!TITLES[s]) return "";
    return '<section class="more"><h2>' + L(TITLES[s][0], TITLES[s][1]) + '</h2><ul class="rows">' + Object.keys(PAGES).filter(function (k) {
      return PAGES[k][0] === s && PAGES[k][2] && k !== page && (k !== "setup" || FREE_TIPS);
    }).map(function (k) { return '<li><a href="' + base + PAGES[k][1] + '">' + L(PAGES[k][2], PAGES[k][3]) + icon("chevr") + "</a></li>"; }).join("") + "</ul></section>";
  }

  // Every public page with a short name, folded away in the footer: [NL title, EN title, [[path, NL, EN], ...]].
  // A new page goes in here too (tests/test_easy.py). Not in it: /live/ (password) and /cadeau/kaart/ (printing codes).
  var ALL = [
    ["Energie", "Energy", [["contract/", "Contractcheck", "Contract check"], ["rekening/", "Rekeningwacht", "Bill Guard"],
      ["check/", "Loont het?", "Is it worth it?"], ["rapport/", "2027-rapport", "2027 report"], ["jaar/", "Jouw energiejaar", "Your energy year"],
      ["vandaag/", "Tip van vandaag", "Today’s tip"], ["setup/", "Dagelijkse mail", "Daily email"], ["tips/", "Mail wijzigen of stoppen", "Change or stop the email"],
      ["demo/", "Voorbeeld-dashboard", "Example dashboard"]]],
    ["Kapot?", "Broken?", [["garantie/", "Hulp als iets kapot is", "Help with repairs"], ["installateur-weg/", "Installateur gestopt", "Installer stopped"]]],
    ["Mijn huis", "My house", [["apparaten/", "Mijn apparaten", "My devices"], ["huischeck/", "Huischeck", "House check"], ["oppaskaart/", "Oppaskaart", "House-sitter card"],
      ["huispaspoort/", "Huispaspoort", "House passport"], ["makelaars/", "Voor makelaars", "For estate agents"]]],
    ["Plus", "Plus", [["plus/", "Gratis of Plus", "Free or Plus"], ["plus/mijn/", "Mijn Plus", "My Plus"], ["plus/meter/", "Plus Live", "Plus Live"],
      ["plus/live/", "Plus Live instellen", "Set up Plus Live"], ["cadeau/", "Cadeaucode invullen", "Use a gift code"]]],
    ["ZonTijd", "ZonTijd", [["", "Start", "Start"], ["alles/", "Alles wat ZonTijd kan", "Everything ZonTijd can do"], ["start/", "Hulp", "Help"], ["over/", "Over ZonTijd", "About ZonTijd"],
      ["privacy/", "Privacyverklaring", "Privacy statement"], ["voorwaarden/", "Voorwaarden", "Terms"]]]
  ];
  function allPages() {
    return '<details class="all-pages"><summary>' + L("Alle pagina’s", "All pages") + icon("chev") + "</summary><div>" + ALL.map(function (g) {
      return "<section><h2>" + L(g[0], g[1]) + "</h2><ul>" + g[2].map(function (p) {
        return '<li><a href="' + (base + p[0] || "./") + '">' + L(p[1], p[2]) + "</a></li>";
      }).join("") + "</ul></section>";
    }).join("") + "</div></details>";
  }

  function business() {
    return BUSINESS.name && BUSINESS.kvk ? BUSINESS.name + " · " + L("KVK-nummer", "KVK (Chamber of Commerce) number") + " " + BUSINESS.kvk : "";
  }

  function footer() {
    return '<div class="wrap"><p>' + L("Alle bedragen zijn schattingen, geen financieel advies. ZonTijd is onafhankelijk.", "All amounts are estimates, not financial advice. ZonTijd is independent.") + "</p>" + (business() ? "<p>" + business() + "</p>" : "") +
      '<nav aria-label="' + T("Onderaan", "Footer") + '"><a class="ph" href="' + base + 'plus/">' + L("Gratis of Plus", "Free or Plus") + '</a>' +
      '<a href="' + base + 'over/">' + L("Over ZonTijd", "About ZonTijd") + "</a>" +
      '<button type="button" data-feedback>' + L("Feedback sturen", "Send feedback") + "</button>" +
      '<a href="mailto:' + CONTACT + '">Contact</a>' +
      '<a href="' + base + 'privacy/">' + L("Privacyverklaring", "Privacy statement") + "</a>" +
      '<a href="' + base + 'voorwaarden/">' + L("Voorwaarden en disclaimer", "Terms and disclaimer") + "</a></nav>" + allPages() + "</div>";
  }

  // ------------------------------------------------------------ one screen over the page: failure and waiting
  // Texts are [nl, en] pairs, so the language switch works while the screen is open.
  var LL = function (t) { return L(t[0], t[1]); };
  var scr = null;
  function closeScreen(quiet) {
    if (!scr) return;
    var s = scr; scr = null;
    clearTimeout(s.timer);
    s.el.remove(); document.querySelector("main").classList.remove("scr"); document.body.classList.remove("scr");
    if (!quiet && s.closed) s.closed();
  }
  function screen(html, closed) {
    closeScreen(true);
    var m = document.querySelector("main"), el = document.createElement("section");
    el.className = "screen"; el.innerHTML = html;
    m.appendChild(el); m.classList.add("scr"); document.body.classList.add("scr");
    scr = { el: el, closed: closed };
    paintIcons(el); scrollTo(0, 0);
    var t = el.querySelector("h2"); t.tabIndex = -1; t.focus({ preventScroll: true });
    return scr;
  }

  // The same screen for everything that goes wrong: what happened, what to try, and another way.
  var FAILS = {
    photo: { title: ["We kunnen deze foto niet lezen", "We can’t read this photo"], text: ["Dat ligt niet aan jou.", "That’s not your fault."],
      tips: [["Leg de rekening plat neer, met veel licht", "Put the bill down flat, with plenty of light"], ["Zet alle hoeken op de foto", "Get all corners in the photo"], ["Of gebruik de pdf uit je mail", "Or use the PDF from your email"]], go: ["Nieuwe foto kiezen", "Choose a new photo"] },
    receipt: { title: ["We kunnen deze foto niet lezen", "We can’t read this photo"], text: ["Dat ligt niet aan jou.", "That’s not your fault."],
      tips: [["Leg de bon plat neer, met veel licht", "Put the receipt down flat, with plenty of light"], ["Zet alle hoeken op de foto", "Get all corners in the photo"], ["Of gebruik de pdf uit je mail", "Or use the PDF from your email"]], go: ["Nieuwe foto kiezen", "Choose a new photo"] },
    notbill: { title: ["Dit lijkt geen jaarafrekening", "This doesn’t look like a yearly bill"],
      tips: [["Kijk in de app of op de site van je leverancier, bij Facturen", "Look in your supplier’s app or site, under Facturen (invoices)"]], go: ["Ander bestand kiezen", "Choose another file"] },
    file: { title: ["We kunnen dit bestand niet gebruiken", "We can’t use this file"],
      tips: [["Kies een csv-bestand met een regel per uur of per kwartier", "Choose a CSV file with a line per hour or per 15 minutes"]], go: ["Ander bestand kiezen", "Choose another file"] },
    big: { title: ["Dit bestand is te groot", "This file is too large"],
      tips: [["Kies een bestand tot 30 MB, of maak een foto", "Choose a file up to 30 MB, or take a photo"]], go: ["Ander bestand kiezen", "Choose another file"] },
    offline: { title: ["Je hebt nu geen internet", "You have no internet now"],
      tips: [["Zet wifi of mobiel internet aan", "Switch on Wi-Fi or mobile data"]], go: ["Opnieuw proberen", "Try again"] },
    server: { title: ["Dit onderdeel werkt nu even niet", "This part isn’t working right now"],
      tips: [["Probeer het over een paar minuten opnieuw", "Try again in a few minutes"]], go: ["Opnieuw proberen", "Try again"] },
    storage: { title: ["Je browser bewaart hier niets", "Your browser doesn’t store anything here"],
      tips: [["Open de pagina in een gewoon venster, niet in privé", "Open the page in a normal window, not a private one"]], go: ["Toch verdergaan", "Continue anyway"] }
  };
  // o: {text: [nl, en] what exactly is wrong, go: fn, or file: id of a file input, other: [[nl, en], fn or href], safe: true if the answers are still there}
  function failHtml(kind, o) {
    var f = FAILS[kind], text = [o.text || f.text || ["", ""], o.safe ? ["Er is niets kwijt.", "Nothing is lost."] : ["", ""]];
    var lead = [(text[0][0] + " " + text[1][0]).trim(), (text[0][1] + " " + text[1][1]).trim()];
    return '<div class="top"><h2>' + LL(f.title) + "</h2>" + (lead[0] ? '<p class="lead">' + LL(lead) + "</p>" : "") + "</div>" +
      '<div class="body"><h3>' + L("Probeer dit", "Try this") + '</h3><ul class="need">' + f.tips.map(function (t) { return "<li>" + icon("check") + LL(t) + "</li>"; }).join("") + "</ul>" +
      '<div class="go">' + (o.file ? '<label class="btn primary" for="' + o.file + '" role="button" tabindex="0">' + icon("camera") + LL(f.go) + "</label>" : '<button type="button" class="btn primary" data-fail="go">' + LL(f.go) + "</button>") +
      (o.other ? (typeof o.other[1] === "string" ? '<a class="btn ghost" href="' + o.other[1] + '">' + LL(o.other[0]) + "</a>" : '<button type="button" class="btn ghost" data-fail="other">' + LL(o.other[0]) + "</button>") : "") + "</div>" +
      "<h3>" + L("Lukt het niet?", "Not working?") + "</h3><p class=\"muted\">" + L("Mail ons op " + CONTACT + ". Stuur je rekening niet mee.", "Email us at " + CONTACT + ". Don’t send your bill.") + "</p></div>";
  }
  function fail(kind, o) {
    o = o || {};
    if (kind !== "storage" && navigator.onLine === false) kind = "offline";
    var s = screen(failHtml(kind, o), o.closed);
    s.el.addEventListener("click", function (e) {
      var b = e.target.closest("[data-fail]"); if (!b) return;
      closeScreen(true); (b.dataset.fail === "go" ? o.go || function () {} : o.other[1])();
    });
  }
  // Waiting: say what is happening; after 10 seconds offer another way. The caller checks .live before it uses the result.
  function wait(title, other) {
    var s = screen('<div class="top"><h2>' + LL(title) + '</h2></div><div class="body" aria-live="polite"><div class="progress"><i></i></div><p class="muted" data-w></p>' +
      '<div data-slow hidden><p style="margin:18px 0">' + L("Dit duurt langer dan normaal. Je kunt ook zelf invullen.", "This takes longer than usual. You can also fill it in yourself.") + '</p><div class="go"><button type="button" class="btn ghost" data-other>' + L("Zelf invullen", "Fill it in myself") + "</button></div></div></div>", function () { w.live = false; });
    var w = { live: true,
      set: function (part, text) { if (!w.live) return; s.el.querySelector("i").style.width = Math.max(6, Math.min(100, part * 100)) + "%"; if (text) s.el.querySelector("[data-w]").textContent = text; },
      end: function () { var was = w.live; w.live = false; if (was) closeScreen(true); return was; } };
    s.timer = setTimeout(function () { if (w.live && other) s.el.querySelector("[data-slow]").hidden = false; }, 10000);
    s.el.querySelector("[data-other]").addEventListener("click", function () { w.end(); other(); });
    return w;
  }

  // ------------------------------------------------------------ what a visitor is filling in (zt-draft)
  // {page: {t: when, s: step, q: question, f: {field id: value}}}, in this browser only, gone after 30 days.
  var DRAFT = "zt-draft", store = (function () { try { localStorage.setItem("zt-try", "1"); localStorage.removeItem("zt-try"); return true; } catch (e) { return false; } })();
  function drafts() {
    var d = {};
    try { d = JSON.parse(localStorage.getItem(DRAFT) || "{}") || {}; } catch (e) {}
    Object.keys(d).forEach(function (k) { if (!d[k] || !(Date.now() - d[k].t < 30 * 86400000)) delete d[k]; });
    return d;
  }
  function putDraft(name, v) {
    var d = drafts();
    if (v) d[name] = v; else delete d[name];
    try { if (Object.keys(d).length) localStorage.setItem(DRAFT, JSON.stringify(d)); else localStorage.removeItem(DRAFT); } catch (e) {}
  }

  // ------------------------------------------------------------ large choices for a <select data-big> or a <span data-yesno="checkbox id">
  function bigChoices(root) {
    root.querySelectorAll("select[data-big]").forEach(function (sel) {
      if (sel._big) return;
      var box = document.createElement("div"); box.className = "choices"; box.setAttribute("role", "radiogroup");
      var h2 = sel.closest(".q") && sel.closest(".q").querySelector("h2"); if (h2) box.setAttribute("aria-label", h2.textContent.trim());
      sel._big = box; sel.classList.add("sr"); sel.tabIndex = -1; sel.setAttribute("aria-hidden", "true");
      sel.parentNode.insertBefore(box, sel);
      var paint = function () {
        box.innerHTML = Array.prototype.filter.call(sel.options, function (o) { return !o.hidden && (o.value || o.dataset.nl); }).map(function (o) {
          var two = o.dataset.nl ? LL([esc(o.dataset.nl), esc(o.dataset.en)]) : esc(o.textContent), sm = o.dataset.snl ? "<small>" + LL([esc(o.dataset.snl), esc(o.dataset.sen)]) + "</small>" : "";
          return '<label class="choice"><input type="radio" name="big-' + sel.id + '" value="' + esc(o.value) + '"><span>' + two + sm + "</span></label>";
        }).join("");
        sel._sync();
      };
      sel._sync = function () { box.querySelectorAll("input").forEach(function (r) { r.checked = r.value === sel.value && (sel.dataset.picked === "1" || (sel.value !== "" && sel.value !== sel.dataset.std)); }); };
      sel._paint = paint; paint();
      box.addEventListener("change", function (e) { e.stopPropagation(); sel.value = e.target.value; sel.dataset.picked = "1"; sel.dispatchEvent(new Event("change", { bubbles: true })); });
    });
    root.querySelectorAll("[data-yesno]").forEach(function (box) {
      if (box._sync) return;
      var c = document.getElementById(box.dataset.yesno), n = "yn-" + box.dataset.yesno;
      box.className = "choices"; box.setAttribute("role", "radiogroup");
      box.innerHTML = [["1", "Ja", "Yes"], ["0", "Nee", "No"]].map(function (x) { return '<label class="choice"><input type="radio" name="' + n + '" value="' + x[0] + '"><span>' + L(x[1], x[2]) + "</span></label>"; }).join("");
      box._sync = function () { box.querySelectorAll("input").forEach(function (r) { r.checked = (c.checked && r.value === "1") || (!c.checked && c.dataset.picked === "1" && r.value === "0"); }); };
      box._sync();
      box.addEventListener("change", function (e) { e.stopPropagation(); c.checked = e.target.value === "1"; c.dataset.picked = "1"; c.dispatchEvent(new Event("change", { bubbles: true })); });
    });
  }
  function syncChoices(root) { root.querySelectorAll("select[data-big],[data-yesno]").forEach(function (x) { if (x._sync) x._sync(); }); }

  // ------------------------------------------------------------ the three steps
  var stepBacks = [];
  var STEPS = [["Vraag", "Question"], ["Invullen", "Fill in"], ["Antwoord", "Answer"]];
  function progressBar(n) {
    return '<ol class="steps">' + STEPS.map(function (s, i) { return "<li" + (i < n ? ' class="on"' : "") + (i === n - 1 ? ' aria-current="step"' : "") + ">" + LL(s) + "</li>"; }).join("") + "</ol>";
  }
  /* The answer, in the same order everywhere: title, amount or reason, "Wat doe je nu?" in three steps, one dark button,
     the folded parts (first "Hoe rekenen we dit?"), fill in again, one line with the condition.
     o: {title, amount, unit, text, steps: [[bold, text]], button: html, folds: [[title, html, id]], again: html instead of the usual button, cond} (texts already in the right language) */
  function answer(o) {
    return '<div class="top">' + progressBar(3) + '<div class="pillrow" data-ex hidden><span class="ex">' + L("Voorbeeld: familie De Vries", "Example: the De Vries family") + '</span><button type="button" class="linkbtn" data-own>' + L("Nu met mijn gegevens", "Now with my details") + "</button></div>" +
      '<h2 class="ans" tabindex="-1">' + o.title + "</h2>" + (o.amount ? '<p class="amount">' + (o.pre ? "<span>" + o.pre + "</span>" : "") + "<b>" + o.amount + "</b><span>" + (o.unit || "") + "</span></p>" : "") + (o.text ? '<p class="lead">' + o.text + "</p>" : "") + "</div>" +
      '<div class="body"><h3>' + L("Wat doe je nu?", "What do you do now?") + '</h3><ol class="do">' + o.steps.map(function (s) { return "<li><b>" + s[0] + "</b>" + (s[1] ? "<span>" + s[1] + "</span>" : "") + "</li>"; }).join("") + "</ol>" +
      (o.button ? '<div class="go">' + o.button + "</div>" : "") +
      (o.folds || []).filter(Boolean).map(function (f) { return '<details class="fold"' + (f[2] ? ' id="' + f[2] + '"' : "") + "><summary>" + f[0] + "</summary><div>" + f[1] + "</div></details>"; }).join("") +
      (o.again || '<button type="button" class="rowbtn" data-again>' + L("Opnieuw invullen", "Fill in again") + icon("arrow") + "</button>") +
      '<p class="cond">' + o.cond + "</p></div>";
  }

  /* The one look for everything that is Plus: a lock, one line, the price and one button. The free answer always
     stands above it, in full; nothing is blurred. o: {line: [nl, en], from: "contract" (which page, for ?van=),
     to: "#apparaten" (optional address on the Plus page), note: [nl, en] (optional), ghost: true when the screen has its own dark button} */
  function lock(o) {
    if (window.ZTLaunch) Promise.resolve().then(ZTLaunch.paint);   // the launch price, once the lock is on the page
    return '<div class="lockcard"><p class="ll">' + icon("lock") + "<b>" + LL(o.line) + "</b></p>" +
      '<p class="lp"><b data-yp="price">€29</b> ' + L("voor een heel jaar. Stopt vanzelf.", "for a whole year. Stops by itself.") + '<small data-yp="next" hidden></small></p>' +
      (o.note ? '<p class="ln">' + LL(o.note) + "</p>" : "") +
      '<a class="btn ' + (o.ghost ? "ghost" : "primary") + '" href="' + base + "plus/" + (o.from ? "?van=" + o.from : "") + (o.to || "#plans") + '">' + L("Bekijk Plus", "See Plus") + "</a>" +
      '<a class="textlink" href="' + base + 'plus/mijn/">' + L("Heb je al Plus? Open Mijn Plus", "Already have Plus? Open My Plus") + "</a></div>";
  }

  /* o.base() (optional): the step a visit starts on, 1 or 3. Mijn huis opens on its list when there is one.
     o: {name, prefix, skip(q), check(q) -> error text or "", unknown(q), after(q), changed(), done(again), sample(), clear(all)}
     The page holds <section class="step" id="…1|2|3">; step 2 holds one <div class="q" data-q="…"> per question. */
  function tool(o) {
    var pre = o.prefix || "s", sec = [1, 2, 3].map(function (n) { return document.getElementById(pre + n); }), form = sec[1];
    var home = function () { return o.base ? o.base() : 1; };
    var at = { s: 1, q: "" }, ex = false, depth = 0, warned = false, key = "zt" + pre;
    var qs = Array.prototype.slice.call(form.querySelectorAll(".q"));
    var fields = function () { 
      var all = Array.prototype.slice.call(form.querySelectorAll("input[id],select[id],textarea[id]"));
      if (o.also) all = all.concat(Array.prototype.slice.call(document.querySelectorAll(o.also)));   // boxes outside step 2 that must survive a refresh too
      return all.filter(function (x) { return x.type !== "file" && x.dataset.auto !== "1" && !x.hasAttribute("data-nodraft"); });
    };
    var open = function () { return qs.filter(function (x) { return !(o.skip && o.skip(x.dataset.q)); }); };
    var cur = function () { return qs.filter(function (x) { return x.dataset.q === at.q; })[0]; };
    var one = document.createElement("div");
    one.className = "qnav";
    one.innerHTML = '<p class="fielderr" role="alert" hidden></p><button type="submit" class="btn primary" data-next>' + L("Verder", "Next") + '</button><button type="button" class="linkbtn" data-dunno>' + L("Weet ik niet", "I don’t know") + '</button><p class="hint">' +
      L("Je kunt altijd terug. Wat je invulde, blijft staan.", "You can always go back. What you filled in stays.") + "</p>";
    (form.querySelector("form") || form).appendChild(one);
    qs.forEach(function (x) { x.querySelector(".top").insertAdjacentHTML("afterbegin", progressBar(2)); });
    if (sec[0] && !sec[0].querySelector(".steps")) sec[0].querySelector(".top").insertAdjacentHTML("afterbegin", progressBar(1));
    bigChoices(form);
    var errBox = one.querySelector(".fielderr");
    function say(t) { errBox.hidden = !t; errBox.textContent = t || ""; if (t) errBox.scrollIntoView({ block: "center" }); }
    function keep() {
      if (ex) return;
      var f = {}, any = false;
      fields().forEach(function (x) { var v = x.type === "checkbox" ? (x.checked ? 1 : x.dataset.picked ? 0 : "") : x.value; if (v !== "" && (v !== x.dataset.std || x.dataset.picked)) { f[x.id] = v; if (x.type !== "hidden") any = true; } });
      putDraft(o.name, any ? { t: Date.now(), s: at.s, q: at.q, f: f } : null);
    }
    function restore(d) {
      if (o.prepare) o.prepare(d.f);
      fields().forEach(function (x) { if (!(x.id in d.f)) return; if (x.type === "checkbox") { x.checked = !!d.f[x.id]; x.dataset.picked = "1"; } else { x.value = d.f[x.id]; delete x.dataset.auto; if (x._big) x.dataset.picked = "1"; } });
      if (o.changed) o.changed();
      syncChoices(form);
    }
    function paint(first) {
      sec.forEach(function (x, i) { if (x) x.hidden = i !== at.s - 1; });
      if (active()) document.body.dataset.step = at.s;
      if (at.s === 2) {
        var c = cur(); if (!c || open().indexOf(c) < 0) { c = open()[0]; at.q = c.dataset.q; }
        qs.forEach(function (x) { x.hidden = x !== c; });
        one.querySelector("[data-dunno]").hidden = c.hasAttribute("data-nodunno");
        if (o.open) o.open(at.q);   // a page can fill in the question just before it is shown
        syncChoices(form); say("");
      }
      sec[2].querySelectorAll("[data-ex]").forEach(function (x) { x.hidden = !ex; });
      if (first) return;
      var t = sec[at.s - 1], title = at.s === 2 ? cur().querySelector("h2") : t.querySelector("h1,h2");
      scrollTo(0, 0);
      if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
    }
    function show(s, q, how) {
      closeScreen(true);
      at = { s: s, q: q || (s === 2 ? open()[0].dataset.q : "") };
      paint();
      var st = {}; st[key] = { s: at.s, q: at.q, ex: ex };
      if (how !== "stay") { depth++; history.pushState(st, ""); } else history.replaceState(st, "");
      if (!ex && s !== 1) keep();
    }
    function finish() { closeScreen(true); o.done(); }
    function next() {
      var c = cur(), msg = o.check ? o.check(at.q) : "", big = c.querySelector("select[data-big]");
      if (!msg && big && !big.closest("[hidden]") && !big._big.querySelector(":checked")) msg = T("Kies eerst een antwoord. Weet je het niet? Kies dan “Weet ik niet”.", "Pick an answer first. Not sure? Pick “I don’t know”.");
      if (msg) { say(msg); return; }
      var list = open(), i = list.indexOf(c);
      if (o.next) o.next(at.q);
      list = open(); i = list.indexOf(c);
      go(i < list.length - 1 ? list[i + 1].dataset.q : "done");
    }
    // o.after(q) can send the visitor somewhere else than the next question: a question id, or "done".
    function go(to) { to = (o.after && o.after(at.q)) || to; if (to === "done") finish(); else show(2, to); }
    (form.querySelector("form") || form).addEventListener("submit", function (e) { e.preventDefault(); e.stopImmediatePropagation(); next(); }, true);
    if (form.tagName !== "FORM" && !form.querySelector("form")) one.querySelector("[data-next]").addEventListener("click", next);
    one.querySelector("[data-dunno]").addEventListener("click", function () {
      var c = cur(), w = c.querySelector(".where");
      if (w && w.hidden) { w.hidden = false; w.scrollIntoView({ block: "center", behavior: "smooth" }); return; }   // first show where to find it
      if (c.hasAttribute("data-must")) return;
      c.querySelectorAll("input[id],textarea[id]").forEach(function (x) { if (x.type === "checkbox") { x.checked = false; } else if (x.type !== "file") x.value = x.dataset.std || ""; });
      if (o.unknown) o.unknown(at.q);
      if (o.changed) o.changed();
      keep();
      var list = open(), i = list.indexOf(c);
      go(i < list.length - 1 ? list[i + 1].dataset.q : "done");
    });
    form.addEventListener("input", function () { say(""); keep(); });
    if (o.also) document.addEventListener("input", function (e) { if (e.target.matches(o.also)) keep(); });
    form.addEventListener("change", function (e) { if (e.target.type === "checkbox" && e.isTrusted) e.target.dataset.picked = "1"; if (o.changed) o.changed(); syncChoices(form); keep(); });
    function begin() {
      if (!store && !warned) { warned = true; fail("storage", { go: function () { show(2); }, other: [["Hulp", "Help"], base + "start/"] }); return; }
      show(2);
    }
    document.addEventListener("click", function (e) {
      var b = e.target.closest("[data-hand],[data-sample],[data-own],[data-again],[data-resume]"); if (!b) return;
      if (!sec[at.s - 1].contains(b)) return;
      if (b.hasAttribute("data-hand")) begin();
      else if (b.hasAttribute("data-sample")) api.sample();
      else if (b.hasAttribute("data-own")) { ex = false; o.clear(); back2own(); show(home()); }
      else if (b.hasAttribute("data-again")) { if (ex) { ex = false; o.clear(); back2own(); show(1); } else { putDraft(o.name, null); o.clear(true); if (o.changed) o.changed(); syncChoices(form); show(1); } }
      else { var d = drafts()[o.name]; show(2, d && d.q); }
    });
    var was = null;   // what was typed before the example, so the example never loses it
    function back2own() { if (was) restore(was); was = null; if (o.changed) o.changed(); syncChoices(form); resume(); }
    function resume() {
      var d = drafts()[o.name], r = sec[0] && sec[0].querySelector("[data-resume]");
      if (r) r.hidden = !(d && Object.keys(d.f).length);
    }
    window.addEventListener("popstate", function (e) {
      var st = e.state && e.state[key];
      if (scr) { closeScreen(); }
      if (!st) { if (!location.hash || at.s !== 1) { if (depth) { if (ex) { ex = false; o.clear(); back2own(); } at = { s: home(), q: "" }; resume(); paint(); } } depth = 0; return; }
      depth = Math.max(0, depth - 1);
      if (st.ex !== ex) { if (st.ex) { api.sample(true); return; } ex = false; o.clear(); back2own(); }
      at = { s: st.s, q: st.q };
      if (at.s === 3 && !(o.base || sec[2].innerHTML.trim())) at.s = 1;
      if (at.s === 1) resume();
      paint();
    });
    // A page can hold two tools (the Rekeningwacht); only the one that is not hidden listens to Terug.
    var active = function () { return !sec[0].parentElement.closest("[hidden]"); };
    stepBacks.push(function () {
      if (!active()) return false;
      if (scr) { closeScreen(); if (!document.querySelector("main .step:not([hidden])")) paint(); return true; }
      if (at.s === home() || at.s === 1 && !depth) { if (ex && depth) { history.back(); return true; } return false; }
      if (depth) { history.back(); return true; }
      if (at.s === 2) { var l = open(), i = l.indexOf(cur()); if (i > 0) show(2, l[i - 1].dataset.q, "stay"); else { resume(); show(1, "", "stay"); } }
      else show(ex ? home() : 2, ex ? "" : open().slice(-1)[0].dataset.q, "stay");
      return true;
    });
    var api = {
      at: function () { return at; }, show: show, begin: begin, next: next, say: say, keep: keep,
      isSample: function () { return ex; },
      answer: function () { show(3); },
      sample: function (stay) {
        if (!ex) { was = drafts()[o.name] || { f: {} }; }
        ex = true; o.sample(); if (stay) { at = { s: 3, q: "" }; paint(); }
      },
      own: function () { if (ex) { ex = false; o.clear(); back2own(); } },
      sync: function () { syncChoices(form); }, paint: function () { paint(true); },
      // Done with adding: forget what was typed and go back to where the visit started.
      home: function () {
        putDraft(o.name, null); resume();
        if (depth) history.go(-depth); else { at = { s: home(), q: "" }; history.replaceState(null, ""); paint(); }
      },
      // After the page has loaded what it needs: back to where the visitor was (refresh), or step 1.
      start: function () {
        var d = drafts()[o.name], st = history.state && history.state[key];
        if (d) restore(d);
        resume();
        if (st && st.ex) { api.sample(); return; }
        if (st && st.s === 2) { at = { s: 2, q: st.q }; paint(true); return; }
        if (st && st.s === 3) { at = { s: 3, q: "" }; o.done(true); return; }
        at = { s: st && st.s === 1 ? 1 : home(), q: "" };
        paint(true);
      }
    };
    // done(true) comes from a refresh: the answer is shown again without a new step in the browser history.
    api.answer = function (again) { show(3, "", again ? "stay" : ""); };
    paint(true);
    return api;
  }

  // Terug: the previous question, the previous page of this site, or Start.
  function goBack() {
    if (stepBacks.some(function (f) { return f(); })) return;
    if (scr) { closeScreen(); return; }
    var from = document.referrer && document.referrer.indexOf(location.origin + "/") === 0;
    if (from && history.length > 1) history.back(); else location.assign(base);
  }
  // Old addresses such as #faq or #jaar still open the right part, also when it is folded now.
  function openHash() {
    var id = decodeURIComponent(location.hash.slice(1)), el = /^[\w-]+$/.test(id) && document.getElementById(id);
    if (!el) return;
    if (el.tagName === "DETAILS") el.open = true;
    for (var p = el.parentElement; p; p = p.parentElement) if (p.tagName === "DETAILS") p.open = true;
    if (!el.closest("[hidden]")) el.scrollIntoView();
  }

  function feedbackDialog() {
    var d = document.createElement("dialog");
    d.className = "fb";
    d.innerHTML = '<form method="dialog"><button class="x" value="cancel" aria-label="Close">' + icon("x") + "</button>" +
      "<h3>" + L("Feedback sturen", "Send feedback") + "</h3>" +
      '<p class="hint">' + L("Wat kan beter, wat mis je, wat klopt niet? Dit komt direct bij de maker van ZonTijd aan.", "What could be better, what is missing, what looks wrong? This goes straight to the maker of ZonTijd.") + "</p>" +
      '<p class="hint">' + L("Let op: dit gaat via de openbare meldingendienst ntfy.sh. Zet er geen e-mailadres, telefoonnummer of adres in. Wil je antwoord, mail dan naar ", "Note: this goes through the public notification service ntfy.sh. Don't include an email address, phone number or address. Want a reply? Email ") +
        '<a href="mailto:' + CONTACT + '">' + CONTACT + "</a>.</p>" +
      '<label class="f">' + L("Je bericht", "Your message") + '<textarea class="in" name="msg" required maxlength="2000"></textarea></label>' +
      '<label class="f">' + L("Je naam (optioneel)", "Your name (optional)") + '<input class="in" name="who" maxlength="60" autocomplete="given-name"></label>' +
      '<p class="hint" data-fbstate></p>' +
      '<div class="row"><button class="btn ghost sm" value="cancel" formnovalidate>' + L("Annuleren", "Cancel") + "</button>" +
      '<button class="btn primary sm" value="send">' + L("Versturen", "Send") + icon("arrow") + "</button></div></form>";
    document.body.appendChild(d);
    var form = d.querySelector("form"), state = d.querySelector("[data-fbstate]");
    form.addEventListener("submit", function (ev) {
      if (ev.submitter && ev.submitter.value !== "send") return;
      ev.preventDefault();
      var msg = form.msg.value.trim(); if (!msg) return;
      var who = form.who.value.trim();
      var btn = ev.submitter; btn.disabled = true; state.textContent = T("Versturen…", "Sending…");
      fetch("https://ntfy.sh/", {
        method: "POST",
        body: JSON.stringify({ topic: FEEDBACK_TOPIC, title: "ZonTijd feedback" + (who ? " from " + who : ""),
          message: msg + "\n\n(" + location.pathname + ", " + LANG + ")", tags: ["speech_balloon"] })
      }).then(function (r) {
        if (!r.ok) throw new Error(r.status);
        state.textContent = T("Bedankt! Je bericht is verstuurd.", "Thank you! Your message was sent.");
        form.msg.value = "";
        setTimeout(function () { d.close(); state.textContent = ""; }, 1600);
      }).catch(function () {
        state.textContent = T("Dat lukte niet. Probeer het later nog eens.", "That didn't work. Please try again later.");
      }).then(function () { btn.disabled = false; });
    });
    return d;
  }

  function setLang(l) {
    LANG = l; h.classList.remove("nl", "en"); h.classList.add(l); h.lang = l;
    document.querySelectorAll("[data-setlang]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.setlang === l)); });
    document.querySelectorAll("option[data-nl]").forEach(function (o) { o.textContent = o.dataset[l]; });
    document.querySelectorAll("[data-ph-nl]").forEach(function (o) { o.placeholder = o.dataset["ph" + (l === "en" ? "En" : "Nl")]; });
    document.querySelectorAll("[data-title-nl]").forEach(function (o) { document.title = o.dataset["title" + (l === "en" ? "En" : "Nl")]; });
    try { localStorage.setItem("zt-lang", l); } catch (e) {}
    hooks.forEach(function (f) { f(l); });
  }

  var rep = (function () {
    var st = {};
    try { st = JSON.parse(localStorage.getItem("zt-rep") || "{}"); } catch (e) {}
    if (/[?&]test\b/.test(location.search)) st.off = true;
    // Visitors who ask not to be tracked (Do Not Track or Global Privacy Control) are never counted.
    var quiet = navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true;
    st.p = "10";   // the 2027 report: one price, €9.99, for everyone (the €12/€19 test ended 10 Dec 2026)
    st.sent = st.sent || {};
    function keep() { try { localStorage.setItem("zt-rep", JSON.stringify(st)); } catch (e) {} }
    keep();
    return {
      price: function () { return st.p; },
      setPrice: function (p) { st.p = p; keep(); },   // when only one price can be bought
      sent: function (kind) { return !!st.sent[kind]; },
      testing: function () { return !!st.off; },
      // One page view to GoatCounter (path, referrer, title, screen width); same opt-outs as the counts.
      view: function () {
        var code = /^[a-z0-9-]{2,50}$/.test(STATS) ? STATS : "";
        if (!code || st.off || quiet || location.hostname === "localhost") return;
        var q = { p: location.pathname, r: document.referrer, t: document.title, s: [screen.width, screen.height, window.devicePixelRatio || 1].join(","), rnd: String(Math.random()).slice(2, 10) };
        var url = "https://" + code + ".goatcounter.com/count?" + Object.keys(q).map(function (k) { return k + "=" + encodeURIComponent(q[k]); }).join("&");
        try { new Image().src = url; } catch (e) {}
      },
      count: function (kind) {
        if (st.sent[kind]) return;
        st.sent[kind] = 1; keep();
        if (st.off || quiet) return;
        fetch("https://ntfy.sh/", { method: "POST", keepalive: true,
          body: JSON.stringify({ topic: INTEREST_TOPIC, message: kind + " p=" + st.p }) }).catch(function () {});
      }
    };
  })();

  var dlg = null, ready = false;
  function init() {
    var n = document.querySelector("header.nav[data-page]");
    var page = n && n.dataset.page, mn = document.querySelector("main");
    if (n) {
      n.innerHTML = nav(page);
      document.body.dataset.topic = subject(page);
      var bar = document.createElement("nav"); bar.className = "bar"; bar.setAttribute("aria-label", "Menu");
      bar.innerHTML = menuLinks(page, true); document.body.appendChild(bar);
      if (mn && !mn.hasAttribute("data-nomore")) mn.insertAdjacentHTML("beforeend", moreList(page));
    }
    var f = document.querySelector("footer.foot");
    if (f && !f.children.length) f.innerHTML = footer();
    if (business()) document.querySelectorAll("[data-business]").forEach(function (p) { p.innerHTML = business(); p.hidden = false; });
    paintIcons();
    drafts();
    document.addEventListener("click", function (e) {
      if (e.target.closest("[data-back]")) goBack();
      var op = e.target.closest("[data-open]"), fold = op && document.getElementById(op.dataset.open); if (fold && fold.tagName === "DETAILS") { fold.open = true; fold.scrollIntoView({ block: "start", behavior: "smooth" }); }
      var tab = e.target.closest('a[href^="#"]'); if (tab && tab.getAttribute("href") === location.hash) openHash();
      var b = e.target.closest("[data-setlang]"); if (b) setLang(b.dataset.setlang);
      var fb = e.target.closest("[data-feedback]");
      if (fb) { dlg = dlg || feedbackDialog(); if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); }
    });
    setLang(LANG);
    rep.view();
    ready = true;
    openHash(); window.addEventListener("hashchange", openHash);
    // Other pages (like the sample dashboard) link here with #feedback to open the form.
    if (location.hash === "#feedback") { dlg = feedbackDialog(); if (dlg.showModal) dlg.showModal(); }
  }

  window.ZT = {
    icon: icon, paintIcons: paintIcons, rep: rep, tool: tool, answer: answer, lock: lock, fail: fail, wait: wait, big: bigChoices, openHash: openHash, progressBar: progressBar, base: base, contact: CONTACT, T: function (nl, en) { return T(nl, en); },
    lang: function () { return LANG; }, setLang: setLang,
    onLang: function (fn) { hooks.push(fn); if (ready) fn(LANG); }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
