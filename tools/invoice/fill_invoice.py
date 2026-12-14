"""Fill an invoice from one or more Pomodorify hours exports: a docxtpl Word template, or a
spreadsheet (--format xlsx or json).

    tools/invoice/.venv/bin/python tools/invoice/fill_invoice.py \
        --template tools/invoice/local/ncrp-template.docx \
        --invoice-no 4 [--period-start 2026-11-01 --period-end 2026-11-30] [--round-up] [--record] \
        hours-laptop.json hours-desktop.json

The period defaults to the month of --date (today).

The template is a .docx with Jinja tokens ({{ total_due }}, {%tr for l in lines %} rows…);
the tokens it can use are listed in README.md. Hours from all files are summed per project;
a file identical to an earlier one is skipped with a warning.

With --github, the files only say which issues were worked on: hours, description, issues
and next come from the GitHub issues themselves (see github_source.py). Needs GITHUB_TOKEN,
GH_TOKEN or a `gh auth login`, with read access to the repos and projects.
"""

import argparse
import json
import sys
from datetime import date
from pathlib import Path

from invoice_calc import (billed_before, build_invoice, default_due_date, format_money, merge_exports, month_bounds, record_invoice,
                          task_for, template_context)
from github_source import (DEFAULT_HOURS_FIELDS, bill_since, entries_from_github, fetch_issue, github_token,
                           seed_from_export)
from sheet_output import sheet_tabs, sheet_total, write_json, write_xlsx

HERE = Path(__file__).resolve().parent


def render(template_path, context, out_path):
    import jinja2
    from docxtpl import DocxTemplate  # only the Word output needs docxtpl
    # Strict: a misspelled token stops the run instead of rendering blank.
    # Autoescape: a task name with & or < must not break the document XML.
    env = jinja2.Environment(undefined=jinja2.StrictUndefined, autoescape=True)
    doc = DocxTemplate(str(template_path))
    doc.render(context, jinja_env=env)
    doc.save(str(out_path))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("hours", type=Path, nargs="+", help="task exports: {project: hours} or {project: {hours, description, issues, next}}; merged")
    ap.add_argument("--template", type=Path, help="docxtpl .docx template (for --format docx)")
    ap.add_argument("--format", choices=["docx", "xlsx", "json"], default="docx",
                    help="docx: fill the template; xlsx: a spreadsheet with Invoice and Narrative tabs "
                         "(Google Sheets opens it); json: the same tabs as JSON")
    ap.add_argument("--params", type=Path, default=HERE / "local" / "params.json")
    ap.add_argument("--invoice-no", help="required, except with --seed-billed")
    ap.add_argument("--date", default=date.today().isoformat(), help="invoice date, YYYY-MM-DD (default today)")
    ap.add_argument("--period-start", help="YYYY-MM-DD (default: first day of the --date month)")
    ap.add_argument("--period-end", help="YYYY-MM-DD (default: last day of the --date month)")
    ap.add_argument("--round-up", action="store_true",
                    help="bill each line in whole hours, rounded up (also params round_up: true)")
    ap.add_argument("--due", help="YYYY-MM-DD (default: date + params due_days)")
    ap.add_argument("--out", type=Path, help="default local/invoice-<no>.<format>")
    ap.add_argument("--record", action="store_true", help="put this invoice in prior_invoices in the params file")
    ap.add_argument("--github", action="store_true",
                    help="take hours and the narrative fields from the GitHub issues; the files only list which issues")
    ap.add_argument("--seed-billed", action="store_true",
                    help="one time: record the hours in the files as already billed (params billed_hours), then stop")
    args = ap.parse_args(argv)
    if not args.seed_billed and not args.invoice_no:
        ap.error("--invoice-no is required")
    if args.format == "docx" and not args.template and not args.seed_billed:
        ap.error("--template is needed for --format docx")
    month_start, month_end = month_bounds(args.date)
    period_start = args.period_start or month_start
    period_end = args.period_end or month_end

    params = json.loads(args.params.read_text())
    entries, duplicates = merge_exports([(str(p), json.loads(p.read_text())) for p in args.hours])
    for name, earlier in duplicates:
        print(f"warning: skipped {name}: same contents as {earlier}", file=sys.stderr)

    if args.seed_billed:
        seed = seed_from_export(entries)
        args.params.write_text(json.dumps({**params, "billed_hours": seed}, indent=2) + "\n")
        print(f"Recorded as already billed, in {args.params} (billed_hours):")
        for key, hours in sorted(seed.items()):
            print(f"  {hours:>7.2f} h  {key}")
        return

    task_map = params.get("task_map", {})
    label = f"Invoice {args.invoice_no}"
    github_totals = None
    if args.github:
        token = github_token()
        if not token:
            sys.exit("--github needs a token: set GITHUB_TOKEN (or GH_TOKEN), or run `gh auth login`.")
        fields = params.get("hours_fields", DEFAULT_HOURS_FIELDS)
        entries, report, errors = entries_from_github(
            entries, task_map, fields, lambda owner, repo, number: fetch_issue(owner, repo, number, token))
        if errors:
            for project, message in errors:
                print(f"error: {project}: {message}", file=sys.stderr)
            sys.exit("Couldn't read every issue from GitHub, so no invoice was written.")
        print("From GitHub (local → GitHub hours):")
        for project, source, local_hours, github_hours in sorted(report, key=lambda r: r[0].lower()):
            print(f"  {local_hours:>7.2f} → {github_hours:>7.2f} h  {project}  [{source}]")

        before = billed_before(params, label)
        if not before:
            print("warning: no earlier invoice saved per-issue hours, so each issue's whole GitHub total is billed. "
                  "Use --seed-billed with the export the last invoice was made from to set a starting point.",
                  file=sys.stderr)
        entries, github_totals, rows = bill_since(entries, before, task_map)
        print("Since the last invoice (GitHub total − already billed = this invoice):")
        for project, total, already, hours in sorted(rows, key=lambda r: r[0].lower()):
            print(f"  {total:>7.2f} − {already:>7.2f} = {hours:>7.2f} h  {project}")

    round_up = args.round_up or bool(params.get("round_up"))
    due = args.due or default_due_date(args.date, params.get("due_days", 30))
    out = args.out or HERE / "local" / f"invoice-{args.invoice_no}.{args.format}"

    invoice = build_invoice(entries, params, label, args.date, round_up)
    if not invoice.lines:
        sys.exit("No billable hours: the hours files are empty, or task_map matches none of their projects.")

    out.parent.mkdir(parents=True, exist_ok=True)
    if args.format == "docx":
        import jinja2
        context = template_context(invoice, params, args.invoice_no, args.date, period_start, period_end, due)
        try:
            render(args.template, context, out)
        except jinja2.TemplateError as e:
            sys.exit(f"Template error in {args.template}: {e}")
        total_due = invoice.total_due
    else:
        tabs = sheet_tabs(entries, params, args.invoice_no, args.date, period_start, period_end, round_up)
        (write_xlsx if args.format == "xlsx" else write_json)(tabs, out)
        # One row per issue, each rounded on its own, so this can differ from the per-task lines below.
        total_due = sheet_total(entries, params, round_up)

    print("Projects:")
    for project in sorted(entries, key=str.lower):
        task = task_for(project, task_map)
        where = "excluded (not in task_map)" if task is None else ("" if task == project else f"→ {task}")
        print(f"  {entries[project]['hours']:>7.2f} h  {project}  {where}".rstrip())
    if args.format == "docx":
        print("Invoice lines:")
        for line in invoice.lines:
            print(f"  {line.hours:>7.2f} h  {line.task}  {format_money(line.total)}")
    print(f"Period {period_start} to {period_end}{', hours rounded up' if round_up else ''}")
    print(f"Total due {format_money(total_due)}" + (f", remaining budget {format_money(invoice.remaining)}" if args.format == "docx" else ""))
    print(f"Wrote {out}")

    if args.record:
        updated = record_invoice(params, label, args.date, total_due, github_totals)
        args.params.write_text(json.dumps(updated, indent=2) + "\n")
        print(f"Recorded {label} in {args.params}")


if __name__ == "__main__":
    main()
