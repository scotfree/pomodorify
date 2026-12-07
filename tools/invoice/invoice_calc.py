"""Pure invoice arithmetic: hours JSON + params -> line items, total, budget ledger.

No docx here, so it's testable with plain Python (tests/test_invoice.py).
Money is Decimal, rounded to cents per line; hours are rounded to 2 decimals
before multiplying, so every printed line multiplies out exactly.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

CENT = Decimal("0.01")


def to_decimal(value):
    """Decimal from a JSON number without float noise (0.1 -> 0.1, not 0.1000000000000000055)."""
    return Decimal(str(value))


def round2(value):
    return to_decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


@dataclass
class LineItem:
    task: str
    hours: Decimal
    rate: Decimal
    total: Decimal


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


def merge_hours(named_files):
    """Sum hours per project across several exports.

    named_files: [(name, {project: hours})]. A file whose contents equal an earlier
    file's is skipped: Spotless and the track app share one store, so exporting
    from both in the same browser gives the same data twice.
    Returns (totals, duplicates) where duplicates is [(name, name_of_earlier_copy)].
    """
    totals = {}
    seen = []           # (name, data) of files used so far
    duplicates = []
    for name, data in named_files:
        earlier = next((n for n, d in seen if d == data), None)
        if earlier is not None:
            duplicates.append((name, earlier))
            continue
        seen.append((name, data))
        for project, h in data.items():
            totals[project] = totals.get(project, 0) + h
    return totals, duplicates


def task_for(project, task_map):
    """The task a project is billed under, or None if it's left out.

    No task_map (or an empty one): every project, under its own name.
    A task_map: only the projects it lists, under their mapped names (null also leaves one out).
    """
    if not task_map:
        return project
    return task_map.get(project)


def group_hours(hours, task_map):
    """Sum hours per task. Returns (by_task, skipped) where skipped holds excluded projects."""
    by_task = {}
    skipped = {}
    for project, h in hours.items():
        task = task_for(project, task_map)
        if task is None:
            skipped[project] = h
            continue
        by_task[task] = by_task.get(task, 0) + h
    return by_task, skipped


def build_invoice(hours, params, invoice_label, invoice_date):
    rate = to_decimal(params["rate"])
    by_task, skipped = group_hours(hours, params.get("task_map", {}))

    lines = []
    for task in sorted(by_task, key=str.lower):
        h = round2(by_task[task])
        if h <= 0:
            continue
        lines.append(LineItem(task, h, rate, (h * rate).quantize(CENT, rounding=ROUND_HALF_UP)))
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
            {"task": l.task, "hours": f"{l.hours:.2f}", "rate": format_money(l.rate), "total": format_money(l.total)}
            for l in invoice.lines
        ],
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


def record_invoice(params, invoice_label, invoice_date, amount):
    """Return params with this invoice in prior_invoices: appended, or replacing an earlier
    entry with the same label (re-running a corrected invoice) in its place."""
    entry = {"date": invoice_date, "label": invoice_label, "amount": float(amount)}
    prior = params.get("prior_invoices", [])
    if any(p["label"] == invoice_label for p in prior):
        prior = [entry if p["label"] == invoice_label else p for p in prior]
    else:
        prior = prior + [entry]
    return {**params, "prior_invoices": prior}
