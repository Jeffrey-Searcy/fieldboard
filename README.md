# Fieldboard

Fieldboard makes your work visible before a meeting asks for it. It shows your current
priorities, outcomes, progress, blockers, proof, and next actions on one quiet, self-hosted
page — so a standup or a status ping is just "here's the board."

It's deliberately small: **one local JSON file, Node built-ins only, no database, no cloud.**
Your data never leaves your machine. A browser UI and a matching command-line tool both edit
the same board.

## Screenshots

The board keeps active priorities, blockers, and finished outcomes on one page:

![Fieldboard main board](docs/screenshots/board.png)

**Copy update** turns the current board into a clean, human-readable status message:

![Copy daily update dialog](docs/screenshots/daily-update.png)

**Browse archive** keeps every completed task searchable, grouped by month and day:

![Completed-work archive](docs/screenshots/archive.png)

## Features

- **Today / Next / Blocked / Done** columns for every task
- **Progress notes** and **proof links** (a PR, a test report, a dashboard) on each task
- **Blockers** carry both the reason and the specific ask, so help is easy to give
- **Copy daily update** turns the board into a clean, human-readable status message
- **Archive** keeps every completed task searchable, grouped by month and day
- **Projects** group tasks and carry an outcome statement and a color
- A small hidden **runner mini-game** (because status boards should have one)
- A strict schema that **fails closed** — a malformed board is rejected, never silently "fixed"

## Quick start

Requires **Node.js 22+**.

```bash
npm install                          # no external deps; sets up the workspace
cp data/board.sample.json data/board.json   # your own board starts from the sample
npm run build                        # bundle the browser assets into dist/
npm start                            # serve at http://127.0.0.1:4178
```

Open http://127.0.0.1:4178. The board binds to loopback only, so it's private to your machine.

> **First run:** the app needs a `data/board.json` to serve. It is gitignored on purpose — it
> holds *your* work. Copy the sample once (above) and edit from there. Startup stops with a clear
> error if the board file is missing, malformed, or an unsupported schema — it never invents data.

For live development (serves straight from `public/`, no build step):

```bash
npm run dev
```

## Run it always-on with Docker

Docker keeps the board up across restarts:

```bash
cp data/board.sample.json data/board.json    # once, if you haven't already
UID=$(id -u) GID=$(id -g) docker compose up -d --build
docker compose ps
```

It publishes only on `127.0.0.1:4178` and restarts unless you stop it. Passing `UID`/`GID` keeps
the mounted `data/` files owned by you.

## Daily use

1. Put only the real priorities in **Today**.
2. Add a short progress note when something changes.
3. Move work to **Blocked** the moment you need help — include the specific ask.
4. Attach proof: a PR, a test report, a screenshot link, a notes doc.
5. Mark the outcome **Done**.
6. Hit **Copy update** and send the text.

Clear and current beats polished and late.

### How history stays readable

- **Done this week** counts Monday through now, in the board's time zone.
- **Completed today** shows the newest outcomes from the current day.
- **Browse archive** keeps every completed task searchable by month and day.
- The heading shows projects with unfinished work; **All projects** brings back completed-only ones.

## Command-line tool

The same board is scriptable. Run from the project directory:

```bash
npm run board -- list
npm run board -- add --project project_website_redesign --title "Short task" \
  --outcome "Observable result" --next "Exact action" --status today --priority P1
npm run board -- progress --task TASK_ID --text "What changed" --next "Exact next action"
npm run board -- block --task TASK_ID --reason "What is stuck" --ask "Specific help needed" --next "Action after help"
npm run board -- proof --task TASK_ID --label "PR or report" --url "https://..."
npm run board -- move --task TASK_ID --status today
npm run board -- done --task TASK_ID
npm run board -- daily --date 2026-08-11
```

Every command exits non-zero on invalid input or a server error — nothing fails quietly.

## Remote access (optional)

The board only listens on loopback, so it's private by default. To reach it from your other
devices without exposing it to the internet, put it behind a private overlay network such as
[Tailscale](https://tailscale.com):

```bash
tailscale serve --bg --https=4178 http://127.0.0.1:4178
```

Do **not** enable Tailscale Funnel (or any public tunnel) for this port — that would put your work
board on the open internet.

## Backup and restore

The source of truth is `data/board.json`. Every successful write first copies the previous
document to `data/board.json.bak`. To roll back: stop the server, copy `board.json.bak` over
`board.json`, run `npm run check`, then start again. Don't hand-edit the JSON while the server
runs — use the browser or the CLI.

## Verify

```bash
npm test        # unit + HTTP + CLI tests
npm run check   # syntax, schema, and runtime-independence checks
npm run build   # bundle browser assets
```

## License

MIT — see `LICENSE`.
