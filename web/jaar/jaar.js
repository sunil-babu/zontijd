/* "Your energy year" (zontijd.nl/jaar/): three numbers from the yearly bill -> a card to share and the
   comparison with homes like yours. The numbers are the same ones the contract check uses, so they are
   kept in the same place (localStorage zt-contract; the kind of home in zt-year). Nothing is sent.
   They can also come from the visitor's own meter: a CSV file, or the button on their own ZonTijd phone or Pi
   (yearcard.py), which puts them behind the # of the link. Those are kept in zt-year as "live", and an estimate
   never replaces the numbers of a bill in zt-contract. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var E = window.ZTEngage, K = window.ZTCard, D = null, live = null, cur = null, blob = null, drawn = 0, have = false, shareable = false;
  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var num = function (x) { return Math.round(x).toLocaleString(loc()); };
  var read = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null") || {}; } catch (e) { return {}; } };
  var write = function (k, o) { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} };

  function err(t) { $("err").hidden = !t; $("err").textContent = t || ""; }
  function show() { $("expBox").hidden = !$("solar").checked; }
  function pick(id, on) { $(id).checked = !!on; $(id).dataset.picked = "1"; }
  function fields() {
    var v = function (id) { var x = $(id).value.trim(); return x === "" ? null : +x; };
    return { imp: v("imp"), gas: v("gas"), exp: $("solar").checked ? v("exp") : 0, solar: $("solar").checked, ev: $("ev").checked };
  }
  // The card and the note about the numbers stay the same boxes while the answer around them is written again.
  function park() { ["cardbox", "basis"].forEach(function (id) { document.querySelector("main > [hidden]:not(.step)").appendChild($(id)); }); }
  function load() {
    var y = read("zt-year"), c = read("zt-contract");
    live = y.live || null;
    if (live) c = { imp: live.imp != null ? live.imp : c.imp, exp: live.exp != null ? live.exp : c.exp, gas: live.gas != null ? live.gas : c.gas,
      solar: live.imp != null ? live.exp > 0 : c.solar, ev: live.ev };
    ["imp", "exp", "gas"].forEach(function (k) { $(k).value = c[k] != null ? c[k] : ""; });
    if (c.imp != null && c.imp !== "") { pick("solar", c.solar); pick("ev", c.ev); }
    if (E.BENCH.homes[y.home]) $("home").value = y.home;
    $("exact").checked = !!y.exact;
    show(); source();
    return !!(c.imp && c.gas !== "" && c.gas != null && y.home);
  }
  function keep(b) {
    var c = read("zt-contract"), mine = function (k) { return !(live && live.est && live[k] != null); };   // an estimate stays out of zt-contract
    if (live) live.ev = b.ev;
    if (mine("gas")) c.gas = String(b.gas);
    if (mine("imp")) { c.imp = String(b.imp); c.exp = b.solar ? String(b.exp) : ""; c.solar = b.solar; }
    c.ev = b.ev; c.type = c.type || "unknown";
    write("zt-contract", c);
    write("zt-year", { home: $("home").value, exact: $("exact").checked, live: live || undefined });
  }

  // ---------------------------------------------------------- numbers from the visitor's own meter
  /* live: {imp, exp, gas (only what is known), ev, est (fewest days behind an estimate, 0 = none), measured, bill: what else is in there} */
  function setLive(n) {
    var y = read("zt-year"); n.ev = !!(n.ev || read("zt-contract").ev); y.live = n; write("zt-year", y);
    err("");
    if (load()) return tool.done();
    tool.show(2, !$("home").value ? "home" : $("imp").value === "" ? "imp" : "gas");   // something is still missing: ask only that
  }
  function source() {
    $("src").hidden = !live;
    if (!live) return;
    var c = read("zt-contract"), got = [live.imp != null ? T("stroom", "power") : "", live.gas != null ? "gas" : ""].filter(Boolean).join(T(" en ", " and "));
    $("srcText").textContent = T("Ingevuld uit je eigen meter: ", "Filled in from your own meter: ") + got + ". " +
      (live.est ? T("Dit is een schatting voor een heel jaar uit " + live.est + " dagen meterdata; dat staat ook op je kaart. Je jaarafrekening is nauwkeuriger zolang je nog geen heel jaar hebt gemeten.",
          "This is an estimate for a whole year from " + live.est + " days of meter data, and your card says so. Your yearly bill is more accurate until you have measured a whole year.")
        : live.measured && live.bill ? T("Deels gemeten in de laatste 12 maanden, deels van je jaarafrekening.", "Partly measured over the last 12 months, partly from your yearly bill.")
          : live.measured ? T("Dit is je gemeten verbruik van de laatste 12 maanden.", "This is your measured use over the last 12 months.")
          : T("Deze getallen komen van je jaarafrekening.", "These numbers come from your yearly bill.")) +
      ($("imp").value === "" || $("gas").value === "" ? " " + T("Vul de rest zelf in.", "Fill in the rest yourself.") : "");
    $("useBill").hidden = !(live.est && c.imp);
  }
  function typed() {   // the visitor changes a number: it is no longer what the meter said
    if (!live) return;
    live = null; var y = read("zt-year"); delete y.live; write("zt-year", y); source();
  }
  /* The link from the phone or Pi: /jaar/#live=1&imp=..&exp=..&power=est&pd=22&gas=..&gasfrom=bill&gd=0&ev=1 */
  function fromLink() {
    if (!/^#live=1(&|$)/.test(location.hash)) return null;
    var q = new URLSearchParams(location.hash.slice(1)), n = { est: 0, measured: false }, days = [];
    history.replaceState(null, "", location.pathname + location.search);   // don't leave the numbers in the address bar
    var v = function (k, max) { var x = q.get(k); return x !== null && /^\d{1,6}$/.test(x) && +x <= max ? +x : null; };
    var basis = function (k, d) { var b = q.get(k); if (b === "measured") n.measured = true; else if (b === "bill") n.bill = true; else days.push(v(d, 366) || 1); };
    if (v("imp", 100000) != null) { n.imp = v("imp", 100000); n.exp = v("exp", 100000) || 0; basis("power", "pd"); }
    if (v("gas", 20000) != null) { n.gas = v("gas", 20000); basis("gasfrom", "gd"); }
    if (n.imp == null && n.gas == null) return null;
    n.est = days.length ? Math.min.apply(null, days) : 0; n.ev = q.get("ev") === "1";
    return n;
  }
  function fromFiles(texts) {
    var elec = null, gas = null, bad = null, n = { est: 0, measured: true }, days = [];
    texts.forEach(function (t) {
      try {
        var p = ZTReport.parse(t), into = p.gas ? (gas = gas || new Map()) : (elec = elec || new Map());
        p.hours.forEach(function (x, k) { if (!into.has(k)) into.set(k, x); });
      } catch (e) { bad = bad || e; }
    });
    if (elec) try {
      var i = ZTReport.buildYear(elec, D, null).info;
      n.imp = Math.round(i.imp); n.exp = Math.round(i.exp);
      if (i.realDays < 330) days.push(i.realDays);
    } catch (e) { bad = bad || e; }
    if (gas) try { var g = ZTReport.gasYear(gas); n.gas = g.m3; if (g.estimated) days.push(g.days); } catch (e) { bad = bad || e; }
    if (n.imp == null && n.gas == null) {
      return err(bad && bad.code === "short" ? T("In dit bestand staan te weinig dagen: er zijn minstens 28 dagen nodig.", "This file has too few days: at least 28 are needed.")
        : bad && (bad.code === "daily" || bad.code === "coarse") ? T("Dit bestand heeft geen waarden per uur of kwartier. Kies bij het exporteren uur of kwartier.", "This file has no hourly or 15-minute values. Pick hourly or 15 minutes when you export.")
          : T("We konden dit bestand niet lezen. Kies een CSV met je verbruik per uur of kwartier.", "We couldn't read this file. Pick a CSV with your use per hour or 15 minutes."));
    }
    n.est = days.length ? Math.min.apply(null, days) : 0; if (n.est) n.measured = false;
    setLive(n);
    if (bad) err(T("Een van je bestanden konden we niet lezen; de rest is wel gebruikt.", "We couldn't read one of your files; the others were used."));
  }

  // The sums for these answers. The example never looks at what this browser has kept.
  function make() {
    var ex = tool.isSample(), home = $("home").value, b = fields();
    var cmp = E.compare(b, home), x = { b: b, home: home, cmp: cmp, persona: E.persona(b, cmp), lost: null, src: ex ? null : live };
    if (D) {
      // The same sums as the contract check: your own rates if you gave them there, else a typical fixed contract.
      var own = ex ? null : E.contractOf(read("zt-contract"), D.switch.tax), ok = own && ZTReport.validOwn(own);
      try {
        var r = ZTReport.report(ZTReport.billYear(b, D), D, { current: ok ? own : "unknown", gasM3: b.gas, gasPrice: 0, heat: "gas" });
        x.lost = b.solar ? r.lost : null; x.own = !!ok;
        var o = r.currentOffer;
        x.pKwh = ok ? (own.type === "tou" ? (own.high + own.low) / 2 : own.type === "dynamic" ? D.switch.market_avg * 1.21 + D.switch.tax + (own.markup || 0.02) : own.kwh) : o.kwh;
        x.pGas = b.gas > 0 ? r.current.gas / b.gas : (o.gas || 0);
      } catch (e) { x.lost = null; }
    }
    cur = x; if (!ex) { keep(b); have = true; }
    render();
  }

  function bar(cls, label, value, unit, max, me) {
    return '<div class="bar' + (me ? " me" : "") + '" title="' + label + ": " + num(value) + " " + unit + '"><div class="top2"><span>' + label + "</span><b>" + num(value) + " " + unit + '</b></div><i class="' + cls + '" style="width:' + Math.max(0, (value / max) * 100).toFixed(1) + '%"></i></div>';
  }
  function render() {
    if (!cur) return;
    var x = cur, job = ++drawn, ex = tool.isSample();
    park();
    $("card").setAttribute("aria-label", (ex ? T("Voorbeeldkaart. ", "Example card. ") : "") + K.words(x));
    K.ready().then(function () {
      if (job !== drawn) return;
      K.draw($("card"), x, { year: E.cardYear(new Date()), exact: !ex && $("exact").checked, example: ex });
      blob = null;
      $("card").toBlob(function (b) { if (job === drawn) blob = b; }, "image/png");
    });
    var file = null; try { file = new File([new Blob(["x"])], "a.png", { type: "image/png" }); } catch (e) {}
    shareable = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
    $("save2").hidden = !shareable;
    $("wa").href = "https://wa.me/?text=" + encodeURIComponent(message());
    var c = x.cmp, h = c.avg, mine = T("Jij", "You"), avg = T("Gemiddelde ", "Average ") + T(h.nl, h.en), who = T(h.nls, h.ens);
    if (ZT.lang() === "nl" && (x.home === "flat" || x.home === "detached")) avg = "Gemiddeld " + h.nl;
    var mg = Math.max(c.gas, h.gas), mp = Math.max(c.power, h.power);
    var like = '<div class="like"><h3>Gas</h3><p>' + line(c.gasPct, x.b.gas > 0) + '</p><div class="bars">' + bar("g", mine, c.gas, "m³", mg, true) + bar("g", avg, h.gas, "m³", mg) + "</div>" +
      "<h3>" + T("Stroom van het net", "Power from the grid") + "</h3><p>" + line(c.powerPct, true) + '</p><div class="bars">' + bar("p", mine, c.power, "kWh", mp, true) + bar("p", avg, h.power, "kWh", mp) + "</div></div>";
    var m = x.pKwh ? ((c.power - h.power) * x.pKwh + (c.gas - h.gas) * x.pGas) / 12 : null, same = m == null || Math.abs(m) < 3;
    $("money").textContent = m == null ? "" : (x.own ? T("Het bedrag is een schatting, voor allebei met jouw eigen tarieven", "The amount is an estimate, using your own rates for both") : T("Het bedrag is een schatting, voor allebei met de prijs van een gewoon vast contract", "The amount is an estimate, using a typical fixed contract's price for both")) +
      (x.b.solar ? T(". Wat je teruglevert telt hier niet mee.", ". What you send back is not counted here.") : ".");
    $("res").innerHTML = ZT.answer({
      title: m == null ? T("Dit is jouw energiejaar", "This is your energy year") : same ? T("Jouw huis doet het gemiddeld", "Your home is about average") : m < 0 ? T("Jouw huis doet het goed", "Your home is doing well") : T("Jouw huis gebruikt meer dan gemiddeld", "Your home uses more than average"),
      pre: same ? "" : T("ongeveer", "about"), amount: same ? "" : "€" + num(Math.abs(m)), unit: m < 0 ? T("per maand minder", "less a month") : T("per maand meer", "more a month"),
      text: m == null ? line(c.powerPct, true) : same ? T("Je betaalt ongeveer evenveel voor je verbruik als gemiddelde " + who + ".", "You pay about the same for your usage as average " + who + ".") : T("Dat is vergeleken met gemiddelde " + who + ".", "That is compared with average " + who + "."),
      steps: [[T("Deel of bewaar je kaart", "Share or save your card"), T("Er staan geen naam en geen adres op.", "It has no name and no address.")],
        [T("Kijk of je contract nog past", "Check if your contract still fits"), '<a href="../contract/">' + T("Doe de contractcheck", "Do the contract check") + "</a>"],
        [T("Doe elke dag een kleine tip", "Do one small tip a day"), '<a href="../vandaag/">' + T("Bekijk de tip van vandaag", "See today’s tip") + "</a>"]],
      button: '<button type="button" class="btn primary" id="' + (shareable ? "share" : "save") + '">' + (shareable ? T("Deel mijn kaart", "Share my card") : T("Bewaar mijn kaart", "Save my card")) + "</button>",
      folds: [[T("Hoe rekenen we dit?", "How do we work this out?"), '<div id="slotB"></div>', "how"], [T("Mijn kaart", "My card"), '<div id="slotC"></div>', "mycard"], [T("Huizen zoals dat van jou", "Homes like yours"), like, "like"]],
      cond: T("Dit is een schatting. Het CBS telt niet mee hoe groot je huis is en hoeveel mensen er wonen.", "This is an estimate. The averages from CBS (Statistics Netherlands) don’t count how big your home is or how many people live there.")
    });
    $("slotB").appendChild($("basis")); $("slotC").appendChild($("cardbox")); $("mycard").open = true;
    $("res").querySelectorAll("[data-ex]").forEach(function (b) { b.hidden = !ex; });
  }
  function line(p, any) {
    if (!any) return T("Je gebruikt geen gas.", "You use no gas.");
    if (Math.abs(p) <= 2) return T("Ongeveer gelijk aan het gemiddelde.", "About the same as average.");
    return Math.abs(p) + "% " + (p < 0 ? T("minder dan gemiddeld", "less than average") : T("meer dan gemiddeld", "more than average")) + ".";
  }
  function message() { return K.words(cur) + " " + T("En jouw huis? ", "And your home? ") + "https://zontijd.nl/jaar/"; }

  var tool = ZT.tool({
    name: "jaar",
    base: function () { return have ? 3 : 1; },   // the numbers are already known: open on the answer
    check: function (q) { return q === "ev" && !$("ev").dataset.picked ? T("Kies ja of nee.", "Pick yes or no.") : ZTEnergy.check(q); },
    changed: show,
    done: function (again) { if (ZTEnergy.stop(tool, ZTEnergy.USE.slice(0, 2))) return; data.then(function () { make(); tool.answer(again); }); },
    sample: function () {
      var u = ZTExample.use;
      $("home").value = u.home; $("imp").value = u.imp; $("exp").value = u.exp; $("gas").value = u.gas; pick("solar", true); pick("ev", false);
      show(); data.then(function () { make(); tool.answer(); });
    },
    clear: function (all) {
      $("form").reset(); ["solar", "ev", "home"].forEach(function (id) { delete $(id).dataset.picked; }); cur = null; park(); $("res").innerHTML = "";
      if (all) { have = false; live = null; try { localStorage.removeItem("zt-contract"); localStorage.removeItem("zt-year"); } catch (e) {} }
      else if (load() && D) make();
      source(); show();
    }
  });
  tool.done = function () { data.then(function () { make(); tool.answer(); }); };
  $("form").addEventListener("change", function (e) { if (e.isTrusted && e.target.name === "yn-solar") typed(); });
  ["imp", "exp", "gas"].forEach(function (k) { $(k).addEventListener("input", function () { if (live && live[k] != null) typed(); }); });
  $("useBill").addEventListener("click", function () { typed(); if (load()) make(); });
  $("file").addEventListener("change", function () {
    var files = Array.prototype.slice.call(this.files || []); this.value = "";
    if (!files.length) return;
    if (files.some(function (f) { return f.size > 40e6; })) return err(T("Dit bestand is te groot (meer dan 40 MB).", "This file is too big (over 40 MB)."));
    Promise.all(files.map(function (f) { return f.text(); }).concat(data)).then(function (t) { fromFiles(t.slice(0, -1)); })
      .catch(function () { err(T("We konden dit bestand niet lezen.", "We couldn't read this file.")); });
  });
  $("exact").addEventListener("change", function () { if (cur) { if (!tool.isSample()) keep(cur.b); render(); } });
  var FILE = "zontijd-energiejaar.png";
  function save() {
    if (!blob) return;
    var a = document.createElement("a"), u = URL.createObjectURL(blob);
    a.href = u; a.download = FILE; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  }
  document.addEventListener("click", function (e) {
    if (e.target.closest("#save,#save2")) save();
    if (!e.target.closest("#share") || !blob) return;
    navigator.share({ files: [new File([blob], FILE, { type: "image/png" })], text: message() }).catch(function (x) { if (x && x.name !== "AbortError") save(); });
  });
  ZT.onLang(function () { source(); render(); });
  var auto = false, start = fromLink(), data = fetch("../check/data.json").then(function (r) { return r.json(); }).then(function (d) { D = d; }).catch(function () {});
  if (!start) {
    // Newer numbers from the contract check win over an older measured year. An estimate was never copied there.
    var y0 = read("zt-year"), c0 = read("zt-contract"), l0 = y0.live;
    if (l0 && !l0.est && ["imp", "gas"].some(function (k) { return l0[k] != null && String(l0[k]) !== String(c0[k]); })) { delete y0.live; write("zt-year", y0); }
    auto = load();
  }
  data.then(function () {
    var st = history.state && history.state.zts;
    if (auto && !(st && st.s === 2)) {   // known numbers win from an older half-finished form
      var d = read("zt-draft"); if (d.jaar) { delete d.jaar; write("zt-draft", d); }
      make();
    }
    if (start) { tool.start(); setLive(start); }
    else if (/[?&](voorbeeld|example)\b/.test(location.search)) tool.sample();
    else tool.start();
  });
  addEventListener("hashchange", function () { var n = fromLink(); if (n) setLive(n); });
})();
