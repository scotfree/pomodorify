"""Tests for tools/invoice/invoice_calc.py (plain Python, no python-docx needed).

    python3 tests/test_invoice.py                         # pure tests (render tests skip)
    tools/invoice/.venv/bin/python tests/test_invoice.py  # all
"""

import sys
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools" / "invoice"))

from sheet_output import link, sheet_tabs, sheet_total
from github_source import (bill_since, issue_key, seed_from_export, epic_of, entries_from_github, entry_from_issue, first_paragraph, hours_from, parent_chain,
                           parse_issue_ref, related_bugs, description_from)
from invoice_calc import (DEFAULT_NEXT, billed_before, bill_hours, month_bounds, build_invoice, combine, default_due_date, format_date, format_money,
                          group_by_task, merge_exports, record_invoice, template_context, to_entry)

PARAMS = {
    "rate": 100,
    "contract": {"date": "2026-01-15", "amount": 10000},
    "prior_invoices": [{"date": "2026-10-01", "label": "Invoice 1", "amount": 1500.0}],
    "task_map": {"repo-a": "Task 1", "repo-b": "Task 1", "repo-c": "Task 2", "other-client": None},
}


def E(data):
    """{project: hours or dict} -> {project: entry}, as merge_exports gives for one file."""
    return {project: to_entry(project, value) for project, value in data.items()}


def hours_of(by_task):
    return {task: entry["hours"] for task, entry in by_task.items()}


class Entries(unittest.TestCase):
    def test_bare_number_gets_defaults(self):
        self.assertEqual(to_entry("repo-a", 1.5),
                         {"hours": 1.5, "description": "repo-a", "issues": "", "next": DEFAULT_NEXT})

    def test_dict_keeps_its_text_and_fills_missing_fields(self):
        self.assertEqual(to_entry("repo-a", {"hours": 2, "issues": "blocked on data"}),
                         {"hours": 2, "description": "repo-a", "issues": "blocked on data", "next": DEFAULT_NEXT})

    def test_combine_sums_hours_and_joins_distinct_text(self):
        a = {"hours": 1, "description": "maps", "issues": "", "next": DEFAULT_NEXT}
        b = {"hours": 2, "description": "outreach", "issues": "late data", "next": DEFAULT_NEXT}
        self.assertEqual(combine(combine(a, b), a),
                         {"hours": 4, "description": "maps; outreach", "issues": "late data", "next": DEFAULT_NEXT})


class GroupByTask(unittest.TestCase):
    def test_projects_sharing_a_task_are_combined(self):
        by_task, _ = group_by_task(E({"repo-a": 1.5, "repo-b": 2.25}), PARAMS["task_map"])
        self.assertEqual(hours_of(by_task), {"Task 1": 3.75})
        self.assertEqual(by_task["Task 1"]["description"], "repo-a; repo-b")

    def test_with_a_map_unmapped_projects_are_excluded(self):
        by_task, skipped = group_by_task(E({"repo-c": 1, "mystery": 3}), PARAMS["task_map"])
        self.assertEqual(hours_of(by_task), {"Task 2": 1})
        self.assertEqual(skipped, {"mystery": 3})

    def test_null_mapped_projects_are_excluded(self):
        by_task, skipped = group_by_task(E({"repo-c": 1, "other-client": 2}), PARAMS["task_map"])
        self.assertEqual(hours_of(by_task), {"Task 2": 1})
        self.assertEqual(skipped, {"other-client": 2})

    def test_no_task_map_bills_everything_as_is(self):
        by_task, skipped = group_by_task(E({"repo-a": 1, "repo-b": 2}), {})
        self.assertEqual(hours_of(by_task), {"repo-a": 1, "repo-b": 2})
        self.assertEqual(skipped, {})


class BuildInvoice(unittest.TestCase):
    def test_hours_rounded_before_multiplying(self):
        inv = build_invoice(E({"repo-c": 1.005}), {**PARAMS, "rate": 33.33}, "Invoice 2", "2026-12-05")
        line = inv.lines[0]
        self.assertEqual(line.hours, Decimal("1.01"))        # half-up, not float's 1.00
        self.assertEqual(line.total, Decimal("33.66"))       # 1.01 * 33.33 = 33.6633
        self.assertEqual(line.total, (line.hours * line.rate).quantize(Decimal("0.01")))

    def test_lines_sorted_by_task_and_total_sums_lines(self):
        inv = build_invoice(E({"repo-c": 2, "repo-a": 1, "repo-b": 0.5}), PARAMS, "Invoice 2", "2026-12-05")
        self.assertEqual([l.task for l in inv.lines], ["Task 1", "Task 2"])
        self.assertEqual(inv.total_due, Decimal("350.00"))

    def test_lines_carry_the_text_fields(self):
        inv = build_invoice(E({"repo-c": {"hours": 1, "description": "d", "issues": "i", "next": "n"}}),
                            PARAMS, "Invoice 2", "2026-12-05")
        line = inv.lines[0]
        self.assertEqual((line.description, line.issues, line.next), ("d", "i", "n"))

    def test_task_rounding_to_zero_is_dropped(self):
        inv = build_invoice(E({"repo-a": 0.001, "repo-c": 1}), PARAMS, "Invoice 2", "2026-12-05")
        self.assertEqual([l.task for l in inv.lines], ["Task 2"])

    def test_ledger_appends_this_invoice_and_computes_remaining(self):
        inv = build_invoice(E({"repo-c": 10}), PARAMS, "Invoice 2", "2026-12-05")
        self.assertEqual([r.label for r in inv.invoices], ["Invoice 1", "Invoice 2"])
        self.assertEqual(inv.remaining, Decimal("10000") - Decimal("1500") - Decimal("1000"))

    def test_rerun_of_a_recorded_invoice_replaces_it_in_place(self):
        params = {**PARAMS, "prior_invoices": PARAMS["prior_invoices"] + [
            {"date": "2026-11-01", "label": "Invoice 2", "amount": 999},
            {"date": "2026-12-01", "label": "Invoice 3", "amount": 100},
        ]}
        inv = build_invoice(E({"repo-c": 1}), params, "Invoice 2", "2026-11-02")
        self.assertEqual([(r.label, r.amount) for r in inv.invoices],
                         [("Invoice 1", Decimal("1500.00")), ("Invoice 2", Decimal("100.00")),
                          ("Invoice 3", Decimal("100.00"))])
        self.assertEqual(inv.remaining, Decimal("8300.00"))

    def test_over_budget_goes_negative(self):
        inv = build_invoice(E({"repo-c": 100}), PARAMS, "Invoice 2", "2026-12-05")
        self.assertEqual(inv.remaining, Decimal("-1500.00"))
        self.assertEqual(format_money(inv.remaining), "-$1,500.00")


class RecordInvoice(unittest.TestCase):
    def test_appends_new_invoice_without_mutating_input(self):
        updated = record_invoice(PARAMS, "Invoice 2", "2026-12-05", Decimal("350.00"))
        self.assertEqual(updated["prior_invoices"][-1], {"date": "2026-12-05", "label": "Invoice 2", "amount": 350.0})
        self.assertEqual(len(PARAMS["prior_invoices"]), 1)

    def test_replaces_existing_label(self):
        updated = record_invoice(PARAMS, "Invoice 1", "2026-10-02", Decimal("1600"))
        self.assertEqual(updated["prior_invoices"], [{"date": "2026-10-02", "label": "Invoice 1", "amount": 1600.0}])


class MergeExports(unittest.TestCase):
    def test_overlapping_projects_are_combined(self):
        entries, dups = merge_exports([("a", {"repo-a": 1, "repo-b": 2}), ("b", {"repo-b": 0.5, "repo-c": 3})])
        self.assertEqual({p: e["hours"] for p, e in entries.items()}, {"repo-a": 1, "repo-b": 2.5, "repo-c": 3})
        self.assertEqual(dups, [])

    def test_number_and_dict_forms_mix(self):
        entries, _ = merge_exports([("a", {"repo-a": 1}), ("b", {"repo-a": {"hours": 2, "issues": "x"}})])
        self.assertEqual(entries["repo-a"], {"hours": 3, "description": "repo-a", "issues": "x", "next": DEFAULT_NEXT})

    def test_identical_file_is_skipped_and_reported(self):
        entries, dups = merge_exports([("a", {"repo-a": 1}), ("b", {"repo-c": 2}), ("a-copy", {"repo-a": 1})])
        self.assertEqual(sorted(entries), ["repo-a", "repo-c"])
        self.assertEqual(entries["repo-a"]["hours"], 1)
        self.assertEqual(dups, [("a-copy", "a")])


class TemplateContext(unittest.TestCase):
    def test_display_strings(self):
        params = {**PARAMS, "project": "P", "company": {"name": "C"}}
        inv = build_invoice(E({"repo-a": 1.5, "repo-c": 2}), params, "Invoice 2", "2026-12-05")
        ctx = template_context(inv, params, 2, "2026-12-05", "2026-11-01", "2026-11-30", "2027-01-04")
        self.assertEqual(ctx["period"], "11/01/2026 – 11/30/2026")
        self.assertEqual(ctx["lines"][0], {"task": "Task 1", "hours": "1.50", "rate": "$100.00", "total": "$150.00",
                                           "description": "repo-a", "issues": "", "next": DEFAULT_NEXT})
        self.assertEqual(ctx["total_hours"], "3.50")
        self.assertEqual(ctx["invoices"][-1], {"date": "12/05/2026", "label": "Invoice 2", "amount": "$350.00"})
        self.assertEqual(ctx["remaining"], "$8,150.00")
        self.assertIs(ctx["params"], params)

    def test_issue_lines_only_tasks_with_issues_else_none_row(self):
        params = {**PARAMS, "project": "P", "company": {"name": "C"}}
        args = (params, 2, "2026-12-05", "2026-11-01", "2026-11-30", "2027-01-04")
        quiet = template_context(build_invoice(E({"repo-a": 1, "repo-c": 1}), params, "Invoice 2", "2026-12-05"), *args)
        self.assertEqual(quiet["issue_lines"], [{"task": "", "issues": "None"}])
        noisy = template_context(build_invoice(E({"repo-a": 1, "repo-c": {"hours": 1, "issues": "late"}}),
                                               params, "Invoice 2", "2026-12-05"), *args)
        self.assertEqual(noisy["issue_lines"], [{"task": "Task 2", "issues": "late"}])


try:
    import docx
    import docxtpl  # noqa: F401  (fill_invoice imports it only when rendering)
    import jinja2
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools" / "invoice"))
    from fill_invoice import render
    HAVE_DOCXTPL = True
except ImportError:          # system python without the venv: only the pure tests run
    HAVE_DOCXTPL = False


@unittest.skipUnless(HAVE_DOCXTPL, "needs tools/invoice/.venv (docxtpl)")
class Render(unittest.TestCase):
    """Renders a tiny template built here, so no client template is needed."""

    def make_template(self, path, header_text):
        d = docx.Document()
        d.add_paragraph(header_text)
        table = d.add_table(rows=4, cols=2)
        table.rows[0].cells[0].text = "Task"
        table.rows[1].cells[0].text = "{%tr for l in lines %}"
        table.rows[2].cells[0].text = "{{ l.task }}"
        table.rows[2].cells[1].text = "{{ l.total }}"
        table.rows[3].cells[0].text = "{%tr endfor %}"
        d.save(str(path))

    def test_loop_rows_and_escaping(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            tpl, out = Path(tmp) / "t.docx", Path(tmp) / "o.docx"
            self.make_template(tpl, "Invoice {{ invoice_no }}")
            render(tpl, {"invoice_no": "7", "lines": [{"task": "A & <B>", "total": "$1.00"},
                                                      {"task": "C", "total": "$2.00"}]}, out)
            d = docx.Document(str(out))
            self.assertEqual(d.paragraphs[0].text, "Invoice 7")
            rows = [[c.text for c in r.cells] for r in d.tables[0].rows]
            self.assertEqual(rows, [["Task", ""], ["A & <B>", "$1.00"], ["C", "$2.00"]])

    def test_misspelled_token_fails(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            tpl = Path(tmp) / "t.docx"
            self.make_template(tpl, "Invoice {{ invoice_numbr }}")
            with self.assertRaises(jinja2.UndefinedError):
                render(tpl, {"invoice_no": "7", "lines": []}, Path(tmp) / "o.docx")


class Formatting(unittest.TestCase):
    def test_dates(self):
        self.assertEqual(format_date("2026-12-05"), "12/05/2026")
        self.assertEqual(default_due_date("2026-12-05", 30), "2027-01-04")

    def test_money(self):
        self.assertEqual(format_money(Decimal("1234567.5")), "$1,234,567.50")



# --- GitHub issues as the source (github_source.py) ---

ORG = {"__typename": "Organization", "login": "acme",
       "issueFields": {"nodes": [{"id": "F1", "name": "Worked Hours"}, {}]}}


def issue(**over):
    base = {
        "number": 296, "title": "Refreshed core inventory", "body": "", "url": "u",
        "repository": {"nameWithOwner": "acme/internal", "owner": {"__typename": "User", "login": "scot"}},
        "issueFieldValues": {"nodes": []}, "projectItems": {"nodes": []}, "comments": {"nodes": []},
        "parent": None, "subIssues": {"nodes": []}, "timelineItems": {"nodes": []},
    }
    return {**base, **over}


def project_item(field_name, number):
    return {"project": {"title": "Board", "fields": {"nodes": [{"id": "P1", "name": field_name, "dataType": "NUMBER"}]}},
            "fieldValues": {"nodes": [{"number": number, "field": {"id": "P1", "name": field_name}}]}}


HOURS_COMMENT = {"body": "⏱ 1.25 hours worked (Pomodorify, 2026-11-20)\n\n<!-- pomodorify-session:abc -->"}


class GithubRefs(unittest.TestCase):
    def test_issue_labels_parse_and_other_projects_dont(self):
        self.assertEqual(parse_issue_ref("Salmon-Creek-Systems/internal#296 Refreshed core inventory"),
                         ("Salmon-Creek-Systems", "internal", 296))
        self.assertEqual(parse_issue_ref("scotfree/pomodorify#7"), ("scotfree", "pomodorify", 7))
        self.assertIsNone(parse_issue_ref("Writing the design doc"))
        self.assertIsNone(parse_issue_ref("Taxes #2"))


class GithubHours(unittest.TestCase):
    def test_org_issue_field_first(self):
        i = issue(repository={"nameWithOwner": "acme/internal", "owner": ORG},
                  issueFieldValues={"nodes": [{"value": 3.5, "field": {"id": "F1", "name": "Worked Hours"}}]},
                  projectItems={"nodes": [project_item("Time Actual[hours]", 9)]})
        self.assertEqual(hours_from(i), (3.5, "Worked Hours"))

    def test_org_field_with_no_value_counts_as_zero(self):
        i = issue(repository={"nameWithOwner": "acme/internal", "owner": ORG})
        self.assertEqual(hours_from(i), (0.0, "Worked Hours"))

    def test_project_number_field_when_no_org_field(self):
        i = issue(projectItems={"nodes": [project_item("time actual[hours]", 2.25)]})
        self.assertEqual(hours_from(i), (2.25, "time actual[hours]"))

    def test_hours_comments_when_no_field(self):
        i = issue(comments={"nodes": [HOURS_COMMENT, {"body": "⏱ 0.50 hours worked (Pomodorify, 2026-11-21)"},
                                      {"body": "I spent 9 hours worked on this (not ours)"}]})
        self.assertEqual(hours_from(i), (1.75, "comments"))

    def test_field_order_comes_from_params(self):
        i = issue(repository={"nameWithOwner": "acme/internal", "owner": ORG},
                  issueFieldValues={"nodes": [{"value": 3.5, "field": {"id": "F1", "name": "Worked Hours"}}]},
                  projectItems={"nodes": [project_item("Time Actual[hours]", 9)]})
        self.assertEqual(hours_from(i, ["Time Actual[hours]", "Worked Hours"]), (9.0, "Time Actual[hours]"))


class GithubText(unittest.TestCase):
    def test_first_paragraph_skips_headings_and_html_comments(self):
        body = "<!-- template -->\n## Summary\n\nRefresh the  core\ninventory layers.\n\nSecond paragraph."
        self.assertEqual(first_paragraph(body), "Refresh the core inventory layers.")
        self.assertEqual(first_paragraph(""), "")
        self.assertEqual(first_paragraph(None), "")

    def test_description_is_first_paragraph_then_comments_without_hours_comments(self):
        i = issue(body="Refresh the layers.\n\nDetails…",
                  comments={"nodes": [{"body": "Parcels done.\nRoads next."}, HOURS_COMMENT, {"body": "Roads done."}]})
        self.assertEqual(description_from(i), "Refresh the layers. Parcels done. Roads next. Roads done.")

    def test_related_bugs_from_sub_issues_and_links_each_once(self):
        bug = {"number": 14, "title": "Crash on save", "state": "OPEN",
               "repository": {"nameWithOwner": "acme/internal"}, "issueType": {"name": "Bug"}, "labels": {"nodes": []}}
        labelled = {"number": 3, "title": "Bad export", "state": "CLOSED", "repository": {"nameWithOwner": "acme/other"},
                    "issueType": None, "labels": {"nodes": [{"name": "type: bug"}]}}
        task = {"number": 15, "title": "Docs", "state": "OPEN", "repository": {"nameWithOwner": "acme/internal"},
                "issueType": {"name": "Task"}, "labels": {"nodes": [{"name": "debug-tools"}]}}
        i = issue(subIssues={"nodes": [bug, task]},
                  timelineItems={"nodes": [{"source": bug}, {"source": labelled}, {"source": {}}]})
        self.assertEqual(related_bugs(i), "#14 Crash on save (open); acme/other#3 Bad export (closed)")
        self.assertEqual(related_bugs(issue()), "")

    def test_parent_chain_nearest_first(self):
        i = issue(parent={"number": 290, "title": "Editing tools", "repository": {"nameWithOwner": "acme/internal"},
                          "parent": {"number": 12, "title": "Phase 2", "repository": {"nameWithOwner": "acme/plan"},
                                     "parent": None}})
        self.assertEqual(parent_chain(i), "#290 Editing tools; acme/plan#12 Phase 2")
        self.assertEqual(parent_chain(issue()), "")

    def test_entry_defaults_when_the_issue_is_bare(self):
        entry, where = entry_from_issue(issue())
        meta = entry.pop("meta")
        self.assertEqual(entry, {"hours": 0.0, "description": "Refreshed core inventory", "issues": "", "next": DEFAULT_NEXT})
        self.assertEqual(meta, {"number": 296, "title": "Refreshed core inventory", "url": "u", "epic": None, "milestone": None})
        self.assertEqual(where, "comments")


class EntriesFromGithub(unittest.TestCase):
    def test_issues_replaced_others_kept_excluded_not_fetched_renames_counted_once(self):
        local = E({"acme/internal#296 Old title": 1.0, "acme/internal#296 New title": 0.5,
                   "Writing the design doc": 2.0, "acme/internal#9 Other client": 4.0})
        task_map = {"acme/internal#296 Old title": "Task 1", "acme/internal#296 New title": "Task 1",
                    "Writing the design doc": "Task 2"}
        fetched = []

        def fetch(owner, repo, number):
            fetched.append((owner, repo, number))
            return issue(comments={"nodes": [{"body": "⏱ 3.00 hours worked (Pomodorify, 2026-11-20)"}]},
                         parent={"number": 290, "title": "Editing tools", "repository": {"nameWithOwner": "acme/internal"}})

        out, report, errors = entries_from_github(local, task_map, ["Worked Hours"], fetch)
        self.assertEqual(fetched, [("acme", "internal", 296)])            # once, and not the excluded #9
        self.assertEqual(errors, [])
        self.assertEqual(out["acme/internal#296 Old title"]["hours"], 3.0)
        self.assertEqual(out["acme/internal#296 Old title"]["next"], "#290 Editing tools")
        self.assertNotIn("acme/internal#296 New title", out)              # not billed twice
        self.assertEqual(out["Writing the design doc"]["hours"], 2.0)     # not an issue: local hours
        self.assertEqual(out["acme/internal#9 Other client"]["hours"], 4.0)
        sources = {project: source for project, source, _, _ in report}
        self.assertEqual(sources["acme/internal#296 New title"], "same issue as acme/internal#296 Old title")
        self.assertEqual(sources["Writing the design doc"], "not an issue (local hours)")
        self.assertEqual(sources["acme/internal#296 Old title"], "comments")
        by_task, _ = group_by_task(out, task_map)
        self.assertEqual(hours_of(by_task), {"Task 1": 3.0, "Task 2": 2.0})

    def test_fetch_errors_are_collected(self):
        def fetch(owner, repo, number):
            raise RuntimeError("not found")
        _, _, errors = entries_from_github(E({"acme/x#1 A": 1, "acme/x#2 B": 1}), {}, [], fetch)
        self.assertEqual(errors, [("acme/x#1 A", "not found"), ("acme/x#2 B", "not found")])


class RoundingAndPeriod(unittest.TestCase):
    def test_bill_hours_round_up_is_a_ceiling(self):
        self.assertEqual(bill_hours(1.2, round_up=True), Decimal("2.00"))
        self.assertEqual(bill_hours(2, round_up=True), Decimal("2.00"))
        self.assertEqual(bill_hours(0, round_up=True), Decimal("0.00"))
        self.assertEqual(bill_hours(1.234), Decimal("1.23"))

    def test_round_up_applies_per_task_line(self):
        inv = build_invoice(E({"repo-a": 0.5, "repo-b": 0.25, "repo-c": 1.1}), PARAMS, "Invoice 2", "2026-12-05", round_up=True)
        self.assertEqual([(l.task, l.hours) for l in inv.lines], [("Task 1", Decimal("1.00")), ("Task 2", Decimal("2.00"))])
        self.assertEqual(inv.total_due, Decimal("300.00"))

    def test_month_bounds(self):
        self.assertEqual(month_bounds("2026-12-14"), ("2026-12-01", "2026-12-31"))
        self.assertEqual(month_bounds("2028-02-10"), ("2028-02-01", "2028-02-29"))
        self.assertEqual(month_bounds("2026-11-30"), ("2026-11-01", "2026-11-30"))


class Sheet(unittest.TestCase):
    def entries(self):
        meta = {"number": 296, "title": "Refreshed core inventory", "url": "https://gh/i/296",
                "epic": {"title": "Core data", "url": "https://gh/i/200"},
                "milestone": {"title": "Phase 2", "url": "https://gh/m/2"}}
        return {
            "acme/internal#296 Refreshed core inventory": {"hours": 1.2, "description": "Did it.", "issues": "",
                                                          "next": "#200 Core data", "meta": meta},
            "Writing the design doc": {"hours": 2.0, "description": "Wrote.", "issues": "Late data", "next": DEFAULT_NEXT},
            "Other client": {"hours": 5.0, "description": "x", "issues": "", "next": DEFAULT_NEXT},
        }

    def params(self):
        return {"rate": 100, "project": "NCRP", "task_map": {
            "acme/internal#296 Refreshed core inventory": "acme/internal#296 Refreshed core inventory",
            "Writing the design doc": "Task 2: Docs", "Other client": None}}

    def test_invoice_tab_rows_links_and_formulas(self):
        tabs = sheet_tabs(self.entries(), self.params(), 3, "2026-12-14", "2026-12-01", "2026-12-31", round_up=True)
        rows = tabs["Invoice"]
        self.assertEqual(rows[0], ["Invoice", "3"])
        self.assertEqual(rows[2], ["Period", "12/01/2026 – 12/31/2026"])
        self.assertEqual(rows[5], ["Date", "Deliverable", "Task", "Milestone", "Hours", "Rate", "Amount"])
        self.assertEqual(rows[6], ["12/31/2026", '=HYPERLINK("https://gh/i/200", "Core data")',
                                   '=HYPERLINK("https://gh/i/296", "#296 Refreshed core inventory")',
                                   '=HYPERLINK("https://gh/m/2", "Phase 2")', 2.0, 100.0, "=E7*F7"])
        self.assertEqual(rows[7], ["12/31/2026", "", "Task 2: Docs", "", 2.0, 100.0, "=E8*F8"])  # not an issue
        self.assertEqual(rows[8], ["", "", "Total", "", "=SUM(E7:E8)", "", "=SUM(G7:G8)"])
        self.assertEqual(len(rows), 9)                                     # "Other client" left out

    def test_narrative_tab(self):
        tabs = sheet_tabs(self.entries(), self.params(), 3, "2026-12-14", "2026-12-01", "2026-12-31")
        self.assertEqual(tabs["Narrative"], [
            ["Task", "Work performed", "Issues encountered", "Next steps"],
            ['=HYPERLINK("https://gh/i/296", "#296 Refreshed core inventory")', "Did it.", "None", "#200 Core data"],
            ["Task 2: Docs", "Wrote.", "Late data", DEFAULT_NEXT],
        ])

    def test_sheet_total_rounds_per_row(self):
        self.assertEqual(sheet_total(self.entries(), self.params(), round_up=True), Decimal("400.00"))
        self.assertEqual(sheet_total(self.entries(), self.params()), Decimal("320.00"))

    def test_link_escapes_quotes_and_plain_without_url(self):
        self.assertEqual(link('Say "hi"', "https://x"), '=HYPERLINK("https://x", "Say ""hi""")')
        self.assertEqual(link("plain", ""), "plain")

    def test_epic_is_nearest_parent_of_type_epic(self):
        i = issue(parent={"number": 5, "title": "Feature", "url": "f", "issueType": {"name": "Feature"},
                          "parent": {"number": 2, "title": "Big epic", "url": "e", "issueType": {"name": "Epic"}, "parent": None}})
        self.assertEqual(epic_of(i), {"title": "Big epic", "url": "e"})
        self.assertIsNone(epic_of(issue()))


class SinceLastInvoice(unittest.TestCase):
    def test_issue_key_ignores_title_and_case(self):
        self.assertEqual(issue_key("Acme/Internal#296 Old title"), "acme/internal#296")
        self.assertEqual(issue_key("acme/internal#296 New title"), "acme/internal#296")
        self.assertIsNone(issue_key("Writing the design doc"))

    def test_seed_from_export_keys_by_issue(self):
        seed = seed_from_export(E({"Acme/x#1 Old": 1.5, "acme/x#1 New": 0.5, "Taxes": 3}))
        self.assertEqual(seed, {"acme/x#1": 2.0})

    def test_billed_before_seed_then_last_invoice(self):
        params = {"billed_hours": {"a/b#1": 2, "a/b#2": 1}, "prior_invoices": [
            {"label": "Invoice 1", "date": "d", "amount": 1},
            {"label": "Invoice 2", "date": "d", "amount": 1, "github_hours": {"a/b#1": 5}},
            {"label": "Invoice 3", "date": "d", "amount": 1, "github_hours": {"a/b#1": 9, "a/b#3": 1}}]}
        self.assertEqual(billed_before(params, "Invoice 4"), {"a/b#1": 9, "a/b#2": 1, "a/b#3": 1})
        self.assertEqual(billed_before(params, "Invoice 3"), {"a/b#1": 5, "a/b#2": 1})   # a re-run
        self.assertEqual(billed_before(params, "Invoice 2"), {"a/b#1": 2, "a/b#2": 1})
        self.assertEqual(billed_before({}, "Invoice 1"), {})

    def test_record_saves_totals_on_top_of_earlier_ones(self):
        params = {"billed_hours": {"a/b#2": 1}, "prior_invoices": []}
        updated = record_invoice(params, "Invoice 2", "2026-12-31", Decimal("300"), {"a/b#1": 4.5})
        self.assertEqual(updated["prior_invoices"][0]["github_hours"], {"a/b#2": 1, "a/b#1": 4.5})
        self.assertNotIn("github_hours", record_invoice(params, "Invoice 2", "d", Decimal("1"))["prior_invoices"][0])

    def test_bill_since_bills_the_increase(self):
        entries = {
            "acme/x#1 A": {"hours": 6.5, "description": "", "issues": "", "next": "", "meta": {}},
            "acme/x#2 B": {"hours": 1.0, "description": "", "issues": "", "next": "", "meta": {}},
            "Writing": {"hours": 2.0, "description": "", "issues": "", "next": ""},
            "acme/x#9 Other client": {"hours": 8.0, "description": "", "issues": "", "next": "", "meta": {}},
        }
        task_map = {"acme/x#1 A": "T1", "acme/x#2 B": "T1", "Writing": "T2"}
        out, totals, rows = bill_since(entries, {"acme/x#1": 4.0, "acme/x#2": 1.5}, task_map)
        self.assertEqual(out["acme/x#1 A"]["hours"], 2.5)
        self.assertEqual(out["acme/x#2 B"]["hours"], 0.0)         # never below zero
        self.assertEqual(out["Writing"]["hours"], 2.0)            # not an issue: unchanged
        self.assertEqual(out["acme/x#9 Other client"]["hours"], 8.0)  # not billed: unchanged
        self.assertEqual(totals, {"acme/x#1": 6.5, "acme/x#2": 1.0})
        self.assertEqual(sorted(rows), [("acme/x#1 A", 6.5, 4.0, 2.5), ("acme/x#2 B", 1.0, 1.5, 0.0)])

if __name__ == "__main__":
    unittest.main()
