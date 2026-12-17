# SentinelDesk

[![tests](https://github.com/shyamvasansathiskumar-ux/sentineldesk/actions/workflows/tests.yml/badge.svg)](https://github.com/shyamvasansathiskumar-ux/sentineldesk/actions/workflows/tests.yml)

**A closed ticket should mean a solved problem.**

A complaint desk for Velmora Pay, a fictional fintech. It puts complaints in order by published rules, and it will not let anyone, human or AI, mark a complaint solved until the payment, security or account records show that it is.

Built for the IBS *Vibe Coding | AI in Business* workshop (Budapest, December 2026), Challenge D: customer service. Synthetic data only.

- `index.html`: the project page
- `app.html`: the app. Sign in with any demo account shown on the sign-in screen.
- `tests.html`: 105 loophole checks, run live in your browser

SQLite runs as the pure-JavaScript build of sql.js, so the app works anywhere a page can run script, including sandboxed viewers that block WebAssembly.

The look is the Thavanai design system: Bricolage Grotesque, Public Sans and Martian Mono, glass panels, a loader whose log lines are real start-up steps, and motion from GSAP and three.js on the project page. Every animation stops under `prefers-reduced-motion`.

## Problem statement (Deliverable 1)

Customer support managers at Velmora Pay, a fictional fintech, rely on agents and an AI chatbot to prioritise complaints and mark them resolved. A ticket can be closed as "refund processed" when no refund exists, so unresolved money problems are counted as solved and urgent fraud cases can wait behind routine questions. We built SentinelDesk, a complaint desk that prioritises by transparent rules and accepts a resolution only when the payment, security or account records support it. **KPI: false-resolution acceptance rate** (unsolved complaints accepted as solved ÷ all unsolved closure attempts), measured on labelled synthetic cases.

## What the challenge asked for, and where it is

| IBS requirement (Challenge D) | In SentinelDesk |
|---|---|
| Add and update complaints | Queue → *Log a complaint*; case page → *Edit details*, assign, escalate, reply, close |
| Clearly labelled rule-based priority | Impact × urgency matrix + security rule, with the reasons shown on every case; *Rules* page; "rules, not AI" stated on screen |
| Filters | Queue: search, status, priority, category, owner, first-reply state |
| Counts by status | Queue chips, Home bar chart and tiles, all computed from the raw rows |
| 25 synthetic complaints | Seeded on first open (`assets/js/seed.js`); *Reset the demo* restores them |
| Working, not a mockup | SQLite in the browser, saved in IndexedDB, 105 automated checks |

## What makes it more than a ticket list

1. **The closure gate** (`assets/js/rules.js` → `verifyClosure`). Only the owner can ask to close. The gate looks the records up itself (it does not trust a citation) and answers ALLOW, HOLD or BLOCK with every reason. For a refund: the transaction must exist and belong to this customer; refunds that succeeded must add up to the full amount in the same currency; pending holds; failed, partial, other-transaction or other-currency blocks; more than claimed holds. Security cases need a completed investigation or remediation plus a reviewer from the right team who is not the owner, signed after the latest record.
2. **Rules that hold even if the app is bypassed.** The database refuses: a VERIFIED status without an ALLOW decision, moving a deadline later, rewriting the first-reply time, changing the transaction after a closure attempt, a security case below Critical, an override or exception without a reason, self-review, editing or deleting evidence, decisions or the audit log, and editing a closed complaint.
3. **Roles.** Agents, supervisor, fraud and security reviewers, and an operations-systems simulator (the only account that can write payment, security and account records). The AI agent (Vela, scripted) cannot sign in; a supervisor runs it.
4. **Hash-chained audit log.** Every action, with the SHA-256 of its content and of the entry before it. The checks drop the database's protections on a copy, edit an entry, and confirm the chain catches it.
5. **Measured, not illustrated.** The *Experiments* page runs both experiments live.

## Results (synthetic, controlled)

**A. Closure gate vs closing by status change**: 25 closure requests, labelled by hand (15 truly solved, 10 not) before the gate ran.

| | Unsolved accepted (false acceptance) | Solved held back (false block) |
|---|---|---|
| Closing = status change | 10 of 10 (100%) | 0 of 15 (0%) |
| SentinelDesk gate | 1 of 10 (10%) | 3 of 15 (20%) |

The gate's misses, kept on purpose: A09 the processor says the refund succeeded but the bank returned it (the gate can't see what the processor can't); A23 payments system down (held, not guessed); A24 refund paid before the complaint (a person confirms); A25 wrong team signed off.

**B. Priority vs first come, first served**: the same 25 complaints, 2 agents. First replies late: 2 of 25 (both Critical) → 0. The cost: the longest wait for a Low complaint grows from 151 to 235 minutes (still inside its 48 h target), and average wait goes from 80 to 103 minutes.

## Run it

Any static web server, for example:

```bash
python3 -m http.server 8000      # then open http://localhost:8000
node tests/run-selftest.js        # the same 105 checks in node
```

Opening the files directly (`file://`) does not work, because the browser blocks loading the database engine that way.

## Security of the page itself

Strict Content Security Policy (no inline or third-party scripts, no network calls, no WebAssembly), Subresource Integrity on every script and stylesheet (`tools/sri.py`), frame protection, `no-referrer`. Passwords: PBKDF2-HMAC-SHA256, 600,000 iterations, constant-time compare; unknown users take as long as wrong passwords; 5 wrong attempts lock sign-in for 30 seconds across tabs. Free text refuses markup, card numbers, IBANs, emails, phone numbers and passwords, and drops invisible characters.

## Limits

A workshop prototype: fictional company, synthetic data, simulated operational systems, one browser. The gate is only as good as the records it reads, and it cannot stop a ticket being closed in another system. The rules are ours, not a legal standard. See [THREAT_MODEL.md](THREAT_MODEL.md).

Third-party licences are in [`licenses/`](licenses/). Code: MIT.
