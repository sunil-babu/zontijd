/* What the energy tools ask in the same way (/contract/, /rekening/): checks on the answers and the
   "Klopt dit?" list after a bill was read. The fields have the same ids on each page. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var T = function (nl, en) { return ZT.T(nl, en); };
  var loc = function () { return ZT.lang() === "en" ? "en-GB" : "nl-NL"; };
  var num = function (x, d) { return (+x).toLocaleString(loc(), { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
  var day = function (s) { return new Date(s + "T12:00:00Z").toLocaleDateString(loc(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };
  var v = function (id) { var x = $(id).value; return x === "" ? null : +x; };
  var MAX = { feeFee: 0.5, kwh: 1, high: 1, low: 1, markup: 0.2, feed: 0.5 };   // euros per kWh; more means cents were typed

  window.ZTEnergy = {
    imp: function () { return T("Vul in hoeveel stroom je per jaar gebruikt, bijvoorbeeld 3300. Het moet minstens 300 zijn.", "Fill in how much power you use a year, for example 3300. It must be at least 300."); },
    exp: function () { return T("Vul in hoeveel stroom je teruglevert, bijvoorbeeld 1900.", "Fill in how much power you send back, for example 1900."); },
    // What is wrong with the answer to this question ("" = nothing).
    check: function (q) {
      if (q === "imp" && !(v("imp") >= 300)) return this.imp();
      if (q === "gas" && v("gas") == null) return T("Vul in hoeveel gas je per jaar gebruikt, bijvoorbeeld 1100. Geen gas? Vul 0 in.", "Fill in how much gas you use a year, for example 1100. No gas? Fill in 0.");
      if (q === "solar" && !$("solar").dataset.picked) return T("Kies ja of nee.", "Pick yes or no.");
      if (q === "solar" && $("solar").checked && !(v("exp") > 0)) return this.exp();
      if (q === "price") for (var k in MAX) if (!$(k).closest("[data-t]").hidden && v(k) > MAX[k]) return T("Deze prijs is te hoog. Vul euro’s in, bijvoorbeeld 0,12 voor 12 cent.", "This price is too high. Fill in euros, for example 0.12 for 12 cents.");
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
})();
