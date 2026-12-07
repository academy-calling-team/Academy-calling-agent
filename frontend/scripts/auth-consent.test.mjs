import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi } from '../server/api.ts';

const originalFetch = globalThis.fetch;
let calls;
beforeEach(() => {
  calls = [];
  process.env.ACADEMY_BACKEND_URL = 'https://backend.invalid/shared';
  process.env.FRONTEND_ORIGIN = 'http://127.0.0.1:5173';
  globalThis.fetch = async (url, init) => {
    calls.push({ url, ...init });
    if (url.endsWith('/auth/me')) return Response.json({ inquirer_id: 'fixture-owner', login_name: 'fixture' });
    if (url.endsWith('/auth/login')) return Response.json({ access_token: 'fixture-token', expires_at: new Date(Date.now() + 3600000).toISOString() });
    return Response.json({ registered: true, inquiry_id: 'fixture-inquiry' });
  };
});
afterEach(() => { globalThis.fetch = originalFetch; });
function post(path, body, headers = {}) {
  return handleApi(new Request('http://127.0.0.1:5173/api/' + path, {
    method: 'POST', headers: { origin: 'http://127.0.0.1:5173', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }));
}
const account = { login_name: 'fixture', password: 'fixture-password-123' };
for (const consent of [undefined, false, 'true']) {
  test(`registration rejects consent ${String(consent)} before upstream`, async () => {
    assert.equal((await post('auth/register', { ...account, terms_agreed: consent, overseas_transfer_agreed: true })).status, 422);
    assert.equal(calls.length, 0);
  });
}
for (const consent of [undefined, false, 'true']) {
  test(`registration rejects overseas transfer consent ${String(consent)} before upstream`, async () => {
    assert.equal((await post('auth/register', { ...account, terms_agreed: true, overseas_transfer_agreed: consent })).status, 422);
    assert.equal(calls.length, 0);
  });
}
test('registration forwards explicit boolean consent', async () => {
  assert.equal((await post('auth/register', { ...account, terms_agreed: true, overseas_transfer_agreed: true })).status, 201);
  assert.deepEqual(JSON.parse(calls[0].body), { ...account, terms_agreed: true, overseas_transfer_agreed: true });
});

test('academy registration forwards only the account type, and rejects admin as a type', async () => {
  assert.equal((await post('auth/register', { ...account, terms_agreed: true, overseas_transfer_agreed: true, account_type: 'academy' })).status, 201);
  assert.equal(JSON.parse(calls[0].body).account_type, 'academy');
  assert.equal((await post('auth/register', { ...account, terms_agreed: true, overseas_transfer_agreed: true, account_type: 'admin' })).status, 422);
  assert.equal(calls.length, 1);
});

test('my-academy writes require an authenticated cookie and preserve PUT and version', async () => {
  assert.equal((await post('my-academy', {})).status, 401);
  assert.equal(calls.length, 0);
  const response = await handleApi(new Request('http://127.0.0.1:5173/api/my-academy', {
    method: 'PUT',
    headers: { origin: 'http://127.0.0.1:5173', 'content-type': 'application/json',
      cookie: 'hakwon_backend_session=fixture-token' },
    body: JSON.stringify({ version: 3 }),
  }));
  assert.equal(response.status, 200);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].headers.Authorization, 'Bearer fixture-token');
  assert.deepEqual(JSON.parse(calls[0].body), { version: 3 });
});
test('login stores token in HttpOnly cookie without sending consent', async () => {
  const r = await post('auth/login', account);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.deepEqual(JSON.parse(calls[0].body), account);
  assert.equal((await r.text()).includes('fixture-token'), false);
});
test('cross-origin registration is rejected', async () => {
  assert.equal((await post('auth/register', { ...account, terms_agreed: true, overseas_transfer_agreed: true }, { origin: 'https://outside.invalid' })).status, 403);
  assert.equal(calls.length, 0);
});
test('inquiry owner comes from authenticated session and key is forwarded', async () => {
  const r = await post('inquiries', { inquirer_id: 'forged', academy_id: 'fixture-academy', student: {}, question_codes: ['shuttle'] }, {
    cookie: 'hakwon_backend_session=fixture-token', 'Idempotency-Key': 'fixture-key',
  });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(calls[1].body).inquirer_id, 'fixture-owner');
  assert.equal(calls[1].headers['Idempotency-Key'], 'fixture-key');
});

test('registration field validation covers format, password bounds and confirmation', async () => {
  const { registrationErrors } = await import('../src/lib/auth-validation.ts');
  assert.deepEqual(registrationErrors('valid_name', 'a'.repeat(12), 'a'.repeat(12)), {
    login_name: '', password: '', confirm_password: '',
  });
  for (const name of ['', 'ab', 'Uppercase', 'bad-name', 'a'.repeat(33)]) {
    assert.ok(registrationErrors(name, 'a'.repeat(12), 'a'.repeat(12)).login_name);
  }
  for (const password of ['', 'a'.repeat(11), 'a'.repeat(129)]) {
    assert.ok(registrationErrors('valid_name', password, password).password);
  }
  assert.equal(registrationErrors('valid_name', '😀'.repeat(12), '😀'.repeat(12)).password, '');
  assert.ok(registrationErrors('valid_name', 'a'.repeat(12), '').confirm_password);
  assert.ok(registrationErrors('valid_name', 'a'.repeat(12), 'b'.repeat(12)).confirm_password);
});

test('availability uses POST and forwards only login_name without session credentials', async () => {
  globalThis.fetch = async (url, init) => {
    calls.push({ url, ...init });
    return Response.json({ available: false, extra: 'internal' });
  };
  const response = await post('auth/login-name-availability', { login_name: 'taken_name', password: 'do-not-forward' }, {
    cookie: 'hakwon_backend_session=do-not-forward',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { available: false });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(calls[0].url, 'https://backend.invalid/shared/auth/login-name-availability');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body), { login_name: 'taken_name' });
  assert.equal(calls[0].headers.Authorization, undefined);
});

test('availability rejects invalid and cross-origin requests without contacting backend', async () => {
  assert.equal((await post('auth/login-name-availability', { login_name: 'Invalid!' })).status, 422);
  assert.equal((await post('auth/login-name-availability', { login_name: 'valid_name' }, { origin: 'https://outside.invalid' })).status, 403);
  assert.equal((await handleApi(new Request('http://127.0.0.1:5173/api/auth/login-name-availability'))).status, 405);
  assert.equal(calls.length, 0);
});

test('availability preserves throttling and never treats errors or malformed data as available', async () => {
  globalThis.fetch = async () => Response.json({ detail: 'rate limit' }, { status: 429, headers: { 'Retry-After': '60' } });
  const limited = await post('auth/login-name-availability', { login_name: 'valid_name' });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  for (const response of [Response.json({ available: 'false' }), Response.json({}, { status: 500 })]) {
    globalThis.fetch = async () => response;
    assert.equal((await post('auth/login-name-availability', { login_name: 'valid_name' })).status, 503);
  }
});
