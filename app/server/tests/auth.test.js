import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { boot, signUp } from './helpers.js';

let ctx;
before(async () => { ctx = await boot(); });
after(() => ctx.close());

describe('auth', () => {
  test('register stores a bcrypt hash, never the plain password', async () => {
    const { credentials } = await signUp(ctx.app);
    const { rows } = await ctx.db.query('SELECT password_hash FROM users WHERE email = $1', [credentials.email]);
    assert.notEqual(rows[0].password_hash, credentials.password);
    assert.match(rows[0].password_hash, /^\$2[aby]\$12\$/);
  });

  test('register rejects weak passwords and bad emails', async () => {
    const res = await request(ctx.app).post('/api/auth/register')
      .send({ name: 'Bob Smith', email: 'not-an-email', password: 'short', role: 'volunteer' });
    assert.equal(res.status, 400);
    assert.ok(res.body.details.some((d) => d.field === 'password'));
    assert.ok(res.body.details.some((d) => d.field === 'email'));
  });

  test('NGO accounts require an organisation name', async () => {
    const res = await request(ctx.app).post('/api/auth/register')
      .send({ name: 'Org Owner', email: 'o@test.org', password: 'Password123', role: 'ngo' });
    assert.equal(res.status, 400);
  });

  test('duplicate email returns 409', async () => {
    const { credentials } = await signUp(ctx.app);
    const res = await request(ctx.app).post('/api/auth/register').send(credentials);
    assert.equal(res.status, 409);
  });

  test('login succeeds with the right password and sets an httpOnly cookie', async () => {
    const { credentials } = await signUp(ctx.app);
    const res = await request(ctx.app).post('/api/auth/login')
      .send({ email: credentials.email, password: credentials.password });
    assert.equal(res.status, 200);
    assert.match(res.headers['set-cookie'][0], /HttpOnly/i);
  });

  test('login fails with a wrong password or unknown email (same message)', async () => {
    const { credentials } = await signUp(ctx.app);
    const wrong = await request(ctx.app).post('/api/auth/login').send({ email: credentials.email, password: 'nope-nope' });
    const unknown = await request(ctx.app).post('/api/auth/login').send({ email: 'ghost@test.org', password: 'nope-nope' });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error, unknown.body.error);
  });

  test('SQL injection in the login form does not authenticate', async () => {
    const attempts = [
      { email: "x' OR '1'='1@test.org", password: "' OR '1'='1" },
      { email: 'a@test.org', password: "' OR 1=1 --" },
    ];
    for (const body of attempts) {
      const res = await request(ctx.app).post('/api/auth/login').send(body);
      assert.ok([400, 401].includes(res.status), `got ${res.status}`);
      assert.equal(res.headers['set-cookie'], undefined);
    }
  });

  test('/me requires a session and returns the profile when logged in', async () => {
    assert.equal((await request(ctx.app).get('/api/auth/me')).status, 401);
    const { agent, user } = await signUp(ctx.app);
    const res = await agent.get('/api/auth/me');
    assert.equal(res.status, 200);
    assert.equal(res.body.user.id, user.id);
    assert.equal(res.body.user.password_hash, undefined);
  });

  test('a forged or tampered token is treated as anonymous', async () => {
    const res = await request(ctx.app).get('/api/auth/me').set('Cookie', 'token=abc.def.ghi');
    assert.equal(res.status, 401);
  });

  test('PATCH /me updates interests without wiping other fields', async () => {
    const { agent } = await signUp(ctx.app, { city: 'Noida', interests: ['trees'] });
    const res = await agent.patch('/api/auth/me').send({ interests: ['education', 'health'] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.user.interests, ['education', 'health']);
    assert.equal(res.body.user.city, 'Noida');
    const again = await agent.patch('/api/auth/me').send({ name: 'New Name' });
    assert.deepEqual(again.body.user.interests, ['education', 'health']);
  });

  test('logout clears the cookie', async () => {
    const { agent } = await signUp(ctx.app);
    assert.equal((await agent.post('/api/auth/logout')).status, 204);
    assert.equal((await agent.get('/api/auth/me')).status, 401);
  });
});
