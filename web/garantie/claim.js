/* "Kapot? Wat nu?" (/garantie/): the page around advice.js. One set of fields feeds the check, the email,
   the replies to the shop and the repair-or-replace sum. Runs only in the browser: nothing typed here is sent or
   stored, and nothing is counted beyond the ordinary page view. The full replies to the shop are part of Plus: only a
   browser with a Plus link asks the Plus service whether it is active (a fair-use lock; this code is public). */
(function () {
  "use strict";
  var A = window.ZTAdvice, $ = function (id) { return document.getElementById(id); };
  var touchedYears = false, edited = false, made = "", replyKey = "", replyEdited = false;
  var autoNew = true, priceNote = "", ownPrice = null, vaultId = "";
  var plus = "", onSale = true;   // plus: "" (no Plus), "yes" or "error" (couldn't check)

  function lang() { return window.ZT && ZT.lang ? ZT.lang() : "nl"; }
  function T(nl, en) { return lang() === "nl" ? nl : en; }
  function today() {   // the visitor's own calendar day
    var d = new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function text(id) { return $(id).value.trim(); }
  function number(id) { var v = text(id); return v === "" || isNaN(+v) ? null : +v; }
  function fields() {
    return { cat: $("cat").value, start: $("start").value, price: number("price"), from: $("from").value, used: $("used").value === "1", damage: $("damage").value,
      brand: text("brand"), model: text("model"), serial: text("serial"), installed: $("installed").value, years: touchedYears ? number("years") : null,
      who: $("who").value, seller: text("seller"), to: text("to"), fault: text("fault"), since: $("since").value, addr: text("addr"), made: made };
  }

  function fillCats() {
    var i = lang() === "nl" ? 0 : 1, sel = $("cat"), cur = sel.value;
    sel.innerHTML = '<option value="">' + T("Kies je apparaat", "Pick your appliance") + "</option>" + Object.keys(A.CATS).map(function (k) {
      return '<option value="' + k + '">' + A.CATS[k][i] + "</option>";
    }).join("");
    sel.value = cur;
  }

  // ------------------------------------------------------------ the check
  function drawResult(o) {
    var r = A.outcome(o, today()), m = A.message(o, r, lang());
    var labels = { mail: T("Schrijf de e-mail", "Write the email"), calc: T("Repareren of vervangen?", "Repair or replace?") };
    var html = '<span class="badge ' + m.tone + '">' + m.badge + "</span><h2>" + A.esc(m.title) + "</h2><p>" + A.esc(m.text) + "</p>" +
      '<ul class="rnotes">' + m.notes.map(function (n) { return "<li>" + A.esc(n) + "</li>"; }).join("") + "</ul>";
    if ($("result").dataset.html !== html) { $("result").innerHTML = html; $("result").dataset.html = html; }   // so a screen reader hears it only when it changes
    $("act1").textContent = labels[m.main]; $("act1").dataset.go = m.main;
    $("act2").textContent = labels[m.second]; $("act2").dataset.go = m.second;
  }

  // ------------------------------------------------------------ the email
  function drawMail(o) {
    var maker = o.who === "maker", t = A.warranty(o.cat, o.brand);
    $("toL").textContent = maker ? T("E-mailadres van het merk", "The maker's email") : T("Hun e-mailadres", "Their email");
    $("whoHint").innerHTML = maker
      ? T('De fabrieksgarantie is een belofte van het merk zelf en loopt meestal gewoon door. <a href="../installateur-weg/">Wat kun je nog meer doen?</a>',
          'The maker\'s warranty is the brand\'s own promise and usually carries on. <a href="../installateur-weg/">What else can you do?</a>')
      : T("Winkel of installateur gestopt of failliet? Kies de fabrikant.", "Shop or installer stopped or bankrupt? Pick the maker.");
    if (!touchedYears) $("years").value = t[0];
    $("yearsHint").textContent = t[1] === "brand" ? T("Standaard van het merk; check je papieren.", "The brand's standard; check your papers.")
      : T("Gebruikelijk voor dit soort apparaat; check je papieren.", "Typical for this kind of device; check your papers.");
    var d = A.letter(o, today(), lang());
    if (!edited) { $("subj").value = d.subject; $("body").value = d.body; }
    $("tips").innerHTML = d.tips.map(function (x) { return "<p>" + A.esc(x) + "</p>"; }).join("");
    $("tips").hidden = !d.tips.length;
    link("go", "subj", "body");
  }
  function link(a, subj, body) {
    $(a).href = "mailto:" + encodeURIComponent(text("to")).replace("%40", "@") + "?subject=" + encodeURIComponent($(subj).value) + "&body=" + encodeURIComponent($(body).value);
  }
  function openMail(focus) {
    $("mail").hidden = false;
    if (focus) show("mail");
  }
  function show(id) {
    var h = $(id).querySelector("h2");
    h.focus({ preventScroll: true });
    $(id).scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  // ------------------------------------------------------------ the shop says no
  function drawReply(o) {
    $("noes").innerHTML = Object.keys(A.REPLIES).map(function (k) {
      return '<button type="button" class="no" data-no="' + k + '" aria-pressed="' + (k === replyKey) + '">' + A.REPLIES[k][lang() === "nl" ? 0 : 1] + "</button>";
    }).join("");
    $("replyBox").hidden = !replyKey;
    if (!replyKey) return;
    var d = A.reply(replyKey, o, today(), lang()), rule = A.RULES[replyKey], full = plus === "yes";
    $("rule").innerHTML = "<b>" + T("De regel", "The rule") + "</b> " + A.esc(rule[lang() === "nl" ? 0 : 1]) + ' <a href="' + rule[2] + '">' + rule[3] + "</a>";
    $("full").hidden = !full; $("preview").hidden = full; $("lock").hidden = full;
    $("previewText").textContent = "“" + d.preview + " …”";
    $("lockErr").hidden = plus !== "error";
    $("lockGo").textContent = onSale ? T("Bekijk Plus", "See Plus") : T("Plus komt eraan · mail me als het start", "Plus is coming · email me when it opens");
    if (!full) { $("rsubj").value = $("rbody").value = ""; return; }   // the full reply isn't in the page without Plus
    if (!replyEdited) { $("rsubj").value = d.subject; $("rbody").value = d.body; }
    link("rgo", "rsubj", "rbody");
  }
  // Only with a Plus link in this browser: is it active? Without one, only our own plus/config.json is read (is Plus for sale?).
  function checkPlus() {
    if (window.ZTPlus && ZTPlus.token()) {
      return ZTPlus.call("/api/me").then(function (r) {
        plus = r.ok ? (r.body && r.body.status === "active" ? "yes" : "") : r.status === 401 || r.status === 404 ? "" : "error"; draw();
      });
    }
    return fetch("../plus/config.json").then(function (r) { return r.json(); }).then(function (c) { onSale = !!c.api; draw(); }).catch(function () {});
  }
  // "Remind me": a calendar file for everyone, and by email for a device in the vault (switched on there, Plus).
  function drawNudges() {
    var d = A.addDays(today(), A.REPLY_DAYS);
    document.querySelectorAll("[data-nudge]").forEach(function (el) {
      el.innerHTML = "<p><b>" + T("Niets gehoord na 14 dagen?", "Heard nothing after 14 days?") + "</b> " + T("Laat je eraan herinneren.", "Get a reminder.") + "</p>" +
        '<div class="acts"><button class="btn ghost sm" type="button" data-ics>' + T("Zet in mijn agenda", "Add to my calendar") + "</button>" +
        (vaultId ? '<a class="btn ghost sm" href="../apparaten/#claim-' + vaultId + "-" + d + '">' + T("Mail me als ik niets hoor", "Email me if I hear nothing") + ' <span class="badge info">Plus</span></a>' : "") + "</div>" +
        '<p class="hint" data-icsstate aria-live="polite"></p>' +
        (vaultId ? "" : '<p class="hint">' + T('Liever een mail? <a href="../apparaten/">Zet het apparaat in je kluis</a>; met Plus mailen we je dan.', 'Rather have an email? <a href="../apparaten/">Add the device to your vault</a>; with Plus we then email you.') + "</p>");
    });
  }
  function toCalendar(state) {
    var d = A.addDays(today(), A.REPLY_DAYS), what = A.CATS[$("cat").value] ? A.CATS[$("cat").value][lang() === "nl" ? 4 : 5] : T("apparaat", "device");
    var ics = ZV.reminder("garantie-" + d, ZV.parseDay(d), T("Heeft de winkel gereageerd? (", "Has the shop replied? (") + what + ")",
      T("Je vroeg om binnen 14 dagen te reageren. Geen antwoord? Kijk wat je nu kunt doen: ", "You asked for a reply within 14 days. No answer? See what you can do now: ") + "https://zontijd.nl/garantie/#nee");
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" })); a.download = T("zontijd-herinnering.ics", "zontijd-reminder.ics");
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    state.textContent = T("Open het bestand om de herinnering toe te voegen: ", "Open the file to add the reminder: ") + A.dayText(d, lang()) + ".";
  }

  // ------------------------------------------------------------ repair or replace
  function drawCalc(o) {
    var L = lang(), price = number("cnew");
    if (autoNew) { var y = A.lifespan(o.cat, price); $("cyears").value = y === null ? "" : y; }
    var per = [$("oldPer").value === "100", $("newPer").value === "100"], cycles = number("cycles");
    $("cycleBox").hidden = !(per[0] || per[1]);
    $("eurHint").textContent = priceNote === "avg" ? T("Uit je contract-check: het gemiddelde van je dag- en nachttarief.", "From your contract check: the average of your day and night rates.")
      : priceNote === "own" ? T("Uit je contract-check.", "From your contract check.")
      : T("Staat op je energierekening, inclusief btw en energiebelasting.", "On your energy bill, including VAT and energy tax.");
    var q = { repair: number("crep"), extra: number("cextra"), price: price, years: number("cyears"),
      oldKwh: A.yearly(number("oldKwh"), per[0], cycles), newKwh: A.yearly(number("newKwh"), per[1], cycles), eur: number("eur") };
    var r = A.repairOrReplace(q), m = function (x) { return (L === "nl" ? "€ " : "€") + A.money(x, L); }, html;
    if (r.need.length) {
      var names = { repair: T("de prijs van de reparatie", "the repair quote"), extra: T("hoeveel jaar het daarna nog meegaat", "how many years it will last after that"),
        price: T("de prijs van een nieuwe", "the price of a new one"), years: T("hoeveel jaar een nieuwe meegaat", "how many years a new one lasts") };
      html = '<p class="hint">' + T("Vul nog in: ", "Please fill in: ") + r.need.map(function (k) { return names[k]; }).join(", ") + ".</p>";
    } else {
      var a = m(Math.round(r.repair)), b = m(Math.round(r.replace)), yr = T(" per jaar", " a year");
      var head = { repair: T("Repareren is naar schatting goedkoper", "A repair is probably cheaper"), replace: T("Vervangen is naar schatting goedkoper", "Replacing is probably cheaper"),
        same: T("Het maakt ongeveer niets uit: laat het repareren", "About the same: have it repaired") }[r.pick];
      var kwh = function (k) { return r.power ? " + " + Math.round(k) + " kWh × " + (L === "nl" ? "€ " : "€") + (L === "nl" ? String(q.eur).replace(".", ",") : q.eur) : ""; };
      var yrs = function (n) { return (L === "nl" ? String(n).replace(".", ",") : n) + T(" jaar", n === 1 ? " year" : " years"); };
      html = "<h3>" + head + "</h3>" + '<div class="vs"><div' + (r.pick !== "replace" ? ' class="win"' : "") + "><span>" + T("Repareren", "Repair") + "</span><b>± " + a + "</b><small>" + yr + "</small></div>" +
        "<div" + (r.pick === "replace" ? ' class="win"' : "") + "><span>" + T("Vervangen", "Replace") + "</span><b>± " + b + "</b><small>" + yr + "</small></div></div>" +
        '<p class="hint">' + T("Zo rekenen we (schatting). Repareren: ", "The sum (an estimate). Repair: ") + m(q.repair) + " ÷ " + yrs(q.extra) + kwh(q.oldKwh) + " = " + a + ". " +
        T("Vervangen: ", "Replace: ") + m(q.price) + " ÷ " + yrs(q.years) + kwh(q.newKwh) + " = " + b + ".</p>" +
        (r.power ? "" : '<p class="hint">' + (r.powerNeed ? T("Vul ook je stroomprijs in, dan telt het verbruik mee.", "Fill in your electricity price too, and the usage counts as well.")
          : T("Zonder stroomverbruik. Vul het verbruik van je oude én de nieuwe in om het mee te tellen.", "Without electricity. Fill in the usage of both your old one and the new one to include it.")) + "</p>");
    }
    if ($("calcOut").dataset.html !== html) { $("calcOut").innerHTML = html; $("calcOut").dataset.html = html; }
  }
  // The visitor's own price per kWh, from the contract check in this browser (read only).
  function readPrice() {
    var c = null;
    try { c = JSON.parse(localStorage.getItem("zt-contract") || "null"); } catch (e) {}
    if (!c || !window.ZTEngage) return;
    fetch("../check/data.json").then(function (r) { return r.json(); }).then(function (D) {
      ownPrice = A.kwhPrice(ZTEngage.contractOf(c, D["switch"].tax));
      if (!ownPrice || text("eur")) return;
      $("eur").value = Math.round(ownPrice.eur * 1000) / 1000; priceNote = ownPrice.avg ? "avg" : "own";
      drawCalc(fields());
    }).catch(function () {});
  }

  function draw() { var o = fields(); drawResult(o); drawMail(o); drawReply(o); drawCalc(o); }

  // ------------------------------------------------------------ start
  // Links from the device vault carry a brand, serial number and shop: read them, then take them out of the address bar.
  function prefill() {
    var f = A.fromLink(location.search, location.hash);
    vaultId = f.id || "";
    ["cat", "start", "price", "from", "brand", "model", "serial", "installed", "who", "seller", "to"].forEach(function (k) { if (f[k] != null) $(k).value = f[k]; });
    made = f.made || "";
    if (f.years) { $("years").value = f.years; touchedYears = true; }
    var keep = location.search.replace(/^\?/, "").split("&").filter(function (p) { return /^(lang=(nl|en)|test)$/.test(p); }).join("&");
    var hash = location.hash.indexOf("=") > 0 ? "" : location.hash;
    if (window.history && history.replaceState) history.replaceState(null, "", location.pathname + (keep ? "?" + keep : "") + hash);
    return f.open;
  }

  fillCats();
  $("cextra").value = A.EXTRA_YEARS;
  $("start").max = $("since").max = today();
  var open = prefill();
  ["cform", "gform", "rform"].forEach(function (id) {
    var on = function (e) {
      var k = e.target.id;
      if (k === "years") touchedYears = $("years").value !== "";
      if (k === "cat") touchedYears = false;
      if (k === "cyears") autoNew = $("cyears").value === "";
      if (k === "eur") priceNote = "";
      if (id !== "rform") edited = replyEdited = false;
      draw();
    };
    $(id).addEventListener("input", on); $(id).addEventListener("change", on);
    $(id).addEventListener("submit", function (e) { e.preventDefault(); });
  });
  ["subj", "body"].forEach(function (id) { $(id).addEventListener("input", function () { edited = true; link("go", "subj", "body"); }); });
  ["rsubj", "rbody"].forEach(function (id) { $(id).addEventListener("input", function () { replyEdited = true; link("rgo", "rsubj", "rbody"); }); });
  ["act1", "act2"].forEach(function (id) {
    $(id).addEventListener("click", function () { if (this.dataset.go === "mail") openMail(true); else show("calc"); });
  });
  $("noes").addEventListener("click", function (e) {
    var b = e.target.closest("[data-no]"); if (!b) return;
    replyKey = b.dataset.no; replyEdited = false; draw();
    $("noes").querySelector('[data-no="' + replyKey + '"]').focus();
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-ics]");
    if (b) toCalendar(b.closest("[data-nudge]").querySelector("[data-icsstate]"));
  });
  [["copy", "subj", "body"], ["rcopy", "rsubj", "rbody"]].forEach(function (c) {
    $(c[0]).addEventListener("click", function () {
      var b = this, txt = $(c[1]).value + "\n\n" + $(c[2]).value;
      var done = function () { b.querySelectorAll("span").forEach(function (s) { s.textContent = s.dataset.l === "nl" ? "Gekopieerd" : "Copied"; }); };
      var old = function () { $(c[2]).select(); document.execCommand("copy"); done(); };
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(done, old); else old();
    });
  });
  function all() { fillCats(); edited = replyEdited = false; $("checked").textContent = A.dayText(A.CHECKED, lang()); drawNudges(); draw(); }
  if (window.ZT && ZT.onLang) ZT.onLang(all);
  all();
  if (open) openMail(false);
  if (open) window.addEventListener("load", function () { $("mail").scrollIntoView({ block: "start" }); });
  readPrice();
  checkPlus();
})();
