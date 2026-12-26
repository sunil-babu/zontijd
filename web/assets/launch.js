/* ZonTijd launch offer: an introductory price for a limited time, set in web/launch.json.
   The normal prices stay the prices; until the end date (Dutch time, inclusive) the buy links carry
   a Creem discount code (made by setup_report.sh / setup_plus.sh) and the pages show the launch price,
   the end date and the price after it. After the end date nothing shows and no code is added.
   Honest by design: no "was" price (these are new products), a real end date, and the normal price
   is what everyone pays afterwards. */
(function () {
  "use strict";
  var base = document.documentElement.dataset.base || "../";
  var p = null;

  function get() {
    if (p) return p;
    p = fetch(base + "launch.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; }).then(function (c) {
        if (!c || !c.pct || !c.until) return { active: false };
        // Ends at the end of the "until" day in the Netherlands (23:59 CET = 22:59 UTC in winter).
        var end = Date.parse(c.until + "T23:59:59+01:00");
        return { active: Date.now() <= end, pct: c.pct, until: c.until, end: end, codes: c.codes || {} };
      });
    return p;
  }
  // Launch price in euros, rounded to whole cents like the checkout.
  function price(euros, pct) { return Math.round(euros * (100 - pct)) / 100; }
  function eur(x, lang) {
    var s = x % 1 ? x.toFixed(2) : String(x);
    return "€" + (lang === "en" ? s : s.replace(".", ","));
  }
  function day(iso, lang) {
    return new Date(iso + "T12:00:00Z").toLocaleDateString(lang === "en" ? "en-GB" : "nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  }
  function withCode(url, code) {
    if (!url || !code) return url;
    return url + (url.indexOf("?") < 0 ? "?" : "&") + "discount_code=" + encodeURIComponent(code);
  }
  /* The year pass (one payment, no renewal): today's price wherever a page has [data-yp].
       data-yp="price"  the price now          data-yp="offer"  "30% launch discount until ... Then €29."
       data-yp="next"   "From 1 February 2027 €29."
     Without an offer the page keeps its own €29 and the offer line stays hidden. */
  var YEAR = 29;
  function year() {
    return get().then(function (L) {
      var on = L.active && !!L.codes.once;
      return { price: on ? price(YEAR, L.pct) : YEAR, normal: YEAR, offer: on, pct: L.pct, until: L.until };
    });
  }
  function next(iso) { return new Date(Date.parse(iso + "T12:00:00Z") + 864e5).toISOString().slice(0, 10); }
  function paint() {
    year().then(function (y) {
      document.documentElement.classList.remove("yp-wait");   // /plus/ keeps the price's place free until now
      if (!y.offer) return;
      var both = function (f) { return '<span data-l="nl">' + f("nl") + '</span><span data-l="en">' + f("en") + "</span>"; };
      document.querySelectorAll("[data-yp]").forEach(function (el) {
        if (el.dataset.yp === "price") el.innerHTML = both(function (l) { return eur(y.price, l); });
        else if (el.dataset.yp === "next") {
          el.innerHTML = both(function (l) { return (l === "nl" ? "Vanaf " : "From ") + day(next(y.until), l) + " " + eur(y.normal, l) + "."; });
          el.hidden = false;
        } else {
          el.innerHTML = both(function (l) {
            return l === "nl" ? "<b>" + y.pct + "% introductiekorting tot en met " + day(y.until, l) + ".</b> Vanaf " + day(next(y.until), l) + " kost een jaar " + eur(y.normal, l) + "."
              : "<b>" + y.pct + "% launch discount until " + day(y.until, l) + ".</b> From " + day(next(y.until), l) + " a year costs " + eur(y.normal, l) + ".";
          });
          el.hidden = false;
        }
      });
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", paint); else paint();
  window.ZTLaunch = { paint: paint, year: year, get: get, price: price, eur: eur, day: day, withCode: withCode };
})();
