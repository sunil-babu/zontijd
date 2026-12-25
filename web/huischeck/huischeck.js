/* The page around the house check: one item per screen, the result, and the certificate. The answers are kept per year with the
   device vault in this browser (../apparaten/store.js), at every answer, so stopping and carrying on later just works. This page
   sends nothing; /apparaten/ puts the answers in the encrypted cloud backup when that is on. */
(function () {
  "use strict";
  var V = window.ZV, S = window.ZVStore, H = window.ZTHouse, C = window.ZTCert, K = window.ZTCard, T = function (nl, en) { return ZT.T(nl, en); };
  var $ = function (id) { return document.getElementById(id); }, icon = ZT.icon, say = function (p) { return H.say(p, ZT.lang()); };
  var data = { devices: [], house: {} }, kept = true, dirty = false, busy = null, saved = null;
  var EX = false, edit = false, blob = null, drawn = 0, addr = { on: false, text: null };   // EX = the made-up home: nothing is kept
  var YEAR = H.yearOf(V.today()), FILE = "zontijd-huischeck.png";

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function mine() { if (EX) return example(); return H.current(data.checks, YEAR) || { year: YEAR, at: "", items: {} }; }
  function long(day) { return V.longDay(day, ZT.lang()); }

  // ------------------------------------------------------------ keeping it

  function adopt(next) { data = next; }
  function put(items) {
    var c = { year: YEAR, at: new Date().toISOString(), items: items };
    data.checks = (data.checks || []).filter(function (x) { return x.year !== YEAR; }).concat(c).sort(function (a, b) { return a.year - b.year; });
    dirty = true; keep();
  }
  function keep() {
    if (EX) { dirty = false; return; }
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

  function draw() {
    var r = H.result(mine().items);
    document.title = T("Huischeck ", "House check ") + YEAR + " · ZonTijd";
    startView(r);
    if (r.finished) resultView(r);
    paper(r);
    state();
  }

  function lastYear() {
    var old = H.before(data.checks, YEAR); if (!old) return "";
    var r = H.result(old.items), open = r.todo.concat(r.skip);
    return '<div class="note teal"><b>' + T("Vorige keer (", "Last time (") + old.year + ")</b><br>" + (open.length
      ? T("Dit stond toen nog open: ", "This was still open then: ") + open.map(function (k) { return esc(say(H.item(k).short)); }).join(", ") + "."
      : T("Toen stond er niets open.", "Nothing was open then.")) + "</div>";
  }
  function startView(r) {
    var go = r.answered > 0 && !r.finished;
    $("go").innerHTML = (go ? "<p>" + T(r.answered + " van de " + r.total + " punten zijn klaar. Nog ongeveer " + H.minutes(mine().items) + " minuten.", r.answered + " of " + r.total + " items are done. About " + H.minutes(mine().items) + " minutes to go.") + "</p>" : "") +
      '<button type="button" class="btn primary" data-go="next">' + (go ? T("Ga verder met de check", "Carry on with the check") : T("Begin met de check", "Start the check")) + "</button>" +
      '<button type="button" class="linkbtn" data-sample>' + T("Bekijk eerst een voorbeeld", "See an example first") + "</button>";
    $("last").innerHTML = lastYear();
  }
  function help(keys) {
    return '<div class="note coral">' + keys.map(function (k) { return "<p>" + emphasise(say(H.EMERGENCY[k])) + "</p>"; }).join("") + "</div>";
  }
  function emphasise(t) { var q = t.indexOf("?") + 1; return "<b>" + esc(t.slice(0, q)) + "</b>" + esc(t.slice(q)).replace(/(0800-9009|\b112\b)/g, function (n) { return '<a href="tel:' + n.replace("-", "") + '"><b style="white-space:nowrap">' + n + "</b></a>"; }); }

  // One question per item: how to check it, why, and three answers. Some need a warning first, on a screen of its own.
  function build() {
    var L = function (p) { return '<span data-l="nl">' + p[0] + '</span><span data-l="en">' + p[1] + "</span>"; };
    $("form").innerHTML = H.LIST.map(function (x) {
      return (x.warn ? '<div class="q" data-q="warn-' + x.key + '" data-nodunno hidden><div class="top"><h2>' + L(["Lees dit eerst", "Read this first"]) + '</h2></div><div class="body" id="w-' + x.key + '"></div></div>' : "") +
        '<div class="q" data-q="' + x.key + '" data-nodunno hidden><div class="top"><h2>' + L([esc(x.title[0]), esc(x.title[1])]) + '</h2><p class="lead" id="l-' + x.key + '"></p></div><div class="body"><div id="b-' + x.key + '"></div>' +
        '<select class="in" id="a-' + x.key + '" data-big data-nodraft><option value=""></option>' + ["ok", "todo", "na"].map(function (k) { return '<option value="' + k + '" data-nl="' + H.ANSWERS[k][0] + '" data-en="' + H.ANSWERS[k][1] + '">' + H.ANSWERS[k][0] + "</option>"; }).join("") + "</select></div></div>";
    }).join("");
  }
  function itemView(q) {
    if (/^warn-/.test(q)) {
      var w = H.item(q.slice(5));
      $("w-" + w.key).innerHTML = "<p>" + esc(say(w.warn)) + "</p><p>" + T("Klaar? Tik dan op Verder.", "Done? Then tap Next.") + '</p><button type="button" class="linkbtn" data-skip="' + w.key + '">' + T("Sla deze test over", "Skip this test") + '</button><p class="hint">' + T("Overslaan telt niet tegen je.", "Skipping doesn't count against you.") + "</p>";
      return;
    }
    var x = H.item(q), c = mine(), a = c.items[q], r = H.result(c.items), h = "";
    $("l-" + q).textContent = T("Punt ", "Item ") + (H.LIST.indexOf(x) + 1) + T(" van ", " of ") + r.total + (r.finished ? "" : T(". Nog ongeveer " + H.minutes(c.items) + " minuten.", ". About " + H.minutes(c.items) + " minutes to go."));
    if (x.help) h += help(x.help);
    h += "<p>" + esc(say(x.how)) + "</p><p><b>" + T("Waarom? ", "Why? ") + "</b>" + esc(say(x.why)) + "</p>";
    var s = H.suggest(x.key, data.devices, V.today(), ZT.lang());
    if (s) h += '<p class="note teal"><b>' + T("Uit je Apparaten: ", "From your Devices: ") + "</b>" + esc(s.text) + " " +
      (s.answer ? T("Ons voorstel: ", "Our suggestion: ") + "<b>" + say(H.ANSWERS[s.answer]).toLowerCase() + "</b>. " + T("Klopt dat?", "Is that right?") : "") + "</p>";
    var old = H.before(data.checks, YEAR), was = old && old.items[x.key];
    if (was === "todo" || was === "skip") h += '<p class="note amber">' + T("In " + old.year + " koos je hier: ", "In " + old.year + " you chose: ") + "<b>" + say(H.ANSWERS[was]).toLowerCase() + "</b>.</p>";
    h += '<p class="src">' + T("Bron: ", "Source: ") + '<a href="' + esc(x.src[1]) + '" target="_blank" rel="noopener">' + esc(x.src[0]) + "</a>, " + T("bekeken op ", "checked on ") + long(V.parseDay(H.CHECKED)) + ".</p>";
    $("b-" + q).innerHTML = h;
    $("a-" + q).value = a && a !== "skip" ? a : "";
  }

  function resultView(r) {
    var c = mine(), todo = r.todo.map(H.item), next = H.nextDay(c), hs = EX ? {} : data.house || {}, known = [hs.address, hs.postcode].filter(Boolean).join(", ");
    var lead = r.kind === "ok" ? T("Alles wat bij jouw huis hoort, is in orde. Mooi werk.", "Everything that applies to your home is in order. Nice work.")
      : r.kind === "todo" ? T("Je hebt alles nagelopen. Dit is er nog te doen.", "You've gone over everything. This is what's left to do.")
      : r.ok.length ? T("Je hebt alles nagelopen, en één test overgeslagen. Dat is prima. Vraag je installateur om de aardlekschakelaar bij het volgende bezoek te testen.", "You've gone over everything and skipped one test. That's fine. Ask your installer to test the RCD at the next visit.")
      : T("Je hebt alles nagelopen, maar geen enkel punt was van toepassing.", "You've gone over everything, but none of the items applied.");
    var steps = todo.slice(0, 2).map(function (x) { return [esc(say(x.next)), esc(say(x.short))]; });
    steps.push([T("Zet volgend jaar in je agenda", "Put next year in your calendar"), T("Je agenda herinnert je dan elk jaar, vanaf ", "Your calendar then reminds you every year, from ") + long(next) + "."]);
    if (steps.length < 3) steps.push([T("Bewaar je kaart", "Save your card"), T("Er staan geen naam en geen adres op.", "It has no name and no address.")]);
    if (steps.length < 3) steps.push([T("Zet je apparaten op een lijst", "Put your devices on a list"), '<a href="../apparaten/">' + T("Naar Mijn huis", "Go to My house") + "</a>"]);
    var list = '<ul class="hc-list">' + todo.map(function (x) {
      return "<li><b>" + esc(say(x.short)) + "</b><small>" + esc(say(x.next)) + '</small><button type="button" class="btn ghost sm" data-cal="' + x.key + '">' + T("Zet in mijn agenda", "Add to my calendar") + "</button></li>"; }).join("") + "</ul><p>" +
      T("In je agenda komt het op zaterdag " + long(saturday()) + ". Verschuiven kan altijd. Klaar? Pas je antwoord hieronder aan.", "It goes into your calendar on Saturday " + long(saturday()) + ". You can always move it. Done? Change your answer below.") + "</p>";
    var sale = "<p>" + T("Voor een koper is er een aparte A4: 'Zelfcheck " + YEAR + "', met de datum en al je antwoorden, ook wat nog open staat.", "For a buyer there is a separate A4: 'Self-check " + YEAR + "', with the date and all your answers, including what is still open.") + "</p>" +
      '<label class="tick"><input type="checkbox" id="addr"' + (addr.on ? " checked" : "") + "><span>" + T("Zet het adres erop", "Put the address on it") + "</span></label>" +
      (addr.on ? '<label class="f ask"><span>' + T("Adres", "Address") + '</span><input class="in" id="addrtext" maxlength="200" autocomplete="off" value="' + esc(addr.text == null ? known : addr.text) + '"></label>' : "") +
      '<button type="button" class="btn ghost" data-print>' + T("Print of bewaar als pdf", "Print or save as PDF") + "</button><p>" +
      T('Je kunt deze pagina ook toevoegen aan je <a href="../huispaspoort/">papieren voor de verkoop</a>.', 'You can also add this page to your <a href="../huispaspoort/">papers for the sale</a>.') + "</p>";
    var answers = '<ul class="read">' + H.LIST.map(function (x) {
      var a = c.items[x.key];
      return '<li class="' + a + '"><span><span>' + esc(say(x.short)) + "</span><b>" + say(H.ANSWERS[a]) + '</b></span>' + (EX ? "" : '<button type="button" class="linkbtn" data-item="' + x.key + '">' + T("Aanpassen", "Change") + '<span class="sr"> ' + esc(say(x.short)) + "</span></button>") + "</li>"; }).join("") + "</ul>";
    var open = {}; $("res").querySelectorAll("details[id]").forEach(function (d) { open[d.id] = d.open; });
    $("park").appendChild($("pic"));
    $("res").innerHTML = ZT.answer({ title: esc(H.title(r, YEAR, ZT.lang())), text: lead, steps: steps,
      button: '<button type="button" class="btn primary" data-cal="">' + T("Herinner me volgend jaar", "Remind me next year") + "</button>",
      folds: [[T("Hoe rekenen we dit?", "How do we work this out?"), "<p>" + T("Jij kiest per punt het antwoord. Staat er niets meer open, dan is de check goed. ", "You choose the answer for each item. When nothing is left open, the check is good. ") +
          T('De <a href="../apparaten/#score">huisscore</a> bij Mijn huis is iets anders: die telt je papieren en onderhoudsdatums.', 'The <a href="../apparaten/#score">house score</a> in My house is something else: it counts your paperwork and service dates.') + "</p>" + mail(), "how"],
        todo.length && [T("Nog te doen (" + todo.length + ")", "Still to do (" + todo.length + ")"), list, "todo"], [T("Mijn kaart", "My card"), '<div id="slot"></div>', "mycard"],
        [T("Al je antwoorden", "All your answers"), answers, "answers"], [T("Verkoop je je huis?", "Selling your home?"), sale, "sale"]],
      again: EX ? "" : '<button type="button" class="rowbtn" data-restart>' + T("Opnieuw invullen", "Fill in again") + icon("arrow") + '</button><p class="hint" id="kept" role="status"></p>',
      cond: say(H.SELF) });
    $("slot").appendChild($("pic")); picture();
    Object.keys(open).forEach(function (id) { if ($(id)) $(id).open = open[id]; });
    $("res").querySelectorAll("[data-ex]").forEach(function (b) { b.hidden = !EX; });
  }
  function mail() {
    var on = (data.house || {}).homecheck_mail === "1";
    return '<p class="hint">' + (on ? T('De jaarlijkse mail staat aan. De datum schuift mee als je <a href="../apparaten/#mailrem">Apparaten</a> opent.', 'The yearly email is on. Its date moves along when you open <a href="../apparaten/#mailrem">Devices</a>.')
      : T('Liever een mail? Die zit in <a href="../plus/#apparaten">Plus</a> en zet je aan bij <a href="../apparaten/#mailrem">Apparaten</a>.', 'Rather have an email? That comes with <a href="../plus/#apparaten">Plus</a>; turn it on in <a href="../apparaten/#mailrem">Devices</a>.')) + "</p>";
  }

  // ------------------------------------------------------------ the picture, the paper and the calendar

  function example() {   // the De Vries family: two things left to do
    var items = {}; H.LIST.forEach(function (x) { items[x.key] = x.key === "dryer" ? "na" : x.key === "boiler" || x.key === "papers" ? "todo" : "ok"; });
    return { year: YEAR, at: V.iso(V.today()) + "T12:00:00.000Z", items: items };
  }
  function canShare() {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File([new Blob(["x"])], "a.png", { type: "image/png" })] })); } catch (e) { return false; }
  }
  function picture() {
    var c = mine(), s = C.share(c, ZT.lang(), EX), job = ++drawn, shareable = canShare();
    $("card").setAttribute("aria-label", C.words(s));
    blob = null;
    K.ready().then(function () {
      if (job !== drawn) return;
      C.paint($("card"), s, K.brush);
      $("card").toBlob(function (b) { if (job === drawn) blob = b; }, "image/png");   // made ahead: the share menu only opens straight from the tap
    });
    $("picunder").innerHTML = '<div class="acts">' + (shareable ? '<button type="button" class="btn ghost" data-pic="share">' + T("Deel mijn kaart", "Share my card") + "</button>" : "") +
        '<button type="button" class="btn ghost" data-pic="save">' + T("Bewaar als afbeelding", "Save as image") + "</button>" +
        '<a class="btn ghost" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(C.message(c, ZT.lang())) + '">' + T("Stuur via WhatsApp", "Send on WhatsApp") + "</a></div>" +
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

  // The screen for an item: its warning first, when it has one.
  function door(k) { return H.item(k).warn ? "warn-" + k : k; }
  function after(q) {      // after an answer: back to the result, or on to the next item that is still open
    if (/^warn-/.test(q)) return q.slice(5);
    var items = mine().items, from = H.LIST.indexOf(H.item(q)) + 1, n = H.LIST.length;
    if (!edit) for (var k = 0; k < n; k++) { var x = H.LIST[(from + k) % n]; if (!items[x.key]) return door(x.key); }
    edit = false; return "done";
  }
  function answer(q, a) { var items = JSON.parse(JSON.stringify(mine().items)); items[q] = a; put(items); }
  build();
  var tool = ZT.tool({
    name: "huischeck",
    base: function () { return !EX && H.result(mine().items).finished ? 3 : 1; },
    open: itemView, after: after,
    next: function (q) { if (!/^warn-/.test(q)) answer(q, $("a-" + q).value); },
    done: function (again) { draw(); tool.answer(again); },
    sample: function () { EX = true; draw(); tool.answer(); },
    clear: function () { EX = false; $("park").appendChild($("pic")); $("res").innerHTML = ""; draw(); }
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button"), d = b && b.dataset, open;
    if (!b) return;
    if (d.go === "next") {
      open = H.result(mine().items).open[0]; edit = false;
      if (open) tool.show(2, door(open)); else tool.answer();
    } else if (d.skip) { answer(d.skip, "skip"); var to = after(d.skip); if (to === "done") { draw(); tool.answer(); } else tool.show(2, to); }
    else if (d.item) { if (EX) return; edit = true; tool.show(2, door(d.item)); }
    else if ("cal" in d) calendar(d.cal);
    else if ("print" in d) window.print();
    else if ("restart" in d) {
      if (!confirm(T("Al je antwoorden van " + YEAR + " wissen en opnieuw beginnen?", "Delete all your answers for " + YEAR + " and start again?"))) return;
      put({}); $("park").appendChild($("pic")); $("res").innerHTML = ""; draw(); tool.show(1);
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
    if (!kept || !ready || busy || EX) return;
    var was = JSON.stringify(data), y = H.yearOf(V.today());
    S.load().then(function (v) {
      if (busy || dirty) return;
      data = v;
      if (JSON.stringify(data) === was && y === YEAR) return;
      if (y !== YEAR) YEAR = y;
      draw();
    }).catch(function () {});
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") refresh(); });
  addEventListener("pageshow", function (e) { if (e.persisted) refresh(); });

  (window.indexedDB ? S.load().then(adopt).catch(noStore) : Promise.resolve(noStore())).then(function () { ready = true; draw();
    if (/[?&](voorbeeld|example)\b/.test(location.search)) tool.sample(); else tool.start();
    ZT.onLang(function () { draw(); tool.paint(); });
  });
})();
