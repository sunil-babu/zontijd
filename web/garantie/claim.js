/* "Kapot? Wat nu?" (/garantie/): the page around advice.js. One set of fields feeds the check, the email,
   the replies to the shop and the repair-or-replace sum. Runs only in the browser: nothing typed here is sent. What
   is typed stays in this browser (zt-draft, see zt.js) until "Opnieuw invullen" or 30 days, and nothing is counted beyond the ordinary page view. The full replies to the shop are part of Plus: only a
   browser with a Plus link asks the Plus service whether it is active (a fair-use lock; this code is public). */
(function () {
  "use strict";
  var A = window.ZTAdvice, $ = function (id) { return document.getElementById(id); };
  var touchedYears = false, edited = false, made = "", replyKey = "", replyEdited = false;
  var autoNew = true, priceNote = "", ownPrice = null, vaultId = "";
  var tool = null, allCats = false;   // tool: the three steps (zt.js)
  var plus = "", onSale = true;   // plus: "" (no Plus), "yes" or "error" (couldn't check)

  function lang() { return window.ZT && ZT.lang ? ZT.lang() : "nl"; }
  function T(nl, en) { return lang() === "nl" ? nl : en; }
  function today() {   // the visitor's own calendar day
    var d = new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function text(id) { return $(id).value.trim(); }
  function number(id) { var v = text(id); return v === "" || isNaN(+v) ? null : +v; }
  /* When it was bought: the exact day (receipt, vault, or typed with the email), or only the year and sometimes the month.
     Only known by year or month: we count from the first day of it, and the texts name no exact day ("about"). */
  function bought() {
    if ($("start").value) return { start: $("start").value, about: "" };
    var y = $("year").value === "old" ? text("oldyear") : $("year").value, m = $("month").value;
    if (!/^\d{4}$/.test(y)) return { start: "", about: "" };
    return /^\d+$/.test(m) && asksMonth() ? { start: y + "-" + (m < 10 ? "0" : "") + m + "-01", about: "month" } : { start: y + "-01-01", about: "year" };
  }
  // The month matters only if the answer is not the same for the whole year.
  function asksMonth() {
    var y = $("year").value, t = today(), codes = {}, o;
    if ($("start").value || !/^\d{4}$/.test(y)) return false;
    o = plain();
    for (var m = 1; m <= 12; m++) {
      var d = y + "-" + (m < 10 ? "0" : "") + m + "-01"; if (d > t) break;
      o.start = d; codes[A.outcome(o, t).code] = 1;
    }
    o.start = y === t.slice(0, 4) ? t : y + "-12-31"; codes[A.outcome(o, t).code] = 1;
    return Object.keys(codes).length > 1;
  }
  function fields() { var o = plain(), b = bought(); o.start = b.start; o.about = b.about; return o; }
  function plain() {
    return { cat: $("cat").value, start: "", price: number("price"), from: $("from").value, used: $("used").value === "1", damage: $("damage").value,
      brand: text("brand"), model: text("model"), serial: text("serial"), installed: $("installed").value, years: touchedYears ? number("years") : null,
      who: $("who").value, seller: text("seller"), to: text("to"), fault: text("fault"), since: $("since").value, addr: text("addr"), made: made };
  }

  function fillCats() {
    var i = lang() === "nl" ? 0 : 1, sel = $("cat"), cur = sel.value;
    sel.innerHTML = '<option value="">' + T("Kies je apparaat", "Pick your appliance") + "</option>" + Object.keys(A.CATS).map(function (k) {
      return '<option value="' + k + '"' + (allCats || COMMON.indexOf(k) >= 0 || k === cur ? "" : " hidden") + ">" + A.CATS[k][i] + "</option>";
    }).join("");
    sel.value = cur;
    $("moreCats").hidden = allCats;
    if (sel._paint) sel._paint();
  }
  var COMMON = ["washer", "dryer", "dishwasher", "fridge", "tv", "phone", "other"];
  function fillYears() {
    var y = +today().slice(0, 4), h = '<option value=""></option>', sel = $("year"), cur = sel.value, i;
    for (i = 0; i < 9; i++) h += '<option value="' + (y - i) + '">' + (y - i) + "</option>";
    sel.innerHTML = h + '<option value="old" data-nl="Eerder" data-en="Earlier">Eerder</option><option value="unknown" data-nl="Weet ik niet" data-en="I don’t know">Weet ik niet</option>';
    sel.value = cur;
    var mon = $("month"), was = mon.value; h = '<option value=""></option>';
    for (i = 1; i <= 12; i++) h += '<option value="' + i + '">' + new Date(2026, i - 1, 1).toLocaleDateString(lang() === "nl" ? "nl-NL" : "en-GB", { month: "long" }) + "</option>";
    mon.innerHTML = h + '<option value="unknown" data-nl="Weet ik niet" data-en="I don’t know">Weet ik niet</option>'; mon.value = was;
    if (sel._paint) sel._paint();
    if (mon._paint) mon._paint();
  }

  // ------------------------------------------------------------ the answer
  // The email, "de winkel zegt nee" and the sum are folded parts: under step 1, and under the answer in step 3.
  function drawResult(o) {
    if (!window.ZT || !ZT.answer) return;
    var r = A.outcome(o, today()), m = A.message(o, r, lang()), box = $("res"), extra = $("extra"), calc = m.main === "calc", need = r.code === "need";
    $("notes").innerHTML = m.notes.map(function (n) { return "<li>" + A.esc(n) + "</li>"; }).join("");
    $("notes").hidden = !m.notes.length || !tool || tool.at().s !== 3;
    if (!tool || tool.at().s !== 3 && !drawing) return;
    var steps = need ? [[T("Zoek de bon", "Find the receipt"), T("Kijk in je mail, bij je bank of in je account bij de winkel.", "Look in your email, at your bank or in your account with the shop.")], [T("Vul het hier in", "Fill it in here"), ""], [T("De e-mail schrijven kan nu ook al", "You can write the email now too"), ""]]
      : calc ? [[T("Vraag een reparateur om een prijs", "Ask a repairer for a price"), T("Vraag ook hoe lang het daarna nog meegaat.", "Also ask how long it will last after that.")], [T("Vergelijk met een nieuwe", "Compare with a new one"), T("Wij rekenen uit wat per jaar goedkoper is.", "We work out what is cheaper per year.")],
          [T("Vraag de winkel of ze willen helpen", "Ask the shop if they want to help"), T("Dat heet coulance: het hoeft niet, maar vragen mag altijd.", "That is called goodwill: they don’t have to, but you can always ask.")]]
      : [[o.who === "maker" ? T("Schrijf het merk", "Write to the maker") : T("Ga naar de winkel, niet naar de fabrikant", "Go to the shop, not the maker"), T("Meld het binnen 2 maanden nadat je het ontdekte.", "Report it within 2 months of finding it.")],
          [T("Stuur de e-mail", "Send the email"), T("Hij staat voor je klaar.", "It is ready for you.")], [T("Zegt de winkel nee?", "Does the shop say no?"), T("Lees welke regel geldt.", "Read which rule applies.")]];
    var html = ZT.answer({ title: A.esc(m.title), text: A.esc(m.text), steps: steps,
      button: need ? '<button type="button" class="btn primary" data-need="' + ({ start: "year" }[r.need[0]] || r.need[0]) + '">' + T("Vul het in", "Fill it in") + "</button>"
        : '<button type="button" class="btn primary" data-open="' + (calc ? "calc" : "mail") + '">' + (calc ? T("Repareren of vervangen?", "Repair or replace?") : T("Bekijk de e-mail", "See the email")) + "</button>",
      folds: [], cond: T("Dit is een inschatting, geen juridisch advies.", "This is an estimate, not legal advice.") });
    if (box.dataset.html !== html) {   // moving the folded parts must not lose the cursor
      var on = document.activeElement, pos = null;
      try { pos = on.selectionStart; } catch (e) {}
      $("slot").appendChild(extra);
      box.innerHTML = html; box.dataset.html = html;
      if (on && extra.contains(on)) { place(); on.focus({ preventScroll: true }); try { if (pos !== null) on.setSelectionRange(pos, pos); } catch (e) {} }
    }
    place();
  }
  var drawing = false;
  function place() {
    var row = $("res").querySelector(".rowbtn");
    if (row && row.previousElementSibling !== $("extra")) row.parentNode.insertBefore($("extra"), row);
    $("res").querySelectorAll("[data-ex]").forEach(function (x) { x.hidden = !tool.isSample(); });
  }
  function readList() {
    var o = fields(), L = lang(), none = T("Niet gevonden", "Not found"), i = L === "nl" ? 0 : 1;
    var rows = [["cat", T("Wat is er kapot?", "What is broken?"), A.CATS[o.cat] ? A.CATS[o.cat][i] : T("Kies het apparaat", "Pick the device")], ["price", T("Prijs", "Price"), o.price ? "€" + (L === "nl" ? " " : "") + A.money(o.price, L) : none],
      ["year", T("Gekocht op", "Bought on"), o.start ? (o.about === "year" ? o.start.slice(0, 4) : A.dayText(o.start, L)) : none]];
    $("readList").innerHTML = rows.map(function (r) {
      return "<li><span><span>" + r[1] + "</span><b>" + A.esc(r[2]) + '</b></span><button type="button" class="linkbtn" data-need="' + r[0] + '">' + T("Aanpassen", "Change") + '<span class="sr"> ' + r[1] + "</span></button></li>";
    }).join("");
  }

  // ------------------------------------------------------------ the email
  function drawMail(o) {
    var maker = o.who === "maker", t = A.warranty(o.cat, o.brand);
    $("toL").textContent = maker ? T("E-mailadres van het merk", "The maker's email") : T("Hun e-mailadres", "Their email");
    $("whoHint").innerHTML = maker
      ? T('De fabrieksgarantie is een belofte van het merk zelf en loopt meestal gewoon door. <a href="../installateur-weg/">Wat kun je nog meer doen?</a>',
          'The maker\'s warranty is the brand\'s own promise and usually carries on. <a href="../installateur-weg/">What else can you do?</a>')
      : T("Winkel of installateur gestopt of failliet? Kies de fabrikant.", "Shop or installer stopped or bankrupt? Pick the maker.");
    if (!touchedYears) { $("years").value = t[0]; $("years").dataset.auto = "1"; }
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
    if (autoNew) { var y = A.lifespan(o.cat, price); $("cyears").value = y === null ? "" : y; $("cyears").dataset.auto = "1"; }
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
      $("eur").value = Math.round(ownPrice.eur * 1000) / 1000; priceNote = ownPrice.avg ? "avg" : "own"; $("eur").dataset.auto = "1";
      drawCalc(fields());
    }).catch(function () {});
  }

  function draw() {
    var o = fields();
    drawResult(o); drawMail(o); drawReply(o); drawCalc(o);
    $("oldBox").hidden = $("year").value !== "old";
    if ($("photo").value) readList();
  }

  // ------------------------------------------------------------ the receipt (read on this device by apparaten/reader.js)
  function readReceipt(file) {
    var other = [["Zelf invullen", "Fill it in myself"], tool.begin], bad = function (kind) { ZT.fail(kind, { file: "file", other: other, safe: !$("cat").value }); };
    if (!file) return;
    if (file.size > 30e6) { bad("big"); return; }
    tool.own();
    var w = ZT.wait(["We lezen je bon", "We’re reading your receipt"], tool.begin);
    w.set(0, T("Dit gebeurt op je eigen toestel. De eerste keer halen we het leesprogramma op (ongeveer 10 MB).", "This happens on your own device. The first time we get the reader (about 10 MB)."));
    ZR.read(file, function (st, x) { w.set(x || 0, ""); }).then(function (txt) {
      if (!w.end()) return;
      var f = ZR.parse(txt, "invoice").fields;
      if (!f.bought && !f.price) { bad("receipt"); return; }
      reset(true);
      if (f.bought) { $("start").value = f.bought; $("year").value = f.bought.slice(0, 4); }
      if (f.price) $("price").value = A.euro(f.price);
      ["brand", "model", "serial", "seller", "installed"].forEach(function (k) { if (f[k]) $(k).value = f[k]; });
      if (f.warranty_years) { $("years").value = f.warranty_years; touchedYears = true; $("years").dataset.auto = ""; }
      $("photo").value = "1"; fillCats(); draw(); tool.show(2, "cat");
    }).catch(function (e) { if (w.end()) bad(e && e.code === "load" ? "server" : "receipt"); });
  }
  // Empty the form. vault: also forget which device of the list this was.
  function reset(vault) {
    document.querySelectorAll("#cform input[id],#cform select[id],#extra input[id],#extra select[id],#extra textarea[id]").forEach(function (x) {
      if (["subj", "body", "rsubj", "rbody", "eur"].indexOf(x.id) >= 0) return;
      x.value = x.dataset.std || ""; delete x.dataset.picked;
    });
    $("cextra").value = A.EXTRA_YEARS;
    touchedYears = edited = replyEdited = false; autoNew = true; replyKey = ""; made = "";
    if (vault) { vaultId = ""; drawNudges(); }
  }
  // What was saved in this browser: also the texts the visitor changed.
  function afterRestore() {
    touchedYears = $("years").dataset.auto !== "1" && $("years").value !== "";
    autoNew = $("cyears").dataset.auto === "1" || $("cyears").value === "";
    replyKey = A.REPLIES[$("ownNo").value] ? $("ownNo").value : "";
    edited = !!$("ownBody").value; replyEdited = !!$("ownRbody").value;
    if (edited) { $("subj").value = $("ownSubj").value; $("body").value = $("ownBody").value; }
    if (replyEdited) { $("rsubj").value = $("ownRsubj").value; $("rbody").value = $("ownRbody").value; }
    fillCats();
  }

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
    if (window.history && history.replaceState) history.replaceState(history.state || null, "", location.pathname + (keep ? "?" + keep : "") + hash);
    return f.open;
  }

  fillCats(); fillYears();
  $("cextra").value = A.EXTRA_YEARS;
  $("start").max = $("since").max = today();
  var open = prefill();
  ["cform", "gform", "rform"].forEach(function (id) {
    var on = function (e) {
      var k = e.target.id;
      if (k === "years") { touchedYears = $("years").value !== ""; $("years").dataset.auto = ""; }
      if (k === "cat") touchedYears = false;
      if (k === "cyears") { autoNew = $("cyears").value === ""; $("cyears").dataset.auto = ""; }
      if (k === "eur") { priceNote = ""; $("eur").dataset.auto = ""; }
      if ((k === "year" || k === "month" || k === "oldyear") && $("start").value) $("start").value = "";
      if (id !== "rform") { edited = replyEdited = false; ["ownSubj", "ownBody", "ownRsubj", "ownRbody"].forEach(function (x) { $(x).value = ""; }); }
      draw();
    };
    $(id).addEventListener("input", on); $(id).addEventListener("change", on);
    $(id).addEventListener("submit", function (e) { e.preventDefault(); });
  });
  ["subj", "body"].forEach(function (id) { $(id).addEventListener("input", function () { edited = true; $("ownSubj").value = $("subj").value; $("ownBody").value = $("body").value; link("go", "subj", "body"); save(); }); });
  ["rsubj", "rbody"].forEach(function (id) { $(id).addEventListener("input", function () { replyEdited = true; $("ownRsubj").value = $("rsubj").value; $("ownRbody").value = $("rbody").value; link("rgo", "rsubj", "rbody"); save(); }); });
  function save() { if (tool) tool.keep(); }
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-need]");
    if (b) tool.show(2, b.dataset.need);
  });
  $("moreCats").addEventListener("click", function () { allCats = true; fillCats(); });
  $("file").addEventListener("change", function () { readReceipt(this.files[0]); this.value = ""; });
  $("noes").addEventListener("click", function (e) {
    var b = e.target.closest("[data-no]"); if (!b) return;
    replyKey = $("ownNo").value = b.dataset.no; replyEdited = false; $("ownRbody").value = ""; draw(); save();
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
  function all() { fillCats(); fillYears(); if (!$("ownBody").value) edited = false; if (!$("ownRbody").value) replyEdited = false; $("checked").textContent = A.dayText(A.CHECKED, lang()); drawNudges(); draw(); }
  if (window.ZT && ZT.onLang) ZT.onLang(all);
  all();
  if (open) $("mail").hidden = false;
  if (window.ZT && ZT.tool) steps();
  function steps() {
    var answer = function (again) {
      drawing = true; $("mail").hidden = false; tool.answer(again); drawing = false; draw();
    };
    tool = ZT.tool({
      name: "garantie", also: "#extra input[id],#extra select[id],#extra textarea[id]",
      skip: function (q) {
        var o = plain(), gone = o.damage === "yes" || o.from !== "shop";
        return q === "check" ? !$("photo").value : q === "used" ? gone : q === "from" ? o.damage === "yes" : q === "price" ? gone || !A.byPrice(o.cat) : q === "year" ? gone : q === "month" ? gone || !asksMonth() : false;
      },
      // After the receipt: first what is broken, then "Klopt dit?", then the questions a receipt can't answer.
      after: function (q) {
        if (!$("photo").value) return "";
        return q === "cat" || q === "price" || q === "year" && !asksMonth() || q === "month" ? "check" : q === "check" ? "damage" : q === "damage" && plain().damage === "yes" || q === "from" && plain().from !== "shop" || q === "used" ? "done" : "";
      },
      check: function (q) {
        if (q === "cat" && !A.CATS[$("cat").value]) return T("Kies wat er kapot is. Staat het er niet bij? Kies “Iets anders”.", "Pick what is broken. Not in the list? Pick “Something else”.");
        if (q === "price" && !(number("price") > 0)) return T("Vul het bedrag in, bijvoorbeeld 700. Een schatting is ook goed.", "Fill in the amount, for example 700. A guess is fine too.");
        if (q === "year" && $("year").value === "old" && !(number("oldyear") >= 1970 && number("oldyear") <= +today().slice(0, 4))) return T("Vul een jaar in, bijvoorbeeld 2010.", "Fill in a year, for example 2010.");
        return "";
      },
      changed: draw,
      done: function (again) { if (again) afterRestore(); answer(again); },
      sample: function () {
        var w = ZTExample.washer();
        reset();
        $("cat").value = w.cat; $("start").value = w.date; $("price").value = w.price;
        $("fault").value = T("pompt het water niet meer weg", "does not pump the water out any more");
        fillCats(); answer();
      },
      clear: function (all) { reset(all); $("slot").appendChild($("extra")); $("res").innerHTML = ""; $("res").dataset.html = ""; $("mail").hidden = true; $("mail").open = false; fillCats(); draw(); }
    });
    if (open) {
      // From a device in the list or another page: straight to the answer, with the email open.
      ["cat", "from"].forEach(function (k) { $(k).dataset.picked = "1"; });
      if ($("start").value) $("year").value = $("start").value.slice(0, 4);
      fillCats(); answer(true); $("mail").open = true;
      window.addEventListener("load", function () { $("mail").scrollIntoView({ block: "start" }); });
    } else { tool.start(); afterRestore(); draw(); }
  }
  readPrice();
  checkPlus();
})();
