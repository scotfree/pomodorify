// Issues timed in Pomodorify (the track app or Spotless) are pulled into Juggler.
// Both apps keep local totals under 'owner/repo#12 Title' in `pomodorify_hours`,
// so nothing in them has to change. It only sees sessions run in this browser.

const SEEN_KEY = 'juggler_seen_hours';

const LABEL = /^([\w.-]+\/[\w.-]+)#(\d+)(?:\s|$)/;

export function createPomodorifyImport({ getTotals, storage = globalThis.localStorage }) {
    function seen() {
        try {
            return JSON.parse(storage.getItem(SEEN_KEY)) || {};
        } catch {
            return {};
        }
    }

    return {
        // Issues with time logged since they were last marked: [{ label, repo, number }].
        // Removing one from Juggler therefore sticks until it's worked on again.
        newIssues() {
            const known = seen();
            return Object.entries(getTotals())
                .filter(([label, hours]) => LABEL.test(label) && known[label] !== hours)
                .map(([label]) => {
                    const [, repo, number] = LABEL.exec(label);
                    return { label, repo, number: Number(number) };
                });
        },
        markSeen(label) {
            storage.setItem(SEEN_KEY, JSON.stringify({ ...seen(), [label]: getTotals()[label] }));
        },
    };
}
