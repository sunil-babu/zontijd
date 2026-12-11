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
  window.ZTLaunch = { get: get, price: price, eur: eur, day: day, withCode: withCode };
})();
