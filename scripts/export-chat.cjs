// Export verbatim user-visible message bodies from this task's local Codex session.
// No paraphrasing, deduplication, reordering or system/developer/reasoning disclosure.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const source = process.argv[2];
if (!source) throw new Error('Usage: node scripts/export-chat.cjs <task-session.jsonl>');
const records = fs.readFileSync(source, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const messages = records.filter(r => r.type === 'response_item' && r.payload.type === 'message' &&
  ['user', 'assistant'].includes(r.payload.role) && r.payload.channel !== 'analysis');
if (!messages.some(r => r.payload.content?.some(c => c.text?.includes('Round1-Problem Statement.html')))) {
  throw new Error('The supplied session does not contain this assignment');
}
const output = path.join('ai-history', 'conversation-messages.jsonl');
fs.mkdirSync(path.dirname(output), { recursive: true });
// Preserve each message record exactly as serialized in the source. Only select visible chat records.
const sourceLines = fs.readFileSync(source, 'utf8').split(/\r?\n/).filter(Boolean);
const selected = sourceLines.filter(line => {
  const r = JSON.parse(line);
  return r.type === 'response_item' && r.payload.type === 'message' &&
    ['user', 'assistant'].includes(r.payload.role) && r.payload.channel !== 'analysis';
});
fs.writeFileSync(output, selected.join('\n') + '\n');
// Readable companion; the message content strings are copied, never rewritten.
const readable = messages.map(r => `--- ${r.timestamp} | ${r.payload.role} ---\n` +
  r.payload.content.map(c => c.text ?? JSON.stringify(c)).join('\n')).join('\n\n');
fs.writeFileSync(path.join('ai-history', 'conversation.txt'), readable + '\n');
const manifest = {
  exportedAt: new Date().toISOString(), sessionId: records.find(r => r.type === 'session_meta')?.payload.id,
  messages: messages.length, firstMessageAt: messages[0]?.timestamp, lastMessageAt: messages.at(-1)?.timestamp,
  sha256: crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex'),
  scope: 'All logged user/assistant visible messages through lastMessageAt; no system/developer/internal reasoning records. Tool events are not chat message bodies.',
  note: 'Refresh after this working turn ends so the concluding reply is included. Other task conversations, if any, need separate original exports.',
};
fs.writeFileSync(path.join('ai-history', 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
