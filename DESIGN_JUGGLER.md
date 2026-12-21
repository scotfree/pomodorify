# Juggler — Design

Status: draft, 2026-12-20. No code yet.

## Goal

A simple to-do app in the "get it done" style, with minimal process and minimal
structure. It is for Scot first, but nothing in it should be specific to one person.

- To-dos organized into projects, with tags.
- GitHub issues are to-dos directly. This is the integration Things never had.
- You can start a timer on any to-do. Pomodorify is one way to run that timer, but it
  isn't required, and Pomodorify still works without Juggler.
- It runs on the web, phone and Mac. Native clients come only if the web isn't enough.
- It has the same clean, minimal look as Pomodorify.
- You can capture from other apps: an email, selected text, a link.

It is not a copy of Things. It takes the parts that are used daily (Inbox, a working
list, Someday, deadlines, quick entry) and leaves out the rest.

## Taxonomy

There are four words, and they are used everywhere: in Juggler, Pomodorify, the invoice
tool and GitHub.

| Level | Examples | In GitHub |
|---|---|---|
| **Space** | SCS work, Game projects, Life | None. A space is a named group of projects in the settings file (below). One GitHub owner can hold several spaces. |
| **Project** | Stewardship Atlas, Iron and Whispers | A Projects v2 project. These already span repos. |
| **Epic** | Build AI players, Add LIDAR data | An issue of type Epic. Its to-dos are its sub-issues. |
| **To-do** | everything else | An issue, or a draft item (see Inbox). |

Plus **tags**, which are labels.

Rules:

- **Epics are optional.** A to-do can sit directly in a project. An epic is used only
  when something needs grouping.
- **A to-do has one home and any number of tags.** Its home is a project or an epic.
  Tags are cross-cutting (`waiting`, `errand`, `bug`) and never stand in for projects.
- **Repos are an implementation detail.** Each project has a default repo for new
  to-dos, and you can override it per to-do. The UI shows the repo only on request.
- **Done means closed.** Closed issues are the logbook, so Juggler doesn't build one.

## Source of truth: GitHub

GitHub holds everything and Juggler is a fast client with a local cache. As a result:

- Sync across devices comes for free, with no server of ours. This matches the rest of
  the repo, which is static files only.
- Hours already land on issues (the apps' logger) and are read from there (the invoice
  tool).
- No step is needed to turn a to-do into an issue.
- Personal to-dos go in a private repo, e.g. a Life space.

Rejected alternatives:

- **Our own store with two-way sync to issues.** It needs a server and conflict
  handling, and leaves two places to look.
- **A hybrid** (GitHub for work, local for personal). That is still two systems.

### Shared and personal state

An issue's existence, title, epic and labels are shared: collaborators see them. Your
planning is personal: what's Next, what's Someday, your order and deadlines. Personal
state therefore never goes on the issue itself. It lives in one hidden, personal
Projects v2 project, **My plan**, that holds items from every space:

| My plan field | Values |
|---|---|
| **When** | Next, Someday, or empty |
| **Deadline** | date |
| Order | Projects v2's own item position |

The user never sees My plan as a project. It's plumbing.

## Views

| View | Shows |
|---|---|
| **Inbox** | Captured, not yet sorted. The draft items in My plan. |
| **Next** | What you've committed to (When = Next), plus anything due or overdue. Items stay until they're done, as in Things. |
| **Someday** | Parked (When = Someday). |
| **Space / Project / Epic** | Everything open under it, grouped by epic. |
| **Now** | Not a list. The to-do whose timer is running, pinned at the top. |

Empty When means the to-do just lives in its project, like Things' Anytime.

## Inbox and triage

Quick entry creates a **draft item** in My plan: no repo, nothing public. Triage
converts it into an issue in the chosen project's default repo
(`convertProjectV2DraftIssueItemToIssue`), adds it to that project and sets an epic if
one is given. Small private to-dos can stay drafts forever.

Drafts also get around a GitHub limit: an issue can't move between owners, so an inbox
repo under one account couldn't feed work into an org. A draft has no repo until
triage.

## Capture

| From | How |
|---|---|
| Juggler | A quick-entry key. One line: title, optionally `#project` and a deadline. |
| iPhone / Mac share sheet | An Apple Shortcut that creates the same draft through the GitHub API. It works for selected text, links and shared emails. iOS Safari has no web share target, so Shortcuts is the practical route, and needs no native app. |
| Web pages | A bookmarklet for the selection and page link. |
| Email, forwarded | Needs a server piece: a Lambda on `/api/*` behind the same CloudFront distribution (already the plan for server-side features). Later. Until then, the Shortcut on a shared email. |

## Time tracking

- Any to-do has **Start**: a plain timer with no music. It uses the same session clock
  (`track/session.js`) and GitHub logger as the track app and Spotless.
- Pomodorify becomes one way of running that timer. The track and Spotless task
  pickers list Next items first.
- **Sessions are logged with their date**, not only added to a running total. Proposed
  form: one comment per session, as in the existing comment fallback, while still
  updating the hours field. That gives the invoice tool real date ranges and replaces
  the "bill the increase since the last invoice" workaround (#32).

## Settings repo

A small JSON file in a private repo of the user's choosing, so that every device and
any future user gets their own:

```json
{
  "plan": "users/scotfree/projects/7",
  "spaces": [
    { "name": "SCS work", "projects": [
      { "project": "orgs/Salmon-Creek-Systems/projects/4", "repo": "Salmon-Creek-Systems/atlas" }
    ]},
    { "name": "Life", "projects": [
      { "project": "users/scotfree/projects/9", "repo": "scotfree/life" }
    ]}
  ]
}
```

Example values only. The real file lives in the user's private repo, never in this one.

## Offline

Rudimentary, on purpose:

- A service worker caches the app shell, and the last fetched to-dos are kept in local
  storage, so current to-dos are viewable offline.
- New to-dos go into an outbox that is sent when the app is online again. This is the
  same queue-and-retry pattern as `track/loggers/github.js`.
- No offline editing of existing items in v1.

## Where it lives

A third app in this repo, at `/juggler/index.html` (`frontend/juggler/`). The same
origin means the same GitHub token and settings (`track_github_*`) and the same look.

The same separation rules as the other apps apply. Juggler reads the platform-neutral
track modules (`session.js`, `loggers/*`, `github/*`) read-only, and copies anything
else. Its own storage keys are prefixed `juggler_`.

It is likely the base of the "merged app" in CLAUDE.md's next steps: to-dos as the home
screen, with Spotify and YouTube sessions under Start.

## Auth

v1 uses a pasted classic PAT, as now, with `repo`, `project` and `read:org` scopes. A
real "Log in with GitHub" needs a token exchange, so it waits for the `/api/*` Lambda.

## Verified (2026-12-21)

The test page (`frontend/juggler/spike.html`) passed every check against real GitHub
with Scot's classic PAT (`repo`, `project`, `read:org`):

1. A **user-owned** project can hold an **org** issue
   (Salmon-Creek-Systems/stewardship_atlas#129), and its When field can be set. So one
   "My plan" for every space works.
2. A classic PAT can create a personal project, add the When (single select) and
   Deadline (date) fields, create draft items, set their fields, and convert a draft
   into an issue. **The fields carry over** when a draft is converted.
3. Timing: a draft is created in about 0.4–0.5 s. Loading My plan (3 items, with field
   values) takes about 0.4 s. An org project's first 100 items take about 1.2 s
   (Stewardship Atlas has 184).

What this means for the build:

- **The project's item list lags behind writes.** Straight after a draft was created
  and read back by id, listing the project's items returned 0. On the next run it was
  there. So Juggler shows its own writes from the local cache and never relies on an
  immediate re-list.
- **Next loads from My plan only**, which is small and fast. Org project lists are slower
  (and paged at 100), so project views load on demand and are cached.
- An expired token returns 401 on everything. The apps should say "GitHub token expired
  or invalid" plainly instead of a bare HTTP error. Scot's first test runs were lost to
  this.

## Options left open

- Quick-entry syntax beyond `#project` and a deadline.
- Repeating to-dos (not used in Things today).
- Native Mac/iOS clients, only if widgets, notifications or real offline use turn out
  to matter.
- Multi-user beyond "bring your own token and settings repo".
