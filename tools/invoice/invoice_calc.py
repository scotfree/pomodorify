"""Pure invoice arithmetic: task exports + params -> line items, total, budget ledger.

No docx here, so it's testable with plain Python (tests/test_invoice.py).
Money is Decimal, rounded to cents per line; hours are rounded to 2 decimals
before multiplying, so every printed line multiplies out exactly.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP

CENT = Decimal("0.01")


def to_decimal(value):
    """Decimal from a JSON number without float noise (0.1 -> 0.1, not 0.1000000000000000055)."""
    return Decimal(str(value))


def round2(value):
    return to_decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def bill_hours(value, round_up=False):
    """Hours as billed: to 2 decimals, or with round_up the next whole hour (1.2 -> 1, 0 stays 0)."""
    if round_up:
        return to_decimal(value).to_integral_value(rounding=ROUND_CEILING).quantize(CENT)
    return round2(value)


def month_bounds(day):
    """(first, last) day of the month of the ISO date `day`, as ISO strings."""
    d = date.fromisoformat(day)
    first = d.replace(day=1)
    next_first = (first + timedelta(days=32)).replace(day=1)
    return first.isoformat(), (next_first - timedelta(days=1)).isoformat()


@dataclass
class LineItem:
    task: str
    hours: Decimal
    rate: Decimal
    total: Decimal
    description: str = ""
    issues: str = ""
    next: str = ""


@dataclass
class LedgerRow:
    date: str
    label: str
    amount: Decimal


@dataclass
class Invoice:
    lines: list
    total_due: Decimal
    skipped: dict          # project -> hours, for projects not in task_map
    contract: LedgerRow    # the "Contract Amount" row
    invoices: list         # prior invoices plus this one, oldest first
    remaining: Decimal


TEXT_FIELDS = ("description", "issues", "next")
DEFAULT_NEXT = "continue on this deliverable"


def to_entry(project, value):
    """One export value as {hours, description, issues, next}.

    Hand-edited files hold that dict; the apps' own export holds just the hours,
    which gets the same defaults the hand-edited files started from.
    """
    defaults = {"hours": 0, "description": project, "issues": "", "next": DEFAULT_NEXT}
    if isinstance(value, dict):
        return {**defaults, **value}
    return {**defaults, "hours": value}


def combine(a, b):
    """Two entries for the same project or task: hours summed, distinct non-empty text joined with '; '."""
    out = {"hours": a["hours"] + b["hours"]}
    for field in TEXT_FIELDS:
        parts = []
        for text in (a[field], b[field]):
            for part in text.split("; "):
                if part and part not in parts:
                    parts.append(part)
        out[field] = "; ".join(parts)
    return out


def merge_exports(named_files):
    """Merge several exports into {project: entry}.

    named_files: [(name, {project: hours or entry dict})]. A file whose contents equal
    an earlier file's is skipped: Spotless and the track app share one store, so
    exporting from both in the same browser gives the same data twice.
    Returns (entries, duplicates) where duplicates is [(name, name_of_earlier_copy)].
    """
    entries = {}
    seen = []           # (name, data) of files used so far
    duplicates = []
    for name, data in named_files:
        earlier = next((n for n, d in seen if d == data), None)
        if earlier is not None:
            duplicates.append((name, earlier))
            continue
        seen.append((name, data))
        for project, value in data.items():
            entry = to_entry(project, value)
            entries[project] = combine(entries[project], entry) if project in entries else entry
    return entries, duplicates


def task_for(project, task_map):
    """The task a project is billed under, or None if it's left out.

    No task_map (or an empty one): every project, under its own name.
    A task_map: only the projects it lists, under their mapped names (null also leaves one out).
    """
    if not task_map:
        return project
    return task_map.get(project)


def group_by_task(entries, task_map):
    """Combine project entries per task. Returns (by_task, skipped): skipped is {project: hours}."""
    by_task = {}
    skipped = {}
    for project, entry in entries.items():
        task = task_for(project, task_map)
        if task is None:
            skipped[project] = entry["hours"]
            continue
        by_task[task] = combine(by_task[task], entry) if task in by_task else entry
    return by_task, skipped


def build_invoice(entries, params, invoice_label, invoice_date, round_up=False):
    rate = to_decimal(params["rate"])
    by_task, skipped = group_by_task(entries, params.get("task_map", {}))

    lines = []
    for task in sorted(by_task, key=str.lower):
        entry = by_task[task]
        h = bill_hours(entry["hours"], round_up)
        if h <= 0:
            continue
        total = (h * rate).quantize(CENT, rounding=ROUND_HALF_UP)
        lines.append(LineItem(task, h, rate, total, entry["description"], entry["issues"], entry["next"]))
    total_due = sum((line.total for line in lines), Decimal("0.00"))

    contract_params = params["contract"]
    contract = LedgerRow(contract_params["date"], "Contract Amount", round2(contract_params["amount"]))
    # A prior entry with this invoice's label is an earlier run of the same invoice:
    # it's replaced in place, matching record_invoice.
    this = LedgerRow(invoice_date, invoice_label, total_due)
    invoices = [this if p["label"] == invoice_label else LedgerRow(p["date"], p["label"], round2(p["amount"]))
                for p in params.get("prior_invoices", [])]
    if not any(row.label == invoice_label for row in invoices):
        invoices.append(this)
    remaining = contract.amount - sum((row.amount for row in invoices), Decimal("0.00"))

    return Invoice(lines, total_due, skipped, contract, invoices, remaining)


def default_due_date(invoice_date, due_days):
    """ISO date string `due_days` after the ISO invoice date."""
    return (date.fromisoformat(invoice_date) + timedelta(days=due_days)).isoformat()


def format_date(iso):
    """'2026-12-05' -> '12/05/2026'."""
    d = date.fromisoformat(iso)
    return f"{d.month:02d}/{d.day:02d}/{d.year}"


def format_money(amount):
    sign = "-" if amount < 0 else ""
    return f"{sign}${abs(amount):,.2f}"


def template_context(invoice, params, invoice_no, invoice_date, period_start, period_end, due):
    """Everything the template can use, as display strings. See README for the token list.

    `params` is passed whole too, so a template can use any extra field ({{ params.x }}).
    """
    return {
        "invoice_no": str(invoice_no),
        "date": format_date(invoice_date),
        "due": format_date(due),
        "period": f"{format_date(period_start)} – {format_date(period_end)}",
        "period_start": format_date(period_start),
        "period_end": format_date(period_end),
        "project": params["project"],
        "company": params["company"],
        "lines": [
            {"task": l.task, "hours": f"{l.hours:.2f}", "rate": format_money(l.rate), "total": format_money(l.total),
             "description": l.description, "issues": l.issues, "next": l.next}
            for l in invoice.lines
        ],
        # The issues section lists only tasks with issues, or one "None" row.
        "issue_lines": [{"task": l.task, "issues": l.issues} for l in invoice.lines if l.issues]
                       or [{"task": "", "issues": "None"}],
        "total_hours": f"{sum(l.hours for l in invoice.lines):.2f}",
        "total_due": format_money(invoice.total_due),
        "contract": {"date": format_date(invoice.contract.date), "amount": format_money(invoice.contract.amount)},
        "invoices": [
            {"date": format_date(r.date), "label": r.label, "amount": format_money(r.amount)}
            for r in invoice.invoices
        ],
        "remaining": format_money(invoice.remaining),
        "params": params,
    }


def billed_before(params, invoice_label):
    """{issue key: GitHub hours already billed} as of the invoice before this one.

    Starts from params["billed_hours"] (a seed, see --seed-billed), then the github_hours of the
    invoice that comes before `invoice_label` in prior_invoices: the one just before it if this
    invoice was recorded already (a re-run), else the last one.
    """
    snapshot = dict(params.get("billed_hours", {}))
    prior = params.get("prior_invoices", [])
    labels = [p.get("label") for p in prior]
    earlier = prior[:labels.index(invoice_label)] if invoice_label in labels else prior
    for p in reversed(earlier):
        if p.get("github_hours"):
            snapshot.update(p["github_hours"])
            break
    return snapshot


def record_invoice(params, invoice_label, invoice_date, amount, github_hours=None):
    """Return params with this invoice in prior_invoices: appended, or replacing an earlier
    entry with the same label (re-running a corrected invoice) in its place.

    github_hours ({issue key: total}) is saved with it, on top of what was billed before, so
    the next invoice bills only the increase."""
    entry = {"date": invoice_date, "label": invoice_label, "amount": float(amount)}
    if github_hours is not None:
        entry["github_hours"] = {**billed_before(params, invoice_label), **github_hours}
    prior = params.get("prior_invoices", [])
    if any(p["label"] == invoice_label for p in prior):
        prior = [entry if p["label"] == invoice_label else p for p in prior]
    else:
        prior = prior + [entry]
    return {**params, "prior_invoices": prior}
