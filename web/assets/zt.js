/* ZonTijd shared page script: icons, top bar, footer (feedback + privacy) and the NL/EN switch.
   Pages mark the top bar with <header class="nav" data-page="contract|rekening|jaar|vandaag|start|setup|alles|apparaten|oppaskaart|garantie|plus|check|rapport|insights"></header>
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
    chev: '<path d="m6 9 6 6 6-6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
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

  // Brand promise (Sunil, 16 Dec 2026). In the footer on every page and in the home page body; not in the top bar since 18 Dec.
  var MOTTO_NL = "alle techniek in je huis — bewaakt, onderhouden, nooit vergeten";
  var MOTTO_EN = "everything technical in your house — monitored, maintained, never forgotten";

  var cap = function (t) { return t.charAt(0).toUpperCase() + t.slice(1); };

  // Top bar: the front door (contract check), two groups, the plans page, and the NL/EN switch.
  // The motto lives in the footer and on the home page, not in the bar (18 Dec 2026: the bar was cramped).
  // Each entry: [page id, path, NL label, EN label, NL hint, EN hint, external-arrow].
  function menu() {
    var tools = [
      ["rekening", "rekening/", "Rekeningwacht", "Bill Guard", "Betaal je genoeg per maand? En klopt je jaarafrekening?", "Do you pay enough a month? And is your yearly bill right?"],
      ["jaar", "jaar/", "Jouw energiejaar", "Your energy year", "Eén kaart: jouw huis naast huizen zoals dat van jou", "One card: your home next to homes like yours"],
      ["vandaag", "vandaag/", "Tip van vandaag", "Today's tip", "Eén kleine tip per dag, en versla je vorige maand", "One small tip a day, and beat your last month"],
      ["check", "check/", "Loont het?", "Home check", "Is een batterij, warmtepomp of isolatie het waard?", "Is a battery, heat pump or insulation worth it?"],
      ["rapport", "rapport/", "2027-rapport", "2027 report", "Wat kost 2027 jou, op je eigen meterdata?", "What 2027 costs you, on your own meter data?"],
      ["insights", "demo/", "Inzichten", "Insights", "Voorbeelddashboard met verzonnen cijfers", "Example dashboard with made-up numbers"]
    ];
    if (FREE_TIPS) tools.splice(3, 0, ["setup", "setup/", "Gratis dagtips", "Free daily tips", "Elke dag per mail: wanneer is stroom goedkoop?", "Daily by email: when is power cheap?"]);
    var now = new Date(), check = now.getFullYear() + (now.getMonth() >= 10 ? 1 : 0);   // from 1 November: next year's
    var house = [
      ["apparaten", "apparaten/", "Apparaten", "Devices", "Je huisscore, garantie en onderhoud, nooit vergeten", "Your house score, warranty and service, never forgotten"],
      ["oppaskaart", "oppaskaart/", "Oppaskaart", "House-sitter card", "Eén A4 voor wie op je huis past", "One page for whoever watches your home"],
      ["huischeck", "huischeck/", "Huischeck " + check, "House check " + check, "In 15 minuten veilig en op orde", "Safe and in order in 15 minutes"],
      ["garantie", "garantie/", "Kapot? Wat nu?", "Broken? What now?", "Claimen, repareren of vervangen?", "Claim, repair or replace?"],
      ["alles", "alles/", "Eén plek", "One place", "Zon, auto, gas en apparaten samen in beeld", "Solar, car, gas and devices in one view"]
    ];
    return [
      { page: "contract", nl: "Check je contract", en: "Check your contract", href: "contract/", hot: true },
      { nl: "Tools", en: "Tools", items: tools },
      { nl: "Je huis", en: "Your house", items: house },
      { page: "plus", nl: "Gratis of Plus", en: "Free or Plus", href: "plus/" }
    ];
  }

  function nav(page) {
    var cur = page === "setup" || page === "start" ? "setup" : page;
    var g = 0;
    var links = menu().map(function (m) {
      if (m.href) {
        return '<a class="top' + (m.hot ? " hot" : "") + '" href="' + base + m.href + '"' + (m.page === cur ? ' aria-current="page"' : "") + ">" + L(m.nl, m.en) + "</a>";
      }
      var id = "zt-menu-" + (g++), here = m.items.some(function (it) { return it[0] === cur; });
      return '<div class="grp' + (here ? " here" : "") + '"><button type="button" class="top" aria-expanded="false" aria-controls="' + id + '">' + L(m.nl, m.en) + icon("chev") + "</button>" +
        '<div class="zdrop" id="' + id + '"><b class="gh">' + L(m.nl, m.en) + "</b>" + m.items.map(function (it) {
          return '<a href="' + base + it[1] + '"' + (it[0] === cur ? ' aria-current="page"' : "") + "><span>" + L(it[2], it[3]) + "</span><small>" + L(it[4], it[5]) + "</small></a>";
        }).join("") + "</div></div>";
    }).join("");
    return '<div class="wrap"><a class="brand" href="' + base + '" aria-label="ZonTijd"><span class="logo">' + icon("sun") + "</span><b>ZonTijd</b></a>" +
      '<nav class="links" id="zt-links" aria-label="Menu">' + links + "</nav>" +
      '<div class="lang" role="group" aria-label="Taal / Language"><button type="button" data-setlang="nl">NL</button>' +
      '<button type="button" data-setlang="en">EN</button></div>' +
      '<button type="button" class="burger" aria-expanded="false" aria-controls="zt-links">' + icon("menu") + '<span class="sr">' + L("Menu", "Menu") + "</span></button></div>";
  }

  // Dropdowns: click or Enter/Space opens, Escape or a click elsewhere closes. On phones the same
  // groups show open inside the slide-down panel (CSS), so nothing needs hover.
  function wireMenu() {
    var bar = document.querySelector("header.nav");
    if (!bar) return;
    function closeAll(except) {
      bar.querySelectorAll(".grp > button[aria-expanded=true]").forEach(function (b) {
        if (b !== except) b.setAttribute("aria-expanded", "false");
      });
    }
    bar.addEventListener("click", function (e) {
      var b = e.target.closest(".grp > button");
      if (b) {
        var open = b.getAttribute("aria-expanded") !== "true";
        closeAll(b); b.setAttribute("aria-expanded", String(open)); return;
      }
      var bg = e.target.closest(".burger");
      if (bg) {
        var o = bg.getAttribute("aria-expanded") !== "true";
        bg.setAttribute("aria-expanded", String(o)); bar.classList.toggle("open", o);
      }
    });
    document.addEventListener("click", function (e) { if (!bar.contains(e.target)) closeAll(); });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var openBtn = bar.querySelector(".grp > button[aria-expanded=true]");
      closeAll();
      if (openBtn) openBtn.focus();
    });
    bar.addEventListener("focusout", function (e) {
      if (e.relatedTarget && !bar.contains(e.relatedTarget)) closeAll();
    });
  }

  function footer() {
    return '<div class="wrap"><span class="motto"><b>ZonTijd</b> · ' + L(MOTTO_NL, MOTTO_EN) + "</span>" +
      '<nav><button type="button" class="link" data-feedback>' + icon("chat") + L("Feedback sturen", "Send feedback") + "</button>" +
      '<a href="mailto:' + CONTACT + '">' + L("Contact: ", "Contact: ") + CONTACT + "</a>" +
      "<span>" + L("Stroom · Zon · Verwarming · Mobiliteit", "Electricity · Solar · Heating · Mobility") + "</span></nav>" +
      '<div class="legal"><p class="privacy" id="privacy"><b>' + L("Privacy.", "Privacy.") + "</b> " + L(
        "Geen account, geen cookies, geen advertenties. Je antwoorden en je bestand blijven in je eigen browser. Om interesse te meten telt de site anoniem bezoek, gebruik en aankopen (zonder antwoorden of persoonsgegevens). Koop je het 2027-rapport, dan ziet ZonTijd via de betaaldienst alleen je naam en e-mailadres. Meld je je aan voor de gratis dagtips, dan bewaren we je e-mailadres en je antwoorden (plaats afgerond op ongeveer 10 km) tot je stopt. Neem je Plus, dan bewaren we alleen wat je zelf instuurt (een jaaroverzicht, je ntfy-onderwerp en je laatste rekeningcheck) tot je stopt.",
        "No account, no cookies, no ads. Your answers and your file stay in your own browser. To measure interest the site counts visits, use and purchases anonymously (no answers or personal details). If you buy the 2027 report, ZonTijd only sees your name and email address, through the payment provider. If you sign up for the free daily tips, we keep your email address and answers (location rounded to about 10 km) until you stop. With Plus we keep only what you send (a year summary, your ntfy topic and your last bill check) until you stop.") +
      "</p>" + '<p class="privacy">' + L(
        "Alle bedragen zijn schattingen, geen financieel advies. ZonTijd is onafhankelijk en niet verbonden aan HomeWizard, Enphase, Zaptec of een energieleverancier; merknamen zeggen alleen waarmee het werkt.",
        "All amounts are estimates, not financial advice. ZonTijd is independent and not affiliated with HomeWizard, Enphase, Zaptec or any energy supplier; brand names only say what it works with.") +
      "</p>" + '<p class="legal-links"><a href="' + base + 'privacy/">' + L("Privacyverklaring", "Privacy statement") + "</a>" +
      '<a href="' + base + 'voorwaarden/">' + L("Voorwaarden en disclaimer", "Terms and disclaimer") + "</a></p></div></div>";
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
    if (n) n.innerHTML = nav(n.dataset.page);
    var f = document.querySelector("footer.foot");
    if (f && !f.children.length) f.innerHTML = footer();
    paintIcons();
    wireMenu();
    document.addEventListener("click", function (e) {
      var b = e.target.closest("[data-setlang]"); if (b) setLang(b.dataset.setlang);
      var fb = e.target.closest("[data-feedback]");
      if (fb) { dlg = dlg || feedbackDialog(); if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); }
    });
    setLang(LANG);
    rep.view();
    ready = true;
    // Other pages (like the sample dashboard) link here with #feedback to open the form.
    if (location.hash === "#feedback") { dlg = feedbackDialog(); if (dlg.showModal) dlg.showModal(); }
  }

  window.ZT = {
    icon: icon, paintIcons: paintIcons, rep: rep, contact: CONTACT, T: function (nl, en) { return T(nl, en); },
    lang: function () { return LANG; }, setLang: setLang,
    onLang: function (fn) { hooks.push(fn); if (ready) fn(LANG); }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
