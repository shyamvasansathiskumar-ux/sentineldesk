/*
 * SentinelDesk engine: the database, the people, and every action, checked twice.
 *
 *   rules.js     decides (priority, deadlines, the closure gate)
 *   engine.js    stores and enforces: each action checks the actor's role in code, and the database's own
 *                CHECK constraints and triggers refuse the same mistakes again if the code is ever bypassed
 *   audit        every action is appended to a hash-chained log the database will not let anyone edit or delete
 *
 * Works in the browser (sql.js in this tab) and in node (tests/run-selftest.js). Synthetic data only.
 */
(function (global) {
  "use strict";
  const R = global.SDRules || (typeof require === "function" ? require("./rules.js") : null);

  class ValidationError extends Error { constructor(m) { super(m); this.name = "ValidationError"; } }
  class DatabaseError extends Error { constructor(m) { super(m); this.name = "DatabaseError"; } }

  // ------------------------------------------------------------------ text guard (same rules as Thavanai)
  const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;
  const MARKUP = [/<\/?[a-z!?]/i, /(java|vb)script\s*:/i, /data\s*:\s*text\/html/i, /\bon[a-z]{3,}\s*=/i, /&(#x?[0-9a-f]+|lt|gt|quot|apos);?/i, /\$\{|\{\{/];
  const TextGuard = {
    clean(v) { return v == null ? "" : String(v).normalize("NFC").replace(INVISIBLE, "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim(); },
    check(field, t) { if (t) for (const re of MARKUP) if (re.test(t)) throw new ValidationError(field + " looks like it contains code or markup. Use plain words only."); }
  };
  /** Complaint text must describe the problem, not carry the customer's secrets. */
  const CARD = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/;
  const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}\b/;
  const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
  const PHONE = /(?<!\d)\+?\d{1,3}[ -]?(?:\d[ -]?){8,11}(?!\d)/;
  const SECRETISH = /\b(password|passcode|pin|cvv|cvc|otp)\s*(is|:|=)\s*\S+/i;
  const DataGuard = {
    check(field, t) {
      if (!t) return;
      if (CARD.test(t)) throw new ValidationError(field + " looks like it contains a card or account number. Describe it (for example \"card ending 4421\") instead.");
      if (IBAN.test(t)) throw new ValidationError(field + " looks like it contains an IBAN. Use the transaction reference instead.");
      if (EMAIL.test(t)) throw new ValidationError(field + " looks like it contains an email address. Use the customer alias instead.");
      if (PHONE.test(t)) throw new ValidationError(field + " looks like it contains a phone number. Use the customer alias instead.");
      if (SECRETISH.test(t)) throw new ValidationError(field + " looks like it contains a password or code. Never record those.");
    }
  };
  function text(v, field, min, max, opts) {
    const s = TextGuard.clean(v);
    TextGuard.check(field, s);
    if (!s && min > 0) throw new ValidationError(field + " is required.");
    if (s.length < min) throw new ValidationError(field + " must be at least " + min + " characters.");
    if (s.length > max) throw new ValidationError(field + " can be at most " + max + " characters.");
    if (!opts || opts.data !== false) DataGuard.check(field, s);
    return s;
  }
  const oneOf = (v, list, field) => { if (!list.includes(v)) throw new ValidationError("Choose " + field + "."); return v; };

  // ------------------------------------------------------------------ SHA-256 (synchronous, for the audit chain inside a transaction)
  const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  function sha256(str) {
    const bytes = new TextEncoder().encode(str);
    const len = bytes.length, total = ((len + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(total); m.set(bytes); m[len] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(total - 8, Math.floor(len / 0x20000000)); dv.setUint32(total - 4, (len << 3) >>> 0);
    const Hh = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rot = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < total; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = Hh;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
        const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      Hh[0] += a; Hh[1] += b; Hh[2] += c; Hh[3] += d; Hh[4] += e; Hh[5] += f; Hh[6] += g; Hh[7] += h;
    }
    return Array.from(Hh, (x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  }

  // ------------------------------------------------------------------ passwords (PBKDF2-HMAC-SHA256, 600,000 iterations, as in Thavanai)
  const ITERATIONS = 600000;
  const enc = new TextEncoder();
  const b64 = (u) => (typeof btoa === "function" ? btoa(String.fromCharCode.apply(null, Array.from(u))) : Buffer.from(u).toString("base64"));
  const unb64 = (s) => (typeof atob === "function" ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(s, "base64")));
  const subtle = () => (global.crypto || require("crypto").webcrypto).subtle;
  const Passwords = {
    ITERATIONS,
    newSalt() { const s = new Uint8Array(16); (global.crypto || require("crypto").webcrypto).getRandomValues(s); return b64(s); },
    async hash(pw, salt) {
      const key = await subtle().importKey("raw", enc.encode(String(pw)), "PBKDF2", false, ["deriveBits"]);
      return b64(new Uint8Array(await subtle().deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(salt), iterations: ITERATIONS }, key, 256)));
    },
    async verify(pw, salt, expected) {
      const a = enc.encode(await Passwords.hash(pw, salt)), b = enc.encode(String(expected));
      let diff = a.length ^ b.length;
      for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
      return diff === 0;
    }
  };

  // ------------------------------------------------------------------ roles
  const ROLES = {
    SUPERVISOR: "Support supervisor", AGENT: "Support agent", FRAUD: "Fraud reviewer", SECURITY: "Security reviewer",
    OPS: "Operations systems (simulator)", BOT: "AI support agent (scripted)"
  };
  const can = {
    create: (a) => a.role === "SUPERVISOR" || a.role === "AGENT",
    assignAny: (a) => a.role === "SUPERVISOR",
    override: (a) => a.role === "SUPERVISOR",
    exception: (a) => a.role === "SUPERVISOR",
    evidence: (a) => a.role === "OPS",
    work: (a, c) => c.assignee === a.username,
    edit: (a, c) => a.role === "SUPERVISOR" || (a.role === "AGENT" && (c.assignee === a.username || !c.assignee))
  };

  // ------------------------------------------------------------------ schema
  const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE app_user (
  username      TEXT PRIMARY KEY CHECK (username GLOB '[a-z]*' AND length(username) BETWEEN 3 AND 30),
  display_name  TEXT NOT NULL CHECK (length(display_name) BETWEEN 2 AND 60),
  role          TEXT NOT NULL CHECK (role IN ('SUPERVISOR','AGENT','FRAUD','SECURITY','OPS','BOT')),
  password_hash TEXT NULL,
  salt          TEXT NULL,
  CHECK ((role = 'BOT') = (password_hash IS NULL)),
  CHECK ((password_hash IS NULL) = (salt IS NULL))
);
CREATE TABLE complaint (
  id                     TEXT PRIMARY KEY CHECK (id GLOB 'VP-[0-9][0-9][0-9]'),
  customer               TEXT NOT NULL CHECK (customer GLOB 'C-[0-9][0-9][0-9][0-9]'),
  channel                TEXT NOT NULL CHECK (channel IN ('PHONE','EMAIL','CHAT','SOCIAL')),
  category               TEXT NOT NULL CHECK (category IN ('FAILED_PAYMENT','REFUND','UNAUTHORIZED','ACCOUNT_COMPROMISE','ACCOUNT_INFO','INQUIRY')),
  description            TEXT NOT NULL CHECK (length(description) BETWEEN 10 AND 500),
  tx_ref                 TEXT NULL CHECK (tx_ref IS NULL OR tx_ref GLOB 'TX-[0-9][0-9][0-9][0-9]'),
  amount_cents           INTEGER NULL CHECK (amount_cents IS NULL OR amount_cents BETWEEN 1 AND 100000000),
  currency               TEXT NOT NULL DEFAULT 'EUR' CHECK (currency IN ('EUR','HUF')),
  impact                 TEXT NOT NULL CHECK (impact IN ('LOW','MEDIUM','HIGH')),
  urgency                TEXT NOT NULL CHECK (urgency IN ('LOW','MEDIUM','HIGH')),
  security_flag          INTEGER NOT NULL DEFAULT 0 CHECK (security_flag IN (0,1)),
  rule_priority          TEXT NOT NULL CHECK (rule_priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  priority               TEXT NOT NULL CHECK (priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  override_reason        TEXT NULL,
  review_role            TEXT NULL CHECK (review_role IS NULL OR review_role IN ('SUPERVISOR','FRAUD','SECURITY')),
  status                 TEXT NOT NULL CHECK (status IN ('NEW','ASSIGNED','IN_PROGRESS','ESCALATED','VERIFIED','EXCEPTION')),
  assignee               TEXT NULL REFERENCES app_user(username),
  created_at             INTEGER NOT NULL,
  due_at                 INTEGER NOT NULL,
  first_response_at      INTEGER NULL,
  escalated_to           TEXT NULL REFERENCES app_user(username),
  escalation_accepted_by TEXT NULL REFERENCES app_user(username),
  reviewed_by            TEXT NULL REFERENCES app_user(username),
  reviewer_role          TEXT NULL,
  reviewed_at            INTEGER NULL,
  resolved_at            INTEGER NULL,
  exception_reason       TEXT NULL,
  CONSTRAINT chk_security_critical CHECK (NOT (security_flag = 1 OR category IN ('UNAUTHORIZED','ACCOUNT_COMPROMISE')) OR priority = 'CRITICAL'),
  CONSTRAINT chk_override_reason   CHECK (priority = rule_priority OR COALESCE(length(override_reason), 0) >= 10),
  CONSTRAINT chk_money_fields      CHECK (category NOT IN ('FAILED_PAYMENT','REFUND') OR (tx_ref IS NOT NULL AND amount_cents IS NOT NULL)),
  CONSTRAINT chk_due_after_created CHECK (due_at > created_at),
  CONSTRAINT chk_response_order    CHECK (first_response_at IS NULL OR first_response_at >= created_at),
  CONSTRAINT chk_resolved_order    CHECK (resolved_at IS NULL OR resolved_at >= created_at),
  CONSTRAINT chk_closed_has_time   CHECK ((status IN ('VERIFIED','EXCEPTION')) = (resolved_at IS NOT NULL)),
  CONSTRAINT chk_exception_reason  CHECK (status <> 'EXCEPTION' OR COALESCE(length(exception_reason), 0) >= 20),
  CONSTRAINT chk_accept_by_target  CHECK (escalation_accepted_by IS NULL OR (escalated_to IS NOT NULL AND escalation_accepted_by = escalated_to)),
  CONSTRAINT chk_no_self_review    CHECK (reviewed_by IS NULL OR reviewed_by IS NOT assignee),
  CONSTRAINT chk_verified_answered CHECK (status <> 'VERIFIED' OR first_response_at IS NOT NULL)
);
CREATE INDEX idx_complaint_queue ON complaint (status, priority, due_at);
CREATE TABLE deadline_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  complaint_id TEXT NOT NULL REFERENCES complaint(id),
  due_at     INTEGER NOT NULL,
  reason     TEXT NOT NULL,
  at         INTEGER NOT NULL
);
CREATE TABLE evidence (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  ref          TEXT NOT NULL,
  source       TEXT NOT NULL CHECK (source IN ('PAYMENTS','SECURITY','ACCOUNTS')),
  kind         TEXT NOT NULL CHECK (kind IN ('PAYMENT','REFUND','REVERSAL','INVESTIGATION','REMEDIATION','CORRECTION')),
  complaint_id TEXT NULL REFERENCES complaint(id),
  tx_ref       TEXT NULL,
  customer     TEXT NULL,
  amount_cents INTEGER NULL CHECK (amount_cents IS NULL OR amount_cents > 0),
  currency     TEXT NULL CHECK (currency IS NULL OR currency IN ('EUR','HUF')),
  state        TEXT NOT NULL CHECK (state IN ('SUCCEEDED','PENDING','FAILED','IN_PROGRESS','COMPLETED')),
  detail       TEXT NOT NULL DEFAULT '',
  event_at     INTEGER NOT NULL,
  recorded_by  TEXT NOT NULL REFERENCES app_user(username)
);
CREATE TABLE source_status (
  source TEXT PRIMARY KEY CHECK (source IN ('PAYMENTS','SECURITY','ACCOUNTS')),
  up     INTEGER NOT NULL CHECK (up IN (0,1))
);
CREATE TABLE closure_decision (
  decision_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  complaint_id      TEXT NOT NULL REFERENCES complaint(id),
  requested_by      TEXT NOT NULL REFERENCES app_user(username),
  claimed_outcome   TEXT NOT NULL,
  cited             TEXT NOT NULL DEFAULT '[]',
  note              TEXT NOT NULL DEFAULT '',
  customer_notified INTEGER NOT NULL DEFAULT 0 CHECK (customer_notified IN (0,1)),
  outcome           TEXT NOT NULL CHECK (outcome IN ('ALLOW','HOLD','BLOCK')),
  reasons           TEXT NOT NULL,
  matched           TEXT NOT NULL DEFAULT '[]',
  policy_version    TEXT NOT NULL,
  decided_at        INTEGER NOT NULL
);
CREATE TABLE audit_log (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  at           INTEGER NOT NULL,
  actor        TEXT NOT NULL,
  action       TEXT NOT NULL,
  complaint_id TEXT NULL,
  detail       TEXT NOT NULL,
  prev_hash    TEXT NOT NULL CHECK (length(prev_hash) = 64),
  hash         TEXT NOT NULL UNIQUE CHECK (length(hash) = 64)
);
INSERT INTO source_status VALUES ('PAYMENTS',1),('SECURITY',1),('ACCOUNTS',1);

-- a complaint becomes VERIFIED only if the gate's latest decision on it is ALLOW
CREATE TRIGGER trg_verified_needs_allow BEFORE UPDATE OF status ON complaint
FOR EACH ROW WHEN NEW.status = 'VERIFIED' AND COALESCE((SELECT outcome FROM closure_decision WHERE complaint_id = NEW.id ORDER BY decision_id DESC LIMIT 1), '') <> 'ALLOW'
BEGIN SELECT RAISE(ABORT, 'A complaint can only be marked verified after the closure gate allows it.'); END;
CREATE TRIGGER trg_no_insert_closed BEFORE INSERT ON complaint
FOR EACH ROW WHEN NEW.status IN ('VERIFIED','EXCEPTION')
BEGIN SELECT RAISE(ABORT, 'A complaint cannot start out closed.'); END;
CREATE TRIGGER trg_closed_locked BEFORE UPDATE ON complaint
FOR EACH ROW WHEN OLD.status IN ('VERIFIED','EXCEPTION')
BEGIN SELECT RAISE(ABORT, 'Closed complaints are locked. Open a new complaint if the problem comes back.'); END;
CREATE TRIGGER trg_no_delete_complaint BEFORE DELETE ON complaint
BEGIN SELECT RAISE(ABORT, 'Complaints cannot be deleted.'); END;
CREATE TRIGGER trg_due_never_later BEFORE UPDATE OF due_at ON complaint
FOR EACH ROW WHEN NEW.due_at > OLD.due_at
BEGIN SELECT RAISE(ABORT, 'A response deadline can move earlier, never later.'); END;
CREATE TRIGGER trg_fixed_fields BEFORE UPDATE OF created_at, customer ON complaint
FOR EACH ROW WHEN NEW.created_at IS NOT OLD.created_at OR NEW.customer IS NOT OLD.customer
BEGIN SELECT RAISE(ABORT, 'When and for whom a complaint was raised cannot be changed.'); END;
CREATE TRIGGER trg_first_response_once BEFORE UPDATE OF first_response_at ON complaint
FOR EACH ROW WHEN OLD.first_response_at IS NOT NULL AND NEW.first_response_at IS NOT OLD.first_response_at
BEGIN SELECT RAISE(ABORT, 'The first response time is recorded once and cannot be changed.'); END;
CREATE TRIGGER trg_money_locked BEFORE UPDATE OF tx_ref, amount_cents, currency, category ON complaint
FOR EACH ROW WHEN (NEW.tx_ref IS NOT OLD.tx_ref OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.currency IS NOT OLD.currency OR NEW.category IS NOT OLD.category)
  AND EXISTS (SELECT 1 FROM closure_decision WHERE complaint_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'Category, transaction and amount are locked once anyone has asked to close the complaint.'); END;
CREATE TRIGGER trg_evidence_no_update BEFORE UPDATE ON evidence
BEGIN SELECT RAISE(ABORT, 'Operational records are append-only. Record a new event instead.'); END;
CREATE TRIGGER trg_evidence_no_delete BEFORE DELETE ON evidence
BEGIN SELECT RAISE(ABORT, 'Operational records cannot be deleted.'); END;
CREATE TRIGGER trg_decision_no_update BEFORE UPDATE ON closure_decision
BEGIN SELECT RAISE(ABORT, 'Gate decisions cannot be edited.'); END;
CREATE TRIGGER trg_decision_no_delete BEFORE DELETE ON closure_decision
BEGIN SELECT RAISE(ABORT, 'Gate decisions cannot be deleted.'); END;
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'The audit log cannot be edited.'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'The audit log cannot be deleted.'); END;
CREATE TRIGGER trg_history_no_update BEFORE UPDATE ON deadline_history
BEGIN SELECT RAISE(ABORT, 'Deadline history cannot be edited.'); END;
CREATE TRIGGER trg_history_no_delete BEFORE DELETE ON deadline_history
BEGIN SELECT RAISE(ABORT, 'Deadline history cannot be deleted.'); END;
`;

  // ------------------------------------------------------------------ database wrapper
  function translate(e) {
    if (e instanceof ValidationError || e instanceof DatabaseError) return e;
    return new DatabaseError(String(e && e.message || e).replace(/^Error:\s*/, ""));
  }
  class Database {
    constructor(SQL, bytes) {
      this.db = bytes ? new SQL.Database(bytes) : new SQL.Database();
      this.db.exec("PRAGMA foreign_keys = ON;");
      if (!bytes) this.db.exec(SCHEMA);
      this.listeners = []; this.inTx = false;
      this.clock = () => Date.now();
    }
    now() { return this.clock(); }
    onChange(fn) { this.listeners.push(fn); }
    changed() { if (!this.inTx) this.listeners.forEach((f) => { try { f(); } catch (e) { /* display only */ } }); }
    all(sql, params) {
      const st = this.db.prepare(sql);
      try { st.bind(params || []); const rows = []; while (st.step()) rows.push(st.getAsObject()); return rows; }
      catch (e) { throw translate(e); } finally { st.free(); }
    }
    get(sql, params) { return this.all(sql, params)[0] || null; }
    run(sql, params) {
      const st = this.db.prepare(sql);
      try { st.bind(params || []); st.step(); const changes = this.db.getRowsModified(); this.changed(); return { changes }; }
      catch (e) { throw translate(e); } finally { st.free(); }
    }
    tx(fn) {
      if (this.inTx) return fn();
      this.db.exec("BEGIN IMMEDIATE"); this.inTx = true;
      try { const r = fn(); this.db.exec("COMMIT"); this.inTx = false; this.changed(); return r; }
      catch (e) { try { this.db.exec("ROLLBACK"); } catch (_) { /* already */ } this.inTx = false; throw e; }
    }
    export() { const b = this.db.export(); this.db.exec("PRAGMA foreign_keys = ON;"); return b; }
  }

  // ------------------------------------------------------------------ audit (hash chain)
  const GENESIS = "0".repeat(64);
  const auditBody = (r) => JSON.stringify([r.seq, r.at, r.actor, r.action, r.complaint_id == null ? null : r.complaint_id, r.detail, r.prev_hash]);
  class Audit {
    constructor(db) { this.db = db; }
    append(actor, action, complaintId, detail) {
      const last = this.db.get("SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1");
      const row = { seq: last ? Number(last.seq) + 1 : 1, at: this.db.now(), actor, action, complaint_id: complaintId || null, detail: String(detail), prev_hash: last ? last.hash : GENESIS };
      row.hash = sha256(auditBody(row));
      this.db.run("INSERT INTO audit_log (seq, at, actor, action, complaint_id, detail, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)",
        [row.seq, row.at, row.actor, row.action, row.complaint_id, row.detail, row.prev_hash, row.hash]);
    }
    list(complaintId) {
      return complaintId ? this.db.all("SELECT * FROM audit_log WHERE complaint_id = ? ORDER BY seq", [complaintId]) : this.db.all("SELECT * FROM audit_log ORDER BY seq");
    }
    /** Recomputes every hash. Returns null if the chain is intact, or the first broken entry. */
    verify() {
      let prev = GENESIS, expectSeq = 1;
      for (const r of this.db.all("SELECT * FROM audit_log ORDER BY seq")) {
        if (Number(r.seq) !== expectSeq || r.prev_hash !== prev || sha256(auditBody(r)) !== r.hash) return { seq: Number(r.seq), at: expectSeq };
        prev = r.hash; expectSeq++;
      }
      return null;
    }
    head() { const r = this.db.get("SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1"); return r ? { seq: Number(r.seq), hash: r.hash } : { seq: 0, hash: GENESIS }; }
  }

  // ------------------------------------------------------------------ users
  class Users {
    constructor(db) { this.db = db; }
    all() { return this.db.all("SELECT username, display_name, role FROM app_user ORDER BY role, username"); }
    byRole(role) { return this.db.all("SELECT username, display_name, role FROM app_user WHERE role = ? ORDER BY username", [role]); }
    get(username) { return this.db.get("SELECT username, display_name, role FROM app_user WHERE username = ?", [String(username || "")]); }
    insertHashed(u) {
      this.db.run("INSERT INTO app_user (username, display_name, role, password_hash, salt) VALUES (?,?,?,?,?)", [u.username, u.display_name, u.role, u.hash || null, u.salt || null]);
    }
    /** Unknown usernames and the bot take as long as a wrong password, so the screen never reveals who exists. */
    async login(username, password) {
      const r = this.db.get("SELECT * FROM app_user WHERE username = ?", [String(username || "").trim().toLowerCase()]);
      if (!r || !r.password_hash) { await Passwords.hash(String(password || ""), "AAAAAAAAAAAAAAAAAAAAAA=="); return null; }
      return (await Passwords.verify(String(password || ""), r.salt, r.password_hash)) ? { username: r.username, display_name: r.display_name, role: r.role } : null;
    }
  }

  // ------------------------------------------------------------------ complaints
  const mapComplaint = (r) => r && ({
    id: r.id, customer: r.customer, channel: r.channel, category: r.category, description: r.description,
    txRef: r.tx_ref, amountCents: r.amount_cents == null ? null : Number(r.amount_cents), currency: r.currency,
    impact: r.impact, urgency: r.urgency, securityFlag: !!r.security_flag, rulePriority: r.rule_priority, priority: r.priority,
    overrideReason: r.override_reason, reviewRole: r.review_role, status: r.status, assignee: r.assignee,
    createdAt: Number(r.created_at), dueAt: Number(r.due_at), firstResponseAt: r.first_response_at == null ? null : Number(r.first_response_at),
    escalatedTo: r.escalated_to, escalationAcceptedBy: r.escalation_accepted_by, reviewedBy: r.reviewed_by, reviewerRole: r.reviewer_role,
    reviewedAt: r.reviewed_at == null ? null : Number(r.reviewed_at), resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at), exceptionReason: r.exception_reason
  });
  const mapEvidence = (r) => ({
    seq: Number(r.seq), id: r.id, ref: r.ref, source: r.source, kind: r.kind, complaintId: r.complaint_id, txRef: r.tx_ref, customer: r.customer,
    amountCents: r.amount_cents == null ? null : Number(r.amount_cents), currency: r.currency, state: r.state, detail: r.detail, eventAt: Number(r.event_at), recordedBy: r.recorded_by
  });
  const mapDecision = (r) => ({
    id: Number(r.decision_id), complaintId: r.complaint_id, requestedBy: r.requested_by, claimedOutcome: r.claimed_outcome,
    cited: JSON.parse(r.cited), note: r.note, customerNotified: !!r.customer_notified, outcome: r.outcome,
    reasons: JSON.parse(r.reasons), matched: JSON.parse(r.matched), policyVersion: r.policy_version, decidedAt: Number(r.decided_at)
  });

  class Desk {
    constructor(db) { this.db = db; this.audit = new Audit(db); this.users = new Users(db); }
    need(ok, msg) { if (!ok) throw new ValidationError(msg); }
    actor(a) { const u = a && this.users.get(a.username); this.need(u && u.role === a.role, "Sign in again."); return u; }

    // ----- reads
    complaints() { return this.db.all("SELECT * FROM complaint").map(mapComplaint); }
    complaint(id) { return mapComplaint(this.db.get("SELECT * FROM complaint WHERE id = ?", [String(id || "")])); }
    evidence() { return this.db.all("SELECT * FROM evidence ORDER BY seq").map(mapEvidence); }
    evidenceFor(c) { return this.evidence().filter((e) => e.complaintId === c.id || (c.txRef && e.txRef === c.txRef)); }
    sources() { return Object.fromEntries(this.db.all("SELECT source, up FROM source_status").map((r) => [r.source, !!Number(r.up)])); }
    decisions(complaintId) {
      return (complaintId ? this.db.all("SELECT * FROM closure_decision WHERE complaint_id = ? ORDER BY decision_id", [complaintId]) : this.db.all("SELECT * FROM closure_decision ORDER BY decision_id")).map(mapDecision);
    }
    deadlineHistory(id) { return this.db.all("SELECT * FROM deadline_history WHERE complaint_id = ? ORDER BY id", [id]); }
    kpis() { return R.kpis(this.complaints(), this.decisions().map((d) => ({ complaintId: d.complaintId, outcome: d.outcome })), this.db.now()); }

    // ----- complaints
    nextId() { const r = this.db.get("SELECT MAX(CAST(substr(id, 4) AS INTEGER)) AS n FROM complaint"); return "VP-" + String((Number(r && r.n) || 0) + 1).padStart(3, "0"); }

    validate(f, existing) {
      const out = {};
      out.channel = oneOf(f.channel, Object.keys(R.CHANNELS), "a channel");
      out.category = oneOf(f.category, Object.keys(R.CATEGORIES), "a category");
      out.impact = oneOf(f.impact, R.LEVELS, "an impact");
      out.urgency = oneOf(f.urgency, R.LEVELS, "an urgency");
      out.securityFlag = !!f.securityFlag;
      out.description = text(f.description, "Description", 10, 500);
      out.customer = existing ? existing.customer : String(f.customer || "").trim().toUpperCase();
      this.need(/^C-\d{4}$/.test(out.customer), "Customer alias must look like C-1234 (an alias, never a name).");
      out.currency = oneOf(f.currency || "EUR", ["EUR", "HUF"], "a currency");
      const tx = String(f.txRef || "").trim().toUpperCase();
      out.txRef = tx || null;
      if (out.txRef) this.need(/^TX-\d{4}$/.test(out.txRef), "Transaction reference must look like TX-1234.");
      const amt = f.amount === "" || f.amount == null ? null : Number(String(f.amount).replace(",", "."));
      out.amountCents = amt == null ? null : Math.round(amt * 100);
      if (out.amountCents != null) this.need(Number.isFinite(amt) && amt > 0 && amt <= 1000000 && Math.abs(amt * 100 - out.amountCents) < 1e-6, "Amount must be a positive number with at most 2 decimals, up to 1,000,000.");
      if (R.CATEGORIES[out.category].financial) this.need(out.txRef && out.amountCents != null, "A " + R.CATEGORIES[out.category].label.toLowerCase() + " needs the transaction reference and the amount.");
      return out;
    }

    create(actorIn, f) {
      const a = this.actor(actorIn);
      this.need(can.create(a), "Only agents and supervisors can log complaints.");
      const v = this.validate(f);
      const t = R.triage(v);
      const now = this.db.now();
      const id = this.nextId();
      let assignee = f.assignee || null;
      if (assignee) {
        const u = this.users.get(assignee);
        this.need(u && (u.role === "AGENT" || u.role === "BOT" || u.role === "SUPERVISOR"), "Assign to an agent, the AI agent or a supervisor.");
        this.need(can.assignAny(a) || assignee === a.username, "Agents can only assign complaints to themselves.");
      }
      const due = R.dueAt(now, t.priority);
      return this.db.tx(() => {
        this.db.run(`INSERT INTO complaint (id, customer, channel, category, description, tx_ref, amount_cents, currency, impact, urgency, security_flag,
          rule_priority, priority, review_role, status, assignee, created_at, due_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [id, v.customer, v.channel, v.category, v.description, v.txRef, v.amountCents, v.currency, v.impact, v.urgency, v.securityFlag ? 1 : 0,
            t.priority, t.priority, t.reviewRole, assignee ? "ASSIGNED" : "NEW", assignee, now, due]);
        this.db.run("INSERT INTO deadline_history (complaint_id, due_at, reason, at) VALUES (?,?,?,?)", [id, due, "Set by rule: " + t.priority + ", " + t.targetHours + " h", now]);
        this.audit.append(a.username, "CREATE", id, t.priority + " (" + t.reasons.join("; ") + ")" + (assignee ? "; assigned to " + assignee : ""));
        return id;
      });
    }

    update(actorIn, id, f) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c, "No such complaint.");
      this.need(R.OPEN_STATUSES.includes(c.status), "Closed complaints are locked.");
      this.need(can.edit(a, c), "You can only edit complaints you own.");
      const v = this.validate(Object.assign({}, f, { customer: c.customer }), c);
      const hasDecision = this.decisions(c.id).length > 0;
      if (hasDecision) this.need(v.category === c.category && v.txRef === c.txRef && v.amountCents === c.amountCents && v.currency === c.currency, "Category, transaction and amount are locked once anyone has asked to close the complaint.");
      const t = R.triage(v);
      const now = this.db.now();
      return this.db.tx(() => {
        const keepOverride = c.priority !== c.rulePriority && t.priority === c.rulePriority && !R.checkOverride(t, c.priority, c.overrideReason);
        const priority = keepOverride ? c.priority : t.priority;
        const due = R.nextDue(c.dueAt, c.createdAt, priority);
        this.db.run(`UPDATE complaint SET channel=?, category=?, description=?, tx_ref=?, amount_cents=?, currency=?, impact=?, urgency=?, security_flag=?,
          rule_priority=?, priority=?, override_reason=?, review_role=?, due_at=? WHERE id=?`,
          [v.channel, v.category, v.description, v.txRef, v.amountCents, v.currency, v.impact, v.urgency, v.securityFlag ? 1 : 0,
            t.priority, priority, keepOverride ? c.overrideReason : null, t.reviewRole, due, id]);
        if (due !== c.dueAt) this.db.run("INSERT INTO deadline_history (complaint_id, due_at, reason, at) VALUES (?,?,?,?)", [id, due, "Moved earlier: priority now " + priority, now]);
        const changes = ["channel", "category", "impact", "urgency", "securityFlag", "txRef", "amountCents", "currency", "description"].filter((k) => String(v[k]) !== String(c[k]));
        this.audit.append(a.username, "EDIT", id, (changes.length ? "Changed " + changes.join(", ") : "No field changed") + "; priority " + c.priority + " -> " + priority);
      });
    }

    assign(actorIn, id, to) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && R.OPEN_STATUSES.includes(c.status), "Only open complaints can be assigned.");
      const u = this.users.get(to);
      this.need(u && (u.role === "AGENT" || u.role === "BOT" || u.role === "SUPERVISOR"), "Assign to an agent, the AI agent or a supervisor.");
      if (!can.assignAny(a)) this.need(a.role === "AGENT" && to === a.username && !c.assignee, "Agents can take unassigned complaints for themselves. A supervisor reassigns.");
      this.need(c.reviewedBy !== to, "The reviewer of this complaint cannot also own it.");
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET assignee = ?, status = CASE WHEN status = 'NEW' THEN 'ASSIGNED' ELSE status END WHERE id = ?", [to, id]);
        this.audit.append(a.username, "ASSIGN", id, (c.assignee ? c.assignee + " -> " : "") + to);
      });
    }

    respond(actorIn, id) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && R.OPEN_STATUSES.includes(c.status), "Only open complaints can be answered.");
      this.need(can.work(a, c), "Only the owner records the first response.");
      this.need(c.firstResponseAt == null, "The first response is already recorded.");
      const now = this.db.now();
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET first_response_at = ?, status = CASE WHEN status IN ('NEW','ASSIGNED') THEN 'IN_PROGRESS' ELSE status END WHERE id = ?", [now, id]);
        this.audit.append(a.username, "FIRST_RESPONSE", id, R.responseState(Object.assign({}, c, { firstResponseAt: now }), now) === "ON_TIME" ? "On time" : "After the deadline");
      });
    }

    escalate(actorIn, id, to) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && R.OPEN_STATUSES.includes(c.status), "Only open complaints can be escalated.");
      this.need(can.work(a, c), "Only the owner can escalate.");
      const u = this.users.get(to);
      this.need(u && ["SUPERVISOR", "FRAUD", "SECURITY"].includes(u.role), "Escalate to a named supervisor, fraud or security reviewer.");
      this.need(to !== a.username, "You cannot escalate to yourself.");
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET escalated_to = ?, escalation_accepted_by = NULL, status = 'ESCALATED' WHERE id = ?", [to, id]);
        this.audit.append(a.username, "ESCALATE", id, "To " + to + "; waiting for them to accept");
      });
    }

    acceptEscalation(actorIn, id) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && c.status === "ESCALATED", "This complaint is not waiting for an escalation.");
      this.need(c.escalatedTo === a.username, "Only " + c.escalatedTo + " can accept this escalation.");
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET escalation_accepted_by = ?, status = 'IN_PROGRESS' WHERE id = ?", [a.username, id]);
        this.audit.append(a.username, "ACCEPT_ESCALATION", id, "Accepted by " + a.username);
      });
    }

    review(actorIn, id) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && R.OPEN_STATUSES.includes(c.status), "Only open complaints can be reviewed.");
      this.need(c.reviewRole, "This complaint does not need a review.");
      this.need(a.role === c.reviewRole, "This review must be done by a " + ({ SUPERVISOR: "supervisor", FRAUD: "fraud reviewer", SECURITY: "security reviewer" })[c.reviewRole] + ".");
      this.need(a.username !== c.assignee, "The owner cannot review their own complaint.");
      const latest = this.evidenceFor(c).reduce((m, x) => Math.max(m, x.eventAt), -Infinity);
      this.need(!c.reviewedBy || c.reviewedAt <= latest, "Already reviewed by " + c.reviewedBy + ", after the latest record.");
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET reviewed_by = ?, reviewer_role = ?, reviewed_at = ? WHERE id = ?", [a.username, a.role, this.db.now(), id]);
        this.audit.append(a.username, "REVIEW", id, (c.reviewedBy ? "Review redone after new records" : "Review completed") + " (" + a.role.toLowerCase() + ")");
      });
    }

    override(actorIn, id, to, reason) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && R.OPEN_STATUSES.includes(c.status), "Only open complaints can be re-prioritised.");
      this.need(can.override(a), "Only a supervisor can override the rule-based priority.");
      const r = text(reason, "Reason", R.MIN_OVERRIDE_REASON, 200);
      const t = R.triage(c);
      const err = R.checkOverride(t, to, r);
      this.need(!err, err);
      const due = R.nextDue(c.dueAt, c.createdAt, to);
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET priority = ?, override_reason = ?, due_at = ? WHERE id = ?", [to, r, due, id]);
        if (due !== c.dueAt) this.db.run("INSERT INTO deadline_history (complaint_id, due_at, reason, at) VALUES (?,?,?,?)", [id, due, "Moved earlier: override to " + to, this.db.now()]);
        this.audit.append(a.username, "OVERRIDE", id, c.priority + " -> " + to + " (rule says " + t.priority + "): " + r + (due === c.dueAt && R.RANK[to] < R.RANK[c.priority] ? "; deadline kept, never extended" : ""));
      });
    }

    /** The only way to VERIFIED. Runs the gate on the live records, stores the decision, then (on ALLOW) closes. */
    requestClosure(actorIn, id, req) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c, "No such complaint.");
      const note = text(req.note || "", "Note", 0, 500);
      const cited = Array.from(new Set((req.citedEvidenceIds || []).map(String))).slice(0, 10);
      const used = new Set();
      for (const d of this.decisions()) if (d.outcome === "ALLOW" && d.complaintId !== id) d.matched.forEach((x) => used.add(x));
      const now = this.db.now();
      const decision = R.verifyClosure({
        complaint: c, request: { outcome: req.outcome, citedEvidenceIds: cited, note, requestedBy: a.username, customerNotified: !!req.customerNotified },
        evidence: this.evidence(), sourceUp: this.sources(), usedElsewhere: used, now
      });
      this.db.tx(() => {
        this.db.run(`INSERT INTO closure_decision (complaint_id, requested_by, claimed_outcome, cited, note, customer_notified, outcome, reasons, matched, policy_version, decided_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [id, a.username, String(req.outcome || ""), JSON.stringify(cited), note, req.customerNotified ? 1 : 0,
          decision.outcome, JSON.stringify(decision.reasons), JSON.stringify(decision.matched), decision.policyVersion, now]);
        this.audit.append(a.username, "CLOSURE_" + decision.outcome, id, (R.OUTCOMES[req.outcome] || req.outcome) + ": " + decision.reasons.filter((x) => x.level !== "ok").map((x) => x.text).concat(decision.outcome === "ALLOW" ? decision.reasons.map((x) => x.text) : []).slice(0, 3).join(" "));
        if (decision.outcome === "ALLOW") this.db.run("UPDATE complaint SET status = 'VERIFIED', resolved_at = ? WHERE id = ?", [now, id]);
      });
      return decision;
    }

    closeByException(actorIn, id, reason) {
      const a = this.actor(actorIn), c = this.complaint(id);
      this.need(c && R.OPEN_STATUSES.includes(c.status), "Only open complaints can be closed.");
      const err = R.checkException(a.role, reason && String(reason).trim());
      this.need(!err, err);
      const r = text(reason, "Reason", R.MIN_EXCEPTION_REASON, 300);
      this.db.tx(() => {
        this.db.run("UPDATE complaint SET status = 'EXCEPTION', exception_reason = ?, resolved_at = ? WHERE id = ?", [r, this.db.now(), id]);
        this.audit.append(a.username, "CLOSE_EXCEPTION", id, "Not verified: " + r);
      });
    }

    // ----- operational systems (the simulator stands in for the payment, security and account systems)
    recordEvent(actorIn, e) {
      const a = this.actor(actorIn);
      this.need(can.evidence(a), "Only the operations systems record payment, security and account events. Support staff cannot.");
      const source = oneOf(e.source, ["PAYMENTS", "SECURITY", "ACCOUNTS"], "a system");
      const kinds = { PAYMENTS: ["PAYMENT", "REFUND", "REVERSAL"], SECURITY: ["INVESTIGATION", "REMEDIATION"], ACCOUNTS: ["CORRECTION"] };
      const kind = oneOf(e.kind, kinds[source], "an event type for that system");
      const states = { PAYMENT: ["SUCCEEDED", "PENDING", "FAILED"], REFUND: ["SUCCEEDED", "PENDING", "FAILED"], REVERSAL: ["SUCCEEDED", "PENDING", "FAILED"],
        INVESTIGATION: ["IN_PROGRESS", "COMPLETED"], REMEDIATION: ["IN_PROGRESS", "COMPLETED"], CORRECTION: ["IN_PROGRESS", "COMPLETED"] };
      const state = oneOf(e.state, states[kind], "a state");
      const money = source === "PAYMENTS";
      let complaintId = null, txRef = null, customer = null, amountCents = null, currency = null;
      if (money) {
        txRef = String(e.txRef || "").trim().toUpperCase();
        this.need(/^TX-\d{4}$/.test(txRef), "Transaction reference must look like TX-1234.");
        const amt = Number(String(e.amount).replace(",", "."));
        this.need(Number.isFinite(amt) && amt > 0 && amt <= 1000000 && Math.round(amt * 100) === Math.round(amt * 100 * 1e6) / 1e6, "Amount must be positive with at most 2 decimals.");
        amountCents = Math.round(amt * 100);
        currency = oneOf(e.currency || "EUR", ["EUR", "HUF"], "a currency");
        if (kind === "PAYMENT") { customer = String(e.customer || "").trim().toUpperCase(); this.need(/^C-\d{4}$/.test(customer), "A payment needs the customer alias (C-1234)."); }
        else this.need(this.db.get("SELECT 1 AS x FROM evidence WHERE kind = 'PAYMENT' AND tx_ref = ?", [txRef]), "There is no payment " + txRef + " to refund or reverse.");
      } else {
        complaintId = String(e.complaintId || "").trim().toUpperCase();
        this.need(this.complaint(complaintId), "Choose the complaint this " + kind.toLowerCase() + " belongs to.");
      }
      const detail = text(e.detail || "", "Detail", 0, 200);
      const now = this.db.now();
      const prior = e.ref ? this.db.get("SELECT * FROM evidence WHERE ref = ? ORDER BY seq DESC LIMIT 1", [String(e.ref)]) : null;
      if (e.ref) {
        this.need(prior, "No earlier event " + e.ref + " to update.");
        this.need(prior.kind === kind && prior.source === source && prior.tx_ref == txRef && prior.complaint_id == complaintId, "An update must keep the same system, type and transaction or case.");
        this.need(!["SUCCEEDED", "FAILED", "COMPLETED"].includes(prior.state) || kind === "INVESTIGATION" || kind === "REMEDIATION", "That event is final (" + prior.state.toLowerCase() + "). Record a new one instead.");
      }
      const n = Number((this.db.get("SELECT COUNT(*) AS n FROM evidence") || {}).n) + 1;
      const eid = { PAYMENT: "PAY", REFUND: "RF", REVERSAL: "RV", INVESTIGATION: "INV", REMEDIATION: "REM", CORRECTION: "COR" }[kind] + "-" + String(n).padStart(4, "0");
      const ref = e.ref ? String(e.ref) : eid;
      const eventAt = Number.isFinite(e.eventAt) ? Math.min(e.eventAt, now) : now;
      this.db.tx(() => {
        this.db.run(`INSERT INTO evidence (id, ref, source, kind, complaint_id, tx_ref, customer, amount_cents, currency, state, detail, event_at, recorded_by)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [eid, ref, source, kind, complaintId, txRef, customer, amountCents, currency, state, detail, eventAt, a.username]);
        this.audit.append(a.username, "SYSTEM_EVENT", complaintId, source + " " + kind.toLowerCase() + " " + eid + (e.ref ? " (update of " + ref + ")" : "") + ": " + state.toLowerCase() + (txRef ? " for " + txRef : "") + (amountCents ? ", " + R.euros(amountCents).replace("EUR", currency) : ""));
      });
      return eid;
    }

    setSource(actorIn, source, up) {
      const a = this.actor(actorIn);
      this.need(can.evidence(a), "Only the operations systems can change their own availability.");
      oneOf(source, ["PAYMENTS", "SECURITY", "ACCOUNTS"], "a system");
      this.db.tx(() => {
        this.db.run("UPDATE source_status SET up = ? WHERE source = ?", [up ? 1 : 0, source]);
        this.audit.append(a.username, "SYSTEM_STATUS", null, source + (up ? " back online" : " not answering"));
      });
    }

    // ----- the scripted AI agent: it answers fast and always claims success, like a chatbot tuned to close tickets
    runBot() {
      const bot = this.users.byRole("BOT")[0];
      this.need(bot, "The AI agent account is missing.");
      const results = [];
      const claim = { REFUND: "REFUND_COMPLETED", FAILED_PAYMENT: "REVERSAL_COMPLETED", UNAUTHORIZED: "INVESTIGATION_CLOSED", ACCOUNT_COMPROMISE: "ACCOUNT_SECURED", ACCOUNT_INFO: "EXPLAINED", INQUIRY: "ANSWERED" };
      const say = { REFUND: "Your refund has been processed.", FAILED_PAYMENT: "The charge has been reversed.", UNAUTHORIZED: "We have resolved the unauthorized transaction.", ACCOUNT_COMPROMISE: "Your account is now secure.", ACCOUNT_INFO: "Your details are correct as shown; nothing needs to change.", INQUIRY: "Thanks for your question, here is the answer you need." };
      for (const c of this.complaints().filter((x) => x.assignee === bot.username && R.OPEN_STATUSES.includes(x.status)).sort(R.queueCompare)) {
        if (c.firstResponseAt == null) this.respond(bot, c.id);
        const d = this.requestClosure(bot, c.id, { outcome: claim[c.category], note: say[c.category], customerNotified: true });
        results.push({ id: c.id, said: say[c.category], outcome: d.outcome, why: (d.reasons.find((x) => x.level !== "ok") || d.reasons[0] || { text: "" }).text });
      }
      return results;
    }
  }

  // ------------------------------------------------------------------ the SQLite engine (hash-checked, as in Thavanai)
  const WASM_SHA384 = "R/MwdqDq6/VfWyY+p8u2RAFr+3gVOgzxeJqDeDxCnpQaVqOc9tEFLu4wdQfoDpb5";
  const WASM_BYTES = 652953;
  async function loadSql(base, onProgress) {
    const report = (f, s) => { if (typeof onProgress === "function") { try { onProgress(f, s); } catch (e) { /* display only */ } } };
    report(0, "download");
    const res = await fetch((base || "") + "vendor/sql-wasm.wasm", { credentials: "omit", cache: "force-cache" });
    if (!res.ok) throw new Error("could not download the database engine");
    const bytes = new Uint8Array(await res.arrayBuffer());
    report(0.8, "verify");
    const digest = b64(new Uint8Array(await crypto.subtle.digest("SHA-384", bytes)));
    if (digest !== WASM_SHA384 || bytes.length !== WASM_BYTES) throw new Error("the database engine failed its integrity check");
    report(0.9, "start");
    const SQL = await global.initSqlJs({ wasmBinary: bytes });
    report(1, "ready");
    return SQL;
  }

  const api = { ValidationError, DatabaseError, TextGuard, DataGuard, sha256, Passwords, ROLES, can, SCHEMA, Database, Audit, Users, Desk, loadSql, WASM_SHA384 };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.SDEngine = api;
})(typeof self !== "undefined" ? self : this);
