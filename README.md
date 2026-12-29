# 6strangers

An ephemeral **6-person anonymous group chat** with live in-room mini-games — bigger rooms, livelier conversations, zero signups, zero trackers, and **zero persisted chat history**.

## Quick Start (Local)

Requires **Node.js >= 22.5** (built-in `node:sqlite`, `node:http`, `node:crypto` — zero `npm install` needed).

```bash
node server.js
```

Open `http://localhost:3000`:
- `/` — Landing page with Light/Dark theme toggle, 6-seat preview, and sponsor slots
- `/play` — Game picker (4 live games + 2 upcoming 6-player modes)
- `/donate` — Support page (configure `donateUrl` in `public/config.json`)
- `/chat` — Real-time 6-person matchmaking queue & hangout
- `/chat?demo=1` — Instant solo test room with 5 labeled demo bots

## Architecture

- **Frontend (Vercel static via `vercel.json` + `.vercelignore`):** `public/` SPA with warm-cream neo-brutalist UI, E2 logo, WhatsApp-style swipe replies, and automatic SPA rewrites for `/chat`, `/play`, `/donate`.
- **Sponsor Switch:** Controlled by `"sponsor": false` in `public/config.json`. Set it to `true` whenever you have a sponsor to instantly show all promo banners and sponsor slots across `/`, `/play`, and `/chat`.
- **Backend (Render Node 24 via `render.yaml`):** `server.js` runs RFC 6455 WebSocket matchmaking (`MAX_ROOM_SIZE = 6`), 25s ping/pong heartbeat cleanup, live backfill into open rooms, 4 real-time mini-games, and SQLite (`db/schema.sql`, `db/seed.sql`) for non-PII metadata/prompts/reports.
- **Privacy:** Chat messages live strictly in RAM while relaying and are **never** written to SQLite.
