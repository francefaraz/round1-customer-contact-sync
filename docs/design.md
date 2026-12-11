# Two-way sync of customers and contacts

## 1. Assumptions and questions before locking the design

The brief specifies five million records, a 30-second healthy-system sync bound, 100 Salesforce API requests/second including retries, and a six-hour outage. It does not specify the capabilities needed to recover every lost historical change. This is a conditional design; the following assumptions require confirmation against the existing client deployment. They do not propose changing Salesforce.

| Question | Chosen assumption | If the answer differs |
|---|---|---|
| How many edits? | Peak 5 portal edits/s plus 5 CRM edits/s, sustained through the outage; quiet period 1/s on each side. One edit may change several fields. | Recompute call budget, disk and drain time. Above capacity, the 30-second guarantee needs lower demand, batching or a changed API allowance. |
| Delta or full-record webhook? | `changedFields` contains only fields actually edited, with explicit `null` meaning clear. Missing means untouched. | A full snapshot requires an authoritative changed-field mask or per-field revisions/history. Do not assign its timestamp to every field: that overwrites unrelated edits. Quarantine unsupported full snapshots. |
| Can missing historical edits be recovered? | Existing CRM offers a durable, ordered, paginated change log, retaining at least 48 hours, including every field delta, actor, original time, event ID and integration-write correlation. A cursor is an exclusive stable sequence, not a timestamp. | A changed-record query recovers current state only. Without retained historical events we cannot promise all intermediate history; report the requirement gap rather than claim no loss. |
| Can remote writes race or time out? | Existing API/adapter supports atomic conditional PATCH against an opaque record revision, and a stable operation identity whose result can be recovered after an ambiguous timeout. Creates can be found/retried by a unique external identity. | Unconditional writes can overwrite unseen edits; blind create retries can duplicate records. Require existing equivalent capabilities or explicitly weaken these guarantees. |
| Can our write be recognized on return? | A native write receipt/change identifier or reliable existing correlation lets the adapter associate every integration event with its persisted operation. Fake CRM exposes `operationId`. | Actor identity and value equality alone are insufficient. Without exact correlation, clock-based echo classification is unsafe; this is a rollout blocker for the stated protocol. |
| What decides time/order? | CRM `occurredAt` is immutable source commit time; clocks are UTC and within 1 second. Portal time and actor are assigned by our server/database and authenticated session. | Deterministic convergence remains possible with the comparison rule, but its result may not match real-time recency. Use a business priority rule if clock quality is unacceptable. |
| Two portal users edit one field? | Both accepted edits enter history. The server orders them under a record lock; later server time wins, with deterministic ties. Return the winning value and conflict notice if a stale form's base version changed. | A business requirement to reject stale saves needs an explicit optimistic-lock response and resubmission workflow. |
| IDs and relationships? | Portal uses UUIDs and a mapping to CRM IDs. Customer and owner references are validated; existing users/owners have a configured identity mapping. | Add identity resolution before contact sync. Independently created similar people are not automatically deduplicated by email. |
| Availability envelope? | Webhook delivery or recovery polling, DB commit, network latency and edit bursts have bounded healthy latency; retry/CAS amplification fits the budget below. | Merely having an API online cannot guarantee 30 seconds under unlimited latency or adversarial concurrent writes. Alert and report the breached envelope. |

No assumption above is a claim about a standard Salesforce endpoint. The fake defines an adapter contract to test the algorithm. The real adapter must map to already available official Salesforce operations and configured history; those capabilities must be verified before implementation/rollout.

## 2. Systems, callers, interfaces and network boundary

```text
Sales user --> Salesforce + its private database
                    |
                    | HTTPS POST /webhooks/salesforce
                    v
Portal user --> Portal service ------------------> Postgres
               (API + worker in one deployment)       ^
                    |                                 |
                    +-- durable outbox / audit --------+
                    |
                    +-- HTTPS record create / PATCH --> Salesforce
                    +-- HTTPS read + change-log query -> Salesforce
```

Choose one service containing API handlers and worker roles; a Postgres transaction is their durable boundary. No in-memory-only handoff and no extra broker for this volume. Scale API replicas if needed; elect/lease one global egress dispatcher so their combined calls obey the cap. Sales users never call the portal directly. Portal users never call Salesforce directly. Databases are never shared across the internet.

Our webhook interface accepts the brief's envelope: `eventId`, `recordId`, `objectType`, `occurredAt`, `changedBy`, `changedFields`. Adapter metadata adds `revision`, replay `sequence`, and optional integration `operationId`: respectively conditional-write safety, gap recovery, and echo identity. Authenticate the sender, verify the signature over raw bytes where supported, validate field allowlists/types/size, then apply atomically; acknowledge only after commit. Invalid input never changes records or advances the cursor. Return a retryable server error on storage failure.

`POST /portal/edits` takes object type, local record ID, delta, request ID and optional base field versions. Ignore client `editedBy` for authorization: derive actor from the authenticated session. The transaction supplies server `occurredAt`, event UUID and order. The response includes current fields, winning versions, accepted event ID and sync-pending status.

Outbound adapter contract: read a record plus opaque revision and log watermark; PATCH only changed canonical values with expected revision and immutable operation identity; idempotent create/upsert by external identity; read change pages after an exclusive sequence up to a stable watermark. All reads, writes, recovery pages and retry attempts share the rate limiter. The optional demo implements this contract over local HTTP; production uses official APIs over HTTPS.

## 3. Subproblems and build order

1. **Can all edits be observed and ordered?** Settle change-log retention, source timestamps and field deltas first. Otherwise no component can deliver the history guarantee.
2. **Which field value wins?** Implement a pure deterministic merge and audit losing edits before adding network work.
3. **Can a save lose its sync obligation?** Add one transaction containing record update, history and outbox insertion.
4. **Can deliveries repeat or reorder?** Add unique event IDs and replay-safe field comparisons.
5. **Can a network write race or have an unknown result?** Add remote revision checks and persisted operation identity, then exact echo correlation.
6. **Can work survive and recover within capacity?** Add disk-backed leases/retries, a shared limiter and change-log replay, then measure the healthy-latency envelope.

The weekend program follows these rules with a single-process file transaction substitute. Production Postgres schema and deployment are design work, not a shipped service.

## 4. Data stored

| Table | Key data / purpose |
|---|---|
| `records` | `(object_type, local_id)`, unique CRM mapping, JSON/current allowlisted fields, local row version. Customers: name, status, owner. Contacts: fullName, phone, email, city, owner, customerId. |
| `field_versions` | Record + field primary key; winning `(occurredAt, source, eventId)`, value and actor. At most nine allowed field names across the two object types. |
| `events` / `field_history` | Unique `(source, eventId)` plus original delta, time, actor, receipt time, per-field versions and merge result. Append every distinct valid edit even if stale; never erase a loser. Retain both source event and canonical comparison metadata for echoes. |
| `outbox` | Durable work per record, status, attempt count, next attempt, lease owner/expiry. Save an immutable operation payload and operation ID before each remote attempt; reuse that ID for an unknown result. |
| `sync_receipts` | Operation ID, exact field payload, original winning versions, resulting native CRM event/revision. Keep enough to classify delayed echoes, not just the last update. |
| `sync_checkpoints` | Exclusive applied log sequence, recovery watermark, last success, shared limiter/cooldown state. Advance only in the transaction that applies the full page. |

Index current records by CRM ID, contacts by customer ID, events uniquely by source/event ID, audit by record/time, and pending outbox by due time/status. Partition audit by month; do not expire required history just because an event is no longer current. Cursor/event dedupe retention must cover replay plus delayed deliveries; archive rather than silently delete mandatory history.

Capacity estimate, not a benchmark: five million records at roughly 2 KB for current values, field metadata and primary indexes is about 10 GB before DB overhead/replicas/backups. At sustained peak 10 edits/s, 1 KB per human audit event is `10 × 86,400 × 1 KB = 0.864 GB/day` raw. Integration receipts can roughly double event volume; with indexes/overhead budget ~3.5 GB/day and define archive/retention with the client. Six hours adds 216,000 human events (~216 MB raw), plus integration receipts; reserve at least 2 GB for the outage window alone. A five-million-row scan is not part of normal event processing.

## 5. Inbound path: webhook to database

Validate/authenticate before any record mutation. In one transaction lock the record (or create its mapping), insert the unique source/event ID and original audit delta, classify an exact integration echo, merge each edited field using section 7, update the record, and mark the record dirty when its canonical value may differ from CRM. A duplicate insert returns success without repeating history or work. Customer/contact dependency failures remain durable unresolved work with an alert; do not silently drop them.

Inbound human events may require an outbound **correction** when the CRM is currently showing a losing edit. Queue record work, not a blind retransmission of every webhook. A worker first compares remote values to canonical values; if they already match, no write is made. Integration echoes use the persisted operation's original versions; they do not become newer human edits and do not themselves generate corrective work.

After commit return 2xx. Crash before commit means Salesforce can redeliver; crash after commit before response produces a harmless duplicate. Replay pages call the same merge logic. Webhooks do not advance the replay checkpoint because delivery is not ordered or guaranteed contiguous.

## 6. Outbound path: portal edit to Salesforce

Under a record lock, validate the authenticated edit, assign database UTC time/event ID, append history, merge and mark durable outbox work in the same transaction. Return success only after commit. A transaction cannot save current data without also saving the obligation to sync it.

Worker leases due work. Recover/consume change-log pages, then GET the CRM record and replay through that read's log watermark before deciding a patch. This prevents an unobserved remote edit from being overwritten and lost from history. Compare the latest canonical fields with the read's current fields. Send only differing fields; avoid whole-record replacement. Persist an immutable operation (expected native revision, delta, original field versions, operation ID), then attempt a conditional write. A stale revision (412) changes no remote data: discard that unsent/definitively rejected attempt, reread, replay, recompute and use a new operation ID. An ambiguous timeout reuses the same operation ID and payload until its outcome is known.

Every attempt takes a limiter slot, including reads and retries. 429 honors `Retry-After` with a global cooldown and keeps work. Retry network/5xx with exponential delay and jitter capped at 30s; after repeated failure open a circuit and probe rather than hammer for six hours. Permanent validation/auth failures remain visible blocked work; page an operator. Do not mark them synced.

Complete only the leased generation. A newer portal edit arriving while an old payload is in flight stays dirty; the next compare sends its current winner. Creates use a persistent external UUID and recoverable idempotent create. Create customers before referencing contacts; unresolved references wait rather than creating invalid relationships. The demo uses the same stable record identity on both fake sides as a deliberate substitute for the production mapping.

## 7. Both sides change the same record

Use a separate winner per field. Compare tuples lexicographically:

```text
(occurredAt as UTC milliseconds, source rank, eventId as stable ASCII string)
source rank: CRM=0, PORTAL=1
```

Higher wins. The source rank is an explicit business tie-break, not a claim that a portal edit happened later. Event ID breaks same-source same-millisecond ties deterministically. Normalize timestamps once. Never use receive time for a CRM change. Never use a browser-supplied actor/time for a portal change. Equal timestamps are not enough to declare a duplicate; only source plus event ID identifies delivery identity.

Phone changed in CRM and city changed in portal: merge both because comparisons are per field. Two phone changes: both enter history; the larger tuple is current. Two portal requests are serialized under the record lock; a stale form gets current versions/conflict information. Original field versions survive outbound transport in our receipt ledger; a returned integration timestamp must not elevate an old portal value over a later real human edit.

The native CRM revision is for conditional-write safety, not cross-system conflict ordering. Concurrent writes can temporarily diverge; replay plus compare/PATCH converges under the bounded-work assumption. This is eventual consistency, not a global atomic transaction.

## 8. Duplicate and older events

For a duplicate `(CRM,eventId)`, return success with no second audit event and no extra outbox generation. Reject/quarantine reuse of an event ID with different contents: silently accepting a mutated duplicate hides corruption.

For an older distinct event, record it and compare only its named fields. It cannot replace a newer version of the same field, but it can still supply a different field whose winner is older or absent. Example: newer phone arrives first; older city arrives later. Keep the newer phone and apply the city. A record-level timestamp would incorrectly discard that city.

Replay pages overlap safely through event dedupe. Cursor progress is persisted atomically with all events in the page, so a crash replays either the whole unapplied page or none of an already committed page. If retention expires, stop and report a history gap; a current snapshot cannot repair it.

## 9. Stopping a loop

Persist operation ID, exact payload and original field versions before the network call. Correlate its native response/returned event to that operation. On an exact echo, retain the receipt/event for traceability but reuse original versions, do not produce a fresh edit, and do not enqueue work just because it arrived. Match the entire correlated payload; do not classify arbitrary integration-user writes or matching values as echoes.

If a real CRM user changes the phone between our PATCH and its webhook, that event has its own identity/time and is merged normally. A late echo cannot replace it with the integration write's later delivery time. Dirty work can still exist due to a newer user edit; suppressing the echo does not clear that newer work. A losing inbound human event may trigger one correction, whose correlated echo then stops.

## 10. Six-hour outage and recovery arithmetic

Before outage, every accepted portal event/current winner/outbox obligation is committed to Postgres. During outage continue accepting portal saves; persist pending work, attempts and next retry. A restarted worker leases only pending or expired work, resumes the same unknown operation ID, and obeys a fresh limiter startup pause to avoid a restart burst. DB durability, backups and operational capacity are prerequisites.

On recovery establish a stable log watermark and replay every page since our last committed cursor, including intermediate CRM changes that never generated a delivered webhook. Only then recompute remote writes. Keep user edit history even when older queued values are superseded. New events during recovery continue through the same paths. Recovery has a catch-up target, not a false 30-second promise.

**Healthy call budget, assuming one edit per distinct record for conservative write counts:** 5 portal/s plus up to 5 inbound CRM/s that need a conflict correction = 10 record jobs/s. Budget at most four calls per job: change-log page before the read, record GET, another change-log page through the read's watermark if needed, and conditional PATCH. That is `10 × 4 = 40 requests/s`. Allow one additional idle/final replay poll per second and 9 calls/s for retries/conflicts/extra pages: at most 50 calls/s total. A page carries 1,000 events; healthy human changes plus echoes are <=20 events/s under this envelope. Dispatcher capacity is 90 calls/s normally (10 under the 100 cap), giving headroom. No retry request bypasses it. A successful PATCH completes only its unchanged local generation, avoiding a redundant confirmation GET. If contention exceeds the retry envelope, recalculate and alert.

Healthy latency budget: webhook or replay visibility <=5s, portal commit <=1s, due-work scheduling <=2s, reconciliation/reads <=5s, conditional write and receipt <=5s, plus <=10s for bounded retry/queue delay = 28s. These are required operating bounds to validate, not measured production results. A 29s oldest-unsynced alert cannot make an unbounded network meet 30s.

**Six-hour backlog:** `6 × 60 × 60 = 21,600 s`. Portal edits: `5 × 21,600 = 108,000`. CRM edits: another 108,000. There are at most 216,000 record jobs before coalescing. Budget the same four calls/job, including per-job reconciliation: `216,000 × 4 = 864,000 calls`. Separately allow 216 bulk recovery pages (1,000 events/page) for up to 216,000 retained human changes. This intentionally overcounts some reads already included per job; it is a conservative call-work estimate, not an exact simulator result. Base historical work is `864,000 + 216 = 864,216 calls`. Coalescing repeat edits reduces requests but never discards human audit events.

At recovery use the full nominal cap with evenly spaced starts (100/s); 50 calls/s remains allocated to live work/retries as above. Net historical drain capacity is `100 - 50 = 50 calls/s`. Therefore `864,216 / 50 = 17,284.32 s`; `/ 60 = 288.072 minutes`, about **288.1 minutes**. Empty live traffic would give `864,216 / 100 / 60 = 144.036 minutes`. If the worker stays at the usual 90/s instead, `(90 - 50) = 40`, so `864,216 / 40 / 60 = 360.09 minutes`. State which setting is used; do not divide by 100 while forgetting live load and read/retry costs. This conservative count includes every human event as a different job, and can overcount records edited on both sides.

Backlog-related write echoes fit within the per-job page allowance; they must not be excluded from the request limiter. Production retry amplification beyond the reserved live/retry budget increases the estimate; if effective live demand reaches capacity, backlog cannot drain. Retention must exceed the outage plus drain and safety margin: 48h is larger than 6h + ~4.8h. Page requests, 429s and probes all count; lost response retries consume the same finite capacity. The demo adds 1ms to each start interval: configured 100/s achieves ~90.9/s, so with 50/s live work its corresponding estimate is `864,216 / (1000/11 - 50) / 60 = 352.088 minutes`. The 288.1-minute figure is the nominal production dispatcher calculation, not measured demo throughput.

## 11. Three numbers and when to call someone

| Number | Page threshold / response |
|---|---|
| Oldest unsynced accepted human edit age | >20s for 60s during healthy operation, or any measured age >30s: investigate latency/capacity immediately. During recovery use oldest backlog age and ETA; page if ETA >6h or it stops decreasing for 5min. |
| Egress request starts in any rolling second, including all retries/reads | >100 once is a correctness incident; normal operation >90 for 60s or three consecutive 429s calls an operator to reduce dispatch and investigate other callers. |
| Replay lag from source watermark to committed cursor in seconds | >10s for 60s while healthy, or log retention remaining <12h: page for missed events/recovery risk. Permanent poison/auth failures page immediately rather than hiding behind a healthy average. |

Track IDs and outcomes without logging raw phone/email bodies. Graph trends; a percentile alone cannot prove the worst-case SLA.

## 12. Weekend exclusions and executable scope

Exclude deletes, real Salesforce authentication screens, UI, multi-region deployment, real Salesforce load tests and a production service, as requested. Initial five-million-record bootstrap is an operational follow-up: backfill a consistent snapshot plus overlapping change-log cursor before enabling writes. Do not silently start from an empty database in production.

The optional TypeScript/Node demo implements per-field merge/history, duplicate/corrupt-duplicate handling, replay, exact echoes, CAS/idempotent fake writes, durable pending work and one shared paced request limiter. Fake CRM is a separate local HTTP server; persistence is atomic file replacement with file sync in a single service process. It demonstrates process restart, not host power-loss guarantees or five-million-record throughput. It does not implement production signature/session verification, Postgres locking/leases, multi-worker rate sharing, CRM-ID translation, contact/owner dependency validation, UI stale-form conflict notices, an automatic background retry scheduler or a real Salesforce adapter. A demo error preserves durable work; the caller explicitly retries after recovery, while 429 cooldown is enforced by the shared limiter. Its test fixtures are trusted authenticated inputs; `portalEdit(actor, ...)` represents a verified server session, not a public request body. The production design's required capabilities remain explicit assumptions.
