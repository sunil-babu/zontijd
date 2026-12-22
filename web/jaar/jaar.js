/* "Your energy year" (zontijd.nl/jaar/): three numbers from the yearly bill -> a card to share and the
   comparison with homes like yours. The numbers are the same ones the contract check uses, so they are
   kept in the same place (localStorage zt-contract; the kind of home in zt-year). Nothing is sent. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var E = window.ZTEngage, K = window.ZTCard, D = null, cur = null, blob = null, drawn = 0;
  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var num = function (x) { return Math.round(x).toLocaleString(loc()); };
  var read = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null") || {}; } catch (e) { return {}; } };
  var write = function (k, o) { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} };

  // A made-up home, shown until the visitor fills in their own.
  var EX = { b: { imp: 2350, exp: 1900, gas: 640, solar: true, ev: false }, home: "terraced", lost: 480 };
  EX.cmp = E.compare(EX.b, EX.home); EX.persona = E.persona(EX.b, EX.cmp);

  function err(t) { $("err").hidden = !t; $("err").textContent = t || ""; }
  function show() { $("expBox").hidden = !$("solar").checked; }
  function fields() {
    var v = function (id) { var x = $(id).value.trim(); return x === "" ? null : +x; };
    return { imp: v("imp"), gas: v("gas"), exp: $("solar").checked ? v("exp") : 0, solar: $("solar").checked, ev: $("ev").checked };
  }
  function load() {
    var c = read("zt-contract"), y = read("zt-year");
    ["imp", "exp", "gas"].forEach(function (k) { if (c[k] != null) $(k).value = c[k]; });
    $("solar").checked = !!c.solar; $("ev").checked = !!c.ev;
    if (E.BENCH.homes[y.home]) $("home").value = y.home;
    $("exact").checked = !!y.exact;
    $("forget").hidden = !(c.imp || y.home);
    show();
    return !!(c.imp && c.gas !== "" && c.gas != null && y.home);
  }
  function keep(b) {
    var c = read("zt-contract");
    ["imp", "gas"].forEach(function (k) { c[k] = String(b[k]); });
    c.exp = b.solar ? String(b.exp) : ""; c.solar = b.solar; c.ev = b.ev; c.type = c.type || "unknown";
    write("zt-contract", c);
    write("zt-year", { home: $("home").value, exact: $("exact").checked });
    $("forget").hidden = false;
  }

  function make(scroll) {
    err("");
    var home = $("home").value, b = fields();
    if (!home) return err(T("Kies eerst wat voor huis je hebt.", "First pick what kind of home you have."));
    if (!(b.imp >= 300 && b.imp <= 100000)) return err(T("Vul in hoeveel kWh stroom je per jaar van het net haalt (minstens 300).", "Fill in how many kWh of power you take from the grid a year (at least 300)."));
    if (b.gas == null || b.gas < 0 || b.gas > 20000) return err(T("Vul je gas in m³ per jaar in. Geen gas? Vul 0 in.", "Fill in your gas in m³ a year. No gas? Fill in 0."));
    if (b.solar && !(b.exp > 0 && b.exp <= 100000)) return err(T("Vul ook in hoeveel kWh je per jaar teruglevert, of zet het vinkje bij zonnepanelen uit.", "Also fill in how many kWh you send back a year, or untick solar panels."));
    var cmp = E.compare(b, home), x = { b: b, home: home, cmp: cmp, persona: E.persona(b, cmp), lost: null };
    if (D) {
      // The same sums as the contract check: your own rates if you gave them there, else a typical fixed contract.
      var own = E.contractOf(read("zt-contract"), D.switch.tax), ok = own && ZTReport.validOwn(own);
      try {
        var r = ZTReport.report(ZTReport.billYear(b, D), D, { current: ok ? own : "unknown", gasM3: b.gas, gasPrice: 0, heat: "gas" });
        x.lost = b.solar ? r.lost : null; x.own = !!ok;
        var o = r.currentOffer;
        x.pKwh = ok ? (own.type === "tou" ? (own.high + own.low) / 2 : own.type === "dynamic" ? D.switch.market_avg * 1.21 + D.switch.tax + (own.markup || 0.02) : own.kwh) : o.kwh;
        x.pGas = b.gas > 0 ? r.current.gas / b.gas : (o.gas || 0);
      } catch (e) { x.lost = null; }
    }
    cur = x; keep(b); render();
    if (scroll && innerWidth <= 900) $("cardbox").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function bar(cls, label, value, unit, max, me) {
    return '<div class="bar' + (me ? " me" : "") + '" title="' + label + ": " + num(value) + " " + unit + '"><div class="top"><span>' + label + "</span><b>" + num(value) + " " + unit + '</b></div><i class="' + cls + '" style="width:' + Math.max(0, (value / max) * 100).toFixed(1) + '%"></i></div>';
  }
  function render() {
    var x = cur || EX, job = ++drawn;
    $("mine").hidden = $("res").hidden = !cur; $("exNote").hidden = !!cur;
    $("card").setAttribute("aria-label", (cur ? "" : T("Voorbeeldkaart. ", "Example card. ")) + K.words(x));
    K.ready().then(function () {
      if (job !== drawn) return;
      K.draw($("card"), x, { year: E.cardYear(new Date()), exact: !!cur && $("exact").checked, example: !cur });
      blob = null;
      if (cur) $("card").toBlob(function (b) { if (job === drawn) blob = b; }, "image/png");
    });
    if (!cur) return;
    var file = null; try { file = new File([new Blob(["x"])], "a.png", { type: "image/png" }); } catch (e) {}
    $("share").hidden = !(file && navigator.canShare && navigator.canShare({ files: [file] }));
    $("save").className = "btn " + ($("share").hidden ? "primary" : "ghost");
    $("wa").href = "https://wa.me/?text=" + encodeURIComponent(message());
    var c = x.cmp, h = c.avg, mine = T("Jij", "You"), avg = T("Gemiddelde ", "Average ") + T(h.nl, h.en);
    if (ZT.lang() === "nl" && (x.home === "flat" || x.home === "detached")) avg = "Gemiddeld " + h.nl;
    var mg = Math.max(c.gas, h.gas), mp = Math.max(c.power, h.power);
    $("likeBox").innerHTML =
      '<div class="card"><h3>' + ZT.icon("flame", "t-coral") + "Gas</h3><p class=\"muted\">" + line(c.gasPct, x.b.gas > 0) + '</p><div class="bars">' + bar("g", mine, c.gas, "m³", mg, true) + bar("g", avg, h.gas, "m³", mg) + "</div></div>" +
      '<div class="card"><h3>' + ZT.icon("bolt", "t-amber") + T("Stroom van het net", "Power from the grid") + "</h3><p class=\"muted\">" + line(c.powerPct, true) + '</p><div class="bars">' + bar("p", mine, c.power, "kWh", mp, true) + bar("p", avg, h.power, "kWh", mp) + "</div></div>";
    var m = x.pKwh ? ((c.power - h.power) * x.pKwh + (c.gas - h.gas) * x.pGas) / 12 : null;
    $("money").hidden = m == null;
    if (m != null) {
      var e = "€" + num(Math.abs(m)), who = T(h.nls, h.ens);
      $("money").textContent = (Math.abs(m) < 3 ? T("Je betaalt ongeveer evenveel voor je verbruik als gemiddelde " + who + ".", "You pay about the same for your usage as average " + who + ".")
        : m < 0 ? T("Je verbruik kost ongeveer " + e + " per maand minder dan dat van gemiddelde " + who + ".", "Your usage costs about " + e + " a month less than that of average " + who + ".")
        : T("Gemiddelde " + who + " zijn ongeveer " + e + " per maand minder kwijt aan hun verbruik.", "Average " + who + " spend about " + e + " a month less on their usage.")) + " " +
        (x.own ? T("Schatting, voor allebei met jouw eigen tarieven", "Estimate, using your own rates for both") : T("Schatting, voor allebei met de prijs van een gewoon vast contract", "Estimate, using a typical fixed contract's price for both")) +
        (x.b.solar ? T(". Wat je teruglevert telt hier niet mee.", ". What you send back is not counted here.") : ".");
    }
    ZT.paintIcons($("res"));
  }
  function line(p, any) {
    if (!any) return T("Je gebruikt geen gas.", "You use no gas.");
    if (Math.abs(p) <= 2) return T("Ongeveer gelijk aan het gemiddelde.", "About the same as average.");
    return Math.abs(p) + "% " + (p < 0 ? T("minder dan gemiddeld", "less than average") : T("meer dan gemiddeld", "more than average")) + ".";
  }
  function message() { return K.words(cur) + " " + T("En jouw huis? ", "And your home? ") + "https://zontijd.nl/jaar/"; }

  $("form").addEventListener("submit", function (e) { e.preventDefault(); make(true); });
  $("solar").addEventListener("change", show);
  $("exact").addEventListener("change", function () { if (cur) { keep(cur.b); render(); } });
  var FILE = "zontijd-energiejaar.png";
  $("save").addEventListener("click", function () {
    if (!blob) return;
    var a = document.createElement("a"), u = URL.createObjectURL(blob);
    a.href = u; a.download = FILE; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  });
  $("share").addEventListener("click", function () {
    if (!blob) return;
    navigator.share({ files: [new File([blob], FILE, { type: "image/png" })], text: message() }).catch(function (e) { if (e && e.name !== "AbortError") $("save").click(); });
  });
  $("forget").addEventListener("click", function () {
    try { localStorage.removeItem("zt-contract"); localStorage.removeItem("zt-year"); } catch (e) {}
    $("form").reset(); show(); cur = null; $("forget").hidden = true; err(""); render();
  });
  ZT.onLang(function () { render(); });
  var auto = load();
  fetch("../check/data.json").then(function (r) { return r.json(); }).then(function (d) { D = d; }).catch(function () {})
    .then(function () { if (auto) make(false); });
})();
