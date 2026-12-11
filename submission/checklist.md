# Submission handoff

## Required artifacts

- [x] Design follows all twelve requested sections: `docs/design.md`.
- [x] Open assumptions/questions and consequences are at the top of the design.
- [x] Local Git repository preserves meaningful commits. Do not squash.
- [x] Optional fake-CRM TypeScript demo and rule checks are present.
- [x] Ten-minute walkthrough: `docs/walkthrough.md`.
- [x] Genuine local task-message export and reproducible refresh/package scripts.
- [ ] Confirm complete AI history export covers all task conversations, including this turn's ending.
- [ ] Confirm the actual email receipt time and interview time. Deadline is the earlier of receipt +24h and interview.
- [ ] Read the design, understand the decisions, and resolve any candidate disagreement before submitting.
- [ ] Provide a GitHub repository URL, or attach the portable Git bundle if accepted by the interviewer.
- [ ] Send the deliverables using **Reply All** on the original thread. No email has been sent by the assistant.

## Email draft

Subject: Re: Round 1 assignment

Hello,

Please find my Round 1 submission attached/linked:

- Design document: `docs/design.md` in the repository.
- Full unedited AI chat history: attached exports / `ai-history/` in the repository.
- Git repository, including commit history: [insert the actual accessible repository URL, or identify the attached `.bundle`].

I have also included an optional TypeScript/Node.js fake-CRM demo. From a fresh checkout, run `npm install` followed by `npm run demo`. The rule checks run with `npm test`.

The design explicitly lists the assumptions that need confirmation, especially recovery of missed historical CRM changes and conditional/idempotent write capabilities. I am prepared to walk through the design and demo during the review.

Regards,
Shaik Muneer

Do not send the draft until placeholders are replaced and the chat exports are complete. The draft uses the locally configured Git name; confirm it is your preferred submission name.

## Sharing the repository without a hosting account

A Git bundle carries all committed files and all commit history. Unlike a source ZIP, it preserves the required commits. If `round1-submission.bundle` is supplied, the reviewer can run:

```sh
git clone round1-submission.bundle round1-sync
cd round1-sync
npm install
npm run demo
```

For GitHub, create an empty repository, set its actual URL as `origin`, then push `main` without squashing. Keep access suitable for everyone on the interview thread. The assistant has not created a remote repository or published this work.
