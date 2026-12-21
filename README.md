# 3strangers

An ephemeral **3-person anonymous group chat** with live in-room mini-games — zero signups, zero trackers, and **zero persisted chat history**.

Inspired by the warm cream neo-brutalist layout and flow of `4strangers`, redesigned cleanly from scratch for **3 strangers** ("You + 2 strangers") with a zero-dependency Node.js 24 backend, real RFC 6455 WebSocket matchmaking, and a relational SQLite schema.

## Quick Start

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, `node:http`, and `node:crypto` — no `npm install` needed).

```bash
cd 3strangers
node server.js
```

Open `http://localhost:3000`:
- `/` — Landing page, hero CTAs, direct sponsor slots
- `/play` — Game picker (4 live games + 2 upcoming 3-player modes)
- `/donate` — Support / tip jar card (configurable via `public/config.json`)
- `/chat` — Real-time 3-person matchmaking queue & chat room
- `/chat?game=ttt` — Queue directly into a game (`ttt`, `rps`, `race`, `charades`)
- `/chat?demo=1` — Instant solo test room with 2 clearly labeled demo bots

## Architecture

```
3strangers/
├── server.js          # HTTP static/API server + zero-dep RFC 6455 WebSocket matchmaking & games
├── db/
│   ├── schema.sql     # Full relational SQL schema (SQLite / Postgres / D1 adaptable)
│   ├── seed.sql       # 36 countries, 16 typing prompts, 24 charades words, 4 sponsor slots
│   └── database.js    # Auto-init SQLite database helper (`data/3strangers.sqlite`)
├── public/
│   ├── index.html     # Single-page app with all 4 routes + sponsor/report modals
│   ├── styles.css     # 3-layer design tokens + neo-brutalist responsive CSS
│   ├── app.js         # SPA router, WebSocket client, typing indicators, 4 game renderers
│   ├── logo.svg       # Original 3strangers mark
│   ├── favicon.svg    # Matching favicon
│   ├── config.json    # App settings (donateUrl, contactEmail, simulateOnlineCount)
│   └── ads.json       # Sponsor slot fallback config
└── package.json
```

## SQL Schema & Privacy Contract

Tables in `db/schema.sql`:
- `rooms` — Room slots (`max_players = 3`, `mode: 'live' | 'demo'`, `status`)
- `room_members` — Ephemeral random country handles (`code`, `name`, `handle`, `is_bot`)
- `message_audit_meta` — Reference schema only (NOT written in default zero-history mode)
- `country_pool` — 36 curated countries with badge accent colors
- `prompt_bank` — Seeded Typing Race sentences & Emoji Charades words + bot hints
- `game_sessions` & `game_scores` — Game session outcomes and player scores
- `sponsor_slots` — Direct weekly sponsor slots rendered on `/`, `/play`, and `/chat`
- `moderation_reports` — Anonymous handle + reason reports (no message dump)
- `app_metrics_daily` — Non-PII daily aggregate counts

**Important:** Live chat message text lives strictly in memory while relaying over WebSocket and is **never** stored in SQLite.

## WebSocket Protocol (`/ws`)

Client → Server:
- `{ t: "join", game?: "ttt"|"rps"|"race"|"charades", demo?: boolean }`
- `{ t: "next", demo?: boolean }`
- `{ t: "msg", m: string }` (max 1000 chars)
- `{ t: "typing" }` / `{ t: "stop" }`
- `{ t: "game", a: "start"|"join"|"stop"|"move"|"pick", game?, cell?, choice? }`

Server → Client:
- `{ t: "online", n, rooms, queue }`
- `{ t: "waiting", queue, maxPlayers: 3 }`
- `{ t: "room", id, maxPlayers: 3, demo, you, members: [...] }`
- `{ t: "msg", m, from, code, name, accentHex, handle }`
- `{ t: "system", m }`
- `{ t: "typing", from, handle }` / `{ t: "stop", from }`
- `{ t: "member-left", id, handle }`
- `{ t: "game", a: "state"|"stop"|"error", state?, m? }`

## Customization

Edit `public/config.json`:
- `donateUrl` — Your Buy Me a Coffee / Ko-fi / Stripe tip link
- `contactEmail` — Your inquiry email for direct sponsors
- `simulateOnlineCount` — `false` (default, shows real live socket count) or `true` (ticks like a busy network demo)
