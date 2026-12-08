# Invoice filler

Fills a .docx invoice template from one or more Pomodorify task files. Not part of the site;
nothing here is deployed.

## Files

- `fill_invoice.py`: the CLI (needs docxtpl, in the venv).
- `invoice_calc.py`: the arithmetic (merging exports, line items, totals, budget ledger) and the template
  context. Plain Python, so `tests/test_invoice.py` runs without the venv.
- `params.example.json`: the shape of the reusable params file, with dummy values.
- `prep_ncrp_template.py`: turns the NCRP Word template into the tokenized one (see its docstring for the
  hand edits made since).
- `dump_docx.py`: prints a .docx's paragraphs and table cells, to check a template or an invoice.
- `local/` (gitignored; the repo is public): templates, `params.json`, hours exports, filled invoices.

## Setup

```bash
cd tools/invoice
python3 -m venv .venv && .venv/bin/pip install docxtpl
mkdir -p local && cp params.example.json local/params.json   # then edit it
```

## Task files

JSON keyed by project name. Each value is either the hours (what the apps' EXPORT writes today) or a
hand-edited dict:

```json
"Salmon-Creek-Systems/internal#296 Refreshed core inventory": {
  "hours": 1.0,
  "description": "Refreshed the core inventory layers",
  "issues": "",
  "next": "continue on this deliverable"
}
```

A bare number, or a missing field, gets `description` = the project name, `issues` = empty and
`next` = "continue on this deliverable". When entries combine (the same project in several files, or several
projects mapped to one task), hours are summed and the distinct non-empty texts are joined with "; ".

## Run

Export hours from Spotless or the track app (Current tasks → EXPORT → JSON) on each machine, then:

```bash
tools/invoice/.venv/bin/python tools/invoice/fill_invoice.py \
  --template tools/invoice/local/ncrp-template.docx \
  --invoice-no 2 --period-start 2026-11-01 --period-end 2026-11-30 --record \
  ~/Downloads/pomodorify-hours.json ~/Downloads/pomodorify-hours-laptop.json
```

- Hours from all the files are summed per project. A file with exactly the same contents as an earlier one is
  skipped with a warning (Spotless and the track app share one store, so exporting from both in the same
  browser gives the same data twice).
- `--date` defaults to today, `--due` to date + `due_days`, `--out` to `local/invoice-<no>.docx`.
- `--record` writes this invoice into `prior_invoices` in the params file, so the next invoice's ledger includes
  it. Re-running an invoice number replaces that entry instead of adding a second one.

## Params

- `company`: your details for the header.
- `project`, `rate`, `due_days`.
- `contract`: `{date, amount}`, the top row of the budget ledger.
- `prior_invoices`: `[{date, label, amount}]`, oldest first.
- `task_map` (optional): Pomodorify project name (as in the export) → task name on the invoice. Projects that
  map to the same task are summed. **With a map, only the projects it lists are billed**; without one (or with
  `{}`), every project in the exports is billed under its own name. `null` also leaves a project out. The
  "Projects:" list the script prints shows where each one went.

## Templates

A template is a .docx with [docxtpl](https://docxtpl.readthedocs.io) (Jinja) tokens. Type them in Word as plain
text: not inside content controls, which keep their grey placeholder look. A misspelled token stops the run
with an error, rather than rendering blank.

A table row repeats with three rows: one holding only `{%tr for l in lines %}`, the row to repeat, and one
holding only `{%tr endfor %}`. The two tag rows don't appear in the output.

Tokens (all display strings, already formatted):

| Token | Example |
|---|---|
| `{{ invoice_no }}`, `{{ date }}`, `{{ due }}` | `2`, `12/07/2026`, `01/06/2027` |
| `{{ period }}` (or `period_start`, `period_end`) | `11/01/2026 – 11/30/2026` |
| `{{ project }}` | from params |
| `{{ company.name }}`, `.contact`, `.street`, `.city`, `.tax_id` | from params |
| `lines`: `{{ l.task }}`, `{{ l.hours }}`, `{{ l.rate }}`, `{{ l.total }}`, `{{ l.description }}`, `{{ l.issues }}`, `{{ l.next }}` | one per task |
| `issue_lines`: `{{ l.task }}`, `{{ l.issues }}` | only tasks with issues; one "None" row if there are none |
| `{{ total_hours }}`, `{{ total_due }}` | `19.35`, `$1,935.00` |
| `{{ contract.date }}`, `{{ contract.amount }}` | ledger top row |
| `invoices`: `{{ i.date }}`, `{{ i.label }}`, `{{ i.amount }}` | prior invoices plus this one |
| `{{ remaining }}` | contract minus all invoices |
| `{{ params.anything }}` | any extra field you add to params |

`local/ncrp-template.docx` is the NCRP service invoice / progress report (the Word original) with its content
controls removed and these tokens in place. The progress report's three sections hold each task's
`description`, its `issues` (from `issue_lines`) and its `next`.
