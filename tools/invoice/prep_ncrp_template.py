"""Turn the NCRP service invoice Word template into a docxtpl template.

    tools/invoice/.venv/bin/python tools/invoice/prep_ncrp_template.py SOURCE.docx OUT.docx

Run on the Word original (with content controls), not the Google Docs export. It unwraps the
content controls, puts tokens in the header and project row, and turns the line items, ledger and
progress-report sections into {%tr for %} loop rows. Later hand edits to local/ncrp-template.docx
(logo, single DATE, description/issues/next tokens) are not in here: redo them after re-running.
"""
import copy
import sys

import docx
from docx.oxml.ns import qn
from docx.table import _Cell

src, out = sys.argv[1], sys.argv[2]
doc = docx.Document(src)
body = doc.element.body


# 1. Unwrap content controls: replace each <w:sdt> by its content, keeping order.
for sdt in list(body.iter(qn("w:sdt"))):
    content = sdt.find(qn("w:sdtContent"))
    parent = sdt.getparent()
    i = parent.index(sdt)
    for child in reversed(list(content)):
        parent.insert(i, child)
    parent.remove(sdt)

# Placeholder runs carry the grey PlaceholderText character style.
for rstyle in list(body.iter(qn("w:rStyle"))):
    if "Placeholder" in rstyle.get(qn("w:val")):
        rstyle.getparent().remove(rstyle)


def replace_text(paragraph_context, old, new):
    """In the first paragraph whose text contains paragraph_context, replace old (within one run)."""
    for p in body.iter(qn("w:p")):
        text = "".join(t.text or "" for t in p.iter(qn("w:t")))
        if paragraph_context in text and old in text:
            for t in p.iter(qn("w:t")):
                if t.text and old in t.text:
                    t.text = t.text.replace(old, new)
                    return
    raise SystemExit(f"not found: {old!r} near {paragraph_context!r}")


replace_text("[Company Name]", "[Company Name]", "{{ company.name }}")
replace_text("INVOICE #", "[No.]", "{{ invoice_no }}")
replace_text("[Click to Select Date]", "[Click to Select Date]", "{{ date }}")
replace_text("[Contact Name]", "[Contact Name]", "{{ company.contact }}")
replace_text("[Street Address]", "[Street Address]", "{{ company.street }}")
replace_text("[City, ST  ZIP Code]", "[City, ST  ZIP Code]", "{{ company.city }}")
replace_text("Tax ID", "[No.]", "{{ company.tax_id }}")


# 2. Tables.
def cells(row, table):
    seen = []
    for c in row.cells:
        if c._tc not in seen:
            seen.append(c._tc)
    return [_Cell(tc, table) for tc in seen]


def set_text(cell, text):
    p = cell.paragraphs[0]
    if p.runs:
        p.runs[0].text = text
        for r in p.runs[1:]:
            r._r.getparent().remove(r._r)
    else:
        p.add_run(text)


def fill(row, table, values):
    cs = cells(row, table)
    assert len(cs) == len(values), (len(cs), values)
    for c, v in zip(cs, values):
        set_text(c, v)


def loop_rows(table, start, end, var, seq, values):
    """Turn rows[start:end] into: {%tr for %} row, one data row, {%tr endfor %} row."""
    trs = [r._tr for r in table.rows[start:end]]
    while len(trs) < 3:
        clone = copy.deepcopy(trs[-1])
        trs[-1].addnext(clone)
        trs.append(clone)
    for tr in trs[3:]:
        tr.getparent().remove(tr)
    rows = table.rows[start:start + 3]
    blank = [""] * len(values)
    fill(rows[0], table, [f"{{%tr for {var} in {seq} %}}"] + blank[1:])
    fill(rows[1], table, values)
    fill(rows[2], table, ["{%tr endfor %}"] + blank[1:])


def row_index(table, text):
    for i, row in enumerate(table.rows):
        if any(c.text.strip() == text for c in cells(row, table)):
            return i
    raise SystemExit(f"row not found: {text!r}")


t_project, t_items, t_report = doc.tables[1], doc.tables[2], doc.tables[3]

fill(t_project.rows[row_index(t_project, "TIME PERIOD COVERED") + 1], t_project,
     ["{{ project }}", "{{ period }}", "{{ due }}"])

loop_rows(t_items, 1, row_index(t_items, "total due"), "l", "lines",
          ["{{ l.hours }}", "{{ period }}", "{{ l.task }}", "{{ l.rate }}", "{{ l.total }}"])
set_text(cells(t_items.rows[row_index(t_items, "total due")], t_items)[-1], "{{ total_due }}")

contract = row_index(t_items, "Contract Amount")
fill(t_items.rows[contract], t_items, ["{{ contract.date }}", "Contract Amount", "", "{{ contract.amount }}"])
loop_rows(t_items, contract + 1, row_index(t_items, "REMAINING BUDGET"), "i", "invoices",
          ["{{ i.date }}", "{{ i.label }}", "", "{{ i.amount }}"])
set_text(cells(t_items.rows[row_index(t_items, "REMAINING BUDGET")], t_items)[-1], "{{ remaining }}")

# Progress report: three 'Task' sections, bottom-up so indices stay valid.
headers = [i for i, r in enumerate(t_report.rows) if cells(r, t_report)[0].text.strip() == "Task"]
assert len(headers) == 3, headers
ends = headers[1:] + [len(t_report.rows)]
descriptions = ["{{ l.hours }} hours this period.", "", ""]
for h, e, d in reversed(list(zip(headers, ends, descriptions))):
    loop_rows(t_report, h + 1, e, "l", "lines", ["{{ l.task }}", d])

doc.save(out)
print("wrote", out)
