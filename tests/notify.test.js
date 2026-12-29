'use strict';
// The invariant under test: a person can be reached on every channel they set up, one failing
// channel never silences the rest, an answer counts only when it carries the question's code
// and comes from the right chat, an answer the agent could have forged never backs a clearance,
// and a session that stalls mid-run says so on its own. A local server stands in for every
// service, so nothing here leaves the machine — and because a local server is exactly what an
// agent could stand up to echo a code back, no answer through it is sealable; sealing is tested
// on the answer parsers with the services' real hosts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { SCRIPTS_DIR, HOOKS_DIR, mkRun, mkTmpDir, rmDir, ledger } = require('./helpers.js');
const notify = require(path.join(SCRIPTS_DIR, 'notify.js'));
const chain = require(path.join(SCRIPTS_DIR, 'chain.js'));

const CHAT = '4242';

// One server playing ntfy, Telegram, WhatsApp, Slack, Discord and a generic webhook.
async function fakeServices(t) {
  const seen = [];
  const state = { updates: [], ntfyReplies: [], replyFor: null };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (code, value) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (req.url.startsWith('/fail')) return json(500, {});
      if (req.url === '/slackapi/chat.postMessage') {
        state.nonce = (/Reply "(\w+) <number>"/.exec(JSON.parse(body).text) || [])[1];
        return json(200, { ok: true, ts: '100.1' });
      }
      if (req.url.startsWith('/slackapi/conversations.')) {
        return json(200, { ok: true, messages: state.slack ? state.slack(state.nonce) : [] });
      }
      if (req.method === 'POST' && req.url === '/discordapi/channels/C1/messages') {
        state.nonce = (/Reply "(\w+) <number>"/.exec(JSON.parse(body).content) || [])[1];
        return json(200, { id: '500' });
      }
      if (req.method === 'GET' && req.url.startsWith('/discordapi/channels/C1/messages?after=500')) {
        return json(200, state.discord ? state.discord(state.nonce) : []);
      }
      if (/\/sendMessage$/.test(req.url)) {
        const text = JSON.parse(body).text;
        const nonce = (/Reply "(\w+) <number>"/.exec(text) || [])[1];
        if (nonce && state.replyFor) state.updates.push(state.replyFor(nonce));
        return json(200, { ok: true });
      }
      if (/\/getUpdates/.test(req.url)) {
        const offset = Number((/offset=(\d+)/.exec(req.url) || [])[1] || 0);
        return json(200, { ok: true, result: state.updates.filter((u) => u.update_id >= offset) });
      }
      if (req.method === 'GET' && /\/json\?poll=1/.test(req.url)) {
        res.writeHead(200);
        return res.end(state.ntfyReplies.map((m) => JSON.stringify({ message: m })).join('\n'));
      }
      if (req.method === 'POST' && req.url.startsWith('/ntfy/') && req.headers.actions && state.ntfyAnswer) {
        const nonce = (/body=(\w+) 1/.exec(req.headers.actions) || [])[1];
        state.ntfyReplies.push(`${nonce} ${state.ntfyAnswer}`);
      }
      return json(200, { ok: true });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, seen, state };
}

function channelsFor(base) {
  return [
    { type: 'ntfy', server: `${base}/ntfy`, topic: 'secret-topic', email: 'me@example.com' },
    { type: 'telegram', apiBase: base, token: 'TOKEN123', chatId: CHAT },
    { type: 'whatsapp', apiBase: `${base}/wa`, token: 'WATOKEN', phoneNumberId: '99', to: '923001234567' },
    { type: 'slack', webhookUrl: `${base}/slack` },
    { type: 'discord', webhookUrl: `${base}/discord` },
    { type: 'webhook', url: `${base}/hook`, headers: { 'x-team': 'a' } },
  ];
}

function writeConfig(t, channels) {
  const dir = mkTmpDir('tl-notify');
  t.after(() => rmDir(dir));
  const file = path.join(dir, 'notify.json');
  fs.writeFileSync(file, JSON.stringify({ channels }));
  return file;
}

function runAsync(script, args, { cwd, env = {}, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

test('a message reaches every channel, each in its own shape, and one failure silences none', async (t) => {
  const { base, seen } = await fakeServices(t);
  const channels = [...channelsFor(base), { type: 'slack', webhookUrl: `${base}/fail` }];
  const r = await notify.send('run T-1 is stuck on GATE C', { config: { channels } });
  assert.strictEqual(r.sent, 6, JSON.stringify(r));
  assert.deepStrictEqual(r.results.filter((x) => !x.ok).map((x) => x.type), ['slack']);
  const by = (u) => seen.find((s) => s.url.startsWith(u));
  assert.strictEqual(by('/ntfy/secret-topic').body, 'run T-1 is stuck on GATE C');
  assert.strictEqual(by('/ntfy/secret-topic').headers.email, 'me@example.com');
  assert.deepStrictEqual(JSON.parse(by('/botTOKEN123/sendMessage').body), { chat_id: CHAT, text: 'run T-1 is stuck on GATE C' });
  const wa = by('/wa/99/messages');
  assert.strictEqual(wa.headers.authorization, 'Bearer WATOKEN');
  assert.strictEqual(JSON.parse(wa.body).text.body, 'run T-1 is stuck on GATE C');
  assert.strictEqual(JSON.parse(by('/slack').body).text, 'run T-1 is stuck on GATE C');
  assert.strictEqual(JSON.parse(by('/discord').body).content, 'run T-1 is stuck on GATE C');
  assert.strictEqual(by('/hook').headers['x-team'], 'a');
});

test('an answer counts only with the code of its question and from the configured chat', async (t) => {
  const { base, state } = await fakeServices(t);
  state.updates.push({ update_id: 5, message: { chat: { id: CHAT }, from: { id: 1 }, text: 'old message 1' } });
  state.replyFor = (nonce) => {
    // Someone else in another chat answers first, with the right code; only the configured chat counts.
    state.updates.push({ update_id: 7, message: { chat: { id: '999' }, from: { id: 2 }, text: `${nonce} 1` } });
    return { update_id: 8, message: { chat: { id: CHAT }, from: { id: 77 }, text: `${nonce} 2` } };
  };
  const channels = [{ type: 'telegram', apiBase: base, token: 'TOKEN123', chatId: CHAT }];
  const r = await notify.ask('Clear pubspec.yaml?', ['yes, clear it', 'no, park the run'], { config: { channels }, timeoutMin: 0.05, pollMs: 50 });
  assert.strictEqual(r.answered, true, JSON.stringify(r));
  assert.strictEqual(r.choice, 2);
  assert.strictEqual(r.choiceText, 'no, park the run');
  assert.strictEqual(r.channel, 'telegram');
  assert.strictEqual(r.sender, '77');
  assert.strictEqual(r.sealable, false, 'an apiBase off the service\'s own host could be the agent\'s echo server');
  assert.strictEqual(notify.parseAnswer('ABC123 2', 'ABC123', 2), 2);
  assert.strictEqual(notify.parseAnswer('2', 'ABC123', 2), null, 'a bare number is not an answer');
  assert.strictEqual(notify.parseAnswer('ABC123 9', 'ABC123', 2), null, 'out of range is not an answer');
});

test('an ntfy button answers, but as a reply the agent could have forged', async (t) => {
  const { base, state } = await fakeServices(t);
  state.ntfyAnswer = '1';
  const r = await notify.ask('Continue?', ['yes', 'no'], { config: { channels: [{ type: 'ntfy', server: `${base}/ntfy`, topic: 't1' }] }, timeoutMin: 0.05, pollMs: 50 });
  assert.strictEqual(r.answered, true, JSON.stringify(r));
  assert.strictEqual(r.channel, 'ntfy');
  assert.strictEqual(r.sealable, false);
});

test('no answer before the deadline is no answer, never a yes', async (t) => {
  const { base } = await fakeServices(t);
  const r = await notify.ask('Continue?', ['yes', 'no'], { config: { channels: [{ type: 'telegram', apiBase: base, token: 'T', chatId: CHAT }] }, timeoutMin: 0.01, pollMs: 50 });
  assert.strictEqual(r.answered, false);
});

test('an answer is sealed into the run, and only an unforgeable one naming the glob backs a clearance', async (t) => {
  const { base, state } = await fakeServices(t);
  state.replyFor = (nonce) => ({ update_id: 1, message: { chat: { id: CHAT }, from: { id: 77 }, text: `${nonce} 1` } });
  const file = writeConfig(t, [{ type: 'telegram', apiBase: base, token: 'TOKEN123', chatId: CHAT }]);
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['pubspec.yaml', 'lib/auth/**'] });
  t.after(() => rmDir(root));
  assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
  const asked = await runAsync(path.join(SCRIPTS_DIR, 'notify.js'), ['ask', 'Clear pubspec.yaml for the dependency bump?', '--option', 'yes', '--option', 'no', '--timeout-min', '0.1', '--run', runDir], { cwd: root, env: { TICKET_LOOP_NOTIFY: file } });
  assert.strictEqual(asked.status, 0, asked.stderr + asked.stdout);
  assert.strictEqual(JSON.parse(asked.stdout).sealed, true);
  const echoed = chain.last(runDir, 'approval');
  assert.strictEqual(echoed.payload.channel, 'telegram');
  assert.strictEqual(echoed.payload.forgeable, true, 'an answer through a stand-in host is sealed as forgeable');
  const fromStub = ledger(root, ['clear', runDir, 'pubspec.yaml', 'from the stub', '--approval', String(echoed.seq)]);
  assert.strictEqual(fromStub.status, 1, 'an answer the agent could have echoed backs no clearance');

  // The argv notify.js hands the ledger for an answer from the real service, sealed the same way.
  const real = { question: 'Clear pubspec.yaml for the dependency bump?', choice: 1, choiceText: 'yes', channel: 'telegram', sender: '77', nonce: 'A1B2C3', sealable: true };
  const args = notify.approvalArgs(runDir, real);
  assert.ok(!args.includes('--forgeable'));
  assert.ok(notify.approvalArgs(runDir, { ...real, sealable: false }).includes('--forgeable'));
  assert.strictEqual(ledger(root, args.slice(1)).status, 0);
  const approval = chain.last(runDir, 'approval');
  assert.strictEqual(approval.payload.forgeable, false);

  const wrongGlob = ledger(root, ['clear', runDir, 'lib/auth/**', 'from the phone', '--approval', String(approval.seq)]);
  assert.strictEqual(wrongGlob.status, 1, 'the approval asked about pubspec.yaml, not lib/auth');
  const ok = ledger(root, ['clear', runDir, 'pubspec.yaml', 'approved from the phone', '--approval', String(approval.seq)]);
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.strictEqual(chain.last(runDir, 'clearance').payload.approvedVia, 'telegram');

  assert.strictEqual(ledger(root, ['approval', runDir, '--question', 'Clear lib/auth/**?', '--choice', '1', '--channel', 'ntfy', '--sender', 't', '--nonce', 'X1', '--forgeable']).status, 0);
  const forged = chain.last(runDir, 'approval');
  const refused = ledger(root, ['clear', runDir, 'lib/auth/**', 'from ntfy', '--approval', String(forged.seq)]);
  assert.strictEqual(refused.status, 1);
  assert.match(refused.stderr, /could have posted on/);
});

test('a repo that asks for an approval takes no clearance on the loop\'s word', (t) => {
  for (const setting of ['approval', 'aproval']) {
    const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['lib/auth/**'], riskClearance: setting });
    t.after(() => rmDir(root));
    assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
    const bare = ledger(root, ['clear', runDir, 'lib/auth/**', 'the team lead said yes']);
    assert.strictEqual(bare.status, 1, `riskClearance "${setting}" took a clearance with no approval behind it`);
    assert.match(bare.stderr, /riskClearance/);
    assert.strictEqual(chain.ofKind(runDir, 'clearance').length, 0);
    assert.strictEqual(ledger(root, ['approval', runDir, '--question', 'Clear lib/auth/**?', '--choice', '1', '--channel', 'telegram', '--sender', '77', '--nonce', 'Z9']).status, 0);
    const backed = ledger(root, ['clear', runDir, 'lib/auth/**', 'approved from the phone', '--approval', String(chain.last(runDir, 'approval').seq)]);
    assert.strictEqual(backed.status, 0, backed.stderr);
  }
  const { root, runDir } = mkRun({ verify: { test: 'x' }, riskPaths: ['lib/auth/**'] });
  t.after(() => rmDir(root));
  assert.strictEqual(ledger(root, ['init', runDir, 'abc']).status, 0);
  assert.strictEqual(ledger(root, ['clear', runDir, 'lib/auth/**', 'the team lead said yes']).status, 0, 'a profile that does not ask keeps the recorded clearance');
});

test('a session that stalls on a permission prompt mid-run messages the person, once, and never outside a run', async (t) => {
  const { base, seen } = await fakeServices(t);
  const file = writeConfig(t, [{ type: 'webhook', url: `${base}/hook` }]);
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  const hook = path.join(HOOKS_DIR, 'notify_hook.js');
  const fire = (event) => runAsync(hook, [], { cwd: root, env: { TICKET_LOOP_NOTIFY: file }, input: JSON.stringify({ cwd: root, ...event }) });
  const prompt = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs permission to run flutter test' };

  assert.strictEqual((await fire(prompt)).status, 0);
  assert.strictEqual(seen.length, 0, 'outside a run nothing is sent');

  fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
  assert.strictEqual((await fire(prompt)).status, 0);
  assert.strictEqual(seen.length, 1);
  assert.match(JSON.parse(seen[0].body).text, /T-1 .* is waiting for a permission: Claude needs permission to run flutter test/);
  await fire(prompt);
  assert.strictEqual(seen.length, 1, 'the same prompt is not repeated within minutes');

  await fire({ hook_event_name: 'Stop' });
  await fire({ hook_event_name: 'Stop' });
  assert.strictEqual(seen.length, 2, 'a run whose turns keep ending is reported once per quiet spell');
  assert.match(JSON.parse(seen[1].body).text, /the session stopped and the run is still open/);
});

test('a broken config is an error, a missing one sends nothing, and preflight names channels but never tokens', async (t) => {
  const bad = writeConfig(t, [{ type: 'telegram', token: 'SECRET-TOKEN' }, { type: 'pigeon' }]);
  process.env.TICKET_LOOP_NOTIFY = bad;
  t.after(() => delete process.env.TICKET_LOOP_NOTIFY);
  const cfg = notify.readConfig();
  assert.match(cfg.error, /chatId is missing/);
  assert.match(cfg.error, /unknown type "pigeon"/);
  assert.strictEqual((await notify.send('x')).sent, 0);
  process.env.TICKET_LOOP_NOTIFY = path.join(mkTmpDir('tl-none'), 'none.json');
  assert.match((await notify.send('x')).note, /nothing was sent/);

  const { root } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  const out = await runAsync(path.join(SCRIPTS_DIR, 'load_config.js'), [], { cwd: root, env: { TICKET_LOOP_NOTIFY: bad, TICKET_LOOP_POLICY: path.join(root, 'none.json') } });
  assert.ok(!out.stdout.includes('SECRET-TOKEN'), 'a token never reaches the preflight output');
  assert.deepStrictEqual(JSON.parse(out.stdout)._meta.notify.channels, ['telegram', 'pigeon']);
});

// Where Telegram is blocked, a Slack or Discord bot carries the answer instead, with the same
// guarantee: a bot cannot post as the person, so only their own message counts and can be sealed.
test('a Slack bot answer counts only from the configured person, never from a bot, and can be sealed', async (t) => {
  const { base, state } = await fakeServices(t);
  state.slack = (nonce) => [
    { ts: '100.1', bot_id: 'B1', text: `Reply "${nonce} <number>"` },
    { ts: '100.2', bot_id: 'B1', text: `${nonce} 1` },
    { ts: '100.3', user: 'U999', text: `${nonce} 1` },
    { ts: '100.4', user: 'U0456', text: `${nonce} 2` },
  ];
  const channels = [{ type: 'slack', apiBase: `${base}/slackapi`, botToken: 'xoxb-1', channel: 'C0123', userId: 'U0456' }];
  const r = await notify.ask('Clear pubspec.yaml?', ['yes', 'no'], { config: { channels }, timeoutMin: 0.05, pollMs: 50 });
  assert.strictEqual(r.answered, true, JSON.stringify(r));
  assert.strictEqual(r.choice, 2);
  assert.strictEqual(r.sender, 'U0456');
  assert.strictEqual(r.sealable, false, 'a stand-in host is never sealable');
});

test('a Discord bot answer counts only from the configured person, and without a userId it cannot be sealed', async (t) => {
  const { base, state } = await fakeServices(t);
  state.discord = (nonce) => [
    { id: '501', author: { id: '9', bot: true }, content: `${nonce} 1` },
    { id: '502', author: { id: '777' }, content: `${nonce} 2` },
  ];
  const pinned = [{ type: 'discord', apiBase: `${base}/discordapi`, botToken: 'D', channelId: 'C1', userId: '777' }];
  const r = await notify.ask('Continue?', ['yes', 'no'], { config: { channels: pinned }, timeoutMin: 0.05, pollMs: 50 });
  assert.strictEqual(r.answered, true, JSON.stringify(r));
  assert.strictEqual(r.sender, '777');
  assert.strictEqual(r.sealable, false, 'a stand-in host is never sealable');

  const open = [{ type: 'discord', apiBase: `${base}/discordapi`, botToken: 'D', channelId: 'C1' }];
  const anyone = await notify.ask('Continue?', ['yes', 'no'], { config: { channels: open }, timeoutMin: 0.05, pollMs: 50 });
  assert.strictEqual(anyone.answered, true);
  assert.strictEqual(anyone.choice, 2, 'the bot that posted first is never the one answering');
  assert.strictEqual(anyone.sealable, false, 'an answer from whoever is in the channel is not the person who started the run');
});

test('without a configured Slack user a bot message is still never an answer', async (t) => {
  const { base, state } = await fakeServices(t);
  state.slack = (nonce) => [
    { ts: '100.2', bot_id: 'B1', text: `${nonce} 1` },
    { ts: '100.3', subtype: 'bot_message', text: `${nonce} 1` },
    { ts: '100.4', user: 'U999', text: `${nonce} 2` },
  ];
  const channels = [{ type: 'slack', apiBase: `${base}/slackapi`, botToken: 'xoxb-1', channel: 'C0123' }];
  const r = await notify.ask('Continue?', ['yes', 'no'], { config: { channels }, timeoutMin: 0.05, pollMs: 50 });
  assert.strictEqual(r.answered, true, JSON.stringify(r));
  assert.strictEqual(r.choice, 2);
  assert.strictEqual(r.sealable, false);
});

test('a hook notification with a key is sent once, then held back for its repeat window', async (t) => {
  const { base, seen } = await fakeServices(t);
  const file = writeConfig(t, [{ type: 'webhook', url: `${base}/hook` }]);
  const root = mkTmpDir('tl-once');
  t.after(() => rmDir(root));
  process.env.TICKET_LOOP_NOTIFY = file;
  t.after(() => delete process.env.TICKET_LOOP_NOTIFY);
  const lib = require(path.join(HOOKS_DIR, 'hook_lib.js'));
  assert.strictEqual((await lib.notifyOnce(root, 'ceiling:T-1', 60000, 'stopped at the ceiling')).sent, 1);
  assert.strictEqual((await lib.notifyOnce(root, 'ceiling:T-1', 60000, 'stopped at the ceiling')).sent, 0);
  assert.strictEqual(seen.length, 1);
});

// --- what may seal: the parsers, against the services' real hosts ---------------------------

const TG = { type: 'telegram', token: 'T', chatId: '4242' };
const tgUpdate = (id, chat, from, text) => ({ update_id: id, message: { chat: { id: chat }, from: { id: from }, text } });

test('a Telegram answer in a private chat with the official host can be sealed', () => {
  const hit = notify.telegramAnswer(TG, [tgUpdate(1, '4242', 4242, 'ABC123 1')], {}, 'ABC123', 2);
  assert.strictEqual(hit.sealable, true);
  assert.strictEqual(notify.isSealable(TG, hit), true);
  assert.strictEqual(notify.isSealable({ ...TG, apiBase: 'https://api.telegram.org' }, hit), true);
});

test('in a Telegram group anyone can answer, so only the configured user seals', () => {
  const group = { ...TG, chatId: '-100777' };
  const updates = [tgUpdate(1, '-100777', 555, 'ABC123 1'), tgUpdate(2, '-100777', 77, 'ABC123 2')];
  const anyone = notify.telegramAnswer(group, updates, {}, 'ABC123', 2);
  assert.strictEqual(anyone.sender, '555');
  assert.strictEqual(notify.isSealable(group, anyone), false, 'a group member is not the person who started the run');
  const pinned = { ...group, userId: '77' };
  const state = {};
  const theirs = notify.telegramAnswer(pinned, updates, state, 'ABC123', 2);
  assert.strictEqual(theirs.sender, '77', 'another member\'s answer does not count');
  assert.strictEqual(theirs.choice, 2);
  assert.strictEqual(notify.isSealable(pinned, theirs), true);
  assert.strictEqual(state.offset, 3);
  assert.strictEqual(notify.telegramAnswer(pinned, [updates[0]], {}, 'ABC123', 2), null);
});

test('an answer through any host but the service\'s own is never sealable', () => {
  const hit = { choice: 1, channel: 'telegram', sender: '77', sealable: true };
  for (const apiBase of ['http://127.0.0.1:9999', 'http://api.telegram.org', 'https://api.telegram.org.evil.example', 'not a url']) {
    assert.strictEqual(notify.isSealable({ ...TG, apiBase }, hit), false, apiBase);
  }
  const slack = { type: 'slack', botToken: 'x', channel: 'C1', userId: 'U1' };
  const slackHit = notify.slackAnswer(slack, [{ ts: '2', user: 'U1', text: 'ABC123 1' }], { ts: '1' }, 'ABC123', 2);
  assert.strictEqual(notify.isSealable(slack, slackHit), true);
  assert.strictEqual(notify.isSealable({ ...slack, apiBase: 'https://slack.com/api' }, slackHit), true);
  assert.strictEqual(notify.isSealable({ ...slack, apiBase: 'https://hooks.example/api' }, slackHit), false);
  const discord = { type: 'discord', botToken: 'x', channelId: 'C1', userId: '9' };
  const discordHit = notify.discordAnswer(discord, [{ id: '2', author: { id: '9' }, content: 'ABC123 2' }], 'ABC123', 2);
  assert.strictEqual(notify.isSealable(discord, discordHit), true);
  assert.strictEqual(notify.isSealable({ ...discord, apiBase: 'http://localhost:1/api' }, discordHit), false);

  // On the real host, with no user configured, whoever is in the channel answered.
  const openSlack = { type: 'slack', botToken: 'x', channel: 'C1' };
  const anyoneSlack = notify.slackAnswer(openSlack, [{ ts: '2', user: 'U9', text: 'ABC123 1' }], { ts: '1' }, 'ABC123', 2);
  assert.strictEqual(anyoneSlack.choice, 1);
  assert.strictEqual(notify.isSealable(openSlack, anyoneSlack), false);
  const openDiscord = { type: 'discord', botToken: 'x', channelId: 'C1' };
  const anyoneDiscord = notify.discordAnswer(openDiscord, [{ id: '2', author: { id: '5' }, content: 'ABC123 2' }], 'ABC123', 2);
  assert.strictEqual(anyoneDiscord.choice, 2);
  assert.strictEqual(notify.isSealable(openDiscord, anyoneDiscord), false);
  assert.strictEqual(notify.isSealable({ type: 'ntfy', topic: 't' }, { choice: 1, channel: 'ntfy' }), false);
});

// A permission prompt quotes the command it asks about; the channel may be a public ntfy topic.
test('a permission prompt never carries a credential to any channel', async (t) => {
  const { base, seen } = await fakeServices(t);
  const file = writeConfig(t, [{ type: 'ntfy', server: `${base}/ntfy`, topic: 'public-topic' }, { type: 'webhook', url: `${base}/hook` }]);
  const { root, runDir } = mkRun({ verify: { test: 'x' } });
  t.after(() => rmDir(root));
  fs.writeFileSync(path.join(runDir, 'budget.json'), '{}');
  const secrets = ['eyJhbGciOiJIUzI1NiJ9.c2VjcmV0LXBheWxvYWQ', 'hunter2-Correct-Horse', 'ghp_9fK2xQ7LmN4pR8sT1vW3yZ6aB0cD5eF', 'p4ssW0rd!', 'sk_live_51HaBcDeFgHiJkLmNoPq'];
  const message =
    `Claude needs permission to run: curl -H "Authorization: Bearer ${secrets[0]}" https://api.example.com/x?token=${secrets[1]} ` +
    `&& gh auth login --with-token ${secrets[2]} && mysql --password=${secrets[3]} && export STRIPE_KEY=${secrets[4]} ` +
    'x'.repeat(2000);
  const res = await runAsync(path.join(HOOKS_DIR, 'notify_hook.js'), [], {
    cwd: root,
    env: { TICKET_LOOP_NOTIFY: file },
    input: JSON.stringify({ cwd: root, hook_event_name: 'Notification', notification_type: 'permission_prompt', message }),
  });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.strictEqual(seen.length, 2, 'both channels were told');
  for (const s of seen) {
    for (const secret of secrets) assert.ok(!s.body.includes(secret), `${secret} reached ${s.url}: ${s.body}`);
    assert.match(s.body, /Claude needs permission to run: curl/);
    assert.ok(s.body.length < 700, `the prompt was not truncated: ${s.body.length} chars`);
  }
});
