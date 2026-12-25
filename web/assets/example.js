/* Familie De Vries: one made-up household for "Bekijk een voorbeeld" on every tool.
   A terraced house with solar panels, a boiler of 12 years old and a washing machine of 3 years old.
   Nobody real. A tool fills itself with these values in memory only: an example never reads, writes or
   overwrites anything in the visitor's browser (tests/test_easy.py). Dates move along with today. */
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make(); else root.ZTExample = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var iso = function (d) { return d.toISOString().slice(0, 10); };
  // today minus some years and months, as YYYY-MM-DD
  function ago(years, months, now) {
    var d = now ? new Date(now) : new Date();
    return iso(new Date(Date.UTC(d.getUTCFullYear() - years, d.getUTCMonth() - (months || 0), 1)));
  }
  return {
    name: "De Vries",
    ago: ago,
    use: { imp: 3200, exp: 2200, gas: 1050, home: "terraced", m2: 120, people: 4, built: 1985, kwp: 3.6 },
    pay: 120,
    // The yearly bill, as text: the same reader handles it as a real one.
    bill: ["Jaarafrekening", "Energieleverancier (voorbeeld)", "Factuurdatum: 14-01-2027", "Afrekenperiode 01-01-2026 t/m 31-12-2026",
      "Uw contract: Vast 1 jaar, dag- en nachttarief", "Uw tarieven staan vast tot 31-03-2027",
      "Elektriciteit", "Levering normaal 1.640 kWh", "Levering dal 1.560 kWh", "Teruglevering normaal 1.780 kWh", "Teruglevering dal 420 kWh",
      "Leveringstarief normaal 1.640 kWh x € 0,11210", "Leveringstarief dal 1.560 kWh x € 0,10050", "Energiebelasting 1.000 kWh x € 0,10154",
      "Terugleverkosten 2.200 kWh x € 0,05500", "Vaste leveringskosten 12 mnd x € 6,61",
      "Gas", "Verbruik gas 1.050 m³", "Leveringstarief gas 1.050 m³ x € 0,68000", "Energiebelasting gas 1.050 m³ x € 0,57816",
      "Vaste leveringskosten gas 12 mnd x € 6,61", "Netbeheerkosten 12 mnd x € 38,20", "Alle bedragen excl. btw", "Btw 21% € 402,18"].join("\n"),
    // Their list for Mijn huis, in the shape of the device vault. The boiler's yearly service is a month late.
    vault: function (now, en) {
      var dev = function (id, category, name, more) { more.id = id; more.category = category; more.name = name; more.key = ""; more.source = "you"; more.files = []; more.history = more.history || []; return more; };
      return { house: { name: "De Vries" }, devices: [
        dev("0000de01", "boiler", en ? "Boiler" : "CV-ketel", { installed: ago(12, 0, now), seller: en ? "Example Heating" : "Voorbeeld Warmte BV", history: [{ date: ago(1, 1, now), kind: "service", what: "" }] }),
        dev("0000de02", "washer", en ? "Washing machine" : "Wasmachine", { bought: ago(3, 1, now), price: "700" }),
        dev("0000de03", "solar_panels", en ? "Solar panels" : "Zonnepanelen", { installed: "2021-06-15", warranty_end: "2033-06-15" })
      ] };
    },
    washer: function (now) { return { cat: "washer", date: ago(3, 1, now), price: 700 }; }
  };
});
