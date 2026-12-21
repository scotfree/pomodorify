// Sorting to-dos into views. Items come from plan-api.js in My plan's order.

import { NEXT, SOMEDAY, daysUntil } from './when.js';
import { projectKey } from './settings.js';

const byDate = (a, b) => a.when.localeCompare(b.when);  // sort() is stable

// next: dated items due within windowDays (overdue first), then the undated Next
// ones. upcoming: dated further out. inbox: drafts, i.e. no project yet; they
// are also in the list their When says.
export function buildViews(items, { today, windowDays }) {
    const dated = items.filter(i => i.when !== NEXT && i.when !== SOMEDAY).sort(byDate);
    const isNear = (i) => daysUntil(i.when, today) <= windowDays;
    return {
        next: [...dated.filter(isNear), ...items.filter(i => i.when === NEXT)],
        upcoming: dated.filter(i => !isNear(i)),
        someday: items.filter(i => i.when === SOMEDAY),
        inbox: items.filter(i => i.kind === 'draft'),
    };
}

// The settings entry an item belongs to: by GitHub project, else by repo.
export function projectOf(item, projects) {
    if (item.kind === 'draft') return null;
    return projects.find(p => p.project && item.projectPaths.includes(p.project))
        ?? projects.find(p => !p.project && p.repo === item.repo)
        ?? null;
}

// [{ space, projects: [{ name, groups: [{ epic, items }] }] }]. To-dos without an
// epic come first. Issues from unlisted projects are grouped by repo under "Other".
export function groupByProject(items, settings) {
    const all = settings.spaces.flatMap(s => s.projects);
    const buckets = new Map();
    for (const item of items) {
        if (item.kind === 'draft') continue;
        const entry = projectOf(item, all);
        const key = entry ? projectKey(entry) : `other:${item.repo}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(item);
    }

    const toProject = (name, list) => {
        const groups = new Map([['', { epic: null, items: [] }]]);
        for (const item of list) {
            const id = item.epic?.id ?? '';
            if (!groups.has(id)) groups.set(id, { epic: item.epic, items: [] });
            groups.get(id).items.push(item);
        }
        return { name, groups: [...groups.values()].filter(g => g.items.length > 0) };
    };

    const spaces = settings.spaces.map(s => ({
        space: s.name,
        projects: s.projects.filter(p => buckets.has(projectKey(p))).map(p => toProject(p.name, buckets.get(projectKey(p)))),
    }));
    const other = [...buckets].filter(([key]) => key.startsWith('other:'))
        .map(([key, list]) => toProject(key.slice('other:'.length), list));
    if (other.length > 0) spaces.push({ space: 'Other', projects: other });
    return spaces.filter(s => s.projects.length > 0);
}
