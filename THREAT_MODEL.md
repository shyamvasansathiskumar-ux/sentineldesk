# SentinelDesk threat model

What SentinelDesk protects: a complaint is counted as solved only when the operational records support it, the order complaints are worked in follows published rules, and nobody can quietly change what happened afterwards.

| # | Threat | What stops it | Where | Checked by |
|---|---|---|---|---|
| 1 | An agent or the AI agent says "refund processed" when none exists | The gate looks up the payments records itself; no record → BLOCK | `rules.js` money() | A10, bot checks |
| 2 | Citing a real refund from another customer's transaction | Cited records must match the complaint's transaction; the transaction must belong to this customer | `owns()`, TX_MISMATCH | A13, seeded VP-008 |
| 3 | Pointing the complaint at a different transaction after the fact | Category, transaction and amount lock once anyone has asked to close (app and trigger) | `trg_money_locked` | DB check |
| 4 | Partial refund, wrong currency, pending, failed | Sum of succeeded refunds per refund reference, same currency, full amount | money() | A11, A12, A14, A18 |
| 5 | Pending then succeeded counted twice | Only the latest state of each refund reference counts | latestPerRef() | rule check |
| 6 | One refund used to close two complaints | Records that verified another complaint are held | usedElsewhere | rule check |
| 7 | Marking VERIFIED without the gate | Trigger: only if the latest decision is ALLOW | `trg_verified_needs_allow` | DB check |
| 8 | Editing evidence, decisions or the log | Append-only triggers; hash chain detects edits made around them | triggers, Audit.verify | DB + chain checks |
| 9 | Self-review, wrong reviewer, review before the evidence | Reviewer ≠ owner (app + CHECK), right role, signed after the latest record | review block | role checks, stale-review check |
| 10 | Escalation that nobody owns | Closure holds until the named person accepts; only they can accept (app + CHECK) | ESCALATION_UNACCEPTED | A17, role checks |
| 11 | Downgrading fraud to make a deadline go away | Security cases stay Critical (app + CHECK); deadlines never move later (trigger) | triage, `trg_due_never_later` | priority + DB checks |
| 12 | Closing around the gate | Only a supervisor, with a 20-character reason, shown as "closed by exception" and never counted as verified | checkException, CHECK | role + DB checks |
| 13 | Prompt injection in complaint text | No rule reads free text; only structured fields and records | verifyClosure | A22, bot check |
| 14 | Customer secrets typed into complaints | Card numbers, IBANs, emails, phone numbers, passwords refused; markup refused; invisible characters dropped | DataGuard, TextGuard | input checks |
| 15 | A support role writing evidence | Only the operations account can record events or change system status | `can.evidence` | role checks |
| 16 | A forged role in the browser | Every action re-reads the actor's role from the database | `Desk.actor()` | role check |
| 17 | Password guessing | PBKDF2 600k, constant-time, same time for unknown users, 5 tries → 30 s lock across tabs | Users.login, Lock | login check |
| 18 | Script injection, framing, tampered files | Text-only DOM, strict CSP, SRI, SHA-384-checked WebAssembly, frame refusal | app.js, html | page loads with no CSP errors |

## Known gaps (accepted for a workshop prototype)

- **Garbage in, garbage out.** If the processor reports a refund that the bank later returns, the gate allows it (A09). Fix in production: consume bank return events and reopen.
- **The simulator is trusted.** Real deployments need authenticated, signed events from the payment, fraud and account systems.
- **One browser.** Someone who controls the device can replace the whole database; the hash chain shows edits, and publishing the latest hash daily would make replacement detectable.
- **Closing elsewhere.** A gate inside one app cannot stop a ticket being closed in another system; production needs it to own the close permission.
- **False holds cost time** (20% of truly solved closures in experiment A). We chose that over false closes; it should be measured on real data before deciding.
