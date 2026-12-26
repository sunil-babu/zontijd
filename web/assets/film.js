/* The films on the site: <div class="vid" data-film="demo" data-nl="label" data-en="label"></div>. Picks the Dutch or
   English film (data-only="nl": there is only a Dutch one), wide or tall (phones), and downloads nothing but the
   poster until the visitor presses play. The films have sound, so they never start by themselves. Making them: tools/film/. */
(function () {
  "use strict";
  var phone = window.matchMedia("(max-width:640px)"), V = "?v=20261226a";
  document.querySelectorAll(".vid[data-film]").forEach(function (box) {
    box.innerHTML = '<video playsinline preload="none"></video><button type="button" class="play"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5v17l15-8.5z"/></svg><b data-l="nl">Bekijk de film</b><b data-l="en">Watch the film</b></span></button>';
    var v = box.querySelector("video"), play = box.querySelector(".play"), cur = "", lang = "", started = false;
    function pick() {
      v.setAttribute("aria-label", ZT.T(box.dataset.nl, box.dataset.en));
      var l = box.dataset.only || ZT.lang(), name = "../assets/video/" + box.dataset.film + "-" + l + "-" + (phone.matches ? "tall" : "wide");
      // Turning the phone during the film keeps the film that is running; another language starts over.
      if (name === cur || (started && l === lang)) return;
      cur = name; lang = l; stop();
      v.poster = name + ".jpg" + V;
      v.src = name + ".mp4" + V;
    }
    function stop() { started = false; v.pause(); v.controls = false; play.hidden = false; }
    play.addEventListener("click", function () {
      started = true; play.hidden = true; v.controls = true; v.focus();
      var p = v.play(); if (p && p.catch) p.catch(function () {});   // the controls stay, so the visitor can press play again
    });
    // Back to the poster at the end, ready to watch again.
    v.addEventListener("ended", function () { stop(); pick(); v.load(); });
    if (phone.addEventListener) phone.addEventListener("change", pick);
    ZT.onLang(pick); if (!cur) pick();
  });
})();
