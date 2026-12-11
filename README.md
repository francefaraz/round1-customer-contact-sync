# Two-way customer and contact sync

Round 1 submission workspace. The design is the main deliverable; the optional program checks its core rules against a fake CRM.

GitHub: https://github.com/francefaraz/round1-customer-contact-sync (private; reviewers need repository access).

- [Design document](docs/design.md): the prescribed twelve sections, assumptions, interfaces and recovery arithmetic.
- [Decision log](docs/decisions.md): actual choices and unresolved questions.
- [Walkthrough](docs/walkthrough.md): a ten-minute explanation and review questions.
- [Verification](docs/verification.md): test results and executable scope.
- [Submission checklist](submission/checklist.md): remaining human actions and email draft.
- [AI history](ai-history/README.md): original task-message export, with final refresh instructions.

## Run

Requires Node.js 20 or newer and npm. No database, Docker, credentials, real Salesforce account or global TypeScript installation is needed.

```sh
npm install
npm run demo
```

`npm test` runs the rule checks. The demo uses localhost HTTP and a durable file store, not production PostgreSQL or HTTPS. See the design's implementation boundary before interpreting the demo as a production service.

## Submission status

The original brief is preserved as `Round1-Problem Statement.html`. All commits should be kept. Refresh the AI history after the last working reply using the command in `ai-history/README.md`, push that new transcript commit to GitHub, then share the repository or generated `.bundle` and submit via Reply All. No submission email has been sent.
