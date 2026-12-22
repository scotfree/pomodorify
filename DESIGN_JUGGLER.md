# Juggler — Design

Status: prototype built 2026-12-20 in `frontend/juggler/`, live at
`https://pomodorifi.es/juggler/index.html`, with its track page at
`https://pomodorifi.es/juggler/track/index.html`. The GitHub assumptions are checked (see Verified).
Diagrams of how it's used are under Routes through the interface. What isn't built yet is under
Found in use and Not in the prototype.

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
  to-dos. Only the track page's new-issue form can override it so far. Lists show the project, not the
  repo, if the project is in Settings.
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
until they're pulled in, which happens in three ways:

- **From GitHub:** pick a project or repo, then an issue (the same type-to-filter dropdowns as
  Pomodorify), or paste an issue link. When starts at Someday, or the issue's deadline, and can be changed.
- **Automatically, when it's timed in Pomodorify.** It goes to Someday.
- **From Juggler's own track page**, when it's timed or created there. A new issue gets the When
  chosen in its form.

An existing issue with a deadline starts with that as its When: a Deadline, Due, Due date,
Target date or End date field, else its milestone's due date.

The original Pomodorify apps weren't changed for this. Juggler reads their local totals
(`pomodorify_hours`, keyed `owner/repo#12 Title`), so it only sees sessions run in the same
browser. Removing an issue from Juggler sticks until it's worked on again.

## Views

| View | Shows |
|---|---|
| **Inbox** | Captured, not yet sorted. The draft items in My plan. |
| **Next** | Everything with When = `next`, plus dated to-dos due within `windowDays` (a setting, default 7), in your own order. A date decides when an item joins Next, not where it ranks. Items stay until they're done, as in Things. Dates further out are listed below by date, under Upcoming. |
| **Someday** | Parked (When = `someday`). |
| **Projects** | Every issue in Juggler, by space, then project, then epic. Issues from projects or repos that aren't in Settings are under Other. Drafts aren't here, as they have no project. |
| **Now** | Not a list. The to-do whose timer is running, pinned at the top. |

Next, Someday and Inbox are sorted by dragging (or with the arrow keys on the handle). The order is
My plan's own item order on GitHub, so it needs no rank field and syncs across devices. New to-dos
go last.

A draft is in the Inbox and also in the list its When says, so a new to-do set to Next shows up
in Next before it has a project.

## Descriptions and due dates

A new to-do can have a description. It's the draft's body on GitHub, and becomes the issue's
description. Until then it can be edited in the to-do popup, and saves when the popup closes. If When is a date, the new issue also gets it as a due date: in the org's Target date
issue field (or another field named like a deadline), or, where there's none (personal repos), as
a last line in the description, `Due: 2027-01-15`. `next` and `someday` stay in My plan. This
happens once, when the issue is created: changing When later doesn't change the issue. If only the
due date fails, the issue is kept and Juggler says the date is missing. The track page's new-issue form
works the same way.

## Inbox and triage

Quick entry creates a **draft item** in My plan: no repo, nothing public. Triage
converts it into an issue in the chosen project's default repo
(`convertProjectV2DraftIssueItemToIssue`), adds it to that project and sets an epic if
one is given. Small private to-dos can stay drafts forever. A draft can't be closed, so the
circle (done) archives it in My plan.

Drafts also get around a GitHub limit: an issue can't move between owners, so an inbox
repo under one account couldn't feed work into an org. A draft has no repo until
triage.

## Capture

| From | How |
|---|---|
| Juggler | A quick-entry key (`n`). A title, optionally `#project` and `!when` (`!next`, `!someday`, `!fri`, `!3d`, `!2w`, `!1/15`, `!jan15`). A small When button does the same: it shows the current value and opens a menu with the others. It starts at Someday, so When is never empty. With a `#project`, the to-do becomes an issue right away. A `#word` that fits several projects goes to the Inbox instead of guessing. A description box appears once there's a title. |
| iPhone / Mac share sheet | An Apple Shortcut that creates the same draft through the GitHub API. It works for selected text, links and shared emails. iOS Safari has no web share target, so Shortcuts is the practical route, and needs no native app. |
| Web pages | A bookmarklet for the selection and page link. |
| Email, forwarded | Needs a server piece: a Lambda on `/api/*` behind the same CloudFront distribution (already the plan for server-side features). Later. Until then, the Shortcut on a shared email. |

## Routes through the interface

How it works today, including the parts that turned out to be confusing (see Found in use).
Words in capitals are buttons.

### The screens

```mermaid
flowchart TD
    open(["Open Juggler"]) --> token{"GitHub token?"}
    token -- no --> paste["Paste a token"] --> plan
    token -- yes --> plan{"My plan exists?"}
    plan -- no --> create["CREATE IT"] --> home
    plan -- yes --> home["Home: quick entry and the lists<br>Next, Inbox, Someday, Projects"]
    home -- "click a title" --> item["To-do popup"]
    home -- "FROM GITHUB" --> pull["From GitHub popup"]
    home -- "SETTINGS" --> settings["Settings popup: spaces, projects,<br>days ahead, token"]
    home -- "▶ on a row" --> now["Now panel: running timer"]
    home -- "🍅 on a row" --> track
    item -- "START" --> now
    track(["Track page, its own URL"]) -. "issues timed or created there" .-> home
```

### Creating a to-do

All at once, if the title names a project with `#`. Otherwise it waits in the Inbox.

```mermaid
flowchart TD
    title["Type a title<br>(the n key jumps here)"] --> extra["Optional: a description,<br>When by button or !fri"]
    extra --> add["ADD"]
    add --> tag{"#project in the title?"}
    tag -- "none, or it fits several" --> inbox["Inbox: a private draft"]
    tag -- "yes, but no repo in Settings" --> inbox
    tag -- "yes" --> issue["Issue in the project's repo,<br>with description and due date"]
    issue -. "GitHub refuses" .-> inbox
    inbox --> popup["Click its title: to-do popup"]
    popup --> choose["Edit the description,<br>choose a project, maybe an epic"]
    choose --> make["CREATE"] --> issue
    popup -- "Project: New project…" --> newproj["New project popup:<br>name, space or New space…,<br>repo, GitHub project, tag"]
    newproj -- "CREATE" --> chosen["Saved in Settings and chosen<br>in the Project list"] --> make
    newproj -- "CANCEL" --> popup
    popup -- "CLOSE, Esc or click outside" --> saved["Description and When are saved.<br>A chosen project is not."]
    saved --> inbox
```

Space is never asked for: it follows from the project. A line under the title says where ADD will
put the to-do. An epic can only be chosen in the popup, not in quick entry.

The popup's Project list is grouped by space. A project needs a repo to take new issues, so one
without a repo isn't offered. **New project…** at the end opens a popup for a project that doesn't
exist yet: its name, its space (or **New space…** and a name, since a new space starts with its first
project), the repo for its issues, a GitHub project, and an optional tag. By default it creates a new
GitHub project with the same name, owned by the repo's owner (an org's project is visible to the
org) and linked to the repo. Juggler tells projects apart by their GitHub project, so two projects
can share a repo. An existing GitHub project can be linked instead; it suggests the repo most of its
issues are in. The project is saved in Settings and chosen, so CREATE files the to-do
there. Renaming or removing projects and spaces is still done in Settings.

### Pulling in an issue from GitHub

```mermaid
flowchart TD
    from["FROM GITHUB"] --> how{"Find the issue"}
    how --> pick["Choose a project or repo,<br>then an issue"]
    how --> link["Paste an issue link"]
    pick --> check{"Open, and not<br>already in Juggler?"}
    link --> check
    check -- no --> why["A note says why, or the<br>issue is greyed out"]
    why --> how
    check -- yes --> when["When starts at the issue's deadline,<br>else Someday. Change it if needed."]
    when --> add["ADD"] --> list["In the list its When says"]
    add -- "the popup stays open" --> how
    timed(["Timed in the original track app<br>or Spotless, same browser"]) -- "on the next load" --> auto["Added by itself:<br>its deadline, else Someday"]
    auto --> list
```

### Reclassifying

When decides the list, and can be changed at any time in the to-do popup:

```mermaid
flowchart LR
    popup["To-do popup:<br>When button"] --> value{"When"}
    value -- "next" --> next["Next"]
    value -- "someday" --> someday["Someday"]
    value -- "date within windowDays,<br>or overdue" --> next
    value -- "later date" --> upcoming["Upcoming, listed under Next"]
    upcoming -- "the date gets close" --> next
```

Dragging sorts within Next, Someday or Inbox. It doesn't move a to-do between lists.

Project and epic are set once, by CREATE:

```mermaid
flowchart LR
    draft["Inbox draft"] -- "CREATE" --> issue["Issue in a project,<br>maybe under an epic"]
    issue -- "change its project or epic<br>on GitHub, then REFRESH" --> moved["Grouped under the new one"]
```

A title can't be edited in Juggler either. That's also done on GitHub.

### Finishing and removing

```mermaid
stateDiagram-v2
    state "Inbox draft" as Draft
    state "Issue in Juggler" as Issue
    state "Archived in My plan" as Archived
    state "Closed on GitHub" as Closed
    state "Open on GitHub, not in Juggler" as Outside
    [*] --> Draft
    [*] --> Issue
    Draft --> Issue: CREATE
    Draft --> Archived: the circle
    Archived --> Draft: UNDO, or restore on GitHub
    Draft --> [*]: REMOVE (asks first)
    Issue --> Closed: the circle
    Closed --> Issue: UNDO, or reopen on GitHub
    Issue --> Outside: REMOVE
    Outside --> Issue: FROM GITHUB, or timed again
```

Only the circle on a row completes a to-do. The popup has no done button: its CLOSE only closes it,
because a DONE there read as "done editing" and archived three new to-dos by mistake (fixed
2026-12-21). After the circle, "Done: *title* · UNDO" stays for 10 seconds; UNDO reopens the issue
or unarchives the draft.

### Timing work

```mermaid
flowchart TD
    row["▶ on a row, or START<br>in the popup"] --> timer["Timer runs in the Now panel,<br>even if the page is closed"]
    timer -- "STOP, or the circle on that to-do" --> long{"4 hours or more?"}
    long -- yes --> ask["Asks how much to log"] --> log
    long -- no --> log["Session log"]
    tomato["🍅 on a row"] -- "a draft: made an issue in the<br>last project one was made in" --> handoff["Track page, same tab, with the issue,<br>its project and space chosen, and the last<br>playlist played (else a random one)"]
    handoff --> start
    track(["Track page"]) --> space["Space, at the page bottom"] --> project["Project"]
    project --> existing["Choose an issue"] --> start["START, with a playlist"]
    project --> new["+ New issue: title, description,<br>type, epic, estimate, When"]
    new --> joins["Joins Juggler with that When"]
    new --> start
    start -- "not in Juggler yet" --> joined["Joins Juggler: its deadline,<br>else Someday"]
    start -- "STOP, playlist end,<br>or page closed" --> log
    log -- "if it's an issue" --> hours["Hours added on GitHub"]
```

Starting a timer on another to-do, or a tomato, stops and logs the one that's running.

The tomato can't start the music by itself: browsers only start audio from a click on the page
itself, so the track page opens ready and waits for START. Juggler leaves the issue in
`juggler_track_start` (localStorage, used once, 15 minutes), so it survives a Spotify login on the
way. If no project has had an issue made in it yet, the tomato on a draft opens its popup instead.
An issue whose repo is in no project in Settings is timed under its title with No project.

## Found in use

Not decided or built yet. Scot is using the app as it is first.

- **Space and project are hard to see when adding.** `#project` skips the Inbox, but only the
  placeholder text hints at it. Idea: a Project dropdown in quick entry, grouped by space, starting at
  Inbox, with the same New project… as the to-do popup (which has it since 2026-12-21). On hold:
  Scot wants to use the popup's version first.
- **Several quick drags, then closing the page, can lose the last move.** Moves are sent one at a
  time, and a move still waiting its turn is dropped when the page closes. Seen in the browser test
  when GitHub was slow (2026-12-21).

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
`#`. In the prototype this is kept in the browser (`juggler_settings`), edited in Settings (or added
to with New project…, above), and first filled in with your GitHub projects, all in one space. Spaces are your own grouping, not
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
- A draft's description survives becoming an issue, and the `Due:` line is added (2026-12-21, in
  `scotfree/juggler`). Writing Target date on an org issue is only checked against a stand-in for
  GitHub so far.
- An expired token returns 401 on everything, so Juggler says so and asks for a new one.
- Asking for a project field by a name it doesn't have is an error, not null.

## Not in the prototype

The offline outbox, Apple Shortcut, bookmarklet, syncing the session log, the settings repo, editing a title,
and moving an issue to another project or epic after triage.

## Options left open

- Repeating to-dos (not used in Things today).
- Native Mac/iOS clients, only if widgets, notifications or real offline use turn out
  to matter.
- Multi-user beyond "bring your own token and settings repo".
