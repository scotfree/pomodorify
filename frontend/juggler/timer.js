// The plain timer. Its start time is stored, so it survives a reload or the
// phone dropping the page; only Stop ends it.

const TIMER_KEY = 'juggler_timer';

// The running to-do is stored with the timer, so it can be logged even if the
// item has since left the list. target: { itemId,
// issueId (null for a draft), title, space, project, issue }.
export function createTimer({ storage = globalThis.localStorage, now = () => Date.now() } = {}) {
    function read() {
        try {
            return JSON.parse(storage.getItem(TIMER_KEY));
        } catch {
            return null;
        }
    }
    const elapsedMs = () => Math.max(0, now() - (read()?.startedAt ?? now()));

    return {
        current: read,
        elapsedMs,
        start(target) {
            if (read()) throw new Error('A timer is already running');
            storage.setItem(TIMER_KEY, JSON.stringify({ ...target, startedAt: now() }));
        },
        // Returns { ...target, hours }, or null if nothing was running (e.g.
        // stopped in another tab), so time is never logged twice.
        stop() {
            const target = read();
            if (!target) return null;
            const hours = elapsedMs() / 3600000;
            storage.removeItem(TIMER_KEY);
            return { ...target, hours };
        },
    };
}
