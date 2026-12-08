# Handoff: pomodorify-20261207-1722-invoice-tool

- Repo / branch / HEAD: pomodorify / `main` / the wrapup commit on top of `fee2a09`. Pushed; deploy run succeeded.
  Untracked: `.DS_Store` files only (no ignore rule yet; question 1 below).
- Session: 2026-12-05 to 12-07, an invoice filler for the NCRP service invoice / progress report.

## Where things stand
- `tools/invoice/fill_invoice.py` renders a docxtpl .docx template from task JSON files plus a params file.
  Usage, token list and params shape: `tools/invoice/README.md`. Arithmetic in `invoice_calc.py` (pure).
- Tests: `tools/invoice/.venv/bin/python tests/test_invoice.py` (27 pass; with system python3 the 2 render tests skip). Not in CI (#31).
- Local-only (gitignored, public repo), in `tools/invoice/local/`:
  - `ncrp-template.docx`: the tokenized NCRP Word template, with the SCS grasshopper logo, a single DATE
    (`{{ period_end }}`) in line items, and description / issues / next tokens in the narrative.
    Backups: `ncrp-template.before-*.docx`. Rebuild base: `prep_ncrp_template.py` (its docstring lists the later hand edits).
  - `params-scvfd.json`, `params-grange.json`: one per project, real details, `task_map` filled in by Scot.
    `params-ncrp.json` (multi-project list) is unused and can be deleted. `params.json` is the dummy example.
- Task data: Scot hand-edits `~/Downloads/pomodorify-hours.json` in the `{project: {hours, description, issues, next}}`
  form (converted this session; original in `pomodorify-hours.json.bak`).
- Verified: a real SCVFD invoice from that file (2 lines, $450) rendered correctly.

## Next step
None in flight. When Scot is ready to send an invoice: fill `prior_invoices` / `--invoice-no` correctly, run per project
with `--out`, open the .docx in Word to check (Calibri isn't installed here, so Quick Look renders lie about wrapping),
then re-run with `--record`.

## Open questions for Scot
1. **.DS_Store**: add to `.gitignore`? (asked several times, unanswered)
2. **Stale branch**: delete `claude/storymode` locally and on origin? Story Mode now lives in `~/projects/games/storynode`.
3. **Parent/epic hours rollup**: deferred ("not sure how granular"). Options were read-time sum via `subIssues`,
   write-time propagation (advised against), or a Projects view grouped by parent.

## Decisions this session
- docxtpl tokens in the template (not anchors on header text), so other templates need no code.
- One params file per project. A multi-project invoice was proposed, then dropped: unknown whether the client wants them merged.
- `task_map`: if present, only listed projects are billed; if absent, everything. (Scot's rule; Claude's earlier defaults surprised him twice.)
- Task files are hand-edited for now; don't change the apps' export: the data source will change a lot.
- Two-file split (`invoice_calc.py` pure / `fill_invoice.py` docx) so tests run without the venv.
- Issues section lists only tasks with issues, else one "None" row; work-performed shows the description only (hours are in the line items).
- Work committed straight to `main` (Scot: fine for adding a script that changes nothing else).

## Issues filed / relevant
- #31 Run the invoice tests (tests/test_invoice.py) in CI
- #32 Invoice tool: hours aren't tied to the billing period

## Gotchas
- Export files are running totals since the last Clear: summing two exports from one browser double-counts (only identical files are skipped).
- `#290 Non-specialist editing tools` had no GitHub hours because nothing was logged to it in the app; the JSON entry was hand-added.
  Project #6 has `Worked Hours` (org issue field), not `Time Actual` (old project #4): expected.
- Word content controls hide placeholder text from python-docx; some are data-bound to document properties.
- Session started on a detached HEAD at `origin/claude/storymode`, not `main`.

## Verify state on pickup
```bash
git -C ~/projects/pomodorify log --oneline -3 && git -C ~/projects/pomodorify status -sb | head -1
ls ~/projects/pomodorify/tools/invoice/local/
~/projects/pomodorify/tools/invoice/.venv/bin/python ~/projects/pomodorify/tests/test_invoice.py 2>&1 | tail -1
gh issue view 31 -R scotfree/pomodorify --json state -q .state
```
