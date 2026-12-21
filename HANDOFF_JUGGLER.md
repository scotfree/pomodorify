# Juggler — handoff

> **Update, later on 2026-12-20:** the GitHub test passed and the prototype is built on
> `main` (`frontend/juggler/`, `tests/juggler.test.mjs`). When and Deadline are now one When
> field, and only issues that are pulled in appear. `DESIGN_JUGGLER.md` is current; the
> decisions and next steps below are from before that. `spike.html` still uses the old fields.

Written 2026-12-20 at the end of a cloud session, so the work can continue in Claude
Code on Scot's laptop. Read this, then `DESIGN_JUGGLER.md`.

## Why the move

The cloud session couldn't reach GitHub's GraphQL API, and Projects v2, issue fields,
draft items and sub-issues are all GraphQL-only. On the laptop, `gh` is logged in as
Scot and GraphQL works, so Claude there can test and build directly.

Check the token's scopes first:

```bash
gh auth status
```

Juggler needs `repo`, `project` and `read:org`. If `project` or `read:org` is missing:

```bash
gh auth refresh -s project,read:org
```

## Where things are

| What | Where |
|---|---|
| Design | `DESIGN_JUGGLER.md` |
| This handoff | `HANDOFF_JUGGLER.md` |
| GitHub test page (throwaway) | `frontend/juggler/spike.html` |
| Art folder (empty, see its README) | `frontend/juggler/art/` |
| Branch | `claude/bold-brahmagupta-qfd65a`, not merged to `main` |
| Repo rules | `CLAUDE.md` (app separation, storage prefixes, public repo) |

## Decisions so far

- **Name:** Juggler.
- **Taxonomy, used everywhere** (Juggler, Pomodorify, the invoice tool, GitHub):
  space → project → epic → to-do, plus tags.
  - Space: a named group of projects, kept in a settings file. One GitHub owner can
    hold several spaces.
  - Project: a Projects v2 project. Epic: an issue of type Epic, with to-dos as
    sub-issues; optional. To-do: an issue or a draft item. Tags: labels.
  - Repos are hidden. Each project has a default repo.
- **GitHub is the source of truth.** No server, no sync of our own. Personal
  to-dos go in a private repo. Work to-dos being visible to SCS collaborators is fine.
- **Personal planning lives in a hidden personal project, "My plan"**, never on the
  shared issue. Its fields are When (Next / Someday / empty) and Deadline.
- **Views:** Inbox (draft items, triaged into issues), Next (stays until done, as in
  Things; also shows anything due), Someday, project/epic lists. "Now" is the to-do
  whose timer is running.
- **Things features kept:** Inbox, Today (renamed Next), Someday, deadlines, quick
  entry. Nothing else for now. Done = closed issue; closed issues are the logbook.
- **Time tracking:** Start on any to-do, reusing `track/session.js` and the GitHub
  logger. Pomodorify is optional. Sessions should be logged with their date (also fixes
  #32 for the invoice tool).
- **Offline:** rudimentary. View cached to-dos; queue new ones in an outbox.
- **Users:** just Scot for now, but nothing personal in the code (pasted token plus a
  settings repo of your own), so others can use it later.
- **Look:** the same clean, minimal style as Spotless and the track app.
- **Location:** a new app in this repo at `/juggler/index.html`, keys prefixed
  `juggler_`, reading track modules read-only (same rules as Spotless in `CLAUDE.md`).

## GitHub test: done, all passed (2026-12-21)

Every check passed against real GitHub, including the key one: an org issue can sit in
a personal project with When set. Results and what they mean for the build are under
"Verified" in `DESIGN_JUGGLER.md`. In short: the design holds as written; show writes
from the local cache, because GitHub's project item list lags behind writes; load Next
from My plan only.

The first runs failed with 401 because the "pomo live" token had expired. Regenerating a
token creates a new value, which has to be pasted into the apps' GitHub settings again.

To re-run it (e.g. with a new token), here are the old instructions:

```bash
git fetch origin claude/bold-brahmagupta-qfd65a && git checkout claude/bold-brahmagupta-qfd65a
```

```bash
cd frontend && python3 -m http.server 8080
```

Open `http://127.0.0.1:8080/juggler/spike.html`. It uses the token saved in the track
app (`track_github_token`, same origin), or one pasted in. Fill in a private repo of
yours, an existing Salmon-Creek-Systems issue URL and, optionally, an org project URL.
Press RUN, then COPY RESULTS. CLEAN UP deletes the test project and closes the one test
issue (a token can't delete issues).

What each result decides:

| Check | If it fails |
|---|---|
| Token has `repo`, `project`, `read:org` | Refresh the token's scopes. |
| Personal project with When and Deadline fields | Rethink where personal state lives (a JSON file in the settings repo). |
| Draft → set fields → convert to issue, fields kept | Inbox becomes issues in a private inbox repo instead, recreated in the target repo on triage, since issues can't move between owners. |
| Org issue in a personal project, with When set | The key question. Fallback: one "My plan" per owner, or personal state in the settings repo. |
| Load times | Decide how much to cache and how Next loads across spaces. |

Instead of the page, Claude on the laptop can run the same checks with
`gh api graphql`. The queries are in `spike.html`.

## After that

1. Write the settings repo file format for real and create Scot's (private repo).
2. Build v1 in `frontend/juggler/`, roughly in this order: read-only views (Next,
   Someday, project lists) from GitHub with a local cache → quick entry to Inbox
   (drafts) → triage → When/Deadline edits → close → Start/timer → offline outbox →
   Apple Shortcut for capture.
3. Tests in a new `tests/juggler.test.mjs`, with storage, `fetch` and `now` injected, as
   in the other suites. Add it to CI.
4. Later: the track and Spotless task pickers list Next items first; dated session
   logging; forwarded email via an `/api/*` Lambda.

## Art

Scot made a main splash, a smaller image and a small icon. They're shared in ChatGPT and
couldn't be fetched from the cloud session. Save them into `frontend/juggler/art/` (names
and sizes in its README). Everything in `frontend/` is deployed publicly.

## Open questions

- Quick-entry syntax beyond `#project` and a deadline.
- Exact settings file shape (draft in `DESIGN_JUGGLER.md`).
- Whether epics should total their sub-issues' hours.

## Other loose ends in this repo (not Juggler)

- The Safari keep-awake fix in the track app (PR #30) is unconfirmed: check background
  playback across track gaps on the current deployed version.
- Branch `claude/storymode` is stale: Story Mode moved to the `storynode` repo.
- Open issues: #31 (invoice tests in CI), #32 (dated hours, see above), #19 (store the
  input list).
- `.DS_Store` in `.gitignore`.
- The invoice tool's `--github` mode is in production use: feedback pending.
