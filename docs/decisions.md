# Decision log

These are implementation decisions made while working, not a reconstructed conversation or evidence of candidate review.

## Initial design decisions

1. Treat the design as the main deliverable. Add a small runnable TypeScript proof of the rules, with no real Salesforce dependency.
2. Resolve conflicts per field. A record-wide last-write-wins replacement would lose unrelated edits.
3. Keep every valid distinct change in an append-only logical audit history, including changes that lose the current-value comparison.
4. Use a transactional outbox: a portal edit and the obligation to sync must commit together.
5. Do not rely on webhook retries for six-hour recovery. A latest-record snapshot cannot reconstruct intermediate changes, actors and times. Require a retained change log and name that dependency explicitly.
6. Make remote read/compare/write and retry identity explicit assumptions. The fake CRM models these capabilities; it is not evidence that the client's Salesforce configuration supplies them.
7. Preserve a local repository isolated from the unrelated Git repository at the drive root. Use the existing configured Git author; do not rewrite or backdate commits.

## Questions still needing client confirmation

Can the existing Salesforce deployment provide a complete, replayable field-change log, conditional writes, recoverable idempotent creates and reliable integration-write correlation? What is the clock skew bound, actual edit distribution, and permitted audit retention? The design describes consequences if these assumptions fail.

## Review after the first passing demo

- The first capacity draft counted GET/PATCH but undercounted reconciliation queries. Reduce the assumed peak from 10/s per side to 5/s per side and budget four requests per job. This is a workload assumption, not an observed client rate. Recalculate recovery using 864,216 call-equivalents and 50/s spare capacity.
- The initial worker confirmed each write with an extra GET. Complete only the exact unchanged local generation on successful CAS instead; a newly arrived portal edit stays dirty. Add a dedicated in-flight edit regression check.
- Fix a pacing timer race where two successive clock reads could produce a tiny negative delay. Reject fractional rate settings so the rolling-second cap has an unambiguous integer meaning.
- The thirteen initial tests passed; the first demo also passed but exposed the timer warning. Keep that wrong turn in history rather than presenting the implementation as correct on the first attempt.
