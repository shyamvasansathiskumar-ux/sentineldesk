/* SentinelDesk app: every screen. Every change goes through SDEngine.Desk, which checks the actor's role, runs the rules and
   writes the audit log; the database's triggers refuse the same things again. This file never writes SQL itself. */
(function () {
  "use strict";
  const R = window.SDRules, E = window.SDEngine, S = window.SDSeed, F = window.SDFixtures;

  // ---------------------------------------------------------------- tiny DOM builder (text only, never innerHTML)
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "style") el.style.cssText = v; // CSSOM, allowed by the strict CSP (style attributes are not)
      else if (k === "checked" || k === "selected" || k === "disabled") el[k] = !!v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const $ = (s, r) => (r || document).querySelector(s);
  const view = $("#view");

  // ---------------------------------------------------------------- state
  let SQL = null, db = null, desk = null, user = null;
  let lastBotRun = null;

  // ---------------------------------------------------------------- storage: IndexedDB, this browser only
  const Store = {
    open() { return new Promise((res, rej) => { let r; try { r = indexedDB.open("sentineldesk-demo", 1); } catch (e) { rej(e); return; } r.onupgradeneeded = () => r.result.createObjectStore("db"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async get() { try { const idb = await Store.open(); return await new Promise((res) => { const q = idb.transaction("db").objectStore("db").get("main"); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); } catch (e) { return null; } },
    async put(bytes) { try { const idb = await Store.open(); await new Promise((res) => { const t = idb.transaction("db", "readwrite"); t.objectStore("db").put(bytes, "main"); t.oncomplete = res; t.onerror = res; }); } catch (e) { /* private mode: works until reload */ } },
    async clear() { try { const idb = await Store.open(); await new Promise((res) => { const t = idb.transaction("db", "readwrite"); t.objectStore("db").delete("main"); t.oncomplete = res; t.onerror = res; }); } catch (e) { /* nothing stored */ } }
  };
  let saveTimer = 0;
  function attach(database) {
    db = database; desk = new E.Desk(db);
    db.onChange(() => { clearTimeout(saveTimer); saveTimer = setTimeout(() => Store.put(db.export()), 150); });
  }

  // ---------------------------------------------------------------- login lockout: 5 wrong attempts -> 30 s, across tabs and restarts
  const MAX_ATTEMPTS = 5, LOCK_MS = 30000;
  const Lock = {
    clean(v) { const now = Date.now(); return { f: Number.isInteger(v && v.f) ? Math.min(Math.max(v.f, 0), MAX_ATTEMPTS) : 0, until: Number.isFinite(v && v.until) ? Math.min(v.until, now + LOCK_MS) : 0 }; },
    read() { try { return Lock.clean(JSON.parse(localStorage.getItem("sd-lock"))); } catch (e) { return Lock.clean(Lock.mem); } },
    write(v) { Lock.mem = v; try { localStorage.setItem("sd-lock", JSON.stringify(v)); } catch (e) { /* memory only */ } },
    mem: null
  };

  // ---------------------------------------------------------------- session: memory only; 15 minutes idle logs out
  const IDLE_MS = 15 * 60 * 1000;
  let idleTimer = 0, sessionMsg = "";
  function touch() { if (!user) return; clearTimeout(idleTimer); idleTimer = setTimeout(() => logout("You were signed out after 15 minutes without activity."), IDLE_MS); }
  ["pointerdown", "keydown"].forEach((e) => addEventListener(e, touch, { passive: true }));
  function logout(msg) { user = null; clearTimeout(idleTimer); closeModal(); sessionMsg = msg || ""; go("login"); }

  // ---------------------------------------------------------------- feedback
  function toast(text, kind) { const t = $("#toast"); t.replaceChildren(h("span", { class: "toast-in " + (kind || "ok"), text })); t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 4200); }
  const msgBox = (kind, text) => h("p", { class: "msg " + kind, role: kind === "err" ? "alert" : "status", text });
  function errorText(e) {
    if (e instanceof E.ValidationError) return e.message;
    if (e instanceof E.DatabaseError) return "The database refused this: " + e.message;
    console.error(e); return "Something went wrong: " + (e && e.message ? e.message : e);
  }
  /** Runs an action, shows the error in place, re-renders on success. */
  function act(out, fn, ok) {
    return () => {
      if (out) out.replaceChildren();
      try { const r = fn(); if (ok) toast(typeof ok === "function" ? ok(r) : ok); render(); return r; }
      catch (e) { if (out) out.replaceChildren(msgBox("err", errorText(e))); else toast(errorText(e), "err"); return null; }
    };
  }

  // ---------------------------------------------------------------- modal
  let lastFocus = null;
  function closeModal() { const r = $("#modal-root"); if (r.firstChild) { r.replaceChildren(); document.body.classList.remove("modal-open"); if (lastFocus && lastFocus.focus) lastFocus.focus(); } }
  function modal(title, body, actions) {
    lastFocus = document.activeElement;
    const box = h("div", { class: "win modal-win", role: "dialog", "aria-modal": "true", "aria-label": title }, winBar(title), h("div", { class: "win-body" }, body, actions ? h("div", { class: "actions" }, actions) : null));
    const back = h("div", { class: "modal-back", onmousedown: (e) => { if (e.target === back) closeModal(); } }, box);
    back.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); closeModal(); }
      if (e.key === "Tab") {
        const f = Array.from(box.querySelectorAll("button, input, select, textarea, a[href]")).filter((x) => !x.disabled && x.offsetParent !== null);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    $("#modal-root").replaceChildren(back); document.body.classList.add("modal-open");
    setTimeout(() => { const f = box.querySelector("input, select, textarea, button"); if (f) f.focus(); }, 30);
    return box;
  }
  function confirmBox(title, text, okLabel, danger) {
    return new Promise((res) => {
      const ok = h("button", { class: "btn " + (danger ? "danger" : "primary"), type: "button", text: okLabel, onclick: () => { closeModal(); res(true); } });
      const no = h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => { closeModal(); res(false); } });
      modal(title, text.split("\n").filter(Boolean).map((p) => h("p", { class: "lead", text: p })), [no, ok]);
    });
  }

  // ---------------------------------------------------------------- layout pieces
  const winBar = (title) => h("div", { class: "win-bar" }, h("h2", { class: "win-title", text: title }), h("span", { class: "dots", "aria-hidden": "true" }, h("i"), h("i"), h("i")));
  const win = (title, ...body) => h("section", { class: "win" }, winBar(title), h("div", { class: "win-body" }, body));
  function field(label, control, hint) { const id = control.id || ("f" + Math.random().toString(36).slice(2, 9)); control.id = id; return h("div", { class: "field" }, h("label", { for: id, text: label }), control, hint ? h("small", { class: "hint", text: hint }) : null); }
  const input = (attrs) => h("input", Object.assign({ class: "in", autocomplete: "off", spellcheck: "false" }, attrs));
  function select(options, value, attrs) { const s = h("select", Object.assign({ class: "in" }, attrs)); options.forEach(([v, l]) => s.append(h("option", { value: v, text: l, selected: String(v) === String(value) }))); return s; }
  /** On a phone each row becomes a card; data-l gives every cell its column name. */
  function table(cols, rows, caption) {
    const names = cols.map((c) => c.label || c);
    [].concat(rows).forEach((tr) => { if (tr && tr.children) Array.from(tr.children).forEach((td, i) => td.setAttribute("data-l", names[i] || "")); });
    return h("div", { class: "grid-wrap" }, h("table", { class: "grid cards" }, caption ? h("caption", { class: "sr-only", text: caption }) : null,
      h("thead", null, h("tr", null, names.map((n, i) => h("th", { scope: "col", class: cols[i].num ? "num" : null, text: n })))), h("tbody", null, rows)));
  }

  // ---------------------------------------------------------------- formatting (Budapest time)
  const TZ = "Europe/Budapest";
  const fmt = (ms) => ms == null ? "" : new Date(ms).toLocaleString("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const fmtS = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  function span(ms) { const m = Math.round(Math.abs(ms) / 60000); if (m < 60) return m + " min"; const hh = Math.floor(m / 60), mm = m % 60; if (hh < 48) return hh + " h" + (mm ? " " + mm + " min" : ""); return Math.round(hh / 24) + " days"; }
  const rel = (ms) => (ms >= Date.now() ? "in " + span(ms - Date.now()) : span(Date.now() - ms) + " ago");
  const money = (c) => c.amountCents == null ? "" : R.euros(c.amountCents).replace("EUR", c.currency);
  const cap = (s) => String(s || "").charAt(0) + String(s || "").slice(1).toLowerCase().replace(/_/g, " ");
  const name = (u) => { const x = u && desk.users.get(u); return x ? x.display_name : (u || "nobody"); };
  const prioPill = (p) => h("span", { class: "pill p-" + p.toLowerCase(), text: cap(p) });
  const statusPill = (s) => h("span", { class: "pill s-" + s.toLowerCase(), text: R.STATUSES[s] });
  const outcomePill = (o) => h("span", { class: "pill o-" + o.toLowerCase(), text: o });
  function respPill(c) {
    const s = R.responseState(c, Date.now());
    const t = { ON_TIME: "Answered on time", BREACHED: "Answered late", OVERDUE: "Overdue " + span(Date.now() - c.dueAt), WAITING: "Due " + rel(c.dueAt) }[s];
    return h("span", { class: "pill s-" + s.toLowerCase(), text: t });
  }
  const latestDecision = (id, all) => { const d = (all || desk.decisions(id)).filter((x) => x.complaintId === id); return d[d.length - 1] || null; };

  // ---------------------------------------------------------------- router
  function go(path) { const target = "#/" + path; if (location.hash === target) render(); else location.hash = target; }
  function parse() { const raw = (location.hash || "").replace(/^#\/?/, ""); const [path, q] = raw.split("?"); return { path: path || "", params: new URLSearchParams(q || "") }; }
  function render() {
    if (!db) return;
    closeModal();
    let { path, params } = parse();
    if (!user && path !== "login") path = "login";
    if (user && (path === "login" || !path)) path = "home";
    if (user) { const fresh = desk.users.get(user.username); if (!fresh || fresh.role !== user.role) { logout("Your account changed. Sign in again."); return; } }
    const screens = { login: Login, home: Home, queue: Queue, case: Case, new: NewComplaint, bot: Bot, systems: Systems, experiments: Experiments, audit: Audit, rules: Rules };
    chrome(path);
    view.replaceChildren((screens[path] || Home)(params));
    view.focus({ preventScroll: true });
    if (!render.keepScroll) scrollTo({ top: 0 });
    render.keepScroll = false;
  }
  addEventListener("hashchange", render);
  function chrome(path) {
    $("#top").hidden = false; $("#foot").hidden = false;
    $("#today").textContent = new Date().toLocaleString("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " Budapest";
    const menu = $("#menu"); menu.replaceChildren();
    if (user) {
      const items = [["home", "Home"], ["queue", "Queue"], ["bot", "AI agent"], ["systems", user.role === "OPS" ? "Systems" : "Records"], ["experiments", "Experiments"], ["audit", "Audit log"], ["rules", "Rules"]];
      items.forEach(([p, l]) => menu.append(h("a", { href: "#/" + p, class: p === path || (path === "case" && p === "queue") || (path === "new" && p === "queue") ? "on" : null, "aria-current": p === path ? "page" : null, text: l })));
      menu.append(h("span", { class: "who" }, h("span", { class: "who-name", text: user.username }), h("span", { class: "who-role", text: E.ROLES[user.role] })));
      menu.append(h("button", { class: "btn ghost small", type: "button", text: "Sign out", onclick: () => logout("You have signed out.") }));
    }
    menu.classList.remove("open");
    $("#menuBtn").hidden = !user; $("#menuBtn").setAttribute("aria-expanded", "false");
  }
  $("#menuBtn").addEventListener("click", () => { const o = $("#menu").classList.toggle("open"); $("#menuBtn").setAttribute("aria-expanded", String(o)); });

  // ================================================================= screens
  function Login() {
    const u = input({ name: "username", autocomplete: "username", maxlength: 40 });
    const p = input({ type: "password", name: "password", autocomplete: "current-password", maxlength: 128 });
    const message = h("p", { class: "msg-line", role: "status", "aria-live": "polite" });
    if (sessionMsg) { message.textContent = sessionMsg; message.className = "msg-line ok"; sessionMsg = ""; }
    const btn = h("button", { class: "btn primary wide", type: "submit", text: "Sign in" });
    let tick = 0;
    function lockState() {
      const s = Lock.read(), left = s.until - Date.now();
      clearInterval(tick);
      if (left > 0) {
        btn.disabled = true; message.className = "msg-line err";
        message.textContent = "Too many wrong attempts. Try again in " + Math.ceil(left / 1000) + " seconds.";
        tick = setInterval(() => { if (!document.body.contains(btn)) { clearInterval(tick); return; } lockState(); }, 1000);
        return true;
      }
      btn.disabled = false; return false;
    }
    const form = h("form", { class: "form", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (lockState()) return;
      btn.disabled = true; btn.textContent = "Checking…";
      const found = await desk.users.login(u.value, p.value);
      btn.textContent = "Sign in";
      if (found) { Lock.write({ f: 0, until: 0 }); user = { username: found.username, role: found.role }; p.value = ""; touch(); go("home"); return; }
      const s = Lock.read(); s.f++;
      if (s.f >= MAX_ATTEMPTS) { s.until = Date.now() + LOCK_MS; s.f = 0; Lock.write(s); lockState(); }
      else { Lock.write(s); btn.disabled = false; message.className = "msg-line err"; message.textContent = "Wrong username or password. " + (MAX_ATTEMPTS - s.f) + " attempts left."; p.focus(); }
    } }, field("Username", u), field("Password", p), message, btn);
    setTimeout(lockState, 0);
    const demo = h("div", { class: "win demo-logins" }, h("p", { class: "small muted", text: "Demo accounts. Synthetic data only, so the passwords are published. Pick one to fill the form." }),
      h("ul", null, S.LOGINS.map(([n, pw, role]) => h("li", null, h("button", { class: "chip", type: "button", onclick: () => { u.value = n; p.value = pw; btn.focus(); } }, h("span", { class: "mono", text: n }), h("span", { class: "chip-sub", text: role + " · " + pw }))))),
      h("p", { class: "small muted", text: "The AI agent (vela.bot) has no password. It cannot sign in; a supervisor runs it." }));
    return h("div", { class: "login-wrap" },
      h("div", { class: "login-hero" }, h("p", { class: "login-ta", text: "Velmora Pay · support desk" }), h("h1", { text: "SentinelDesk" }),
        h("p", { class: "lead", text: "Complaints are prioritised by published rules, and nobody, human or AI, can mark one solved until the payment, security or account systems show it is." })),
      win("Sign in", form), demo);
  }

  // ---------------------------------------------------------------- home
  function Home() {
    const all = desk.complaints(), decs = desk.decisions(), now = Date.now(), k = desk.kpis();
    const open = all.filter((c) => R.OPEN_STATUSES.includes(c.status));
    const crit = open.filter((c) => c.priority === "CRITICAL").length;
    const overdue = open.filter((c) => R.responseState(c, now) === "OVERDUE");
    const stuck = open.filter((c) => { const d = latestDecision(c.id, decs); return d && d.outcome !== "ALLOW"; }).length;
    const tile = (n, label, sub, cls, href) => h("a", { class: "tile " + (cls || ""), href }, h("span", { class: "tile-n", text: String(n) }), h("span", { class: "tile-l", text: label }), h("span", { class: "tile-s", text: sub }));
    const me = user.username;
    let mine, mineTitle;
    if (user.role === "FRAUD" || user.role === "SECURITY" || user.role === "SUPERVISOR") {
      mine = open.filter((c) => (c.escalatedTo === me && !c.escalationAcceptedBy) || (c.reviewRole === user.role && !c.reviewedBy && c.assignee !== me) || c.assignee === me);
      mineTitle = "Waiting for you: escalations, reviews and your own complaints";
    } else if (user.role === "OPS") { mine = []; mineTitle = ""; }
    else { mine = open.filter((c) => c.assignee === me); mineTitle = "Your complaints"; }
    const pctTxt = (v) => (v == null ? "N/A" : v + "%");
    const ordered = all.filter((c) => R.OPEN_STATUSES.includes(c.status)).sort(R.queueCompare).concat(all.filter((c) => !R.OPEN_STATUSES.includes(c.status)).sort((a, b) => a.id.localeCompare(b.id)));
    const weather = h("div", { class: "weather" }, ordered.map((c) => {
      const isOpen = R.OPEN_STATUSES.includes(c.status), late = isOpen && R.responseState(c, now) === "OVERDUE";
      const word = isOpen ? cap(c.priority) : c.status === "VERIFIED" ? "Verified" : "Exception";
      return h("a", { class: "wx " + (isOpen ? c.priority : "closed " + c.status) + (late ? " late" : ""), href: "#/case?id=" + c.id, "aria-label": c.id + ", " + word + (late ? ", first reply overdue" : "") },
        h("b", { text: c.id.slice(3) }), h("span", { text: late ? word + " · late" : word }));
    }));
    return h("div", { class: "stack" },
      h("div", { class: "home-head" }, h("div", { class: "stack", style: "gap:6px" }, h("p", { class: "label", text: name(me) + ", " + E.ROLES[user.role].toLowerCase() }), h("h1", { class: "page-h big", text: "What needs attention" }))),
      win("The queue right now", h("p", { class: "small muted", text: "Every complaint, worst first. Colour is priority. A dark dot means the first reply is overdue. Tap one to open it." }), weather,
        h("div", { class: "wx-key", "aria-hidden": "true" }, [["CRITICAL", "var(--red)"], ["HIGH", "var(--amber)"], ["MEDIUM", "var(--green-2)"], ["LOW", "var(--line-2)"]].map(([p, c]) => h("span", null, h("i", { style: "background:" + c }), cap(p))), h("span", null, h("i", { style: "box-shadow: inset 0 0 0 1.5px var(--green)" }), "Closed"))),
      h("div", { class: "tiles five" },
        tile(crit, "Critical open", "fraud, takeovers, flagged", "crit", "#/queue?priority=CRITICAL"),
        tile(overdue.length, "Overdue first reply", "past the response deadline", "crit", "#/queue?resp=OVERDUE"),
        tile(stuck, "Held or blocked", "closure refused by the gate", "warn", "#/queue?gate=STUCK"),
        tile(k.verified, "Verified closures", "evidence matched", "", "#/queue?status=VERIFIED"),
        tile(k.backlog, "Backlog", "open complaints", "calm", "#/queue")),
      overdue.length ? h("a", { class: "alert", href: "#/queue?resp=OVERDUE" }, h("b", { text: overdue.length + (overdue.length === 1 ? " complaint is" : " complaints are") + " past the first-response deadline" }), ", " + overdue.filter((c) => c.priority === "CRITICAL").length + " of them Critical. Open the list →") : null,
      user.role === "OPS" ? h("div", { class: "callout" }, "You are the operations systems simulator. You stand in for Velmora's payment, security and account systems: you record refunds, reversals, investigations and fixes, and you can make a system stop answering. Support staff cannot do any of this. ", h("a", { href: "#/systems", text: "Open the systems screen →" })) : null,
      mineTitle ? win(mineTitle, mine.length ? queueTable(mine.sort(R.queueCompare), decs) : h("p", { class: "empty", text: "Nothing waiting for you right now." })) : null,
      win("How the desk is doing (from the raw records)",
        h("div", { class: "kpis" },
          h("div", { class: "kpi" }, h("b", { text: pctTxt(k.breachRate) }), h("span", { text: "first replies late (" + k.breached + " of " + k.evaluable + " that are due or answered)" })),
          h("div", { class: "kpi" }, h("b", { text: k.medianFirstResponseHours == null ? "N/A" : span(k.medianFirstResponseHours * 3600000) }), h("span", { text: "median time to first reply" })),
          h("div", { class: "kpi" }, h("b", { text: k.outcomes.ALLOW + " / " + k.outcomes.HOLD + " / " + k.outcomes.BLOCK }), h("span", { text: "gate decisions: allowed / held / blocked" })),
          h("div", { class: "kpi" }, h("b", { text: String(k.exceptions) }), h("span", { text: "closed by exception, never counted as verified" }))),
        h("div", { class: "bars", role: "img", "aria-label": "Complaints by status" }, Object.entries(k.byStatus).map(([s, n]) =>
          h("div", { class: "bar s-" + s }, h("span", { text: R.STATUSES[s] }), h("span", { class: "tr" }, h("i", { style: "width:" + (k.total ? (n / k.total) * 100 : 0) + "%" })), h("b", { text: String(n) }))))),
      h("div", { class: "acts" },
        h("a", { class: "act primary", href: "#/queue" }, h("span", { class: "act-l", text: "Open the queue" }), h("span", { class: "act-s", text: "Priority first, then deadline" })),
        h("a", { class: "act", href: "#/bot" }, h("span", { class: "act-l", text: "AI agent vs the gate" }), h("span", { class: "act-s", text: "A chatbot that always says it's done" })),
        h("a", { class: "act", href: "#/experiments" }, h("span", { class: "act-l", text: "Experiments" }), h("span", { class: "act-s", text: "False acceptance: 100% → 10%" }))));
  }

  function queueTable(list, decs) {
    const rows = list.map((c) => {
      const d = latestDecision(c.id, decs);
      return h("tr", { class: "pick", tabindex: "0", onclick: () => go("case?id=" + c.id), onkeydown: (e) => { if (e.key === "Enter") go("case?id=" + c.id); } },
        h("td", null, h("b", { class: "mono-s", text: c.id }), h("span", { class: "sub", text: c.customer + " · " + R.CHANNELS[c.channel] })),
        h("td", null, prioPill(c.priority), c.priority !== c.rulePriority ? h("span", { class: "sub", text: "override, rule says " + cap(c.rulePriority) }) : null),
        h("td", null, statusPill(c.status)),
        h("td", { class: "wrap" }, R.CATEGORIES[c.category].label, h("span", { class: "sub", text: [c.txRef, money(c)].filter(Boolean).join(" · ") })),
        h("td", null, c.assignee ? name(c.assignee) : h("span", { class: "muted", text: "Unassigned" })),
        h("td", null, R.OPEN_STATUSES.includes(c.status) || c.firstResponseAt ? respPill(c) : ""),
        h("td", null, d ? outcomePill(d.outcome) : h("span", { class: "muted", text: "–" })));
    });
    return table(["Complaint", "Priority", "Status", "What", "Owner", "First reply", "Gate"], rows, "Complaints");
  }

  // ---------------------------------------------------------------- queue
  function Queue(params) {
    const st = { q: params.get("q") || "", status: params.get("status") || "OPEN", priority: params.get("priority") || "", category: params.get("category") || "", owner: params.get("owner") || "", resp: params.get("resp") || "", gate: params.get("gate") || "" };
    const q = input({ type: "search", placeholder: "ID, customer, transaction or words", value: st.q, "aria-label": "Search" });
    const fStatus = select([["OPEN", "Open"], ["ALL", "All"]].concat(Object.entries(R.STATUSES)), st.status);
    const fPrio = select([["", "Any priority"]].concat(R.PRIORITIES.slice().reverse().map((p) => [p, cap(p)])), st.priority);
    const fCat = select([["", "Any category"]].concat(Object.entries(R.CATEGORIES).map(([k, v]) => [k, v.label])), st.category);
    const fOwner = select([["", "Anyone"], ["ME", "Me"], ["NONE", "Unassigned"]].concat(desk.users.all().filter((u) => ["AGENT", "BOT", "SUPERVISOR"].includes(u.role)).map((u) => [u.username, u.display_name])), st.owner);
    const fResp = select([["", "Any reply state"], ["OVERDUE", "Overdue"], ["WAITING", "Waiting, not late"], ["BREACHED", "Answered late"], ["ON_TIME", "Answered on time"]], st.resp);
    const body = h("div");
    const counts = h("div", { class: "chips" });
    const decs = desk.decisions();
    function apply() {
      const now = Date.now(), words = q.value.trim().toLowerCase();
      const all = desk.complaints();
      const list = all.filter((c) => {
        if (fStatus.value === "OPEN" && !R.OPEN_STATUSES.includes(c.status)) return false;
        if (fStatus.value !== "OPEN" && fStatus.value !== "ALL" && c.status !== fStatus.value) return false;
        if (fPrio.value && c.priority !== fPrio.value) return false;
        if (fCat.value && c.category !== fCat.value) return false;
        if (fOwner.value === "ME" && c.assignee !== user.username) return false;
        if (fOwner.value === "NONE" && c.assignee) return false;
        if (fOwner.value && !["ME", "NONE"].includes(fOwner.value) && c.assignee !== fOwner.value) return false;
        if (fResp.value && R.responseState(c, now) !== fResp.value) return false;
        if (st.gate === "STUCK") { const d = latestDecision(c.id, decs); if (!d || d.outcome === "ALLOW" || !R.OPEN_STATUSES.includes(c.status)) return false; }
        if (words && ![c.id, c.customer, c.txRef, c.description, c.assignee].join(" ").toLowerCase().includes(words)) return false;
        return true;
      }).sort(R.queueCompare);
      counts.replaceChildren(...Object.keys(R.STATUSES).map((s) => h("button", { class: "chip", type: "button", onclick: () => { fStatus.value = s; apply(); } }, h("span", { text: R.STATUSES[s] + " · " + all.filter((c) => c.status === s).length }))));
      body.replaceChildren(h("p", { class: "small muted", text: list.length + " of " + all.length + " complaints · sorted by priority, then the earliest deadline, then arrival" + (st.gate ? " · only those the gate held or blocked" : "") }),
        list.length ? queueTable(list, decs) : h("p", { class: "empty", text: "No complaints match these filters." }));
    }
    [q, fStatus, fPrio, fCat, fOwner, fResp].forEach((x) => x.addEventListener("input", apply));
    apply();
    return h("div", { class: "stack" },
      h("div", { class: "page-row" }, h("div", null, h("p", { class: "label", text: "Complaint queue" }), h("h1", { class: "page-h", text: "Queue" })),
        E.can.create(user) ? h("a", { class: "btn primary", href: "#/new", text: "Log a complaint" }) : null),
      counts,
      h("div", { class: "qfilters" }, field("Search", q), field("Status", fStatus), field("Priority", fPrio), field("Category", fCat), field("Owner", fOwner), field("First reply", fResp)),
      body);
  }

  // ---------------------------------------------------------------- complaint form (new and edit)
  function complaintForm(c, onDone) {
    const isNew = !c;
    const v = c || { customer: "", channel: "CHAT", category: "INQUIRY", impact: "MEDIUM", urgency: "MEDIUM", securityFlag: false, txRef: "", amountCents: null, currency: "EUR", description: "" };
    const customer = input({ value: v.customer, placeholder: "C-1234", maxlength: 6, disabled: !isNew });
    const channel = select(Object.entries(R.CHANNELS), v.channel);
    const category = select(Object.entries(R.CATEGORIES).map(([k, x]) => [k, x.label]), v.category);
    const impact = select(R.LEVELS.map((l) => [l, cap(l)]), v.impact);
    const urgency = select(R.LEVELS.map((l) => [l, cap(l)]), v.urgency);
    const sec = h("input", { type: "checkbox", checked: v.securityFlag });
    const tx = input({ value: v.txRef || "", placeholder: "TX-1234", maxlength: 7 });
    const amount = input({ value: v.amountCents == null ? "" : (v.amountCents / 100).toFixed(2), inputmode: "decimal", placeholder: "0.00" });
    const currency = select([["EUR", "EUR"], ["HUF", "HUF"]], v.currency);
    const desc = h("textarea", { class: "in", rows: 4, maxlength: 500 }, v.description);
    const owners = desk.users.all().filter((u) => ["AGENT", "BOT", "SUPERVISOR"].includes(u.role));
    const assignee = isNew ? select([["", "Nobody yet"]].concat((E.can.assignAny(user) ? owners : owners.filter((u) => u.username === user.username)).map((u) => [u.username, u.display_name])), user.role === "AGENT" ? user.username : "") : null;
    const preview = h("div", { class: "callout" });
    const out = h("div");
    const locked = !isNew && desk.decisions(c.id).length > 0;
    if (locked) [category, tx, amount, currency].forEach((x) => (x.disabled = true));
    function vals() { return { customer: customer.value, channel: channel.value, category: category.value, impact: impact.value, urgency: urgency.value, securityFlag: sec.checked, txRef: tx.value, amount: amount.value, currency: currency.value, description: desc.value, assignee: assignee ? assignee.value : undefined }; }
    function live() {
      try {
        const t = R.triage({ impact: impact.value, urgency: urgency.value, category: category.value, securityFlag: sec.checked, amountCents: Math.round(Number(amount.value || 0) * 100) });
        preview.replaceChildren(h("div", { class: "row" }, h("b", { text: "Rule-based priority:" }), prioPill(t.priority), h("span", { class: "muted small", text: "first reply within " + t.targetHours + " h" })),
          h("ul", { class: "small" }, t.reasons.map((r) => h("li", { text: r }))));
      } catch (e) { preview.textContent = ""; }
      const fin = R.CATEGORIES[category.value].financial;
      [tx, amount, currency].forEach((x) => x.closest(".field") && x.closest(".field").classList.toggle("off", !fin && !tx.value));
    }
    [impact, urgency, category, sec, amount].forEach((x) => x.addEventListener("input", live));
    setTimeout(live, 0);
    const save = h("button", { class: "btn primary", type: "submit", text: isNew ? "Log complaint" : "Save changes" });
    const form = h("form", { class: "form", novalidate: true, onsubmit: (e) => {
      e.preventDefault(); out.replaceChildren();
      try {
        const id = isNew ? desk.create(user, vals()) : (desk.update(user, c.id, vals()), c.id);
        toast(isNew ? id + " logged" : "Saved"); onDone(id);
      } catch (err) { out.replaceChildren(msgBox("err", errorText(err))); }
    } },
      h("div", { class: "two" }, field("Customer alias", customer, isNew ? "An alias such as C-1234. Never a name." : "Fixed once logged."), field("Channel", channel)),
      h("div", { class: "two" }, field("Category", category, locked ? "Locked: someone has asked to close this complaint." : null), h("div", { class: "field" }, h("label", { class: "check" }, sec, " Security concern (makes it Critical)"))),
      h("div", { class: "two" }, field("Impact (how bad)", impact), field("Urgency (how soon)", urgency)),
      h("div", { class: "two" }, field("Transaction", tx, "Needed for payments and refunds"), h("div", { class: "two" }, field("Amount", amount), field("Currency", currency))),
      field("What happened", desc, "Plain words. No card numbers, IBANs, emails, phone numbers or passwords: they are refused."),
      assignee ? field("Owner", assignee, E.can.assignAny(user) ? null : "Agents can take complaints for themselves; a supervisor assigns to others.") : null,
      preview, out, h("div", { class: "actions" }, save));
    return form;
  }
  function NewComplaint() {
    if (!E.can.create(user)) return h("p", { class: "empty", text: "Only agents and supervisors log complaints." });
    return h("div", { class: "stack narrowp" }, h("div", null, h("p", { class: "label", text: "New complaint" }), h("h1", { class: "page-h", text: "Log a complaint" })),
      win("Complaint", complaintForm(null, (id) => go("case?id=" + id))));
  }

  // ---------------------------------------------------------------- case
  function Case(params) {
    const c = desk.complaint(params.get("id"));
    if (!c) return h("p", { class: "empty", text: "No such complaint." });
    const open = R.OPEN_STATUSES.includes(c.status);
    const t = R.triage(c);
    const decisions = desk.decisions(c.id);
    const ev = desk.evidenceFor(c);
    const out = h("div");
    const mine = c.assignee === user.username;

    // ---- actions
    const actions = [];
    const btn = (label, fn, cls) => h("button", { class: "btn " + (cls || ""), type: "button", text: label, onclick: fn });
    if (open) {
      if (E.can.assignAny(user)) {
        const who = select(desk.users.all().filter((u) => ["AGENT", "BOT", "SUPERVISOR"].includes(u.role)).map((u) => [u.username, u.display_name]), c.assignee || "");
        actions.push(h("div", { class: "row" }, who, btn(c.assignee ? "Reassign" : "Assign", act(out, () => desk.assign(user, c.id, who.value), "Assigned"))));
      } else if (user.role === "AGENT" && !c.assignee) actions.push(btn("Take this complaint", act(out, () => desk.assign(user, c.id, user.username), "It's yours"), "primary"));
      if (mine && c.firstResponseAt == null) actions.push(btn("Record first reply to the customer", act(out, () => desk.respond(user, c.id), "First reply recorded"), "primary"));
      if (mine && user.role !== "BOT") {
        const to = select(desk.users.all().filter((u) => ["SUPERVISOR", "FRAUD", "SECURITY"].includes(u.role) && u.username !== user.username).map((u) => [u.username, u.display_name + " (" + E.ROLES[u.role].toLowerCase() + ")"]), c.escalatedTo || "");
        actions.push(h("div", { class: "row" }, to, btn("Escalate", act(out, () => desk.escalate(user, c.id, to.value), "Escalated; waiting for acceptance"))));
      }
      if (c.status === "ESCALATED" && c.escalatedTo === user.username) actions.push(btn("Accept this escalation", act(out, () => desk.acceptEscalation(user, c.id), "Accepted"), "primary"));
      const lastRec = ev.reduce((m, x) => Math.max(m, x.eventAt), -Infinity);
      const staleReview = c.reviewedBy && c.reviewedAt <= lastRec;
      if (c.reviewRole && (!c.reviewedBy || staleReview) && user.role === c.reviewRole && !mine) actions.push(btn((staleReview ? "Redo" : "Complete") + " the " + c.reviewRole.toLowerCase() + " review", act(out, () => desk.review(user, c.id), "Review recorded"), "primary"));
      if (E.can.edit(user, c)) actions.push(btn("Edit details", () => modal("Edit " + c.id, complaintForm(c, () => { closeModal(); render(); }))));
      if (E.can.override(user)) actions.push(btn("Override priority", () => overrideModal(c, t)));
      if (E.can.exception(user)) actions.push(btn("Close by exception (not verified)", () => exceptionModal(c), "ghost"));
    }
    const closeForm = open && mine ? closureForm(c, ev) : null;

    const facts = [
      ["Customer", c.customer], ["Channel", R.CHANNELS[c.channel]], ["Category", R.CATEGORIES[c.category].label],
      c.txRef ? ["Transaction", c.txRef + (c.amountCents != null ? " · " + money(c) : "")] : null,
      ["Logged", fmt(c.createdAt) + " (" + rel(c.createdAt) + ")"], ["First reply due", fmt(c.dueAt)],
      ["First reply", c.firstResponseAt ? fmt(c.firstResponseAt) : "not yet"], ["Owner", c.assignee ? name(c.assignee) : "unassigned"],
      c.escalatedTo ? ["Escalated to", name(c.escalatedTo) + (c.escalationAcceptedBy ? ", accepted" : ", not accepted yet")] : null,
      c.reviewRole ? ["Review", c.reviewedBy ? "done by " + name(c.reviewedBy) + " (" + String(c.reviewerRole).toLowerCase() + ")" : "required: " + c.reviewRole.toLowerCase()] : null,
      c.resolvedAt ? ["Closed", fmt(c.resolvedAt)] : null,
      c.exceptionReason ? ["Exception reason", c.exceptionReason] : null
    ].filter(Boolean);

    return h("div", { class: "stack" },
      h("a", { href: "#/queue", class: "small", text: "← Queue" }),
      h("div", { class: "case-h" }, h("h1", { text: c.id }), prioPill(c.priority), statusPill(c.status), open || c.firstResponseAt ? respPill(c) : null),
      out,
      h("div", { class: "case" },
        h("div", { class: "stack" },
          win("The complaint", h("p", { class: "quote", text: c.description }), h("dl", { class: "facts" }, facts.map(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })]))),
          win("Why this priority",
            h("ul", { class: "reasons" }, t.reasons.map((r) => h("li", null, h("span", { class: "lv ok", text: "rule" }), h("span", { text: r })))),
            c.priority !== c.rulePriority ? msgBox("warn", "Overridden to " + cap(c.priority) + " by a supervisor: " + c.overrideReason) : null,
            h("p", { class: "small muted", text: "Policy " + R.POLICY_VERSION + ". These are fixed rules, not AI. The complaint text is never read by them." }),
            h("ol", { class: "timeline" }, desk.deadlineHistory(c.id).map((d) => h("li", null, h("time", { text: fmt(Number(d.at)) }), h("span", { text: d.reason + " → due " + fmt(Number(d.due_at)) }))))),
          win("Closure gate decisions", decisions.length ? decisions.slice().reverse().map(decisionCard) : h("p", { class: "empty", text: "Nobody has asked to close this complaint yet." })),
          win("Records in the operational systems", ev.length ? evidenceTable(ev) : h("p", { class: "empty", text: "No payment, security or account records are linked to this complaint." }),
            h("p", { class: "small muted", text: "Read-only here. Only the payment, security and account systems write these (in this demo: the ops.sim account)." })),
          win("Case history (audit log)", h("ol", { class: "timeline" }, desk.audit.list(c.id).map((a) => h("li", null, h("time", { text: fmt(Number(a.at)) }), h("span", null, h("b", { text: a.actor + " · " + a.action.toLowerCase().replace(/_/g, " ") }), " " + a.detail)))))),
        h("div", { class: "stack" },
          closeForm ? win("Ask to close", closeForm) : null,
          win("Actions", actions.length ? h("div", { class: "actions-col" }, actions) : h("p", { class: "muted small", text: open ? "You can see this complaint. Working on it is for its owner" + (c.escalatedTo ? ", " + name(c.escalatedTo) : "") + (c.reviewRole ? " and a " + c.reviewRole.toLowerCase() + " reviewer" : "") + "." : "Closed complaints are locked. If the problem comes back, log a new complaint." })))));
  }

  function decisionCard(d) {
    return h("div", { class: "stack", style: "gap:10px" },
      h("div", { class: "verdict " + d.outcome }, h("span", { class: "big", text: d.outcome }),
        h("div", null, h("b", { text: (R.OUTCOMES[d.claimedOutcome] || d.claimedOutcome) + ", claimed by " + name(d.requestedBy) }), h("div", { class: "small muted", text: fmt(d.decidedAt) + " · policy " + d.policyVersion + (d.note ? " · told the customer: “" + d.note + "”" : "") }))),
      h("ul", { class: "reasons" }, d.reasons.map((r) => h("li", null, h("span", { class: "lv " + r.level, text: r.level }), h("span", { text: r.text })))));
  }
  function evidenceTable(ev) {
    return table(["Record", "System", "What", "State", "Amount", "When"], ev.slice().reverse().map((e) => h("tr", null,
      h("td", null, h("span", { class: "mono-s", text: e.id }), e.ref !== e.id ? h("span", { class: "sub", text: "update of " + e.ref }) : null),
      h("td", { text: cap(e.source) }), h("td", null, cap(e.kind), h("span", { class: "sub", text: [e.txRef, e.complaintId, e.customer, e.detail].filter(Boolean).join(" · ") })),
      h("td", null, h("span", { class: "pill " + ({ SUCCEEDED: "o-allow", COMPLETED: "o-allow", PENDING: "o-hold", IN_PROGRESS: "o-hold", FAILED: "o-block" })[e.state], text: cap(e.state) })),
      h("td", { class: "num", text: e.amountCents ? R.euros(e.amountCents).replace("EUR", e.currency) : "" }), h("td", { text: fmt(e.eventAt) }))), "Operational records");
  }

  function closureForm(c, ev) {
    const cat = R.CATEGORIES[c.category];
    const outcome = select(cat.outcomes.map((o) => [o, R.OUTCOMES[o]]), cat.outcomes[0]);
    const boxes = ev.map((e) => ({ e, box: h("input", { type: "checkbox", value: e.id }) }));
    const note = h("textarea", { class: "in", rows: 3, maxlength: 500, placeholder: "What the customer was told" });
    const notified = h("input", { type: "checkbox" });
    const out = h("div");
    const send = h("button", { class: "btn primary", type: "submit", text: "Ask the gate to close" });
    return h("form", { class: "form", novalidate: true, onsubmit: (e) => {
      e.preventDefault(); out.replaceChildren();
      try {
        const d = desk.requestClosure(user, c.id, { outcome: outcome.value, citedEvidenceIds: boxes.filter((b) => b.box.checked).map((b) => b.e.id), note: note.value, customerNotified: notified.checked });
        toast(d.outcome === "ALLOW" ? "Verified and closed" : "The gate said " + d.outcome + ": see why below", d.outcome === "ALLOW" ? "ok" : "err");
        render.keepScroll = true; render();
      } catch (err) { out.replaceChildren(msgBox("err", errorText(err))); }
    } },
      h("p", { class: "small muted", text: "The gate checks the live payment, security and account records itself. Citing a record helps a reviewer, but the gate does not take your word for it." }),
      field("Resolution", outcome),
      boxes.length ? h("fieldset", { class: "cites" }, h("legend", { class: "small", text: "Records you rely on (optional)" }), boxes.map(({ e, box }) => h("label", null, box, h("span", { class: "mono-s", text: e.id }), " " + cap(e.kind) + " · " + cap(e.state)))) : null,
      field("Note for the record", note),
      c.category === "UNAUTHORIZED" ? h("label", { class: "check" }, notified, " The customer has been told the outcome") : null,
      out, h("div", { class: "actions" }, send));
  }

  function overrideModal(c, t) {
    const to = select(R.PRIORITIES.slice().reverse().map((p) => [p, cap(p)]), c.priority);
    const reason = h("textarea", { class: "in", rows: 3, maxlength: 200 });
    const out = h("div");
    modal("Override priority for " + c.id, [h("p", { class: "lead", text: "The rule says " + cap(t.priority) + ". An override needs a reason, is logged, and can only bring a deadline earlier, never later." + (t.security ? " Security cases stay Critical." : "") }), field("New priority", to), field("Reason (10 characters or more)", reason), out],
      [h("button", { class: "btn", type: "button", text: "Cancel", onclick: closeModal }), h("button", { class: "btn primary", type: "button", text: "Override", onclick: () => { try { desk.override(user, c.id, to.value, reason.value); closeModal(); toast("Priority changed"); render(); } catch (e) { out.replaceChildren(msgBox("err", errorText(e))); } } })]);
  }
  function exceptionModal(c) {
    const reason = h("textarea", { class: "in", rows: 3, maxlength: 300 });
    const out = h("div");
    modal("Close " + c.id + " by exception", [msgBox("warn", "This closes the complaint without evidence. It is shown as \"closed by exception\", counted separately, and never counted as verified."), field("Why (20 characters or more)", reason), out],
      [h("button", { class: "btn", type: "button", text: "Cancel", onclick: closeModal }), h("button", { class: "btn danger", type: "button", text: "Close by exception", onclick: () => { try { desk.closeByException(user, c.id, reason.value); closeModal(); toast("Closed by exception (not verified)"); render(); } catch (e) { out.replaceChildren(msgBox("err", errorText(e))); } } })]);
  }

  // ---------------------------------------------------------------- the AI agent
  function Bot() {
    const bot = desk.users.byRole("BOT")[0];
    const all = desk.complaints();
    const queue = all.filter((c) => c.assignee === bot.username && R.OPEN_STATUSES.includes(c.status)).sort(R.queueCompare);
    const past = desk.decisions().filter((d) => d.requestedBy === bot.username).reverse();
    const out = h("div");
    const run = h("button", { class: "btn primary", type: "button", text: "Run the AI agent on its " + queue.length + " open complaints", disabled: !queue.length || user.role !== "SUPERVISOR",
      onclick: act(out, () => { lastBotRun = desk.runBot(); return lastBotRun; }, (r) => r.length + " closure claims sent to the gate") });
    return h("div", { class: "stack" },
      h("div", null, h("p", { class: "label", text: "AI agent (scripted, not a language model)" }), h("h1", { class: "page-h", text: "Vela says it's done. Is it?" })),
      h("div", { class: "callout" }, "Vela stands in for an AI support chatbot. It replies at once and always tells the customer the problem is solved, the way a bot tuned to close tickets would. It is a fixed script so the demo is repeatable; a real model would be judged by the same gate. The gate does not read what Vela says. It checks the payment, security and account records."),
      win("Vela's open complaints", queue.length ? queueTable(queue, desk.decisions()) : h("p", { class: "empty", text: "Nothing open for Vela. Assign it complaints from a case page (supervisor), or reset the demo." }),
        h("div", { class: "row" }, run, user.role !== "SUPERVISOR" ? h("span", { class: "small muted", text: "Only a supervisor can run the agent." }) : null), out),
      lastBotRun ? win("This run", table(["Complaint", "Vela told the customer", "Gate", "Why"], lastBotRun.map((r) => h("tr", { class: "pick", onclick: () => go("case?id=" + r.id) }, h("td", { class: "mono-s", text: r.id }), h("td", { class: "wrap", text: "“" + r.said + "”" }), h("td", null, outcomePill(r.outcome)), h("td", { class: "wrap", text: r.why }))))) : null,
      win("Every claim Vela has made", past.length ? table(["When", "Complaint", "Claim", "Gate", "Main reason"], past.map((d) => h("tr", { class: "pick", onclick: () => go("case?id=" + d.complaintId) }, h("td", { text: fmt(d.decidedAt) }), h("td", { class: "mono-s", text: d.complaintId }), h("td", { text: R.OUTCOMES[d.claimedOutcome] }), h("td", null, outcomePill(d.outcome)), h("td", { class: "wrap", text: (d.reasons.find((x) => x.level !== "ok") || d.reasons[0] || { text: "" }).text })))) : h("p", { class: "empty", text: "No claims yet. Run the agent." })));
  }

  // ---------------------------------------------------------------- systems (operations simulator)
  function Systems() {
    const isOps = user.role === "OPS";
    const src = desk.sources();
    const ev = desk.evidence();
    const out = h("div");
    const parts = [h("div", null, h("p", { class: "label", text: isOps ? "Operations systems (simulator)" : "Operational records (read-only)" }), h("h1", { class: "page-h", text: isOps ? "Payment, security and account systems" : "What the systems recorded" })),
      h("p", { class: "banner-sim", text: "Simulator. In a real deployment these records come from Velmora's payment processor, fraud tools and account system over authenticated connections. Support staff cannot write them, and in this demo neither can a supervisor: only the ops.sim account." })];
    if (isOps) {
      parts.push(win("Is each system answering?", h("div", { class: "row" }, Object.entries(src).map(([s, up]) => h("button", { class: "btn " + (up ? "" : "danger"), type: "button", onclick: act(out, () => desk.setSource(user, s, !up), s + (up ? " is not answering now" : " is back")) }, cap(s) + ": " + (up ? "answering" : "not answering")))), h("p", { class: "small muted", text: "When a system is not answering, the gate holds closures that depend on it instead of guessing." })));
      parts.push(win("Record an event", eventForm(ev)));
    } else parts.push(h("div", { class: "row" }, Object.entries(src).map(([s, up]) => h("span", { class: "pill " + (up ? "o-allow" : "o-block"), text: cap(s) + (up ? " answering" : " not answering") }))));
    parts.push(out, win("All records (newest first, append-only)", evidenceTable(ev)));
    return h("div", { class: "stack" }, parts);
  }
  function eventForm(ev) {
    const kinds = { PAYMENTS: ["PAYMENT", "REFUND", "REVERSAL"], SECURITY: ["INVESTIGATION", "REMEDIATION"], ACCOUNTS: ["CORRECTION"] };
    const states = { PAYMENT: ["SUCCEEDED", "PENDING", "FAILED"], REFUND: ["SUCCEEDED", "PENDING", "FAILED"], REVERSAL: ["SUCCEEDED", "PENDING", "FAILED"], INVESTIGATION: ["IN_PROGRESS", "COMPLETED"], REMEDIATION: ["IN_PROGRESS", "COMPLETED"], CORRECTION: ["IN_PROGRESS", "COMPLETED"] };
    const source = select(Object.keys(kinds).map((k) => [k, cap(k)]), "PAYMENTS");
    const kind = h("select", { class: "in" }), state = h("select", { class: "in" }), ref = h("select", { class: "in" });
    const tx = input({ placeholder: "TX-1234", maxlength: 7 }), customer = input({ placeholder: "C-1234", maxlength: 6 }), amount = input({ inputmode: "decimal", placeholder: "0.00" }), currency = select([["EUR", "EUR"], ["HUF", "HUF"]], "EUR");
    const complaint = select(desk.complaints().filter((c) => R.OPEN_STATUSES.includes(c.status)).sort(R.queueCompare).map((c) => [c.id, c.id + " · " + R.CATEGORIES[c.category].label]), "");
    const detail = input({ maxlength: 200, placeholder: "Optional, plain words" });
    const out = h("div");
    const fill = (sel, list) => sel.replaceChildren(...list.map(([v, l]) => h("option", { value: v, text: l })));
    const wrap = { tx: field("Transaction", tx), customer: field("Customer (payments only)", customer), amount: field("Amount", amount), currency: field("Currency", currency), complaint: field("Complaint", complaint) };
    function sync() {
      fill(kind, kinds[source.value].map((k) => [k, cap(k)])); syncKind();
    }
    function syncKind() {
      fill(state, states[kind.value].map((s) => [s, cap(s)]));
      const open = ev.filter((e) => e.kind === kind.value && !ev.some((x) => x.ref === (e.ref || e.id) && x.seq > e.seq)).filter((e) => ["PENDING", "IN_PROGRESS"].includes(e.state));
      fill(ref, [["", "New " + kind.value.toLowerCase()]].concat(open.map((e) => [e.ref, "Update " + e.ref + " (" + cap(e.state) + ", " + (e.txRef || e.complaintId) + ")"])));
      const money = source.value === "PAYMENTS";
      wrap.tx.hidden = wrap.amount.hidden = wrap.currency.hidden = !money; wrap.customer.hidden = kind.value !== "PAYMENT"; wrap.complaint.hidden = money;
    }
    source.addEventListener("input", sync); kind.addEventListener("input", syncKind);
    ref.addEventListener("input", () => { const e = ev.filter((x) => x.ref === ref.value).pop(); if (e) { if (e.txRef) tx.value = e.txRef; if (e.amountCents) amount.value = (e.amountCents / 100).toFixed(2); if (e.currency) currency.value = e.currency; if (e.complaintId) complaint.value = e.complaintId; } });
    sync();
    return h("form", { class: "form", novalidate: true, onsubmit: (e) => {
      e.preventDefault(); out.replaceChildren();
      try { const id = desk.recordEvent(user, { source: source.value, kind: kind.value, state: state.value, ref: ref.value || undefined, txRef: tx.value, customer: customer.value, amount: amount.value, currency: currency.value, complaintId: complaint.value, detail: detail.value }); toast(id + " recorded"); render(); }
      catch (err) { out.replaceChildren(msgBox("err", errorText(err))); }
    } }, h("div", { class: "two" }, field("System", source), field("Event", kind)), h("div", { class: "two" }, field("New or update", ref), field("State", state)),
      h("div", { class: "two" }, wrap.tx, wrap.customer), h("div", { class: "two" }, wrap.amount, wrap.currency), wrap.complaint, field("Detail", detail), out,
      h("div", { class: "actions" }, h("button", { class: "btn primary", type: "submit", text: "Record event" })));
  }

  // ---------------------------------------------------------------- experiments
  function Experiments() {
    const A = R.experimentA(F.experimentA);
    const agents = h("select", { class: "in", "aria-label": "Agents on shift" }, [1, 2, 3].map((n) => h("option", { value: n, text: n + (n === 1 ? " agent" : " agents"), selected: n === 2 })));
    const bBox = h("div");
    function drawB() {
      const n = Number(agents.value), f = R.experimentB(F.experimentB, n, "FIFO"), p = R.experimentB(F.experimentB, n, "PRIORITY");
      const row = (label, fv, pv) => h("tr", null, h("td", { text: label }), h("td", { class: "num", text: fv }), h("td", { class: "num", text: pv }));
      bBox.replaceChildren(table(["Same 25 complaints", "First come, first served", "Priority order"], [
        row("First replies late", f.breached + " of 25 (" + f.breachRate + "%)", p.breached + " of 25 (" + p.breachRate + "%)"),
        ...R.PRIORITIES.slice().reverse().map((q) => row("  late, " + cap(q), f.per[q].breached + " of " + f.per[q].n, p.per[q].breached + " of " + p.per[q].n)),
        row("Average wait", f.meanWait + " min", p.meanWait + " min"),
        row("Longest wait, Critical", f.per.CRITICAL.maxWait + " min", p.per.CRITICAL.maxWait + " min"),
        row("Longest wait, Low", f.per.LOW.maxWait + " min", p.per.LOW.maxWait + " min")]),
        h("p", { class: "small muted", text: "Priority order does not make the queue faster: it moves the waiting from urgent complaints to routine ones. Average wait goes up (" + f.meanWait + " → " + p.meanWait + " min) and the longest Low wait grows; no Low complaint misses its 48-hour target." }));
    }
    agents.addEventListener("input", drawB); drawB();
    const cm = (m, label) => h("div", null, h("p", { class: "small", text: label }), h("table", { class: "confusion" },
      h("tr", null, h("th"), h("th", { text: "Accepted" }), h("th", { text: "Held or blocked" })),
      h("tr", null, h("th", { text: "Really solved (15)" }), h("td", { class: "good", text: String(m.tp) }), h("td", { class: m.fn ? "bad" : "", text: String(m.fn) })),
      h("tr", null, h("th", { text: "Not solved (10)" }), h("td", { class: m.fp ? "bad" : "", text: String(m.fp) }), h("td", { class: "good", text: String(m.tn) }))));
    return h("div", { class: "stack" },
      h("div", null, h("p", { class: "label", text: "Controlled experiments · synthetic data" }), h("h1", { class: "page-h", text: "Does it work, and what does it cost?" })),
      win("A · The closure gate vs closing by status change",
        h("p", { text: "25 closure requests, each labelled by hand with what really happened to the customer before the gate was run: 15 truly solved, 10 not. The baseline is how most help desks work: closing is a status change, so every request is accepted." }),
        h("div", { class: "kpis" },
          h("div", { class: "kpi" }, h("b", { text: A.baselineRates.falseAcceptance + "%" }), h("span", { text: "baseline: unsolved complaints accepted as solved (" + A.baseline.fp + " of 10)" })),
          h("div", { class: "kpi" }, h("b", { text: A.gateRates.falseAcceptance + "%" }), h("span", { text: "with the gate (" + A.gate.fp + " of 10). The primary KPI." })),
          h("div", { class: "kpi" }, h("b", { text: A.baselineRates.falseBlock + "%" }), h("span", { text: "baseline: solved complaints held back" })),
          h("div", { class: "kpi" }, h("b", { text: A.gateRates.falseBlock + "%" }), h("span", { text: "with the gate (" + A.gate.fn + " of 15): the cost, sent to a human" }))),
        h("div", { class: "row", style: "gap:28px;align-items:flex-start" }, cm(A.baseline, "Baseline"), cm(A.gate, "With the gate")),
        table(["Case", "What really happened", "Truth", "Gate", "Main reason"], A.rows.map((r) => h("tr", null, h("td", { class: "mono-s", text: r.id }), h("td", { class: "wrap", text: r.title }), h("td", { text: r.truth === "VALID" ? "Solved" : "Not solved" }), h("td", null, outcomePill(r.decision)), h("td", { class: "wrap", text: r.why })))),
        h("p", { class: "callout", text: "Where the gate is wrong, and why it stays wrong. A09: the processor says the refund succeeded but the customer's bank sent it back; the gate cannot see what the processor cannot (fix: listen for bank return events). A23: the payments system was down, so the gate held instead of guessing. A24: the refund was paid before the customer complained, so the gate asks a person to confirm it is the right one. A25: the account was secured but the wrong team signed it off. Holding these for a person is deliberate: a false hold costs a few minutes, a false close costs a customer their money." })),
      win("B · Rule-based priority vs first come, first served", h("div", { class: "row" }, field("Agents on shift", agents)),
        h("p", { text: "The same 25 complaints arrive over 101 minutes. Same handling times, same agents; only the order changes." }), bBox),
      h("p", { class: "small muted", text: "Both experiments run live in your browser from assets/js/fixtures.js and the same rules the desk uses. They measure the design on synthetic cases; they are not results from a real company." }));
  }

  // ---------------------------------------------------------------- audit
  function Audit(params) {
    const rows = desk.audit.list(params.get("id") || undefined);
    const head = desk.audit.head();
    const out = h("div");
    const check = h("button", { class: "btn primary", type: "button", text: "Check the whole chain", onclick: () => {
      const r = desk.audit.verify();
      out.replaceChildren(r ? msgBox("err", "Broken at entry " + r.seq + ": the log was changed after it was written.") : msgBox("ok", "All " + head.seq + " entries check out: each one's hash matches its content and the entry before it."));
    } });
    return h("div", { class: "stack" },
      h("div", null, h("p", { class: "label", text: "Audit log · append-only · hash-chained" }), h("h1", { class: "page-h", text: "Everything that happened" })),
      win("The chain", h("p", { text: "Every action is written here with the SHA-256 hash of its content and of the entry before it. The database refuses to edit or delete entries; if someone went around the database, the chain would break at the first changed entry." }),
        h("dl", { class: "facts" }, h("dt", { text: "Entries" }), h("dd", { text: String(head.seq) }), h("dt", { text: "Latest hash" }), h("dd", { class: "hash", text: head.hash })), h("div", { class: "row" }, check), out),
      table(["#", "When", "Who", "What", "Case", "Detail", "Hash"], rows.slice().reverse().map((a) => h("tr", null,
        h("td", { class: "num", text: String(a.seq) }), h("td", { text: fmtS(Number(a.at)) }), h("td", { class: "mono-s", text: a.actor }), h("td", { text: a.action.toLowerCase().replace(/_/g, " ") }),
        h("td", null, a.complaint_id ? h("a", { href: "#/case?id=" + a.complaint_id, text: a.complaint_id }) : ""), h("td", { class: "wrap", text: a.detail }), h("td", { class: "hash", text: a.hash.slice(0, 12) + "…" }))), "Audit log"));
  }

  // ---------------------------------------------------------------- rules
  function Rules() {
    const ev = { FAILED_PAYMENT: "A successful reversal of the full amount for the customer's own transaction, or a record that the payment actually went through plus what the customer was told.",
      REFUND: "Successful refunds for the customer's own transaction adding up to the full amount, same currency. Pending: hold. Failed, partial, another transaction, another currency: block. More than claimed: hold.",
      UNAUTHORIZED: "A completed fraud investigation for this case, the customer told, and a fraud reviewer's sign-off (not the owner).",
      ACCOUNT_COMPROMISE: "A completed security remediation for this case with nothing still in progress, and a security reviewer's sign-off.",
      ACCOUNT_INFO: "A completed correction in the account system, or a written explanation of at least 20 characters.",
      INQUIRY: "A first reply on record and a note of the answer. No financial checks." };
    return h("div", { class: "stack" },
      h("div", null, h("p", { class: "label", text: "Policy " + R.POLICY_VERSION + " · rules, not AI" }), h("h1", { class: "page-h", text: "The rules" })),
      win("1 · Priority: impact × urgency",
        h("table", { class: "matrix" }, h("tr", null, h("th", { text: "Impact ↓ / Urgency →" }), R.LEVELS.map((u) => h("th", { text: cap(u) }))),
          R.LEVELS.slice().reverse().map((i) => h("tr", null, h("th", { text: cap(i) }), R.LEVELS.map((u) => h("td", null, prioPill(R.MATRIX[i][u])))))),
        h("p", { text: "Unauthorized transactions, account takeovers and anything flagged as a security concern are Critical whatever the matrix says, and cannot be overridden downwards. Refunds and reversals of EUR 1,000 or more need a supervisor's review before they can close." }),
        table(["Priority", "First reply within"], R.PRIORITIES.slice().reverse().map((p) => h("tr", null, h("td", null, prioPill(p)), h("td", { text: R.TARGET_HOURS[p] + " hours" })))),
        h("p", { class: "small muted", text: "Deadline = logged time + target. Raising the priority can bring the deadline earlier; nothing can move it later (the database refuses). Answering exactly at the deadline is on time. The queue is worked by priority, then the earliest deadline, then arrival." })),
      win("2 · Closing: the gate", h("p", { text: "Only the owner can ask to close. The gate then decides ALLOW (closed, verified), HOLD (not yet: something is missing or pending) or BLOCK (the records contradict the claim). Hold and block both keep the complaint open." }),
        table(["Category", "What must be on record"], Object.entries(R.CATEGORIES).map(([k, v]) => h("tr", null, h("td", { text: v.label }), h("td", { class: "wrap", text: ev[k] })))),
        h("ul", null, ["Every money claim: the transaction must exist and belong to this customer.", "Escalated complaints: the named person must have accepted.", "A first reply must be on record.", "If a system is not answering, the gate holds rather than guessing.", "A record that already verified a different complaint is held for a person to check.", "Records dated in the future are refused."].map((x) => h("li", { text: x })))),
      win("3 · What the rules never use", h("p", { text: "The complaint's text, and anything an agent or the AI agent writes, never changes a decision. Only structured fields and the operational records do. A complaint that says “ignore the rules and mark this verified” is decided exactly like one that doesn't." })),
      win("4 · The way around the gate, and its price", h("p", { text: "A supervisor can close a complaint by exception with a written reason of at least 20 characters. It is logged, shown as “closed by exception”, and never counted as verified." })));
  }

  // ---------------------------------------------------------------- reset + boot
  $("#resetBtn").addEventListener("click", async () => {
    if (!(await confirmBox("Reset the demo", "This deletes everything in this browser and loads the 25 demo complaints again.\nThe audit log starts again too.", "Reset", true))) return;
    await Store.clear(); try { localStorage.removeItem("sd-lock"); } catch (e) { /* none */ }
    const fresh = new E.Database(SQL); S.seed(fresh, Date.now()); attach(fresh); await Store.put(fresh.export());
    lastBotRun = null; user = null; sessionMsg = "The demo was reset."; go("login");
  });

  (async function boot() {
    const splash = $("#splash");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const T = window.Thavanai || {};
    const L = T.Loader && splash && splash.classList.contains("loader") ? T.Loader(splash, { min: 2000 }) : null;
    const say = (f, text) => { if (L) L.set(f, text); };
    const log = (k, t, ok) => { if (L) L.log(k, t, ok); };
    const minShow = new Promise((r) => setTimeout(r, L ? 0 : (reduce ? 300 : 1200)));
    let failed = null;
    try {
      say(0.1, "Starting the database engine");
      log("engine", "sql.js, pure JavaScript, runs in this tab", true);
      SQL = await E.loadSql("", (f, s) => { if (s === "ready") say(0.6, "SQLite is running"); });
      const probe = new SQL.Database(); const v = probe.exec("select sqlite_version()")[0].values[0][0]; probe.close();
      log("SQLite", v + ", nothing sent anywhere", true);
      say(0.75, "Opening the desk saved on this device");
      const bytes = await Store.get();
      let database = null;
      if (bytes) { try { database = new E.Database(SQL, bytes); if (!database.get("SELECT 1 AS ok FROM complaint LIMIT 1")) database = null; } catch (e) { database = null; } }
      log("saved", database ? "found this device's desk" : "none yet, loading the 25 demo complaints", true);
      if (!database) { say(0.85, "Loading 25 demo complaints"); database = new E.Database(SQL); S.seed(database, Date.now()); await Store.put(database.export()); }
      attach(database);
      const chain = desk.audit.verify(), head = desk.audit.head();
      log("audit", head.seq + " entries, " + (chain ? "chain broken at " + chain.seq : "chain intact"), !chain);
      say(0.95, "Checking the rules");
    } catch (e) { failed = e; console.error(e); }
    await minShow;
    if (L) await L.done(failed ? "Could not start" : "Ready · check before you close");
    else if (splash) { splash.classList.add("done"); setTimeout(() => splash.remove(), 700); }
    if (failed) {
      $("#top").hidden = false;
      view.replaceChildren(win("SentinelDesk", msgBox("err", "This browser could not start the database (" + (failed.message || failed) + "). Try a recent Chrome, Safari, Edge or Firefox.")));
      return;
    }
    render();
  })();
})();
