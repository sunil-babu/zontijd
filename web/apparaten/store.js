/* The device vault's storage in this browser (IndexedDB "zontijd-vault"), shared by /apparaten/ and /oppaskaart/.
   Two stores: "kv" ("vault" = devices and house, "sitter" = the house-sitter card, "checks" = yearly checks, "meta" = this
   browser's own notes, "synced" = the vault at the last cloud sync, see sync.js) and "files" (photos and papers). The card and the checks have their own entries, so a tab that is
   still open with an older script can't overwrite them. Nothing here talks to a server. */
(function () {
  "use strict";
  var V = window.ZV, dbp = null, base = null, queue = Promise.resolve();

  function db() {
    if (!dbp) dbp = new Promise(function (ok, fail) {
      var r = indexedDB.open("zontijd-vault", 1);
      // Whichever page comes first makes both stores.
      r.onupgradeneeded = function () { r.result.createObjectStore("kv"); r.result.createObjectStore("files"); };
      r.onsuccess = function () { ok(r.result); };
      r.onerror = function () { fail(r.error); };
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (ok, fail) {
        var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
        t.oncomplete = function () { ok(out && "result" in out ? out.result : undefined); };
        t.onerror = function () { fail(t.error); };
        t.onabort = function () { fail(t.error || new Error("aborted")); };
      });
    });
  }
  var get = function (store, key) { return tx(store, "readonly", function (s) { return s.get(key); }); };
  var put = function (store, key, val) { return tx(store, "readwrite", function (s) { s.put(val, key); }); };
  var del = function (store, key) { return tx(store, "readwrite", function (s) { s["delete"](key); }); };

  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  // The three entries as one vault, in the order cleanVault uses.
  function join(vault, sitter, checks, raw) {
    var out = { devices: vault && Array.isArray(vault.devices) ? vault.devices : [], house: (vault && vault.house) || {} };
    if (!raw) sitter = V.cleanSitter(sitter);          // not while saving: a row someone is still filling in would go
    checks = V.cleanChecks(checks);
    if (sitter) out.sitter = sitter;
    if (checks.length) out.checks = checks;
    return out;
  }
  // -> Promise<vault>. Remembers what was loaded, so save() knows what this tab changed.
  function load() {
    return Promise.all([get("kv", "vault"), get("kv", "sitter"), get("kv", "checks")]).then(function (r) {
      var v = join(r[0], r[1], r[2]);
      base = copy(v);
      return v;
    });
  }
  /* Reads the vault again and writes this tab's changes on top, in one transaction. read() gives the page's vault, and
     write(vault) hands back the result when another tab had changed something too. One save at a time. */
  function save(read, write) {
    var run = queue.then(function () {
      var mine = copy(read()), was = base || { devices: [], house: {} }, now;
      return tx("kv", "readwrite", function (s) {
        var a = s.get("vault"), b = s.get("sitter"), c = s.get("checks");
        c.onsuccess = function () {
          now = V.mergeTab(was, join(a.result, b.result, c.result, true), mine);
          s.put({ devices: now.devices, house: now.house }, "vault");
          if (now.sitter && now.sitter.at) s.put(now.sitter, "sitter");
          if (now.checks) s.put(now.checks, "checks");
        };
      }).then(function () {
        base = copy(now);
        if (JSON.stringify(now) !== JSON.stringify(mine)) write(V.mergeTab(mine, now, copy(read())));   // typed on in the meantime? kept
      });
    });
    queue = run.catch(function () {});
    return run;
  }
  function wipe() {
    return Promise.all(["files", "kv"].map(function (n) { return tx(n, "readwrite", function (s) { s.clear(); }); })).then(function () { base = null; });
  }
  window.ZVStore = { tx: tx, get: get, put: put, del: del, load: load, save: save, wipe: wipe };
})();
