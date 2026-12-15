# SentinelDesk: team one-pager

Read this before the presentation. Everyone should be able to answer every question below.

## The problem statement (submit this)

Customer support managers at Velmora Pay, a fictional fintech, rely on agents and an AI chatbot to prioritise complaints and mark them resolved. A ticket can be closed as "refund processed" when no refund exists, so unresolved money problems are counted as solved and urgent fraud cases can wait behind routine questions. We built SentinelDesk, a complaint desk that prioritises by transparent rules and accepts a resolution only when the payment, security or account records support it. We know it works if the false-resolution acceptance rate falls in a controlled test on labelled synthetic cases: it fell from 100% to 10%.

## The 3-minute demo

1. **Sign in as gabor.n** (supervisor). Home: 5 Critical open, overdue first replies, held or blocked closures. "Every number here is counted from the raw records."
2. **Queue**: filter by priority, show counts by status. Open a Critical case: *Why this priority* shows the rule. "Rules, not AI."
3. **AI agent**: run Vela. It tells every customer "done". The gate blocks the EUR 500 refund (no refund exists), allows the EUR 42 one (it really was refunded), blocks the "account secure" claim.
4. **Sign in as ops.sim** → Systems → record a REFUND for TX-4101, EUR 500, succeeded. **Sign in as gabor.n**, reassign VP-014 to anna.k. **Sign in as anna.k**, open VP-014, *Ask the gate to close* → ALLOW, verified. Home: verified count went up.
5. **Experiments**: 100% → 10% false acceptance, and the cost (20% held for a person). Then **Checks**: 105 of 105.

## Questions the instructor may ask

- **Where is the AI?** The AI agent is the thing being checked. AI helped us write the code. The priority and the gate are fixed rules on purpose: you can explain every decision, and the same inputs always give the same answer.
- **Why not let an AI decide if it's solved?** Text can't prove money moved. Only the payments record can.
- **Isn't this what Zendesk or Jira already do?** They do priority matrices and SLAs. Checking a claimed outcome against an independent system before it counts as closed is the part we focused on. We don't claim nobody else does it.
- **What if the records are wrong?** Then the gate is wrong too (case A09). Holding when a system is down is deliberate.
- **Doesn't it slow agents down?** 3 of 15 real fixes were held for a person in our test. A false hold costs minutes; a false close costs a customer their money.
- **Can a supervisor just close it anyway?** Yes, with a written reason. It shows as "closed by exception" and never counts as verified.

## Who does what (fill in)

- Business case, problem statement, KPI: ______
- Rules and test cases (what counts as solved): ______
- Demo and presentation: ______
