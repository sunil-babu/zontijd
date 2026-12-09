/* ZonTijd Plus in the browser: where the Plus service is, the personal link on this device, and calls.
   The personal link (zontijd.nl/plus/mijn/#CODE) works like a password. This device keeps the CODE in
   localStorage ("zt-plus-link") so the pages can switch on alerts; "Forget on this device" removes it.
   config.json is written at deploy (pages.yml, repository variable PLUS_API); no address = Plus not open. */
(function () {
  "use strict";
  var KEY = "zt-plus-link";
  var base = document.documentElement.dataset.base || "../";
  var cfgP = null;

  function testing() {
    if (/[?&]test\b/.test(location.search)) { try { localStorage.setItem("zt-plus-test", "1"); } catch (e) {} return true; }
    try { return localStorage.getItem("zt-plus-test") === "1"; } catch (e) { return false; }
  }

  // {api, open, mode, links: {plus_month, plus_year, live_month, live_year}, mail, show}
  // show = buy buttons may appear: live mode, or test mode on a browser that opened a page with ?test.
  function config() {
    if (cfgP) return cfgP;
    cfgP = fetch(base + "plus/config.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; })
      .then(function (c) {
        if (!c.api) return { api: "", open: false, links: {}, show: false };
        return fetch(c.api + "/config", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (w) {
          w.api = c.api; w.links = w.links || {};
          w.show = !!w.open && (w.mode === "live" || testing());
          return w;
        }).catch(function () { return { api: c.api, open: false, links: {}, show: false }; });
      });
    return cfgP;
  }

  function token() { try { return localStorage.getItem(KEY) || ""; } catch (e) { return ""; } }
  function setToken(t) { try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch (e) {} }
  function link(t) { return new URL(base + "plus/mijn/", location.href).href + "#" + (t || token()); }

  // call("/api/me") → Promise of {ok, status, body}
  function call(path, method, body, tok) {
    return config().then(function (c) {
      if (!c.api) return { ok: false, status: 0, body: { error: "not_open" } };
      var h = { "Content-Type": "application/json" }, t = tok || token();
      if (t) h.Authorization = "Bearer " + t;
      return fetch(c.api + path, { method: method || "GET", headers: h, body: body ? JSON.stringify(body) : undefined })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b }; }); })
        .catch(function () { return { ok: false, status: 0, body: { error: "offline" } }; });
    });
  }

  window.ZTPlus = { config: config, token: token, setToken: setToken, link: link, call: call, testing: testing };
})();
