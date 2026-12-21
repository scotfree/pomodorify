// The track page's issue list: titles only, with Juggler's to-dos first.

import { buildViews } from '../views.js';

// issue id -> the name to show: its title, plus '#12' if another issue has the same
// title, plus the repo if the number is the same too.
export function issueNames(issues) {
    const count = (names) => names.reduce((m, n) => m.set(n.toLowerCase(), (m.get(n.toLowerCase()) ?? 0) + 1), new Map());
    const titles = count(issues.map(i => i.title));
    const numbered = count(issues.map(i => `${i.title} #${i.number}`));
    return new Map(issues.map(i => {
        if (titles.get(i.title.toLowerCase()) === 1) return [i.id, i.title];
        const name = `${i.title} #${i.number}`;
        return [i.id, numbered.get(name.toLowerCase()) === 1 ? name : `${i.title} ${i.repo.split('/')[1]}#${i.number}`];
    }));
}

// Splits issues into those already in Juggler (Next, then Upcoming, then Someday,
// each in its own order) and the rest, in the order given.
export function splitIssues(issues, items, { today, windowDays }) {
    const { next, upcoming, someday } = buildViews(items, { today, windowDays });
    const byId = new Map(issues.map(i => [i.id, i]));
    const mine = [...next, ...upcoming, ...someday].map(item => byId.get(item.issueId)).filter(Boolean);
    const taken = new Set(mine);
    return { mine, others: issues.filter(i => !taken.has(i)) };
}
