# Pulse Chat

Real-time one-to-one and group chat with JWT authentication, presence, typing indicators, and persistent notifications. Built with **Node.js, Express, Socket.IO, and MongoDB (Mongoose)**, with a dependency-free vanilla JS browser client.

## Project layout

```
pulse-chat/
├── package.json
├── .env.example
├── README.md
├── scripts/package.js          # builds pulse-chat.zip
├── src/
│   ├── server.js               # Express + Socket.IO bootstrap, security headers, shutdown
│   ├── config/{index.js,db.js} # env validation, MongoDB connection
│   ├── models/                 # User, Room, Message, Notification (Mongoose)
│   ├── middleware/             # auth (JWT), validate (zod), errors
│   ├── routes/                 # auth, users, rooms, notifications (REST)
│   ├── services/               # rooms (views + socket push), notify (store + push)
│   ├── sockets/index.js        # Socket.IO auth + all real-time events
│   └── utils/                  # logger, sanitize
└── public/
    ├── index.html, css/styles.css, js/app.js   # the chat client
    └── demo.html                                # static demo, no server needed
```

## Quick start

Requirements: Node.js 18+ and MongoDB 6+.

1. **Start MongoDB locally** (pick one):
   - Docker: `docker run -d --name pulse-mongo -p 27017:27017 -v pulse-mongo:/data/db mongo:7`
   - macOS (Homebrew): `brew tap mongodb/brew && brew install mongodb-community && brew services start mongodb-community`
   - Ubuntu/Debian (after installing the `mongodb-org` package): `sudo systemctl start mongod`
   - Windows: start the "MongoDB" service, or run `mongod` from the install folder.
2. `npm install`
3. `cp .env.example .env` (Windows: `copy .env.example .env`), then set `JWT_SECRET` (generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`).
4. `npm start` (or `npm run dev` to auto-restart on changes), then open <http://localhost:3000>.
5. Register two users in two browsers (or one normal and one private window) and start chatting.

To see the UI without any setup, open `public/demo.html` directly in a browser.

## Architecture

```
Browser ──HTTP (REST + JWT)──► Express ──► Mongoose ──► MongoDB
   │                              │
   └──WebSocket (Socket.IO)───────┘  (same HTTP server, same JWT)
```

**Authentication.** `POST /api/auth/register` and `/login` hash/verify passwords with bcrypt and return a JWT (`sub` = user id). REST calls send it as `Authorization: Bearer <token>`. The browser opens Socket.IO with `io({ auth: { token } })`; a Socket.IO middleware (`io.use` in `src/sockets/index.js`) verifies the signature and expiry and confirms the user still exists **before the connection is accepted**. Failures produce a `connect_error` with message `unauthorized`, and the client signs the user out.

**Channels.** Each socket joins `user:<id>` (personal channel for notifications and cross-tab sync) and `room:<id>` for every room the user belongs to. The server derives the user from the verified token, never from client-supplied data, and checks room membership on every event.

**Message flow.** `message:send` → validate and sanitize → save to MongoDB → broadcast `message:new` to `room:<id>` → store a `Notification` per other member and push `notification:new` to their `user:<id>` channel. Offline members receive stored notifications as `notifications:missed` on their next connection.

**Presence.** The server tracks sockets per user. A user is online while at least one tab is connected; transitions are broadcast to rooms they share. On connect the client gets `presence:list`.

**Unread counts.** Each room stores a per-user `lastRead` time. Unread = messages from others after that time. `room:read` updates it and marks that room's notifications read.

## Features

- **Accounts:** register/login, bcrypt hashes (12 rounds), JWT sessions (7 days by default).
- **Messaging:** direct chats (one per pair, enforced by a unique index) and groups; history (last 50) loads on join, older pages via "Load older messages".
- **Presence and typing:** online dots, "Online/Offline" status, "N members, M online", "X is typing…".
- **Notifications:** real-time toasts and a bell panel; stored in MongoDB (auto-expire after 30 days); missed ones delivered on reconnect. Events: new messages, added to a group, member joined, member left.
- **Group management:** create groups, any member can add people, members can leave (empty groups are deleted).
- **Security:** `helmet` headers with CSP, rate limiting on auth endpoints, zod validation, message sanitizing (control characters and HTML tags removed, 2000 chars max, rendered with `textContent`), per-socket rate limits (20 messages/10 s), 10 KB JSON body limit, generic login errors with constant-time-style comparison, structured logs that never include passwords, tokens, or message text.
- **UI:** responsive layout (sidebar slides over chat on mobile), timestamps and day separators, unread badges and tab-title count, connection pill plus banner, automatic reconnect with history resync, dark mode via `prefers-color-scheme`.

## REST API

All routes except `/api/auth/*` and `/api/health` require `Authorization: Bearer <token>`. Errors are `{ "error": "message" }`.

| Method | Path | Body / query | Response |
|---|---|---|---|
| POST | `/api/auth/register` | `{username, password}` (username 3–20 `[a-z0-9_]`, password 8–72) | `201 {token, user}`; `409` if taken |
| POST | `/api/auth/login` | `{username, password}` | `{token, user}`; `401` on bad credentials |
| GET | `/api/auth/me` | | `{user}` |
| GET | `/api/users?q=` | username prefix | `{users:[{id,username}]}` (max 10) |
| GET | `/api/rooms` | | `{rooms}` with `unread` and `lastMessage` |
| POST | `/api/rooms/direct` | `{userId}` | `{room}` (get or create) |
| POST | `/api/rooms/group` | `{name, memberIds[]}` | `201 {room}` |
| POST | `/api/rooms/:id/members` | `{userId}` | `{room}` |
| POST | `/api/rooms/:id/leave` | | `{ok}` |
| GET | `/api/rooms/:id/messages` | `before` (ISO date), `limit` (≤100) | `{messages, hasMore}` |
| GET | `/api/notifications` | | `{notifications, unread}` |
| POST | `/api/notifications/read` | `{roomId?}` | `{updated}` |
| GET | `/api/health` | | `{status, db}` |

## Socket.IO events

Connection: `io({ auth: { token } })`.

**Client → server** (acknowledgements are `{ok, ...}` or `{ok:false, error}`)

| Event | Payload | Ack |
|---|---|---|
| `room:join` | `{roomId}` | `{ok, messages, hasMore}` latest history |
| `message:send` | `{roomId, content}` | `{ok, id}` |
| `typing` | `{roomId, isTyping}` | none |
| `room:read` | `{roomId}` | `{ok}` |

**Server → client**

| Event | Payload |
|---|---|
| `presence:list` | `[userId]` online among your contacts (on connect) |
| `presence:update` | `{userId, online, lastSeen?}` |
| `typing` | `{roomId, userId, username, isTyping}` |
| `message:new` | `{id, room, sender:{id,username}, content, createdAt}` |
| `room:created` / `room:updated` | room view (+ `onlineIds`) |
| `room:removed` | `{id}` |
| `room:read` | `{roomId}` (syncs your other tabs) |
| `notification:new` | `{id, type, room, text, read, createdAt}` |
| `notifications:missed` | `{items, total}` unread on connect |
| `notifications:read` | `{roomId\|null}` |

## Standard choices made

`bcrypt` for hashing; JWT (HS256) in `localStorage` with `Authorization` header and socket `auth`; zod for validation; `express-rate-limit` (20 requests / 15 min / IP on login and register); helmet defaults plus websocket `connect-src`; Mongoose 8; vanilla JS client (no build step); same-origin by default (set `CORS_ORIGIN` for cross-origin clients).

Known trade-offs: tokens in `localStorage` are readable by any script on the page (the CSP and text-only rendering reduce that risk; use httpOnly cookies if you need stronger isolation); a socket stays connected after its token expires until it next reconnects; for multiple server instances add the Socket.IO Redis adapter (presence uses in-process memory).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Missing required environment variables` | Create `.env` from `.env.example`; set `MONGODB_URI` and `JWT_SECRET` (16+ chars). |
| `MongooseServerSelectionError` / "Failed to start server" | MongoDB isn't running or the URI is wrong. Check `docker ps`/`mongod`, then `MONGODB_URI`. |
| `npm install` fails building `bcrypt` | Use Node 18/20/22 LTS (prebuilt binaries); otherwise install build tools (Python, make, a C++ compiler). |
| Banner says "Reconnecting…" forever | Server stopped, or a proxy blocks WebSockets. Enable WebSocket upgrade and set `TRUST_PROXY=1` behind a proxy. |
| Immediately signed out | Token expired, `JWT_SECRET` changed, or the user was deleted. Sign in again. |
| `429 Too many attempts` | Auth rate limit hit; wait, or raise `AUTH_RATE_LIMIT_MAX` in development. |
| CORS errors from another origin | Add it to `CORS_ORIGIN` (comma-separated) and restart. |
| Port in use (`EADDRINUSE`) | Change `PORT` in `.env`. |
| Messages "not delivered" | You're offline or exceeded 20 messages per 10 seconds. |

## Packaging

```bash
npm install
npm run package        # creates ../pulse-chat.zip (excludes node_modules and .env)
```

Or without npm: `zip -r pulse-chat.zip pulse-chat -x "pulse-chat/node_modules/*" "pulse-chat/.env"`.
