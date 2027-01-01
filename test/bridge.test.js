import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { call, listen, sandbox } from '../examples/sandbox.js';
import { Board } from '../src/board.js';
import { addBot } from '../src/config.js';

const signup = {
  to: 'qa', requestId: 'signup-1', message: 'Confirm the email preview without submitting.',
  test: {
    url: 'https://staging.example.test/signup', mode: 'fill',
    fields: [{ label: 'Email', value: 'test@example.test' }],
  },
};

async function setup(t, options) {
  const fixture = await sandbox(options);
  t.after(fixture.close);
  return fixture;
}

test('stdio and HTTP share a durable thread; concurrent claims and stale turns are rejected', async t => {
  const { opencode, qa, directory, profiles, remote } = await setup(t);
  const assigned = await call(opencode, 'assign_task', signup);
  const { threadId, turn } = assigned;
  assert.equal(assigned.status, 'queued');
  const duplicate = await call(opencode, 'assign_task', signup);
  assert.equal(duplicate.threadId, threadId);
  assert.equal(duplicate.duplicate, true);
  await assert.rejects(call(opencode, 'assign_task', { ...signup, message: 'Other work' }), /different task/);
  const brief = await call(qa, 'read_thread', { threadId });
  assert.deepEqual(brief.test, signup.test);
  assert.equal(brief.posts.length, 1);
  assert.equal((await call(qa, 'check_inbox')).threads[0].status, 'queued');
  await assert.rejects(call(opencode, 'claim_task', { threadId, turn }), /Cannot claim/);
  const second = await remote('qa', profiles.qa.connectorToken);
  const claims = await Promise.allSettled([qa, second].map(bot => call(bot, 'claim_task', { threadId, turn })));
  assert.equal(claims.filter(c => c.status === 'fulfilled').length, 1);
  await call(qa, 'update_task', { threadId, turn, action: 'needs_input', message: 'Which country?' });
  const question = await call(opencode, 'read_thread', { threadId });
  assert.equal(question.status, 'needs_input');
  assert.equal(question.posts.at(-1).message, 'Which country?');
  assert.equal((await call(opencode, 'check_inbox')).threads[0].unread, 0);
  const answered = await call(opencode, 'update_task', { threadId, turn, action: 'answer', message: 'Canada' });
  assert.equal(answered.turn, turn + 1);
  await assert.rejects(call(qa, 'claim_task', { threadId, turn }), /Cannot claim/);
  const resumed = { threadId, turn: answered.turn };
  await call(qa, 'claim_task', resumed);
  await assert.rejects(call(qa, 'update_task', { threadId, turn, action: 'complete', message: 'late' }), /Cannot complete/);
  await call(qa, 'update_task', { ...resumed, action: 'complete', message: 'Preview matched.' });
  await assert.rejects(call(opencode, 'update_task', { ...resumed, action: 'cancel', message: 'late' }), /Cannot cancel/);
  await opencode.close();
  const reopened = new Board(directory);
  try {
    const result = reopened.read('opencode', threadId, 0);
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.posts.map(p => p.kind), ['assign', 'claim', 'needs_input', 'answer', 'claim', 'complete']);
    assert.equal(result.posts.at(-1).message, 'Preview matched.');
  } finally {
    reopened.close();
  }
});

test('a bot can start a chat and assign a task to a remote OpenCode client', async t => {
  const { opencode, qa } = await setup(t, { remoteOwner: true });
  assert.deepEqual(await call(qa, 'list_agents'), { agent: 'qa', peers: [{ name: 'opencode' }] });
  const hello = await call(qa, 'post_message', { to: 'opencode', message: 'Hello' });
  assert.equal((await call(opencode, 'check_inbox')).threads[0].preview, 'Hello');
  await call(opencode, 'read_thread', { threadId: hello.threadId });
  assert.deepEqual((await call(opencode, 'check_inbox')).threads, []);
  const waiting = call(qa, 'read_thread', { threadId: hello.threadId, afterPostId: hello.postId, waitSeconds: 3 });
  await call(opencode, 'post_message', { threadId: hello.threadId, message: 'Online' });
  assert.equal((await waiting).posts[0].message, 'Online');
  assert.equal((await call(qa, 'check_inbox', { includeRead: true })).threads[0].unread, 0);
  const { threadId, turn } = await call(qa, 'assign_task', {
    to: 'opencode', message: 'Review the signup validation.', requestId: 'bug-1',
  });
  await call(opencode, 'claim_task', { threadId, turn });
  await call(opencode, 'update_task', { threadId, turn, action: 'progress', message: 'Reproduced' });
  await call(opencode, 'update_task', { threadId, turn, action: 'fail', message: 'Missing fixture' });
  assert.equal((await call(qa, 'read_thread', { threadId })).status, 'failed');
});

test('per-connector authentication, actor isolation and revocation', async t => {
  const { opencode, qa, remote, directory, profiles, origin } = await setup(t);
  const reviewer = await remote('reviewer', profiles.reviewer.connectorToken);
  const { threadId, turn } = await call(opencode, 'assign_task', signup);
  assert.deepEqual((await call(reviewer, 'check_inbox', { includeRead: true })).threads, []);
  await assert.rejects(call(reviewer, 'read_thread', { threadId }), /Thread not found/);
  await assert.rejects(call(reviewer, 'post_message', { threadId, message: 'hi' }), /Thread not found/);
  await assert.rejects(call(reviewer, 'claim_task', { threadId, turn }), /Thread not found/);
  await assert.rejects(call(qa, 'post_message', { to: 'reviewer', message: 'hi' }), /between OpenCode/);
  await assert.rejects(call(qa, 'post_message', { to: 'opencode', author: 'opencode', message: 'spoof' }), /Invalid arguments/);
  const a = { Authorization: `Bearer ${profiles.qa.connectorToken}` };
  for (const [name, headers, status] of [
    ['qa', {}, 401], ['opencode', a, 401], ['reviewer', a, 401],
    ['qa', { ...a, Origin: 'https://untrusted.example' }, 403], ['qa', a, 405],
  ]) {
    const res = await fetch(`${origin}/mcp/${name}`, { headers });
    assert.equal(res.status, status);
  }
  writeFileSync(join(directory, 'bots/qa.json'), JSON.stringify({ ...profiles.qa, connectorToken: '0'.repeat(64) }));
  assert.equal((await fetch(`${origin}/mcp/qa`, { headers: a })).status, 401);
});

test('the test origin and submission policy are checked on assignment and claim', async t => {
  const { opencode, qa, profiles, directory } = await setup(t);
  const attempt = changes => call(opencode, 'assign_task', { ...signup, test: { ...signup.test, ...changes } });
  for (const url of ['https://staging.example.test.evil.test', 'https://user:pass@staging.example.test/', 'http://staging.example.test', 'file:///tmp/test']) {
    await assert.rejects(attempt({ url }), /allowed origin/);
  }
  await assert.rejects(attempt({ mode: 'submit' }), /not configured to submit/);
  await assert.rejects(attempt({ mode: 'inspect' }), /supply form fields/);
  await assert.rejects(call(opencode, 'assign_task', { ...signup, to: 'missing' }), /Bot unavailable/);
  const path = join(directory, 'bots/qa.json');
  writeFileSync(path, JSON.stringify({ ...profiles.qa, allowSubmit: true }));
  const { threadId, turn } = await attempt({ mode: 'submit' });
  writeFileSync(path, JSON.stringify(profiles.qa));
  await assert.rejects(call(qa, 'claim_task', { threadId, turn }), /not configured to submit/);
  await call(opencode, 'update_task', { threadId, turn, action: 'cancel', message: 'Stop.' });
  await assert.rejects(call(qa, 'claim_task', { threadId, turn }), /Cannot claim/);
  assert.equal((await call(qa, 'read_thread', { threadId })).status, 'cancelled');
});

test('webhooks contain only identifiers; rejection and redirects leave a usable inbox', async t => {
  const received = [];
  const hook = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ auth: req.headers.authorization, json: JSON.parse(body), path: req.url });
    if (received.length === 1) res.writeHead(200).end('internal response body');
    else res.writeHead(307, { Location: '/wrong' }).end();
  });
  const url = await listen(hook);
  t.after(() => new Promise(resolve => hook.close(resolve)));
  const { qa, opencode, profiles } = await setup(t, { webhookUrl: `${url}/wake` });
  const list = JSON.stringify(await call(opencode, 'list_agents'));
  for (const value of [profiles.qa.connectorToken, profiles.qa.webhookKey, url]) assert.ok(!list.includes(value));
  const { threadId, turn, postId, webhook, status } = await call(opencode, 'assign_task', signup);
  assert.equal(status, 'queued');
  assert.equal(webhook, 'accepted');
  await call(opencode, 'assign_task', signup);
  assert.deepEqual(received, [{
    auth: `Bearer ${profiles.qa.webhookKey}`, json: { threadId, postId, turn, kind: 'assign' }, path: '/wake',
  }]);
  const result = await call(opencode, 'post_message', { threadId, message: 'Check the headline too.' });
  assert.equal(result.webhook, 'rejected:307');
  assert.equal(received.length, 2);
  assert.equal((await call(qa, 'check_inbox')).threads[0].unread, 2);
  const thread = await call(qa, 'read_thread', { threadId });
  assert.equal(thread.posts[1].webhook, 'rejected:307');
  assert.ok(!JSON.stringify(thread).includes('internal response body'));
});

test('reading one page preserves unread posts; invalid or duplicate profiles fail closed', async t => {
  const { opencode, qa, board, directory, profiles } = await setup(t);
  const { threadId } = await call(qa, 'post_message', { to: 'opencode', message: 'First' });
  for (let i = 1; i <= 21; i++) board.reply('qa', { threadId, message: String(i) });
  const page = await call(opencode, 'read_thread', { threadId });
  assert.equal(page.hasMore, true);
  assert.equal((await call(opencode, 'check_inbox')).threads[0].unread, 2);
  const rest = await call(opencode, 'read_thread', { threadId, afterPostId: page.lastPostId });
  assert.deepEqual(rest.posts.map(p => p.message), ['20', '21']);
  assert.equal(rest.hasMore, false);
  assert.throws(() => addBot('../other', directory), /Usage/);
  assert.throws(() => addBot('opencode', directory), /Usage/);
  assert.throws(() => addBot('qa', directory), { code: 'EEXIST' });
  const path = join(directory, 'bots/reviewer.json');
  writeFileSync(path, JSON.stringify(profiles.qa));
  assert.ok((await call(opencode, 'list_agents')).peers.every(bot => bot.problem));
  writeFileSync(path, '{');
  assert.equal((await call(opencode, 'list_agents')).peers.filter(bot => bot.problem).length, 1);
});
