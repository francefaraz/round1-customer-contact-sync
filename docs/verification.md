# Verification record

The code is a rule demonstration against a fake CRM. These checks do not establish Salesforce compatibility, five-million-record throughput or a production 30-second SLA.

## Verified locally

- `npm install`: installed the pinned development-only TypeScript compiler and Node types. No runtime dependencies.
- `npm test` on Node.js 24.14.1: 14/14 passing after the pacing/generation fixes.
- `npm run demo` on Node.js 24.14.1: every printed rule check passed, without the earlier timer warning.
- Compiled tests on Node.js 20.19.0: 14/14 passing.
- Compiled demo on Node.js 20.19.0: every printed rule check passed, including the real child-process restart.
- Fresh clone from the full-history Git bundle: `npm install --no-audit --no-fund` followed by `npm run demo` completed successfully. The new checkout built from TypeScript and passed every printed rule check without relying on this workspace's `node_modules` or `dist`.

## What the checks cover

Duplicate identity and mutated duplicates; stale same-field events and older unrelated fields; same-side/opposite-side edits and retained losers; exact echoes and late-echo safety; no CRM-only bounce; conditional-write race recovery; immutable retry identity after a committed write's response is lost; a newer edit during an in-flight write; missed-event history replay and persisted cursor; pending work surviving an actual child-process exit while the CRM stays down; 429 cooldown; shared rolling-second rate caps; real paced HTTP requests; deterministic ties, null clears and invalid-field rejection.

Most merge/network tests use an injected virtual pacing clock to finish quickly. A separate test uses the real timer/HTTP path with a cap of four requests/s. The demo uses eight requests/s. No test waits six hours; the outage scenario is injected.

## Observed and corrected during development

The initial test runner hit a sandbox `spawn EPERM`, so local process/network verification was rerun with the required execution permission. The first 13 checks passed. The initial demo exposed a tiny negative-delay timer warning; the remaining-delay calculation was corrected. A generation regression test was added, bringing the final suite to 14. The capacity calculation was revised to include reconciliation queries; see `docs/decisions.md`.

## Remaining human checks

Confirm the final chat export includes the last working reply and any other AI conversations. Confirm interviewers can access the repository. Read and understand the design before the ten-minute walkthrough. Deliver by Reply All on the original email thread.
