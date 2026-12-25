/* The page around the house check: one item per screen, the result, and the certificate. The answers are kept per year with the
   device vault in this browser (../apparaten/store.js), at every answer, so stopping and carrying on later just works. This page
   sends nothing; /apparaten/ puts the answers in the encrypted cloud backup when that is on. */
(function () {
  "use strict";
  var V = window.ZV, S = window.ZVStore, H = window.ZTHouse, C = window.ZTCert, K = window.ZTCard, T = function (nl, en) { return ZT.T(nl, en); };
  var $ = function (id) { return document.getElementById(id); }, icon = ZT.icon, say = function (p) { return H.say(p, ZT.lang()); };
  var data = { devices: [], house: {} }, kept = true, dirty = false, busy = null, saved = null;
  var at = null, read = false, blob = null, drawn = 0, addr = { on: false, text: null };   // at = the item on screen, null = start or result
  var YEAR = H.yearOf(V.today()), FILE = "zontijd-huischeck.png";

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function mine() { return H.current(data.checks, YEAR) || { year: YEAR, at: "", items: {} }; }
  function long(day) { return V.longDay(day, ZT.lang()); }

  // ------------------------------------------------------------ keeping it

  function adopt(next) { data = next; }
  function put(items) {
    var c = { year: YEAR, at: new Date().toISOString(), items: items };
    data.checks = (data.checks || []).filter(function (x) { return x.year !== YEAR; }).concat(c).sort(function (a, b) { return a.year - b.year; });
    dirty = true; keep();
  }
  function keep() {
    if (!kept || busy || !dirty) return;
    dirty = false;
    busy = S.save(function () { return data; }, adopt).then(function () { saved = true; }, function () { saved = false; })
      .then(function () { state(); busy = null; keep(); });
  }
  function state() {
    var el = $("kept"); if (!el) return;
    el.textContent = !kept || saved == null ? "" : saved ? T("Bewaard in deze browser.", "Kept in this browser.") : T("Bewaren lukte niet. Maak de check in één keer af.", "Couldn't save. Finish the check in one go.");
    el.className = "hint" + (saved === false ? " warn" : "");
  }
  function noStore() { kept = false; $("nodb").hidden = false; }

  // ------------------------------------------------------------ the screens

  function draw(focus) {
    var r = H.result(mine().items), h;
    document.querySelectorAll("[data-year]").forEach(function (el) { el.textContent = YEAR; });
    document.title = T("Huischeck ", "House check ") + YEAR + " · ZonTijd";
    $("app").innerHTML = at != null ? itemView(H.LIST[at]) : r.finished ? resultView(r) : startView(r);
    var showPic = at == null;
    $("pic").hidden = !showPic; $("hc").classList.toggle("solo", !showPic); $("hc").classList.toggle("done", showPic && r.finished);
    if (showPic) picture(r.finished);
    paper(r);
    state();
    ZT.paintIcons($("app"));
    if (focus) {
      h = $("app").querySelector("h2");
      if (h) { h.focus({ preventScroll: true }); $("app").firstElementChild.scrollIntoView({ block: "start" }); }
    }
  }

  function lastYear() {
    var old = H.before(data.checks, YEAR); if (!old) return "";
    var r = H.result(old.items), open = r.todo.concat(r.skip);
    return '<div class="note teal"><b>' + T("Vorige keer (", "Last time (") + old.year + ")</b><br>" + (open.length
      ? T("Dit stond toen nog open: ", "This was still open then: ") + open.map(function (k) { return esc(say(H.item(k).short)); }).join(", ") + "."
      : T("Toen stond er niets open.", "Nothing was open then.")) + "</div>";
  }
  function startView(r) {
    var go = r.answered > 0;
    return '<div class="card pad hc-card"><h2 tabindex="-1">' + (go ? T("Je bent al onderweg", "You're already on your way") : T("12 punten, ongeveer 15 minuten", "12 items, about 15 minutes")) + "</h2>" +
      (go ? bar(r) + "<p>" + T(r.answered + " van de " + r.total + " punten zijn klaar. Nog ongeveer " + H.minutes(mine().items) + " min.", r.answered + " of " + r.total + " items are done. About " + H.minutes(mine().items) + " min to go.") + "</p>"
        : "<p>" + T("Per punt kies je: in orde, nog doen of niet van toepassing. Stoppen mag altijd, dan ga je later verder.", "For each item you choose: in order, still to do or not applicable. You can stop at any time and carry on later.") + "</p>") +
      lastYear() + '<div class="hc-acts"><button type="button" class="btn primary" data-go="next">' + (go ? T("Ga verder", "Carry on") : T("Begin met de check", "Start the check")) + icon("arrow") + "</button></div>" +
      '<p class="hint">' + T('Dit is een zelfcheck en geen officiële keuring. Je antwoorden blijven in deze browser, bij je <a href="../apparaten/">Apparaten</a>. Heb je daar de cloud-backup aan, dan gaan ze versleuteld mee.',
        'This is a self-check, not an official inspection. Your answers stay in this browser, with your <a href="../apparaten/">Devices</a>. If the cloud backup is on there, they go along encrypted.') + "</p>" +
      '<p class="hint" id="kept" role="status"></p></div>';
  }
  function bar(r) { return '<div class="hc-bar" aria-hidden="true"><i style="width:' + Math.round(r.answered / r.total * 100) + '%"></i></div>'; }
  function help(keys) {
    return '<div class="note coral">' + keys.map(function (k) { return "<p>" + emphasise(say(H.EMERGENCY[k])) + "</p>"; }).join("") + "</div>";
  }
  function emphasise(t) { var q = t.indexOf("?") + 1; return "<b>" + esc(t.slice(0, q)) + "</b>" + esc(t.slice(q)).replace(/(0800-9009|\b112\b)/g, function (n) { return '<a href="tel:' + n.replace("-", "") + '"><b style="white-space:nowrap">' + n + "</b></a>"; }); }

  function itemView(x) {
    var c = mine(), a = c.items[x.key], r = H.result(c.items), n = at + 1;
    var h = '<div><p class="hc-step"><span>' + T("Punt " + n + " van " + r.total, "Item " + n + " of " + r.total) + "</span><span>" +
      (r.finished ? "" : T("nog ongeveer ", "about ") + H.minutes(c.items) + T(" min", " min to go")) + "</span></p>" + bar(r) + "</div>" +
      '<div class="card pad hc-card"><h2 tabindex="-1">' + esc(say(x.title)) + "</h2>";
    if (x.warn && !read) {      // read this first: how to do it, and the answers, come after
      return h + '<div class="note coral hc-warn"><b>' + T("Lees dit eerst", "Read this first") + "</b>" + esc(say(x.warn)) + "</div>" +
        '<div class="hc-acts"><button type="button" class="btn primary" data-read>' + T("Gedaan, ik kan veilig testen", "Done, I can test safely") + '</button><button type="button" class="btn ghost" data-a="skip">' + T("Sla deze test over", "Skip this test") + "</button></div>" +
        '<p class="hint">' + T("Overslaan telt niet tegen je.", "Skipping doesn't count against you.") + "</p></div>" + foot();
    }
    if (x.help) h += help(x.help);
    h += "<p>" + esc(say(x.how)) + '</p><p class="hc-why"><b>' + T("Waarom? ", "Why? ") + "</b>" + esc(say(x.why)) + "</p>";
    var s = H.suggest(x.key, data.devices, V.today(), ZT.lang());
    if (s) h += '<p class="note teal"><b>' + T("Uit je Apparaten: ", "From your Devices: ") + "</b>" + esc(s.text) + " " +
      (s.answer ? T("Ons voorstel: ", "Our suggestion: ") + "<b>" + say(H.ANSWERS[s.answer]).toLowerCase() + "</b>. " + T("Klopt dat?", "Is that right?") : "") + "</p>";
    var old = H.before(data.checks, YEAR), was = old && old.items[x.key];
    if (was === "todo" || was === "skip") h += '<p class="note amber">' + T("In " + old.year + " koos je hier: ", "In " + old.year + " you chose: ") + "<b>" + say(H.ANSWERS[was]).toLowerCase() + "</b>.</p>";
    h += '<div class="hc-ans" role="group" aria-label="' + T("Jouw antwoord", "Your answer") + '">' + ["ok", "todo", "na"].map(function (k) {
      return '<button type="button" class="btn ghost" data-a="' + k + '" aria-pressed="' + (a === k) + '">' + say(H.ANSWERS[k]) + "</button>"; }).join("") + "</div>" +
      (x.skip ? '<button type="button" class="plain hc-skip" data-a="skip">' + T("Sla deze test over", "Skip this test") + "</button>" : "") +
      '<p class="hint">' + T("Bron: ", "Source: ") + '<a href="' + esc(x.src[1]) + '" target="_blank" rel="noopener">' + esc(x.src[0]) + "</a>, " + T("bekeken op ", "checked on ") + long(V.parseDay(H.CHECKED)) + ".</p></div>";
    return h + foot();
  }
  function foot() {
    return '<div class="hc-nav"><button type="button" class="plain" data-go="' + (at ? "back" : "stop") + '">' + (at ? T("Vorige", "Previous") : T("Terug", "Back")) + '</button><button type="button" class="plain" data-go="stop">' +
      (H.result(mine().items).finished ? T("Naar de uitslag", "To the result") : T("Later verder", "Carry on later")) + '</button></div><p class="hint" id="kept" role="status"></p>';
  }

  function resultView(r) {
    var c = mine(), todo = r.todo.map(H.item), next = H.nextDay(c);
    var lead = r.kind === "ok" ? T("Alles wat bij jouw huis hoort, is in orde. Mooi werk.", "Everything that applies to your home is in order. Nice work.")
      : r.kind === "todo" ? T("Je hebt alles nagelopen. Dit is er nog te doen.", "You've gone over everything. This is what's left to do.")
      : r.ok.length ? T("Je hebt alles nagelopen, en één test overgeslagen. Dat is prima. Vraag je installateur om de aardlekschakelaar bij het volgende bezoek te testen.", "You've gone over everything and skipped one test. That's fine. Ask your electrician to test the residual-current device on the next visit.")
      : T("Je hebt alles nagelopen, maar geen enkel punt was van toepassing.", "You've gone over everything, but none of the items applied.");
    var h = '<div class="card pad hc-card"><h2 tabindex="-1">' + esc(H.title(r, YEAR, ZT.lang())) + '</h2><p class="hc-self">' + say(H.SELF) + "</p><p>" + lead + "</p>";
    if (todo.length) h += '<ul class="hc-list">' + todo.map(function (x) {
      return "<li><span><b>" + esc(say(x.short)) + "</b><small>" + esc(say(x.next)) + '</small></span><button type="button" class="btn ghost sm" data-cal="' + x.key + '">' + icon("bell") + T("Zet in mijn agenda", "Add to my calendar") + "</button></li>"; }).join("") + "</ul>" +
      '<p class="hint">' + T("In je agenda komt het op zaterdag " + long(saturday()) + ". Verschuiven kan altijd. Klaar? Pas je antwoord hieronder aan.", "It goes into your calendar on Saturday " + long(saturday()) + ". You can always move it. Done? Change your answer below.") + "</p>";
    h += "</div>";

    h += '<div class="card pad hc-card"><h3>' + T("Volgend jaar weer", "Again next year") + "</h3><p>" + T("Je agenda herinnert je elk jaar, te beginnen op ", "Your calendar reminds you every year, starting on ") + long(next) + ".</p>" +
      '<div class="hc-acts"><button type="button" class="btn ghost sm" data-cal="">' + icon("bell") + T("Herinner me volgend jaar", "Remind me next year") + "</button></div>" + mail() + "</div>";

    var hs = data.house || {}, known = [hs.address, hs.postcode].filter(Boolean).join(", ");
    h += '<div class="card pad hc-card"><h3>' + T("Verkoop je je huis?", "Selling your home?") + "</h3><p>" + T("Voor een koper is er een aparte A4: 'Zelfcheck " + YEAR + "', met de datum en al je antwoorden, ook wat nog open staat.", "For a buyer there is a separate A4: 'Self-check " + YEAR + "', with the date and all your answers, including what is still open.") + "</p>" +
      '<label class="tick"><input type="checkbox" id="addr"' + (addr.on ? " checked" : "") + "><span>" + T("Zet het adres erop", "Put the address on it") + "</span></label>" +
      (addr.on ? '<label class="f"><span>' + T("Adres", "Address") + '</span><input class="in" id="addrtext" maxlength="200" autocomplete="off" value="' + esc(addr.text == null ? known : addr.text) + '"></label>' : "") +
      '<div class="hc-acts"><button type="button" class="btn ghost sm" data-print>' + icon("doc") + T("Print of bewaar als PDF", "Print or save as PDF") + "</button></div>" +
      '<p class="hint">' + T('Je kunt deze pagina ook toevoegen aan je <a href="../huispaspoort/">huispaspoort</a>.', 'You can also add this page to your <a href="../huispaspoort/">house passport</a>.') + "</p></div>";

    h += '<div class="card pad hc-card"><h3>' + T("Al je antwoorden", "All your answers") + '</h3><ul class="hc-list">' + H.LIST.map(function (x, i) {
      var a = c.items[x.key];
      return "<li><span>" + esc(say(x.short)) + '</span><span class="sum"><em class="' + a + '">' + say(H.ANSWERS[a]) + '</em><button type="button" class="plain" data-item="' + i + '" aria-label="' + T("Wijzig: ", "Change: ") + esc(say(x.short)) + '">' + T("Wijzig", "Change") + "</button></span></li>"; }).join("") + "</ul>" +
      '<div class="hc-nav"><p class="hint" id="kept" role="status"></p><button type="button" class="plain" data-again>' + T("Begin opnieuw", "Start again") + "</button></div></div>";
    return h + '<p class="hint">' + T('De <a href="../apparaten/#score">huisscore</a> bij Apparaten is iets anders: die telt je papieren en onderhoudsdatums, niet deze check.', 'The <a href="../apparaten/#score">house score</a> in Devices is something else: it counts your paperwork and service dates, not this check.') + "</p>";
  }
  function mail() {
    var on = (data.house || {}).homecheck_mail === "1";
    return '<p class="hint">' + (on ? T('De jaarlijkse mail staat aan. De datum schuift mee als je <a href="../apparaten/#mailrem">Apparaten</a> opent.', 'The yearly email is on. Its date moves along when you open <a href="../apparaten/#mailrem">Devices</a>.')
      : T('Liever een mail? Die zit in <a href="../plus/#apparaten">Plus</a> en zet je aan bij <a href="../apparaten/#mailrem">Apparaten</a>.', 'Rather have an email? That comes with <a href="../plus/#apparaten">Plus</a>; turn it on in <a href="../apparaten/#mailrem">Devices</a>.')) + "</p>";
  }

  // ------------------------------------------------------------ the picture, the paper and the calendar

  function example() {   // a made-up result for the start screen and og.jpg
    var items = {}; H.LIST.forEach(function (x) { items[x.key] = x.key === "dryer" ? "na" : "ok"; });
    return { year: YEAR, at: V.iso(V.today()) + "T12:00:00.000Z", items: items };
  }
  function canShare() {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File([new Blob(["x"])], "a.png", { type: "image/png" })] })); } catch (e) { return false; }
  }
  function picture(finished) {
    var c = finished ? mine() : example(), s = C.share(c, ZT.lang(), !finished), job = ++drawn, shareable = canShare();
    $("card").setAttribute("aria-label", C.words(s));
    blob = null;
    K.ready().then(function () {
      if (job !== drawn) return;
      C.paint($("card"), s, K.brush);
      if (finished) $("card").toBlob(function (b) { if (job === drawn) blob = b; }, "image/png");   // made ahead: the share menu only opens straight from the tap
    });
    $("picunder").innerHTML = !finished ? '<p class="hint">' + T("Dit is een voorbeeld. Na de check komt hier jouw kaart.", "This is an example. After the check, your own card appears here.") + "</p>"
      : '<div class="hc-acts">' + (shareable ? '<button type="button" class="btn primary" data-pic="share">' + icon("open") + T("Deel mijn kaart", "Share my card") + "</button>" : "") +
        '<button type="button" class="btn ' + (shareable ? "ghost" : "primary") + '" data-pic="save">' + icon("copy") + T("Bewaar als afbeelding", "Save as image") + "</button>" +
        '<a class="btn ghost" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(C.message(c, ZT.lang())) + '">' + icon("chat") + T("Stuur via WhatsApp", "Send on WhatsApp") + "</a></div>" +
        '<p class="hint" style="margin-top:12px">' + T("Op de kaart staan geen adres, naam of open punten. WhatsApp stuurt tekst met een link; wil je het plaatje meesturen, kies dan delen of bewaren.", "The card has no address, name or open items. WhatsApp sends text with a link; to send the picture, share or save it.") + "</p>";
  }
  function download(b, name) {
    var a = document.createElement("a"), u = URL.createObjectURL(b);
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  }
  function paper(r) {
    var hs = data.house || {}, known = [hs.address, hs.postcode].filter(Boolean).join(", ");
    $("paper").innerHTML = r.answered ? C.buyer(mine(), ZT.lang(), addr.on ? (addr.text == null ? known : addr.text) : "") : "";
  }
  function saturday() {      // the first Saturday that is at least two days away
    var d = V.addDays(V.today(), 2);
    while (new Date(d.y, d.m - 1, d.d).getDay() !== 6) d = V.addDays(d, 1);
    return d;
  }
  function calendar(key) {
    var x = H.item(key), link = "https://" + C.LINK + "/", ics;
    if (x) ics = V.reminder("huischeck-" + YEAR + "-" + key.replace(/_/g, "-"), saturday(), T("Huischeck: ", "House check: ") + say(x.short), say(x.next) + "\n" + T("Klaar? Pas je antwoord aan: ", "Done? Change your answer: ") + link);
    else ics = V.reminder("huischeck-yearly", H.nextDay(mine()), T("Tijd voor je huischeck", "Time for your house check"), T("In ongeveer 15 minuten loop je alles weer na: ", "In about 15 minutes you go through everything again: ") + link, null, true);
    download(new Blob([ics], { type: "text/calendar;charset=utf-8" }), x ? "huischeck-" + key.replace(/_/g, "-") + ".ics" : "huischeck.ics");
  }

  // ------------------------------------------------------------ wiring

  function show(i) { at = i; read = false; draw(true); }
  function nextOpen(from) {      // the next item without an answer, first after this one
    var items = mine().items, n = H.LIST.length, i, k;
    for (k = 0; k < n; k++) { i = (from + k) % n; if (!items[H.LIST[i].key]) return i; }
    return null;
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button"), d = b && b.dataset, items;
    if (!b) return;
    if (d.a) {
      items = JSON.parse(JSON.stringify(mine().items));
      var was = H.result(items).finished;
      items[H.LIST[at].key] = d.a;
      put(items);
      show(was ? null : nextOpen(at + 1));
    } else if ("read" in d) { read = true; draw(true); }
    else if (d.go === "next") show(nextOpen(0));
    else if (d.go === "back") show(at - 1);
    else if (d.go === "stop") show(null);
    else if (d.item) show(+d.item);
    else if ("cal" in d) calendar(d.cal);
    else if ("print" in d) window.print();
    else if ("again" in d) {
      if (!confirm(T("Al je antwoorden van " + YEAR + " wissen en opnieuw beginnen?", "Delete all your answers for " + YEAR + " and start again?"))) return;
      put({}); show(null);
    } else if (d.pic && blob) {
      if (d.pic === "save") return download(blob, FILE);
      navigator.share({ files: [new File([blob], FILE, { type: "image/png" })], text: C.message(mine(), ZT.lang()) }).catch(function (x) { if (x && x.name !== "AbortError") download(blob, FILE); });
    }
  });
  document.addEventListener("change", function (e) {
    if (e.target.id !== "addr") return;
    addr.on = e.target.checked; draw(); $("addr").focus({ preventScroll: true });
  });
  document.addEventListener("input", function (e) {
    if (e.target.id !== "addrtext") return;
    addr.text = e.target.value; paper(H.result(mine().items));
  });
  // Coming back after adding a paper in the vault, or in another tab.
  var ready = false;
  function refresh() {
    if (!kept || !ready || busy) return;
    var was = JSON.stringify(data), y = H.yearOf(V.today());
    S.load().then(function (v) {
      if (busy || dirty) return;
      data = v;
      if (JSON.stringify(data) === was && y === YEAR) return;
      if (y !== YEAR) { YEAR = y; at = null; }
      draw();
    }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") refresh(); });
  addEventListener("pageshow", function (e) { if (e.persisted) refresh(); });

  (window.indexedDB ? S.load().then(adopt).catch(noStore) : Promise.resolve(noStore())).then(function () { ready = true; ZT.onLang(function () { draw(); }); });
})();
