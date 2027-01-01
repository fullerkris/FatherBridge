import assert from 'node:assert/strict';
import { call, sandbox } from './sandbox.js';

const { opencode, qa, close } = await sandbox();
try {
  console.log('Local simulation: OpenCode (stdio) ↔ FatherBridge ↔ QA bot (HTTP)');
  const task = await call(opencode, 'assign_task', {
    to: 'qa', requestId: 'signup-smoke-1',
    message: 'Fill the signup form and check the email preview. Stop before submitting.',
    test: {
      url: 'https://staging.example.test/signup', mode: 'fill',
      fields: [{ label: 'Email', value: 'alex@example.test' }],
    },
  });
  console.log(`OpenCode → qa: ${task.status} (${task.threadId})`);
  const { threads } = await call(qa, 'check_inbox');
  const { threadId, turn } = threads[0];
  const brief = await call(qa, 'read_thread', { threadId });
  await call(qa, 'claim_task', { threadId, turn });
  await call(qa, 'update_task', {
    threadId, turn, action: 'needs_input', message: 'What display name should I use?',
  });
  const question = await call(opencode, 'read_thread', { threadId });
  console.log(`qa → OpenCode: ${question.posts.at(-1).message}`);
  const answer = await call(opencode, 'update_task', {
    threadId, turn, action: 'answer', message: 'Alex Example',
  });
  const resumed = await call(qa, 'read_thread', { threadId });
  console.log(`OpenCode → qa: ${resumed.posts.at(-1).message}`);
  await call(qa, 'claim_task', { threadId, turn: resumed.turn });
  const form = Object.fromEntries(brief.test.fields.map(({ label, value }) => [label, value]));
  form.Name = resumed.posts.at(-1).message;
  assert.deepEqual(form, { Email: 'alex@example.test', Name: 'Alex Example' });
  await call(qa, 'update_task', {
    threadId, turn: resumed.turn, action: 'complete',
    message: `Simulated form: ${form.Name}, ${form.Email}. Preview matched. No submission.`,
  });
  const result = await call(opencode, 'read_thread', { threadId, afterPostId: answer.postId });
  assert.equal(result.status, 'completed');
  console.log(`qa → OpenCode: ${result.status}. ${result.posts.at(-1).message}`);
} finally {
  await close();
}
