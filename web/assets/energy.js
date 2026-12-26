/* What the energy tools ask in the same way: checks on the answers and the "Klopt dit?" list after a
   bill was read (/contract/, /rekening/; the fields have the same ids there), and one rule for every
   page that asks for a price or a yearly use (wrong, stop, near below; judge has no page code, so
   node can run it in tests/test_price_check.py). */
(function (root) {
  "use strict";
  /* The most a price can be, in euros with VAT, and from where we ask "Bedoel je €0,33?" because cents
     were typed. net = money for solar power sent back, which can be below 0. */
  var LIMIT = { kwh: { max: 1, ask: 2 }, gas: { max: 10, ask: 10 }, markup: { max: 0.2, ask: 0.2 }, net: { max: 0.5, ask: 0.5 } };
  // null = fine (or empty), "neg" = below 0, "high" = too high, a number = the price in euros they probably meant.
  function judge(kind, x) {
    if (x == null || isNaN(x)) return null;
    if (kind === "use") return x < 0 ? "neg" : null;
    var l = LIMIT[kind], a = Math.abs(x), cents = Math.round(x * 100) / 1e4;
    if (x < 0 && kind !== "net") return "neg";
    if (a <= l.max) return null;
    return a > l.ask && a >= 1 && Math.abs(cents) <= l.max ? cents : "high";   // below 1 it can't have been cents
  }
  var CONTRACT = [["kwh", "kwh"], ["high", "kwh"], ["low", "kwh"], ["markup", "markup"], ["feeFee", "net"], ["feed", "net"], ["gasPrice", "gas"]];
  // A saved contract (zt-contract) with only the prices that can be right; the others count as not filled in.
  function clean(f) {
    var o = {}; for (var k in f) o[k] = f[k];
    CONTRACT.forEach(function (p) { if (o[p[0]] != null && o[p[0]] !== "" && judge(p[1], +o[p[0]]) != null) o[p[0]] = ""; });
    return o;
  }
  if (typeof module === "object" && module.exports) { module.exports = { judge: judge, clean: clean }; return; }

  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var num = function (x, d) { return (+x).toLocaleString(loc(), { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
  var day = function (s) { return new Date(s + "T12:00:00Z").toLocaleDateString(loc(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };
  var v = function (id) { var x = $(id).value; return x === "" ? null : +x; };
  var parse = function (el) { var x = parseFloat(String(el.value).trim().replace(",", ".")); return isNaN(x) ? null : x; };
  var euro = function (x) { return (x < 0 ? "−" : "") + "€" + Math.abs(x).toLocaleString(loc(), { minimumFractionDigits: 2, maximumFractionDigits: 4 }); };
  // A box of another kind of contract is not on the screen, so it doesn't count.
  var seen = function (el) { for (var x = el; x && !x.matches(".q,form,#extra"); x = x.parentElement) if (x.hidden) return false; return true; };
  // The first box that can't be right: { el, text, fix (the price they probably meant, or null) }.
  function find(list) {
    for (var i = 0; i < list.length; i++) {
      var el = $(list[i][0]) || document.querySelector(list[i][0]), kind = list[i][1];
      if (!el || !seen(el)) continue;
      var j = el.validity && el.validity.badInput ? "bad" : judge(kind, parse(el));
      if (j == null) continue;
      var text = kind === "use" ? T("Je verbruik kan niet onder 0 zijn. Vul het getal van je rekening in.", "Your use can’t be below 0. Fill in the number from your bill.")
        : typeof j === "number" ? T("Bedoel je " + euro(j) + "?", "Do you mean " + euro(j) + "?")
        : (j === "high" ? T("Deze prijs is te hoog. ", "This price is too high. ") : T("Deze prijs klopt niet. ", "This price is not right. ")) +
          (kind === "gas" ? T("Vul euro’s in, bijvoorbeeld 1,45 voor 145 cent.", "Fill in euros, for example 1.45 for 145 cents.") : T("Vul euro’s in, bijvoorbeeld 0,12 voor 12 cent.", "Fill in euros, for example 0.12 for 12 cents."));
      return { el: el, text: text, fix: typeof j === "number" ? j : null };
    }
    return null;
  }
  // "Ja" and "Nee, aanpassen" in the line p that asks the question.
  function buttons(p, w, yes) {
    var row = document.createElement("span"), add = function (nl, en, f) {
      var b = document.createElement("button"); b.type = "button"; b.className = "btn ghost sm"; b.textContent = T(nl, en); b.addEventListener("click", f); row.appendChild(b); return b;
    };
    p.style.flexWrap = "wrap"; row.className = "askprice"; row.style.cssText = "display:flex;flex-wrap:wrap;gap:10px;flex-basis:100%";
    add("Ja", "Yes", function () {
      w.el.value = w.el.type === "number" || ZT.lang() === "en" ? String(w.fix) : String(w.fix).replace(".", ",");
      ["input", "change"].forEach(function (n) { w.el.dispatchEvent(new Event(n, { bubbles: true })); });
      if (yes) yes();
    });
    add("Nee, aanpassen", "No, change it", function () { p.hidden = true; w.el.focus(); if (w.el.select) w.el.select(); });
    p.appendChild(row);
  }
  function openFolds(el) { for (var x = el.parentElement; x && !x.matches(".q,form"); x = x.parentElement) if (x.tagName === "DETAILS") x.open = true; }

  root.ZTEnergy = {
    judge: judge, clean: clean,
    /* The contract answer, in the same words and with the same amount on /contract/, /check/ and /rapport/.
       r: the outcome of ZTReport.report. The text always says what you must accept for the saving. */
    contract: function (r) {
      var g = r.switchGain + r.gasGain, yes = g >= 25, known = !!r.currentOffer.own, dyn = r.best.offer.kind === "dynamic", fix = r.choice.fixed, f = fix ? Math.round(fix.gain) : 0;
      var eur = function (x) { return "€" + num(Math.round(x)); };
      var text = !yes ? T("Overstappen scheelt minder dan €25 per jaar. Je kunt gerust blijven.", "Switching saves less than €25 a year. You can safely stay.")
        : dyn ? T("Dat is met een dynamisch contract: een prijs die elk uur anders is. ", "That is with a dynamic contract: a price that is different every hour. ") +
            (f >= 1 ? T("Het beste vaste contract scheelt " + eur(f) + " per jaar.", "The best fixed contract saves " + eur(f) + " a year.") : T("Met een vaste prijs ben je niet goedkoper uit.", "With a fixed price you don’t pay less."))
        : r.best.offer.kind === "variable" ? T("Dat is met een variabel contract: de prijs kan een paar keer per jaar veranderen.", "That is with a variable contract: the price can change a few times a year.")
        : T("Dat is met een vaste prijs.", "That is with a fixed price.");
      return { gain: g, yes: yes, known: known, dyn: dyn, text: text, amount: yes ? eur(Math.round(g / 10) * 10) : "", unit: T("per jaar minder", "a year less"),
        title: !yes ? T("Nee, je contract past goed", "No, your contract fits well") : known ? T("Ja, het kan goedkoper", "Yes, it can be cheaper") : T("Misschien kan het goedkoper", "Maybe it can be cheaper"),
        pre: !yes ? "" : known ? T("Ongeveer", "About") : T("Misschien", "Maybe") };
    },
    /* list: [id or selector, "kwh" | "gas" | "markup" | "net" | "use"]. "" = all fine; else the text for the
       error line of the question on the screen. The buttons follow as soon as the page shows that text. */
    wrong: function (list) {
      var w = find(list); if (!w) return "";
      openFolds(w.el);
      if (w.fix != null) setTimeout(function () {
        var step = w.el.closest(".step"), p = step && step.querySelector(".qnav .fielderr"), go = step && step.querySelector(".qnav [data-next]");
        if (p && !p.hidden && p.textContent === w.text) buttons(p, w, function () { if (go) go.click(); });
      }, 0);
      return w.text;
    },
    /* Just before the sum: a price from a photo or an earlier visit skipped its question. qs: [question id, list].
       True = we went back to that question and say what is wrong. */
    stop: function (tool, qs, before) {
      for (var i = 0; i < qs.length; i++) if (find(qs[i][1])) {
        if (before) before(qs[i][0]);
        tool.show(2, qs[i][0]); tool.say(this.wrong(qs[i][1]));
        return true;
      }
      return false;
    },
    // A page without questions one by one: the same text right under the box. False = something is wrong.
    near: function (list) {
      list.forEach(function (x) { var el = $(x[0]), p = el && el.closest("label").nextElementSibling; if (p && p.classList.contains("near")) p.remove(); });
      var w = find(list); if (!w) return true;
      openFolds(w.el);
      var p = document.createElement("p"); p.className = "fielderr near"; p.setAttribute("role", "alert"); p.textContent = w.text;
      w.el.closest("label").insertAdjacentElement("afterend", p);
      if (w.fix != null) buttons(p, w);
      return false;
    },
    fine: function (list) { return !find(list); },
    PRICES: CONTRACT, USE: [["imp", [["imp", "use"]]], ["gas", [["gas", "use"]]], ["price", CONTRACT]],
    imp: function () { return T("Vul in hoeveel stroom je per jaar gebruikt, bijvoorbeeld 3300. Het moet minstens 300 zijn.", "Fill in how much power you use a year, for example 3300. It must be at least 300."); },
    exp: function () { return T("Vul in hoeveel stroom je teruglevert, bijvoorbeeld 1900.", "Fill in how much power you send back, for example 1900."); },
    // What is wrong with the answer to this question ("" = nothing).
    check: function (q) {
      var w = q === "price" ? this.wrong(CONTRACT) : q === "imp" || q === "gas" ? this.wrong([[q, "use"]]) : "";
      if (w) return w;
      if (q === "imp" && !(v("imp") >= 300)) return this.imp();
      if (q === "gas" && v("gas") == null) return T("Vul in hoeveel gas je per jaar gebruikt, bijvoorbeeld 1100. Geen gas? Vul 0 in.", "Fill in how much gas you use a year, for example 1100. No gas? Fill in 0.");
      if (q === "solar" && !$("solar").dataset.picked) return T("Kies ja of nee.", "Pick yes or no.");
      if (q === "solar" && $("solar").checked && !(v("exp") > 0)) return this.exp();
      return "";
    },
    // What we read on the bill: [question id, label, value], each with a button to change it.
    list: function (extra) {
      var t = $("type").value, opt = $("type").selectedOptions[0], none = T("Niet gevonden", "Not found");
      var kwh = function (id) { return v(id) == null ? none : num(v(id)) + " kWh"; };
      var price = t === "tou" ? [v("high"), v("low")] : t === "dynamic" ? [v("markup")] : [v("kwh")];
      var rows = [["imp", T("Stroom per jaar", "Power a year"), kwh("imp")], ["gas", T("Gas per jaar", "Gas a year"), v("gas") == null ? none : num(v("gas")) + " m³"],
        ["solar", T("Teruggeleverd met zonnepanelen", "Sent back by solar panels"), $("solar").checked ? kwh("exp") : T("Geen", "None")],
        ["type", T("Soort contract", "Kind of contract"), T(opt.dataset.nl, opt.dataset.en)]];
      if (t !== "unknown") rows.push(["price", T("Prijs per kWh", "Price per kWh"), price.some(function (p) { return p == null; }) ? none : price.map(function (p) { return "€" + num(p, 3); }).join(" / ")]);
      rows.push([extra[0], extra[1], extra[2] ? day(extra[2]) : none]);
      var days = +$("photo").value;
      $("readList").innerHTML = rows.map(function (r) {
        return "<li><span><span>" + r[1] + "</span><b>" + r[2] + '</b></span><button type="button" class="linkbtn" data-edit="' + r[0] + '">' + T("Aanpassen", "Change") + '<span class="sr"> ' + r[1] + "</span></button></li>";
      }).join("") + (days > 1 ? '<li><span class="muted">' + T("Je rekening ging over " + num(days) + " dagen. We hebben dat omgerekend naar een jaar.", "Your bill covered " + num(days) + " days. We scaled it to a year.") + "</span></li>" : "");
    },
    /* Read the chosen files with the shared waiting and failure screens. o: {input: id, safe: fn, other: [[nl, en], fn], title} */
    read: function (list, o, then) {
      var files = Array.prototype.slice.call(list || []).filter(Boolean);
      var bad = function (kind) { ZT.fail(kind, { file: o.input, other: o.other, safe: o.safe() }); };
      if (!files.length) return;
      if (files.some(function (f) { return f.size > 30e6; })) { bad("big"); return; }
      if (files.some(function (f) { return f.type && !/^image\/|pdf$/i.test(f.type); })) { bad("notbill"); return; }
      var w = ZT.wait(o.title || ["We lezen je rekening", "We’re reading your bill"], o.other[1]);
      var say = function (st, x, i, n) {
        w.set(((i || 0) + (x || 0)) / (n || 1), st === "load" ? T("Leesprogramma ophalen (de eerste keer, ongeveer 10 MB)", "Getting the reader (first time only, about 10 MB)") : n > 1 ? T("Bladzijde " + (i + 1) + " van " + n, "Page " + (i + 1) + " of " + n) : T("Dit gebeurt op je eigen toestel.", "This happens on your own device."));
      };
      say("load", 0, 0, files.length);
      ZBill.read(files, say, "../").then(function (res) { if (w.end()) then(res, bad); })
        .catch(function (e) { if (w.end()) bad(e && e.code === "type" ? "notbill" : e && e.code === "load" ? "server" : "photo"); });
    }
  };
})(this);
