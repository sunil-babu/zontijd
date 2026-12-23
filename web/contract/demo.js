/* The 30-second demo on the home page: picks the Dutch or English video, wide or tall (phones), and
   downloads nothing but the poster until the visitor presses play. Videos: tools/demo_video.js. */
(function () {
  "use strict";
  var v = document.getElementById("demoVid"), play = document.getElementById("demoPlay");
  var phone = window.matchMedia("(max-width:640px)"), V = "?v=20261223a", cur = "", started = false;
  function pick() {
    var name = "../assets/video/demo-" + ZT.lang() + "-" + (phone.matches ? "tall" : "wide");
    if (name === cur) return;
    // Turning the phone during the film keeps the film that is running; another language starts over.
    if (started && cur && cur.indexOf("demo-" + ZT.lang()) > 0) return;
    cur = name; stop();
    v.poster = name + ".jpg" + V;
    v.src = name + ".mp4" + V;
    v.setAttribute("aria-label", ZT.T("Demo van ZonTijd, 30 seconden, zonder geluid", "ZonTijd demo, 30 seconds, no sound"));
  }
  function stop() { started = false; v.pause(); v.controls = false; play.hidden = false; }
  play.addEventListener("click", function () {
    started = true; play.hidden = true; v.controls = true; v.focus();
    var p = v.play(); if (p && p.catch) p.catch(function () {});   // the controls stay, so the visitor can press play again
  });
  // Back to the poster at the end, ready to watch again.
  v.addEventListener("ended", function () { stop(); v.load(); });
  if (phone.addEventListener) phone.addEventListener("change", pick);
  ZT.onLang(pick);
})();
