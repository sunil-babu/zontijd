/* The cloud sync of the device list: joins this browser, the cloud and the vault as it was at the last sync.
   No page code here: app.js hands over its storage and its list, and node can run it in the tests (tests/sync_check.mjs).

   The cloud holds one encrypted "m-vault" object plus one encrypted object per photo or paper ("f-<random>").
   m-vault = {v: 1, f, vault, fields, gone, files, old, at}:
     f       2 or missing = written by an older script, which puts one side's devices over the other's; 3 = this script
     fields  the device fields the writer knows, so a field it dropped is not taken for "emptied"
     gone    ids of removed devices, for a tab that still runs an older script
     files   "device id/file name" -> {o: object name, type}
     old     the last version that an older script wrote: whoever has not seen that version yet can't trust what is missing
   In this browser: kv "synced" = {ver, vault, who} is the base of the three-way merge (V.mergeSync). It is always read BEFORE the
   list is saved and written AFTER it, so the stored list never lags behind its base (that would look like "removed here").
   meta.cloud = {ver, who, files, gone, synced, gc, skipped, skip}: what this browser knows about the cloud copy. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZVSync = factory();
})(this, function () {
  "use strict";

  function fileType(name) {
    return /\.pdf$/i.test(name) ? "application/pdf" : /\.png$/i.test(name) ? "image/png" : /\.(jpe?g)$/i.test(name) ? "image/jpeg" :
      /\.webp$/i.test(name) ? "image/webp" : "application/octet-stream";
  }
  function fileKeys(v) {
    var out = [];
    v.devices.forEach(function (dev) { (dev.files || []).forEach(function (f) { out.push(dev.id + "/" + f.name); }); });
    return out;
  }
  // One after the other: IndexedDB and a phone's memory stay calm.
  function each(list, fn) { return list.reduce(function (p, x) { return p.then(function () { return fn(x); }); }, Promise.resolve()); }
  function sameBytes(a, b) {
    if (a.size !== b.size) return Promise.resolve(false);
    return Promise.all([a.arrayBuffer(), b.arrayBuffer()]).then(function (r) {
      var x = new Uint8Array(r[0]), y = new Uint8Array(r[1]);
      for (var i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
      return true;
    });
  }
  // "bon.jpg" -> "bon-2.jpg", a name that is not taken yet and still a valid one (80 characters at most).
  function otherName(name, taken) {
    var m = /^(.*?)(\.[^.]*)?$/.exec(name), ext = m[2] || "", n = 2, out;
    do { out = m[1].slice(0, 80 - ext.length - 1 - String(n).length) + "-" + n + ext; n++; } while (taken(out));
    return out;
  }

  /* o: V (vault.js), ZB (backup.js), get/put/del (this browser's storage), swap(key, blob, newKey, newBlob) (both in one go),
        data() = the page's list now, adopt(vault), keep() = save the page's list, meta() = this browser's notes,
        limit() = most devices in the cloud or null, changed(twice) = the list changed (twice = fields with two versions), skipped(n) */
  function create(o) {
    var V = o.V, ZB = o.ZB;
    // Whose backup this is (a number, not the address): notes about another backup are worth nothing.
    function owner() { var s = ZB.state(); return V.crc32(unescape(encodeURIComponent(s.email + "|" + s.code)).split("").map(function (x) { return x.charCodeAt(0); })); }
    var text = function (v) { return JSON.stringify(V.cleanVault(v)); };

    /* Two browsers each added a different paper under one name. Ours gets a new name, the other one comes down under the old name.
       Only papers this browser never sent up or fetched are compared. */
    function apart(r, known) {
      var list = [];
      o.data().devices.forEach(function (dev) {
        (dev.files || []).forEach(function (f) { var k = dev.id + "/" + f.name; if (r.files && r.files[k] && !(known && known[k])) list.push([dev.id, f.name, k]); });
      });
      return each(list, function (x) {
        return o.get("files", x[2]).then(function (mine) {
          if (!mine) return;
          return ZB.getBlob(r.files[x[2]].o, r.files[x[2]].type || fileType(x[1])).then(function (theirs) {
            if (!theirs) return;
            return sameBytes(mine, theirs).then(function (same) {
              var dev = o.data().devices.filter(function (d) { return d.id === x[0]; })[0];
              var f = !same && dev && (dev.files || []).filter(function (y) { return y.name === x[1]; })[0];
              if (!f) return;
              var all = Object.keys(r.files).concat(fileKeys(o.data()));
              var name = otherName(x[1], function (n) { return all.indexOf(x[0] + "/" + n) >= 0; });
              return o.swap(x[2], theirs, x[0] + "/" + name, mine).then(function () { f.name = name; });
            });
          });
        });
      });
    }

    function run(tries, sent) {
      var who = owner(), c = o.meta().cloud || {}, base = null, stored, r = null, rver = 0, files = {}, skip = {}, skipped = 0, fetched = false, gone;
      if (c.who && c.who !== who) c = {};
      return o.get("kv", "synced").then(function (b) {
        base = b && b.vault && b.ver && b.who === who ? b : null;
        stored = base && base.ver;
        return o.keep();                                          // what another tab saved is ours too
      }).then(function () { return ZB.getJSON("m-vault"); }).then(function (remote) {
        if (remote && remote.data && remote.data.v === 1) { r = remote.data; rver = remote.ver; }
        if (r) return apart(r, c.files);
      }).then(function () {
        if (!r) return;
        if (base && base.ver > rver) base = null;                 // another account, or a backup that was started again
        var old = r.f >= 3 ? r.old || 0 : rver;
        // Before this script there was no base. The cloud copy is still the one this browser saw last? Then that is the base.
        if (!base && c.ver === rver) base = { ver: rver, vault: r.vault };
        var known = base && V.cleanVault(base.vault), mine = o.data(), had = c.gone || [];
        // An empty list never empties the cloud, unless the person removed those devices here.
        if (known && !mine.devices.length) known.devices = known.devices.filter(function (d) { return had.indexOf(d.id) >= 0; });
        var res = V.mergeSync(known, r.vault, mine, { trust: !!base && base.ver >= old, dirty: !c.ver || o.meta().changed !== c.synced,
          gone: r.gone || [], fields: r.fields });
        var changed = text(mine) !== JSON.stringify(res.vault);
        if (changed) o.adopt(res.vault);                          // right away: nothing can be typed in between
        return o.keep().then(function () {
          if (stored !== rver) return o.put("kv", "synced", { ver: rver, vault: V.cleanVault(r.vault), who: who });
        }).then(function () { if (changed) o.changed(res.twice); });
      }).then(function () {
        [c.files, sent, r && r.files].forEach(function (m) { for (var k in m || {}) files[k] = m[k]; });
        // Photos and papers this browser doesn't have yet come down from the cloud.
        return each(fileKeys(o.data()), function (k) {
          return o.get("files", k).then(function (have) {
            if (have || !files[k]) return;
            return ZB.getBlob(files[k].o, files[k].type || fileType(k)).then(function (b) { if (b) { fetched = true; return o.put("files", k, b); } });
          });
        });
      }).then(function () {
        if (fetched) o.changed(0);
        var now = o.data(), listed = (r && r.files) || {};
        var need = !r || c.redo || text(now) !== text(r.vault) || fileKeys(now).some(function (k) { return !listed[k] && !(c.skip || {})[k]; });
        gone = (c.gone || []).concat((r && r.gone) || []);
        if (!need) {
          files = fileKeys(now).reduce(function (m, k) { if (files[k]) m[k] = files[k]; return m; }, {});
          skip = c.skip || {}; skipped = c.skipped || 0;
          return rver;
        }
        // Free plan: more devices than the cloud keeps? Pause here, before any upload; nothing is lost.
        var most = o.limit();
        if (most != null && now.devices.length > most) {
          var e = new Error("device_limit"); e.code = "device_limit"; e.info = { limit: most, devices: now.devices.length }; throw e;
        }
        var full = false, there = {};
        return ZB.list().then(function (l) {
          l.objects.forEach(function (x) { there[x.name] = 1; });
          // New photos and papers go up first, each encrypted on its own; then the list that points to them.
          return each(fileKeys(now), function (k) {
            if (files[k] && there[files[k].o]) return;            // really there: a cleaned-up file goes up again
            delete files[k];
            if (full) { skip[k] = 1; skipped++; return; }
            return o.get("files", k).then(function (blob) {
              if (!blob) { skip[k] = 1; return; }
              return ZB.fits(blob.size).then(function (ok) {
                if (!ok) { skip[k] = 1; skipped++; return; }
                var name = ZB.fileName();
                return ZB.putBlob(name, blob).then(function () { files[k] = sent[k] = { o: name, type: blob.type || fileType(k) }; },
                  function (e) { if (e.code === "quota" || e.code === "too_big") { skip[k] = 1; skipped++; full = e.code === "quota"; } else throw e; });
              });
            });
          });
        }).then(function () {
          var snap = V.cleanVault(o.data()), keep = {}, ids = {};  // from here on, what is typed is for the next sync
          fileKeys(snap).forEach(function (k) { if (files[k]) keep[k] = files[k]; });
          files = keep;
          snap.devices.forEach(function (d) { ids[d.id] = 1; });
          gone = gone.filter(function (id, i, a) { return !ids[id] && a.indexOf(id) === i; }).slice(-500);
          return o.keep().then(function () {
            return ZB.putJSON("m-vault", { v: 1, f: 3, vault: snap, fields: V.FIELDS, gone: gone, files: files,
              old: r ? (r.f >= 3 ? r.old || 0 : rver) : 0, at: new Date().toISOString() }, rver, snap.devices.length);
          }).then(function (res) {
            return o.put("kv", "synced", { ver: res.ver, vault: snap, who: who }).then(function () { return res.ver; });
          });
        });
      }).then(function (ver) {
        var m = o.meta();
        if (m.cloud && (!m.cloud.who || m.cloud.who === who)) gone = gone.concat(m.cloud.gone || []);       // removed while this sync was running
        m.cloud = { ver: ver, who: who, files: files, gone: gone.filter(function (id, i, a) { return a.indexOf(id) === i; }).slice(-500),
          synced: m.changed, gc: c.gc, skipped: skipped, skip: skip };
        return o.put("kv", "meta", m).then(function () { if (skipped && skipped !== c.skipped) o.skipped(skipped); });
      }).catch(function (e) {
        // Another device saved just now: once more, on top of what is here (what was typed in the meantime included).
        if (e && e.code === "changed" && tries < 4) return run(tries + 1, sent);
        throw e;
      });
    }

    var busy = null;
    function sync() {
      if (!busy) busy = run(0, {}).then(function (x) { busy = null; return x; }, function (e) { busy = null; throw e; });
      return busy;
    }
    /* Once a day: remove cloud files nothing points to any more (a day old, so another device's upload that is still
       on its way is left alone). A paper that is on the list but no longer in the cloud goes up again at the next sync. */
    function clean(today) {
      var c = o.meta().cloud;
      if (!c || c.gc === today) return Promise.resolve();
      var used = {}, there = {}, lost = [];
      for (var k in c.files) used[c.files[k].o] = 1;
      return ZB.list().then(function (l) {
        var old = Date.now() / 1000 - 86400;
        l.objects.forEach(function (x) { there[x.name] = 1; });
        lost = Object.keys(c.files).filter(function (k) { return !there[c.files[k].o]; });
        return Promise.all(l.objects.filter(function (x) { return /^f-/.test(x.name) && !used[x.name] && x.updated < old; })
          .map(function (x) { return ZB.del(x.name); }));
      }).then(function () { return Promise.all(lost.map(function (k) { return o.get("files", k); })); }).then(function (have) {
        c.gc = today;
        if (have.some(Boolean)) c.redo = 1;
        return o.put("kv", "meta", o.meta());
      }).catch(function () {});
    }
    return { sync: sync, clean: clean, busy: function () { return busy; } };
  }

  return { create: create, fileKeys: fileKeys, otherName: otherName };
});
