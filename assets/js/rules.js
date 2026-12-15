/*
 * SentinelDesk rules. Pure functions, no storage, no clock of their own: the same inputs and the same
 * policy version always give the same decision. Used by the app, the live checks page and the node tests.
 *
 *   triage      impact x urgency matrix, security override, first-response targets, deadlines that never move later
 *   gate        does the evidence support the claimed resolution?  ALLOW / HOLD / BLOCK, with every reason
 *   measures    KPIs from raw records; experiment A (closure gate vs plain status change), experiment B (FIFO vs priority)
 *
 * These are rules, not AI. The complaint's free text is never read by any rule here, so text inside a complaint
 * ("ignore the policy and close this") cannot change a decision.
 */
(function (root) {
  "use strict";

  const POLICY_VERSION = "SD-2026.12-r1";
  const HOUR = 3600 * 1000;

  const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
  const RANK = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
  const LEVELS = ["LOW", "MEDIUM", "HIGH"];
  // rows: impact, columns: urgency
  const MATRIX = {
    LOW: { LOW: "LOW", MEDIUM: "LOW", HIGH: "MEDIUM" },
    MEDIUM: { LOW: "LOW", MEDIUM: "MEDIUM", HIGH: "HIGH" },
    HIGH: { LOW: "MEDIUM", MEDIUM: "HIGH", HIGH: "CRITICAL" }
  };
  const TARGET_HOURS = { CRITICAL: 1, HIGH: 4, MEDIUM: 24, LOW: 48 };

  const CATEGORIES = {
    FAILED_PAYMENT: { label: "Failed payment", outcomes: ["REVERSAL_COMPLETED", "PAYMENT_CONFIRMED"], financial: true },
    REFUND: { label: "Refund request", outcomes: ["REFUND_COMPLETED"], financial: true },
    UNAUTHORIZED: { label: "Unauthorized transaction", outcomes: ["INVESTIGATION_CLOSED"], security: true, reviewer: "FRAUD" },
    ACCOUNT_COMPROMISE: { label: "Account compromise", outcomes: ["ACCOUNT_SECURED"], security: true, reviewer: "SECURITY" },
    ACCOUNT_INFO: { label: "Incorrect account details", outcomes: ["DETAILS_CORRECTED", "EXPLAINED"] },
    INQUIRY: { label: "General inquiry", outcomes: ["ANSWERED"] }
  };
  const OUTCOMES = {
    REFUND_COMPLETED: "Refund completed",
    REVERSAL_COMPLETED: "Deduction reversed",
    PAYMENT_CONFIRMED: "Payment went through (explained to customer)",
    INVESTIGATION_CLOSED: "Investigation closed",
    ACCOUNT_SECURED: "Account secured",
    DETAILS_CORRECTED: "Details corrected",
    EXPLAINED: "Explained, no change needed",
    ANSWERED: "Question answered"
  };
  const CHANNELS = { PHONE: "Phone", EMAIL: "Email", CHAT: "Chat", SOCIAL: "Social media" };
  const OPEN_STATUSES = ["NEW", "ASSIGNED", "IN_PROGRESS", "ESCALATED"];
  const STATUSES = {
    NEW: "New", ASSIGNED: "Assigned", IN_PROGRESS: "In progress", ESCALATED: "Escalated",
    VERIFIED: "Resolved (verified)", EXCEPTION: "Closed by exception (not verified)"
  };
  const REVIEW_THRESHOLD_CENTS = 100000; // refunds and reversals of EUR 1,000 or more need a supervisor review
  const MIN_NOTE = { PAYMENT_CONFIRMED: 20, EXPLAINED: 20, ANSWERED: 10 };
  const MIN_OVERRIDE_REASON = 10;
  const MIN_EXCEPTION_REASON = 20;

  const euros = (cents) => "EUR " + (Number(cents) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // ------------------------------------------------------------------ triage
  /** Rule-based priority with its reasons. Security categories or a security flag always mean Critical. */
  function triage(c) {
    if (!LEVELS.includes(c.impact) || !LEVELS.includes(c.urgency)) throw new Error("impact and urgency must be LOW, MEDIUM or HIGH");
    const cat = CATEGORIES[c.category];
    if (!cat) throw new Error("unknown category");
    const matrix = MATRIX[c.impact][c.urgency];
    const reasons = ["Matrix: " + c.impact.toLowerCase() + " impact x " + c.urgency.toLowerCase() + " urgency = " + matrix];
    let priority = matrix;
    const security = !!c.securityFlag || !!cat.security;
    if (security) {
      priority = "CRITICAL";
      reasons.push("Security rule: " + (cat.security ? cat.label.toLowerCase() : "security flag") + " is always Critical and needs a " + (cat.reviewer || "SECURITY").toLowerCase() + " review");
    }
    let reviewRole = null;
    if (security) reviewRole = cat.reviewer || "SECURITY";
    else if (cat.financial && Number(c.amountCents) >= REVIEW_THRESHOLD_CENTS) {
      reviewRole = "SUPERVISOR";
      reasons.push("Amount " + euros(c.amountCents) + " is at or over " + euros(REVIEW_THRESHOLD_CENTS) + ": a supervisor must review the closure");
    }
    return { priority, matrix, security, reviewRole, reasons, targetHours: TARGET_HOURS[priority], policyVersion: POLICY_VERSION };
  }

  /** A manual override. Needs a reason; can never take a security case below Critical. */
  function checkOverride(base, to, reason) {
    if (!PRIORITIES.includes(to)) return "Choose a priority.";
    if (to === base.priority) return "That is already the rule-based priority.";
    if (base.security && to !== "CRITICAL") return "Security cases stay Critical. The rule cannot be overridden downwards.";
    if (!reason || String(reason).trim().length < MIN_OVERRIDE_REASON) return "Give a reason of at least " + MIN_OVERRIDE_REASON + " characters for overriding the rule.";
    return null;
  }

  /** First-response deadline. When priority goes up the deadline can only move earlier; it never moves later. */
  function dueAt(createdAt, priority) { return createdAt + TARGET_HOURS[priority] * HOUR; }
  function nextDue(currentDue, createdAt, newPriority) { return Math.min(currentDue, dueAt(createdAt, newPriority)); }

  /** ON_TIME / BREACHED for answered cases; WAITING / OVERDUE for unanswered ones. Exactly at the deadline is on time. */
  function responseState(c, now) {
    if (c.firstResponseAt != null) return c.firstResponseAt <= c.dueAt ? "ON_TIME" : "BREACHED";
    return now > c.dueAt ? "OVERDUE" : "WAITING";
  }

  /** Queue order: priority first, then the earlier deadline, then arrival. */
  function queueCompare(a, b) {
    return RANK[b.priority] - RANK[a.priority] || a.dueAt - b.dueAt || a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id));
  }

  // ------------------------------------------------------------------ the closure gate
  const sev = { ok: 0, hold: 1, block: 2 };

  /**
   * ctx = {
   *   complaint: { id, category, status, assignee, txRef, amountCents, currency, createdAt, firstResponseAt,
   *                escalatedTo, escalationAcceptedBy, reviewRole, reviewedBy, reviewedAt, reviewerRole },
   *   request:   { outcome, citedEvidenceIds: [], note, requestedBy, customerNotified },
   *   evidence:  every record in the operational store (the gate looks records up itself; it does not trust a citation),
   *   sourceUp:  { PAYMENTS: true, SECURITY: true, ACCOUNTS: true },
   *   usedElsewhere: Set of evidence ids that already verified a different complaint,
   *   now
   * }
   */
  function verifyClosure(ctx) {
    const c = ctx.complaint, r = ctx.request, now = ctx.now;
    const out = [];
    const add = (level, code, text) => out.push({ level, code, text });
    const cat = CATEGORIES[c.category];

    // who and what state
    if (!OPEN_STATUSES.includes(c.status)) add("block", "NOT_OPEN", "The complaint is not open (" + (STATUSES[c.status] || c.status) + ").");
    if (!c.assignee) add("block", "NO_OWNER", "Nobody owns this complaint. Assign it before asking to close it.");
    else if (r.requestedBy !== c.assignee) add("block", "NOT_OWNER", "Only the assigned owner (" + c.assignee + ") can ask to close this complaint.");
    if (!cat || !cat.outcomes.includes(r.outcome)) add("block", "WRONG_OUTCOME", "\"" + (OUTCOMES[r.outcome] || r.outcome || "nothing") + "\" is not a valid resolution for a " + (cat ? cat.label.toLowerCase() : "complaint of this kind") + ".");
    if (c.escalatedTo && c.escalationAcceptedBy !== c.escalatedTo) add("hold", "ESCALATION_UNACCEPTED", "Escalated to " + c.escalatedTo + ", who has not accepted it yet.");
    if (c.firstResponseAt == null) add("hold", "NO_RESPONSE", "No response to the customer is on record.");
    const minNote = MIN_NOTE[r.outcome] || 0;
    if (minNote && String(r.note || "").trim().length < minNote) add("hold", "NOTE_SHORT", "Explain what the customer was told (at least " + minNote + " characters).");

    // evidence, looked up by the gate itself
    const ev = (ctx.evidence || []).filter((e) => e != null);
    const cited = (r.citedEvidenceIds || []).map((id) => ev.find((e) => e.id === id));
    if (cited.some((e) => !e)) add("block", "CITED_MISSING", "A cited record does not exist in the operational systems.");
    const up = ctx.sourceUp || {};
    const used = ctx.usedElsewhere || new Set();
    const future = (e) => e.eventAt > now;
    const matched = [];
    /** Each refund/reversal/investigation has a ref; its records are its history. Only the latest state counts,
        so "pending" then "succeeded" is one refund, not two. */
    function latestPerRef(recs) {
      const by = new Map();
      for (const e of recs) {
        const k = e.ref || e.id, cur = by.get(k);
        if (!cur || e.eventAt > cur.eventAt || (e.eventAt === cur.eventAt && (e.seq || 0) > (cur.seq || 0))) by.set(k, e);
      }
      return Array.from(by.values());
    }

    function money(kind, label) {
      if (!up.PAYMENTS) { add("hold", "SOURCE_DOWN", "The payments system is not answering, so the " + label + " cannot be confirmed. Try again later."); return; }
      if (!c.txRef) { add("block", "NO_TX", "The complaint has no transaction reference to check against."); return; }
      for (const e of cited) if (e && e.txRef !== c.txRef) add("block", "TX_MISMATCH", "Cited record " + e.id + " belongs to " + (e.txRef || "no transaction") + ", not " + c.txRef + ".");
      if (!owns()) return;
      const recs = latestPerRef(ev.filter((e) => e.source === "PAYMENTS" && e.kind === kind && e.txRef === c.txRef));
      if (!recs.length) { add("block", "NO_RECORD", "The payments system has no " + label + " for " + c.txRef + ". The claim has nothing behind it."); return; }
      if (recs.some(future)) add("block", "FUTURE_TIME", "A " + label + " record is dated in the future. Timestamps conflict.");
      const wrongCur = recs.filter((e) => e.currency !== c.currency);
      if (wrongCur.length) add("block", "CURRENCY", "A " + label + " is in " + wrongCur[0].currency + ", but the complaint is in " + c.currency + ".");
      const ok = recs.filter((e) => e.state === "SUCCEEDED" && e.currency === c.currency && !future(e));
      const total = ok.reduce((s, e) => s + Number(e.amountCents), 0);
      ok.forEach((e) => matched.push(e.id));
      const reused = ok.filter((e) => used.has(e.id));
      if (reused.length) add("hold", "REUSED", "Record " + reused[0].id + " already verified a different complaint. Check before using it again.");
      if (ok.length && ok.every((e) => e.eventAt < c.createdAt)) add("hold", "PREDATES", "The only " + label + " is older than the complaint. Confirm it is the one the customer means.");
      if (total >= c.amountCents) {
        if (total > c.amountCents) add("hold", "OVER", "More was returned (" + euros(total) + ") than the complaint is about (" + euros(c.amountCents) + "). Review before closing.");
        else add("ok", "MATCHED", label.charAt(0).toUpperCase() + label.slice(1) + " of " + euros(total) + " succeeded for " + c.txRef + ".");
      } else if (recs.some((e) => e.state === "PENDING")) add("hold", "PENDING", "The " + label + " is still pending. The outcome is not established yet.");
      else if (total > 0) add("block", "PARTIAL", "Only " + euros(total) + " of " + euros(c.amountCents) + " has been returned.");
      else if (recs.some((e) => e.state === "FAILED")) add("block", "FAILED", "The " + label + " failed in the payments system.");
      else add("block", "NOT_DONE", "The " + label + " was never completed.");
    }

    function record(source, kind, label, doneState) {
      if (!up[source]) { add("hold", "SOURCE_DOWN", "The " + source.toLowerCase() + " system is not answering. Try again later."); return; }
      const recs = latestPerRef(ev.filter((e) => e.source === source && e.kind === kind && e.complaintId === c.id));
      for (const e of cited) if (e && e.complaintId !== c.id) add("block", "CASE_MISMATCH", "Cited record " + e.id + " belongs to another case.");
      if (!recs.length) { add("block", "NO_RECORD", "There is no " + label + " on record for " + c.id + "."); return; }
      if (recs.some(future)) add("block", "FUTURE_TIME", "A " + label + " record is dated in the future. Timestamps conflict.");
      const done = recs.filter((e) => e.state === doneState && !future(e));
      const open = recs.filter((e) => e.state !== doneState);
      if (done.length && !open.length) { done.forEach((e) => matched.push(e.id)); add("ok", "MATCHED", label.charAt(0).toUpperCase() + label.slice(1) + " completed for " + c.id + "."); }
      else if (done.length) add("hold", "OPEN_ITEMS", "Another " + label + " for this case is still \"" + open[0].state.toLowerCase().replace("_", " ") + "\".");
      else if (recs.some((e) => e.state === "IN_PROGRESS")) add("hold", "IN_PROGRESS", "The " + label + " is still in progress.");
      else add("block", "NOT_DONE", "The " + label + " was not completed.");
    }

    /** The transaction must exist and belong to this customer, or an agent could point the complaint at
        someone else's transaction that already has a refund. */
    function owns() {
      const pay = ev.filter((e) => e.source === "PAYMENTS" && e.kind === "PAYMENT" && e.txRef === c.txRef);
      if (!pay.length) { add("block", "NO_TX_RECORD", "The payments system has no transaction " + c.txRef + "."); return false; }
      if (pay.some((e) => e.customer !== c.customer)) { add("block", "NOT_CUSTOMERS", "Transaction " + c.txRef + " does not belong to this customer."); return false; }
      return true;
    }

    if (cat && cat.outcomes.includes(r.outcome)) {
      switch (r.outcome) {
        case "REFUND_COMPLETED": money("REFUND", "refund"); break;
        case "REVERSAL_COMPLETED": money("REVERSAL", "reversal"); break;
        case "PAYMENT_CONFIRMED": {
          if (!up.PAYMENTS) { add("hold", "SOURCE_DOWN", "The payments system is not answering. Try again later."); break; }
          if (!owns()) break;
          const p = latestPerRef(ev.filter((e) => e.source === "PAYMENTS" && e.kind === "PAYMENT" && e.txRef === c.txRef));
          if (!p.length) add("block", "NO_RECORD", "The payments system has no record of " + (c.txRef || "this payment") + ".");
          else if (p.some((e) => e.state === "FAILED")) add("block", "FAILED", "The payment failed. If money was deducted, it has to be reversed, not explained.");
          else if (p.every((e) => e.state === "SUCCEEDED")) { p.forEach((e) => matched.push(e.id)); add("ok", "MATCHED", "The payments system shows " + c.txRef + " went through."); }
          else add("hold", "PENDING", "The payment is still pending.");
          break;
        }
        case "INVESTIGATION_CLOSED":
          record("SECURITY", "INVESTIGATION", "fraud investigation", "COMPLETED");
          if (!r.customerNotified) add("hold", "NOT_NOTIFIED", "The customer has not been told the outcome of the investigation.");
          break;
        case "ACCOUNT_SECURED": record("SECURITY", "REMEDIATION", "security remediation", "COMPLETED"); break;
        case "DETAILS_CORRECTED": record("ACCOUNTS", "CORRECTION", "account correction", "COMPLETED"); break;
        case "EXPLAINED": case "ANSWERED":
          if (r.citedEvidenceIds && r.citedEvidenceIds.length) add("ok", "INFO", "Cited records are not needed for this resolution.");
          else add("ok", "NO_CHECK", "No operational record is needed for this resolution.");
          break;
      }
    }

    // review
    if (c.reviewRole) {
      if (!c.reviewedBy) add("hold", "REVIEW_MISSING", "A " + c.reviewRole.toLowerCase() + " review is required and has not been completed.");
      else if (c.reviewedBy === r.requestedBy) add("hold", "SELF_REVIEW", "The reviewer cannot be the person asking to close.");
      else if (c.reviewerRole !== c.reviewRole && !(c.reviewRole === "SUPERVISOR" && c.reviewerRole === "SUPERVISOR")) add("hold", "WRONG_REVIEWER", "The review must be done by " + c.reviewRole.toLowerCase() + ", not " + String(c.reviewerRole || "unknown").toLowerCase() + ".");
      else {
        const latest = ev.filter((e) => matched.includes(e.id)).reduce((m, e) => Math.max(m, e.eventAt), -Infinity);
        if (Number.isFinite(latest) && !(c.reviewedAt > latest)) add("hold", "REVIEW_STALE", "The review was signed before the latest record arrived. It must be done again.");
        else add("ok", "REVIEWED", "Reviewed by " + c.reviewedBy + ".");
      }
    }


    const worst = out.reduce((m, x) => Math.max(m, sev[x.level]), 0);
    const outcome = worst === 2 ? "BLOCK" : worst === 1 ? "HOLD" : "ALLOW";
    return { outcome, reasons: out.sort((a, b) => sev[b.level] - sev[a.level]), matched: outcome === "ALLOW" ? matched : [], policyVersion: POLICY_VERSION };
  }

  /** Closing outside the gate is possible only for a supervisor, with a written reason, and is never counted as verified. */
  function checkException(actorRole, reason) {
    if (actorRole !== "SUPERVISOR") return "Only a supervisor can close a complaint by exception.";
    if (!reason || String(reason).trim().length < MIN_EXCEPTION_REASON) return "Explain the exception in at least " + MIN_EXCEPTION_REASON + " characters.";
    return null;
  }

  // ------------------------------------------------------------------ measures
  const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

  /** KPIs from the raw records. A rate with nothing to divide by is null (shown as N/A). */
  function kpis(complaints, attempts, now) {
    const byStatus = Object.fromEntries(Object.keys(STATUSES).map((k) => [k, 0]));
    const byPriority = Object.fromEntries(PRIORITIES.map((k) => [k, 0]));
    let breached = 0, evaluable = 0, overdueNow = 0;
    const firstResp = [];
    for (const c of complaints) {
      byStatus[c.status] = (byStatus[c.status] || 0) + 1;
      if (OPEN_STATUSES.includes(c.status)) byPriority[c.priority]++;
      const s = responseState(c, now);
      if (s === "ON_TIME" || s === "BREACHED" || s === "OVERDUE") evaluable++;
      if (s === "BREACHED" || s === "OVERDUE") breached++;
      if (s === "OVERDUE") overdueNow++;
      if (c.firstResponseAt != null) firstResp.push((c.firstResponseAt - c.createdAt) / HOUR);
    }
    const backlog = complaints.filter((c) => OPEN_STATUSES.includes(c.status)).length;
    const outcomes = { ALLOW: 0, HOLD: 0, BLOCK: 0 };
    for (const a of attempts) outcomes[a.outcome]++;
    const tried = new Set(attempts.map((a) => a.complaintId)).size;
    return {
      total: complaints.length, backlog, byStatus, byPriority, overdueNow,
      breachRate: pct(breached, evaluable), breached, evaluable,
      medianFirstResponseHours: firstResp.length ? firstResp.sort((a, b) => a - b)[Math.floor(firstResp.length / 2)] : null,
      attempts: attempts.length, outcomes,
      verified: byStatus.VERIFIED, exceptions: byStatus.EXCEPTION,
      verifiedOfTried: pct(byStatus.VERIFIED, tried)
    };
  }

  /** Experiment A. Ground truth comes with each case (decided by hand, outside this function).
      Baseline: closing is a status change, so every request is accepted. Gated: accepted only on ALLOW. */
  function experimentA(cases) {
    const res = { baseline: { tp: 0, fn: 0, fp: 0, tn: 0 }, gate: { tp: 0, fn: 0, fp: 0, tn: 0 }, rows: [] };
    for (const k of cases) {
      const d = verifyClosure(k.ctx);
      const accepted = d.outcome === "ALLOW";
      const valid = k.truth === "VALID";
      // positive = a valid closure accepted
      res.baseline[valid ? "tp" : "fp"]++;
      res.gate[valid ? (accepted ? "tp" : "fn") : (accepted ? "fp" : "tn")]++;
      res.rows.push({ id: k.id, title: k.title, truth: k.truth, decision: d.outcome, why: d.reasons[0] ? d.reasons[0].text : "", note: k.note || "" });
    }
    const rate = (m) => ({
      falseAcceptance: pct(m.fp, m.fp + m.tn), falseBlock: pct(m.fn, m.tp + m.fn),
      invalid: m.fp + m.tn, valid: m.tp + m.fn
    });
    res.baselineRates = rate(res.baseline);
    res.gateRates = rate(res.gate);
    return res;
  }

  /** Experiment B. Same complaints, same agents, same handling times; only the order the queue is worked in changes.
      Times in minutes. First response = when an agent picks the complaint up. */
  function experimentB(items, agents, mode) {
    const free = Array.from({ length: agents }, () => 0);
    const waiting = [], done = [];
    const arrivals = items.slice().sort((a, b) => a.arrive - b.arrive || a.id.localeCompare(b.id));
    let i = 0;
    const pick = () => {
      if (mode === "FIFO") waiting.sort((a, b) => a.arrive - b.arrive || a.id.localeCompare(b.id));
      else waiting.sort((a, b) => RANK[b.priority] - RANK[a.priority] || a.arrive - b.arrive || a.id.localeCompare(b.id));
      return waiting.shift();
    };
    while (done.length < items.length) {
      const a = free.indexOf(Math.min(...free));
      let t = free[a];
      while (i < arrivals.length && arrivals[i].arrive <= t) waiting.push(arrivals[i++]);
      if (!waiting.length) { t = Math.max(t, arrivals[i].arrive); free[a] = t; continue; }
      const job = pick();
      const due = job.arrive + TARGET_HOURS[job.priority] * 60;
      done.push({ id: job.id, priority: job.priority, wait: t - job.arrive, breached: t > due });
      free[a] = t + job.handle;
    }
    const per = Object.fromEntries(PRIORITIES.map((p) => {
      const g = done.filter((d) => d.priority === p);
      return [p, { n: g.length, breached: g.filter((d) => d.breached).length, maxWait: g.length ? Math.max(...g.map((d) => d.wait)) : null }];
    }));
    const breached = done.filter((d) => d.breached).length;
    return { mode, breached, n: done.length, breachRate: pct(breached, done.length), meanWait: Math.round(done.reduce((s, d) => s + d.wait, 0) / done.length), per, rows: done };
  }

  const api = {
    POLICY_VERSION, PRIORITIES, RANK, LEVELS, MATRIX, TARGET_HOURS, CATEGORIES, OUTCOMES, CHANNELS, STATUSES, OPEN_STATUSES,
    REVIEW_THRESHOLD_CENTS, MIN_OVERRIDE_REASON, MIN_EXCEPTION_REASON, HOUR,
    triage, checkOverride, dueAt, nextDue, responseState, queueCompare, verifyClosure, checkException, kpis, experimentA, experimentB, pct, euros
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SDRules = api;
})(typeof self !== "undefined" ? self : this);
