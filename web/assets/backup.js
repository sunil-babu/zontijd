/* ZonTijd cloud backup in the browser (optional): log in with an emailed code, and every object is
   encrypted HERE before it is uploaded (AES-GCM 256, key from the recovery code). The recovery code never
   leaves this browser, so ZonTijd can't read the backup. backup_worker.js only stores the encrypted text.
   This browser keeps {email, token, code} in localStorage ("zt-backup") so syncing needs no new login;
   "Log out on this device" and "Delete everything" remove it.
   backup.json is written at deploy (pages.yml, repository variable BACKUP_API); no address = no cloud. */
(function () {
  "use strict";
  var KEY = "zt-backup";
  var base = document.documentElement.dataset.base || "../";
  var ALPHA = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";      // Crockford base32: no I, L, O, U
  var enc = new TextEncoder(), dec = new TextDecoder();
  var cfgP = null;

  // ------------------------------------------------------------ the recovery code (120 random bits)

  function encode(b) {
    var bits = 0, val = 0, out = "";
    for (var i = 0; i < b.length; i++) {
      val = ((val << 8) | b[i]) & 0xffff; bits += 8;
      while (bits >= 5) { out += ALPHA[(val >>> (bits - 5)) & 31]; bits -= 5; }
    }
    return out.match(/.{4}/g).join("-");
  }
  function newCode() { return encode(crypto.getRandomValues(new Uint8Array(15))); }
  // Forgiving: lower case, spaces, O for 0 and I/L for 1 are all fine. Returns the 15 bytes or null.
  function codeBytes(code) {
    var s = String(code || "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1").replace(/[^0-9A-Z]/g, "");
    if (s.length !== 24) return null;
    var out = [], bits = 0, val = 0;
    for (var i = 0; i < s.length; i++) {
      var v = ALPHA.indexOf(s[i]);
      if (v < 0) return null;
      val = ((val << 5) | v) & 0xffff; bits += 5;
      if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return new Uint8Array(out);
  }
  function tidy(code) { var b = codeBytes(code); return b ? encode(b) : null; }

  var keyP = {};
  function key(code) {
    if (!keyP[code]) keyP[code] = crypto.subtle.importKey("raw", codeBytes(code), "HKDF", false, ["deriveKey"]).then(function (k) {
      return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("zontijd-backup-v1"), info: enc.encode("objects") },
        k, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    });
    return keyP[code];
  }

  function toB64(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromB64(text) {
    var s = atob(text), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  // [1][12-byte IV][AES-GCM ciphertext], with the object's name as extra authenticated data so one
  // object can't be swapped for another.
  function seal(code, name, bytes) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return key(code).then(function (k) {
      return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: enc.encode(name) }, k, bytes);
    }).then(function (ct) {
      var out = new Uint8Array(13 + ct.byteLength);
      out[0] = 1; out.set(iv, 1); out.set(new Uint8Array(ct), 13);
      return toB64(out);
    });
  }
  function open(code, name, text) {
    var all = fromB64(text);
    if (all[0] !== 1) return Promise.reject(new Error("format"));
    return key(code).then(function (k) {
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: all.subarray(1, 13), additionalData: enc.encode(name) }, k, all.subarray(13));
    }).then(function (b) { return new Uint8Array(b); }, function () { var e = new Error("wrong_code"); e.code = "wrong_code"; throw e; });
  }

  // ------------------------------------------------------------ this browser's login

  function state() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function setState(s) { try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch (e) {} }
  function patch(p) { var s = state(); for (var k in p) s[k] = p[k]; setState(s); return s; }
  var on = function () { var s = state(); return !!(s.token && s.code); };

  function config() {
    if (cfgP) return cfgP;
    cfgP = fetch(base + "assets/backup.json", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; })
      .then(function (c) {
        if (!c.api) return { api: "", open: false };
        return fetch(c.api + "/config", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (w) {
          w.api = c.api; return w;
        }).catch(function () { return { api: c.api, open: false }; });
      });
    return cfgP;
  }

  function call(method, path, body, headers) {
    return config().then(function (c) {
      if (!c.api) throw Object.assign(new Error("not_open"), { code: "not_open" });
      var h = headers || {}, s = state();
      if (s.token) h.Authorization = "Bearer " + s.token;
      if (body != null && typeof body !== "string") { h["Content-Type"] = "application/json"; body = JSON.stringify(body); }
      else if (typeof body === "string") h["Content-Type"] = "text/plain";
      return fetch(c.api + path, { method: method, headers: h, body: body, cache: "no-store" });
    }).then(function (r) {
      if (r.status === 401 && !/\/api\/(code|login)$/.test(path)) { patch({ token: "" }); }
      return r;
    });
  }
  function jsonOf(r) {
    return r.json().catch(function () { return {}; }).then(function (b) {
      if (!r.ok) { var e = new Error(b.error || "http_" + r.status); e.code = b.error || "http_" + r.status; e.info = b; e.status = r.status; throw e; }
      return b;
    });
  }

  function sendCode(email, lang) { return call("POST", "/api/code", { email: email, lang: lang }).then(jsonOf); }
  function login(email, code) {
    return call("POST", "/api/login", { email: email, code: code }).then(jsonOf).then(function (b) {
      patch({ email: String(email).trim().toLowerCase(), token: b.token });
      return keep(b);
    });
  }
  // The account's plan as the Worker last told it: {plan: free|plus|live, limit (null = none), devices, quota, used, reminders}
  var lastInfo = null;
  function keep(b) { if (b && b.plan) lastInfo = b; return b; }
  function info() { return lastInfo; }
  function list() { return call("GET", "/api/list").then(jsonOf).then(keep); }

  // Plus: hand this browser's Plus personal link (assets/plus.js) to the backup Worker, which checks it
  // with the Plus Worker and remembers only the plan and until when. Once a day at most, quietly.
  function plusToken() { return window.ZTPlus && ZTPlus.token ? ZTPlus.token() : ""; }
  function linkPlus(force) {
    var s = state(), t = plusToken(), today = new Date().toISOString().slice(0, 10);
    if (!t || !on()) return Promise.resolve(null);
    var i = lastInfo, soon = i && i.plus_until && i.plus_until * 1000 - Date.now() < 5 * 864e5;
    if (!force && s.plusTry === today) return Promise.resolve(null);
    if (!force && i && i.plan !== "free" && !soon) return Promise.resolve(null);
    patch({ plusTry: today });
    return call("POST", "/api/plus", { token: t }).then(jsonOf).then(keep);
  }
  // Email reminders (Plus): items = [{id, k, d, n, b}]; null switches them off.
  function reminders(items) {
    var p = items ? call("PUT", "/api/reminders", { email: state().email, lang: lang(), items: items }) : call("DELETE", "/api/reminders");
    return p.then(jsonOf).then(function (b) { if (lastInfo) lastInfo.reminders = !!b.on; return b; });
  }

  // The friendly "this is a Plus thing" box: buy link when Plus is for sale, otherwise "coming soon".
  // what: "devices" | "space" | "email" | "claim" | "street". Returns HTML; the buttons are plain links.
  function upsell(what, sellable) {
    var lead = {
      devices: T("Gratis bewaart de cloud-backup " + freeN() + " apparaten. In deze browser kun je er zoveel kwijt als je wilt. Met Plus gaan ze allemaal de cloud in, met meer ruimte en herinneringen per mail.",
        "For free, the cloud backup keeps " + freeN() + " devices. In this browser you can keep as many as you like. With Plus they all go to the cloud, with more space and reminders by email."),
      space: T("Je gratis cloud-ruimte is vol. Plus geeft je 10 keer zoveel ruimte.", "Your free cloud space is full. Plus gives you 10 times the space."),
      email: T("Met Plus mailen we je 90 en 30 dagen voordat een garantie afloopt, en voor elke onderhoudsbeurt en filterwissel. De agenda-herinneringen blijven gratis.",
        "With Plus we email you 90 and 30 days before a warranty ends, and before every service and filter change. Calendar reminders stay free."),
      claim: T("Met Plus mailen we je op deze dag als je nog niets van de winkel hebt gehoord. Een agenda-herinnering blijft gratis.", "With Plus we email you on this day if you have heard nothing from the shop. A calendar reminder stays free."),
      street: T("Met Plus mailen we je elk jaar 60 dagen vooraf om je straat weer te vragen. Het bericht en de aanvraag blijven gratis.", "With Plus we email you every year, 60 days ahead, to ask your street again. The message and the request stay free.")
    }[what] || "";
    var plus = base + "plus/#apparaten";
    return '<div class="zbup"><p>' + esc(lead) + "</p>" + (sellable
      ? '<a class="btn primary sm" href="' + plus + '"><span>' + T("Bekijk Plus · één jaar, geen abonnement", "See Plus · one year, no subscription") + "</span></a>"
      : '<a class="btn ghost sm" href="' + plus + '"><span>' + T("Plus komt eraan · mail me als het start", "Plus is coming · email me when it opens") + "</span></a>") +
      '<p class="hint">' + T("Al Plus? Open je persoonlijke Plus-link (uit je mail) in deze browser, dan telt het hier ook.", "Already on Plus? Open your personal Plus link (from your email) in this browser and it counts here too.") + "</p></div>";
  }
  var cfgFree = 3;
  function freeN() { return (lastInfo && lastInfo.limit) || cfgFree; }
  function sellable() {
    return window.ZTPlus ? ZTPlus.config().then(function (c) { return !!c.show; }, function () { return false; }) : Promise.resolve(false);
  }

  // Objects: "m-<name>" (JSON) and "f-<hex>" (files). ifVer: the version this change was based on
  // (0 = new); the server answers 409 "changed" when another device saved in between.
  function getBytes(name) {
    return call("GET", "/api/o/" + name).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) return jsonOf(r);
      var ver = Number(r.headers.get("X-Ver") || 0);
      return r.text().then(function (t) { return open(state().code, name, t); }).then(function (b) { return { ver: ver, bytes: b }; });
    });
  }
  // devices: how many devices this vault holds (only for "m-vault"; the Worker can't read it to count).
  function putBytes(name, bytes, ifVer, devices) {
    return seal(state().code, name, bytes).then(function (text) {
      var h = ifVer == null ? {} : { "X-If-Ver": String(ifVer) };
      if (devices != null) h["X-Devices"] = String(devices);
      return call("PUT", "/api/o/" + name, text, h);
    }).then(jsonOf);
  }
  function getJSON(name) {
    return getBytes(name).then(function (o) { return o && { ver: o.ver, data: JSON.parse(dec.decode(o.bytes)) }; });
  }
  function putJSON(name, data, ifVer, devices) { return putBytes(name, enc.encode(JSON.stringify(data)), ifVer, devices); }
  function getBlob(name, type) {
    return getBytes(name).then(function (o) { return o && new Blob([o.bytes], { type: type || "application/octet-stream" }); });
  }
  function putBlob(name, blob) {
    return blob.arrayBuffer().then(function (b) { return putBytes(name, new Uint8Array(b)); });
  }
  // The small "m-key" object proves which recovery code belongs to this account, so a typo can never
  // start a second, differently encrypted backup next to the first.
  function checkCode(code) {
    patch({ code: code });
    return getJSON("m-key").then(function (o) { if (!o) return putJSON("m-key", { v: 1 }, 0); });
  }
  function del(name) { return call("DELETE", "/api/o/" + name).then(jsonOf); }
  // Would this many bytes fit in one object? (base64 makes them a third bigger)
  function fits(bytes) { return config().then(function (c) { return !c.max || Math.ceil((bytes + 29) / 3) * 4 <= c.max; }); }
  function fileName() {
    return "f-" + Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(10)), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  function logout() {
    var p = state().token ? call("POST", "/api/logout").catch(function () {}) : Promise.resolve();
    return p.then(function () { setState(null); });
  }
  function deleteAll() {
    return call("DELETE", "/api/account").then(jsonOf).then(function () { setState(null); });
  }

  // ------------------------------------------------------------ the card on a page

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function T(nl, en) { return window.ZT ? ZT.T(nl, en) : nl; }
  function lang() { return window.ZT ? ZT.lang() : "nl"; }
  function size(n) { return n >= 1048576 ? (n / 1048576).toFixed(1).replace(/\.0$/, "").replace(".", lang() === "en" ? "." : ",") + " MB" : Math.max(1, Math.round(n / 1024)) + " kB"; }
  function when(ms) {
    if (!ms) return T("nog niet", "not yet");
    var d = new Date(ms), today = new Date().toDateString() === d.toDateString();
    return (today ? T("vandaag ", "today ") : d.toLocaleDateString(lang() === "en" ? "en-GB" : "nl-NL", { day: "numeric", month: "short" }) + " ") +
      d.toLocaleTimeString(lang() === "en" ? "en-GB" : "nl-NL", { hour: "2-digit", minute: "2-digit" });
  }
  function errText(e) {
    var c = (e && e.code) || (e && e.message) || "";
    return {
      bad_email: T("Dat e-mailadres klopt niet.", "That email address doesn't look right."),
      wait: T("Even wachten, je kunt zo een nieuwe code vragen.", "Wait a moment, then ask for a new code."),
      too_many: T("Vandaag al veel codes gevraagd. Probeer het morgen weer.", "Many codes asked today already. Try again tomorrow."),
      busy: T("Het is druk: vandaag kunnen er geen codes meer weg. Probeer het morgen.", "Busy: no more codes can go out today. Try tomorrow."),
      mail_failed: T("De mail kon niet weg. Probeer het later nog eens.", "The email couldn't be sent. Try again later."),
      bad_code: T("Die code klopt niet.", "That code isn't right.") + (e && e.info && e.info.left != null ? T(" Nog " + e.info.left + " pogingen.", " " + e.info.left + " tries left.") : ""),
      code_expired: T("Die code is verlopen. Vraag een nieuwe.", "That code has expired. Ask for a new one."),
      wrong_code: T("Deze herstelcode opent de backup niet. Kijk hem na (op je andere apparaat onder 'Herstelcode tonen').", "This recovery code doesn't open the backup. Check it (on your other device under 'Show recovery code')."),
      quota: T("Je cloud-ruimte is vol. Grote bestanden blijven alleen in deze browser.", "Your cloud space is full. Big files stay in this browser only."),
      device_limit: T("De cloud-backup is gepauzeerd: je hebt meer apparaten dan er gratis in de cloud passen. Alles staat veilig in deze browser, en de cloud houdt de laatste versie.",
        "The cloud backup is paused: you have more devices than fit in the cloud for free. Everything is safe in this browser, and the cloud keeps the last version."),
      full: T("De cloud-backup zit tijdelijk vol. Alles staat veilig in deze browser; probeer het later weer.", "The cloud backup is temporarily full. Everything is safe in this browser; try again later."),
      plus_needed: T("Dat hoort bij Plus.", "That comes with Plus."),
      not_active: T("Je Plus is niet (meer) actief. Kijk op Mijn Plus.", "Your Plus isn't active (any more). Check My Plus."),
      unknown_link: T("Deze Plus-link is onbekend. Open de link uit je Plus-mail opnieuw.", "This Plus link is unknown. Open the link from your Plus email again."),
      plus_not_open: T("Plus is nog niet te koop.", "Plus isn't for sale yet."),
      logged_out: T("Je bent uitgelogd. Log opnieuw in met je e-mail.", "You're logged out. Log in again with your email."),
      not_open: T("De cloud-backup is nog niet beschikbaar.", "The cloud backup isn't available yet.")
    }[c] || T("Er ging iets mis (" + c + "). Probeer het zo nog eens.", "Something went wrong (" + c + "). Try again shortly.");
  }

  function download(name, text) {
    var a = document.createElement("a"), u = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  }
  function codeFile(code, email) {
    return T("ZonTijd herstelcode voor je cloud-backup\n\n", "ZonTijd recovery code for your cloud backup\n\n") + code + "\n\n" +
      T("E-mail: ", "Email: ") + email + "\n" +
      T("Nodig om je backup op een ander apparaat of na het wissen van je browser te openen: zontijd.nl/apparaten/ > Cloud-backup.\n" +
        "Bewaar hem goed (wachtwoordmanager of geprint). ZonTijd kan hem niet terughalen.\n",
        "Needed to open your backup on another device or after clearing your browser: zontijd.nl/apparaten/ > Cloud backup.\n" +
        "Keep it safe (password manager or printed). ZonTijd can't get it back for you.\n");
  }

  // opts: { sync: function () -> Promise (runs the page's own sync), what: [nl, en] (what is backed up) }
  function mount(el, opts) {
    if (!el || !window.crypto || !crypto.subtle) return;
    var view = on() ? "on" : "off", email = state().email || "", busy = false, msg = "", err = "", info = null, pendingCode = "";
    var upWhat = "", canBuy = false;
    sellable().then(function (b) { canBuy = b; if (upWhat) draw(); });
    // "Free · 2 of 3 devices in the cloud" or "Plus · all devices", under the backup's status line.
    function planLine() {
      if (!info || !info.plan) return "";
      var n = opts.count ? opts.count() : info.devices || 0;
      if (info.plan !== "free") return '<p class="hint"><span class="badge yes">' + (info.plan === "live" ? "Plus Live" : "Plus") + "</span> " +
        T("Al je apparaten in de cloud, met " + size(info.quota) + " ruimte.", "All your devices in the cloud, with " + size(info.quota) + " of space.") + "</p>";
      if (n > info.limit) return '<p class="hint warn">' + T("Gratis passen er " + info.limit + " apparaten in de cloud; je hebt er " + n + ". De cloud-backup is gepauzeerd en houdt de laatste versie. Alles staat veilig in deze browser.",
        "For free, " + info.limit + " devices fit in the cloud; you have " + n + ". The cloud backup is paused and keeps the last version. Everything is safe in this browser.") + "</p>";
      return '<p class="hint">' + T("Gratis: " + n + " van " + info.limit + " apparaten in de cloud · onbeperkt in deze browser", "Free: " + n + " of " + info.limit + " devices in the cloud · unlimited in this browser") + "</p>";
    }
    function draw() {
      var s = state(), h = '<h3><i data-i="lock"></i>' + T("Cloud-backup", "Cloud backup") + ' <span class="badge ' + (view === "on" ? "yes" : "info") + '">' +
        (view === "on" ? T("aan", "on") : T("optioneel · gratis", "optional · free")) + "</span></h3>";
      if (view === "off") {
        h += "<p>" + T("Raak niets kwijt als je browser wordt gewist of je laptop stuk gaat, en werk verder op je telefoon én laptop. Voor je apparatenkluis en je huispaspoort. Alles wordt eerst in je browser versleuteld: ZonTijd kan het niet lezen. Opslag in de EU.",
          "Lose nothing when your browser is cleared or your laptop dies, and carry on on your phone and laptop. For your device vault and your house passport. Everything is encrypted in your browser first: ZonTijd can't read it. Stored in the EU.") + "</p>" +
          '<button class="btn primary sm" type="button" data-zb="start"><i data-i="lock"></i>' + T("Zet cloud-backup aan", "Turn on cloud backup") + "</button>";
      } else if (view === "email") {
        h += "<p>" + T("Je krijgt een code van 6 cijfers per mail. Geen wachtwoord nodig. ZonTijd bewaart je e-mailadres niet.", "You get a 6-digit code by email. No password needed. ZonTijd doesn't keep your email address.") + "</p>" +
          '<form data-zb="email" class="zbrow"><input class="in" type="email" name="email" autocomplete="email" required placeholder="' + T("jij@voorbeeld.nl", "you@example.com") + '" value="' + esc(email) + '">' +
          '<button class="btn primary sm" type="submit"' + (busy ? " disabled" : "") + ">" + T("Stuur code", "Send code") + "</button></form>" +
          '<button class="textlink" type="button" data-zb="cancel">' + T("Annuleren", "Cancel") + "</button>";
      } else if (view === "code") {
        h += "<p>" + T("Code gestuurd naar ", "Code sent to ") + "<b>" + esc(email) + "</b>. " + T("Niet gekregen? Kijk ook bij spam.", "Not there? Check spam too.") + "</p>" +
          '<form data-zb="login" class="zbrow"><input class="in" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required placeholder="123456">' +
          '<button class="btn primary sm" type="submit"' + (busy ? " disabled" : "") + ">" + T("Inloggen", "Log in") + "</button></form>" +
          '<button class="textlink" type="button" data-zb="start">' + T("Ander e-mailadres of nieuwe code", "Other email or a new code") + "</button>";
      } else if (view === "recover") {
        h += "<p>" + T("Er staat al een backup bij dit e-mailadres. Vul je herstelcode in om hem te openen. Die staat in het bestand dat je bewaarde, of op je andere apparaat onder 'Herstelcode tonen'.",
          "There is a backup for this email already. Enter your recovery code to open it. It's in the file you saved, or on your other device under 'Show recovery code'.") + "</p>" +
          '<form data-zb="recover" class="zbrow"><input class="in mono" name="rcode" autocomplete="off" spellcheck="false" required placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX">' +
          '<button class="btn primary sm" type="submit"' + (busy ? " disabled" : "") + ">" + T("Openen", "Open") + "</button></form>" +
          '<details class="more"><summary>' + T("Herstelcode kwijt?", "Lost the recovery code?") + "</summary><p>" +
          T("Dan kan niemand die cloud-backup nog openen, ook ZonTijd niet. Je kunt hem wissen en opnieuw beginnen met wat in deze browser staat.",
            "Then nobody can open that cloud backup any more, not even ZonTijd. You can delete it and start again with what's in this browser.") +
          '</p><button class="btn ghost sm danger" type="button" data-zb="restart">' + T("Cloud-backup wissen en opnieuw beginnen", "Delete the cloud backup and start again") + "</button></details>";
      } else if (view === "newcode") {
        h += "<p><b>" + T("Jouw herstelcode.", "Your recovery code.") + "</b> " + T("Hiermee wordt alles versleuteld. Je hebt hem nodig op een ander apparaat of als deze browser wordt gewist. ZonTijd kan hem niet terughalen, dus bewaar hem nu.",
          "Everything is encrypted with it. You need it on another device or if this browser is cleared. ZonTijd can't get it back for you, so save it now.") + "</p>" +
          '<p class="zbcode mono">' + esc(pendingCode) + "</p>" +
          '<div class="zbrow"><button class="btn ghost sm" type="button" data-zb="copy"><i data-i="copy"></i>' + T("Kopieer", "Copy") + "</button>" +
          '<button class="btn ghost sm" type="button" data-zb="file"><i data-i="doc"></i>' + T("Download als bestand", "Download as a file") + "</button></div>" +
          '<label class="zbcheck"><input type="checkbox" data-zb="saved"> ' + T("Ik heb mijn herstelcode bewaard", "I've saved my recovery code") + "</label>" +
          '<button class="btn primary sm" type="button" data-zb="go" disabled>' + T("Backup starten", "Start the backup") + "</button>";
      } else {
        h += "<p>" + T("Staat aan voor ", "On for ") + "<b>" + esc(s.email || "") + "</b>. " + T("Wijzigingen gaan vanzelf versleuteld naar de cloud. ", "Changes go to the cloud by themselves, encrypted. ") +
          T("Laatst bijgewerkt: ", "Last updated: ") + when(s.last) + (info ? " · " + size(info.used) + T(" van ", " of ") + size(info.quota) : "") + "</p>" +
          planLine() + (upWhat ? upsell(upWhat, canBuy) : "") +
          '<div class="zbrow"><button class="btn ghost sm" type="button" data-zb="sync"' + (busy ? " disabled" : "") + '>' + (busy ? T("Bezig…", "Working…") : T("Nu bijwerken", "Update now")) + "</button>" +
          '<button class="btn ghost sm" type="button" data-zb="show"><i data-i="lock"></i>' + T("Herstelcode tonen", "Show recovery code") + "</button></div>" +
          '<p class="hint">' + T("Op een ander apparaat: open deze pagina, zet cloud-backup aan met hetzelfde e-mailadres en vul je herstelcode in.",
            "On another device: open this page, turn on cloud backup with the same email and enter your recovery code.") + "</p>" +
          '<div class="zbrow"><button class="textlink" type="button" data-zb="logout">' + T("Uitloggen op dit apparaat", "Log out on this device") + "</button>" +
          '<button class="textlink danger" type="button" data-zb="wipe">' + T("Alles in de cloud wissen", "Delete everything in the cloud") + "</button></div>";
      }
      if (err && upWhat !== "devices") h += '<p class="hint warn" role="alert">' + esc(err) + "</p>";
      else if (msg) h += '<p class="hint" role="status">' + esc(msg) + "</p>";
      el.innerHTML = h;
      if (window.ZT && ZT.paintIcons) ZT.paintIcons(el);
    }
    function go(v, m) { view = v; err = ""; msg = m || ""; draw(); }
    function fault(e) { busy = false; err = errText(e); if (e && e.code === "logged_out") view = "email"; draw(); }
    function doSync(quiet) {
      if (!on() || busy) return Promise.resolve();
      busy = true; if (!quiet) { err = ""; msg = ""; draw(); }
      // The plan first (a Plus link in this browser lifts the limit before the vault goes up).
      var first = info ? Promise.resolve() : list().then(function (l) { info = l; }, function () {});
      return first.then(function () { return linkPlus().then(function (b) { if (b) info = b; }, function () {}); })
      .then(function () { return opts.sync && opts.sync(); }).then(function () { return list(); }).then(function (l) {
        info = l; upWhat = ""; patch({ last: Date.now() }); busy = false; err = ""; draw();
        if (opts.onPlan) opts.onPlan(info);
      }).catch(function (e) {
        busy = false;
        upWhat = e && e.code === "device_limit" ? "devices" : e && e.code === "quota" && info && info.plan === "free" ? "space" : "";
        if (e && e.code === "device_limit" && e.info && info) { info.limit = e.info.limit; }
        if (opts.onPlan && info) opts.onPlan(info);
        if (e && e.code === "wrong_code") { patch({ code: "" }); view = "recover"; }
        if (!on() && state().code && !state().token) view = "email";
        err = errText(e); draw();
      });
    }

    el.addEventListener("click", function (e) {
      var b = e.target.closest("[data-zb]"); if (!b || b.tagName === "FORM") return;
      var a = b.dataset.zb, s = state();
      if (a === "start") go("email");
      else if (a === "cancel") go(on() ? "on" : "off");
      else if (a === "copy") { (navigator.clipboard ? navigator.clipboard.writeText(pendingCode) : Promise.reject()).then(function () { msg = T("Gekopieerd.", "Copied."); draw(); }, function () {}); }
      else if (a === "file") download("zontijd-herstelcode.txt", codeFile(pendingCode, s.email || email));
      else if (a === "saved") { var g = el.querySelector('[data-zb="go"]'); if (g) g.disabled = !b.checked; }
      else if (a === "go") {
        patch({ code: pendingCode }); pendingCode = ""; busy = true; go("on");
        putJSON("m-key", { v: 1 }).then(function () { busy = false; return doSync(); }).catch(fault);
      }
      else if (a === "sync") doSync();
      else if (a === "show") { msg = T("Je herstelcode: ", "Your recovery code: ") + s.code; err = ""; draw(); }
      else if (a === "logout") {
        if (!confirm(T("Uitloggen op dit apparaat? Je kluis blijft hier en in de cloud staan.", "Log out on this device? Your vault stays here and in the cloud."))) return;
        logout().then(function () { go("off", T("Uitgelogd op dit apparaat.", "Logged out on this device.")); });
      } else if (a === "wipe" || a === "restart") {
        var v = prompt(T("Typ WISSEN om je hele cloud-backup te verwijderen (ook voor je andere apparaten). Wat in deze browser staat blijft.",
          "Type DELETE to remove your whole cloud backup (for your other devices too). What's in this browser stays."));
        if (!v || ["WISSEN", "DELETE"].indexOf(v.trim().toUpperCase()) < 0) return;
        deleteAll().then(function () {
          if (opts.forget) opts.forget();
          // "Start again": the login went with it, so ask for a fresh code.
          if (a === "restart") go("email", T("Gewist. Log opnieuw in om een nieuwe backup te beginnen.", "Deleted. Log in again to start a new backup."));
          else go("off", T("Je cloud-backup is gewist.", "Your cloud backup is deleted."));
        }).catch(fault);
      }
    });
    el.addEventListener("submit", function (e) {
      var f = e.target, a = f.dataset.zb; e.preventDefault();
      if (busy) return;
      if (a === "email") {
        email = String(f.elements.email.value || "").trim().toLowerCase();
        busy = true; err = ""; draw();
        sendCode(email, lang()).then(function () { busy = false; go("code"); var i = el.querySelector("[name=code]"); if (i) i.focus(); }).catch(fault);
      } else if (a === "login") {
        busy = true; err = ""; draw();
        login(email, String(f.elements.code.value || "").replace(/\D/g, "")).then(function (b) {
          busy = false;
          if (state().code) { go("on"); return doSync(); }                 // logged out earlier, code still known
          if (b.count > 0) return go("recover");
          pendingCode = newCode(); go("newcode");
        }).catch(fault);
      } else if (a === "recover") {
        var code = tidy(f.elements.rcode.value);
        if (!code) { err = T("Een herstelcode heeft 24 tekens (letters en cijfers).", "A recovery code has 24 characters (letters and digits)."); draw(); return; }
        busy = true; err = ""; draw();
        checkCode(code).then(function () { busy = false; go("on"); return doSync(); }).catch(function (e) { patch({ code: "" }); fault(e); });
      }
    });

    if (window.ZT && ZT.onLang) ZT.onLang(draw); else draw();
    config().then(function (c) {
      if (c.free_devices) cfgFree = c.free_devices;
      el.hidden = !c.open;
      if (c.open && on()) doSync(true);
    });
    var lastFocus = Date.now();
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && Date.now() - lastFocus > 60000) { lastFocus = Date.now(); doSync(true); }
    });
    return { sync: doSync, redraw: draw, info: function () { return info; } };
  }

  window.ZB = { config: config, on: on, state: state, newCode: newCode, tidy: tidy, codeBytes: codeBytes, seal: seal, open: open,
    sendCode: sendCode, login: login, list: list, getJSON: getJSON, putJSON: putJSON, getBlob: getBlob, putBlob: putBlob,
    del: del, checkCode: checkCode, fits: fits, fileName: fileName, logout: logout, deleteAll: deleteAll, mount: mount, toB64: toB64, fromB64: fromB64,
    info: info, linkPlus: linkPlus, reminders: reminders, upsell: upsell, sellable: sellable, freeN: freeN, errText: errText };
})();
