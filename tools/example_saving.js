/* Puts the saving of the /contract/ example (the made-up De Vries family) in the first bubble on the start page.
     node tools/example_saving.js site
   pages.yml runs it at every publish, on the published copies: the same example bill, prices (check/data.json) and sums
   as the contract page, so the two pages can't differ (tests/test_easy.py opens both and compares).
   Under EUR 25 a year /contract/ says "your contract fits well", without an amount; then the bubble keeps its text without one. */
"use strict";
const fs = require("fs"), path = require("path");
const site = path.resolve(process.argv[2] || "site"), at = (...p) => path.join(site, ...p);
const Bill = require(at("assets", "bill.js")), Example = require(at("assets", "example.js"));
const Engage = require(at("assets", "engage.js")), Report = require(at("rapport", "report.js"));

/* The same steps as fill(), run() and render() in web/contract/contract.js. */
function saving(D) {
  const f = Bill.parse(Example.bill).fields, y = Bill.yearly(f);
  const type = f.type === "variable" || f.type === "dynamic" ? f.type : f.high != null && f.low != null ? "tou" : "fixed";
  const own = Engage.contractOf({ type, taxIn: !!f.taxIncluded, kwh: f.kwh, high: f.high, low: f.low, markup: f.markup,
    feeFee: f.feeFee, feed: f.feed, gasPrice: f.gasPrice, fees: f.fees }, D.switch.tax);
  const year = Report.billYear({ imp: y.imp, exp: y.exp || 0, solar: y.exp > 0, ev: false }, D);
  const r = Report.report(year, D, { current: own && Report.validOwn(own) ? own : "unknown", gasM3: y.gas || 0, gasPrice: f.gasPrice || 0, heat: "gas" });
  return r.switchGain + r.gasGain;
}

const gain = saving(JSON.parse(fs.readFileSync(at("check", "data.json"), "utf8")));
if (!Number.isFinite(gain)) throw new Error("no saving for the example: " + gain);
const page = at("index.html"), html = fs.readFileSync(page, "utf8"), slot = /<!--saving-->[\s\S]*?<!--\/saving-->/;
if (!slot.test(html)) throw new Error("no place for the saving in " + page);
if (gain >= 25) {
  const n = Math.round(gain / 10) * 10, eur = (l) => "€" + n.toLocaleString(l);
  fs.writeFileSync(page, html.replace(slot, () => "<!--saving-->" +
    `<span data-l="nl"><b><strong>${eur("nl-NL")}</strong> per jaar minder</b> <small>Beter energiecontract (voorbeeld)</small></span>` +
    `<span data-l="en"><b><strong>${eur("en-GB")}</strong> a year less</b> <small>Better energy contract (example)</small></span><!--/saving-->`));
}
console.log("Start page: the contract example saves " + gain.toFixed(2) + " a year" + (gain >= 25 ? "" : ", too little to mention"));
