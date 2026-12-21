// Quick entry: "Fix the gate #atlas !fri" -> title, project, when.

import { parseWhen } from './when.js';

const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// Projects a #word could mean. An exact tag or name wins, then names starting
// with it, then names with a word starting with it.
export function matchProjects(word, projects) {
    const w = squash(word);
    if (!w) return [];
    const tests = [
        p => squash(p.tag || '') === w || squash(p.name) === w,
        p => squash(p.name).startsWith(w),
        p => p.name.split(/[^A-Za-z0-9]+/).some(part => squash(part).startsWith(w)),
    ];
    for (const matches of tests) {
        const found = projects.filter(matches);
        if (found.length > 0) return found;
    }
    return [];
}

// Words that aren't a known project or time stay in the title. `when` is ''
// if none was typed. `ambiguous` lists the projects when a #word fits several.
export function parseCapture(text, projects, today) {
    let project = null;
    let when = '';
    let ambiguous = [];
    const title = [];
    for (const word of String(text ?? '').trim().split(/\s+/)) {
        if (word.length > 1 && word[0] === '!' && !when) {
            when = parseWhen(word.slice(1), today);
            if (when) continue;
        }
        if (word.length > 1 && word[0] === '#' && !project) {
            const found = matchProjects(word.slice(1), projects);
            if (found.length === 1) {
                project = found[0];
                continue;
            }
            if (found.length > 1) ambiguous = found;
        }
        title.push(word);
    }
    return { title: title.join(' ').trim(), project, when, ambiguous: project ? [] : ambiguous };
}

// 'https://github.com/o/r/issues/12' or 'o/r#12' -> { repo, number }, else null.
export function parseIssueRef(text) {
    const t = String(text ?? '').trim();
    const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)(?:[?#]\S*)?$/.exec(t)
        || /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
    return m ? { repo: m[1], number: Number(m[2]) } : null;
}
