/* Runs the 105 checks live in this tab, on a fresh in-memory database. The demo's saved data is not touched. */
(function () {
  "use strict";
  const out = document.getElementById("out"), groups = document.getElementById("groups"), btn = document.getElementById("run");
  const line = (cls, text) => { const p = document.createElement("p"); p.className = "term-line " + cls; p.textContent = text; out.append(p); return p; };
  let SQL = null;
  async function run() {
    btn.disabled = true; btn.textContent = "Running…";
    out.replaceChildren(); groups.replaceChildren();
    try {
      SQL = SQL || await window.SDEngine.loadSql("", null);
      const t0 = performance.now();
      const res = await window.SDSelfTest.runAll(SQL, {});
      let n = 0, ok = 0;
      for (const g of res) {
        line("sec", "\n== " + g.name);
        let f = 0;
        for (const t of g.tests) {
          n++; if (t.ok) ok++; else f++;
          line(t.ok ? "ok" : "err", (t.ok ? "  PASS  " : "  FAIL  ") + t.name + (t.ok ? "" : "  ->  " + t.detail));
        }
        const card = document.createElement("div"); card.className = "tg " + (f ? "bad" : "good");
        const s = document.createElement("strong"); s.textContent = String(g.tests.length);
        const l = document.createElement("span"); l.textContent = g.name;
        const m = document.createElement("small"); m.textContent = f ? f + " failed" : "all passed";
        card.append(s, l, m); groups.append(card);
      }
      line(ok === n ? "ok big" : "err big", "\n" + ok + " of " + n + " checks passed in " + (Math.round(performance.now() - t0) / 1000).toFixed(1) + " s");
    } catch (e) { line("err", "Could not run: " + (e && e.message || e)); }
    btn.disabled = false; btn.textContent = "Run again";
  }
  btn.addEventListener("click", run);
  setTimeout(run, 400);
})();
