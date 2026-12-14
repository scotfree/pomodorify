# Invoice filler

Fills a .docx invoice template from one or more Pomodorify task files. Not part of the site;
nothing here is deployed.

## Files

- `fill_invoice.py`: the CLI (needs docxtpl, in the venv).
- `github_source.py`: with `--github`, builds the task entries from the GitHub issues (below).
- `sheet_output.py`: the spreadsheet output (`--format xlsx` or `json`), below.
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
python3 -m venv .venv && .venv/bin/pip install docxtpl openpyxl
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
- `--date` defaults to today, `--due` to date + `due_days`, `--out` to `local/invoice-<no>.<format>`.
- `--period-start` / `--period-end` default to the first and last day of the `--date` month.
- `--round-up` (or `"round_up": true` in params) bills each line in whole hours, rounded up: 1.2 h is billed as 2.
- `--record` writes this invoice into `prior_invoices` in the params file, so the next invoice's ledger includes
  it. Re-running an invoice number replaces that entry instead of adding a second one.

## Spreadsheet output (`--format xlsx` / `json`)

Instead of filling a Word template, write the invoice as a spreadsheet with two tabs (`sheet_output.py`):

- **Invoice**: invoice number, date, period and project at the top, then one row per billed issue (or task
  title): Date (the period end) | Deliverable | Task | Milestone | Hours | Rate | Amount, and a Total row.
  Deliverable is the issue's Epic (its nearest parent of type Epic) and Milestone the issue's milestone, both
  linked; Task links to the issue (under its `task_map` name, if it has one). Amount and the totals are
  formulas. Deliverable and Milestone need `--github`.
- **Narrative**: Task | Work performed | Issues encountered | Next steps, from the same fields as the Word
  template's progress report.

`xlsx` opens in Google Sheets as is (upload it to Drive, or File → Import). `json` is the same rows, for
creating a native Google Sheet with another tool. Rows are per issue, each rounded on its own, so with
`--round-up` the total can be a little higher than the Word invoice's per-task lines; `--record` saves the
sheet's total.

## Hours and narrative from GitHub (`--github`)

The apps log hours onto the GitHub issue itself, so with `--github` the hours files only say *which*
issues were worked on (their keys are the apps' issue labels, `owner/repo#123 Title`). Each billed issue is
then read from GitHub (`github_source.py`):

| Field | From the issue |
|---|---|
| `hours` | The hours field the apps write to: for each name in `hours_fields`, an org issue field, then a Projects v2 number field. With neither, the sum of the apps' "⏱ … hours worked (Pomodorify" comments. |
| `description` | The first paragraph of the issue's text (headings skipped), then its comments, leaving out the apps' hours comments. |
| `issues` | Related bugs: sub-issues, and issues that link to it, whose type is Bug or that have a "bug" label. Empty if none. |
| `next` | The parent issue, then its parent, and so on up. "continue on this deliverable" if it has none. |

- Projects that aren't issues (typed task titles) keep their values from the hours files.
- Projects `task_map` leaves out aren't looked up.
- An issue listed under two names (renamed between exports) is billed once.
- Before the usual output it prints each project's local and GitHub hours side by side, with where the
  GitHub hours came from.
- If any issue can't be read, it stops without writing an invoice.
- **Only hours since the last invoice are billed.** GitHub keeps one running total per issue, with no dates,
  so each invoice bills the increase: the issue's total now minus the total saved with the previous invoice.
  `--record` saves each issue's total with the invoice (`github_hours` in its `prior_invoices` entry, keyed
  `owner/repo#N`, so renames don't matter). The true total is saved, not the rounded-up hours, so rounding never
  compounds. Re-running an invoice that was already recorded measures from the invoice before it, so a
  corrected re-run gives the same hours.
- **Starting point, once:** if no invoice has saved totals yet, every issue's whole total would be billed (it
  warns). Record what the last invoice billed with the export it was made from:

  ```bash
  tools/invoice/.venv/bin/python tools/invoice/fill_invoice.py --params tools/invoice/local/params-scvfd.json \
    --seed-billed ~/Downloads/pomodorify-hours-november.json
  ```

  That writes `billed_hours` ({issue: hours}) into the params file and stops.
- Projects that aren't issues still bill their hours from the files as they are.
- Token: `GITHUB_TOKEN` or `GH_TOKEN`, else the GitHub CLI's login (`gh auth token`). It needs read access to
  the repos and the projects (classic token: `repo`, `read:project`, `read:org`; for the CLI,
  `gh auth refresh -s read:project,read:org`).

```bash
tools/invoice/.venv/bin/python tools/invoice/fill_invoice.py --github \
  --template tools/invoice/local/ncrp-template.docx --params tools/invoice/local/params-scvfd.json \
  --invoice-no 2 --period-start 2026-11-01 --period-end 2026-11-30 \
  ~/Downloads/pomodorify-hours.json
```

## Params

- `company`: your details for the header.
- `project`, `rate`, `due_days`.
- `contract`: `{date, amount}`, the top row of the budget ledger.
- `prior_invoices`: `[{date, label, amount}]`, oldest first. With `--github --record`, an entry also gets
  `github_hours`: each issue's GitHub total when it was made.
- `billed_hours` (optional): `{"owner/repo#N": hours}` already billed before any invoice saved totals; written
  by `--seed-billed`.
- `hours_fields` (optional, `--github` only): the hours field names to look for, in order. Default
  `["Worked Hours", "Time Actual[hours]"]`, the apps' default.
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
