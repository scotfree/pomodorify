# Juggler — Design

Status: prototype built 2026-12-20 in `frontend/juggler/`. The GitHub assumptions are checked
(see Verified). What isn't built yet is under Not in the prototype.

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
planning is personal: when you'll do it, and your order. Personal
state therefore never goes on the issue itself. It lives in one hidden, personal
Projects v2 project, **My plan**, that holds items from every space:

| My plan field | Values |
|---|---|
| **When** (text) | `next`, `someday`, or a date (`2027-01-15`) |
| Order | Projects v2's own item position |

When is one field, not a list plus a deadline. If there's a real deadline, it's the date. If
not, it's either current (`next`, which stays true until it's done) or it isn't (`someday`).
An empty or unreadable value counts as `someday`.

The user never sees My plan as a project. It's plumbing. It's called "Juggler: My plan" on
GitHub, and Juggler finds it by that title.

### Only what you pull in

Being in My plan is what makes an issue a to-do. Existing GitHub issues are not in Juggler
until they're pulled in, which happens in two ways:

- **From GitHub:** pick a project or repo, then an issue (the same type-to-filter dropdowns as
  Pomodorify), or paste an issue link. When starts at Someday, or the issue's deadline, and can be changed.
- **Automatically, when it's timed in Pomodorify.** It goes to Someday.

In both cases, an issue that already has a deadline keeps it: a Deadline, Due, Due date,
Target date or End date field, else its milestone's due date.

Pomodorify's apps weren't changed for this. Juggler reads their local totals
(`pomodorify_hours`, keyed `owner/repo#12 Title`), so it only sees sessions run in the same
browser. Removing an issue from Juggler sticks until it's worked on again.

## Views

| View | Shows |
|---|---|
| **Inbox** | Captured, not yet sorted. The draft items in My plan. |
| **Next** | Everything with When = `next`, plus dated to-dos due within `windowDays` (a setting, default 7), in your own order. A date decides when an item joins Next, not where it ranks. Items stay until they're done, as in Things. Dates further out are listed below by date, under Upcoming. |
| **Someday** | Parked (When = `someday`). |
| **Space / Project / Epic** | Every to-do in Juggler under it, grouped by epic. |
| **Now** | Not a list. The to-do whose timer is running, pinned at the top. |

Next, Someday and Inbox are sorted by dragging (or with the arrow keys on the handle). The order is
My plan's own item order on GitHub, so it needs no rank field and syncs across devices. New to-dos
go last.

A draft is in the Inbox and also in the list its When says, so a new to-do set to Next shows up
in Next before it has a project.

## Descriptions and due dates

A new to-do can have a description. It's the draft's body on GitHub, and becomes the issue's
description. If When is a date, the new issue also gets it as a due date: in the org's Target date
issue field (or another field named like a deadline), or, where there's none (personal repos), as
a last line in the description, `Due: 2027-01-15`. `next` and `someday` stay in My plan. This
happens once, when the issue is created: changing When later doesn't change the issue.

## Inbox and triage

Quick entry creates a **draft item** in My plan: no repo, nothing public. Triage
converts it into an issue in the chosen project's default repo
(`convertProjectV2DraftIssueItemToIssue`), adds it to that project and sets an epic if
one is given. Small private to-dos can stay drafts forever. A draft can't be closed, so Done
archives it in My plan.

Drafts also get around a GitHub limit: an issue can't move between owners, so an inbox
repo under one account couldn't feed work into an org. A draft has no repo until
triage.

## Capture

| From | How |
|---|---|
| Juggler | A quick-entry key (`n`). One line: a title, optionally `#project` and `!when` (`!next`, `!someday`, `!fri`, `!3d`, `!2w`, `!1/15`, `!jan15`). A small When button does the same: it shows the current value and opens a menu with the others. It starts at Someday, so When is never empty. With a `#project`, the to-do becomes an issue right away. A `#word` that fits several projects goes to the Inbox instead of guessing. |
| iPhone / Mac share sheet | An Apple Shortcut that creates the same draft through the GitHub API. It works for selected text, links and shared emails. iOS Safari has no web share target, so Shortcuts is the practical route, and needs no native app. |
| Web pages | A bookmarklet for the selection and page link. |
| Email, forwarded | Needs a server piece: a Lambda on `/api/*` behind the same CloudFront distribution (already the plan for server-side features). Later. Until then, the Shortcut on a shared email. |

## Time tracking

There is one record of logged work, the **session log** (`juggler_sessions` in the browser), written
by both ways of timing:

```json
{ "space": "SCS", "project": "internal", "task": "Generate new Sites dataset",
  "issue": "Salmon-Creek-Systems/internal#246",
  "start": "2026-12-20T16:35", "end": "2026-12-20T17:03", "hours": 0.46 }
```

One entry per session, each part in its own field. Totals, exports and (later) invoices are worked out
from it, never stored separately, so there's no second format and no names with several facts packed
into them. Times are local. `hours` is time played, so it can be less than end minus start. `issue` is
empty for a task that isn't an issue. The names are the ones in use when the work was done.

- **Start on a to-do**: a plain timer with no music.
- **The track page** (`/juggler/track/index.html`): a copy of the track app that plays a playlist from
  Spotify. It's for one space at a time, chosen at the bottom of the page (remembered) or with
  `?space=SCS`. Its Project list is that space's projects, its Issue list all their open issues by
  title, Juggler's own first. Timing an issue that isn't in Juggler adds it. Totals, Export and Clear
  cover the current space.

Either way an issue also gets its hours on GitHub, as before. The original track app, its data and
Spotless are untouched: the copy starts empty, like a new user.

Still to do: the invoice tool reading this log (#32), and getting it off the browser, so that
sessions from different devices come together.

## Settings repo

A small JSON file in a private repo of the user's choosing, so that every device and
any future user gets their own:

```json
{
  "windowDays": 7,
  "spaces": [
    { "name": "SCS work", "projects": [
      { "name": "Stewardship Atlas", "tag": "atlas", "project": "orgs/Salmon-Creek-Systems/projects/4", "repo": "Salmon-Creek-Systems/atlas" }
    ]},
    { "name": "Life", "projects": [
      { "name": "Personal", "repo": "scotfree/juggler" }
    ]}
  ]
}
```

Example values only. The real file lives in the user's private repo, never in this one.

`project`, `repo` or both. A project can be only a repo. `tag` is an optional short name for
`#`. In the prototype this is kept in the browser (`juggler_settings`), edited in Settings, and
first filled in with your GitHub projects, all in one space. Spaces are your own grouping, not
tied to GitHub owners: one space can mix owners, and one owner's repos can be in several.

## Offline

Rudimentary, on purpose:

- A service worker caches the app shell, and the last fetched to-dos are kept in local
  storage, so current to-dos are viewable offline.
- New to-dos go into an outbox that is sent when the app is online again. This is the
  same queue-and-retry pattern as `track/loggers/github.js`.
- No offline editing of existing items in v1.

## Where it lives

A third app in this repo, at `/juggler/index.html` (`frontend/juggler/`). The same
origin means it can use the GitHub token saved in the track app until it has its own.

The same separation rules as the other apps apply. Juggler reads the platform-neutral
track modules (`session.js`, `loggers/*`, `github/*`) read-only, and copies anything
else. Its own storage keys are prefixed `juggler_`.

It is likely the base of the "merged app" in CLAUDE.md's next steps: to-dos as the home
screen, with Spotify and YouTube sessions under Start.

## Auth

v1 uses a pasted classic PAT, as now, with `repo`, `project` and `read:org` scopes. A
real "Log in with GitHub" needs a token exchange, so it waits for the `/api/*` Lambda.

## Verified

Checked against GitHub on 2026-12-20:

- A user-owned project can hold an org's issues, with When set on them.
- Drafts can be created, given a When, and converted to issues. The item keeps its id and When.
- A pasted classic PAT can do all of this (the spike page, run separately with Scot's token).
- Requests take about 0.4-0.8 s each. An org project's first 100 items take about 1.2 s, one
  more reason to load only My plan.
- **A new item takes 3-6 s to show up in the project's item list.** So Juggler keeps this
  browser's own changes from the last minute on top of whatever it loads (`store.js`).
  Don't remove that: a reload just after a change would undo it on screen.
- An expired token returns 401 on everything, so Juggler says so and asks for a new one.
- Asking for a project field by a name it doesn't have is an error, not null.

## Not in the prototype

The offline outbox, Apple Shortcut, bookmarklet, syncing the session log, the settings repo, and moving an issue to another project or epic after triage.

## Options left open

- Repeating to-dos (not used in Things today).
- Native Mac/iOS clients, only if widgets, notifications or real offline use turn out
  to matter.
- Multi-user beyond "bring your own token and settings repo".
