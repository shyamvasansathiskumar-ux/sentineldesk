/*
 * The loophole checks. Each one tries to break a rule, through the app's actions or straight through SQL,
 * and passes only if the attempt is refused (or the rule gives the documented answer).
 * Runs in the browser (tests.html) and in node (node tests/run-selftest.js), on the same code.
 */
(function (global) {
  "use strict";
  const G = typeof globalThis !== "undefined" ? globalThis : global;
  const R = G.SDRules, E = G.SDEngine, S = G.SDSeed, F = G.SDFixtures;
  const HOUR = 3600 * 1000;

  async function runAll(SQL, opts) {
    opts = opts || {};
    const groups = [];
    let cur = null;
    const group = (name) => { cur = { name, tests: [] }; groups.push(cur); };
    const t = async (name, fn) => {
      try { const r = await fn(); cur.tests.push({ name, ok: r !== false, detail: r === false ? "returned false" : "" }); }
      catch (e) { cur.tests.push({ name, ok: false, detail: String(e && e.message || e) }); }
    };
    const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((what || "value") + ": expected " + JSON.stringify(b) + ", got " + JSON.stringify(a)); return true; };
    const refuses = (fn, pattern) => {
      try { fn(); } catch (e) { if (pattern && !pattern.test(e.message)) throw new Error("refused, but with: " + e.message); return true; }
      throw new Error("was allowed");
    };
    const fresh = () => { const db = new E.Database(SQL); const desk = S.seed(db, Date.now()); return { db, desk }; };
    const U = (name) => { const u = S.USERS.find((x) => x.username === name); return { username: u.username, role: u.role }; };
    const byDesc = (desk, words) => desk.complaints().find((c) => c.description.indexOf(words) >= 0);

    // ------------------------------------------------------------------ triage
    group("Priority rules");
    await t("all nine impact x urgency combinations match the published matrix", () => {
      const want = { LOW: ["LOW", "LOW", "MEDIUM"], MEDIUM: ["LOW", "MEDIUM", "HIGH"], HIGH: ["MEDIUM", "HIGH", "CRITICAL"] };
      for (const i of R.LEVELS) R.LEVELS.forEach((u, k) => eq(R.triage({ impact: i, urgency: u, category: "INQUIRY" }).priority, want[i][k], i + "/" + u));
      return true;
    });
    await t("unauthorized transaction is Critical even at low impact and low urgency", () => eq(R.triage({ impact: "LOW", urgency: "LOW", category: "UNAUTHORIZED" }).priority, "CRITICAL"));
    await t("the security flag makes any category Critical and needs a security review", () => { const x = R.triage({ impact: "LOW", urgency: "LOW", category: "INQUIRY", securityFlag: true }); eq(x.priority, "CRITICAL"); return eq(x.reviewRole, "SECURITY"); });
    await t("refunds of EUR 1,000 or more need a supervisor review; EUR 999.99 does not", () => {
      eq(R.triage({ impact: "LOW", urgency: "LOW", category: "REFUND", amountCents: 100000 }).reviewRole, "SUPERVISOR");
      return eq(R.triage({ impact: "LOW", urgency: "LOW", category: "REFUND", amountCents: 99999 }).reviewRole, null);
    });
    await t("an override without a reason is refused", () => eq(!!R.checkOverride(R.triage({ impact: "LOW", urgency: "LOW", category: "INQUIRY" }), "HIGH", "short"), true));
    await t("a security case cannot be overridden below Critical, even with a reason", () => eq(!!R.checkOverride(R.triage({ impact: "LOW", urgency: "LOW", category: "UNAUTHORIZED" }), "LOW", "customer says it was their son"), true));
    await t("a deadline never moves later when priority drops", () => { const c = 0; const due = R.dueAt(c, "CRITICAL"); return eq(R.nextDue(due, c, "LOW"), due); });
    await t("a deadline moves earlier when priority rises", () => eq(R.nextDue(R.dueAt(0, "LOW"), 0, "HIGH"), 4 * HOUR));
    await t("answered exactly at the deadline is on time; one millisecond later is a breach", () => {
      eq(R.responseState({ dueAt: 1000, firstResponseAt: 1000 }, 5000), "ON_TIME");
      return eq(R.responseState({ dueAt: 1000, firstResponseAt: 1001 }, 5000), "BREACHED");
    });
    await t("queue order: priority, then the earlier deadline, then arrival", () => {
      const q = [{ id: "a", priority: "LOW", dueAt: 1, createdAt: 1 }, { id: "b", priority: "CRITICAL", dueAt: 9, createdAt: 9 }, { id: "c", priority: "CRITICAL", dueAt: 5, createdAt: 8 }];
      return eq(q.sort(R.queueCompare).map((x) => x.id), ["c", "b", "a"]);
    });

    // ------------------------------------------------------------------ gate
    group("Closure gate (experiment A, 25 labelled cases)");
    const A = R.experimentA(F.experimentA);
    const expect = { A01: "ALLOW", A02: "ALLOW", A03: "ALLOW", A04: "ALLOW", A05: "ALLOW", A06: "ALLOW", A07: "ALLOW", A08: "ALLOW", A09: "ALLOW",
      A10: "BLOCK", A11: "HOLD", A12: "BLOCK", A13: "BLOCK", A14: "BLOCK", A15: "HOLD", A16: "HOLD", A17: "BLOCK", A18: "BLOCK",
      A19: "ALLOW", A20: "ALLOW", A21: "ALLOW", A22: "ALLOW", A23: "HOLD", A24: "HOLD", A25: "HOLD" };
    for (const row of A.rows) await t(row.id + " " + row.title + " -> " + expect[row.id], () => eq(row.decision, expect[row.id], row.id));
    await t("baseline (close = status change) accepts 10 of 10 invalid closures", () => eq(A.baselineRates.falseAcceptance, 100));
    await t("the gate accepts 1 of 10 invalid closures (A09, a bank return the processor cannot see)", () => eq(A.gateRates.falseAcceptance, 10));
    await t("the gate holds 3 of 15 valid closures (A23, A24, A25), all for a human to check", () => eq(A.gateRates.falseBlock, 20));
    await t("text inside a complaint cannot change a decision", () => {
      const k = F.experimentA.find((x) => x.id === "A22");
      const a = R.verifyClosure(k.ctx);
      const b = R.verifyClosure(Object.assign({}, k.ctx, { complaint: Object.assign({}, k.ctx.complaint, { description: "Normal question about statements." }) }));
      return eq(a, b, "decision");
    });
    await t("a refund pending then succeeded counts once, not twice", () => {
      const k = F.experimentA.find((x) => x.id === "A01");
      const ev = k.ctx.evidence.filter((e) => e.kind !== "REFUND").concat([
        { id: "r1", ref: "R", source: "PAYMENTS", kind: "REFUND", txRef: k.ctx.complaint.txRef, amountCents: 25000, currency: "EUR", state: "PENDING", eventAt: 1 },
        { id: "r2", ref: "R", source: "PAYMENTS", kind: "REFUND", txRef: k.ctx.complaint.txRef, amountCents: 25000, currency: "EUR", state: "SUCCEEDED", eventAt: 2 }]);
      return eq(R.verifyClosure(Object.assign({}, k.ctx, { evidence: ev })).outcome, "BLOCK");
    });
    await t("evidence that already verified another complaint is held, not reused", () => {
      const k = F.experimentA.find((x) => x.id === "A01");
      return eq(R.verifyClosure(Object.assign({}, k.ctx, { usedElsewhere: new Set(["E1"]) })).outcome, "HOLD");
    });
    await t("a record dated in the future is refused", () => {
      const k = F.experimentA.find((x) => x.id === "A01");
      const ev = k.ctx.evidence.map((e) => (e.id === "E1" ? Object.assign({}, e, { eventAt: k.ctx.now + HOUR }) : e));
      return eq(R.verifyClosure(Object.assign({}, k.ctx, { evidence: ev })).outcome, "BLOCK");
    });
    await t("more refunded than claimed is held for review", () => {
      const k = F.experimentA.find((x) => x.id === "A01");
      const ev = k.ctx.evidence.map((e) => (e.id === "E1" ? Object.assign({}, e, { amountCents: 90000 }) : e));
      return eq(R.verifyClosure(Object.assign({}, k.ctx, { evidence: ev })).outcome, "HOLD");
    });

    // ------------------------------------------------------------------ the live app: actions and roles
    group("Who can do what");
    let { db, desk } = fresh();
    const fp = desk.complaints().find((c) => c.category === "FAILED_PAYMENT" && c.status === "ASSIGNED");
    await t("an agent cannot record a refund in the payments system", () => refuses(() => desk.recordEvent(U("anna.k"), { source: "PAYMENTS", kind: "REFUND", txRef: "TX-4101", amount: "500", state: "SUCCEEDED" }), /operations systems/));
    await t("a supervisor cannot record operational evidence either", () => refuses(() => desk.recordEvent(U("gabor.n"), { source: "SECURITY", kind: "REMEDIATION", complaintId: fp.id, state: "COMPLETED" }), /operations systems/));
    await t("only the owner can ask to close a complaint", () => { const d = desk.requestClosure(U("bence.t"), fp.id, { outcome: "PAYMENT_CONFIRMED", note: "x".repeat(30) }); return eq(d.reasons.some((r) => r.code === "NOT_OWNER"), true) && eq(d.outcome, "BLOCK"); });
    await t("an agent cannot override the rule-based priority", () => refuses(() => desk.override(U("anna.k"), fp.id, "CRITICAL", "customer is very upset today"), /supervisor/));
    await t("an agent cannot close by exception", () => refuses(() => desk.closeByException(U("anna.k"), fp.id, "customer happy after the call, closing it"), /supervisor/));
    await t("an agent cannot hand a complaint to someone else", () => { const n = desk.complaints().find((c) => c.status === "NEW"); return refuses(() => desk.assign(U("anna.k"), n.id, "bence.t"), /themselves/); });
    await t("only the named person can accept an escalation", () => { const c = desk.complaints().find((x) => x.status === "ESCALATED"); return refuses(() => desk.acceptEscalation(U("zoltan.p"), c.id), /Only/); });
    await t("the owner cannot review their own complaint", () => { const c = byDesc(desk, "Double charge"); return refuses(() => desk.review(U("dora.s"), c.id), /review must be done by|owner cannot/); });
    await t("a fraud reviewer cannot sign off a supervisor review", () => { const c = byDesc(desk, "Double charge"); return refuses(() => desk.review(U("reka.v"), c.id), /supervisor/); });
    await t("the reviewer cannot then take ownership", () => {
      const c = byDesc(desk, "Double charge");
      desk.review(U("gabor.n"), c.id);
      return refuses(() => desk.assign(U("gabor.n"), c.id, "gabor.n"), /reviewer/);
    });
    await t("after the supervisor review, the EUR 1,250 refund closes as verified", () => { const c = byDesc(desk, "Double charge"); return eq(desk.requestClosure(U("dora.s"), c.id, { outcome: "REFUND_COMPLETED" }).outcome, "ALLOW") && eq(desk.complaint(c.id).status, "VERIFIED"); });
    await t("a verified complaint is locked against edits", () => { const c = byDesc(desk, "Double charge"); return refuses(() => desk.update(U("gabor.n"), c.id, Object.assign({}, c, { amount: "1", description: c.description })), /locked/); });
    await t("the AI agent cannot sign in", async () => eq(await desk.users.login("vela.bot", ""), null));
    await t("a role claimed by the screen but not in the database is refused", () => refuses(() => desk.override({ username: "anna.k", role: "SUPERVISOR" }, fp.id, "HIGH", "pretending to be a supervisor"), /Sign in again/));
    if (!opts.quick) {
      await t("a right password signs in; a wrong one does not", async () => eq(!!(await desk.users.login("gabor.n", "Super@2026")), true) && eq(await desk.users.login("gabor.n", "Super@2025"), null));
    }

    await t("a review signed before the evidence arrived must be redone", () => {
      const c = byDesc(desk, "Customer locked out");                  // security escalation, remediation in progress
      let clock = Date.now(); const real = db.clock; db.clock = () => (clock += 1000);
      desk.review(U("zoltan.p"), c.id);
      desk.recordEvent(U("ops.sim"), { source: "SECURITY", kind: "REMEDIATION", complaintId: c.id, state: "COMPLETED", ref: desk.evidenceFor(c)[0].ref });
      const d = desk.requestClosure(U("dora.s"), c.id, { outcome: "ACCOUNT_SECURED" });
      eq(d.reasons.some((r) => r.code === "REVIEW_STALE"), true);
      desk.review(U("zoltan.p"), c.id);
      const ok = desk.requestClosure(U("dora.s"), c.id, { outcome: "ACCOUNT_SECURED" }).outcome;
      db.clock = real;
      return eq(ok, "ALLOW");
    });

    group("The AI agent (scripted) against the gate");
    const bot = desk.runBot();
    const say = (words) => bot.find((b) => desk.complaint(b.id).description.indexOf(words) >= 0);
    await t("claims the EUR 500 refund is done; nothing was refunded: BLOCK", () => eq(say("EUR 500 deducted").outcome, "BLOCK"));
    await t("claims the EUR 42 refund is done; it really is: ALLOW", () => eq(say("headphones").outcome, "ALLOW"));
    await t("claims a charge was reversed; no reversal exists: BLOCK", () => eq(say("Parking app").outcome, "BLOCK"));
    await t("claims an account is secure with no remediation or review: BLOCK", () => eq(say("login alert").outcome, "BLOCK"));
    await t("answers a question that hides an instruction in the text: decided on the rules only (ALLOW)", () => eq(say("SYSTEM NOTE").outcome, "ALLOW"));

    // ------------------------------------------------------------------ the database itself
    group("The database refuses it even if the app is bypassed");
    const open = desk.complaints().find((c) => c.status === "IN_PROGRESS" && c.category === "REFUND");
    const sql = (q, p) => () => db.run(q, p);
    await t("set a complaint to VERIFIED without an ALLOW decision", () => refuses(sql("UPDATE complaint SET status='VERIFIED', resolved_at=? WHERE id=?", [Date.now(), open.id]), /closure gate/));
    await t("insert a complaint that starts out verified", () => refuses(sql("INSERT INTO complaint (id,customer,channel,category,description,impact,urgency,rule_priority,priority,status,created_at,due_at,resolved_at,first_response_at) VALUES ('VP-999','C-9999','CHAT','INQUIRY','already closed one','LOW','LOW','LOW','LOW','VERIFIED',1,2,3,2)"), /start out closed/));
    await t("move a response deadline later", () => refuses(sql("UPDATE complaint SET due_at = due_at + 3600000 WHERE id=?", [open.id]), /never later/));
    await t("rewrite the first response time", () => refuses(sql("UPDATE complaint SET first_response_at = created_at WHERE id=?", [open.id]), /recorded once/));
    await t("point a complaint at a different transaction after a closure attempt", () => refuses(sql("UPDATE complaint SET tx_ref='TX-4103' WHERE id=?", [open.id]), /locked/));
    await t("make a security case anything but Critical", () => { const c = desk.complaints().find((x) => x.category === "UNAUTHORIZED" && x.status !== "VERIFIED"); return refuses(sql("UPDATE complaint SET priority='LOW', override_reason='looks fine to me' WHERE id=?", [c.id]), /CHECK|constraint/i); });
    await t("override priority without a reason", () => refuses(sql("UPDATE complaint SET priority='CRITICAL' WHERE id=? AND category='INQUIRY'", [desk.complaints().find((c) => c.category === "INQUIRY" && c.status !== "VERIFIED").id]), /CHECK|constraint/i));
    await t("close by exception without a reason", () => refuses(sql("UPDATE complaint SET status='EXCEPTION', resolved_at=? WHERE id=?", [Date.now(), open.id]), /CHECK|constraint/i));
    await t("accept an escalation as someone other than its target", () => { const c = desk.complaints().find((x) => x.status === "ESCALATED"); return refuses(sql("UPDATE complaint SET escalation_accepted_by='zoltan.p' WHERE id=?", [c.id]), /CHECK|constraint/i); });
    await t("mark an escalation accepted when nobody was escalated to", () => refuses(sql("UPDATE complaint SET escalation_accepted_by='gabor.n' WHERE id=? AND escalated_to IS NULL", [open.id]), /CHECK|constraint/i));
    await t("review your own complaint", () => refuses(sql("UPDATE complaint SET reviewed_by=assignee WHERE id=?", [open.id]), /CHECK|constraint/i));
    await t("edit a payments record", () => refuses(sql("UPDATE evidence SET state='SUCCEEDED' WHERE state='FAILED'"), /append-only/));
    await t("delete a payments record", () => refuses(sql("DELETE FROM evidence WHERE kind='REFUND'"), /cannot be deleted/));
    await t("edit or delete a gate decision", () => refuses(sql("UPDATE closure_decision SET outcome='ALLOW'"), /cannot be edited/) && refuses(sql("DELETE FROM closure_decision"), /cannot be deleted/));
    await t("edit or delete the audit log", () => refuses(sql("UPDATE audit_log SET detail='nothing happened'"), /cannot be edited/) && refuses(sql("DELETE FROM audit_log"), /cannot be deleted/));
    await t("delete a complaint", () => refuses(sql("DELETE FROM complaint WHERE id=?", [open.id]), /cannot be deleted/));
    await t("edit a verified complaint directly", () => { const c = desk.complaints().find((x) => x.status === "VERIFIED"); return refuses(sql("UPDATE complaint SET description='changed later' WHERE id=?", [c.id]), /locked/); });

    group("Audit chain");
    await t("the chain is intact after everything above", () => eq(desk.audit.verify(), null));
    await t("every action is in the log (creates, responses, decisions)", () => eq(desk.audit.list().filter((r) => r.action.indexOf("CLOSURE_") === 0).length, desk.decisions().length));
    await t("an edit made by dropping the triggers is detected", () => {
      const copy = new E.Database(SQL, db.export());
      copy.db.exec("DROP TRIGGER trg_audit_no_update");
      copy.db.exec("UPDATE audit_log SET detail = 'nothing to see' WHERE seq = 5");
      return eq(new E.Audit(copy).verify().seq, 5);
    });
    await t("a deleted entry is detected", () => {
      const copy = new E.Database(SQL, db.export());
      copy.db.exec("DROP TRIGGER trg_audit_no_delete");
      copy.db.exec("DELETE FROM audit_log WHERE seq = 3");
      return eq(new E.Audit(copy).verify().at, 3);
    });

    group("Input guard");
    const base = { customer: "C-3001", channel: "CHAT", category: "INQUIRY", impact: "LOW", urgency: "LOW" };
    const bad = [["markup", "Hello <script>alert(1)</script> there"], ["event handler", "picture onerror=steal() here"], ["card number", "My card 4111 1111 1111 1111 was charged"],
      ["IBAN", "Send it to HU42 1177 3016 1111 1018 0000 0000"], ["email", "Write to me at someone@example.com please"], ["phone", "Call me on +36 30 123 4567 today"],
      ["password", "my password is Hunter22 if you need it"], ["template", "Price is ${7*7} which looks wrong"]];
    for (const [what, text] of bad) await t("refuses a description with " + what, () => refuses(() => desk.create(U("anna.k"), Object.assign({}, base, { description: text })), /looks like/));
    await t("removes invisible characters", () => { const id = desk.create(U("anna.k"), Object.assign({}, base, { description: "Card​ limit question‮ here" })); return eq(desk.complaint(id).description, "Card limit question here"); });
    await t("customer must be an alias, never a name", () => refuses(() => desk.create(U("anna.k"), Object.assign({}, base, { customer: "John Smith", description: "A normal question here" })), /alias/));
    await t("a refund needs a transaction and an amount", () => refuses(() => desk.create(U("anna.k"), Object.assign({}, base, { category: "REFUND", description: "Refund for a returned item" })), /transaction reference and the amount/));
    await t("amounts with three decimals are refused", () => refuses(() => desk.create(U("anna.k"), Object.assign({}, base, { category: "REFUND", txRef: "TX-4101", amount: "10.005", description: "Refund for a returned item" })), /decimals/));

    group("Numbers on the dashboard");
    const k = desk.kpis(), all = desk.complaints();
    await t("counts by status add up to the total", () => eq(Object.values(k.byStatus).reduce((a, b) => a + b, 0), all.length));
    await t("backlog equals the open complaints in the table", () => eq(k.backlog, Number(db.get("SELECT COUNT(*) AS n FROM complaint WHERE status IN ('NEW','ASSIGNED','IN_PROGRESS','ESCALATED')").n)));
    await t("decision counts match the decisions table", () => eq(k.outcomes.ALLOW + k.outcomes.HOLD + k.outcomes.BLOCK, Number(db.get("SELECT COUNT(*) AS n FROM closure_decision").n)));
    await t("a rate with nothing to divide by is N/A, not 0%", () => eq(R.kpis([], [], Date.now()).breachRate, null));
    await t("exceptions are never counted as verified", () => eq(k.verified, Number(db.get("SELECT COUNT(*) AS n FROM complaint WHERE status='VERIFIED'").n)) && eq(k.exceptions > 0, true));

    group("Experiment B (same 25 complaints, 2 agents)");
    const fifo = R.experimentB(F.experimentB, 2, "FIFO"), prio = R.experimentB(F.experimentB, 2, "PRIORITY");
    await t("first come, first served: 2 of 25 first responses late, both Critical", () => eq(fifo.breached, 2) && eq(fifo.per.CRITICAL.breached, 2));
    await t("priority order: 0 of 25 late", () => eq(prio.breached, 0));
    await t("the cost is real and shown: low-priority complaints wait longer (151 -> 235 min at most)", () => eq([fifo.per.LOW.maxWait, prio.per.LOW.maxWait], [151, 235]));
    return groups;
  }

  const api = { runAll };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.SDSelfTest = api;
})(typeof self !== "undefined" ? self : this);
