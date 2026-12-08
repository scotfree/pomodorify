"""Tests for tools/invoice/invoice_calc.py (plain Python, no python-docx needed).

    python3 tests/test_invoice.py                         # pure tests (render tests skip)
    tools/invoice/.venv/bin/python tests/test_invoice.py  # all
"""

import sys
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools" / "invoice"))

from invoice_calc import (DEFAULT_NEXT, build_invoice, combine, default_due_date, format_date, format_money,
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


if __name__ == "__main__":
    unittest.main()
