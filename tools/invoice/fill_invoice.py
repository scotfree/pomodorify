"""Fill a docxtpl invoice template from one or more Pomodorify hours exports.

    tools/invoice/.venv/bin/python tools/invoice/fill_invoice.py \
        --template tools/invoice/local/ncrp-template.docx \
        --invoice-no 4 --period-start 2026-11-01 --period-end 2026-11-30 [--record] \
        hours-laptop.json hours-desktop.json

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

import jinja2
from docxtpl import DocxTemplate

from invoice_calc import build_invoice, default_due_date, format_money, merge_exports, record_invoice, task_for, template_context
from github_source import DEFAULT_HOURS_FIELDS, entries_from_github, fetch_issue, github_token

HERE = Path(__file__).resolve().parent


def render(template_path, context, out_path):
    # Strict: a misspelled token stops the run instead of rendering blank.
    # Autoescape: a task name with & or < must not break the document XML.
    env = jinja2.Environment(undefined=jinja2.StrictUndefined, autoescape=True)
    doc = DocxTemplate(str(template_path))
    doc.render(context, jinja_env=env)
    doc.save(str(out_path))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("hours", type=Path, nargs="+", help="task exports: {project: hours} or {project: {hours, description, issues, next}}; merged")
    ap.add_argument("--template", type=Path, required=True, help="docxtpl .docx template")
    ap.add_argument("--params", type=Path, default=HERE / "local" / "params.json")
    ap.add_argument("--invoice-no", required=True)
    ap.add_argument("--date", default=date.today().isoformat(), help="invoice date, YYYY-MM-DD (default today)")
    ap.add_argument("--period-start", required=True, help="YYYY-MM-DD")
    ap.add_argument("--period-end", required=True, help="YYYY-MM-DD")
    ap.add_argument("--due", help="YYYY-MM-DD (default: date + params due_days)")
    ap.add_argument("--out", type=Path, help="default local/invoice-<no>.docx")
    ap.add_argument("--record", action="store_true", help="put this invoice in prior_invoices in the params file")
    ap.add_argument("--github", action="store_true",
                    help="take hours and the narrative fields from the GitHub issues; the files only list which issues")
    args = ap.parse_args(argv)

    params = json.loads(args.params.read_text())
    entries, duplicates = merge_exports([(str(p), json.loads(p.read_text())) for p in args.hours])
    for name, earlier in duplicates:
        print(f"warning: skipped {name}: same contents as {earlier}", file=sys.stderr)

    task_map = params.get("task_map", {})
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

    label = f"Invoice {args.invoice_no}"
    due = args.due or default_due_date(args.date, params.get("due_days", 30))
    out = args.out or HERE / "local" / f"invoice-{args.invoice_no}.docx"

    invoice = build_invoice(entries, params, label, args.date)
    if not invoice.lines:
        sys.exit("No billable hours: the hours files are empty, or task_map matches none of their projects.")

    context = template_context(invoice, params, args.invoice_no, args.date, args.period_start, args.period_end, due)
    out.parent.mkdir(parents=True, exist_ok=True)
    try:
        render(args.template, context, out)
    except jinja2.TemplateError as e:
        sys.exit(f"Template error in {args.template}: {e}")

    print("Projects:")
    for project in sorted(entries, key=str.lower):
        task = task_for(project, task_map)
        where = "excluded (not in task_map)" if task is None else ("" if task == project else f"→ {task}")
        print(f"  {entries[project]['hours']:>7.2f} h  {project}  {where}".rstrip())
    print("Invoice lines:")
    for line in invoice.lines:
        print(f"  {line.hours:>7.2f} h  {line.task}  {format_money(line.total)}")
    print(f"Total due {format_money(invoice.total_due)}, remaining budget {format_money(invoice.remaining)}")
    print(f"Wrote {out}")

    if args.record:
        updated = record_invoice(params, label, args.date, invoice.total_due)
        args.params.write_text(json.dumps(updated, indent=2) + "\n")
        print(f"Recorded {label} in {args.params}")


if __name__ == "__main__":
    main()
