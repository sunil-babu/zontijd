/* What the house passport works out, without page code, so node can run it in the tests (tests/passport_check.mjs):
   a stable id per device, which devices of the list (/apparaten/) can be taken over, the price of a normal contract,
   and the backup that joins two browsers (V.mergeSync in apparaten/vault.js, the same rules as the device list).

   Cloud copy "m-pack" = {v: 1, f, pack: {house, devices, taken}, at, old}: f missing = written by the older script, which
   puts one whole passport over the other; old = the last version such a script wrote (what is missing there was not removed). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("../apparaten/vault.js"));
  else root.ZTPassport = factory(root.ZV);
})(this, function (V) {
  "use strict";
  var HOUSE = ["import", "gas", "export", "solar", "panels", "elec_price", "gas_price"], DEVICE = ["last_filters"];
  var KNOWN = { id: 1, key: 1, source: 1, history: 1, files: 1, extra: 1, other: 1 };
  // What is copied from the device list. Never notes and papers.
  var COPY = ["name", "category", "brand", "model", "serial", "installed", "bought", "warranty_years", "warranty_end", "service_months", "seller", "price"];
  var low = function (s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, ""); };
  var hex = function (n) { return ("0000000" + n.toString(16)).slice(-8); };
  function crc(s) { return V.crc32(unescape(encodeURIComponent(s)).split("").map(function (x) { return x.charCodeAt(0); })); }

  /* Passports from before had no ids. The id comes from what is filled in, so two browsers with the same copy give the same ids. */
  function withIds(pack) {
    var seen = {}, n = {};
    var devices = (Array.isArray(pack.devices) ? pack.devices : []).filter(function (d) { return d && typeof d === "object"; });
    devices.forEach(function (d) { if (/^[0-9a-f]{8}$/.test(d.id || "")) seen[d.id] = 1; });
    devices.forEach(function (d) {
      if (/^[0-9a-f]{8}$/.test(d.id || "") && d.id !== V.HOUSE_ID && seen[d.id] === 1) { seen[d.id] = 2; return; }
      var text = JSON.stringify(["category", "name", "brand", "model", "serial", "installed"].map(function (k) { return d[k] || ""; })), id;
      do { n[text] = (n[text] || 0) + 1; id = hex(crc(text + "#" + n[text])); } while (seen[id] || id === V.HOUSE_ID);
      d.id = id; seen[id] = 2;
    });
    return { house: pack.house && typeof pack.house === "object" ? pack.house : {}, devices: devices, taken: Array.isArray(pack.taken) ? pack.taken : [] };
  }

  // The same thing, typed by hand and also in the list: one serial number, or one brand and model without two different serial numbers.
  function sameDevice(a, b) {
    var x = low(a.serial), y = low(b.serial);
    if (x && y) return x === y;
    return (a.category || "other") === (b.category || "other") && !!low(a.brand) && !!low(a.model) && low(a.brand) === low(b.brand) && low(a.model) === low(b.model);
  }
  // The devices of the list that are not in the passport and were not taken over before.
  function offer(pack, list) {
    var left = pack.devices.slice();
    return (list || []).filter(function (d) {
      if (pack.taken.indexOf(d.id) >= 0 || left.some(function (p) { return p.id === d.id; })) return false;
      for (var i = 0; i < left.length; i++) if (sameDevice(left[i], d)) { left.splice(i, 1); return false; }   // one in the passport stands for one in the list
      return true;
    });
  }
  function copy(d) {
    var out = { id: d.id }, day = function (task) { var x = V.lastDone(d, task); return x ? V.iso(x) : ""; };
    COPY.forEach(function (k) { if (d[k] != null && d[k] !== "") out[k] = String(d[k]); });
    if (day("service")) out.last_service = day("service");
    if (day("filters")) out.last_filters = day("filters");
    return out;
  }
  function take(pack, list) {
    var add = offer(pack, list).map(copy);
    pack.devices = pack.devices.concat(add);
    pack.taken = pack.taken.concat(add.map(function (d) { return d.id; }));
    return add.length;
  }

  /* The middle price of the fixed one-year contracts on this site (web/check/data.json), and the day they were checked.
     null = no offers, so no amount. */
  function normal(data) {
    var o = ((data && data.offers) || []).filter(function (x) { return x.kind === "fixed1"; }), on = data && data.switch && data.switch.checked;
    var mid = function (k) {
      var l = o.map(function (x) { return x[k]; }).filter(function (x) { return x > 0; }).sort(function (a, b) { return a - b; }), n = l.length;
      return n ? n % 2 ? l[(n - 1) / 2] : (l[n / 2 - 1] + l[n / 2]) / 2 : null;
    };
    var kwh = mid("kwh"), gas = mid("gas");
    return kwh && gas && on ? { kwh: kwh, gas: gas, on: on } : null;
  }

  // Every field name in use, so a passport from a file or the phone loses nothing in the clean-up of the merge.
  function names(packs) {
    var h = {}, d = {}, plain = function (o, skip, into) {
      for (var k in o || {}) if (!skip[k] && !(k in Object.prototype) && (typeof o[k] === "string" || typeof o[k] === "number")) into[k] = 1;
    };
    HOUSE.forEach(function (k) { h[k] = 1; }); DEVICE.forEach(function (k) { d[k] = 1; });
    packs.forEach(function (p) { if (!p) return; plain(p.house, { other: 1 }, h); p.devices.forEach(function (x) { plain(x, KNOWN, d); }); });
    return { house: Object.keys(h).filter(function (k) { return V.HOUSE_FIELDS.indexOf(k) < 0; }).sort(), device: Object.keys(d).filter(function (k) { return V.FIELDS.indexOf(k) < 0; }).sort() };
  }
  function clean(pack, more) { var v = V.cleanVault(pack, more); return { house: v.house, devices: v.devices, taken: pack.taken.slice().sort() }; }
  var clone = function (x) { return JSON.parse(JSON.stringify(x)); };

  // Without a base: the only boiler here and the only boiler there are one boiler, also when one of them was changed since.
  function pair(local, remote) {
    var ids = {}, by = function (l, other) {
      var out = {}; l.forEach(function (d) { if (!other[d.id]) (out[d.category || "other"] = out[d.category || "other"] || []).push(d); }); return out;
    }, idsOf = function (l) { return l.reduce(function (o, d) { o[d.id] = 1; return o; }, {}); };
    var a = by(local.devices, idsOf(remote.devices)), b = by(remote.devices, idsOf(local.devices));
    for (var c in a) if (c !== "other" && a[c].length === 1 && (b[c] || []).length === 1 && !(low(a[c][0].serial) && low(b[c][0].serial) && low(a[c][0].serial) !== low(b[c][0].serial))) ids[a[c][0].id] = b[c][0].id;
    local.devices.forEach(function (d) { if (ids[d.id]) d.id = ids[d.id]; });
  }

  /* o: ZB (backup.js), who() = whose backup, data() = the passport on the page, adopt(pack, twice) = show and keep the joined one,
        notes() -> {ver, at, base: {ver, who, pack}} and note(notes) = what this browser knows about the cloud copy, at() = time of the last change here */
  function sync(o, tries) {
    var r, rver = 0, who = o.who(), sent, now;
    return o.ZB.getJSON("m-pack").then(function (got) {
      if (got && got.data && got.data.v === 1 && got.data.pack) { r = got.data; rver = got.ver; r.pack = withIds(r.pack); }
      var n = o.notes(), b = n.base && n.base.who === who && n.base.ver <= rver && o.at() ? n.base : null, mine = o.data(), old = 0;
      if (r) {
        old = r.f >= 3 ? r.old || 0 : rver;
        if (!b && n.ver === rver && o.at()) b = { ver: rver, pack: clone(r.pack) };        // the copy this browser saw last, before it kept a base
        var more = names([r.pack, mine, b && b.pack]), was = JSON.stringify(clean(mine, more));   // before the ids change
        if (!b) pair(mine, r.pack);
        var res = V.mergeSync(b && b.pack, r.pack, mine, { trust: !!b && b.ver >= old, dirty: !(n.ver && n.at === o.at()), more: more });
        now = { house: res.vault.house, devices: res.vault.devices, taken: mine.taken.concat(r.pack.taken.filter(function (x) { return mine.taken.indexOf(x) < 0; })) };
        var changed = JSON.stringify(clean(now, more)) !== was;
        if (changed) o.adopt(now, res.twice, r.at || 0);
        o.note({ ver: rver, at: o.at(), base: { ver: rver, who: who, pack: clone(r.pack) } });
        if (JSON.stringify(clean(now, more)) === JSON.stringify(clean(r.pack, more))) return;       // nothing new for the cloud
      } else if (!o.at()) return;                                                 // nothing here and nothing there
      sent = clone(o.data());
      var at = Math.max(Date.now(), (r && r.at || 0) + 1), seen = o.at();                                         // newer than any copy, so an older script takes it over whole
      return o.ZB.putJSON("m-pack", { v: 1, f: 3, pack: sent, at: at, old: old }, rver).then(function (x) {
        o.note({ ver: x.ver, at: seen, base: { ver: x.ver, who: who, pack: sent } });
      });
    }).catch(function (e) {
      if (e && e.code === "changed" && (tries || 0) < 3) return sync(o, (tries || 0) + 1);
      throw e;
    });
  }

  return { withIds: withIds, sameDevice: sameDevice, offer: offer, copy: copy, take: take, normal: normal, sync: sync, HOUSE: HOUSE };
});
