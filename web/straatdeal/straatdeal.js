/* Straatdeal: neighbours who share one contractor. Vraag → Invullen → Antwoord, then joining by email.
   Everything that counts is on the server (plus_worker.js, "Straatdeal"): this page never makes up or adds up a number.
   What comes from the server or a visitor goes through esc() before it is put on the page. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var esc = function (x) { return String(x == null ? "" : x).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var NAMES = { panel: ["Zonnepanelen schoonmaken", "Solar panel cleaning"], goot: ["Dakgoten schoonmaken", "Gutter cleaning"],
    raam: ["Ramen wassen", "Window cleaning"], combi: ["Zonnepanelen en dakgoten schoonmaken", "Solar panel and gutter cleaning"] };
  var DEALS = [], CODE = (location.search.match(/[?&]d=([0-9a-zA-Z]{6})(?:&|$)/) || [])[1] || "", SHARED = null, FOUND = null, SENT = "", ME = null, KEY = STREET_KEY, FORM = null, tool = null;

  function call(path, method, body, key) { return ZTPlus.call("/api/street/" + path, method, body, key || "-"); }
  function name(d) { return T.apply(null, NAMES[d.service] || [d.service, d.service]); }
  function euro(c) { return "€" + (ZT.lang() === "en" ? "" : "\u00a0") + (c % 100 ? (c / 100).toFixed(2) : String(c / 100)).replace(".", T(",", ".")); }
  function day(x) { return new Date(x + "T12:00:00Z").toLocaleDateString(ZT.lang() === "en" ? "en-GB" : "nl-NL", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); }
  function homes(n) { return n === 1 ? T("1 huis", "1 home") : n + T(" huizen", " homes"); }
  function tier(n) { return n >= 6 ? "p6" : n >= 3 ? "p3" : "p1"; }
  function join(n) { return n === 1 ? T("1 huis doet mee", "1 home has joined") : T(n + " huizen doen mee", n + " homes have joined"); }

  // Six homes in a row; a home that joined has colour and lit windows.
  function street(n) {
    var W = ["#ffd3c7", "#cfe4f7", "#c5ebe2", "#fff0bf", "#ffd3c7", "#cfe4f7"], h = "";
    for (var i = 0; i < 6; i++) {
      var on = i < n, x = 6 + i * 61, w = on ? "#ffd257" : "#fff";
      h += '<g stroke="#13213a" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"><path d="M' + (x + 5) + ' 44h46v60h-46z" fill="' + (on ? W[i] : "#fff") + '"/><path d="M' + x + " 45 " + (x + 28) + ' 11l28 34z" fill="' + (on ? "#13213a" : "#fff") + '"/>' +
        '<path d="M' + (x + 11) + " 56h13v13h-13zM" + (x + 31) + ' 56h13v13h-13z" fill="' + w + '"/><path d="M' + (x + 21) + ' 104V85a7 7 0 0 1 14 0v19z" fill="' + (on ? "#0b7068" : "#fff") + '"/></g>';
    }
    return '<svg class="street" viewBox="0 0 376 106" aria-hidden="true">' + h + '<path d="M0 104.7h376" stroke="#13213a" stroke-width="2.6"/></svg>';
  }
  function tiers(d, n) {
    return '<ul class="tiers">' + [["p1", T("1 of 2 huizen", "1 or 2 homes")], ["p3", T("vanaf 3", "from 3")], ["p6", T("vanaf 6", "from 6")]].map(function (t) {
      return "<li" + (t[0] === tier(n) ? ' class="on" aria-current="true"' : "") + "><b>" + euro(d[t[0]]) + "</b>" + t[1] + "</li>"; }).join("") + '</ul><p class="hint" style="margin-bottom:20px">' + T("Prijs per huis, met btw.", "Price per home, incl. VAT.") + "</p>";
  }
  function facts(d) {
    var row = function (a, b) { return "<div><dt>" + a + "</dt><dd>" + b + "</dd></div>"; };
    return '<dl class="facts">' + row(T("Dit krijg je", "What you get"), esc(T(d.what_nl, d.what_en))) + row(T("Dit zit er niet bij", "Not included"), esc(T(d.not_nl, d.not_en))) +
      row(T("Wie doet het werk", "Who does the work"), esc(d.contractor) + "<br>" + esc(d.contact) + "<br>KVK " + esc(d.kvk)) +
      row(T("Hij komt vanaf", "He comes from"), homes(d.min_homes)) + row(T("Prijzen gelden tot en met", "Prices valid until"), day(d.valid_until)) + "</dl>";
  }
  // Who does what. The text about money follows from the agreement with this contractor.
  function role(d) {
    return '<p class="who">' + T("ZonTijd brengt buren en vakman bij elkaar. Wij doen het werk niet. Je maakt de afspraak met " + esc(d.contractor) + " en betaalt hem ook zelf. ", "ZonTijd brings neighbours and contractor together. We don’t do the work. You make the agreement with " + esc(d.contractor) + " and pay him yourself. ") +
      (d.paid ? T("De vakman betaalt ons een vast bedrag per huis als het werk klaar is. Jij betaalt daar niets extra voor. ", "The contractor pays us a fixed amount per home when the work is done. You pay nothing extra for that. ") : T("ZonTijd krijgt hier geen geld voor. ", "ZonTijd gets no money for this. ")) +
      T("Wij kiezen de vakman zelf. ", "We choose the contractor ourselves. ") +
      (d.checked ? T("We zagen zijn KVK-inschrijving en verzekering op " + day(d.checked) + ".", "We saw his KVK registration and insurance on " + day(d.checked) + ".") : T("We hebben zijn papieren nog niet gezien.", "We haven’t seen his papers yet.")) + "</p>";
  }

  // Every message says what to do next.
  function text(e) {
    return ({
      bad_postcode: T("Vul je postcode in, bijvoorbeeld 1234 AB.", "Fill in your postcode, for example 1234 AB."),
      bad_number: T("Vul je huisnummer in, bijvoorbeeld 12 of 12A.", "Fill in your house number, for example 12 or 12A."),
      bad_name: T("Vul je naam in.", "Fill in your name."),
      bad_email: T("Vul een geldig e-mailadres in, bijvoorbeeld naam@voorbeeld.nl.", "Fill in a valid email address, for example name@example.com."),
      bad_phone: T("Dit telefoonnummer klopt niet. Je mag het ook leeg laten.", "This phone number isn’t right. You can also leave it empty."),
      consent: T("Zet een vinkje bij de voorwaarden om mee te doen.", "Tick the box for the terms to join."),
      slow_down: T("Dat waren veel pogingen. Wacht een uur en probeer het opnieuw.", "That was a lot of attempts. Wait an hour and try again."),
      mail_failed: T("We konden je geen mail sturen. Kijk of je adres klopt en probeer het opnieuw.", "We couldn’t send you an email. Check your address and try again."),
      deal_closed: T("Deze Straatdeal is gestopt. Kijk op de eerste pagina wat er nog wel kan.", "This street deal has stopped. See on the first page what is still possible."),
      too_late: T("Er is net iets veranderd. Kijk nog een keer naar de datum en de prijs.", "Something has just changed. Look at the date and the price again.")
    })[e] || T("Er ging iets mis. Probeer het zo nog een keer, of mail " + ZT.contact + ".", "Something went wrong. Try again in a moment, or email " + ZT.contact + ".");
  }

  // ------------------------------------------------------------ the three steps
  function deal() { return SHARED ? SHARED.deal : DEALS.filter(function (d) { return d.id === $("deal").value; })[0] || DEALS[0]; }
  function first() {
    var list = SHARED ? [SHARED.deal] : DEALS, n = SHARED && SHARED.homes || 0;
    $("pic").innerHTML = street(n);
    if (n) $("lead").innerHTML = "<b>" + join(n) + T(" in deze straat.", " in this street.") + "</b> " + T("Hoe meer huizen, hoe lager de prijs.", "The more homes, the lower the price.");
    $("offers").innerHTML = list.map(function (d) { return "<li>" + ZT.icon("check") + "<span><b>" + name(d) + "</b><br>" + esc(T(d.what_nl, d.what_en)) + ". " + T("Vanaf ", "From ") + euro(d.p6) + T(" per huis.", " per home.") + "</span></li>"; }).join("");
  }
  function options() {
    var was = $("deal").value;
    $("deal").innerHTML = '<option value=""></option>' + DEALS.map(function (d) {
      return '<option value="' + esc(d.id) + '" data-nl="' + esc(NAMES[d.service][0]) + '" data-en="' + esc(NAMES[d.service][1]) + '" data-snl="' + esc(d.what_nl) + '" data-sen="' + esc(d.what_en) + '">' + esc(name(d)) + "</option>"; }).join("");
    $("deal").value = was;
    if ($("deal")._paint) $("deal")._paint();
  }
  function start() {
    options();
    tool = ZT.tool({
      name: "straatdeal",
      skip: function (q) { return q === "dienst" && (!!SHARED || DEALS.length < 2); },
      check: function (q) {
        if (q !== "adres") return "";
        if (!/^\s*[1-9]\d{3}\s*[a-z]{2}\s*$/i.test($("postcode").value)) return text("bad_postcode");
        return /^\s*[1-9]\d{0,4}[\s-]*[a-z0-9]{0,4}\s*$/i.test($("nr").value) ? "" : text("bad_number");
      },
      done: look,
      sample: function () {},
      clear: function () { $("form").reset(); $("deal").value = ""; delete $("deal").dataset.picked; FOUND = null; SENT = ""; FORM = null; $("res").innerHTML = ""; }
    });
    first();
    tool.start();
  }
  function look(again) {
    var d = deal(), w = ZT.wait(["We kijken in je straat", "Looking at your street"]);
    call("find", "POST", SHARED ? { group: CODE, postcode: $("postcode").value } : { deal: d.id, postcode: $("postcode").value }).then(function (r) {
      if (!w.end()) return;
      if (!r.ok && r.body.error !== "not_here") {
        if (r.body.error === "bad_postcode") { tool.show(2, "adres", "stay"); tool.say(text("bad_postcode")); return; }
        if (r.body.error === "deal_closed") { SHARED = null; }
        ZT.fail(r.status ? "server" : "offline", { text: r.body.error ? [text(r.body.error), text(r.body.error)] : null, go: function () { look(again); }, safe: true });
        return;
      }
      FOUND = r.ok ? r.body : { none: true, deal: d };
      SENT = ""; answer(); tool.answer(again === true);
    });
  }
  function answer() {
    if (!FOUND) return;
    var d = FOUND.deal, n = FOUND.homes || 0, h = '<div class="top">' + ZT.progressBar(3), next = n < 3 ? 3 : n < 6 ? 6 : 0;
    if (FOUND.none) {
      h += "<h2>" + T("In jouw straat kan het nog niet", "Not in your street yet") + '</h2><p class="lead">' + T("Deze vakman komt niet bij jouw postcode.", "This contractor doesn’t come to your postcode.") + '</p></div><div class="body"><p>' +
        T("Je kunt het wel zelf regelen. Bij Mijn apparaten staat een berichtje voor je buren klaar.", "You can arrange it yourself. There is a message for your neighbours ready under My devices.") +
        '</p><div class="go" style="margin-top:20px"><a class="btn primary" href="../apparaten/">' + T("Naar Mijn apparaten", "To My devices") + "</a></div>" + again() + "</div>";
    } else {
      var why = { far: T("De link die je kreeg, is voor een andere buurt. Je kunt wel met je eigen straat beginnen. ", "The link you got is for another part of town. You can start with your own street. "),
        dated: T("De groep van die link heeft al een datum. Je kunt wel een nieuwe groep beginnen. ", "The group of that link has a date already. You can start a new group. "), set: 1, done: 1, closed: 1 }[FOUND.state];
      if (why === 1) why = T("De groep van die link is gesloten. Je kunt wel een nieuwe groep beginnen. ", "The group of that link is closed. You can start a new group. ");
      h += "<h2>" + (n ? join(n) : T("Jij kunt de eerste zijn", "You can be the first")) + '</h2><p class="lead">' + (why && !n ? why : "") +
        (next ? T("Nog " + homes(next - n) + " voor " + euro(d[tier(next)]) + " per huis.", homes(next - n) + " more for " + euro(d[tier(next)]) + " per home.") : T("De laagste prijs is bereikt.", "The lowest price is reached.")) + "</p>" + street(n) + "</div>" +
        '<div class="body"><h3>' + name(d) + "</h3>" + tiers(d, n) + facts(d) + role(d) + (SENT ? sent() : form()) + again() + "</div>";
    }
    $("res").innerHTML = h;
    if (FORM) Object.keys(FORM).forEach(function (k) { var x = $(k); if (x) { if (x.type === "checkbox") x.checked = FORM[k]; else x.value = FORM[k]; } });
  }
  function again() { return '<button type="button" class="rowbtn" data-again>' + T("Opnieuw invullen", "Fill in again") + ZT.icon("arrow") + "</button>"; }
  function sent() {
    return '<div class="note teal" id="sent" tabindex="-1"><b>' + T("Kijk nu in je mail", "Now check your email") + "</b><br>" + T("We stuurden een mail naar " + esc(SENT) + ". Klik op de link. Pas dan telt je huis mee. Niets gekregen? Kijk ook bij spam.", "We sent an email to " + esc(SENT) + ". Click the link. Only then your home counts. Nothing there? Check your spam too.") + "</div>";
  }
  function form() {
    var f = function (id, label, more, hint) { return '<label class="f ask"><span>' + label + '</span><input class="in" id="' + id + '" ' + more + ">" + (hint ? "<small>" + hint + "</small>" : "") + "</label>"; };
    return '<form class="joinform" id="join" novalidate><h3 style="margin:0">' + T("Doe mee", "Join") + "</h3>" +
      f("jname", T("Je naam", "Your name"), 'autocomplete="name" maxlength="80"') + f("jemail", T("Je e-mailadres", "Your email address"), 'type="email" autocomplete="email" maxlength="200"') +
      f("jphone", T("Je telefoonnummer (mag leeg)", "Your phone number (optional)"), 'type="tel" autocomplete="tel" maxlength="30"', T("Alleen voor een afspraak.", "Only for an appointment.")) +
      f("jmsg", T("Bericht voor de vakman (mag leeg)", "Message for the contractor (optional)"), 'autocomplete="off" maxlength="300"', T("Bijvoorbeeld: 12 panelen, rijtjeshuis.", "For example: 12 panels, terraced house.")) +
      '<label class="agree"><input type="checkbox" id="jok"><span>' + T('Ik ga akkoord met de <a href="../voorwaarden/#straatdeal" target="_blank" rel="noopener">voorwaarden</a> en las de <a href="../privacy/#straatdeal" target="_blank" rel="noopener">privacyverklaring</a>. De vakman krijgt mijn gegevens pas als ik ja zeg tegen de datum.',
        'I agree to the <a href="../voorwaarden/#straatdeal" target="_blank" rel="noopener">terms</a> and read the <a href="../privacy/#straatdeal" target="_blank" rel="noopener">privacy statement</a>. The contractor only gets my details when I say yes to the date.') + "</span></label>" +
      '<p class="fielderr" id="jerr" role="alert" hidden></p><button class="btn primary">' + T("Doe mee, je zit nergens aan vast", "Join, no obligation") + "</button></form>";
  }
  function keepForm() { FORM = {}; ["jname", "jemail", "jphone", "jmsg", "jok"].forEach(function (k) { var x = $(k); if (x) FORM[k] = x.type === "checkbox" ? x.checked : x.value; }); }
  function err(id, e, field) { var b = $(id); b.hidden = false; b.textContent = text(e); if (field && $(field)) { $(field).focus(); } b.scrollIntoView({ block: "nearest" }); }
  document.addEventListener("input", function (e) { if (e.target.closest("#join")) { keepForm(); $("jerr").hidden = true; } });
  document.addEventListener("submit", function (e) {
    if (e.target.id !== "join") return;
    e.preventDefault(); keepForm();
    var mail = FORM.jemail.trim(), b = e.target.querySelector(".btn");
    if (!FORM.jname.trim()) return err("jerr", "bad_name", "jname");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return err("jerr", "bad_email", "jemail");
    if (!FORM.jok) return err("jerr", "consent", "jok");
    b.disabled = true;
    call("join", "POST", { deal: FOUND.deal.id, group: FOUND.group || undefined, name: FORM.jname, email: mail, phone: FORM.jphone, message: FORM.jmsg, postcode: $("postcode").value, nr: $("nr").value, lang: ZT.lang(), consent: true }).then(function (r) {
      b.disabled = false;
      if (!r.ok) return err("jerr", r.body.error, { bad_phone: "jphone", bad_email: "jemail", bad_name: "jname" }[r.body.error]);
      SENT = mail; answer(); $("sent").focus();
    });
  });

  // ------------------------------------------------------------ with the personal link
  function shareLink() { return location.origin + location.pathname + "?d=" + ME.group.id; }
  function mine(focus) {
    var d = ME.deal, g = ME.group || { homes: 0 }, s = ME.status, title, lead, main = "", n = g.homes;
    var when = g.day ? day(g.day) + (g.slot ? ", " + esc(g.slot) : "") : "";
    var plan = g.day ? '<dl class="facts"><div><dt>' + T("Wanneer", "When") + "</dt><dd>" + when + "</dd></div><div><dt>" + T("Prijs", "Price") + "</dt><dd>" + euro(g.price) + T(" per huis, met btw", " per home, incl. VAT") + "</dd></div></dl>" : "";
    var today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" }), open = g.status === "dated" && g.answer_by >= today;
    if (s === "closed" || g.status === "closed") { title = T("Deze Straatdeal is gestopt", "This street deal has stopped"); lead = T("Je betaalt niets. We wissen je gegevens binnen 60 dagen.", "You pay nothing. We delete your details within 60 days."); }
    else if (g.status === "done") { title = T("Het werk is klaar", "The work is done"); lead = T("Heb je een vraag over het werk? Neem contact op met de vakman.", "A question about the work? Contact the contractor."); main = facts(d); }
    else if (s === "late") { title = T("Je doet deze keer niet mee", "You are not taking part this time"); lead = T("We kregen op tijd geen ja van je. Je betaalt niets.", "We didn’t get a yes from you in time. You pay nothing."); }
    else if (g.status === "set" && s === "yes") { title = T("Het gaat door", "It is going ahead"); lead = T("Je afspraak is met de vakman. Je betaalt hem, niet ZonTijd.", "Your agreement is with the contractor. You pay him, not ZonTijd."); main = plan + facts(d) + "<p>" + T("Kun je toch niet? Neem dan contact op met de vakman.", "Can’t make it after all? Contact the contractor.") + "</p>"; }
    else if (open && (s === "asked" || s === "yes" || s === "no")) {
      title = s === "asked" ? T("Er is een datum. Doe je mee?", "There is a date. Are you in?") : s === "yes" ? T("Je zei ja", "You said yes") : T("Je zei nee", "You said no");
      lead = s === "asked" ? T("Zeg ja of nee, uiterlijk ", "Say yes or no, by ") + day(g.answer_by) + "." : T("Je kunt dit nog veranderen, uiterlijk ", "You can still change this, until ") + day(g.answer_by) + ".";
      main = plan + '<p class="who">' + T("Zeggen te weinig buren ja? Dan kan de prijs veranderen. Je krijgt dan eerst een mail en je ja telt niet meer.", "Do too few neighbours say yes? Then the price can change. You get an email first, and your yes no longer counts.") + '</p><p class="fielderr" id="merr" role="alert" hidden></p><div class="go">' +
        (s !== "yes" ? '<button type="button" class="btn primary" data-answer="yes">' + T("Ja, ik doe mee", "Yes, I’m in") + "</button>" : "") + (s !== "no" ? '<button type="button" class="btn ghost" data-answer="no">' + T("Nee, ik doe niet mee", "No, I’m not") + "</button>" : "") + "</div>" + facts(d) + role(d);
    }
    else if (g.status === "dated") { title = T("We tellen wie er meedoet", "We are counting who is in"); lead = T("Je krijgt een mail zodra het zeker is.", "You get an email as soon as it is certain."); main = plan; }
    else if (s === "no" || g.status === "set") { title = T("Je doet niet mee", "You are not taking part"); lead = T("Je betaalt niets.", "You pay nothing."); }
    else {
      title = T("Je doet mee", "You’re in"); lead = join(n) + ". " + (n >= d.min_homes ? T("Dat is genoeg. Je krijgt een mail met een datum.", "That is enough. You get an email with a date.") : T("De vakman komt vanaf " + homes(d.min_homes) + ".", "The contractor comes from " + homes(d.min_homes) + "."));
      main = "<h3>" + T("Vraag je buren", "Ask your neighbours") + "</h3><p>" + T("Hoe meer huizen, hoe lager de prijs. Deel deze link:", "The more homes, the lower the price. Share this link:") + '</p><label class="f"><span class="sr">Link</span><input class="in" id="share" readonly value="' + esc(shareLink()) + '"></label><div class="go" style="margin-top:12px"><button type="button" class="btn primary" data-copy>' + T("Kopieer de link", "Copy the link") + "</button></div><h3>" + name(d) + "</h3>" + tiers(d, n) + facts(d) + role(d);
    }
    $("mine").innerHTML = '<div class="top"><h1 tabindex="-1">' + title + '</h1><p class="lead">' + lead + "</p>" + (g.status === "open" && s === "joined" ? street(n) : "") + '</div><div class="body">' + main +
      '<details class="fold"><summary>' + T("Je gegevens", "Your details") + '</summary><div><dl class="facts">' + [[T("Naam", "Name"), ME.name], [T("Adres", "Address"), ME.postcode + " " + ME.nr], [T("E-mail", "Email"), ME.email], [T("Telefoon", "Phone"), ME.phone || "–"], [T("Bericht", "Message"), ME.message || "–"]].map(function (x) { return "<div><dt>" + x[0] + "</dt><dd>" + esc(x[1]) + "</dd></div>"; }).join("") + "</dl><p>" +
      T("Klopt er iets niet? Stop dan en meld je opnieuw aan.", "Is something wrong? Then stop and sign up again.") + '</p></div></details><details class="fold"><summary>' + T("Stoppen", "Stop") + "</summary><div><p>" +
      (g.status === "set" && s === "yes" ? T("We wissen je gegevens. De vakman heeft ze al, dus bel hem ook zelf af.", "We delete your details. The contractor already has them, so call him to cancel too.") : T("Je doet dan niet meer mee. We wissen je gegevens meteen.", "You no longer take part. We delete your details at once.")) +
      '</p><div class="go" style="margin-top:14px"><button type="button" class="btn ghost" data-stop>' + T("Stop en wis mijn gegevens", "Stop and delete my details") + '</button></div><p class="fielderr" id="serr" role="alert" hidden></p></div></details></div>';
    $("closed").hidden = $("tool").hidden = true; $("mine").hidden = false;
    if (focus) { scrollTo(0, 0); $("mine").querySelector("h1").focus({ preventScroll: true }); }
  }
  function notice(title, lead) {
    ME = null; KEY = "";
    try { sessionStorage.removeItem("zt-street"); } catch (e) {}
    $("mine").innerHTML = '<div class="top"><h1 tabindex="-1">' + title + '</h1><p class="lead">' + lead + '</p></div><div class="body"><div class="go"><a class="btn primary" href="' + location.pathname + '">' + T("Naar de Straatdeal", "To the street deal") + "</a></div></div>";
    $("closed").hidden = $("tool").hidden = true; $("mine").hidden = false; $("mine").querySelector("h1").focus({ preventScroll: true });
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-answer],[data-stop],[data-copy]"); if (!b || !ME) return;
    if (b.hasAttribute("data-copy")) {
      var el = $("share"), was = b.textContent; el.select();
      (navigator.clipboard ? navigator.clipboard.writeText(el.value) : Promise.resolve(document.execCommand("copy"))).then(function () { b.textContent = T("Gekopieerd", "Copied"); setTimeout(function () { b.textContent = was; }, 1500); }).catch(function () {});
      return;
    }
    b.disabled = true;
    if (b.hasAttribute("data-stop")) {
      call("me", "DELETE", null, KEY).then(function (r) {
        if (r.ok || r.status === 404) return notice(T("Je bent gestopt", "You have stopped"), T("We hebben je gegevens gewist.", "We deleted your details."));
        b.disabled = false; err("serr", r.body.error);
      });
      return;
    }
    call("me", "PUT", { answer: b.dataset.answer, price: ME.group.price, day: ME.group.day }, KEY).then(function (r) {
      if (r.ok) { ME = r.body; return mine(true); }
      b.disabled = false;
      if (r.body.error !== "too_late") return err("merr", r.body.error);
      call("me", "GET", null, KEY).then(function (x) { if (x.ok) { ME = x.body; mine(true); } if ($("merr")) err("merr", "too_late"); });
    });
  });

  // ------------------------------------------------------------ start
  ZTPlus.config().then(function (c) {
    if (c.state === "down") { $("closed").querySelectorAll(".lead").forEach(function (x) { x.textContent = x.dataset.l === "en" ? "This isn’t working right now. Try again in a few minutes." : "Dit werkt nu even niet. Probeer het over een paar minuten opnieuw."; }); return; }
    var test = false;
    if (/[?&]test\b/.test(location.search)) { try { localStorage.setItem("zt-plus-test", "1"); } catch (e) {} test = true; }
    try { test = test || localStorage.getItem("zt-plus-test") === "1"; } catch (e) {}
    if (!(c.street === "on" || (c.street === "test" && (test || KEY)))) return;
    if (KEY) {
      // Opening the link from the mail confirms the address (a mail scanner that only fetches the page doesn't).
      call("confirm", "POST", {}, KEY).then(function (r) {
        if (r.ok) { ME = r.body; mine(); return; }
        if (r.status === 404) return notice(T("Deze link werkt niet meer", "This link no longer works"), T("Je gegevens zijn gewist, of de link is niet helemaal overgenomen.", "Your details were deleted, or the link was not copied completely."));
        if (r.body.error === "deal_closed") return notice(T("Deze Straatdeal is gestopt", "This street deal has stopped"), T("Je betaalt niets.", "You pay nothing."));
        ZT.fail(r.status ? "server" : "offline", { go: function () { location.reload(); } });
      });
      return;
    }
    Promise.all([call("deals", "GET"), CODE ? call("find", "POST", { group: CODE }) : null]).then(function (r) {
      if (!r[0].ok) return;
      DEALS = r[0].body.deals;
      SHARED = r[1] && r[1].ok ? r[1].body : null;
      if (!DEALS.length) return;                      // on, but no contractor has an offer now: the page stays as it is
      $("closed").hidden = true; $("tool").hidden = false;
      start();
    });
  });
  ZT.onLang(function () { if (ME) mine(); else if (tool) { first(); if (FOUND && $("res").innerHTML) answer(); } });
})();
