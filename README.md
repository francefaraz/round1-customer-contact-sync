# Two-way customer and contact sync

Round 1 submission workspace. The design is the main deliverable; the optional program checks its core rules against a fake CRM.

- [Design document](docs/design.md): the prescribed twelve sections, assumptions, interfaces and recovery arithmetic.
- [Decision log](docs/decisions.md): actual choices and unresolved questions.
- [Walkthrough](docs/walkthrough.md): a ten-minute explanation and review questions.
- [Submission checklist](submission/checklist.md): remaining human actions and email draft.
- [AI history](ai-history/README.md): full unedited export must be added before submission.

## Run

Requires Node.js 20 or newer and npm. No database, Docker, credentials, real Salesforce account or global TypeScript installation is needed.

```sh
npm install
npm run demo
```

`npm test` runs the rule checks. The demo uses localhost HTTP and a durable file store, not production PostgreSQL or HTTPS. See the design's implementation boundary before interpreting the demo as a production service.

## Submission status

The original brief is preserved as `Round1-Problem Statement.html`. All commits should be kept. The AI history export and final delivery are required human handoff steps; do not describe this repository as fully submitted until those are done.
