import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { scorecard, points } from '../src/engine.js';
import { ask, grounded, REFUSAL } from '../src/ai.js';

const ball = o => ({ innings: 1, over: 1, batter: 'A Sharma', bowler: 'R Jadeja', runs: 0, extra: null, wicket: false, ...o });
test('wides add a run but not a legal ball', () => { const [s] = scorecard([ball({ extra: 'wide' }), ball({ runs: 4 })]); assert.equal(s.runs, 5); assert.equal(s.legal, 1); });
test('prediction points', () => { assert.equal(points('0-5', 5), 10); assert.equal(points('6-10', 11), 3); assert.equal(points('0-5', 11), 0); });
test('answers are grounded or refused', async () => {
  const inns = scorecard([ball({ runs: 6 })]);
  assert.match(await ask('who is the top scorer?', inns), /A Sharma, 6 runs/);
  assert.equal(await ask('who will win?', inns), REFUSAL);
  assert.equal(grounded('A 95 metre six', { runs: 6 }), false);
});

test('HTTP and WebSocket contract', async t => {
  const p = spawn(process.execPath, ['--experimental-sqlite', 'src/server.js'], { env: { ...process.env, PORT: 0, DB_FILE: ':memory:', SIMULATOR: 'off', ADMIN_EMAIL: 'a@x.in', ADMIN_PASSWORD: 'secret123', LLM_API_KEY: '' } });
  t.after(() => p.kill());
  const port = await new Promise(res => p.stdout.on('data', d => { const m = String(d).match(/:(\d+)/); if (m) res(m[1]); }));
  const base = `http://localhost:${port}/api`, demo = '/matches/demo';
  const call = async (path, body, token) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) }); return [r.status, await r.json()]; };
  assert.deepEqual((await call('/health'))[1], { status: 'ok' });
  const fan = (await call('/auth/signup', { email: 'f@x.in', password: 'secret123', name: 'Fan' }))[1].token;
  const admin = (await call('/auth/login', { email: 'a@x.in', password: 'secret123' }))[1].token;
  assert.equal((await call(demo + '/simulate', {}, fan))[0], 403);
  const pick = { innings: 1, over: 1, bucket: '6-10' };
  assert.equal((await call(demo + '/predictions', pick, fan))[0], 201);
  assert.equal((await call(demo + '/predictions', pick, fan))[0], 409);
  await call(demo + '/simulate', { count: 12 }, admin);
  assert.equal((await call(demo + '/predictions', pick, fan))[0], 409);
  assert.equal((await call(demo + '/leaderboard'))[1].leaderboard.length, 1);
  assert.equal((await call(demo + '/balls?since=10'))[1].balls.length, 2);

  const got = [];
  const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=demo&since=5`);
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') got.push(m.seq); });
  await new Promise(r => ws.on('open', r));
  await call(demo + '/simulate', {}, admin);
  await new Promise(r => setTimeout(r, 200)); ws.close();
  assert.deepEqual(got, [6, 7, 8, 9, 10, 11, 12, 13]);

  assert.equal((await call(demo + '/chat', { text: 'you idiot' }, fan))[0], 422);
  for (let i = 0; i < 4; i++) assert.equal((await call(demo + '/chat', { text: 'what a shot' }, fan))[0], 201);
  assert.equal((await call(demo + '/chat', { text: 'again' }, fan))[0], 429);
});
