/* Today's tip, the weekly streak and "beat last month" (zontijd.nl/vandaag/). The sums are in
   assets/engage.js. Everything the visitor picks or fills in stays in localStorage (zt-today). */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var E = window.ZTEngage, C = window.ZTCalc, D = null, P = {};
  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var num = function (x, d) { return (+x).toLocaleString(loc(), { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
  var eur = function (x) { return "€" + num(x, 2); };
  var read = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null") || {}; } catch (e) { return {}; } };

  var bill = read("zt-contract"), S = read("zt-today");
  S.done = S.done || {}; S.months = S.months || {};
  if (!S.kind) S.kind = bill.type === "dynamic" || bill.type === "tou" ? bill.type : "fixed";
  if (S.solar == null) S.solar = !!bill.solar;
  if (!Array.isArray(S.loads)) S.loads = ["dish", "wash"].concat(bill.ev ? ["car"] : []);
  function keep() { try { localStorage.setItem("zt-today", JSON.stringify(S)); } catch (e) {} }

  // ------------------------------------------------------------ the tip
  /* What a kWh costs you, and what you get for one sent back: your own contract, else a typical fixed one. */
  function rates() {
    var own = E.contractOf(bill, D.switch.tax) || {}, fixed = D.offers.filter(function (o) { return o.kind === "fixed1"; }).sort(function (a, b) { return a.kwh - b.kwh; });
    var mid = fixed[Math.floor(fixed.length / 2)], same = own.type === S.kind;
    return { buy: own.kwh || mid.kwh, sell: own.kwh && own.feed != null ? own.feed : mid.feed, markup: same ? own.markup : null, high: same ? own.high : null, low: same ? own.low : null };
  }
  /* 24 all-in prices for a day, and whether they are the real ones. */
  function prices(date, r) {
    var real = P[E.iso(date)], m = real;
    if (!m) {
      var raw = C.typicalMarket(date.getMonth() + 1).slice(0, 24), k = D.switch.market_avg / (raw.reduce(function (s, x) { return s + x; }, 0) / 24);
      m = raw.map(function (x) { return x * k; });
    }
    return { p: E.allIn(m, D.switch, r.markup), real: !!real };
  }
  var clock = function (h) { return (h < 10 ? "0" : "") + (h % 24) + ":00"; };
  var HABIT = {
    line: ["Hang de was vandaag aan het rek", "Hang the washing out today", "Eén droogbeurt minder. De droger is een van de grootste stroomverbruikers in huis.", "One dryer run less. The dryer is one of the biggest power users at home."],
    shower: ["Zet een timer: vandaag 5 minuten douchen", "Set a timer: a 5-minute shower today", "Gemiddeld douchen we 7,4 minuten. Terug naar 5 scheelt volgens Milieu Centraal ongeveer €36 per persoon per jaar.", "The Dutch average is 7.4 minutes. Going down to 5 saves about €36 per person a year, according to Milieu Centraal."],
    eco: ["Kies vandaag het eco-programma", "Pick the eco programme today", "Het duurt langer, maar het water wordt minder heet. Dat scheelt ongeveer 30% stroom.", "It takes longer, but the water gets less hot. That saves about 30% of the power."],
    cold: ["Was vandaag op 30 graden", "Wash at 30 degrees today", "Bijna alle stroom van een was gaat naar het verwarmen van het water. Voor gewone was is 30 graden genoeg.", "Nearly all the power in a wash goes into heating the water. For ordinary laundry 30 degrees is enough."],
    nineteen: ["Zet de thermostaat vandaag op 19", "Set the thermostat to 19 today", "En een uur voor je naar bed gaat op 15 graden (met vloerverwarming 17 of 18). Je huis blijft nog even warm.", "And to 15 degrees an hour before bed (17 or 18 with underfloor heating). Your home stays warm for a while."],
    standby: ["Zoek één apparaat dat voor niets aanstaat", "Find one device that's on for nothing", "Een tweede koelkast, een oude settopbox of een lader. Wat dag en nacht aanstaat, telt op.", "A second fridge, an old TV box or a charger. Whatever is on day and night adds up."]
  };
  function drawTip() {
    if (!D) return;
    var now = new Date(), r = rates(), today = E.iso(now), pr = prices(now, r), net = now < new Date(2027, 0, 1);
    var n = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 864e5);
    var o = { kind: S.kind, solar: S.solar, loads: S.loads, gas: !(bill.gas !== "" && bill.gas != null && +bill.gas === 0) };
    var t = E.tip(o, n, now.getHours(), pr.p, r), L = E.LOADS[t.load], name = L && T(L.nl, L.en), head, body, strip = "", icon = L ? L.icon : t.icon || "sun", when = T("Vandaag", "Today");
    if (t.type === "tomorrow") {   // too late for a run today: look at tomorrow
      var tm = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1); pr = prices(tm, r); when = T("Morgen", "Tomorrow");
      t = E.tip(o, n + 1, 0, pr.p, r); L = E.LOADS[t.load]; name = T(L.nl, L.en); icon = L.icon;
    }
    if (t.type === "price") {
      head = t.flat ? T("Zet " + name + " aan wanneer het jou uitkomt", "Run " + name + " whenever it suits you") : T("Zet " + name + " aan om " + clock(t.start), "Start " + name + " at " + clock(t.start));
      body = t.flat ? T("De prijzen liggen dicht bij elkaar, dus het moment maakt weinig uit. Een rustige dag.", "Prices are close together, so the moment hardly matters. A quiet day.")
        : T("Tussen " + clock(t.start) + " en " + clock(t.end) + " is stroom het goedkoopst" + (when === "Vandaag" && now.getHours() > 6 ? " van wat er nog komt" : "") + ". Vergeleken met aanzetten om 18:00.", "Between " + clock(t.start) + " and " + clock(t.end) + " power is cheapest" + (when === "Today" && now.getHours() > 6 ? " of what's still to come" : "") + ". Compared with starting at 18:00.");
      if (!pr.real) body += " " + T("De prijzen van deze dag hebben we nog niet; dit is een gewone dag in deze maand.", "We don't have this day's prices yet; this is a typical day for this month.");
      var lo = Math.min(0, Math.min.apply(null, pr.p)), hi = Math.max.apply(null, pr.p);
      strip = '<div><div class="strip" role="img" aria-label="' + T("Stroomprijs per uur, goedkoopste uren gemarkeerd", "Power price per hour, cheapest hours marked") + '">' + pr.p.map(function (x, h) {
        return '<i class="' + (!t.flat && h >= t.start && h < t.end ? "on" : "") + '" style="height:' + Math.max(4, ((x - lo) / (hi - lo || 1)) * 100).toFixed(0) + '%" title="' + clock(h) + " · " + eur(x) + '/kWh"></i>';
      }).join("") + '</div><div class="hours"><span>00:00</span><span>12:00</span><span>24:00</span></div></div>';
    } else if (t.type === "sun") {
      head = T("Zet " + name + " aan rond 12:00", "Start " + name + " around 12:00");
      body = T("Dan gebruik je de stroom van je eigen dak.", "That way you use the power from your own roof.") + " " +
        (net ? T("Tot 1 januari streep je teruglevering nog weg en maakt het moment voor je rekening niets uit. Daarna wel, dus dit is een mooie week om te oefenen.", "Until 1 January what you send back still offsets what you buy, so the moment doesn't change your bill. After that it does, so this is a good week to practise.")
          : T("Terugleveren brengt sinds 2027 weinig op; zelf gebruiken scheelt het meest op een zonnige dag.", "Sending power back earns little since 2027; using it yourself saves most on a sunny day.")) +
        (t.late && !net ? " " + T("Vandaag al voorbij? Zet hem klaar voor morgen.", "Too late today? Set it up for tomorrow.") : "");
      if (net) t.save = null;
    } else if (t.type === "night") {
      head = T("Zet " + name + " aan na 23:00", "Start " + name + " after 23:00");
      body = T("Dan geldt bij de meeste leveranciers het daltarief, tot 07:00. In het weekend vaak de hele dag. Kijk op je contract welke uren bij jou gelden.", "Most suppliers charge the off-peak rate from then until 07:00, and often all weekend. Check your contract for your own hours.");
    } else {
      var H = HABIT[t.key]; head = T(H[0], H[1]); body = T(H[2], H[3]);
    }
    var is = S.done[today] != null, save = t.save != null && t.save >= 0.05 && !t.flat ? t.save : null;
    $("tip").innerHTML = '<span class="k">' + ZT.icon(icon) + (when === "Vandaag" || when === "Today" ? T("Tip van vandaag", "Today's tip") : T("Voor morgen", "For tomorrow")) + "</span><h2>" + head + "</h2><p>" + body + "</p>" + strip +
      (save ? '<span class="badge yes save">' + ZT.icon("euro") + T("Scheelt ongeveer ", "Saves about ") + eur(save) + "</span>" : "") +
      '<div class="foot2"><button type="button" class="btn ' + (is ? "done" : "primary") + '" id="did" aria-pressed="' + is + '">' + ZT.icon("check") + (is ? T("Gedaan, tot morgen", "Done, see you tomorrow") : T("Doe ik", "I'll do it")) + "</button></div>";
    $("did").addEventListener("click", function () {
      if (S.done[today] != null) delete S.done[today]; else S.done[today] = save ? Math.round(save * 100) / 100 : 0;
      keep(); drawTip(); drawStreak(); drawMonths(); $("did").focus();
    });
  }

  function drawStreak() {
    var s = E.streak(S.done, new Date()), days = T("ma di wo do vr za zo", "Mo Tu We Th Fr Sa Su").split(" "), left = s.goal - s.here;
    $("streak").innerHTML = "<h3>" + T("Je reeks", "Your streak") + '</h3><div class="big">' + s.weeks + " <small>" + (s.weeks === 1 ? T("week op rij", "week in a row") : T("weken op rij", "weeks in a row")) + "</small></div>" +
      '<ul class="dots">' + s.week.map(function (d, i) { return '<li class="' + (d.done ? "on " : "") + (d.today ? "now" : "") + '"><i>' + (d.done ? ZT.icon("check") : "") + "</i>" + days[i] + (d.done ? '<span class="sr"> ' + T("gedaan", "done") + "</span>" : "") + "</li>"; }).join("") + "</ul>" +
      '<p class="muted small">' + (left > 0 ? T("Nog " + left + (left === 1 ? " tip" : " tips") + " en deze week telt mee.", left + (left === 1 ? " more tip" : " more tips") + " and this week counts.") : T("Deze week telt mee. Mooi!", "This week counts. Nice!")) + "</p>" +
      (s.total ? '<p class="small"><b>' + s.total + (s.total === 1 ? T(" tip gedaan", " tip done") : T(" tips gedaan", " tips done")) + "</b>" + (s.saved >= 0.05 ? T(", samen ongeveer ", ", together about ") + eur(s.saved) + T(" bespaard", " saved") : "") + "</p>" : "");
  }

  // ------------------------------------------------------------ months
  var mname = function (k, long) { return new Date(+k.slice(0, 4), +k.slice(5) - 1, 1).toLocaleDateString(loc(), { month: long ? "long" : "short", year: "numeric" }); };
  function monthOptions() {
    var now = new Date(), was = $("month").value, h = "";
    for (var i = 1; i <= 13; i++) { var d = new Date(now.getFullYear(), now.getMonth() - i, 1), k = E.iso(d).slice(0, 7); h += '<option value="' + k + '">' + mname(k, true) + "</option>"; }
    $("month").innerHTML = h; if (was) $("month").value = was;
  }
  var BADGE = {
    start: ["star", "Eerste maand", "First month", "Vul een maand in", "Fill in a month"],
    power: ["bolt", "Minder stroom", "Less power", "Versla een maand met stroom", "Beat a month on power"],
    gas: ["flame", "Minder gas", "Less gas", "Versla een maand met gas", "Beat a month on gas"],
    ten: ["trenddown", "10% eraf", "10% off", "10% onder je vorige maand", "10% below your last month"],
    three: ["shield", "Drie op rij", "Three in a row", "Drie maanden achter elkaar beter", "Three better months running"],
    weeks: ["sun", "Vier weken tips", "Four weeks of tips", "Een reeks van vier weken", "A four-week streak"]
  };
  function drawMonths() {
    var rows = E.months(S.months, { solar: !!bill.solar, imp: +bill.imp, exp: +bill.exp }), cell = function (r, f, u) {
      var v = r.now[f]; if (v == null) return "<td></td>";
      var p = r[f], win = p != null && p <= -E.WIN;
      return "<td>" + num(v) + " " + u + (p == null ? "" : '<small class="' + (win ? "win" : "") + '">' + (win ? Math.abs(p) + "% " + T("beter", "better") : p < E.WIN ? T("gelijk", "level") : p + "% " + T("meer", "more")) + "</small>") + "</td>";
    };
    $("mlist").innerHTML = rows.length ? '<table class="tab"><thead><tr><th>' + T("Maand", "Month") + "</th><th>" + T("Stroom", "Power") + '</th><th>Gas</th><th><span class="sr">' + T("Wissen", "Delete") + "</span></th></tr></thead><tbody>" + rows.slice().reverse().map(function (r) {
      return "<tr><td>" + mname(r.key) + "</td>" + cell(r, "power", "kWh") + cell(r, "gas", "m³") + '<td><button type="button" data-del="' + r.key + '" aria-label="' + T("Wis ", "Delete ") + mname(r.key, true) + '">' + ZT.icon("x") + "</button></td></tr>";
    }).join("") + '</tbody></table><p class="hint" style="margin-top:12px">' + T("Vergeleken met de maand ervoor, na correctie voor een gewoon seizoen. Een extra koude of zachte maand halen we er niet uit.", "Compared with the month before, corrected for a normal season. An unusually cold or mild month is not taken out.") + "</p>"
      : '<h3 style="margin-bottom:6px">' + T("Nog geen maanden", "No months yet") + '</h3><p class="muted">' + T("Vul er twee achter elkaar in, dan zie je meteen of je beter deed.", "Fill in two in a row and you see right away whether you did better.") + "</p>";
    $("badges").innerHTML = E.badges(rows, E.streak(S.done, new Date())).map(function (b) {
      var x = BADGE[b.key]; return '<li class="' + (b.got ? "got" : "") + '">' + ZT.icon(x[0]) + "<b>" + T(x[1], x[2]) + "</b>" + (b.got ? T("Gehaald", "Earned") : T(x[3], x[4])) + "</li>";
    }).join("");
  }
  $("mform").addEventListener("submit", function (e) {
    e.preventDefault();
    var v = function (id, max) { var x = $(id).value.trim(); return x === "" ? null : +x >= 0 && +x <= max ? +x : NaN; }, p = v("mp", 10000), g = v("mg", 3000), bad = (p == null && g == null) || p !== p || g !== g;
    $("merr").hidden = !bad; $("merr").textContent = bad ? T("Vul je stroom of je gas van deze maand in (een getal, 0 of hoger).", "Fill in this month's power or gas (a number, 0 or higher).") : "";
    if (bad) return;
    S.months[$("month").value] = { power: p, gas: g }; $("mp").value = $("mg").value = ""; keep(); drawMonths();
  });
  $("mlist").addEventListener("click", function (e) { var b = e.target.closest("[data-del]"); if (b) { delete S.months[b.dataset.del]; keep(); drawMonths(); } });
  $("forget").addEventListener("click", function () {
    if (!confirm(T("Je reeks en maanden wissen?", "Delete your streak and months?"))) return;
    S.done = {}; S.months = {}; keep(); draw();
  });

  // ------------------------------------------------------------ choices
  document.querySelectorAll("#kind input").forEach(function (i) { i.checked = i.value === S.kind; i.addEventListener("change", function () { S.kind = i.value; keep(); drawTip(); }); });
  document.querySelectorAll("#have input").forEach(function (i) {
    i.checked = i.value === "solar" ? S.solar : S.loads.indexOf(i.value) >= 0;
    i.addEventListener("change", function () {
      if (i.value === "solar") S.solar = i.checked;
      else S.loads = Object.keys(E.LOADS).filter(function (k) { return document.querySelector('#have input[value="' + k + '"]').checked; });
      keep(); drawTip();
    });
  });
  function draw() {
    $("date").textContent = new Date().toLocaleDateString(loc(), { weekday: "long", day: "numeric", month: "long" });
    var s = read("zt-score").s;
    $("scoreT").textContent = s > 0 ? T("Je huisscore: " + s + " van 100", "Your house score: " + s + " out of 100") : T("Hoe goed is jouw huis op orde?", "How well is your house in order?");
    monthOptions(); drawTip(); drawStreak(); drawMonths();
  }
  ZT.onLang(draw);
  var get = function (u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); };
  Promise.all([get("../check/data.json"), get("prices.json").catch(function () { return {}; })]).then(function (x) { D = x[0]; P = x[1].days || {}; drawTip(); })
    .catch(function () { $("tip").innerHTML = "<p>" + T("De tip kon niet laden. Ververs de pagina.", "The tip couldn't load. Refresh the page.") + "</p>"; });
})();
