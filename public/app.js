const $ = s => document.querySelector(s), API = '/api/matches/demo';
let token = localStorage.token, last = 0, balls = [], alerts = false, wait = 500;
const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls || '' });
const toast = t => { $('#toast').textContent = t; $('#toast').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => $('#toast').hidden = true, 3500); };
async function api(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) }).catch(() => { throw Error('You are offline. Try again when connected.'); });
  const d = await r.json();
  if (r.status === 401) show('account');
  if (!r.ok) throw Error(d.error);
  return d;
}
const tabs = { live: 'Live', predict: 'Predict', chat: 'Chat', ask: 'Ask', board: 'Ranks' };
function show(id) {
  document.querySelectorAll('section').forEach(s => s.classList.toggle('on', s.id === id));
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === id));
  if (id === 'board') ranks(); if (id === 'predict') over();
}
for (const [id, label] of Object.entries(tabs)) { const b = el('button', label); b.role = 'tab'; b.dataset.t = id; b.onclick = () => show(id); $('nav').append(b); }
show('live');

const mark = b => b.wicket ? 'W' : b.extra ? (b.extra === 'wide' ? 'Wd' : 'Nb') : String(b.runs);
function board() {
  const b = balls.at(-1); if (!b) return;
  const s = b.score;
  $('#team').textContent = s.team; $('#score').textContent = `${s.runs}/${s.wickets}`;
  $('#overs').textContent = `${s.overs} overs`; $('#rr').textContent = `Run rate ${s.runRate.toFixed(2)}`;
  $('#need').textContent = s.target ? `Need ${s.need} from ${s.ballsLeft}` : '';
  $('#win').hidden = s.chase == null; $('#meter').value = s.chase; $('#wintext').textContent = `Chase chance ${s.chase}% (estimate)`;
  $('#beads').replaceChildren(...balls.filter(x => x.game === b.game && x.innings === b.innings && x.over === b.over).map(x => el('span', mark(x), `bead ${x.wicket ? 'W' : 'r' + x.runs}`)));
  $('#crease').replaceChildren(...b.crease.map(p => el('div', `${p.name} ${p.runs} (${p.balls})`)));
  const max = Math.max(6, ...b.manhattan);
  $('#bars').replaceChildren(...b.manhattan.map((r, i) => { const bar = el('i'); bar.style.height = `${r / max * 100}%`; bar.title = `Over ${i + 1}: ${r}`; return bar; }));
}
function addBall(b) {
  if (b.seq <= last) return;
  const fresh = Date.now() - opened > 1000;
  last = b.seq; balls.push(b); if (balls.length > 60) balls.shift();
  $('#empty')?.remove();
  const li = el('li'); li.id = 'b' + b.seq;
  const text = el('div'); text.append(el('div', `${b.over}.${b.ball} ${b.bowler} to ${b.batter}`), el('small', b.commentary));
  li.append(el('span', mark(b), `bead ${b.wicket ? 'W' : 'r' + b.runs}`), text);
  $('#feed').prepend(li); $('#feed').children[60]?.remove();
  board();
  if (b.wicket && alerts && fresh) { navigator.vibrate?.(200); try { new Notification('Wicket!', { body: `${b.batter} is out. ${b.score.runs}/${b.score.wickets}` }); } catch {} toast(`Wicket! ${b.batter} is out.`); }
  if ($('#predict').classList.contains('on')) over();
}
let opened = Date.now();
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=demo${last ? '&since=' + last : ''}`);
  ws.onopen = () => { wait = 500; opened = Date.now(); $('#net').textContent = 'Live'; chat(); };
  ws.onclose = () => { $('#net').textContent = 'Reconnecting…'; setTimeout(connect, wait + Math.random() * 500); wait = Math.min(wait * 2, 8000); };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'ball') addBall(m);
    if (m.type === 'commentary') { const n = $(`#b${m.seq} small`); if (n) n.textContent = m.text; }
    if (m.type === 'chat') message(m);
    if (m.type === 'scored' && $('#board').classList.contains('on')) ranks();
    if (m.type === 'summary') $('#sum').replaceChildren(el('h2', `${m.team} innings`), el('p', m.text), ...m.highlights.map(h => el('li', h)));
    if (m.type === 'reaction') { const f = el('span', m.emoji, 'float'); f.style.left = 10 + Math.random() * 80 + '%'; document.body.append(f); setTimeout(() => f.remove(), 1600); }
  };
}
function message(m) { if ($('#m' + m.id)) return; const li = el('li'); li.id = 'm' + m.id; li.append(el('b', m.name), el('span', m.text)); $('#msgs').append(li); $('#msgs').children[50]?.remove(); }
async function chat() { try { (await api(API + '/chat')).messages.forEach(message); } catch {} }
async function over() { try { const o = await api(API + '/open-over'); $('#ptitle').textContent = `Innings ${o.innings}, over ${o.over}`; $('#ptitle').o = o; } catch (e) { toast(e.message); } }
async function ranks() {
  try { const { leaderboard } = await api(API + '/leaderboard');
    $('#ranks').replaceChildren(...(leaderboard.length ? leaderboard.map((r, i) => el('li', `${i + 1}. ${r.name}: ${r.points} points`)) : [el('li', 'No points yet. Predict the next over to get on the board.')]));
  } catch (e) { toast(e.message); }
}
const act = fn => async e => { e.preventDefault(); try { await fn(e); } catch (x) { toast(x.message); } };
$('#picks').onclick = act(async e => { const bucket = e.target.dataset.b; if (!bucket) return; const { innings, over: o } = $('#ptitle').o; await api(API + '/predictions', { innings, over: o, bucket }); toast(`Prediction saved: ${bucket} for over ${o}`); });
$('#say').onsubmit = act(async e => { const i = e.target.querySelector('input'); await api(API + '/chat', { text: i.value }); i.value = ''; });
$('#askf').onsubmit = act(async () => { const question = $('#qn').value, { answer } = await api(API + '/ask', { question }); const li = el('li'), d = el('div'); d.append(el('small', question), el('div', answer)); li.append(d); $('#answers').prepend(li); $('#qn').value = ''; });
$('#login').onsubmit = act(async e => { const d = Object.fromEntries(new FormData(e.target)); const r = await api(`/api/auth/${e.submitter?.value || 'login'}`, d); token = localStorage.token = r.token; toast(`Welcome, ${r.user.name}`); show('predict'); });
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
$('#mic').hidden = !Speech;
$('#mic').onclick = () => { const r = new Speech(); r.lang = 'en-IN'; r.onresult = e => { $('#qn').value = e.results[0][0].transcript; $('#askf').requestSubmit(); }; r.onerror = () => toast('Could not hear you. Type the question instead.'); r.start(); };
$('#alerts').onclick = async () => { alerts = !alerts; if (alerts && window.Notification) await Notification.requestPermission(); $('#alerts').textContent = alerts ? 'Alerts on' : 'Wicket alerts'; };
for (const emoji of ['🔥', '👏', '😱', '💛']) { const b = el('button', emoji); b.setAttribute('aria-label', 'React ' + emoji); b.onclick = act(() => api(API + '/react', { emoji })); $('#reacts').append(b); }
connect();
navigator.serviceWorker?.register('/sw.js');
if (!navigator.onLine) fetch(API + '/balls').then(r => r.json()).then(d => d.balls.slice(-60).forEach(addBall)).catch(() => {});
