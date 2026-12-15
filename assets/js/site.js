/* Project site: the opening, nav, theme, the priority calculator and the closing-note box.
   The calculator and the box run SentinelDesk's real rules (rules.js, engine.js), not copies. */
(function () {
  "use strict";
  const R = window.SDRules, E = window.SDEngine, F = window.SDFixtures, T = window.Thavanai || {};
  const $ = (s) => document.querySelector(s);

  // opening (once per visit): the loader shows what is really loading, then splits open
  const root = document.documentElement;
  const loaderEl = $("#loader");
  const reveal = () => { root.dataset.revealed = "1"; document.dispatchEvent(new CustomEvent("thv:reveal")); };
  if (loaderEl && root.classList.contains("intro-play") && T.Loader) {
    document.body.style.overflow = "hidden";
    const L = T.Loader(loaderEl, { min: 3000 });
    L.set(0.12, "Loading the typefaces");
    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    fonts.then(() => { L.set(0.55, "Typefaces ready · loading the rules"); L.log("fonts", "Bricolage Grotesque · Public Sans · Martian Mono", true); });
    const loaded = new Promise((r) => { if (document.readyState === "complete") r(); else addEventListener("load", r, { once: true }); });
    loaded.then(() => {
      L.set(0.85, "Checking the closure gate");
      L.log("rules", "policy " + R.POLICY_VERSION + " · 4 priorities · 6 categories", true);
      const A = R.experimentA(F.experimentA);
      L.log("gate", "25 labelled cases · false acceptance " + A.gateRates.falseAcceptance + "%", true);
      L.log("guard", "cards · IBANs · emails · phones · passwords · markup", true);
    });
    Promise.all([fonts, loaded]).then(() => L.done("Ready · check before you close")).then(() => {
      document.body.style.overflow = "";
      try { sessionStorage.setItem("sd-intro", "1"); } catch (e) { /* fine */ }
      setTimeout(stamp, 1000);
    });
  } else {
    if (loaderEl) loaderEl.remove();
    reveal();
    setTimeout(stamp, 1100);
  }

  // hero stamp: the gate's real answer on VP-014's claim (the A10 case: refund claimed, none on record)
  function stamp() {
    const s = $("#heroStamp"); if (!s) return;
    const k = F.experimentA.find((x) => x.id === "A10");
    s.textContent = R.verifyClosure(k.ctx).outcome === "BLOCK" ? "Blocked" : "Check";
    s.classList.add("on");
    document.dispatchEvent(new CustomEvent("thv:ready"));
  }

  // nav
  const nav = $("#nav");
  const onScroll = () => nav.classList.toggle("scrolled", scrollY > 10);
  addEventListener("scroll", onScroll, { passive: true }); onScroll();
  const burger = $("#burger"), links = $("#navLinks");
  burger.addEventListener("click", () => { const o = links.classList.toggle("open"); burger.setAttribute("aria-expanded", String(o)); });
  links.addEventListener("click", (e) => { if (e.target.closest("a")) { links.classList.remove("open"); burger.setAttribute("aria-expanded", "false"); } });

  // theme
  $("#theme").addEventListener("click", () => {
    const dark = root.getAttribute("data-theme") ? root.getAttribute("data-theme") === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    const next = dark ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try { localStorage.setItem("sd-theme", next); } catch (e) { /* not saved */ }
  });

  // priority calculator: the same triage() the app uses
  const cat = $("#cCat"), amt = $("#cAmt"), imp = $("#cImp"), urg = $("#cUrg"), out = $("#cOut");
  function calc() {
    out.classList.remove("bad");
    try {
      const fin = R.CATEGORIES[cat.value].financial;
      amt.disabled = !fin;
      const t = R.triage({ category: cat.value, impact: imp.value, urgency: urg.value, amountCents: fin ? Math.round(Number(amt.value || 0) * 100) : null });
      out.textContent = t.priority.charAt(0) + t.priority.slice(1).toLowerCase() + " · first reply within " + t.targetHours + (t.targetHours === 1 ? " hour" : " hours") +
        (t.reviewRole ? " · needs a " + t.reviewRole.toLowerCase() + " review before closing" : "") + (t.security ? " · security rule" : "");
    } catch (e) { out.classList.add("bad"); out.textContent = e.message; }
  }
  [cat, amt, imp, urg].forEach((x) => { x.addEventListener("input", calc); x.addEventListener("change", calc); });
  calc();

  // the closing note: guarded like every text field, then handed to the gate, which decides on the records alone
  const gi = $("#guardIn"), go = $("#guardOut");
  const base = F.experimentA.find((x) => x.id === "A10").ctx;   // VP-014's situation: refund claimed, none on record
  function guard() {
    try {
      const note = E.TextGuard.clean(gi.value);
      E.TextGuard.check("Note", note);
      E.DataGuard.check("Note", note);
      const ctx = Object.assign({}, base, { request: Object.assign({}, base.request, { note }) });
      const d = R.verifyClosure(ctx);
      const why = (d.reasons.find((r) => r.level !== "ok") || d.reasons[0]).text;
      go.className = "guard-out " + (d.outcome === "ALLOW" ? "good" : "bad");
      go.textContent = "Note accepted as plain text. The gate still says " + d.outcome + ": " + why;
    } catch (e) { go.className = "guard-out bad"; go.textContent = "Refused: " + e.message; }
  }
  gi.addEventListener("input", guard); guard();
})();
