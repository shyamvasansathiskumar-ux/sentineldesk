/* The shared site code (loader, 3D, motion) came from Thavanai and reads a few date helpers from window.Thavanai. */
(function () {
  "use strict";
  const T = window.Thavanai = window.Thavanai || {};
  const p2 = (n) => String(n).padStart(2, "0");
  const toUTC = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  const fromUTC = (ms) => { const t = new Date(ms); return t.getUTCFullYear() + "-" + p2(t.getUTCMonth() + 1) + "-" + p2(t.getUTCDate()); };
  T.Dates = T.Dates || {
    today() { const d = new Date(); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); },
    plusDays(iso, n) { return fromUTC(toUTC(iso) + n * 86400000); },
    between(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); },
    format(iso) { const [y, m, d] = iso.split("-"); return d + "-" + m + "-" + y; }
  };
  T.DUE_SOON_DAYS = 7;
})();
