export const OVERS = 20;
export const TEAMS = [
  { name: 'Mumbai Mavericks', players: ['A Sharma','I Kishan','S Yadav','T Varma','H Pandya','T David','R Shepherd','P Chawla','J Bumrah','T Boult','G Coetzee'] },
  { name: 'Chennai Comets', players: ['R Gaikwad','D Conway','A Rahane','S Dube','R Jadeja','MS Dhoni','D Mitchell','D Chahar','T Deshpande','M Pathirana','M Theekshana'] }
];

/** Folds one game's balls into the full scorecard. Pure, so a restart loses nothing. */
export function scorecard(balls) {
  const inns = [];
  for (const b of balls) {
    let s = inns[b.innings - 1];
    if (!s) s = inns[b.innings - 1] = { innings: b.innings, team: TEAMS[b.innings - 1].name, runs: 0, wickets: 0, legal: 0, batters: {}, bowlers: {}, overs: [], striker: 0, non: 1, next: 2 };
    const bat = (s.batters[b.batter] ||= { runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
    const bow = (s.bowlers[b.bowler] ||= { runs: 0, balls: 0, wickets: 0 });
    const legal = b.extra !== 'wide' && b.extra !== 'noball';
    const total = b.runs + (legal ? 0 : 1);
    s.runs += total; bow.runs += total;
    s.overs[b.over - 1] = (s.overs[b.over - 1] || 0) + total;
    if (b.extra !== 'wide') { bat.balls++; bat.runs += b.runs; if (b.runs === 4) bat.fours++; if (b.runs === 6) bat.sixes++; }
    if (b.runs % 2) [s.striker, s.non] = [s.non, s.striker];
    if (b.wicket) { s.wickets++; bow.wickets++; bat.out = true; if (s.batters[TEAMS[b.innings - 1].players[s.striker]]?.out) s.striker = s.next++; else s.non = s.next++; }
    if (legal) { s.legal++; bow.balls++; if (s.legal % 6 === 0) [s.striker, s.non] = [s.non, s.striker]; }
  }
  return inns;
}
export const oversText = legal => `${Math.floor(legal / 6)}.${legal % 6}`;
export const isDone = (s, target) => s.legal >= OVERS * 6 || s.wickets >= 10 || (target != null && s.runs >= target);

export function nextBall(balls, rand = Math.random) {
  const last = balls.at(-1);
  let inns = scorecard(balls), innings = last?.innings || 1;
  if (last?.inningsEnd) innings = 2;
  const s = inns[innings - 1] || { legal: 0, striker: 0, non: 1 };
  const over = Math.floor(s.legal / 6) + 1;
  const bat = TEAMS[innings - 1].players, bowl = TEAMS[2 - innings].players;
  const r = rand();
  const b = { innings, over, ball: (s.legal % 6) + 1, batter: bat[s.striker], bowler: bowl[6 + ((over - 1) % 5)], runs: 0, extra: null, wicket: false };
  if (r < .04) b.extra = 'wide';
  else if (r < .05) b.extra = 'noball';
  else if (r < .10) b.wicket = true;
  else b.runs = r < .42 ? 0 : r < .73 ? 1 : r < .81 ? 2 : r < .82 ? 3 : r < .93 ? 4 : 6;
  return b;
}

/** Attaches the score after this ball, so clients never do cricket maths. */
export function snapshot(balls) {
  const inns = scorecard(balls), b = balls.at(-1), s = inns[b.innings - 1];
  const target = b.innings === 2 ? inns[0].runs + 1 : null;
  const need = target && Math.max(0, target - s.runs), left = OVERS * 6 - s.legal;
  const crr = s.legal ? +(s.runs * 6 / s.legal).toFixed(2) : 0;
  let chase = null; // heuristic win chance for the chasing side
  if (target) chase = need === 0 ? 100 : isDone(s) ? 0 : Math.round(100 / (1 + Math.exp((need * 6 / left - 8.5) * .55 + (s.wickets - 4) * .3)));
  const names = TEAMS[b.innings - 1].players;
  return {
    score: { team: s.team, runs: s.runs, wickets: s.wickets, overs: oversText(s.legal), runRate: crr, target, need, ballsLeft: left, chase },
    crease: [s.striker, s.non].map(i => ({ name: names[i], ...s.batters[names[i]] })).filter(p => p.name),
    manhattan: Array.from(s.overs, v => v || 0),
    inningsEnd: isDone(s, target)
  };
}
export const points = (pick, runs) => {
  const order = ['0-5', '6-10', '11+'], actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
  const gap = Math.abs(order.indexOf(pick) - actual);
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
};
