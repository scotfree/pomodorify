# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

Pomodorify is a pure client-side static web app. No build step, no package manager, no server. There are two apps on one origin:

- **Root app** (`/`): `frontend/index.html`, `frontend/app.js`, `frontend/style.css`. It builds a duration-fitted playlist and saves or plays it in Spotify.
- **Track app** (`/track/index.html`, `frontend/track/`): v2 of the design in `DESIGN_V2.md`. It plays the playlist in the tab via the Web Playback SDK, runs a session clock, logs time per project to `localStorage`, and offers JSON/CSV export and replay of saved `POMO_` playlists. It may eventually replace the root app.
- **Spotless app** (`/spotless/index.html`, `frontend/spotless/`): a prototype of the track app with YouTube instead of Spotify, so it works for anyone (no Spotify developer-mode allowlist). Search YouTube, fit the results to a duration, name the playlist and keep it in `localStorage` (`spotless_playlists`, exportable/importable as a JSON file), play it in the tab with the IFrame Player API. Needs a YouTube Data API v3 key: pasted into the page (`spotless_youtube_key`) or baked in as `BUILT_IN_KEY` in `spotless/settings.js` (restrict it to the site's referrers).

- **Help page** (`/help/index.html`, `frontend/help/`): one page for both Spotless and the track app (the general idea, then short illustrated steps for the core tasks). Every panel in both apps has a small `?` (`.help-link`, top right) that opens it in a new tab at the matching section (`#start`, `#task`, `#create`, `#spotify`, `#github`); the track login screen links to `#spotify`. Neither app imports anything from it. Screenshots are JPEGs captured from the real pages with stubbed services: re-run `tools/help-screenshots.cjs` after UI changes.

- **Juggler** (`/juggler/index.html`, `frontend/juggler/`): a prototype to-do app with GitHub issues as the source of truth, sharing the taxonomy space → project → epic → to-do. Design: `DESIGN_JUGGLER.md`. `spike.html` there is a throwaway test page.

- **Invoice tool** (`tools/invoice/`, never deployed): a Python CLI that fills a .docx invoice template (docxtpl / Jinja tokens) from task JSON files and a per-project params file. See `tools/invoice/README.md`. Its venv (`tools/invoice/.venv`, docxtpl) and `tools/invoice/local/` (real templates, params with tax ID and client details, filled invoices) are gitignored: **the repo is public, so nothing client-specific is ever committed.**

Deployed at `https://pomodorifi.es`.

## CRITICAL: keep the two apps separate

- **The track app never edits shared files.** It only reads `../utils.js`, `../style.css` and `../assets/`. New logic goes in `frontend/track/`, even if it duplicates the root app. The root app and its deployment are meant to stay unchanged while `/track` matures.
- **The track app and Spotless don't import each other's code.** Spotless reads the platform-neutral track modules (below); the track app's copies of Spotless pieces (`track.css`, `labels.js`, `store.js`, `build.js`, `combo.js`, `icons/`) are copies. A UI change meant for both apps is made in both.
- **Track app storage keys are prefixed `track_`**, so its Spotify session never touches the root app's. You log in to each app separately. The exception is `pomodorify_hours`, which is unprefixed on purpose: the root app doesn't use it, and staying unprefixed means a later replacement keeps the data.

## Spotless and the track app

- Spotless never edits track app or shared files. It **imports the platform-neutral track modules read-only**: `track/session.js`, `track/export.js`, `track/loggers/*`, `track/github/*`. So changes to those must keep `tests/spotless.test.mjs` (and the Spotless page) working.
- Deliberately shared state: `pomodorify_hours` (same local totals as the track app) and the GitHub settings and pending queue (`track_github_*`), so you paste the token once and hours land in one place. Spotless's own keys are prefixed `spotless_`.
- No login and no redirect URI: it's an API key, not OAuth.

## Running Locally

```bash
cd frontend && python3 -m http.server 8080
```

Open `http://127.0.0.1:8080` (root) or `http://127.0.0.1:8080/track/index.html` (track) or `http://127.0.0.1:8080/spotless/index.html` (spotless). The redirect URI is auto-detected based on hostname. Use `127.0.0.1` not `localhost` — Spotify rejects `localhost` as insecure in the Developer Dashboard.

Registered redirect URIs: `http://127.0.0.1:8080`, `https://pomodorifi.es`, `http://127.0.0.1:8080/track/index.html`, `https://pomodorifi.es/track/index.html`, and for Juggler's track page `http://127.0.0.1:8080/juggler/track/index.html`, `https://pomodorifi.es/juggler/track/index.html`. Port 8080 is fixed by these, so check nothing else is bound to it (`lsof -nP -iTCP:8080 -sTCP:LISTEN`). Other projects' dev servers have used it.

**Safari HTTPS-Only mode blocks the OAuth callback** (an `http://` redirect). To work around it, paste the failed callback URL into the address bar and accept the warning, or use Chrome. The fix is tracked in #11.

## Tests

```bash
node tests/test.mjs
```

```bash
node tests/track.test.mjs
```

```bash
node tests/spotless.test.mjs
```

```bash
node tests/juggler.test.mjs
```

```bash
tools/invoice/.venv/bin/python tests/test_invoice.py   # or python3: the 2 docx render tests then skip
```

CI runs the four Node suites, not the invoice tests yet (#31). `tests/test.mjs` covers the root app's pure functions in `frontend/utils.js`. The `selectTracksForDuration` function accepts an injectable shuffle function as a third argument (defaults to `Math.random`).

`tests/track.test.mjs` covers the track app. Everything with logic takes its dependencies (storage, `now`, `fetch`, the SDK loader, `random`) as injectable arguments. That includes the playback adapter, which is tested against a fake `Spotify.Player`. The end-detection fixtures are real Safari spike logs. DOM wiring (`track/track.js`) and the real SDK are tested by hand in the browser.

## Deployment

Hosted as static files: private S3 bucket → CloudFront (ACM cert) → Route 53 alias for `pomodorifi.es`. All defined in the CDK stack at `infra/app.mjs` (plain JS, stack name `Pomodorify`, us-east-1).

Push to `main` — GitHub Actions runs tests, assumes the deploy role via OIDC, `aws s3 sync`s `frontend/` to the bucket, invalidates CloudFront, then curls the site as a smoke test. Repo variables (not secrets): `AWS_DEPLOY_ROLE_ARN`, `SITE_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID` — values come from the stack outputs.

Infra changes:
```bash
cd infra && npm install
npm run diff     # cdk diff --profile personal
npm run deploy   # cdk deploy --profile personal
```

**AWS profiles:** always use `--profile personal`. There is deliberately no default profile. The `atlas` profile belongs to the Stewardship Atlas project — never use or modify it from here.

## Architecture

### Track app (`frontend/track/`)

The UI matches Spotless's (same panels, playlist screen, popups, Now playing), adapted for Spotify. It's a copy, not shared code: the apps don't import each other's files (`track.css`, `labels.js`, `store.js`, `build.js`, `combo.js` and `icons/` are adapted copies from `spotless/`).

- `track.js`: the UI. Screens `login`, `home`, `playlist` (`showScreen`). Home panels: **Pomodoro time tracking** (playlist row + VIEW, project/task row + VIEW, START; while running a summary with STOP), **Create pomodoro playlists** (minutes, Live / Covers; SEARCH, PLAYLIST, LIST), **Current tasks**, **Settings** (GitHub, Spotify account + LOG OUT, playlists file), then **Now playing** (current track, ⏮ ⏯ ⏹ ⏭) during a session. Spotify plays audio only, so Now playing has no video.
- Playlists live in this browser (`store.js`, `track_playlists`; tracks keep `uri`, `name`, `artist`, `duration_ms`). POMO_ playlists in the user's Spotify (from the root app or SAVE TO SPOTIFY) appear in the Pomodoro dropdown under "Saved in Spotify", in the stable random replay order (`track_replay_order`); choosing one copies it into the store (`spotifyId`), which also lets it carry label counts. The playlist screen's "Save to Spotify" is the old export mode (writes a `POMO_` playlist, then shows "Open in Spotify").
- Sources: **Search** (`search.js`: Spotify has no reliable `-word` exclusions, so length range, explicit, live and covers are filtered from the results; "instrumental" is added to the query; no "official" option since every Spotify track is the official recording), **Playlist** (one of the user's own Spotify playlists as the pool, with the Live / Covers filter), **List** (`build.js`: as Spotless's, but each line is a Spotify search with no " audio" suffix and no cache; a Spotify link becomes its title through oEmbed, since `GET /tracks/{id}` was removed, and the linked track is preferred if found).
- `auth.js`: PKCE with `track_` keys. The granted scope is stored, and a token missing any required scope counts as logged out.
- `spotify-api.js`: playlists, tracks, paged search (10 per request since Feb 2026, #7), save. `playlists.js`: splitting off `POMO_` playlists and the replay order.
- `session.js`: the session clock (only counts while playing; repeat calls are harmless) and `createSession().finish()`, which logs once whether it's called by Stop, playlist end or `pagehide`. Also the time-left and clock display helpers.
- `playback/spotify.js`: the Web Playback SDK adapter, with `next()` / `previous()` (the SDK's own; skipping past the last track reads as the end). `playback/spotify-state.js`: pure state interpretation and end detection.
- `loggers/local.js`: `pomodorify_hours` totals. `export.js`: CSV/JSON formatting. `labels.js`: label counts per playlist.
- `keep-awake.js`: a looping, inaudible (~-80 dB) WAV started in the START click and stopped when the session ends. Safari pauses JavaScript in hidden pages unless they're playing audio; the Spotify player's iframe only plays during tracks, so in the gap between tracks Safari paused the page (and the SDK's code that starts the next track) until it was visible again. The clip keeps the page "playing" across those gaps. The Media Session API (media keys, Now Playing) drives the same controls as the on-screen buttons.
- `github/`: `api.js` (GraphQL), `hours-target.js` (which field gets the hours), `settings.js` (token, field names), `picker.js`. `loggers/github.js`: read-add-write with a pending retry queue.

### Spotless app (`frontend/spotless/`)

- `spotless.js`: the UI (the track app's UI is a Spotify copy of it). Screens `key`, `home`, `playlist` (`showScreen`). Home is four stacked panels: **Pomodoro time tracking** (a row with the playlist dropdown and VIEW; a row with project, task or issue, and VIEW, which opens the GitHub issue or, for a local task, a popup with its title and labels; START. While running it keeps about the same height and shows a summary instead: task being logged to, playlist name (opens it), current track, "Track 3 of 7 · 12:05 / 26:00", STOP), **Create pomodoro playlists** (a row with minutes and the Live / Covers / Official checkboxes shared by Search and List; FROM SEARCH and FROM LIST popups), **Current tasks** (logged time, EXPORT and CLEAR popups), **Settings** (popup: GitHub, YouTube key, playlists file). Below them, **Now playing** (`#now-playing`) holds the YouTube player and ⏮ ⏯ ⏹ ⏭ during a session. The playlist screen shows one saved playlist: rename, source, labels, tracks (current one highlighted), START/DELETE. New playlists from Search or List open there. Popups are `<dialog>`s that close on Esc or a click outside (`lightDismiss`); the new-issue form is one too. Dropdowns have no labels: their empty first option says what they are. The project and issue dropdowns are type-to-filter (`combo.js`: `enhanceSelect` puts a look-alike field over the `<select>`, which stays the source of truth for options, `.value`, `hidden` and `change`; every typed word must appear). `select.end-first` shows the end of long option text when cut off (CSS `direction: rtl`, with LRM marks around the text so trailing punctuation stays put). The Now playing panel sits after both screens, outside them, so it stays at the bottom on either screen and the player iframe is never inside display: none (it must be laid out to load) or moved (that reloads it). It's parked off-screen except during a session, and must be visible (≥200×200) while playing. The outer `.container` frame is more transparent than style.css's (0.1 vs 0.4); the panels keep theirs.
- `icons/`: the four panel icons and the logo/tab icon (`tomato.png`: circle, concentric clock face, five-point calyx of straight rays, the two lower ones short), transparent 192 px PNGs in the app's text colour (#e6e6fa). Keep them geometric: circles, arcs and straight lines. Labels on buttons are short words (START, VIEW, SEARCH, LIST…) instead of smaller buttons.
- `youtube-api.js`: `search.list` + `videos.list` for durations. `searchTracks(text, options)` takes the options (`SEARCH_DEFAULTS`: 2–5 min, instrumental, allow explicit → `safeSearch` from the Search popup; official, live, covers from the shared row). Words are added ("official audio") or excluded (`-live`, `-cover -remix` while Live / Covers are off); a word the text itself contains is never excluded, so "Live Forever" still works. `build.js`'s `songQuery` uses the same exclusions. the length range picks YouTube's length buckets (`short` <4 min, `medium` 4–20) and is then filtered exactly. Passes: Music in each bucket, then the same outside Music, stopping at 15 tracks (101 quota units per pass). The playlist keeps `source: { kind: 'search', query, options }` (or `{ kind: 'list' }`).
- `playlists.js`: the `spotless_playlists` store (newest first), export/import. `settings.js`: the API key.
- `build.js`: **Build from a list** (the popup). The pasted list is a pool, not the playlist: lines are shuffled and searched one at a time (`searchSong`: query + ` audio`, Music category then all of YouTube, 1–12 min, first usable result) until the Duration is full plus one over, so unneeded lines cost no quota. If the pool runs short, filler comes from the other results of the searches made, then from an `instrumental bluegrass` search. Spotify track links become a title via the public oEmbed endpoint (no login, title only). Results are cached by query in `spotless_song_cache` (300 queries, 30 days). Only the final playlist is saved, under the given title.
- `labels.js`: label counts per playlist (`labels: { name: sessions }` on each `spotless_playlists` entry). Each session that plays time adds 1 per label: the GitHub issue's labels (fetched when the issue is chosen, through the track API object's `graphql`) or, for No Project, the comma-separated Labels field. Case-insensitive, keeps the first spelling. `pomodorify created` is ignored. Recorded synchronously in `finishSession()`, so `pagehide` counts too. Shown on the preview of a saved playlist.
- `playback/youtube.js`: the adapter. It steps through the list itself with `loadVideoById` so a video that won't play (errors 100/101/150) is skipped instead of stopping the session. `next()` (past the last track ends the session) and `previous()` (restarts the track if more than 3 s in). Skipping only moves the position: logged time is still time played.

### Juggler (`frontend/juggler/`)

- Every to-do is an item in a private Projects v2 project, "Juggler: My plan": a draft (Inbox) or an issue. Its text field **When** is `next`, `someday` or a date. An issue not in My plan isn't in Juggler.
- `juggler.js`: the UI. `plan-api.js`: GitHub calls, on top of the track app's `createGithubApi` (its `graphql`). `when.js`: parsing and showing When. `capture.js`: quick entry (`#project`, `!when`). `views.js`: Next / Upcoming / Someday / Inbox and grouping by project. `settings.js`: `windowDays` and the spaces, plus the checks for a new project (the Inbox popup's New project…, which can also start a space and creates a GitHub project by default). `when-picker.js`: the When button and menu. `drag.js`: drag to sort (order = the item position in My plan, no rank field). `combo.js`: a copy of Spotless's. `timer.js`: the plain timer; its start time is stored, so only Stop ends it. `handoff.js`: the tomato on a row (a draft is made an issue first) leaves the issue in `juggler_track_start` and opens the track page in the same tab, which picks it and the last playlist played (`juggler_track_last_playlist`, else a random one) and waits for START.
- `store.js`: the cached list plus this browser's changes from the last minute, because GitHub takes a few seconds to list a new item.
- `pomodorify-import.js`: pulls in issues timed in the track app or Spotless by reading `pomodorify_hours`.
- `session-log.js`: the one record of logged work (`juggler_sessions`: space, project, task, issue, start, end, hours per session), written by the timer and the track page. Totals and exports are computed from it. `space.js`: the current space (`juggler_space` or `?space=`) and where a to-do is logged.
- `track/`: Juggler's track page (`/juggler/track/index.html`), a copy of the track app with its own Spotify login, playlists and session log. Copied files say so at the top; `picker.js` (issue names and order) is new. The original track app has no link to it.
- Reads track modules read-only (`session.js`, `loggers/*`, `github/*`), like Spotless. Everything Juggler writes is prefixed `juggler_`: `storage.js` maps the GitHub modules' `track_github_*` keys to `juggler_github_*`, falling back to the track app's token and field names for reading only.

### Root app

Everything lives in a single `PomodorifyApp` class (`frontend/app.js`). The UI has four sections (`login-section`, `playlist-section`, `preview-section`, `result-section`) that are toggled via `display: none/block` — only one is visible at a time. The `show*Section()` methods handle all transitions.

**Auth**: Spotify Authorization Code flow with PKCE. Tokens stored in `localStorage`. `ensureValidToken()` is called at the top of every API method and auto-refreshes when within 5 minutes of expiry.

**Playlist sources** (all funnel into `selectTracksForDuration` → `displayPreview`):
- User's saved playlists (paginated, sorted A-Z, `POMO_`-prefixed playlists excluded)
- Discover Weekly (auto-detected by name + owner == "Spotify")
- Free-text search (Spotify search API)

**Playlist generation**: `selectTracksForDuration` shuffles tracks and fills up to the duration limit, always adding one track over the limit. Generated playlists are named `POMO_{source}_{timestamp}` and are created as private.

**Playback** (Premium-only): starts first track via `PUT /me/player/play` on the active device, then queues remaining tracks one by one with a 100ms delay between calls. `window.currentPreview` holds the in-progress track list between preview and save/play.

**Pure logic functions** live in `frontend/utils.js` and are imported by `app.js` as ES modules. `index.html` uses `type="module"` on the script tag. `package.json` exists solely to tell Node to treat `.js` files as ES modules.

## Next Steps

- **Spotify February 2026 API migration (#7)** — now covers both apps. The track app copied the same deprecated endpoints and the `product`-based Premium check.
- **Background image management** — currently requires editing the hardcoded arrays in `app.js` *and* `track/track.js` (#12) and manually deploying assets, which is painful. Explore a better approach.
- **Track app follow-ons** — see "Options left open" in `DESIGN_V2.md` (cross-device log, YouTube).
- **A merged app** — the track app and Spotless now share a UI; merging them (one page, Spotify or YouTube per playlist) and then retiring the root app is the likely next step.

## Key Decisions

- `POMO_` prefix on generated playlists is intentional — it's how the dropdown filters them out on reload
- The play button is disabled for non-Premium users (checked via `/me` user product field)
- Background images are selected randomly on each page load from `frontend/assets/` — `spaceship.jpg` was removed from the rotation due to rendering issues
- `background-attachment: fixed` was removed — conflicted with `backdrop-filter: blur` on `.container`, causing non-deterministic gray backgrounds in both Safari and Chrome
- `test.html` is a manual browser-based test page for PKCE logic, not an automated test suite
- Spotify rejects `localhost` as a redirect URI — use `127.0.0.1` instead
- `package.json` has no dependencies — only `"type": "module"` to enable ES modules in Node
- `selectTracksForDuration` shuffle is injectable to make it deterministically testable
- Hosted on S3 + CloudFront instead of EC2 — the app is pure static, so an always-on server was wasted money. CloudFront is required (not bare S3 website hosting) because Spotify requires an HTTPS redirect URI
- CDK stack account ID is pinned in `infra/app.mjs` so a deploy with the wrong profile fails instead of creating resources in another account
- CDK avoids Lambda-backed custom resources (native OIDC provider, no `deleteExisting` on records) to keep the stack to plain CloudFormation resources
- GitHub Actions authenticates to AWS via OIDC (role restricted to `main` of this repo) — no long-lived AWS keys in GitHub
- Future server-side features: add a Lambda behind the same CloudFront distribution on `/api/*` (same origin, no CORS)
- `config/` (old Flask-era config with a Spotify client secret) was removed; PKCE needs no secret
- The track app is a separate app at `/track` rather than a change to the root app. Scot wanted the current app and its deployment left alone until v2 proves itself
- The track app's URL is `/track/index.html`, not `/track/`. CloudFront's `defaultRootObject` only covers `/`, and a pretty URL would need a CloudFront Function, which is an infra change we chose not to make
- **End detection is stateful.** At the end of a playlist the Web Playback SDK wraps back to track 1 and pauses, which looks the same as "paused before starting". `ended` therefore means a paused state on an earlier track after the last track was reached. Don't simplify it to a rule that only looks at the current state (see `playback/spotify-state.js`)
- The SDK sends every change as a burst of 2–5 identical states. The adapter deduplicates them
- `playback.play()` must run inside the click handler with nothing awaited first, because browsers block audio that isn't started by a user gesture. Load tracks before the click
- Discover Weekly is dropped from the track app. It's Spotify-specific and unused (and unreadable after the Feb 2026 API changes)
- Replay list order: random the first time, then stable (`track_replay_order`). New saved sessions are inserted at random positions. That's Scot's choice
- `track.css` has `[hidden] { display: none !important; }` because `style.css` sets `display` on classes like `.button-group`, which otherwise override the `hidden` attribute
- GitHub hours go to the first match in an ordered field-name list (org issue field, then Projects v2 number field), else a comment. Default `Worked Hours`, `Time Actual[hours]`. `Worked Hours` is the Salmon-Creek-Systems org issue field from the internal repo's TA project system; Time Actual is an older project #4 field. Scot chose the fallback chain
- GitHub has no atomic increment. Don't drop the pending queue's "already written?" check on retry: it's what stops a lost response from double-adding hours
- Issues created from the track app get the `pomodorify created` label and are assigned to the viewer
- Juggler: one When field (`next`, `someday` or a date) instead of When plus Deadline. Scot's simplification: something is due on a date, current, or not
- Juggler: existing GitHub issues don't appear by themselves. They're pulled in by hand or by being timed in Pomodorify, to Someday unless they have a deadline. Scot's rule
- Juggler: Next is ranked freely by dragging. Dates only decide when an item joins it, so don't sort dated items to the top. New to-dos default to Someday, and When is one small button with a menu, not a row of buttons. Scot's choices
- Juggler: a dated When is written to the issue only when Juggler creates it (Target date issue field, else a `Due:` line in the description). Later When changes stay in My plan, because other people may use those issues. Scot's choice, for now
- Juggler: New project… lives in the Inbox popup's Project list, and New space… inside it, because a new space always starts with a project. It creates a GitHub project by default, owned by the repo's owner, since projects are told apart by GitHub project. No Project list in quick entry yet, and the track page has no New space…: Scot wants to use it as is first
- Juggler: the to-do popup has no done button, only CLOSE (and CREATE for a draft). A DONE there read as "done editing" and archived three new to-dos. Completing is the row's circle, with UNDO for 10 s. Scot's call
- Juggler: the tomato can't start music by itself (browsers need a click on the page that plays), so the track page opens ready and waits for START. The handoff is in localStorage, not the URL, so it survives a Spotify login. A draft goes to the last project an issue was made in (`juggler_last_project`); with none yet, its popup opens. Same tab, last playlist overall: Scot's choices
- Juggler: spaces are defined only in its settings and never derived from GitHub owners
- Juggler: logged work is a list of dated sessions with separate fields, not running totals under long names. Scot saw the totals and the invoice task files as two formats for the same thing. The invoice tool moves to it once the app settles
- Juggler's track page is a separate copy that starts empty. The original track app and its data stay untouched (Scot's rule)
- Juggler work goes straight to `main` (Scot wants the deploys). Anything that affects the other apps still needs a branch discussion
- GitHub auth is a pasted classic PAT, because fine-grained tokens reportedly can't access user-owned Projects v2 (not verified)
- Logging always records actual time played. There's no "undo / don't log" in v1; Clear plus the JSON export cover mistakes
- Invoice tool: one params file per billed project (`--params`), not a multi-project file. Scot chose this because it isn't known whether a client wants projects merged on one invoice
- Invoice tool: templates use explicit tokens rather than the script finding cells by header text, so the mapping lives in the template and other templates need no code. Content controls are removed from Word templates when tokenizing (they keep the grey placeholder style, and some are data-bound to document properties)
- Invoice tool: with a `task_map`, only the projects it lists are billed; without one, everything is. Scot's rule, after both stricter and looser defaults surprised him
- Invoice tool: task files are hand-edited JSON (`{project: {hours, description, issues, next}}`, bare hours also accepted). Don't change the apps' export to match yet: Scot expects how this data is produced to change a lot. Hours are cumulative since the last Clear, not per period (#32)
- Invoice tool `--github`: hours and the narrative fields come from the GitHub issues (hours read the way the apps write them; description = first paragraph + comments; issues = related bugs; next = parent chain). The local exports still say which issues were worked on, until there's a date-based way to find them. An issue under two names is billed once
- Invoice tool: `--round-up` bills whole hours (ceiling) per line; the period defaults to the `--date` month; `--format xlsx|json` writes an Invoice tab (one row per issue: date, Epic as deliverable, task, milestone, hours, rate, amount, all links as `=HYPERLINK()`) and a Narrative tab. Rows are per issue, so rounded-up sheet totals can exceed the per-task Word lines; `--record` saves whichever the output shows
- Invoice tool `--github` bills hours since the last invoice (Scot's choice over dated session logs, for now): GitHub keeps one undated running total per issue, so `--record` saves each issue's total (`github_hours`, keyed `owner/repo#N`) and the next invoice bills the increase. Re-runs measure from the invoice before. `--seed-billed` sets the starting point (`billed_hours`) from the export the last pre-ledger invoice was made from
