/* Runs first on every page: refuse to be framed (clickjacking), and offer a fresh copy if the app never starts. */
(function () {
  "use strict";
  if (window.top !== window.self) {
    document.documentElement.classList.add("framed");
    document.addEventListener("DOMContentLoaded", function () {
      var a = document.createElement("a");
      a.href = window.location.href; a.target = "_blank"; a.rel = "noopener";
      a.textContent = "Open SentinelDesk in its own tab";
      a.className = "framed-link";
      document.body.replaceChildren(a);
    });
  }
  document.addEventListener("DOMContentLoaded", function () {
    var s = document.getElementById("splash");
    if (s) setTimeout(function () {
      if (!document.body.contains(s) || s.classList.contains("done")) return;
      var f = s.querySelector(".splash-foot");
      if (f) { f.textContent = "The app did not start. "; var a = document.createElement("a"); a.href = location.pathname + "?fresh=" + Date.now(); a.textContent = "Reload a fresh copy"; a.style.color = "inherit"; f.appendChild(a); }
    }, 9000);
  });
})();
