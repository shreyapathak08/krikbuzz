# Krikbuzz Live

Real-time cricket match centre. Node 22.9+, Express, ws, SQLite, optional Redis and LLM.

## Run
    npm install
    cp .env.example .env      # fill it in
    npm start                 # http://localhost:3000
    npm test

## Deploy
Use the Dockerfile on a host that supports WebSockets (Render, Railway, Fly.io). Set the variables from `.env.example`. Mount a persistent disk and set `DB_FILE` to a path on it, or data is lost on redeploy. Run `npm test` and your 50-client check against the live link.

## API notes
- `over` in predictions is 1-based. Only the next unstarted over is open (`GET /api/matches/demo/open-over`).
- Extra endpoints: `open-over`, `GET chat`, `react`.
- Admin: `POST simulate {count}`. The admin account is seeded from the environment.

## Walkthrough answers
**Reconnect:** the client sends its last `seq`. The server reads newer balls and subscribes the socket in one synchronous block, then skips any seq already sent. The client also drops duplicates.

**Invented stats:** for Ask, the model only picks an intent; code computes and words every answer, and out-of-scope questions are refused. Commentary and summaries are rejected if they contain a number not in the source data. This checks numbers, not every non-numeric claim.

**What breaks first at 100k fans:** fan-out on one Node process (CPU, memory, bandwidth). Add hub instances behind a load balancer with Redis pub/sub, then move SQLite to Postgres, move rate limits to Redis, queue moderation and LLM calls, and serve replay from a cache because reconnect storms hit the database.

## Two instances (G1)
Both need the same `REDIS_URL`, `DB_FILE` and `JWT_SECRET`, on the same machine or volume. Set `SIMULATOR=off` on the second. Separate hosts need Postgres instead of SQLite. Rate limits are per instance.

## Limits
Wicket alerts work while the app is open (not server Web Push). Voice needs browser speech support. The win chance is a simple heuristic. Simplified rules: no byes, run-outs or free hits.
