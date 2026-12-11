# Ten-minute interview walkthrough

Use this as a speaking guide, not a script to claim work you have not understood. Open `docs/design.md` and the code during practice. State assumptions as assumptions.

## 0:00–1:30 — What we are solving and what is unknown

Salesforce and the portal each own their database. We own only the portal side. Both systems can create or update customers and contacts. Healthy sync must finish within 30 seconds, and all historical edits, including losing edits, must remain available.

I assumed five portal edits and five CRM edits per second at peak. Five million records is storage size, not an edit rate. I also need complete replayable change history, conditional writes and reliable integration-write correlation from the existing client setup. A latest-state query alone cannot recover all the edits missed during six hours.

Be ready to explain what changes if each assumption is false: section 1 of the design lists that explicitly. These are open client questions, not verified Salesforce capabilities.

## 1:30–2:30 — Who calls whom

Draw the diagram from section 2. Salesforce calls our webhook over HTTPS. Portal users call our API. Our worker calls Salesforce's record API and the assumed history/read interfaces. There is no shared database over the network. API and worker are one service with Postgres as the durable boundary.

In the demo, localhost HTTP replaces HTTPS and a synced atomic JSON file replaces a Postgres transaction. Neither a real Salesforce account nor Docker is required.

## 2:30–4:00 — Which edit wins and what is kept

Explain phone versus city first. Whole-record replacement would lose one of those changes; per-field versions preserve both. For two phone edits compare `(occurredAt, source rank, eventId)`. The source tie-break is a business choice and does not prove chronology.

CRM time comes from `occurredAt`; portal actor/time come from the verified server session and database. Every distinct valid change is audited even if it loses. A late older event may add a previously unseen city without reverting the newer phone.

## 4:00–5:30 — Duplicates, loops and racing network requests

Unique source/event ID gives duplicate safety. Reused identity with different contents is rejected. Portal updates and outbox obligations commit together.

Before calling CRM, persist an operation ID and its exact payload/original field versions. A returned echo reuses those versions and creates no new user change. An integration actor alone is not enough to identify an echo.

Read the remote revision and ingest history through that read's watermark before a conditional PATCH. A 412 means a race: reread and recompute. A timeout means the outcome is unknown: retry the same operation identity. Otherwise a create retry could duplicate a customer or overwrite unseen history.

## 5:30–7:30 — Outage and the division

Show the actual arithmetic rather than just the answer:

```text
6 hours = 21,600 seconds
5 portal edits/s × 21,600 = 108,000 portal edits
5 CRM edits/s × 21,600 = 108,000 CRM edits
216,000 possible record jobs × 4 calls/job = 864,000 calls
+ 216 conservative bulk recovery pages = 864,216 calls

100 calls/s cap - 50 calls/s live work/retry allowance = 50 calls/s spare
864,216 / 50 / 60 = 288.072 minutes, about 288.1 minutes
```

The four calls include reconciliation, GET and PATCH; retries count too. It is a conservative model under the chosen load envelope, not a load-test measurement. Do not claim six hours of backlog disappears in thirty seconds. Retained history must outlive outage plus recovery. If live request demand reaches capacity, no spare capacity exists to drain old work.

The demo's pacing adds 1ms per start interval; its effective rate at a configured cap of 100 is ~90.9/s. Its corresponding recovery model is ~352.1 minutes with 50/s live work. Know this distinction if asked.

## 7:30–9:00 — Show the executable proof

Run `npm run demo`. Point to the printed duplicate, older-event, loop, child-process restart, missed-event replay and cap checks. Then mention `npm test` checks CAS races, late echoes, lost responses, 429s and a new portal edit arriving during an in-flight write.

If interrupted, show the relevant test in `src/test/sync.test.ts` and the merge in `src/model.ts`. The demo uses a low cap so pacing is visible. It does not actually wait six hours; it injects an outage and missed changes.

## 9:00–10:00 — Monitoring, exclusions and honest limits

Watch oldest unsynced edit age, all egress starts in a rolling second, and replay lag/retention headroom. Give their thresholds from section 11.

The program is a rule demonstration, not a deployable Salesforce service. It has no UI, real login, real Salesforce adapter, Postgres deployment, automatic background retry scheduler or scale benchmark. The design calls these boundaries out so the executable is not mistaken for a production claim.

## Questions to rehearse

| Interview question | Key point to explain |
|---|---|
| Why not compare one record timestamp? | An older event on a different field can still be valid. |
| Is last-write-wins enough? | Only with an explicit order rule, per-field merge, kept losing history and remote convergence. |
| Why not use received time? | Network reordering would make old edits appear new. |
| What if clocks disagree? | Deterministic order still converges but may not reflect real-time recency; ask for a business rule. |
| Why not just retry webhooks? | The brief explicitly allows some never to arrive. |
| Why is a latest snapshot insufficient? | Intermediate values, actors and timestamps cannot be reconstructed. |
| What if PATCH committed but the response was lost? | Recover/retry the same persisted identity; do not blindly make a new operation. |
| Why is the outbox transactional? | A successful portal save cannot lose its sync obligation on a crash. |
| Can you guarantee 30s with unbounded retries? | No; state and monitor the bounded healthy latency/load envelope. |
| What did the AI get wrong? | The first request budget omitted reconciliation and the first demo showed a timer warning; both were corrected and left in the actual history. |

Before submitting, read the design and challenge any assumption you disagree with. Do not fabricate a candidate pushback conversation merely to satisfy the evaluation language.
