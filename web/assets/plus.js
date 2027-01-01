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

  // {api, open, mode, links: {plus_once, plus_month, plus_year, live_month, live_year, live_once}, mail, show, state}
  // show = buy buttons may appear: live mode, or test mode on a browser that opened a page with ?test.
  // state = "open", "off" (the server says Plus is not on sale, or this site has no Plus server) or "down" (no answer).
  function config() {
    if (cfgP) return cfgP;
    var none = function (api, state) { return { api: api, open: false, links: {}, show: false, state: state }; };
    cfgP = fetch(base + "plus/config.json", { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (c) {
      if (!c.api) return none("", "off");
      return fetch(c.api + "/config", { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (w) {
        w.api = c.api; w.links = w.links || {};
        w.show = !!w.open && (w.mode === "live" || testing());
        w.state = w.show ? "open" : "off";
        return w;
      }).catch(function () { return none(c.api, "down"); });
    }).catch(function () { return none("", "down"); });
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

  /* Buying, for /plus/ and /plus/meter/ (they also load launch.js). The page starts with the price and a button that waits. Then the server says "open" (on sale) or "off"
     (not on sale); no answer is "down". Only "off" says that Plus is not for sale. Test mode counts as open only
     in a browser that opened this page with ?test. data-when = the states in which a part shows. */
  function buy() {
    // "Email me when it opens": the visitor's own mail app sends it. Here we only count the click, anonymously.
    document.querySelectorAll("[data-interest-mail]").forEach(function(a){
      a.addEventListener("click", function(){ ZT.rep.count("plus_interest_" + a.dataset.interestMail); });
    });
    var LIVE_FROM = "2027-03-01", liveSoon = new Date().toISOString().slice(0, 10) < LIVE_FROM;   // Plus Live opens later (Sunil, 17 Dec)
    var live = document.querySelector("[data-live]"), mine = base + "plus/mijn/";
    function show(box, state){
      box.dataset.state = state;
      box.querySelectorAll("[data-when]").forEach(function(el){
        var on = el.dataset.when.split(" ").indexOf(state) >= 0;
        if (el.parentNode.classList.contains("stack")) el.classList.toggle("off", !on); else el.hidden = !on;
      });
    }
    function all(state){
      document.querySelectorAll("[data-buy=plus]").forEach(function(b){ show(b, state); });
      if (live) show(live, liveSoon ? "soon" : state);
      document.querySelectorAll("[data-buy]").forEach(ready);
    }
    all("loading");
    document.querySelectorAll("[data-buy]").forEach(function(box){
      var tick = box.querySelector("[data-consent]"), err = box.querySelector(".fielderr"), links = box.querySelectorAll("[data-link]");
      links.forEach(function(a){
        a.addEventListener("click", function(e){
          if (!tick.checked) { e.preventDefault(); e.stopImmediatePropagation(); tick.focus(); tick.closest("label").classList.add("need"); err.hidden = false; }
          else if (!a.href) { e.preventDefault(); e.stopImmediatePropagation(); }   // no answer from the server yet
        });
      });
      tick.addEventListener("change", function(){ tick.closest("label").classList.remove("need"); err.hidden = true; ready(box); });
    });
    // The button stays dark without the tick: a tap then points to the box. It fades only when buying can't be done: no
    // answer from the server yet (after the tick), or the server is down.
    function ready(box){
      var on = box.querySelector("[data-consent]").checked || box.dataset.state === "down";
      box.querySelectorAll("[data-link]").forEach(function(a){ a.setAttribute("aria-disabled", String(on && !a.href)); });
    }
    // No answer after 10 seconds: say so. A late answer still opens the button.
    var late = setTimeout(function(){ all("down"); }, 10000);
    Promise.all([config(), ZTLaunch.get()]).then(function(a){
      var c = a[0], L = a[1];
      clearTimeout(late);
      if (!c.show) { all(c.state === "down" ? "down" : "off"); return; }
      // Launch offer (web/launch.json): a Creem discount code on the links until the end date.
      var offer = !!(L.active && c.provider === "creem" && L.codes && L.codes.subs);
      if (offer) {
        document.querySelectorAll("[data-suboffer]").forEach(function(el){
          var en = !!el.closest("[data-l=en]"), sub = ZTLaunch.eur(ZTLaunch.price(2.99, L.pct), en ? "en" : "nl");
          el.textContent = en ? " (first 12 months " + sub + " if you start by " + ZTLaunch.day(L.until, "en") + ")" : " (eerste 12 maanden " + sub + " als je start tot en met " + ZTLaunch.day(L.until, "nl") + ")";
          el.hidden = false;
        });
      }
      if (live && !liveSoon) show(live, ["live_year", "live_month", "live_once"].some(function(k){ return c.links[k]; }) ? "open" : "off");   // on /plus/ this is one line without buttons
      document.querySelectorAll("[data-buy]").forEach(function(box){
        var links = Array.prototype.slice.call(box.querySelectorAll("[data-link]")), sold = links.filter(function(a){ return c.links[a.dataset.link]; });
        if (box.closest("[data-live]")) { if (liveSoon) return; } else show(box, sold.length ? "open" : "off");
        links.forEach(function(a){
          var url = c.links[a.dataset.link]; if (!url) { a.hidden = true; return; }
          if (offer) url = ZTLaunch.withCode(url, /_once$/.test(a.dataset.link) ? L.codes.once : L.codes.subs);
          var once = a.closest("[data-once]"); if (once) once.hidden = false;
          a.href = url + (url.indexOf("?") < 0 ? "?" : "&") + (c.provider === "creem" ? "metadata%5Blang%5D=" : "locale=") + (ZT.lang() === "en" ? "en" : "nl");
          a.removeAttribute("role");
          a.addEventListener("click", function(e){
            try { localStorage.setItem("zt-plus-consent", new Date().toISOString()); } catch (er) {}
            ZT.rep.count("plus_" + a.dataset.link); ZT.rep.count("buy");
            if (c.provider !== "creem" || a.dataset.busy) return;
            // A Creem checkout made for this click (language, consent time, launch code); the plain link is the fallback.
            e.preventDefault(); a.dataset.busy = "1"; a.setAttribute("aria-busy", "true");
            var once = /_once$/.test(a.dataset.link);
            call("/api/checkout", "POST", { plan: a.dataset.link, lang: ZT.lang() === "en" ? "en" : "nl", consent: true,
              code: offer ? (once ? L.codes.once : L.codes.subs) : "" }, "-").then(function(r){
              var go = (r.ok && r.body && r.body.url) || a.href;
              // The shop refused the launch code: say so before anyone pays the normal price.
              if (offer && r.ok && r.body && r.body.discount === false && !confirm(ZT.T("De introductiekorting lukte niet bij de betaaldienst. Je betaalt nu de normale prijs. Doorgaan?", "The launch discount didn't work at the payment service. You would pay the normal price. Continue?"))) { a.dataset.busy = ""; a.removeAttribute("aria-busy"); return; }
              location.href = go;
            });
          });
        });
        ready(box);
      });
      if (c.provider === "stripe") document.querySelectorAll("[data-payvia]").forEach(function(el){
        el.innerHTML = '<span data-l="nl">iDEAL of kaart via Stripe. Stoppen kan altijd op <a href="' + mine + '">Mijn Plus</a>.</span><span data-l="en">iDEAL or card via Stripe. Stop any time on <a href="' + mine + '">My Plus</a>.</span>';
      });
      if (c.mode !== "live") { var n = document.createElement("p"); n.className = "note amber"; n.textContent = "TEST MODE: " + (c.provider === "creem" ? "Creem test links. Pay with card 4111 1111 1111 1111." : "Stripe test links. Pay with card 4242 4242 4242 4242."); document.querySelector(".body").prepend(n); }
    });
  }

  // Links to /straatdeal/ appear only when the server says it is on for everybody.
  if (document.querySelector("[data-street-on]")) config().then(function (c) { if (c.street === "on") document.documentElement.classList.add("street-on"); });

  window.ZTPlus = { buy: buy, config: config, token: token, setToken: setToken, link: link, call: call, testing: testing };
})();
