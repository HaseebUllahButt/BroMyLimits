const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { server } = require('../server');

test('Antigravity only requires OAuth client configuration when renewing a token', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'bml-oauth-'));
  const auth = path.join(home, 'auth.json');
  // Isolate both the auth store and IDE discovery (no pgrep on this PATH).
  const env = process.env;
  process.env = { CC_USAGE_HOME: home, PI_AUTH_PATH: auth, PATH: home };
  t.after(async () => {
    process.env = env;
    server.close();
    await rm(home, { recursive: true, force: true });
  });

  const id = randomUUID(), secret = randomUUID(), refresh = randomUUID(), access = randomUUID();
  const localFetch = global.fetch;
  let renewals = 0, requests = 0, matched = false;
  t.mock.method(global, 'fetch', async (url, { body, headers }) => {
    requests++;
    if (url === 'https://oauth2.googleapis.com/token') {
      renewals++;
      matched = body.get('client_id') === id && body.get('client_secret') === secret
        && body.get('refresh_token') === refresh && body.get('grant_type') === 'refresh_token';
      return Response.json({ access_token: access, expires_in: 3600 });
    }
    if (headers.Authorization !== 'Bearer ' + access) throw new Error('Unexpected quota authorization');
    return Response.json({ groups: [{ buckets: [{ remainingFraction: 0.75 }] }] });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/refresh-limits?id=antigravity-default`;
  async function limits() {
    const response = await localFetch(endpoint, { method: 'POST' });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(![id, secret, refresh, access].some(value => JSON.stringify(result).includes(value)));
    return result['antigravity-default'];
  }

  await writeFile(auth, JSON.stringify({ antigravity: { refresh } }));
  for (const config of [{}, { ANTIGRAVITY_CLIENT_ID: id }, { ANTIGRAVITY_CLIENT_SECRET: secret },
    { ANTIGRAVITY_CLIENT_ID: id, ANTIGRAVITY_CLIENT_SECRET: '  ' }]) {
    process.env = { CC_USAGE_HOME: home, PI_AUTH_PATH: auth, PATH: home, ...config };
    const result = await limits();
    assert.equal(requests, 0);
    assert.match(result.error, /Antigravity.*ANTIGRAVITY_CLIENT_ID.*ANTIGRAVITY_CLIENT_SECRET/);
  }

  // A usable token still works. Keep the last quota visible if renewal later fails.
  await writeFile(auth, JSON.stringify({ antigravity: { access, refresh, expires: Date.now() + 3600000 } }));
  assert.equal((await limits()).windows[0].percent, 25);
  assert.equal(renewals, 0);
  await writeFile(auth, JSON.stringify({ antigravity: { access, refresh, expires: 1 } }));
  const cached = await limits();
  assert.equal(cached.live, false);
  assert.match(cached.note, /ANTIGRAVITY_CLIENT_SECRET/);
  assert.equal(cached.windows[0].percent, 25);

  process.env.ANTIGRAVITY_CLIENT_ID = id;
  process.env.ANTIGRAVITY_CLIENT_SECRET = secret;
  assert.equal((await limits()).live, true);
  assert.ok(matched);
  assert.equal((await limits()).live, true);
  assert.equal(renewals, 1, 'the renewed access token should be reused');
});
