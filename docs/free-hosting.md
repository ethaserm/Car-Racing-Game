# Free hosting: GitHub Pages (game) + Render free (server) + Turso free (leaderboard)

Cost: $0. URL: `https://ethaserm.github.io/Car-Racing-Game/` (the server also serves the game at `https://drift-racer.onrender.com`).

1. **Game (GitHub Pages)**: pushing to the default branch runs `.github/workflows/pages.yml`. In the repo:
   Settings > Pages > Source = "GitHub Actions" (one-time).
2. **Leaderboard database (Turso)**: sign up at turso.tech (free), create a database, then create a token.
   Note the database URL (`libsql://...`) and the token. Never put them in the repo or in chat.
3. **Server (Render)**: render.com > New > Blueprint > pick this repo. When asked, paste `TURSO_URL` and `TURSO_TOKEN`.
   If the name `drift-racer` is taken, pick another and set repo variable `SERVER_URL` to `wss://<name>.onrender.com`.
4. **Keep it awake**: uptimerobot.com (free) > HTTP monitor on `https://drift-racer.onrender.com/health`, every 5 minutes.
   Render's free tier sleeps after 15 minutes idle; the ping stops that. 750 free hours a month covers one always-on service.

Without Turso the server still runs, but the global leaderboard resets whenever Render restarts it.
