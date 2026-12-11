# Required: original AI chat export

The assignment requires every prompt and reply in every AI conversation used for this task, unedited, including wrong turns. This repository's design and decision log are not substitutes.

`conversation-messages.jsonl` contains verbatim serialized user/assistant message records selected from the original task session, in order. `conversation.txt` is its readable companion; message text is not rewritten. `manifest.json` gives the export cutoff, count and hash. System/developer instructions, private reasoning and non-message tool records are not user/assistant chat bodies and are excluded. This is a chat-message export, not a byte-for-byte copy of the entire internal session file.

Before submitting:

1. Refresh this conversation's export after the final working reply so it includes the initial assignment discussion and all later task messages.
2. If other AI chats were used, include their complete exports as well.
3. Place the original exports in this folder, preserving their contents. Commit them and keep all previous commits.
4. Inspect the files to confirm the first and last visible messages, every intervening prompt/reply, and all separate conversations are present. Do not trim or rewrite the contents.

Run from the repository root after the assistant finishes:

```powershell
npm run package -- "C:\Users\faraz\.codex\sessions\2026\12\10\rollout-2026-12-10T19-58-55-01a2605b-71b0-7e23-b3ed-1d772ccbefdd.jsonl"
```

This refreshes the message export, commits it without rewriting earlier commits, and makes/verifies `submission/round1-submission.bundle`. The path is local to the machine used for the task; a reviewer does not need that file to run the demo. On another machine, supply the original session path instead. Do not edit the message content or fabricate exchanges to show candidate pushback.

**Status: a genuine task-message export is present through the manifest cutoff. Final refresh and confirmation of any other task chats remain before sending.**
