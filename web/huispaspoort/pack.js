/* House passport on the website: the same pack as the phone's /vault/pack (housepack.py), filled in by hand.
   Everything is kept in this browser (localStorage "zt-pack"). The optional cloud backup (assets/backup.js)
   keeps an encrypted copy ("m-pack") that only the visitor's recovery code opens. The file it saves
   uses the phone vault's format ({house, devices}), so it can move to a phone later. */
(function () {
  "use strict";
  var KEY = "zt-pack", P = window.ZTPassport;
  // kind -> [nl, en, typical warranty years, service every N months] (same values as vault.py CATEGORIES)
  var KINDS = {
    boiler: ["Cv-ketel", "Boiler", 2, 12], heat_pump: ["Warmtepomp", "Heat pump", 5, 12],
    solar_panels: ["Zonnepanelen", "Solar panels", 12, 0], solar_inverter: ["Omvormer", "Solar inverter", 10, 0],
    battery: ["Thuisbatterij", "Home battery", 10, 0], ev_charger: ["Laadpaal", "EV charger", 2, 0],
    ventilation: ["Ventilatie (WTW)", "Ventilation (WTW)", 2, 24], floor_heating: ["Vloerverwarming", "Floor heating", 2, 0],
    energy_meter: ["Energiemeter / P1", "Energy meter / P1", 2, 0], dishwasher: ["Vaatwasser", "Dishwasher", 2, 0],
    washer: ["Wasmachine", "Washing machine", 2, 0], dryer: ["Droger", "Dryer", 2, 0], fridge: ["Koelkast", "Fridge", 2, 0],
    oven: ["Oven / kookplaat", "Oven / hob", 2, 0], other: ["Overig", "Other", 2, 0]
  };
  var BRAND = { "solar_inverter|enphase": 20, "ev_charger|zaptec": 5 };   // maker's standard warranty
  var QUICK = ["boiler", "solar_panels", "solar_inverter", "heat_pump", "ventilation", "ev_charger", "battery", "other"];
  var EX = false, mine = null, back = false, opened = -1;   // EX = the made-up home: nothing is kept
  var st = load();
  var T = function (nl, en) { return ZT.lang() === "en" ? en : nl; };

  function load() {
    try { var d = JSON.parse(localStorage.getItem(KEY)); if (d && d.devices) return P.withIds(d); } catch (e) {}
    return { house: {}, devices: [], taken: [] };
  }
  function store(at) { try { localStorage.setItem(KEY, JSON.stringify(st)); localStorage.setItem(KEY + "-at", String(at)); } catch (e) {} }
  function keep() {
    if (EX) return;
    store(Date.now());
    syncSoon();
  }

  // ---------------------------------------------------------------- cloud backup (optional, encrypted)
  // Two browsers: passport.js joins what both changed. This browser keeps the passport as it was at the last sync ("zt-pack-cloud").
  var cloud = null, syncTimer = null;
  function syncSoon() {
    if (EX || !cloud || !window.ZB || !ZB.on()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { cloud.sync(true); }, 3000);
  }
  var forget = function () { try { localStorage.removeItem(KEY + "-cloud"); } catch (e) {} };
  function syncPack() {
    if (EX) return Promise.resolve();
    return P.sync({ ZB: ZB, data: function () { return EX ? mine : st; },
      who: function () { var s = ZB.state(); return ZV.crc32(unescape(encodeURIComponent(s.email + "|" + s.code)).split("").map(function (x) { return x.charCodeAt(0); })); },
      at: function () { return Number(localStorage.getItem(KEY + "-at") || 0); },
      notes: function () { try { return JSON.parse(localStorage.getItem(KEY + "-cloud")) || {}; } catch (e) { return {}; } },
      note: function (n) { try { localStorage.setItem(KEY + "-cloud", JSON.stringify(n)); } catch (e) {} },
      adopt: function (pack, twice, at) {
        if (EX) { mine = pack; try { localStorage.setItem(KEY, JSON.stringify(mine)); localStorage.setItem(KEY + "-at", String(at)); } catch (e) {} return; }   // the example is on the screen
        var el = document.activeElement, i = el && el.dataset && el.dataset.d, id = i != null && st.devices[+i] ? st.devices[+i].id : "", k = id && el.dataset.k, from = null, to = null;
        var openId = st.devices[opened] && st.devices[opened].id;
        if (k) try { from = el.selectionStart; to = el.selectionEnd; } catch (e) {}
        st = pack; store(Math.max(at, Number(localStorage.getItem(KEY + "-at") || 0)));
        opened = st.devices.map(function (d) { return d.id; }).indexOf(openId);
        fillHouse(); drawDevices(); render(); drawOffer(); if (any() && tool.at().s !== 2) result();
        if (k) {                                                   // someone was typing here: put the cursor back
          var n = st.devices.map(function (d) { return d.id; }).indexOf(id), x = n >= 0 && document.querySelector('[data-d="' + n + '"][data-k="' + k + '"]');
          if (x) { for (var f = x.parentElement; f; f = f.parentElement) if (f.tagName === "DETAILS") f.open = true; x.focus(); try { if (from != null) x.setSelectionRange(from, to); } catch (e) {} }
        }
      } });
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function num(v) { var n = parseFloat(String(v == null ? "" : v).replace(",", ".")); return isFinite(n) ? n : null; }
  function day(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ""); return m ? new Date(+m[1], m[2] - 1, +m[3]) : null; }
  function addMonths(d, n) { var r = new Date(d.getFullYear(), d.getMonth() + n, 1);
    r.setDate(Math.min(d.getDate(), new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate())); return r; }
  function fmt(d) { if (!d) return "";
    var m = T("jan feb mrt apr mei jun jul aug sep okt nov dec", "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec").split(" ");
    return d.getDate() + " " + m[d.getMonth()] + " " + d.getFullYear(); }
  function n0(x) { return Math.round(x).toLocaleString(ZT.lang() === "en" ? "en-GB" : "nl-NL"); }
  function kind(d) { return KINDS[d.category] ? d.category : "other"; }
  function kname(d) { return KINDS[kind(d)][ZT.lang() === "en" ? 1 : 0]; }

  function warranty(d) {
    var own = day(d.warranty_end);
    if (own) return [own, T("uw papieren", "your papers")];
    var start = day(d.bought) || day(d.installed);
    if (!start) return [null, ""];
    var y = num(d.warranty_years), basis = T("uw papieren", "your papers");
    if (!y) {
      var b = (d.brand || "").toLowerCase(), k = kind(d);
      y = KINDS[k][2]; basis = T("schatting", "estimate");
      Object.keys(BRAND).forEach(function (key) { var p = key.split("|");
        if (p[0] === k && b.indexOf(p[1]) >= 0) { y = BRAND[key]; basis = T("standaard van de fabrikant", "maker's standard"); } });
    }
    return [addMonths(start, Math.round(y * 12)), basis];
  }
  function tasks(d) {
    var start = day(d.installed) || day(d.bought), out = [], k = kind(d);
    var svc = num(d.service_months); if (svc == null) svc = KINDS[k][3];
    if (svc > 0) { var base = day(d.last_service) || start; out.push([T("Onderhoud", "Service"), base ? addMonths(base, svc) : null]); }
    if (k === "ventilation") { var fb = day(d.last_filters) || start; out.push([T("Nieuwe filters", "New filters"), fb ? addMonths(fb, 6) : null]); }
    return out;
  }

  // ---------------------------------------------------------------- the form
  function field(i, key, nl, en, type) {
    var v = st.devices[i][key] || "";
    return '<label class="f ask"><span>' + T(nl, en) + '</span><input class="in" data-d="' + i + '" data-k="' + key +
      '" type="' + (type === "num" ? "text" : type || "text") + '" value="' + esc(v) + '"' + (type === "num" ? ' inputmode="decimal"' : "") + "></label>";
  }
  function drawDevices() {
    document.getElementById("quick").innerHTML = QUICK.map(function (k) {
      return '<button type="button" data-add="' + k + '">+ ' + esc(KINDS[k][ZT.lang() === "en" ? 1 : 0]) + "</button>"; }).join("");
    document.getElementById("devs").innerHTML = st.devices.map(function (d, i) {
      var opts = Object.keys(KINDS).map(function (k) { return '<option value="' + k + '"' + (k === kind(d) ? " selected" : "") + ">" +
        esc(KINDS[k][ZT.lang() === "en" ? 1 : 0]) + "</option>"; }).join("");
      return '<details class="fold devrow"' + (i === opened ? " open" : "") + "><summary>" + esc(d.name || kname(d)) + "</summary><div>" +
        field(i, "brand", "Merk", "Brand") + field(i, "model", "Type", "Model") + field(i, "serial", "Serienummer", "Serial number") + field(i, "installed", "Geplaatst op", "Installed on", "date") +
        '<details class="fold"><summary>' + T("Garantie, onderhoud en meer", "Warranty, service and more") + "</summary><div>" +
        '<label class="f ask"><span>' + T("Soort", "Kind") + '</span><select class="in" data-d="' + i + '" data-k="category">' + opts + "</select></label>" + field(i, "name", "Naam", "Name") +
        field(i, "warranty_years", "Garantie in jaren, van je factuur", "Warranty in years, from your invoice", "num") +
        field(i, "warranty_end", "Of: garantie tot", "Or: warranty until", "date") +
        field(i, "last_service", "Laatste onderhoud", "Last service", "date") +
        field(i, "seller", "Installateur", "Installer") + field(i, "price", "Prijs (€)", "Price (€)", "num") +
        field(i, "notes", "Notitie", "Note") + '</div></details><button type="button" class="linkbtn" data-rm="' + i + '">' + T("Verwijder dit apparaat", "Remove this device") + "</button></div></details>";
    }).join("");
  }
  // Changed on two devices: this browser's value counts, and the other one can still be picked (like on /apparaten/).
  var LABEL = { address: ["Adres", "Address"], postcode: ["Postcode", "Postcode"], energy_label: ["Energielabel", "Energy label"], built: ["Bouwjaar", "Year built"],
    "import": ["Stroom van het net", "Power from the grid"], gas: ["Gas", "Gas"], "export": ["Teruggeleverd", "Sent back"], solar: ["Zelf opgewekt", "Produced"], panels: ["Aantal zonnepanelen", "Number of solar panels"],
    elec_price: ["Stroomprijs", "Power price"], gas_price: ["Gasprijs", "Gas price"], name: ["Naam", "Name"], category: ["Soort", "Kind"], brand: ["Merk", "Brand"], model: ["Type", "Model"], serial: ["Serienummer", "Serial number"],
    installed: ["Geplaatst op", "Installed on"], bought: ["Gekocht op", "Bought on"], warranty_years: ["Garantie in jaren", "Warranty in years"], warranty_end: ["Garantie tot", "Warranty until"], last_service: ["Laatste onderhoud", "Last service"],
    last_filters: ["Laatste filters", "Last filters"], service_months: ["Onderhoud elke (maanden)", "Service every (months)"], seller: ["Installateur", "Installer"], price: ["Prijs", "Price"], notes: ["Notitie", "Note"] };
  function drawTwice() {
    var show = function (k, v) { return "“" + esc(k === "category" && KINDS[v] ? KINDS[v][ZT.lang() === "en" ? 1 : 0] : /^\d{4}-\d\d-\d\d$/.test(v) ? ZV.fmt(ZV.parseDay(v), ZT.lang()) : v) + "”"; }, h = "";
    [{ o: st.house, i: -1, n: "" }].concat(st.devices.map(function (d, i) { return { o: d, i: i, n: d.name || kname(d) }; })).forEach(function (r) {
      (r.o.other || []).forEach(function (x, j) {
        var l = LABEL[x.k] ? T(LABEL[x.k][0], LABEL[x.k][1]) : x.k, now = r.o[x.k];
        h += "<p>" + (r.n ? "<b>" + esc(r.n) + "</b><br>" : "") + esc(l) + ": " + (now ? T("we houden ", "we keep ") + show(x.k, now) + ". " : "") + T("Op je andere toestel stond ", "Your other device had ") + show(x.k, x.v) + ".</p>" +
          '<p class="twb"><button type="button" class="btn ghost sm" data-tw="use" data-ti="' + r.i + '" data-tj="' + j + '">' + T("Gebruik ", "Use ") + (x.v.length > 40 ? T("die versie", "that version") : show(x.k, x.v)) +
          '</button><button type="button" class="linkbtn" data-tw="drop" data-ti="' + r.i + '" data-tj="' + j + '">' + T("Weghalen", "Dismiss") + "</button></p>";
      });
    });
    $("twice").hidden = !h;
    $("twice").innerHTML = h && "<p>" + T("Je hebt iets op twee toestellen aangepast.", "You changed something on two devices.") + "</p>" + h;
  }
  // The device list of /apparaten/ in this browser: take over what is not in the passport yet.
  var list = [], took = 0;
  function drawOffer() {
    var n = EX ? 0 : P.offer(st, list).length, more = st.taken.length > 0, one = n === 1;
    $("offer").hidden = !n && !took;
    $("offer").innerHTML = n ? "<p>" + T("Je hebt " + (more ? "nog " : "") + n + (one ? " apparaat" : " apparaten") + " in je lijst. Wil je " + (one ? "het" : "ze") + " overnemen?",
        "You have " + n + (more ? " more" : "") + (one ? " device" : " devices") + " in your list. Do you want to copy " + (one ? "it" : "them") + "?") + '</p><button type="button" class="btn ghost sm" id="takeAll">' +
        (one ? T("Neem het over", "Copy it") : T("Neem ze over", "Copy them")) + "</button>"
      : took ? '<p role="status">' + T(took + (took === 1 ? " apparaat" : " apparaten") + " overgenomen. Haal weg wat je meeneemt bij de verhuizing.", took + (took === 1 ? " device" : " devices") + " copied. Remove what you take with you when you move.") + "</p>" : "";
  }
  function fillHouse() {
    document.querySelectorAll("[data-h]").forEach(function (el) { el.value = st.house[el.dataset.h] || ""; });
  }

  // The newest finished house check from the device vault (/huischeck/), read only: an extra page, when the visitor wants it.
  var check = null;
  function findCheck() {
    if (!window.indexedDB || !window.ZVStore) return;
    ZVStore.load().then(function (v) { list = v.devices; drawOffer(); check = ZTHouse.lastFinished(v.checks); render(); }).catch(function () {});
  }

  // Without a price of your own: the middle price of the fixed one-year contracts on our site. Not loaded = no amount.
  var usual = null;
  fetch("../check/data.json").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { usual = P.normal(d); render(); }).catch(function () {});
  function priceNote(ep, gp, ownE, ownG) {
    var en = ZT.lang() === "en", eur = function (x) { return "€" + x.toLocaleString(en ? "en-GB" : "nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
    var m = usual && /^(\d+) (\w{3})\w* (\d{4})$/.exec(usual.on), i = m ? "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ").indexOf(m[2]) : -1;
    var on = !usual ? "" : i < 0 ? usual.on : m[1] + " " + T("januari februari maart april mei juni juli augustus september oktober november december", "January February March April May June July August September October November December").split(" ")[i] + " " + m[3];
    var a = ep && eur(ep) + T(" per kWh", " per kWh"), b = gp && eur(gp) + T(" per m³", " per m³"), and = T(" en ", " and ");
    if (!a && !b) return "";
    var own = T("de prijs van de eigenaar", "the owner’s price"), std = T("een gewoon vast contract, prijzen van " + on, "a normal fixed contract, prices from " + on);
    var both = [a, b].filter(Boolean).join(and), eOwn = !a || ownE, gOwn = !b || ownG;
    if (eOwn && gOwn) return T("Gerekend met ", "Based on ") + both + ". " + T("Dat is de prijs van de eigenaar.", "That is the owner’s price.");
    if (!(a && ownE) && !(b && ownG)) return T("Gerekend met ", "Based on ") + both + ". " + T("Dat is een gewoon vast contract, prijzen van " + on + ".", "That is a normal fixed contract, prices from " + on + ".");
    return T("Gerekend met ", "Based on ") + a + " (" + (ownE ? own : std) + ")" + and + b + " (" + (ownG ? own : std) + ").";
  }

  // ---------------------------------------------------------------- the pack
  function render() {
    drawTwice();
    var h = st.house, devs = st.devices.slice().sort(function (a, b) { return kind(a) < kind(b) ? -1 : kind(a) > kind(b) ? 1 : 0; });
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var prices = document.getElementById("prices").checked;
    var sure = function (k, x) { return ZTEnergy.judge(k, x) == null ? x : null; };   // a number that can't be right is not used
    var ownE = sure("kwh", num(h.elec_price)), ownG = sure("gas", num(h.gas_price)), ep = ownE || (usual && usual.kwh), gp = ownG || (usual && usual.gas);
    var imp = sure("use", num(h["import"])), exp = num(h["export"]), gas = sure("use", num(h.gas)), solar = num(h.solar);
    var where = [h.address, h.postcode].filter(Boolean).join(", ");
    var facts = [];
    if (h.energy_label) facts.push(T("Energielabel", "Energy label") + " <b>" + esc(h.energy_label) + "</b>");
    if (h.built) facts.push(T("Bouwjaar", "Built") + " " + esc(h.built));
    facts.push(T("Gemaakt op ", "Made on ") + fmt(today));
    var p = ['<p class="ey">' + T("Huispaspoort", "House passport") + "</p><h1>" + esc(where || T("Huispaspoort", "House passport")) +
      '</h1><p class="sub">' + T("Techniek, garanties en energie van dit huis", "Technology, warranties and energy of this house") +
      " · " + facts.join(" · ") + "</p>"];
    var ws = devs.map(warranty);
    var ok = ws.filter(function (w) { return w[0] && w[0] >= today; }).length;
    var cost = imp && !ep || gas && !gp ? 0 : (imp ? imp * ep : 0) + (gas ? gas * gp : 0);   // half a sum would look too low
    var tiles = [[devs.length, T("apparaten", "devices")], [ok, T("met garantie", "under warranty")]];
    if (solar) tiles.push([n0(solar), T("kWh zon per jaar", "kWh solar a year")]);
    if (cost) tiles.push(["€" + n0(cost), T("energiekosten per jaar", "energy cost a year")]);
    p.push('<div class="tiles">' + tiles.map(function (t) { return "<div><b>" + t[0] + "</b><span>" + t[1] + "</span></div>"; }).join("") + "</div>");

    var rows = [], src = T("volgens de eigenaar (jaarafrekening)", "from the owner (yearly bill)");
    if (h.panels) rows.push([T("Zonnepanelen", "Solar panels"), esc(h.panels) + " " + T("panelen", "panels"), ""]);
    if (solar) rows.push([T("Opgewekt", "Produced"), n0(solar) + " kWh", src]);
    if (imp != null) rows.push([T("Van het net", "From the grid"), n0(imp) + " kWh", src]);
    if (exp != null) rows.push([T("Teruggeleverd", "Sent back"), n0(exp) + " kWh", src]);
    if (imp != null && exp != null && solar) rows.push([T("Totaal stroomverbruik", "Total electricity use"), n0(imp - exp + solar) + " kWh", T("berekend", "worked out")]);
    if (gas != null) rows.push([T("Gas", "Gas"), n0(gas) + " m³", src]);
    if (imp && ep) rows.push([T("Stroom (van het net)", "Electricity (from the grid)"), "€" + n0(imp * ep), ""]);
    if (gas && gp) rows.push([T("Gas", "Gas"), "€" + n0(gas * gp), ""]);
    if (!rows.length) rows.push([T("Energie", "Energy"), T("nog niet ingevuld", "not filled in yet"), ""]);
    p.push("<h2>" + T("Energie", "Energy") + '</h2><table class="facts">' + rows.map(function (r) {
      return "<tr><th>" + r[0] + "</th><td>" + r[1] + '</td><td class="src">' + r[2] + "</td></tr>"; }).join("") + "</table>");
    var note = priceNote(imp ? ep : 0, gas ? gp : 0, ownE, ownG);
    if (note) p.push('<p class="src">' + note + "</p>");

    var head = [T("Apparaat", "Device"), T("Merk en type", "Brand and model"), T("Serienummer", "Serial number"),
      T("Geplaatst", "Installed"), T("Garantie tot", "Warranty until")].concat(prices ? [T("Prijs", "Price")] : []);
    p.push("<h2>" + T("Apparaten en garantie", "Devices and warranty") + "</h2>" + (devs.length ? "<table><tr>" +
      head.map(function (x) { return "<th>" + x + "</th>"; }).join("") + "</tr>" + devs.map(function (d, i) {
        var w = ws[i], war = !w[0] ? T("onbekend", "unknown") : w[0] < today ? T("verlopen", "ended") + " (" + fmt(w[0]) + ")" :
          fmt(w[0]) + ' <span class="src">' + w[1] + "</span>";
        var c = ["<b>" + esc(d.name || kname(d)) + '</b><br><span class="src">' + esc(kname(d)) + "</span>",
          esc(d.brand && (d.model || "").toLowerCase().indexOf(d.brand.toLowerCase()) === 0 ? d.model : [d.brand, d.model].filter(Boolean).join(" ")), '<span class="mono">' + esc(d.serial) + "</span>",
          fmt(day(d.installed) || day(d.bought)), war];
        if (prices) c.push(d.price ? "€" + esc(d.price) : "");
        return "<tr>" + c.map(function (x) { return "<td>" + x + "</td>"; }).join("") + "</tr>"; }).join("") + "</table>"
      : '<p class="sub">' + T("Nog geen apparaten.", "No devices yet.") + "</p>"));

    var horizon = new Date(today); horizon.setFullYear(horizon.getFullYear() + 1);
    var plan = [];
    devs.forEach(function (d) { tasks(d).forEach(function (t) { if (t[1] && t[1] <= horizon) plan.push([t[1], d.name || kname(d), t[0]]); }); });
    plan.sort(function (a, b) { return a[0] - b[0]; });
    p.push("<h2>" + T("Onderhoud komende 12 maanden", "Upkeep in the next 12 months") + "</h2>" + (plan.length ?
      "<table><tr><th>" + T("Gepland", "Due") + "</th><th>" + T("Apparaat", "Device") + "</th><th>" + T("Wat", "What") + "</th></tr>" +
      plan.map(function (r) { return "<tr><td" + (r[0] <= today ? ' class="due"' : "") + ">" + (r[0] <= today ? T("nu (gepland ", "now (due ") + fmt(r[0]) + ")" : fmt(r[0])) + "</td><td>" + esc(r[1]) +
        "</td><td>" + r[2] + "</td></tr>"; }).join("") + "</table>" : '<p class="sub">' + T("Niets gepland.", "Nothing planned.") + "</p>"));

    var hist = devs.filter(function (d) { return day(d.last_service); }).map(function (d) { return [day(d.last_service), d.name || kname(d)]; })
      .sort(function (a, b) { return b[0] - a[0]; });
    p.push("<h2>" + T("Laatste onderhoud", "Last service") + "</h2>" + (hist.length ?
      "<table><tr><th>" + T("Datum", "Date") + "</th><th>" + T("Apparaat", "Device") + "</th></tr>" + hist.map(function (r) {
        return "<tr><td>" + fmt(r[0]) + "</td><td>" + esc(r[1]) + "</td></tr>"; }).join("") + "</table>"
      : '<p class="sub">' + T("Nog niets vastgelegd.", "Nothing logged yet.") + "</p>"));
    var notes = devs.filter(function (d) { return d.notes || d.seller; });
    if (notes.length) p.push("<h2>" + T("Notities", "Notes") + "</h2><table>" + notes.map(function (d) {
      return "<tr><td>" + esc(d.name || kname(d)) + "</td><td>" + esc([d.seller ? T("Installateur: ", "Installer: ") + d.seller : "", d.notes].filter(Boolean).join(" · ")) + "</td></tr>"; }).join("") + "</table>");

    p.push("<h2>" + T("Bij de overdracht", "At the handover") + "</h2><ul>" + [
      T("De verkoper geeft facturen, handleidingen en garantiebewijzen mee met de sleutels.", "The seller hands over invoices, manuals and warranty papers with the keys."),
      T("Garantie van de fabrikant gaat meestal over op de nieuwe eigenaar: check per merk de voorwaarden.", "Maker's warranties usually pass to the new owner: check each brand's terms."),
      T("Laat de installateur het onderhoud op naam van de nieuwe eigenaar zetten (cv-ketel, ventilatie).", "Ask the installer to put the service contract in the new owner's name (boiler, ventilation)."),
      T("Zet logins van slimme apparaten (zonnepanelen-app, laadpaal, cv-app) over of laat ze resetten.", "Transfer or reset the logins of smart devices (solar app, charger, boiler app).")
    ].map(function (x) { return "<li>" + x + "</li>"; }).join("") + "</ul>");
    p.push("<footer>" + T("Gemaakt met ZonTijd (zontijd.nl) door de eigenaar. " + (note ? "Energiekosten zijn schattingen zonder vaste kosten en zonder vergoeding voor teruglevering. " : "") + "Garantiedata zijn een schatting " +
      "tenzij er 'uw papieren' of 'standaard van de fabrikant' staat. Geen taxatie of bouwkundig rapport.",
      "Made with ZonTijd (zontijd.nl) by the owner. " + (note ? "Energy costs are estimates without fixed charges and without feed-in credit. " : "") + "Warranty dates are estimates unless marked 'your papers' or " +
      "'maker's standard'. Not a valuation or survey.") + "</footer>");
    var box = document.getElementById("withcheck");
    document.getElementById("checkbox").hidden = !check; document.getElementById("nocheck").hidden = !!check;
    if (check && box.checked) p.push(ZTCert.buyer(check, ZT.lang(), ""));      // on its own page; the address is on the first
    document.getElementById("pack").innerHTML = p.join("");
  }

  // ---------------------------------------------------------------- the three steps
  var $ = function (id) { return document.getElementById(id); };
  function any() { return st.devices.length > 0 || Object.keys(st.house).some(function (k) { return st.house[k]; }); }
  function park() { $("park").appendChild($("sheet")); $("slot1").appendChild($("copies")); }
  var PARTS = [["place", "Adres", "Address"], ["label", "Energielabel en bouwjaar", "Energy label and year built"], ["use", "Energie per jaar", "Energy a year"], ["devices", "Apparaten", "Devices"]];
  function result() {
    park();
    $("res").innerHTML = ZT.answer({ title: T("Je papieren zijn klaar", "Your papers are ready"), text: T("Kijk ze hieronder even na.", "Please check them below."),
      steps: [[T("Bewaar ze als pdf", "Save them as a PDF"), T("Kies bij printen voor “Opslaan als pdf”.", "Choose “Save as PDF” when printing.")], [T("Stuur ze naar je makelaar", "Send them to your estate agent"), T("Die kan ze aan kopers laten zien.", "They can show them to buyers.")],
        [T("Leg bonnen en handleidingen klaar", "Get receipts and manuals ready"), T("Die geef je mee met de sleutels.", "You hand those over with the keys.")]],
      button: '<button type="button" class="btn primary" id="print">' + T("Bewaar als pdf", "Save as PDF") + '</button><div id="slot"></div>',
      folds: [[T("Hoe rekenen we dit?", "How do we work this out?"), "<p>" + T("Staat er geen garantie op je papieren? Dan rekenen we met wat gewoon is voor dat soort apparaat. Er staat dan “schatting” bij. Energiekosten zijn zonder vaste kosten.", "No warranty on your papers? Then we use what is normal for that kind of device, marked “estimate”. Energy costs are without fixed charges.") + "</p>", "how"],
        !EX && [T("Papieren aanpassen", "Change the papers"), '<ul class="read">' + PARTS.map(function (p) { return "<li><span><b>" + T(p[1], p[2]) + '</b></span><button type="button" class="linkbtn" data-part="' + p[0] + '">' + T("Aanpassen", "Change") + '<span class="sr"> ' + T(p[1], p[2]) + "</span></button></li>"; }).join("") + "</ul>", "change"],
        !EX && [T("Reservekopie", "Backup"), '<div id="slot2"></div>', "copy"]],
      again: EX ? "" : '<button type="button" class="rowbtn" id="clear">' + T("Opnieuw invullen", "Fill in again") + ZT.icon("arrow") + "</button>",
      cond: T("Dit is geen taxatie en geen bouwkundig rapport.", "This is not a valuation and not a building survey.") });
    $("slot").appendChild($("sheet"));
    if (!EX) $("slot2").appendChild($("copies"));
    $("res").querySelectorAll("[data-ex]").forEach(function (b) { b.hidden = !EX; });
  }
  function family() {
    if (!EX) mine = st;
    EX = true;
    var u = ZTExample.use, v = ZTExample.vault(null, ZT.lang() === "en").devices;
    v[0].brand = "Voorbeeld"; v[0].last_service = v[0].history[0].date; v[1].installed = v[1].bought;
    st = { house: { energy_label: "B", built: String(u.built), "import": String(u.imp), "export": String(u.exp), gas: String(u.gas), solar: "3400", panels: "9" }, devices: v, taken: [] };
    drawOffer();
  }
  var USE = [["use", [['[data-h="import"]', "use"], ['[data-h="gas"]', "use"], ['[data-h="elec_price"]', "kwh"], ['[data-h="gas_price"]', "gas"]]]];
  var tool = ZT.tool({
    name: "huispaspoort",
    base: function () { return !EX && any() ? 3 : 1; },   // papers that exist open straight away
    after: function () { var b = back; back = false; return b ? "done" : ""; },
    check: function (q) { return q === "use" ? ZTEnergy.wrong(USE[0][1]) : ""; },
    done: function (again) { if (!EX && ZTEnergy.stop(tool, USE, function () { back = true; })) return; render(); result(); tool.answer(again); },
    sample: function () { family(); render(); result(); tool.answer(); },
    clear: function () { if (EX) { EX = false; st = mine; } fillHouse(); drawDevices(); render(); drawOffer(); if (any()) result(); else { park(); $("res").innerHTML = ""; } }
  });

  // ---------------------------------------------------------------- events
  document.addEventListener("input", function (e) {
    var el = e.target;
    if (el.dataset.h) st.house[el.dataset.h] = el.value;
    else if (el.dataset.d != null) st.devices[+el.dataset.d][el.dataset.k] = el.value;
    else if (el.id !== "prices" && el.id !== "withcheck") return;
    keep(); render();
  });
  document.addEventListener("change", function (e) {
    if (e.target.dataset.k === "category") { keep(); render(); }
    if (e.target.id === "prices" || e.target.id === "withcheck") render();
    if (e.target.id === "load" && e.target.files[0]) {
      e.target.files[0].text().then(function (txt) {
        var d = JSON.parse(txt);
        if (!d || !Array.isArray(d.devices)) throw new Error("bad file");
        st = P.withIds(d); keep(); took = 0; drawOffer(); fillHouse(); drawDevices(); tool.own(); render(); result(); tool.answer();
      }).catch(function () { ZT.fail("photo", { file: "load", other: [["Zelf invullen", "Fill it in myself"], tool.begin], safe: true }); });
    }
  });
  document.addEventListener("click", function (e) {
    var add = e.target.closest("[data-add]"), rm = e.target.closest("[data-rm]");
    if (add) { var k = add.dataset.add; st.devices.push({ id: ZV.newId(), category: k, name: KINDS[k][ZT.lang() === "en" ? 1 : 0] }); keep(); opened = st.devices.length - 1; drawDevices(); render(); document.querySelector('[data-d="' + opened + '"][data-k="brand"]').focus(); }
    if (e.target.closest("#takeAll")) { took = P.take(st, list); keep(); opened = -1; drawDevices(); render(); drawOffer(); $("offer").querySelector("p").scrollIntoView({ block: "center" }); }
    var tw = e.target.closest("[data-tw]");
    if (tw) {
      var o = +tw.dataset.ti < 0 ? st.house : st.devices[+tw.dataset.ti], x = o.other[+tw.dataset.tj];
      if (tw.dataset.tw === "use") { var was = o[x.k]; o[x.k] = x.v; o.other = o.other.filter(function (y) { return y !== x; }); if (was) o.other.push({ k: x.k, v: was }); }
      else o.other.splice(+tw.dataset.tj, 1);
      keep(); fillHouse(); drawDevices(); render();
    }
    if (rm) { st.devices.splice(+rm.dataset.rm, 1); keep(); opened = -1; drawDevices(); render(); }
    var part = e.target.closest("[data-part]"); if (part) { back = true; tool.show(2, part.dataset.part); }
    if (e.target.closest("#print")) { if (!EX) ZT.rep.count("huispaspoort"); window.print(); }
    if (e.target.closest("#save")) {
      e.preventDefault();
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(st, null, 1)], { type: "application/json" }));
      a.download = "huispaspoort.json"; a.click();
    }
    if (e.target.closest("#clear")) {
      e.preventDefault();
      var withCloud = window.ZB && ZB.on();
      if (confirm(T("Alles wissen uit deze browser?", "Clear everything from this browser?") +
        (withCloud ? T(" Je wordt ook uitgelogd van de cloud-backup; die blijft bestaan.", " You are also logged out of the cloud backup; that stays.") : ""))) {
        // Logged out first, so the empty pack doesn't replace the cloud copy.
        if (withCloud) ZB.logout().then(function () { if (cloud) cloud.redraw(); });
        forget(); took = 0;
        st = { house: {}, devices: [], taken: [] }; try { localStorage.setItem(KEY, JSON.stringify(st)); localStorage.removeItem(KEY + "-at"); } catch (x) {}
        fillHouse(); drawDevices(); render(); drawOffer(); park(); $("res").innerHTML = ""; tool.show(1); }
    }
  });
  fillHouse(); drawDevices(); render(); park(); if (any()) result();
  if (/[?&](voorbeeld|example)\b/.test(location.search)) tool.sample(); else tool.start();   // ?voorbeeld: the link on /makelaars/
  if (tool.at().s === 3 && !EX) ZTEnergy.stop(tool, USE, function () { back = true; });   // saved before we checked this
  ZT.onLang(function () { if (EX) family(); drawOffer(); drawDevices(); render(); if ($("res").innerHTML) result(); });
  findCheck();
  addEventListener("pageshow", function (e) { if (e.persisted) findCheck(); });
  if (window.ZB) cloud = ZB.mount(document.getElementById("cloud"), { sync: syncPack, forget: forget });
})();
