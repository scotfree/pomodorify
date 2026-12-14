"""Task entries from GitHub issues instead of the local hours files.

The apps log hours onto the GitHub issue itself (see frontend/track/github/hours-target.js).
With --github, fill_invoice.py still reads the local exports to learn which issues were
worked on (their keys are the apps' issue labels, "owner/repo#123 Title"), then builds
each entry from the issue:

- hours:       the issue's hours field, found the way the apps write it: for each name in
               `hours_fields`, an org issue field, then a Projects v2 number field. With
               neither, the sum of the apps' "⏱ … hours worked (Pomodorify" comments.
- description: the first paragraph of the issue's text, then its comments (not the apps'
               own hours comments).
- issues:      related bugs: sub-issues, and issues that link to this one, whose issue type
               is Bug or that carry a "bug" label.
- next:        the parent issue, its parent, and so on up.

Everything but fetch_issue() is pure, so tests/test_invoice.py runs without network access.
"""

import json
import os
import re
import shutil
import subprocess
import urllib.request

from invoice_calc import DEFAULT_NEXT, task_for

ENDPOINT = "https://api.github.com/graphql"
DEFAULT_HOURS_FIELDS = ["Worked Hours", "Time Actual[hours]"]  # as frontend/track/github/settings.js

# The apps' issue labels start with "owner/repo#123".
ISSUE_REF = re.compile(r"^\s*([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)#(\d+)\b")

# "⏱ 1.25 hours worked (Pomodorify, 2026-11-20)", see frontend/track/loggers/github.js.
HOURS_COMMENT = re.compile(r"([\d.]+)\s+hours worked \(Pomodorify")
SESSION_MARKER = "pomodorify-session:"

RELATED = """number title state url repository { nameWithOwner }
    issueType { name } labels(first: 20) { nodes { name } }"""

PARENT = "number title url repository { nameWithOwner } issueType { name }"

QUERY = """query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      number title body url
      milestone { title url }
      repository { nameWithOwner owner { __typename login
        ... on Organization { issueFields(first: 50) { nodes { ... on IssueFieldNumber { id name } } } } } }
      issueFieldValues(first: 50) { nodes { ... on IssueFieldNumberValue { value field { ... on IssueFieldNumber { id name } } } } }
      projectItems(first: 20) { nodes {
        project { title fields(first: 50) { nodes { ... on ProjectV2Field { id name dataType } } } }
        fieldValues(first: 50) { nodes { ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2Field { id name } } } } } } }
      comments(first: 100) { nodes { body } }
      parent { %s
        parent { %s
          parent { %s
            parent { %s } } } }
      subIssues(first: 50) { nodes { %s } }
      timelineItems(first: 100, itemTypes: [CROSS_REFERENCED_EVENT]) { nodes {
        ... on CrossReferencedEvent { source { ... on Issue { %s } } } } }
    }
  }
}""" % ((PARENT,) * 4 + (RELATED, RELATED))


def parse_issue_ref(key):
    """'owner/repo#12 Title' -> ('owner', 'repo', 12), or None for a project that isn't an issue."""
    m = ISSUE_REF.match(key)
    return (m.group(1), m.group(2), int(m.group(3))) if m else None


def _same(a, b):
    return str(a).strip().lower() == str(b).strip().lower()


def _nodes(conn):
    return [n for n in ((conn or {}).get("nodes") or []) if n]


def hours_from(issue, field_names=DEFAULT_HOURS_FIELDS):
    """(hours, where) read the way the apps write them. `where` names the field, or 'comments'."""
    defs = _nodes(((issue.get("repository") or {}).get("owner") or {}).get("issueFields"))
    values = _nodes(issue.get("issueFieldValues"))
    for name in field_names:
        field = next((f for f in defs if f.get("id") and _same(f.get("name"), name)), None)
        if field:
            value = next((v for v in values if (v.get("field") or {}).get("id") == field["id"]), None)
            return float((value or {}).get("value") or 0), field["name"]
        for item in _nodes(issue.get("projectItems")):
            pdefs = _nodes(((item.get("project") or {}).get("fields")))
            pfield = next((f for f in pdefs if f.get("id") and f.get("dataType") == "NUMBER"
                           and _same(f.get("name"), name)), None)
            if pfield:
                value = next((v for v in _nodes(item.get("fieldValues"))
                              if (v.get("field") or {}).get("id") == pfield["id"]), None)
                return float((value or {}).get("number") or 0), pfield["name"]
    total = sum(float(m.group(1)) for c in _nodes(issue.get("comments"))
                for m in HOURS_COMMENT.finditer(c.get("body") or ""))
    return total, "comments"


def _clean(text):
    """Markdown text on one line: HTML comments dropped, whitespace collapsed."""
    text = re.sub(r"<!--.*?-->", " ", text or "", flags=re.S)
    return re.sub(r"\s+", " ", text).strip()


def first_paragraph(body):
    """The first paragraph of an issue's text, skipping headings and HTML comments."""
    body = re.sub(r"<!--.*?-->", "", body or "", flags=re.S)
    for para in re.split(r"\n\s*\n", body):
        lines = [l for l in para.strip().splitlines() if l.strip()]
        if lines and not all(l.lstrip().startswith("#") for l in lines):
            return _clean(para)
    return ""


def description_from(issue):
    """First paragraph of the issue, then each comment (not the apps' hours comments)."""
    parts = [first_paragraph(issue.get("body"))]
    for comment in _nodes(issue.get("comments")):
        body = comment.get("body") or ""
        if SESSION_MARKER in body or HOURS_COMMENT.search(body):
            continue
        parts.append(_clean(body))
    return " ".join(p for p in parts if p)


def _ref(node, home_repo):
    repo = (node.get("repository") or {}).get("nameWithOwner")
    return f"#{node['number']}" if not repo or repo == home_repo else f"{repo}#{node['number']}"


def is_bug(node):
    if _same((node.get("issueType") or {}).get("name") or "", "bug"):
        return True
    return any(re.search(r"\bbugs?\b", l.get("name") or "", re.I) for l in _nodes(node.get("labels")))


def related_bugs(issue):
    """'#14 Crash on save (open); other/repo#3 Bad export (closed)': bug sub-issues and
    bugs that link to this issue, each once."""
    home = (issue.get("repository") or {}).get("nameWithOwner")
    related = _nodes(issue.get("subIssues"))
    related += [(n.get("source") or {}) for n in _nodes(issue.get("timelineItems"))]
    seen, out = set(), []
    for node in related:
        if not node.get("number") or not is_bug(node):
            continue
        ref = _ref(node, home)
        if ref in seen or ref == _ref(issue, home):
            continue
        seen.add(ref)
        out.append(f"{ref} {node.get('title', '')} ({(node.get('state') or '').lower()})".replace(" ()", ""))
    return "; ".join(out)


def parent_chain(issue):
    """'#290 Non-specialist editing tools; #12 Phase 2': the parent, then its parent, and so on."""
    home = (issue.get("repository") or {}).get("nameWithOwner")
    out, node = [], issue.get("parent")
    while node:
        out.append(f"{_ref(node, home)} {node.get('title', '')}".strip())
        node = node.get("parent")
    return "; ".join(out)


def epic_of(issue):
    """The nearest parent (or grandparent…) whose issue type is Epic: {title, url}, or None."""
    node = issue.get("parent")
    while node:
        if _same((node.get("issueType") or {}).get("name") or "", "epic"):
            return {"title": node.get("title", ""), "url": node.get("url", "")}
        node = node.get("parent")
    return None


def meta_from(issue):
    """What the spreadsheet rows need beyond the entry: links, Epic and milestone."""
    milestone = issue.get("milestone") or None
    return {
        "number": issue.get("number"),
        "title": issue.get("title", ""),
        "url": issue.get("url", ""),
        "epic": epic_of(issue),
        "milestone": {"title": milestone.get("title", ""), "url": milestone.get("url", "")} if milestone else None,
    }


def entry_from_issue(issue, field_names=DEFAULT_HOURS_FIELDS):
    """A task entry ({hours, description, issues, next, meta}) plus where the hours came from.
    `meta` (links, Epic, milestone) is for the spreadsheet; merging entries drops it."""
    hours, where = hours_from(issue, field_names)
    entry = {
        "hours": hours,
        "description": description_from(issue) or issue.get("title", ""),
        "issues": related_bugs(issue),
        "next": parent_chain(issue) or DEFAULT_NEXT,
        "meta": meta_from(issue),
    }
    return entry, where


def entries_from_github(entries, task_map, field_names, fetch):
    """Replace each billed project's local entry with one built from its GitHub issue.

    entries: {project: entry} from the local exports (they say which issues were worked on).
    fetch(owner, repo, number) -> issue node. Projects task_map leaves out aren't fetched.
    Returns (entries, report, errors):
      report: [(project, source, local_hours, github_hours)], source a field name, 'comments',
              'not an issue (local hours)' or 'same issue as <project>' (dropped, so not billed twice);
      errors: [(project, message)] for issues that couldn't be read.
    """
    out, report, errors, seen = {}, [], [], {}
    for project, local in entries.items():
        if task_for(project, task_map) is None:
            out[project] = local
            continue
        ref = parse_issue_ref(project)
        if ref is None:
            out[project] = local
            report.append((project, "not an issue (local hours)", local["hours"], local["hours"]))
            continue
        key = (ref[0].lower(), ref[1].lower(), ref[2])
        if key in seen:
            # Renamed between exports: the GitHub total is already counted under the first name.
            report.append((project, f"same issue as {seen[key]}", local["hours"], 0))
            continue
        seen[key] = project
        try:
            issue = fetch(*ref)
        except Exception as e:  # network, auth or a missing issue: report all, then stop
            errors.append((project, str(e)))
            continue
        entry, where = entry_from_issue(issue, field_names)
        out[project] = entry
        report.append((project, where, local["hours"], entry["hours"]))
    return out, report, errors


def issue_key(project):
    """'Owner/Repo#12 Title' -> 'owner/repo#12' (the same for every name an issue has had), or None."""
    ref = parse_issue_ref(project)
    return f"{ref[0].lower()}/{ref[1].lower()}#{ref[2]}" if ref else None


def bill_since(entries, billed, task_map):
    """Bill each GitHub issue's increase since the last invoice.

    entries: from entries_from_github (issue entries hold the issue's GitHub total).
    billed: {issue key: total already billed} (invoice_calc.billed_before).
    Returns (entries, totals, rows): entries with hours = total - billed (never below 0);
    totals {issue key: GitHub total} to save with this invoice; rows
    [(project, total, before, this_invoice)] for the printout. Projects that aren't issues,
    or that task_map leaves out, are unchanged.
    """
    out, totals, rows = {}, {}, []
    for project, entry in entries.items():
        key = issue_key(project)
        if key is None or task_for(project, task_map) is None or "meta" not in entry:
            out[project] = entry
            continue
        total = entry["hours"]
        before = float(billed.get(key, 0))
        hours = max(0.0, round(total - before, 4))
        out[project] = {**entry, "hours": hours}
        totals[key] = total
        rows.append((project, total, before, hours))
    return out, totals, rows


def seed_from_export(entries):
    """{issue key: hours} from a merged export: what was billed before Pomodorify kept track."""
    seed = {}
    for project, entry in entries.items():
        key = issue_key(project)
        if key:
            seed[key] = seed.get(key, 0) + float(entry["hours"])
    return seed


# --- network ---

def github_token():
    """GITHUB_TOKEN or GH_TOKEN, else the GitHub CLI's login (`gh auth token`)."""
    for var in ("GITHUB_TOKEN", "GH_TOKEN"):
        if os.environ.get(var):
            return os.environ[var]
    if shutil.which("gh"):
        out = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True)
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    return None


def _post(token, payload):
    request = urllib.request.Request(ENDPOINT, data=json.dumps(payload).encode(), method="POST", headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "pomodorify-invoice"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def fetch_issue(owner, repo, number, token, post=_post):
    """The issue node QUERY asks for. Raises RuntimeError if GitHub reports an error or no issue."""
    result = post(token, {"query": QUERY, "variables": {"owner": owner, "name": repo, "number": number}})
    if result.get("errors"):
        raise RuntimeError("; ".join(e.get("message", "?") for e in result["errors"]))
    issue = (((result.get("data") or {}).get("repository")) or {}).get("issue")
    if not issue:
        raise RuntimeError(f"{owner}/{repo}#{number} not found (or the token can't see it)")
    return issue
