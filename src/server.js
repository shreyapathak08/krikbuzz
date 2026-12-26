import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { TEAMS, OVERS, scorecard, nextBall, snapshot, points } from './engine.js';
import * as ai from './ai.js';

const env = process.env, PORT = env.PORT ?? 3000;
const SECRET = env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const db = new DatabaseSync(env.DB_FILE || 'krikbuzz.db');
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, pass TEXT, role TEXT);
CREATE TABLE IF NOT EXISTS balls(seq INTEGER PRIMARY KEY AUTOINCREMENT, match TEXT, game INT, data TEXT);
CREATE INDEX IF NOT EXISTS balls_game ON balls(match, game, seq);
CREATE TABLE IF NOT EXISTS preds(user INT, match TEXT, game INT, innings INT, over INT, bucket TEXT, points INT, UNIQUE(user,match,game,innings,over));
CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY, match TEXT, user INT, name TEXT, text TEXT, at INT);`);
const q = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
const verify = (pw, stored) => crypto.timingSafeEqual(Buffer.from(hash(pw, stored.split(':')[0])), Buffer.from(stored));
const mac = p => crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
const sign = u => { const p = Buffer.from(JSON.stringify({ id: u.id, exp: Date.now() + 864e5 })).toString('base64url'); return `${p}.${mac(p)}`; };
if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) run('INSERT OR IGNORE INTO users(email,name,pass,role) VALUES(?,?,?,?)', env.ADMIN_EMAIL.toLowerCase(), 'Admin', hash(env.ADMIN_PASSWORD), 'admin');

const rooms = new Map();
const local = (m, msg) => { const s = JSON.stringify(msg); for (const ws of rooms.get(m) || []) { if (ws.readyState !== 1 || (msg.type === 'ball' && msg.seq <= ws.last)) continue; if (msg.type === 'ball') ws.last = msg.seq; ws.send(s); } };
let publish = local;
if (env.REDIS_URL) {
  const { default: Redis } = await import('ioredis');
  const pub = new Redis(env.REDIS_URL), sub = new Redis(env.REDIS_URL);
  await sub.subscribe('kb'); sub.on('message', (_, s) => { const [m, msg] = JSON.parse(s); local(m, msg); });
  publish = (m, msg) => pub.publish('kb', JSON.stringify([m, msg]));
}

const M = 'demo';
const game = () => q('SELECT COALESCE(MAX(game),1) g FROM balls WHERE match=?', M)[0].g;
const gameBalls = g => q('SELECT seq, data FROM balls WHERE match=? AND game=? ORDER BY seq', M, g).map(r => ({ seq: r.seq, ...JSON.parse(r.data) }));
const toBall = r => ({ type: 'ball', seq: r.seq, game: r.game, ...JSON.parse(r.data) });
const openOver = () => {
  const g = game(), b = gameBalls(g).at(-1);
  if (!b) return { game: g, innings: 1, over: 1 };
  if (b.innings === 2 && (b.inningsEnd || b.over === OVERS)) return { game: g + 1, innings: 1, over: 1 };
  if (b.inningsEnd || b.over === OVERS) return { game: g, innings: 2, over: 1 };
  return { game: g, innings: b.innings, over: b.over + 1 };
};

function deliver() {
  let g = game(), balls = gameBalls(g);
  if (balls.at(-1)?.inningsEnd && balls.at(-1).innings === 2) { g++; balls = []; }
  const b = nextBall(balls), all = [...balls, b];
  Object.assign(b, snapshot(all));
  const seq = Number(run('INSERT INTO balls(match,game,data) VALUES(?,?,?)', M, g, JSON.stringify(b)).lastInsertRowid);
  publish(M, { type: 'ball', seq, game: g, ...b });
  const legal = !['wide', 'noball'].includes(b.extra);
  const s = scorecard(all)[b.innings - 1];
  if (b.inningsEnd || (legal && s.legal % 6 === 0)) {
    for (const p of q('SELECT rowid id, bucket FROM preds WHERE match=? AND game=? AND innings=? AND over=?', M, g, b.innings, b.over))
      run('UPDATE preds SET points=? WHERE rowid=?', points(p.bucket, s.overs[b.over - 1]), p.id);
    publish(M, { type: 'scored', over: b.over });
  }
  // AI runs after the ball is already out, so a slow model never delays the feed.
  ai.commentary(b, rooms.get(M)?.size > 0).then(text => { run("UPDATE balls SET data=json_set(data,'$.commentary',?) WHERE seq=?", text, seq); publish(M, { type: 'commentary', seq, text }); }).catch(console.error);
  if (b.inningsEnd) ai.summary(s).then(x => publish(M, { type: 'summary', team: s.team, ...x })).catch(console.error);
  return { seq, ...b };
}

const app = express();
app.use(express.json({ limit: '4kb' }), express.static('public'));
const fail = (res, code, error) => res.status(code).json({ error });
const auth = (req, res, next) => {
  const [p, sig] = (req.headers.authorization || '').replace('Bearer ', '').split('.');
  if (p && sig && sig.length === mac(p).length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(mac(p)))) {
    const { id, exp } = JSON.parse(Buffer.from(p, 'base64url'));
    if (exp > Date.now() && (req.user = q('SELECT id,email,name,role FROM users WHERE id=?', id)[0])) return next();
  }
  fail(res, 401, 'Log in to continue');
};
const session = u => ({ token: sign(u), user: { id: u.id, email: u.email, name: u.name, role: u.role } });
const tries = new Map();
const limited = (key, max, ms) => { const now = Date.now(), a = (tries.get(key) || []).filter(t => now - t < ms); const over = a.length >= max; if (!over) a.push(now); tries.set(key, a); return over; };

app.get('/api/health', (_, res) => res.json({ status: 'ok' }));
app.post('/api/auth/signup', (req, res) => {
  const { email, password, name } = req.body || {};
  if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email) || typeof password !== 'string' || password.length < 6 || typeof name !== 'string' || !name.trim()) return fail(res, 400, 'Enter a name, a valid email and a password of 6+ characters');
  try { run('INSERT INTO users(email,name,pass,role) VALUES(?,?,?,?)', email.toLowerCase(), name.trim().slice(0, 30), hash(password), 'fan'); }
  catch { return fail(res, 409, 'That email already has an account'); }
  res.status(201).json(session(q('SELECT * FROM users WHERE email=?', email.toLowerCase())[0]));
});
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (limited('login' + String(email).toLowerCase(), 10, 60000)) return fail(res, 429, 'Too many attempts. Wait a minute');
  const u = q('SELECT * FROM users WHERE email=?', String(email).toLowerCase())[0];
  if (!u || typeof password !== 'string' || !verify(password, u.pass)) return fail(res, 401, 'Wrong email or password');
  res.json(session(u));
});
app.get('/api/matches', (_, res) => res.json({ matches: [{ id: M, teams: TEAMS.map(t => t.name), status: 'live', format: 'T20' }] }));
app.param('id', (req, res, next, id) => id === M ? next() : fail(res, 404, 'Match not found'));
app.get('/api/matches/:id/balls', (req, res) => res.json({ balls: q('SELECT * FROM balls WHERE match=? AND seq>? ORDER BY seq', M, Number(req.query.since) || 0).map(toBall) }));
app.get('/api/matches/:id/open-over', (_, res) => res.json(openOver()));
app.post('/api/matches/:id/predictions', auth, (req, res) => {
  const { innings, over, bucket } = req.body || {};
  if (!['0-5', '6-10', '11+'].includes(bucket) || !Number.isInteger(over) || !Number.isInteger(innings)) return fail(res, 400, 'Send innings, over and a bucket of 0-5, 6-10 or 11+');
  const o = openOver();
  if (innings !== o.innings || over !== o.over) return fail(res, 409, `Locked. Predictions are open for innings ${o.innings}, over ${o.over}`);
  try { run('INSERT INTO preds(user,match,game,innings,over,bucket) VALUES(?,?,?,?,?,?)', req.user.id, M, o.game, innings, over, bucket); }
  catch { return fail(res, 409, 'You already predicted this over'); }
  res.status(201).json({ ok: true, innings, over, bucket });
});
app.get('/api/matches/:id/leaderboard', (_, res) => res.json({ leaderboard: q('SELECT u.id userId, u.name, SUM(p.points) points, COUNT(p.points) scored FROM preds p JOIN users u ON u.id=p.user WHERE p.match=? AND p.points IS NOT NULL GROUP BY u.id ORDER BY points DESC, scored LIMIT 50', M) }));
app.get('/api/matches/:id/chat', (_, res) => res.json({ messages: q('SELECT id,name,text,at FROM chat WHERE match=? ORDER BY id DESC LIMIT 50', M).reverse() }));
app.post('/api/matches/:id/chat', auth, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 200) return fail(res, 400, 'Write 1 to 200 characters');
  if (limited('chat' + req.user.id, 5, 10000)) return fail(res, 429, 'Slow down: 5 messages per 10 seconds');
  if (await ai.isAbusive(text)) return fail(res, 422, 'Message blocked by moderation');
  const at = Date.now(), id = Number(run('INSERT INTO chat(match,user,name,text,at) VALUES(?,?,?,?,?)', M, req.user.id, req.user.name, text, at).lastInsertRowid);
  const msg = { id, name: req.user.name, text, at };
  publish(M, { type: 'chat', ...msg }); res.status(201).json(msg);
});
app.post('/api/matches/:id/react', auth, (req, res) => {
  if (!['🔥', '👏', '😱', '💛'].includes(req.body?.emoji)) return fail(res, 400, 'Unknown reaction');
  if (limited('react' + req.user.id, 10, 5000)) return fail(res, 429, 'Too many reactions');
  publish(M, { type: 'reaction', emoji: req.body.emoji }); res.json({ ok: true });
});
app.post('/api/matches/:id/ask', auth, async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question || question.length > 200) return fail(res, 400, 'Ask a question of up to 200 characters');
  if (limited('ask' + req.user.id, 10, 60000)) return fail(res, 429, 'Too many questions. Wait a minute');
  res.json({ answer: await ai.ask(question, scorecard(gameBalls(game()))) });
});
app.post('/api/matches/:id/simulate', auth, (req, res) => {
  if (req.user.role !== 'admin') return fail(res, 403, 'Admins only');
  const n = Math.min(Math.max(Number(req.body?.count) || 1, 1), 30);
  res.json({ balls: Array.from({ length: n }, deliver) });
});
app.use((err, _req, res, _next) => fail(res, err.status || 500, 'Request failed'));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://x'), m = u.searchParams.get('matchId'), since = u.searchParams.get('since');
  if (m !== M) return ws.close(1008, 'Unknown match');
  // Replay and subscribe happen in one synchronous block: no ball can slip between them.
  ws.last = Number(since) || 0; ws.alive = true;
  const missed = since === null ? q('SELECT * FROM balls WHERE match=? ORDER BY seq DESC LIMIT 30', M).reverse() : q('SELECT * FROM balls WHERE match=? AND seq>? ORDER BY seq', M, ws.last);
  for (const r of missed) { const b = toBall(r); ws.send(JSON.stringify(b)); ws.last = b.seq; }
  if (!rooms.has(m)) rooms.set(m, new Set());
  rooms.get(m).add(ws);
  ws.on('pong', () => ws.alive = true);
  ws.on('error', () => ws.terminate());
  ws.on('close', () => rooms.get(m).delete(ws));
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } } }, 30000).unref();
server.listen(PORT, () => {
  console.log(`Krikbuzz Live on http://localhost:${server.address().port}`);
  if (env.SIMULATOR !== 'off') setInterval(deliver, Number(env.BALL_MS) || 2500);
});
