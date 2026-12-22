import assert from 'node:assert/strict';
import { parseWhen, normalizeWhen, formatWhen, daysUntil, isDay, localDay } from '../frontend/juggler/when.js';
import { normalizeSettings, createSettingsStore, addMissingProjects, checkNewProject, withNewProject } from '../frontend/juggler/settings.js';
import { parseCapture, matchProjects, parseIssueRef } from '../frontend/juggler/capture.js';
import { buildViews, groupByProject, afterIdFor } from '../frontend/juggler/views.js';
import { createItemStore, RECENT_MS } from '../frontend/juggler/store.js';
import { createTimer } from '../frontend/juggler/timer.js';
import { createPomodorifyImport } from '../frontend/juggler/pomodorify-import.js';
import { createJugglerStorage } from '../frontend/juggler/storage.js';
import { createSessionLog, totalsByTask, describeSessions, sessionsToCsv, sessionsToJson } from '../frontend/juggler/session-log.js';
import { chooseSpace, projectsIn, placeOf, placeEntryOf } from '../frontend/juggler/space.js';
import { leaveStart, takeStart, choosePlaylist, START_KEY, START_MAX_AGE_MS } from '../frontend/juggler/handoff.js';
import { issueNames, splitIssues } from '../frontend/juggler/track/picker.js';
import { createGithubSettings } from '../frontend/track/github/settings.js';
import { createPlanApi, issueDeadline, toItem, withDue, PLAN_TITLE } from '../frontend/juggler/plan-api.js';

let passed = 0;
let failed = 0;
const pending = [];
const section = (name) => pending.push(async () => console.log(`\n${name}`));
const test = (name, fn) => pending.push(async () => {
    try {
        await fn();
        console.log(`  ✓ ${name}`);
        passed++;
    } catch (err) {
        console.error(`  ✗ ${name}\n    ${err.message}`);
        failed++;
    }
});

function fakeStorage(data = {}) {
    return {
        getItem: (k) => (k in data ? data[k] : null),
        setItem: (k, v) => { data[k] = String(v); },
        removeItem: (k) => { delete data[k]; },
        data,
    };
}

const TODAY = '2026-12-20';  // a Sunday

section('when');
test('parses next, someday and relative days', () => {
    const cases = {
        next: 'next', Someday: 'someday', today: TODAY, tomorrow: '2026-12-21', '3d': '2026-12-23', '2w': '2027-01-03',
        fri: '2026-12-25', friday: '2026-12-25', thurs: '2026-12-24', sun: '2026-12-27',
    };
    for (const [text, want] of Object.entries(cases)) assert.equal(parseWhen(text, TODAY), want, text);
});
test('parses dates; without a year they are the next one', () => {
    const cases = {
        '2027-01-15': '2027-01-15', '12/25': '2026-12-25', '12/20': TODAY, '1/15': '2027-01-15', '1/15/2028': '2028-01-15',
        jan15: '2027-01-15', 'Dec 31': '2026-12-31',
    };
    for (const [text, want] of Object.entries(cases)) assert.equal(parseWhen(text, TODAY), want, text);
});
test('rejects what is not a time', () => {
    for (const t of ['', 'soon', 'fr', '2/30', '2027-02-30', '13/1', 'foo12', 'friend', undefined]) assert.equal(parseWhen(t, TODAY), '', String(t));
});
test('an unreadable or empty stored value is Someday', () => {
    assert.deepEqual(['Next', ' someday ', '2027-01-15', '', null, 'junk'].map(normalizeWhen),
        ['next', 'someday', '2027-01-15', 'someday', 'someday', 'someday']);
});
test('formats relative to today', () => {
    const cases = {
        next: 'Next', someday: 'Someday', '2026-12-18': '2 days overdue', '2026-12-19': '1 day overdue', [TODAY]: 'Today',
        '2026-12-21': 'Tomorrow', '2026-12-25': 'Fri, Dec 25', '2026-12-30': 'Dec 30', '2027-01-15': 'Jan 15, 2027',
    };
    for (const [when, want] of Object.entries(cases)) assert.equal(formatWhen(when, TODAY), want);
});
test('day counts ignore daylight saving; localDay is the local day', () => {
    assert.equal(daysUntil('2026-11-02', '2026-10-31'), 2);
    assert.equal(localDay(new Date(2026, 11, 20, 23, 59).getTime()), TODAY);
    assert.equal(isDay('2026-1-5'), false);
});

const ATLAS = { name: 'Stewardship Atlas', tag: '', project: 'orgs/scs/projects/4', repo: 'scs/internal' };
const FIRE = { name: 'SCVFD Fire Atlas', tag: '', project: 'orgs/scs/projects/6', repo: 'scs/internal' };
const LIFE = { name: 'Personal', tag: 'home', project: '', repo: 'me/juggler' };
const PROJECTS = [ATLAS, FIRE, LIFE];
const SETTINGS = { windowDays: 7, spaces: [{ name: 'Work', projects: [ATLAS, FIRE] }, { name: 'Life', projects: [LIFE] }] };

section('settings');
test('defaults, trims and accepts project URLs', () => {
    assert.deepEqual(normalizeSettings({}), { windowDays: 7, spaces: [] });
    const s = normalizeSettings({ windowDays: '3', spaces: [{ projects: [{ project: 'https://github.com/orgs/scs/projects/4' }, { repo: ' me/x ' }] }] });
    assert.equal(s.windowDays, 3);
    assert.deepEqual(s.spaces[0].projects.map(p => [p.name, p.project, p.repo]), [['orgs/scs/projects/4', 'orgs/scs/projects/4', ''], ['me/x', '', 'me/x']]);
});
test('rejects bad shapes', () => {
    for (const bad of [{ windowDays: -1 }, { windowDays: 'x' }, { spaces: {} }, { spaces: [{}] },
        { spaces: [{ projects: [{ name: 'x' }] }] }, { spaces: [{ projects: [{ repo: 'x' }] }] }, { spaces: [{ projects: [{ project: 'x/4' }] }] }]) {
        assert.throws(() => normalizeSettings(bad), undefined, JSON.stringify(bad));
    }
});
test('store: missing or broken settings load as defaults', () => {
    const storage = fakeStorage({ juggler_settings: '{oops' });
    assert.equal(createSettingsStore(storage).load().windowDays, 7);
    assert.equal(createSettingsStore(fakeStorage()).exists(), false);
});

test('reading from GitHub only adds projects no space has', () => {
    const spaces = [{ name: 'Mine', projects: [ATLAS, LIFE] }];
    assert.deepEqual(addMissingProjects(spaces, [ATLAS, FIRE], 'New'), [...spaces, { name: 'New', projects: [FIRE] }]);
    assert.equal(addMissingProjects(spaces, [LIFE], 'New'), spaces);
});

section('capture');
test('title, project and time in any order', () => {
    const got = parseCapture('Fix #stew the gate !fri', PROJECTS, TODAY);
    assert.deepEqual(got, { title: 'Fix the gate', project: ATLAS, when: '2026-12-25', ambiguous: [] });
});
test('plain words and unknown marks stay in the title', () => {
    const got = parseCapture('decide what to do next #42 !wow', PROJECTS, TODAY);
    assert.deepEqual(got, { title: 'decide what to do next #42 !wow', project: null, when: '', ambiguous: [] });
});
test('a # that fits several projects is reported, not guessed', () => {
    const got = parseCapture('map it #atlas', PROJECTS, TODAY);
    assert.equal(got.project, null);
    assert.deepEqual(got.ambiguous, [ATLAS, FIRE]);
});
test('a tag or exact name beats a partial match', () => {
    assert.deepEqual(matchProjects('atlas', [ATLAS, { ...FIRE, tag: 'atlas' }]), [{ ...FIRE, tag: 'atlas' }]);
    assert.deepEqual(matchProjects('home', PROJECTS), [LIFE]);
    assert.deepEqual(matchProjects('stewardship-atlas', PROJECTS), [ATLAS]);
});
test('issue links and references', () => {
    assert.deepEqual(parseIssueRef('https://github.com/a/b.c/issues/12#issuecomment-1'), { repo: 'a/b.c', number: 12 });
    assert.deepEqual(parseIssueRef('a/b#3'), { repo: 'a/b', number: 3 });
    for (const t of ['fix a/b#3 now', 'https://github.com/a/b/pull/3', '']) assert.equal(parseIssueRef(t), null);
});

section('views');
const issue = (id, when, extra = {}) => ({ id, kind: 'issue', title: id, when, repo: 'scs/internal', epic: null, projectPaths: [ATLAS.project], ...extra });
const ids = (list) => list.map(i => i.id);
test('Next keeps plan order; dates only decide what joins it', () => {
    const items = [issue('n1', 'next'), issue('d7', '2026-12-27'), issue('d8', '2026-12-28'), issue('late', '2026-12-01'), issue('s', 'someday'), issue('n2', 'next')];
    const v = buildViews(items, { today: TODAY, windowDays: 7 });
    assert.deepEqual(ids(v.next), ['n1', 'd7', 'late', 'n2']);
    assert.deepEqual(ids(v.upcoming), ['d8']);
    assert.deepEqual(ids(v.someday), ['s']);
});
test('the window is configurable; 0 means due today or overdue', () => {
    const items = [issue('today', TODAY), issue('tomorrow', '2026-12-21')];
    assert.deepEqual(ids(buildViews(items, { today: TODAY, windowDays: 0 }).next), ['today']);
});
test('every item is in exactly one of next, upcoming and someday; drafts are also in the inbox', () => {
    const items = [issue('a', 'next'), { id: 'draft', kind: 'draft', title: 'd', when: 'next' }, issue('b', 'someday'), issue('c', '2030-01-01')];
    const v = buildViews(items, { today: TODAY, windowDays: 7 });
    assert.deepEqual([...ids(v.next), ...ids(v.upcoming), ...ids(v.someday)].sort(), ['a', 'b', 'c', 'draft']);
    assert.deepEqual(ids(v.inbox), ['draft']);
});
test('Upcoming is by date', () => {
    const items = [issue('b', '2027-03-01'), issue('a', '2027-02-01')];
    assert.deepEqual(ids(buildViews(items, { today: TODAY, windowDays: 7 }).upcoming), ['a', 'b']);
});
test('a dragged item lands after the one above it, or just before the next at the top', () => {
    const items = ['s1', 'n1', 's2', 'n2', 'n3'].map(id => issue(id, id[0] === 'n' ? 'next' : 'someday'));
    assert.equal(afterIdFor(items, ['n1', 'n3', 'n2'], 'n3'), 'n1');
    assert.equal(afterIdFor(items, ['n3', 'n1', 'n2'], 'n3'), 's1');
    assert.equal(afterIdFor(items, ['s2', 's1'], 's2'), null);
    assert.equal(afterIdFor(items, ['n2', 'n1', 'n3'], 'n1'), 'n2');
    assert.equal(afterIdFor([issue('a', 'next'), issue('b', 'next')], ['b', 'a'], 'b'), null);
});
test('groups by space, project and epic; unlisted ones go to Other', () => {
    const epic = { id: 'E', title: 'LIDAR' };
    const got = groupByProject([issue('x', 'next', { epic }), issue('y', 'next'), issue('z', 'next', { repo: 'me/juggler', projectPaths: [] }),
        issue('o', 'next', { repo: 'q/r', projectPaths: [] })], SETTINGS);
    assert.deepEqual(got.map(s => [s.space, s.projects.map(p => [p.name, p.groups.map(g => [g.epic?.title ?? null, ids(g.items)])])]), [
        ['Work', [['Stewardship Atlas', [[null, ['y']], ['LIDAR', ['x']]]]]],
        ['Life', [['Personal', [[null, ['z']]]]]],
        ['Other', [['q/r', [[null, ['o']]]]]],
    ]);
});

section('store');
test('recent changes survive a list that does not show them yet, then expire', () => {
    let t = 1000000;
    const store = createItemStore({ storage: fakeStorage(), now: () => t });
    store.setLoaded([issue('a', 'next'), issue('b', 'next')]);
    store.put(issue('new', 'next'));
    store.put(issue('a', 'someday'));
    store.remove('b');
    t += 3000;
    store.setLoaded([issue('a', 'next'), issue('b', 'next')]);
    assert.deepEqual(store.items().map(i => [i.id, i.when]), [['a', 'someday'], ['new', 'next']]);
    t += RECENT_MS;
    store.setLoaded([issue('b', 'next')]);
    assert.deepEqual(ids(store.items()), ['b']);
});
test('the list is there on the next visit', () => {
    const storage = fakeStorage();
    createItemStore({ storage }).put(issue('a', 'next'));
    assert.deepEqual(ids(createItemStore({ storage }).items()), ['a']);
    assert.deepEqual(createItemStore({ storage: fakeStorage({ juggler_cache: 'junk' }) }).items(), []);
});

test('a new order survives a list that lags, keeps new items last, then expires', () => {
    let t = 1000000;
    const storage = fakeStorage();
    const store = createItemStore({ storage, now: () => t });
    const lagging = ['a', 'b', 'c'].map(id => issue(id, 'next'));
    store.setLoaded(lagging);
    store.move('a', 'b');
    store.move('b', null);
    store.move('c', null);
    assert.deepEqual(ids(store.items()), ['c', 'b', 'a']);
    t += 3000;
    const reloaded = createItemStore({ storage, now: () => t });
    reloaded.setLoaded([issue('new', 'next'), ...lagging]);
    assert.deepEqual(ids(reloaded.items()), ['c', 'b', 'a', 'new']);
    t += RECENT_MS;
    reloaded.setLoaded(lagging);
    assert.deepEqual(ids(reloaded.items()), ['a', 'b', 'c']);
});

section('timer');
test('survives a reload and stops once', () => {
    let t = 0;
    const storage = fakeStorage();
    createTimer({ storage, now: () => t }).start({ itemId: 'a', issueId: 'I', label: 'r/r#1 a', title: 'a' });
    t = 1800000;
    const reloaded = createTimer({ storage, now: () => t });
    assert.throws(() => reloaded.start({ itemId: 'b' }));
    assert.equal(reloaded.elapsedMs(), 1800000);
    assert.equal(reloaded.stop().hours, 0.5);
    assert.equal(reloaded.stop(), null);
});

section('pomodorify import');
test('finds issues with new hours, ignores local tasks, and stays quiet once seen', () => {
    const totals = { 'a/b#3 Fix it': 1, 'Reading': 2, 'a/b#4': 1 };
    const imports = createPomodorifyImport({ getTotals: () => totals, storage: fakeStorage() });
    assert.deepEqual(imports.newIssues().map(i => [i.repo, i.number]), [['a/b', 3], ['a/b', 4]]);
    for (const i of imports.newIssues()) imports.markSeen(i.label);
    assert.deepEqual(imports.newIssues(), []);
    totals['a/b#3 Fix it'] = 1.5;
    assert.deepEqual(imports.newIssues().map(i => i.number), [3]);
});

section('own storage');
test("uses the track app's token until Juggler has its own, and never writes it", () => {
    const raw = fakeStorage({ track_github_token: 'theirs', track_github_pending: '[1]' });
    const storage = createJugglerStorage(raw);
    const settings = createGithubSettings(storage);
    assert.equal(settings.getToken(), 'theirs');
    settings.setToken('mine');
    assert.equal(settings.getToken(), 'mine');
    settings.clearToken();
    assert.equal(settings.getToken(), '');
    assert.equal(storage.getItem('track_github_pending'), null);
    storage.setItem('track_github_pending', '[2]');
    storage.removeItem('track_github_pending');
    assert.deepEqual(raw.data, { track_github_token: 'theirs', track_github_pending: '[1]', juggler_github_token: '' });
});

section('session log');
const at = (h, m) => new Date(2026, 11, 20, h, m).getTime();
const work = { space: 'SCS', project: 'internal', task: 'Sites', issue: 'scs/internal#246' };
test('records a session with its parts and local times', () => {
    const storage = fakeStorage();
    createSessionLog(storage).add({ ...work, startMs: at(16, 35), endMs: at(17, 3), hours: 0.46 });
    assert.deepEqual(createSessionLog(storage).list(), [{ ...work, start: '2026-12-20T16:35', end: '2026-12-20T17:03', hours: 0.46 }]);
});
test('ignores empty sessions and corrupt data; two open pages both keep their sessions', () => {
    const storage = fakeStorage({ juggler_sessions: '{bad' });
    const [a, b] = [createSessionLog(storage), createSessionLog(storage)];
    a.add({ ...work, task: '', startMs: 0, endMs: 1, hours: 1 });
    a.add({ ...work, startMs: 0, endMs: 1, hours: 0 });
    assert.deepEqual(a.list(), []);
    a.add({ ...work, startMs: 0, endMs: 1, hours: 1 });
    b.add({ ...work, startMs: 0, endMs: 1, hours: 2 });
    assert.equal(a.list().length, 2);
});
test('clearing a space leaves the others', () => {
    const log = createSessionLog(fakeStorage());
    for (const space of ['SCS', 'Personal']) log.add({ ...work, space, startMs: 0, endMs: 1, hours: 1 });
    log.clearSpace('SCS');
    assert.deepEqual(log.list().map(s => s.space), ['Personal']);
    assert.deepEqual(log.inSpace('SCS'), []);
});
test('totals add up per task; a renamed issue is one task, same-named tasks are not', () => {
    const s = (extra, hours) => ({ ...work, ...extra, hours });
    const sessions = [s({ task: 'Old name' }, 1), s({}, 0.5), s({ issue: '' }, 2), s({ project: 'atlas', issue: 'scs/atlas#1' }, 4)];
    assert.deepEqual(totalsByTask(sessions).map(t => [t.project, t.task, t.hours]), [['atlas', 'Sites', 4], ['internal', 'Sites', 1.5], ['internal', 'Sites', 2]]);
    assert.equal(describeSessions(sessions), '7.50 h across 3 tasks');
});
test('exports one row per session', () => {
    const session = { ...work, task: 'Fix "a", b', start: 'S', end: 'E', hours: 1.005 };
    assert.equal(sessionsToCsv([session]).split('\r\n')[1], 'SCS,internal,"Fix ""a"", b",scs/internal#246,S,E,1.00');
    assert.deepEqual(JSON.parse(sessionsToJson([session])), [session]);
});

section('space');
test('URL, then remembered, then first; unknown names are ignored', () => {
    assert.equal(chooseSpace(SETTINGS, 'life', 'Work'), 'Life');
    assert.equal(chooseSpace(SETTINGS, null, 'Life'), 'Life');
    assert.equal(chooseSpace(SETTINGS, 'nope', 'gone'), 'Work');
    assert.equal(chooseSpace({ spaces: [] }, 'x', null), '');
    assert.deepEqual(projectsIn(SETTINGS, 'Life'), [LIFE]);
    assert.deepEqual(projectsIn(SETTINGS, ''), []);
});
test('where a to-do is logged', () => {
    const both = { windowDays: 7, spaces: [{ name: 'A', projects: [LIFE] }, { name: 'B', projects: [LIFE] }] };
    const mine = issue('x', 'next', { repo: 'me/juggler', projectPaths: [] });
    assert.deepEqual(placeOf(mine, SETTINGS, 'Work'), { space: 'Life', project: 'Personal' });
    assert.deepEqual(placeOf(mine, both, 'B'), { space: 'B', project: 'Personal' });
    assert.deepEqual(placeOf({ kind: 'draft' }, SETTINGS, 'Life'), { space: 'Life', project: '' });
    assert.deepEqual(placeOf(issue('y', 'next', { repo: 'q/r', projectPaths: [] }), SETTINGS, 'Life'), { space: '', project: 'r' });
});
test('the space and settings entry of a to-do, for the tomato', () => {
    const mine = issue('x', 'next', { repo: 'me/juggler', projectPaths: [] });
    assert.deepEqual(placeEntryOf(mine, SETTINGS, 'Work'), { space: 'Life', entry: LIFE });
    assert.deepEqual(placeEntryOf({ kind: 'draft' }, SETTINGS, 'Work'), { space: 'Work', entry: null });
    assert.deepEqual(placeEntryOf(issue('y', 'next', { repo: 'q/r', projectPaths: [] }), SETTINGS, 'Life'), { space: '', entry: null });
});

section('track page picker');
test('issue names are titles, made unique only when needed', () => {
    const i = (id, title, number, repo = 'o/a') => ({ id, title, number, repo });
    const names = issueNames([i('1', 'Solo', 1), i('2', 'Twin', 2), i('3', 'twin', 3), i('4', 'Trip', 4), i('5', 'Trip', 4, 'o/b')]);
    assert.deepEqual([...names.values()], ['Solo', 'Twin #2', 'twin #3', 'Trip a#4', 'Trip b#4']);
});
test("Juggler's issues come first in list order, and every issue appears once", () => {
    const issues = ['a', 'b', 'c', 'd'].map(id => ({ id }));
    const items = [issue('1', 'someday', { issueId: 'a' }), issue('2', 'next', { issueId: 'c' }), issue('3', 'next', { issueId: 'gone' }), { id: '4', kind: 'draft', when: 'next' }];
    const { mine, others } = splitIssues(issues, items, { today: TODAY, windowDays: 7 });
    assert.deepEqual([ids(mine), ids(others)], [['c', 'a'], ['b', 'd']]);
});

section('plan api');
const CONTENT = { __typename: 'Issue', id: 'I1', number: 7, title: 'T', url: 'u', state: 'OPEN', repository: { nameWithOwner: 'scs/internal' }, parent: null, labels: { nodes: [] }, projectItems: { nodes: [{ project: { resourcePath: '/orgs/scs/projects/4' } }] } };
const PLAN = { id: 'P', whenField: 'F' };

// Replies to each GraphQL call by the first matching substring, and records the calls.
function fakeGithub(replies) {
    const calls = [];
    return {
        calls,
        graphql: async (query, variables = {}) => {
            const hit = Object.keys(replies).find(k => query.includes(k));
            assert.ok(hit, `unexpected query: ${query}`);
            calls.push([hit, variables]);
            const reply = replies[hit];
            if (reply instanceof Error) throw reply;
            return typeof reply === 'function' ? reply(variables) : reply;
        },
    };
}
test('deadline: issue field, then project field, then milestone', () => {
    const field = { issueFieldValues: { nodes: [{}, { value: '2027-01-01', field: { name: 'Start date' } }, { value: '2027-02-01', field: { name: 'Target date' } }] } };
    const project = { projectItems: { nodes: [{ fieldValues: { nodes: [{ date: '2027-03-01', field: { name: 'End date' } }] } }] } };
    const milestone = { milestone: { dueOn: '2027-04-01T00:00:00Z' } };
    assert.equal(issueDeadline({ ...field, ...project, ...milestone }), '2027-02-01');
    assert.equal(issueDeadline({ ...project, ...milestone }), '2027-03-01');
    assert.equal(issueDeadline(milestone), '2027-04-01');
    assert.equal(issueDeadline({ issueFieldValues: null, milestone: null }), '');
});
test('loadItems follows pages and leaves out closed issues and pull requests', async () => {
    const page = (nodes, next) => ({ node: { items: { nodes, pageInfo: { hasNextPage: Boolean(next), endCursor: next } } } });
    const gh = fakeGithub({ 'items(first: 100': ({ after }) => (after ? page([{ id: 'c', content: CONTENT, fieldValueByName: { text: 'next' } }])
        : page([{ id: 'a', content: { __typename: 'DraftIssue', title: 'd' }, fieldValueByName: null },
            { id: 'b', content: { ...CONTENT, state: 'CLOSED' } }, { id: 'pr', content: { __typename: 'PullRequest' } }, { id: 'x', content: null }], 'cur')) });
    const items = await createPlanApi(gh).loadItems(PLAN);
    assert.deepEqual(items.map(i => [i.id, i.kind, i.when]), [['a', 'draft', 'someday'], ['c', 'issue', 'next']]);
    assert.deepEqual(items[1].projectPaths, ['orgs/scs/projects/4']);
});
test('pullIn adds the issue and sets When; move sends the position', async () => {
    const gh = fakeGithub({ addProjectV2ItemById: { addProjectV2ItemById: { item: { id: 'it' } } }, updateProjectV2ItemFieldValue: {}, updateProjectV2ItemPosition: {} });
    const api = createPlanApi(gh);
    assert.equal((await api.pullIn(PLAN, CONTENT, 'someday')).when, 'someday');
    assert.equal(gh.calls.at(-1)[1].v, 'someday');
    await api.move(PLAN, 'it', null);
    assert.deepEqual(gh.calls.at(-1), ['updateProjectV2ItemPosition', { p: 'P', i: 'it', a: null }]);
});
test('triage reports the new issue even if filing it under the project fails', async () => {
    const gh = fakeGithub({
        'repository(owner': { repository: { id: 'R' } },
        convertProjectV2DraftIssueItemToIssue: { convertProjectV2DraftIssueItemToIssue: { item: { id: 'it', content: { ...CONTENT, projectItems: { nodes: [] } } } } },
        'organization(login': new Error('no access'),
    });
    const seen = [];
    const draft = toItem('it', { __typename: 'DraftIssue', title: 'T' }, '2027-01-15');
    await assert.rejects(createPlanApi(gh).triage(draft, ATLAS, null, i => seen.push(i)), /no access/);
    assert.deepEqual(seen.map(i => [i.id, i.kind, i.when]), [['it', 'issue', '2027-01-15']]);
});
const ORG_DATES = { issueFields: { nodes: [{}, { id: 'SD', name: 'Start date' }, { id: 'TD', name: 'Target date' }] } };
const triageGithub = (owner, more = {}) => fakeGithub({
    'issueFields(first': { repository: { owner } },
    'repository(owner': { repository: { id: 'R' } },
    convertProjectV2DraftIssueItemToIssue: { convertProjectV2DraftIssueItemToIssue: { item: { id: 'it', content: { ...CONTENT, body: 'Details' } } } },
    'organization(login': { organization: { projectV2: { id: 'P4' } } },
    addProjectV2ItemById: {}, setIssueFieldValue: {}, updateIssue: {}, ...more,
});
const dated = (when) => toItem('it', { __typename: 'DraftIssue', id: 'D', title: 'T', body: 'Details' }, when);
test('the due line goes last, and stands alone without a description', () => {
    assert.equal(withDue(' Details\n', '2027-01-15'), 'Details\n\nDue: 2027-01-15');
    assert.equal(withDue('', '2027-01-15'), 'Due: 2027-01-15');
});
test('a draft is saved with its description, which can be changed', async () => {
    const gh = fakeGithub({ addProjectV2DraftIssue: { addProjectV2DraftIssue: { projectItem: { id: 'it', content: { id: 'D' } } } }, updateProjectV2ItemFieldValue: {}, updateProjectV2DraftIssue: {} });
    const api = createPlanApi(gh);
    const draft = await api.addDraft(PLAN, 'T', 'next', 'Details');
    assert.equal(gh.calls[0][1].b, 'Details');
    assert.deepEqual([draft.body, draft.draftId, draft.when], ['Details', 'D', 'next']);
    await api.setDraftBody(draft, 'More');
    assert.deepEqual(gh.calls.at(-1), ['updateProjectV2DraftIssue', { d: 'D', b: 'More' }]);
});
test('triage puts a date in Target date, or in the description where there is no such field', async () => {
    const org = triageGithub(ORG_DATES);
    await createPlanApi(org).triage(dated('2027-01-15'), ATLAS);
    assert.deepEqual(org.calls.filter(c => /^(set|update)/.test(c[0])), [['setIssueFieldValue', { i: 'I1', f: 'TD', d: '2027-01-15' }]]);
    const personal = triageGithub({});
    await createPlanApi(personal).triage(dated('2027-01-15'), ATLAS);
    assert.deepEqual(personal.calls.filter(c => /^(set|update)/.test(c[0])), [['updateIssue', { i: 'I1', b: 'Details\n\nDue: 2027-01-15' }]]);
});
test('triage writes no due date for next and someday', async () => {
    for (const when of ['next', 'someday']) {
        const gh = triageGithub(ORG_DATES);
        await createPlanApi(gh).triage(dated(when), ATLAS);
        assert.ok(!gh.calls.some(c => /^(set|update|issueFields)/.test(c[0])));
    }
});
test('a due date that fails is reported, but the issue is still filed', async () => {
    const gh = triageGithub(ORG_DATES, { setIssueFieldValue: new Error('nope') });
    const seen = [];
    await assert.rejects(createPlanApi(gh).triage(dated('2027-01-15'), ATLAS, null, i => seen.push(i)), /was created, but without its due date: nope/);
    assert.ok(seen.at(-1).projectPaths.includes(ATLAS.project));
    assert.ok(gh.calls.some(c => c[0] === 'addProjectV2ItemById'));
});
test('createIssue sends the description, estimate and date together', async () => {
    const create = async (owner, when) => {
        const gh = fakeGithub({ 'mutation($repo': { createIssue: { issue: { id: 'I', number: 1, title: 'T', updatedAt: 'u', repository: { id: 'R', nameWithOwner: 'o/r' } } } }, 'issueFields(first': { repository: { owner } } });
        const issue = await createPlanApi(gh).createIssue({ repoId: 'R', repo: 'o/r', title: 'T', body: 'Details', when, labelIds: ['L'], assigneeIds: [], issueFields: [{ fieldId: 'EH', numberValue: 2 }] });
        assert.deepEqual(issue, { id: 'I', number: 1, title: 'T', updatedAt: 'u', repoId: 'R', repo: 'o/r' });
        const { body, fields } = gh.calls.at(-1)[1];
        return [body, fields.map(f => f.dateValue ?? f.numberValue)];
    };
    assert.deepEqual(await create(ORG_DATES, '2027-01-15'), ['Details', [2, '2027-01-15']]);
    assert.deepEqual(await create({}, '2027-01-15'), ['Details\n\nDue: 2027-01-15', [2]]);
    assert.deepEqual(await create(ORG_DATES, 'next'), ['Details', [2]]);
});
test('a new project needs a name and a repo, and a name its space does not have', () => {
    const s = { windowDays: 7, spaces: [{ name: 'SCS', projects: [{ name: 'Internal', repo: 'o/a' }] }] };
    const ok = { name: 'Fuels', space: 'SCS', repo: 'o/b' };
    assert.equal(checkNewProject(s, ok), '');
    assert.match(checkNewProject(s, { ...ok, name: ' ' }), /name/);
    assert.match(checkNewProject(s, { ...ok, repo: '' }), /repo/);
    assert.match(checkNewProject(s, { ...ok, name: 'internal' }), /already has/);
    assert.match(checkNewProject(s, { ...ok, space: 'Nope' }), /space/);
    assert.equal(checkNewProject(s, { name: 'Internal', newSpace: 'Life', repo: 'o/b' }), '');
    assert.match(checkNewProject(s, { ...ok, newSpace: 'scs' }), /already a space/);
    assert.match(checkNewProject(s, { ...ok, newSpace: '' }), /new space a name/);
});
test('a new project goes last in its space, or in a new space at the end', () => {
    const s = { windowDays: 3, spaces: [{ name: 'A', projects: [{ name: 'x', repo: 'o/x' }] }, { name: 'B', projects: [] }] };
    const entry = { name: 'y', project: 'users/me/projects/9', repo: 'o/y', tag: '' };
    const store = createSettingsStore(fakeStorage());
    const inA = store.save(withNewProject(s, { space: 'A', entry }));
    assert.deepEqual(inA.spaces.map(x => x.projects.map(p => p.name)), [['x', 'y'], []]);
    assert.equal(inA.windowDays, 3);
    const inNew = store.save(withNewProject(s, { newSpace: ' C ', entry }));
    assert.deepEqual(inNew.spaces.map(x => x.name), ['A', 'B', 'C']);
    assert.deepEqual(inNew.spaces[2].projects, [entry]);
});
test("createProject makes a GitHub project for the repo's owner, linked to the repo", async () => {
    const gh = fakeGithub({ 'repository(owner': { repository: { id: 'R', owner: { id: 'ORG' } } }, createProjectV2: { createProjectV2: { projectV2: { resourcePath: '/orgs/scs/projects/9' } } } });
    assert.equal(await createPlanApi(gh).createProject('Fuels', 'scs/internal'), 'orgs/scs/projects/9');
    assert.deepEqual(gh.calls.at(-1), ['createProjectV2', { o: 'ORG', t: 'Fuels', r: 'R' }]);
});
test('getPlan ignores closed and similar titles; a missing When field is added', async () => {
    const reply = (nodes) => fakeGithub({ 'viewer { projectsV2': { viewer: { projectsV2: { nodes } } }, createProjectV2Field: { createProjectV2Field: { projectV2Field: { id: 'F2' } } } });
    assert.equal(await createPlanApi(reply([{ title: PLAN_TITLE, closed: true }, { title: `${PLAN_TITLE} 2` }])).getPlan(), null);
    assert.deepEqual(await createPlanApi(reply([{ id: 'P', url: 'u', title: PLAN_TITLE, closed: false, fields: { nodes: [{ id: 'T', name: 'Title' }, {}] } }])).getPlan(), { id: 'P', url: 'u', whenField: 'F2' });
});
test('done closes an issue and archives a draft', async () => {
    const gh = fakeGithub({ closeIssue: {}, archiveProjectV2Item: {} });
    const api = createPlanApi(gh);
    await api.complete(PLAN, toItem('it', CONTENT, 'next'));
    await api.complete(PLAN, toItem('dr', { __typename: 'DraftIssue', title: 'd' }, 'next'));
    assert.deepEqual(gh.calls, [['closeIssue', { i: 'I1' }], ['archiveProjectV2Item', { p: 'P', i: 'dr' }]]);
});

test('undo reopens an issue and unarchives a draft', async () => {
    const gh = fakeGithub({ reopenIssue: {}, unarchiveProjectV2Item: {} });
    const api = createPlanApi(gh);
    await api.uncomplete(PLAN, toItem('it', CONTENT, 'next'));
    await api.uncomplete(PLAN, toItem('dr', { __typename: 'DraftIssue', title: 'd' }, 'next'));
    assert.deepEqual(gh.calls, [['reopenIssue', { i: 'I1' }], ['unarchiveProjectV2Item', { p: 'P', i: 'dr' }]]);
});

section('Tomato handoff to the track page');
const START = { space: 'Work', projectKey: 'scs/internal', issue: { id: 'I1', number: 3, title: 'Fix', repo: 'scs/internal' } };
test('the start note is read once', () => {
    const storage = fakeStorage();
    leaveStart(START, { storage, now: 1000 });
    assert.deepEqual(takeStart({ storage, now: 2000 }), { ...START, at: 1000 });
    assert.equal(takeStart({ storage, now: 2000 }), null);
    assert.equal(START_KEY in storage.data, false);
});
test('an old, broken or issue-less note is dropped', () => {
    const storage = fakeStorage();
    leaveStart(START, { storage, now: 0 });
    assert.equal(takeStart({ storage, now: START_MAX_AGE_MS + 1 }), null);
    assert.equal(START_KEY in storage.data, false);
    storage.setItem(START_KEY, '{bad');
    assert.equal(takeStart({ storage, now: 0 }), null);
    leaveStart({ space: 'Work', issue: {} }, { storage, now: 0 });
    assert.equal(takeStart({ storage, now: 0 }), null);
    assert.equal(takeStart({ storage: fakeStorage(), now: 0 }), null);
});
test('the playlist is the last one played, else a random one', () => {
    assert.equal(choosePlaylist(['a', 'b', 'c'], 'b', () => 0), 'b');
    assert.equal(choosePlaylist(['a', 'b', 'c'], 'gone', () => 0.99), 'c');
    assert.equal(choosePlaylist(['a', 'b', 'c'], null, () => 0), 'a');
    assert.equal(choosePlaylist([], 'b'), null);
});

for (const run of pending) await run();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
