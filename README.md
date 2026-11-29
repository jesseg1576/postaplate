# Post a Plate — public web app

**"What's on your plate today?"**

Post a Plate is a conversation platform. Anyone posts a *plate* — a photo, a
short video, a question, a lesson, or a take — at a category *table*, and the
public responds with star ratings, one-line reviews, caption remixes,
upvotes, and verdict votes ("Serve it" vs. "Send it back"). Three reports
hide a plate. Jesse hosts the table; he's not the expert — the audience is
the content.

> A place where everyone has a seat at the table and something worth sharing.

This is the standalone, deployable version of the Post a Plate prototype,
with a real server backend: posts from different visitors save to a SQLite
database and persist across restarts. It starts **empty** — no seed content.
It also includes a separate **Book & Movie Reviews** section for long-form
reviews (see "How it works").

## Stack

- Node.js (≥ 22.5; uses the built-in `node:sqlite`, so no native builds)
- Express 4 — serves the API and the static front end
- SQLite — single-file database in `data/`
- multer — photo/video uploads stored in `uploads/`
- Plain HTML/CSS/JS front end — no build step

## Run it

```bash
npm install
npm start
```

Then open http://localhost:3000 (or the port you set).

### Environment variables

| Variable        | Default              | Purpose                                        |
| --------------- | -------------------- | ---------------------------------------------- |
| `PORT`          | `3000`               | Port the server listens on.                    |
| `DATABASE_PATH` | `data/postaplate.db` | Location of the SQLite database file.          |
| `UPLOADS_DIR`   | `uploads/`           | Directory for uploaded photos, videos, covers. |

## File layout

```
postaplate-public/
├── server.js          # Express app: API, uploads, SQLite schema
├── package.json
├── public/            # Front end (served statically)
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   └── logo.png       # Conversation-plate logo (header / hero / footer)
├── data/              # SQLite DB lives here — PERSISTENT DISK REQUIRED
│   └── postaplate.db
└── uploads/           # User photos/videos — PERSISTENT DISK REQUIRED
```

## How it works

- **Tables:** Books & Movies, Dating, Vacations, Work, Dress Tips,
  Cooking & Grilling, Collectibles, Stock Trading, Family Holidays,
  Wild Card. The feed filters by table.
- **Posting:** title/caption + table + a photo **or** a short video
  (MP4/WebM, max 30 MB) **or** text only (text-only plates need a body —
  a question, a lesson, or a take). A plate never has both a photo and a video.
- **Responses:** 1–5 star ratings (average shown), one-line reviews and
  caption remixes rendered as speech bubbles in the nine bubble colors,
  upvotes on reviews/remixes, and a two-option verdict with percentage bars.
- **Today's question:** rotates daily (UTC) through five starter questions;
  its "Post your plate" button opens the composer with the question prefilled.
- **Moderation:** a report button on every plate; at 3 reports the plate is
  hidden from the feed. House rule: laugh *with*, not *at*.
- **Book & Movie Reviews:** a separate long-form section (header nav:
  "📚 Book & Movie Reviews") for full reviews, distinct from the short
  plates feed. Each title (Book or Movie, creator = author/director,
  optional year and cover image) shows the **host's star rating and the
  community average side by side**, the host's full review featured first,
  then public reviews — name optional, star rating, up to ~5,000 characters,
  with a **spoiler toggle** (spoiler reviews stay blurred until a reader
  taps to reveal), "👍 Helpful" upvotes, and a report button (3 reports
  hide a review, same as plates). Data lives in `titles` / `title_reviews`
  tables in the same SQLite file; covers are image-only uploads in the
  same uploads directory. The section starts empty — no seed titles.
  - **Known simplification:** there is no auth (prototype parity), so the
    create-title form marks the host's entry with a plain checkbox,
    *"This is the host's review (Jesse)"*. Anyone could check it; if the
    site needs a real host identity later, gate that flag behind a
    password or login before launch publicity grows.
- **Safety:** all user text is escaped in the browser before rendering (no
  raw HTML injection), uploads are type- and size-validated on the server and
  stored under random filenames, and there is no auth — posting is public,
  like the prototype.

## Deployment notes

- **Persistent disk is the one hard requirement.** Point your host's
  persistent volume at this app directory (or at least at `data/` and
  `uploads/`). If the filesystem is ephemeral, posts and uploads vanish on
  redeploy.
- **Single-disk hosts (e.g. Render):** when the platform mounts one
  persistent disk at a single path, point both env vars onto it —
  `DATABASE_PATH=/var/data/postaplate.db` and `UPLOADS_DIR=/var/data/uploads`
  (adjust `/var/data` to the disk's mount path). The app creates both the
  database's parent directory and the uploads directory at startup if they
  don't exist, and serves uploads from `UPLOADS_DIR` at `/uploads/…` exactly
  as it does from the default folder.
- **Process:** a single Node process is all you need (`npm start`). It works
  behind any reverse proxy or platform router (Render, Railway, Fly.io,
  a VPS with nginx/Caddy, etc.). The app trusts no proxy headers and needs
  no session store.
- **Domain:** once deployed, point `postaplateapp.com` at the host
  (A/CNAME record at Porkbun) and let the platform issue the TLS cert.
- **Backups:** copy `data/postaplate.db` (plus `uploads/`) — that's the
  whole state of the site. With WAL mode on, copy while the server is
  stopped, or use `sqlite3 .backup` semantics via a snapshot of all three
  files (`postaplate.db`, `-wal`, `-shm`).
- **Uploads ceiling:** videos are capped at 30 MB and images at 15 MB in
  `server.js`; if your platform has a smaller request-body limit, uploads
  will fail there first — check the platform's limit when deploying.
- **Scaling note:** this is a single-process, single-file-DB design —
  perfect for launch scale. If traffic outgrows it, the API surface is small
  and maps cleanly onto Postgres + object storage later.
