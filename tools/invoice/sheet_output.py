"""The invoice as a spreadsheet: an Invoice tab (one row per billed issue or task) and a
Narrative tab. Pure: sheet_tabs() returns rows of cells; write_xlsx() and write_json() save them.

Invoice tab columns: Date | Deliverable | Task | Milestone | Hours | Rate | Amount.
- Deliverable is the issue's Epic (the nearest parent of type Epic), linked.
- Task is the issue, linked (or a task title that isn't an issue).
- Amount and the totals are formulas, so the sheet stays right if a row is edited.
Links are =HYPERLINK() formulas, which both Google Sheets and Excel understand.
"""

import json

from invoice_calc import bill_hours, format_date, task_for, to_decimal

INVOICE_HEADER = ["Date", "Deliverable", "Task", "Milestone", "Hours", "Rate", "Amount"]
NARRATIVE_HEADER = ["Task", "Work performed", "Issues encountered", "Next steps"]


def _q(text):
    return str(text).replace('"', '""')


def link(text, url):
    """A cell that shows `text` and opens `url` (plain text without a url)."""
    return f'=HYPERLINK("{_q(url)}", "{_q(text)}")' if url else text


def task_cell(project, entry, task_map):
    """The issue, linked, under its task_map name if it has one; else the project's own name."""
    meta = entry.get("meta") or {}
    mapped = task_for(project, task_map) if task_map else None
    if meta.get("url"):
        text = mapped if mapped and mapped != project else f"#{meta['number']} {meta['title']}"
        return link(text, meta["url"])
    return mapped or project


def sheet_tabs(entries, params, invoice_no, invoice_date, period_start, period_end, round_up=False):
    """{tab name: rows}. One row per billed project (issue) in `entries`, in name order.

    entries: {project: entry} with optional entry["meta"] (from github_source.entries_from_github).
    The Date column holds the period end, as the Word template's line items do.
    """
    task_map = params.get("task_map", {})
    rate = float(to_decimal(params["rate"]))
    billed = [(p, e) for p, e in sorted(entries.items(), key=lambda pe: pe[0].lower())
              if task_for(p, task_map) is not None and bill_hours(e["hours"], round_up) > 0]

    header_rows = [
        ["Invoice", str(invoice_no)],
        ["Date", format_date(invoice_date)],
        ["Period", f"{format_date(period_start)} – {format_date(period_end)}"],
        ["Project", params.get("project", "")],
        [],
        INVOICE_HEADER,
    ]
    first = len(header_rows) + 1  # sheet row number of the first line item
    lines = []
    for i, (project, entry) in enumerate(billed):
        row = first + i
        meta = entry.get("meta") or {}
        epic = meta.get("epic") or {}
        milestone = meta.get("milestone") or {}
        lines.append([
            format_date(period_end),
            link(epic.get("title", ""), epic.get("url", "")) if epic else "",
            task_cell(project, entry, task_map),
            link(milestone.get("title", ""), milestone.get("url", "")) if milestone else "",
            float(bill_hours(entry["hours"], round_up)),
            rate,
            f"=E{row}*F{row}",
        ])
    last = first + len(lines) - 1
    total = ["", "", "Total", "", f"=SUM(E{first}:E{last})" if lines else 0, "", f"=SUM(G{first}:G{last})" if lines else 0]

    narrative = [NARRATIVE_HEADER] + [
        [task_cell(project, entry, task_map), entry["description"], entry["issues"] or "None", entry["next"]]
        for project, entry in billed
    ]
    return {"Invoice": header_rows + lines + [total], "Narrative": narrative}


def sheet_total(entries, params, round_up=False):
    """The sheet's total due (Decimal): hours rounded per row, as the Invoice tab bills them."""
    from decimal import Decimal
    from invoice_calc import CENT, ROUND_HALF_UP
    task_map = params.get("task_map", {})
    rate = to_decimal(params["rate"])
    total = Decimal("0.00")
    for project, entry in entries.items():
        if task_for(project, task_map) is None:
            continue
        total += (bill_hours(entry["hours"], round_up) * rate).quantize(CENT, rounding=ROUND_HALF_UP)
    return total


def write_json(tabs, path):
    path.write_text(json.dumps(tabs, indent=2, ensure_ascii=False) + "\n")


def write_xlsx(tabs, path):
    """Save as .xlsx (needs openpyxl, in the venv). Google Sheets opens it as is."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font

    wb = Workbook()
    wb.remove(wb.active)
    for name, rows in tabs.items():
        ws = wb.create_sheet(name)
        for row in rows:
            ws.append(row)
        header_row = INVOICE_HEADER if name == "Invoice" else NARRATIVE_HEADER
        for r in ws.iter_rows():
            values = [c.value for c in r]
            if values[:len(header_row)] == header_row or (name == "Invoice" and values[2:3] == ["Total"]):
                for c in r:
                    c.font = Font(bold=True)
        if name == "Invoice":
            for col, width in zip("ABCDEFG", (12, 32, 44, 20, 8, 10, 12)):
                ws.column_dimensions[col].width = width
            for r in ws.iter_rows(min_row=1):
                for c in r:
                    if c.column_letter in "FG" and c.row > 6:
                        c.number_format = '"$"#,##0.00'
        else:
            for col, width in zip("ABCD", (40, 70, 40, 40)):
                ws.column_dimensions[col].width = width
            for r in ws.iter_rows(min_row=2):
                for c in r:
                    c.alignment = Alignment(wrap_text=True, vertical="top")
    wb.save(str(path))
