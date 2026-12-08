"""Print a .docx's paragraphs and table cells, to check a template or a filled invoice.

    tools/invoice/.venv/bin/python tools/invoice/dump_docx.py FILE.docx

Merged cells repeat across the columns they span.
"""
import sys, docx
d = docx.Document(sys.argv[1])
for p in d.paragraphs:
    if p.text.strip(): print("P:", repr(p.text))
for ti, t in enumerate(d.tables):
    print(f"--- table {ti}: {len(t.rows)}x{len(t.columns)}")
    for ri, r in enumerate(t.rows):
        cells = []
        for c in r.cells:
            cells.append(" / ".join(repr(p.text) for p in c.paragraphs if p.text.strip()) or "·")
        print(f"  r{ri}:", " | ".join(cells))
