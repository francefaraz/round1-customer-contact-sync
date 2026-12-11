const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}
if (!fs.existsSync(path.join('.git', 'HEAD'))) throw new Error('Run from the root of the assignment Git repository');
const staged = spawnSync('git', ['diff', '--cached', '--quiet']);
if (staged.status !== 0) throw new Error('Commit or unstage existing staged work before packaging');
const session = process.argv[2];
if (!session) {
  throw new Error('Supply the original task session: npm run package -- "path/to/task-session.jsonl"');
}
run(process.execPath, ['scripts/export-chat.cjs', session]);
run('git', ['add', '--', 'ai-history/conversation-messages.jsonl', 'ai-history/conversation.txt', 'ai-history/manifest.json']);
const difference = spawnSync('git', ['diff', '--cached', '--quiet', '--', 'ai-history']);
if (difference.status === 1) run('git', ['commit', '-m', 'Preserve the latest unedited task conversation export']);
else if (difference.status !== 0) throw new Error('Unable to inspect staged transcript changes');
const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' });
if (dirty.status !== 0 || dirty.stdout.trim()) throw new Error('Commit remaining assignment changes before packaging');
const bundle = path.join('submission', 'round1-submission.bundle');
fs.mkdirSync('submission', { recursive: true });
// Git refuses to overwrite an existing bundle directly on some platforms; use a fresh temporary file.
const temporary = `${bundle}.${Date.now()}.tmp`;
run('git', ['bundle', 'create', temporary, '--all']);
run('git', ['bundle', 'verify', temporary]);
fs.renameSync(temporary, bundle);
console.log(`Ready to attach: ${bundle}`);
console.log('This includes all commits and the chat export through the last logged message.');
console.log('Include separate original exports if you used any other AI conversations.');
