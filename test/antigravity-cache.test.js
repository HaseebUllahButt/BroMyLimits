const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { copyFile, mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');

const id = 'antigravity-default';
const minute = 60_000;

// Each server gets its own module state, aggregate, auth store and history ledger.
async function dashboard(t, accounts = []) {
  const home = await mkdtemp(path.join(tmpdir(), 'bml-ag-cache-'));
  const env = process.env;
  const auth = path.join(home, 'auth.json');
  process.env = { CC_USAGE_HOME: home, PI_AUTH_PATH: auth, PATH: home, BRO_MY_LIMITS_HELM: 'off' };
  t.after(async () => {
    process.env = env;
    await rm(home, { recursive: true, force: true });
  });
  const src = path.resolve(__dirname, '..');
  for (const file of await readdir(src)) {
    if (file.endsWith('.js')) await copyFile(path.join(src, file), path.join(home, file));
  }
  const refresh = randomUUID();
  const signIn = access => writeFile(auth, JSON.stringify({ antigravity: { refresh, ...access } }));
  await signIn();
  if (accounts.length) {
    await writeFile(path.join(home, 'usage-cache.json'), JSON.stringify({
      cacheVersion: 8, fetchedAt: new Date().toISOString(), accounts,
    }));
  }
  const { server } = require(path.join(home, 'server.js'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const localFetch = global.fetch;
  const calls = t.mock.method(global, 'fetch', async () => { throw new Error('Unexpected provider request'); });
  async function request(route, method = 'GET') {
    const res = await localFetch(`http://127.0.0.1:${server.address().port}/api/${route}`, { method });
    assert.equal(res.status, 200);
    return res.json();
  }
  return {
    signIn, calls,
    usage: () => request('usage?scope=local'),
    cache: () => request('cache'),
    refresh: async () => (await request('refresh-limits?id=' + id, 'POST'))[id],
  };
}

test('a rejected OAuth renewal marks the last good quota cached and keeps its age', async t => {
  const app = await dashboard(t);
  const secret = randomUUID();
  process.env.ANTIGRAVITY_CLIENT_ID = randomUUID();
  process.env.ANTIGRAVITY_CLIENT_SECRET = secret;
  await app.signIn({ access: randomUUID(), expires: Date.now() + 60 * minute });
  app.calls.mock.mockImplementation(async url => url.endsWith('/token')
    ? new Response(secret, { status: 401 })
    : Response.json({ groups: [{ buckets: [{ remainingFraction: 0.75 }] }] }));
  const first = await app.refresh();
  assert.equal(first.live, true);
  assert.equal(first.windows[0].percent, 25);
  await app.signIn({ expires: 1 });
  t.mock.method(Date, 'now', () => first.fetchedAtMs + 7 * minute);
  const result = await app.refresh();
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.equal(result.live, false);
  assert.equal(result.fetchedAtMs, first.fetchedAtMs);
  assert.equal(result.ageMinutes, 7);
  assert.deepEqual(result.windows, first.windows);
  assert.match(result.note, /OAuth.*401/);
  app.calls.mock.mockImplementation(async () => Response.json({ access_token: randomUUID(),
    groups: [{ buckets: [{ remainingFraction: 0.5 }] }] }));
  const fresh = await app.refresh();
  assert.equal(fresh.live, true);
  assert.equal(fresh.windows[0].percent, 50);
  assert.equal(fresh.note, undefined);
  assert.deepEqual((await app.cache()).backingOff, []);
});

test('quota error bodies stay out of cached limits, diagnostics and logs', async t => {
  const app = await dashboard(t, [reading(5)]);
  await app.usage();
  await app.signIn({ access: randomUUID(), expires: Date.now() + 60 * minute });
  const marker = randomUUID();
  const logs = [];
  t.mock.method(console, 'error', message => logs.push(message));
  app.calls.mock.mockImplementation(async () => new Response(marker, { status: 503 }));
  const result = await app.refresh();
  const diagnostics = await app.cache();
  assert.ok(!JSON.stringify([result, diagnostics, logs]).includes(marker));
  assert.equal(result.live, false);
  assert.equal(result.windows[0].percent, 25);
  assert.match(result.note, /quota refresh failed/);
  assert.equal(diagnostics.backingOff[0].message, result.note);
});

function reading(minutesAgo) {
  return { id, provider: 'antigravity', rateLimits: {
    fetchedAtMs: Date.now() - minutesAgo * minute, ageMinutes: 0, live: true,
    source: 'antigravity-quota-summary', windows: [{ label: 'Weekly', percent: 25 }],
  } };
}

test('a restored quota survives Refresh without configuration and stays cached in usage', async t => {
  const original = reading(12);
  const app = await dashboard(t, [original]);
  const disk = await app.usage();
  assert.equal(disk.cache.source, 'disk');
  const result = await app.refresh();
  assert.equal(app.calls.mock.callCount(), 0);
  assert.deepEqual(result.windows, original.rateLimits.windows);
  assert.equal(result.live, false);
  assert.equal(result.ageMinutes, 12);
  assert.match(result.note, /ANTIGRAVITY_CLIENT_SECRET/);
  assert.equal(disk.accounts[0].rateLimits.live, false);
  assert.equal(disk.accounts[0].rateLimits.ageMinutes, 12);
  assert.deepEqual((await app.usage()).accounts[0].rateLimits, result);
});

test('a fresh aggregate cannot revive old, future, invalid or out-of-scope quotas', async t => {
  const app = await dashboard(t, [
    reading(61), reading(-2), { ...reading(2), remote: true },
    { ...reading(2), id: 'antigravity-other' }, { ...reading(2), provider: 'claude' },
    { ...reading(2), rateLimits: { ...reading(2).rateLimits, windows: [] } },
    { ...reading(2), rateLimits: { ...reading(2).rateLimits, windows: [{ percent: 102 }] } },
    { ...reading(2), rateLimits: { ...reading(2).rateLimits, source: 'other-provider' } },
  ]);
  const disk = await app.usage();
  const result = await app.refresh();
  assert.match(result.error, /ANTIGRAVITY_CLIENT_SECRET/);
  assert.equal(app.calls.mock.callCount(), 0);
  assert.equal(disk.accounts[0].rateLimits?.windows, undefined);
  assert.equal(disk.accounts[1].rateLimits?.windows, undefined);
});

function quota(...fractions) {
  return { groups: [{ buckets: fractions.map(remainingFraction => ({ remainingFraction })) }] };
}

async function mockQuota(app, reply) {
  await app.signIn({ access: randomUUID(), expires: Date.now() + 60 * minute });
  app.calls.mock.mockImplementation(async url => url.endsWith(':retrieveUserQuotaSummary')
    ? reply() : new Response('invalid optional plan metadata'));
}

for (const [name, invalid] of [
  ['invalid JSON', marker => new Response('{' + marker)],
  ['empty groups', () => Response.json({ groups: [] })],
]) {
  test(`${name} and a subsequent outage preserve the last good Antigravity reading`, async t => {
    const app = await dashboard(t);
    const marker = randomUUID();
    const logs = [];
    t.mock.method(console, 'error', message => logs.push(message));
    let reply = () => Response.json(quota(0.75));
    await mockQuota(app, () => reply());
    const first = await app.refresh();
    assert.equal(first.live, true);
    assert.equal(first.windows[0].percent, 25);
    t.mock.method(Date, 'now', () => first.fetchedAtMs + 9 * minute);
    for (const [response, reason] of [
      [() => invalid(marker), /no usable quota/i],
      [() => new Response(marker, { status: 503 }), /quota refresh failed/i],
    ]) {
      reply = response;
      const result = await app.refresh();
      const diagnostics = await app.cache();
      assert.ok(!JSON.stringify([result, diagnostics, logs]).includes(marker));
      assert.equal(result.live, false);
      assert.equal(result.ageMinutes, 9);
      assert.equal(result.fetchedAtMs, first.fetchedAtMs);
      assert.deepEqual(result.windows, first.windows);
      assert.match(result.note, reason);
      assert.equal(diagnostics.backingOff[0].message, result.note);
    }
    reply = () => Response.json(quota(1, 0));
    const recovered = await app.refresh();
    assert.equal(recovered.live, true);
    assert.deepEqual(recovered.windows.map(w => [w.percent, w.remainingPercent]), [[0, 100], [100, 0]]);
    assert.deepEqual((await app.cache()).backingOff, []);
  });
}

test('bad quota fields cannot replace a restored zero percent observation', async t => {
  const saved = reading(13);
  saved.rateLimits.windows[0].percent = 0;
  const app = await dashboard(t, [saved]);
  await app.usage();
  t.mock.method(console, 'error', () => {});
  let body;
  await mockQuota(app, () => new Response(body));
  for (const invalid of [
    null, {}, { groups: {} }, { groups: [null] }, { groups: [{ buckets: {} }] },
    { groups: [{ buckets: [null] }] }, quota(), quota(undefined), quota(null), quota('0'),
    quota(-0.01), quota(1.01), quota(0.5, false), { ...quota(0.5), error: {} },
    { groups: [{ buckets: [{ remainingFraction: 0.5, resetTime: 'invalid' }] }] },
    '{"groups":[{"buckets":[{"remainingFraction":1e999}]}]}',
  ]) {
    body = typeof invalid === 'string' ? invalid : JSON.stringify(invalid);
    const result = await app.refresh();
    assert.equal(result.live, false);
    assert.equal(result.ageMinutes, 13);
    assert.equal(result.windows[0].percent, 0);
    assert.match(result.note, /no usable quota/i);
    assert.deepEqual((await app.usage()).accounts[0].rateLimits, result);
  }
});

test('unsupported summaries without a usable cache report an error until a valid zero arrives', async t => {
  const app = await dashboard(t, [reading(61)]);
  await app.usage();
  t.mock.method(console, 'error', () => {});
  let summary = { groups: [] };
  await mockQuota(app, () => Response.json(summary));
  const missing = await app.refresh();
  assert.match(missing.error, /no usable quota/i);
  assert.equal(missing.windows, undefined);
  assert.equal(missing.live, undefined);
  summary = quota(0);
  const valid = await app.refresh();
  assert.equal(valid.live, true);
  assert.equal(valid.windows[0].remainingPercent, 0);
  assert.equal(valid.windows[0].percent, 100);
});
