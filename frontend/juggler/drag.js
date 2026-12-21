// Drag to sort, by mouse or touch. Rows are the children of `list` with a
// data-id; dragging starts on their .handle, where the arrow keys also work.
// onDrop(id, ids) gets the moved row and the new order of all the rows.

export function enableDrag(list, { onDrop, onCancel }) {
    let dragged = null;
    let before = '';  // the order when the drag began

    const rows = () => [...list.children].filter(r => r.dataset.id && r.querySelector('.handle'));
    const order = () => rows().map(r => r.dataset.id);

    // Moves the neighbours past the dragged row, never the row itself: taking
    // that out of the page would end a touch.
    function onMove(e) {
        const others = rows();
        const at = others.indexOf(dragged);
        const middle = (row) => { const box = row.getBoundingClientRect(); return box.top + box.height / 2; };
        for (const row of others.slice(0, at)) if (e.clientY < middle(row)) dragged.after(row);
        for (const row of others.slice(at + 1).reverse()) if (e.clientY > middle(row)) dragged.before(row);
        if (e.clientY < 60) window.scrollBy(0, -12);
        if (e.clientY > window.innerHeight - 60) window.scrollBy(0, 12);
    }

    function end(drop) {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onAbort);
        const row = dragged;
        dragged = null;
        row.classList.remove('dragging');
        if (drop && order().join() !== before) onDrop(row.dataset.id, order());
        else onCancel();
    }
    const onUp = () => end(true);
    const onAbort = () => end(false);

    list.addEventListener('pointerdown', (e) => {
        const handle = e.target.closest('.handle');
        if (!handle || dragged || e.button !== 0) return;
        dragged = handle.closest('[data-id]');
        before = order().join();
        dragged.classList.add('dragging');
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onAbort);
    });

    list.addEventListener('keydown', (e) => {
        const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
        const row = e.target.closest('.handle')?.closest('[data-id]');
        if (!step || !row || dragged) return;
        e.preventDefault();
        const ids = order();
        const at = ids.indexOf(row.dataset.id);
        if (!ids[at + step]) return;
        [ids[at], ids[at + step]] = [ids[at + step], ids[at]];
        onDrop(row.dataset.id, ids);
        rows().find(r => r.dataset.id === row.dataset.id)?.querySelector('.handle').focus();
    });

    return { active: () => dragged !== null };
}
