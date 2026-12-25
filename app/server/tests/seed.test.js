import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { boot, signUp, sampleEvent } from './helpers.js';

describe('demo top-up (used on a live database)', () => {
  let ctx;
  let topUpDemoData;
  before(async () => {
    ctx = await boot();
    // imported lazily: seed.js opens a database pool, which must only happen after boot() selects the test DB
    ({ topUpDemoData } = await import('../scripts/seed.js'));
  });
  after(() => ctx.close());

  const counts = async () => (await ctx.db.query(
    `SELECT (SELECT COUNT(*)::int FROM ngos) AS ngos, (SELECT COUNT(*)::int FROM events) AS events,
            (SELECT COUNT(*)::int FROM users) AS users`,
  )).rows[0];

  test('adds missing demo NGOs and events without touching real data', async () => {
    const realNgo = await signUp(ctx.app, { role: 'ngo', orgName: 'A Real Organisation' });
    const real = await realNgo.agent.post('/api/events').send(sampleEvent({ title: 'A real event' }));
    const volunteer = await signUp(ctx.app);
    await volunteer.agent.post(`/api/events/${real.body.id}/register`);
    const before = await counts();

    const added = await topUpDemoData();
    assert.deepEqual(added, { ngos: 6, events: 22 });

    const after = await counts();
    assert.equal(after.ngos, before.ngos + 6);
    assert.equal(after.events, before.events + 22);
    assert.equal(after.users, before.users + 6, 'no volunteers are created, and none are removed');

    // the real event, its registration and both real accounts survived
    const ev = (await request(ctx.app).get(`/api/events/${real.body.id}`)).body.event;
    assert.equal(ev.title, 'A real event');
    assert.equal(ev.registeredCount, 1);
    assert.equal((await volunteer.agent.get('/api/auth/me')).status, 200);
  });

  test('is idempotent: running it again adds nothing', async () => {
    const before = await counts();
    assert.deepEqual(await topUpDemoData(), { ngos: 0, events: 0 });
    assert.deepEqual(await counts(), before);
  });

  test('only fills in what is missing (e.g. after someone deleted a demo event)', async () => {
    await ctx.db.query(`DELETE FROM events WHERE title = 'Marina Beach Clean-up'`);
    assert.deepEqual(await topUpDemoData(), { ngos: 0, events: 1 });
  });

  test('every demo city has events to show', async () => {
    for (const [lat, lng] of [[19.076, 72.8777], [18.5204, 73.8567], [12.9716, 77.5946], [17.385, 78.4867], [13.0827, 80.2707], [22.5726, 88.3639]]) {
      const res = await request(ctx.app).get('/api/events').query({ lat, lng, radiusKm: 25 });
      assert.ok(res.body.total >= 2, `no events near ${lat},${lng}`);
    }
  });
});
