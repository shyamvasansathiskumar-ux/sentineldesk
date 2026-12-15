/* Runs the loophole checks live in this tab, on a fresh in-memory database (the app's saved data is not touched). */
(function () {
  "use strict";
  const out = document.getElementById("results"), sum = document.getElementById("summary");
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  (async () => {
    try {
      const SQL = await window.SDEngine.loadSql("", null);
      const t0 = performance.now();
      const groups = await window.SDSelfTest.runAll(SQL, {});
      let n = 0, ok = 0;
      for (const g of groups) {
        const sec = el("section", "win"), bar = el("div", "win-bar"), body = el("div", "win-body");
        const pass = g.tests.filter((t) => t.ok).length;
        bar.append(el("span", "win-title", g.name + " · " + pass + "/" + g.tests.length));
        const ul = el("ul", "reasons");
        for (const t of g.tests) {
          n++; if (t.ok) ok++;
          const li = el("li"); li.append(el("span", "lv " + (t.ok ? "ok" : "block"), t.ok ? "pass" : "fail"), el("span", null, t.name + (t.ok ? "" : " → " + t.detail)));
          ul.append(li);
        }
        body.append(ul); sec.append(bar, body); out.append(sec);
      }
      sum.className = "summary " + (ok === n ? "good" : "bad");
      sum.textContent = ok + " of " + n + " checks passed in " + Math.round(performance.now() - t0) + " ms.";
    } catch (e) { sum.className = "summary bad"; sum.textContent = "Could not run: " + (e && e.message || e); }
  })();
})();
