// The one record of logged work: a list of sessions, each with its parts kept
// apart. Totals, exports and (later) invoices are all worked out from it.
//
// { space, project, task, issue, start, end, hours }
//   issue: 'owner/repo#12', or '' for a task that isn't an issue. `task` is its title.
//   start, end: local time, 'YYYY-MM-DDTHH:MM'. hours: time played, so it can be
//   less than end - start.

import { localDay } from './when.js';

export const SESSIONS_KEY = 'juggler_sessions';

const COLUMNS = ['space', 'project', 'task', 'issue', 'start', 'end', 'hours'];

function localTime(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${localDay(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function createSessionLog(storage = globalThis.localStorage) {
    // Always read fresh: Juggler and its track page can be open at once.
    function list() {
        try {
            const saved = JSON.parse(storage.getItem(SESSIONS_KEY));
            return Array.isArray(saved) ? saved : [];
        } catch {
            return [];
        }
    }

    return {
        list,
        inSpace: (space) => list().filter(s => s.space === space),

        // startMs, endMs: timestamps. Does nothing without a task or any time.
        add({ space = '', project = '', task, issue = '', startMs, endMs, hours }) {
            if (!task || !(hours > 0)) return;
            const session = { space, project, task, issue, start: localTime(startMs), end: localTime(endMs), hours };
            storage.setItem(SESSIONS_KEY, JSON.stringify([...list(), session]));
        },

        clearSpace(space) {
            storage.setItem(SESSIONS_KEY, JSON.stringify(list().filter(s => s.space !== space)));
        },
    };
}

// Hours per task: [{ space, project, task, issue, hours }], by project then task.
// An issue is one task even if it was renamed; its latest title is shown.
export function totalsByTask(sessions) {
    const totals = new Map();
    for (const { space, project, task, issue, hours } of sessions) {
        const key = JSON.stringify([space, project, issue || task, Boolean(issue)]);
        totals.set(key, { space, project, task, issue, hours: (totals.get(key)?.hours ?? 0) + hours });
    }
    return [...totals.values()].sort((a, b) => a.project.localeCompare(b.project) || a.task.localeCompare(b.task));
}

// "12.40 h across 3 tasks"
export function describeSessions(sessions) {
    const tasks = totalsByTask(sessions).length;
    const hours = sessions.reduce((sum, s) => sum + s.hours, 0);
    return `${hours.toFixed(2)} h across ${tasks} task${tasks === 1 ? '' : 's'}`;
}

export const sessionsToJson = (sessions) => JSON.stringify(sessions, null, 2) + '\n';

// One row per session, hours to 2 decimals. RFC 4180 quoting.
export function sessionsToCsv(sessions) {
    const field = (value) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    const rows = sessions.map(s => COLUMNS.map(c => field(c === 'hours' ? s.hours.toFixed(2) : String(s[c] ?? ''))).join(','));
    return [COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}
