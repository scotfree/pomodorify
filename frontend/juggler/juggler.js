// Juggler's UI. The logic is in the modules imported here; this file wires it to
// the page. GitHub access, loggers and the clock format come read-only from ../track/.

import { formatClock } from '../track/session.js';
import { createGithubSettings } from '../track/github/settings.js';
import { createGithubApi } from '../track/github/api.js';
import { parseProjectChoice, projectValue } from '../track/github/picker.js';
import { createLocalLogger } from '../track/loggers/local.js';
import { createGithubLogger } from '../track/loggers/github.js';
import { SOMEDAY, localDay, isDay, daysUntil, formatWhen } from './when.js';
import { createSettingsStore, addMissingProjects, allProjects, projectKey, checkNewProject, withNewProject } from './settings.js';
import { parseCapture, parseIssueRef } from './capture.js';
import { buildViews, groupByProject, projectOf, afterIdFor } from './views.js';
import { createItemStore } from './store.js';
import { createJugglerStorage } from './storage.js';
import { createSessionLog } from './session-log.js';
import { SPACE_KEY, chooseSpace, placeOf, placeEntryOf } from './space.js';
import { leaveStart, LAST_PROJECT_KEY } from './handoff.js';
import { createTimer } from './timer.js';
import { createPomodorifyImport } from './pomodorify-import.js';
import { createPlanApi, issueDeadline } from './plan-api.js';
import { createWhenPicker } from './when-picker.js';
import { enhanceSelect } from './combo.js';
import { enableDrag } from './drag.js';

const $ = (id) => document.getElementById(id);
const PLAN_KEY = 'juggler_plan';
const STALE_MS = 60000;      // coming back to the tab reloads a list older than this
const LONG_HOURS = 4;        // Stop asks how much to log beyond this
const UNDO_MS = 10000;       // how long UNDO stays after marking a to-do done
const TRACK_PAGE = 'track/index.html';

const jugglerStorage = createJugglerStorage();
const githubSettings = createGithubSettings(jugglerStorage);
const github = createGithubApi(githubSettings.getToken);
const planApi = createPlanApi(github);
const githubLogger = createGithubLogger({ api: github, getFieldNames: githubSettings.getFieldNames, storage: jugglerStorage });
const sessionLog = createSessionLog();
const settingsStore = createSettingsStore();
const store = createItemStore();
const timer = createTimer();
const pomodorify = createPomodorifyImport({ getTotals: createLocalLogger().getTotals });

let settings = settingsStore.load();
let plan = JSON.parse(localStorage.getItem(PLAN_KEY) || 'null');
let view = 'next';
let captureWhen = SOMEDAY;   // the one picked; a typed !time wins over it
let openItemId = null;
let shownDescription = '';   // the open draft's description as last saved
const unsavedDescriptions = new Map();  // item id -> text GitHub refused, kept for the next try
let loadedAt = 0;
let loading = null;
let leaving = false;         // the page is closing, which makes requests look failed

// --- small helpers ---

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

const setStatus = (text) => { $('status').textContent = text; };

// What to tell the user. An expired or wrong token fails every request with a
// 401, so that also brings back the token field.
function explain(error) {
    if (!/: 401$/.test(error.message)) return error.message;
    $('setup-screen').hidden = false;
    $('setup-token').hidden = false;
    $('setup-plan').hidden = true;
    return 'your GitHub token has expired or is invalid. Paste a new one at the top of the page.';
}

// Runs something that talks to GitHub, reporting a failure. Returns whether it worked.
async function attempt(what, fn) {
    try {
        await fn();
        return true;
    } catch (error) {
        console.error(error);
        setStatus(`${what} failed: ${explain(error)}`);
        return false;
    }
}

// Buttons are off while their action runs, so a double click can't do it twice.
async function busy(button, fn) {
    button.disabled = true;
    try {
        return await fn();
    } finally {
        button.disabled = false;
    }
}

// --- setup and loading ---

function showScreen() {
    const ready = Boolean(githubSettings.getToken() && plan);
    $('setup-screen').hidden = ready;
    $('home-screen').hidden = !ready;
    $('setup-token').hidden = Boolean(githubSettings.getToken());
    $('setup-plan').hidden = !githubSettings.getToken();
}

function setPlan(found) {
    plan = found;
    localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
}

async function connect() {
    if (!githubSettings.getToken()) return showScreen();
    if (!plan) {
        $('setup-screen').hidden = true;  // don't offer to create a plan before looking for one
        setStatus('Looking for your plan on GitHub…');
        const ok = await attempt('Connecting to GitHub', async () => {
            const found = await planApi.getPlan();
            if (found) setPlan(found);
        });
        if (!ok) return;
        setStatus('');
    }
    showScreen();
    if (!plan) return;
    render();
    if (!settingsStore.exists()) await attempt('Reading your projects', suggestSettings);
    await refresh();
}

async function suggestSettings() {
    settings = settingsStore.save({ windowDays: settings.windowDays, spaces: addMissingProjects([], await planApi.suggestProjects(), 'My projects') });
    render();
}

function refresh() {
    loading ??= load().finally(() => { loading = null; });
    return loading;
}

async function load() {
    setStatus('Loading…');
    const startedAt = Date.now();
    const ok = await attempt('Loading (showing the last saved list)', async () => {
        store.setLoaded(await planApi.loadItems(plan), startedAt);
        loadedAt = Date.now();
    });
    render();
    if (!ok) return;
    setStatus('');
    await importFromPomodorify();
    if (githubLogger.pendingCount() > 0) await githubLogger.retryPending();
}

// Issues timed in Pomodorify join Juggler: on their own deadline, else Someday.
async function importFromPomodorify() {
    const added = [];
    for (const found of pomodorify.newIssues()) {
        const known = store.items().some(i => i.repo === found.repo && i.number === found.number);
        const ok = known || await attempt(`Adding ${found.repo}#${found.number}`, async () => {
            const issue = await planApi.getIssue(found);
            if (issue?.state !== 'OPEN') return;
            store.put(await planApi.pullIn(plan, issue, issueDeadline(issue) || SOMEDAY));
            added.push(issue.title);
        });
        if (ok) pomodorify.markSeen(found.label);
    }
    if (added.length === 0) return;
    render();
    setStatus(`Added from Pomodorify: ${added.join(', ')}`);
}

// --- lists ---

function todoRow(item, today, sortable = false) {
    const project = projectOf(item, allProjects(settings));
    const place = item.kind === 'draft' ? 'Inbox' : project?.name ?? item.repo;
    const late = isDay(item.when) && daysUntil(item.when, today) < 0;
    const row = el('div', { className: 'todo' },
        ...(sortable ? [el('button', { className: 'handle', textContent: '⠿', title: 'Drag to sort', ariaLabel: `Move: ${item.title} (arrow keys)` })] : []),
        el('button', { className: 'check', title: 'Done', ariaLabel: `Done: ${item.title}`, onclick: (e) => busy(e.target, () => complete(item)) }),
        el('button', { className: 'open', onclick: () => openItem(item.id) },
            item.title,
            el('span', { className: 'meta' },
                el('span', { className: late ? 'late' : '', textContent: formatWhen(item.when, today) }),
                ['', place, item.epic?.title, ...(item.labels ?? []).map(l => `#${l}`)].filter(t => t != null).join(' · '))),
        el('button', { className: 'go', textContent: '▶\uFE0E', title: 'Start timer', ariaLabel: `Start: ${item.title}`, onclick: () => startTimer(item) }),
        el('button', { className: 'go pomo', title: 'Pomodoro session with music', ariaLabel: `Pomodoro: ${item.title}`, onclick: (e) => busy(e.currentTarget, () => startPomodoro(item)) },
            el('img', { src: 'track/icons/tomato.png', alt: '' })),
    );
    row.dataset.id = item.id;
    return row;
}

function render() {
    if (drag.active()) return;  // drawn again when the drag ends
    const today = localDay();
    const items = store.items();
    const views = buildViews(items, { today, windowDays: settings.windowDays });
    const rows = (list) => list.map(i => todoRow(i, today));
    const sortable = (list) => list.map(i => todoRow(i, today, true));
    const empty = (text) => el('p', { className: 'note', textContent: text });
    const heading = (tag, text, className = '') => el(tag, { textContent: text, className });

    for (const tab of $('tabs').children) {
        tab.classList.toggle('on', tab.dataset.view === view);
        if (tab.dataset.view === 'inbox') tab.textContent = views.inbox.length > 0 ? `Inbox ${views.inbox.length}` : 'Inbox';
    }

    let content;
    if (view === 'next') {
        content = views.next.length > 0 ? sortable(views.next) : [empty('Nothing on your list.')];
        if (views.upcoming.length > 0) content.push(heading('h3', 'Upcoming'), ...rows(views.upcoming));
    } else if (view === 'inbox') {
        content = views.inbox.length > 0 ? sortable(views.inbox) : [empty('Everything has a project.')];
    } else if (view === 'someday') {
        content = views.someday.length > 0 ? sortable(views.someday) : [empty('Nothing parked.')];
    } else {
        content = groupByProject(items, settings).flatMap(({ space, projects }) => [
            heading('h3', space, 'space'),
            ...projects.flatMap(({ name, groups }) => [
                heading('h3', name),
                ...groups.flatMap(g => [...(g.epic ? [heading('h4', g.epic.title)] : []), ...rows(g.items)]),
            ]),
        ]);
        if (content.length === 0) content = [empty('No to-dos in a project yet.')];
    }
    $('list').replaceChildren(...content);
    renderCapture();
    renderTimer();
}

// --- sorting ---

let moves = Promise.resolve();  // one at a time, as each position depends on the last

const drag = enableDrag($('list'), {
    onCancel: () => render(),
    onDrop(id, viewIds) {
        const previous = store.items().map(i => i.id);
        const afterId = afterIdFor(store.items(), viewIds, id);
        store.move(id, afterId);
        render();
        moves = moves.then(async () => {
            const ok = await attempt('Moving', () => planApi.move(plan, id, afterId));
            if (ok || leaving) return;
            store.setOrder(previous);
            render();
        });
    },
});

// --- capture ---

const captureWhenPicker = createWhenPicker($('capture-when'), (when) => { captureWhen = when; renderCapture(); });


const parsedCapture = () => parseCapture($('capture-input').value, allProjects(settings), localDay());

function renderCapture() {
    const { title, project, when, ambiguous } = parsedCapture();
    captureWhenPicker.set(when || captureWhen);
    let place = 'Inbox';
    if (project) place = project.repo ? `new issue in ${project.repo} (${project.name})` : `Inbox: ${project.name} has no repo in Settings`;
    else if (ambiguous.length > 0) place = `Inbox: # fits ${ambiguous.map(p => p.name).join(', ')}`;
    $('capture-preview').textContent = title ? `→ ${place}` : '';
    $('capture-description').hidden = !title && !$('capture-description').value;
}

async function capture(event) {
    event.preventDefault();
    const { title, project, when } = parsedCapture();
    if (!title) return;
    await busy($('capture-button'), async () => {
        const saved = await attempt('Adding', async () => {
            const draft = await planApi.addDraft(plan, title, when || captureWhen, $('capture-description').value.trim());
            store.put(draft);
            $('capture-input').value = '';
            $('capture-description').value = '';
            captureWhen = SOMEDAY;
            render();
            if (project?.repo) await fileIssue(draft, project);
        });
        if (saved) setStatus('');
        render();
    });
    $('capture-input').focus();
}

function putAndRender(item) {
    store.put(item);
    render();
}

// Makes a draft an issue in a project, and remembers the project for the tomato.
async function fileIssue(draft, entry, epic = null) {
    const issue = await planApi.triage(draft, entry, epic, putAndRender);
    localStorage.setItem(LAST_PROJECT_KEY, projectKey(entry));
    return issue;
}

// --- one to-do ---

const itemWhenPicker = createWhenPicker($('item-when'), (when) => changeWhen(store.get(openItemId), when));

function openItem(id) {
    openItemId = id;
    const item = store.get(id);
    if (!item) return;
    const isDraft = item.kind === 'draft';
    $('item-title').textContent = item.title;
    $('item-info').replaceChildren(isDraft ? 'Not in a project yet.'
        : el('a', { href: item.url, target: '_blank', rel: 'noopener', textContent: `${item.repo}#${item.number}` }));
    itemWhenPicker.set(item.when);
    $('item-remove-note').textContent = isDraft ? 'Remove deletes this to-do.' : 'Remove takes it out of Juggler. The issue stays open on GitHub.';
    $('triage-form').hidden = !isDraft;
    if (isDraft) {
        shownDescription = item.body ?? '';
        $('item-description').value = unsavedDescriptions.get(id) ?? shownDescription;
        fillTriageProjects('');
        loadEpics();
    }
    if (!$('item-popup').open) $('item-popup').showModal();
}

// Saves the open draft's description if it was edited: when the popup closes, and
// before the draft becomes an issue. Returns whether it's saved.
async function saveDescription() {
    const item = store.get(openItemId);
    const body = $('item-description').value.trim();
    if (item?.kind !== 'draft' || body === shownDescription.trim()) return true;
    const before = shownDescription;
    shownDescription = body;
    putAndRender({ ...item, body });
    const ok = await attempt('Saving the description', () => planApi.setDraftBody(item, body));
    if (ok) {
        unsavedDescriptions.delete(item.id);
    } else if (!leaving) {
        unsavedDescriptions.set(item.id, body);
        const latest = store.get(item.id);
        if (latest) putAndRender({ ...latest, body: before });
        if (openItemId === item.id) shownDescription = before;
    }
    return ok;
}

// Projects by space. One without a repo can't take new issues, so it isn't offered.
function fillTriageProjects(selected) {
    const groups = settings.spaces.filter(s => s.projects.some(p => p.repo)).map(s => {
        const group = el('optgroup', { label: s.name });
        group.append(...s.projects.filter(p => p.repo).map(p => new Option(p.name, projectKey(p))));
        return group;
    });
    $('triage-project').replaceChildren(new Option('Project', ''), ...groups, new Option('New project…', NEW_PROJECT));
    $('triage-project').value = selected;
}

const triageProject = () => allProjects(settings).find(p => projectKey(p) === $('triage-project').value);

// Epics are an issue type, which only org repos have; a user's come back empty.
async function loadEpics() {
    if ($('triage-project').value === NEW_PROJECT) return openNewProject();
    const entry = triageProject();
    const select = $('triage-epic');
    select.hidden = true;
    select.replaceChildren(new Option('No epic', ''));
    $('triage-note').textContent = entry ? `Creates an issue in ${entry.repo}.` : '';
    if (!entry) return;
    await attempt('Loading epics', async () => {
        const epics = await github.listOrgEpics(entry.repo.split('/')[0]);
        if (triageProject() !== entry) return;  // another project was picked meanwhile
        select.append(...epics.map(e => new Option(e.title, e.id)));
        select.hidden = epics.length === 0;
    });
}

async function triage(event) {
    event.preventDefault();
    const entry = triageProject();
    if (!entry) return;
    const option = $('triage-epic').selectedOptions[0];
    const epic = option?.value ? { id: option.value, title: option.text } : null;
    await busy(event.submitter, async () => {
        if (!await saveDescription()) return;
        const item = store.get(openItemId);
        if (await attempt('Filing', () => fileIssue(item, entry, epic))) setStatus('');
    });
    $('item-popup').close();
}

async function changeWhen(item, when) {
    putAndRender({ ...item, when });
    itemWhenPicker.set(when);  // only this, so a half-typed description stays
    const ok = await attempt('Changing When', () => planApi.setWhen(plan, item.id, when));
    if (!ok && !leaving) putAndRender(item);
}

// Takes an item off the list at once, and puts it back if GitHub refuses.
async function takeOff(what, item, action) {
    store.remove(item.id);
    render();
    const ok = await attempt(what, () => action(plan, item));
    if (!ok && !leaving) putAndRender(item);
    return ok;
}

async function complete(item) {
    if (timer.current()?.itemId === item.id) await stopTimer();
    if (await takeOff('Marking it done', item, planApi.complete)) showUndo(item);
}

// "Done: title · UNDO" for a few seconds. UNDO reopens the issue or unarchives the draft.
let undoTimeout = null;
function showUndo(item) {
    clearTimeout(undoTimeout);
    const undo = el('button', { className: 'quiet-button undo-button', textContent: 'UNDO', onclick: () => busy(undo, async () => {
        clearTimeout(undoTimeout);
        if (await attempt('Undoing', () => planApi.uncomplete(plan, item))) {
            putAndRender(item);
            setStatus(`Back: ${item.title}`);
        }
    }) });
    $('status').replaceChildren(`Done: ${item.title} `, undo);
    undoTimeout = setTimeout(() => { if ($('status').contains(undo)) setStatus(''); }, UNDO_MS);
}

async function removeItem(item) {
    if (item.kind === 'draft' && !confirm(`Delete "${item.title}"?`)) return;
    $('item-popup').close();
    await takeOff('Removing', item, planApi.remove);
}

// --- timer ---

function renderTimer() {
    const running = timer.current();
    $('now-panel').hidden = !running;
    if (!running) return;
    $('now-title').textContent = running.title;
    $('now-clock').textContent = formatClock(timer.elapsedMs());
}

// What the session log needs to know about a to-do.
function workOn(item) {
    const current = chooseSpace(settings, '', localStorage.getItem(SPACE_KEY));
    return { ...placeOf(item, settings, current), issue: item.kind === 'issue' ? `${item.repo}#${item.number}` : '' };
}

async function startTimer(item) {
    if (timer.current()?.itemId === item.id) return;
    if (timer.current()) await stopTimer();
    timer.start({
        itemId: item.id,
        issueId: item.issueId ?? null,
        title: item.title,
        ...workOn(item),
    });
    renderTimer();
    $('now-panel').scrollIntoView({ block: 'nearest' });
}

// Hours to log. A very long run was probably forgotten, so it asks. null = keep running.
function hoursToLog(hours) {
    if (hours < LONG_HOURS) return hours;
    const answer = prompt('That ran a long time. Hours to log (0 for none):', hours.toFixed(2));
    if (answer === null) return null;
    const typed = Number(answer);
    return Number.isFinite(typed) && typed >= 0 ? typed : hours;
}

async function stopTimer() {
    const hours = hoursToLog(timer.elapsedMs() / 3600000);
    if (hours === null) return;
    const stopped = timer.stop();
    renderTimer();
    if (!stopped || hours <= 0) return;
    // A draft may have been made an issue since the start.
    const item = store.get(stopped.itemId);
    const issueId = stopped.issueId ?? item?.issueId ?? null;
    const work = item && (!stopped.issueId || stopped.space === undefined) ? workOn(item) : stopped;
    sessionLog.add({ ...work, task: stopped.title, startMs: stopped.startedAt, endMs: Date.now(), hours });
    if (issueId) {
        const ok = await attempt('Logging to GitHub (it will be retried)', () => githubLogger.log(issueId, hours));
        if (!ok) return;
    }
    setStatus(`Logged ${formatClock(hours * 3600000)} to ${stopped.title}`);
}

// --- Pomodoro session on the track page ---

// The tomato: makes a draft an issue first (in the last project one was made in),
// then opens the track page with the issue and a playlist chosen, ready for START.
async function startPomodoro(item) {
    if (timer.current()) {
        await stopTimer();
        if (timer.current()) return;  // kept running at the "how much to log" question
    }
    const current = chooseSpace(settings, '', localStorage.getItem(SPACE_KEY));
    let issue = item;
    if (item.kind === 'draft') {
        const entry = allProjects(settings).find(p => p.repo && projectKey(p) === localStorage.getItem(LAST_PROJECT_KEY));
        if (!entry) {
            openItem(item.id);
            $('triage-note').textContent = 'Choose a project and CREATE. After that, the tomato files new to-dos there by itself.';
            return;
        }
        if (!await attempt('Filing', async () => { issue = await fileIssue(item, entry); })) return;
    }
    const { space, entry } = placeEntryOf(issue, settings, current);
    leaveStart({
        space: space || current,
        projectKey: entry ? projectKey(entry) : '',
        issue: { id: issue.issueId, number: issue.number, title: issue.title, repo: issue.repo },
    });
    window.location.href = `${TRACK_PAGE}?space=${encodeURIComponent(space || current)}`;
}

// --- pull in an existing issue ---

// The same two dropdowns as Pomodorify's task row: project or repo, then issue.
let pullLists = null;        // { projects, repos }, read once per visit
const pullIssues = new Map();  // project choice -> its open issues
let pulled = null;           // { ref, issue }: the issue chosen (issue null while loading)
let pullWhen = SOMEDAY;
const pullWhenPicker = createWhenPicker($('pull-when'), setPullWhen);
enhanceSelect($('pull-project'));
enhanceSelect($('pull-issue'));

const isHere = (ref) => store.items().some(i => i.repo === ref.repo && i.number === ref.number);
const setPullNote = (text) => { $('pull-note').textContent = text; };

function setPullWhen(when) {
    pullWhen = when;
    pullWhenPicker.set(when);
}

function resetPull() {
    pulled = null;
    $('pull-add-button').disabled = true;
    setPullWhen(SOMEDAY);
    setPullNote('');
}

async function openPull() {
    resetPull();
    $('pull-link').value = '';
    renderPullIssues();
    $('pull-popup').showModal();
    if (pullLists) return;
    setPullNote('Loading projects and repos…');
    try {
        const [projects, repos] = await Promise.all([github.listProjects(), github.listRepos()]);
        pullLists = { projects, repos };
        $('pull-projects').replaceChildren(...projects.map(p => new Option(p.name, projectValue('project', p.id))));
        $('pull-repos').replaceChildren(...repos.map(r => new Option(r.name, projectValue('repo', r.id))));
        setPullNote('');
    } catch (error) {
        setPullNote(`Loading failed: ${explain(error)}`);
    }
}

function renderPullIssues() {
    const issues = pullIssues.get($('pull-project').value);
    $('pull-issue').hidden = !issues;
    $('pull-issue').replaceChildren(new Option(issues?.length === 0 ? 'No open issues' : 'Issue', ''), ...(issues ?? []).map(i => {
        const here = isHere(i);
        const option = new Option(`#${i.number} ${i.title}${here ? ' (already here)' : ''}`, `${i.repo}#${i.number}`);
        option.disabled = here;
        return option;
    }));
}

async function loadPullIssues() {
    const value = $('pull-project').value;
    const { kind, id } = parseProjectChoice(value);
    resetPull();
    renderPullIssues();
    if (kind === 'none' || pullIssues.has(value)) return;
    setPullNote('Loading issues…');
    try {
        const issues = kind === 'project' ? await github.listProjectIssues(id) : await github.listRepoIssues(id);
        pullIssues.set(value, issues);
        if ($('pull-project').value !== value) return;  // another was picked meanwhile
        setPullNote('');
        renderPullIssues();
    } catch (error) {
        setPullNote(`Loading failed: ${explain(error)}`);
    }
}

// Reads the chosen issue, to start from its own deadline if it has one.
async function choosePull(ref) {
    resetPull();
    if (!ref) return;
    if (isHere(ref)) return setPullNote(`${ref.repo}#${ref.number} is already here.`);
    const choice = { ref, issue: null };
    pulled = choice;
    setPullNote('Reading the issue…');
    try {
        const issue = await planApi.getIssue(ref);
        if (pulled !== choice) return;  // another was picked meanwhile
        if (issue.state !== 'OPEN') return setPullNote(`${issue.title} is closed.`);
        choice.issue = issue;
        const deadline = issueDeadline(issue);
        if (deadline) setPullWhen(deadline);
        setPullNote(`${issue.title}${deadline ? ` · its deadline is ${deadline}` : ''}`);
        $('pull-add-button').disabled = false;
    } catch (error) {
        if (pulled === choice) setPullNote(`Reading failed: ${explain(error)}`);
    }
}

async function pullIn(event) {
    event.preventDefault();
    if (!pulled?.issue) return;
    const { issue } = pulled;
    $('pull-add-button').disabled = true;
    try {
        const item = await planApi.pullIn(plan, issue, pullWhen);
        putAndRender(item);
        resetPull();
        $('pull-link').value = '';
        renderPullIssues();
        setPullNote(`Added: ${item.title} (${formatWhen(item.when, localDay())})`);
    } catch (error) {
        $('pull-add-button').disabled = false;
        setPullNote(`Adding failed: ${explain(error)}`);
    }
}

// --- new project (from the Inbox popup's Project list) ---

const NEW_PROJECT = '__new_project';
const NEW_SPACE = '__new_space';
const CREATE_GITHUB_PROJECT = '__create';
let projectChoices = null;  // { repos, projects }, read once per visit
enhanceSelect($('project-repo'));
enhanceSelect($('project-github'));

const setProjectNote = (text) => { $('project-note').textContent = text; };

async function openNewProject() {
    const current = chooseSpace(settings, '', localStorage.getItem(SPACE_KEY));
    for (const id of ['project-name', 'project-new-space', 'project-tag']) $(id).value = '';
    $('project-space').replaceChildren(...settings.spaces.map(s => new Option(s.name, s.name)), new Option('New space…', NEW_SPACE));
    $('project-space').value = current || NEW_SPACE;
    showNewSpace();
    setProjectNote('');
    fillProjectChoices();
    $('project-popup').showModal();
    $('project-name').focus();
    if (projectChoices) return;
    setProjectNote('Loading repos and projects…');
    try {
        const [repos, projects] = await Promise.all([github.listRepos(), planApi.suggestProjects()]);
        projectChoices = { repos, projects: projects.filter(p => p.project) };
        setProjectNote('');
        fillProjectChoices();
    } catch (error) {
        setProjectNote(`Loading failed: ${explain(error)}`);
    }
}

function fillProjectChoices() {
    const { repos = [], projects = [] } = projectChoices ?? {};
    $('project-repo').replaceChildren(new Option('Repo for its issues', ''), ...repos.map(r => new Option(r.name, r.name)));
    $('project-github').replaceChildren(new Option('New GitHub project, same name', CREATE_GITHUB_PROJECT),
        ...projects.map(p => new Option(`Existing: ${p.name}`, p.project)));
    for (const id of ['project-repo', 'project-github']) $(id).dispatchEvent(new Event('change'));
}

function showNewSpace() {
    $('project-new-space').hidden = $('project-space').value !== NEW_SPACE;
}

// An existing GitHub project suggests the repo most of its issues are in.
function onGithubProjectChange() {
    const found = projectChoices?.projects.find(p => p.project === $('project-github').value);
    if (found?.repo && !$('project-repo').value) {
        $('project-repo').value = found.repo;
        $('project-repo').dispatchEvent(new Event('change'));
    }
}

async function createProject(event) {
    event.preventDefault();
    const isNewSpace = $('project-space').value === NEW_SPACE;
    const choice = {
        name: $('project-name').value.trim(),
        repo: $('project-repo').value,
        ...(isNewSpace ? { newSpace: $('project-new-space').value.trim() } : { space: $('project-space').value }),
    };
    const problem = checkNewProject(settings, choice);
    if (problem) return setProjectNote(problem);
    await busy($('project-create-button'), async () => {
        const linked = $('project-github').value;
        let project = linked;
        if (linked === CREATE_GITHUB_PROJECT) {
            setProjectNote('Creating the GitHub project…');
            try {
                project = await planApi.createProject(choice.name, choice.repo);
            } catch (error) {
                return setProjectNote(`Creating it failed: ${explain(error)}`);
            }
        }
        const entry = { name: choice.name, tag: $('project-tag').value.trim(), project, repo: choice.repo };
        try {
            settings = settingsStore.save(withNewProject(settings, { ...choice, entry }));
        } catch (error) {
            return setProjectNote(`Not saved: ${error.message}`);
        }
        if (projectChoices && linked === CREATE_GITHUB_PROJECT) {
            projectChoices.projects.push({ name: choice.name, project, repo: choice.repo });
        }
        $('project-popup').close();
        fillTriageProjects(projectKey(entry));
        loadEpics();
        render();
    });
}

// Closing without creating leaves the Inbox popup's Project list as it was.
$('project-popup').addEventListener('close', () => {
    if ($('triage-project').value === NEW_PROJECT) {
        $('triage-project').value = '';
        loadEpics();
    }
});

// --- settings ---

function openSettings() {
    $('settings-window').value = settings.windowDays;
    $('settings-spaces').value = JSON.stringify(settings.spaces, null, 2);
    $('settings-error').textContent = '';
    if (!$('settings-popup').open) $('settings-popup').showModal();
}

function saveSettings(event) {
    event.preventDefault();
    try {
        settings = settingsStore.save({
            windowDays: $('settings-window').value,
            spaces: JSON.parse($('settings-spaces').value || '[]'),
        });
        $('settings-popup').close();
        render();
    } catch (error) {
        $('settings-error').textContent = `Not saved: ${error.message}`;
    }
}

// Fills the box only; nothing changes until SAVE.
async function suggestIntoBox() {
    try {
        const spaces = JSON.parse($('settings-spaces').value || '[]');
        const all = addMissingProjects(spaces, await planApi.suggestProjects(), 'New from GitHub');
        $('settings-spaces').value = JSON.stringify(all, null, 2);
        $('settings-error').textContent = all === spaces ? 'Nothing new on GitHub.'
            : 'Added a space at the end, "New from GitHub". Sort it out, then SAVE.';
    } catch (error) {
        $('settings-error').textContent = `Reading failed: ${explain(error)}`;
    }
}

function forgetToken() {
    if (!confirm('Forget the GitHub token? Pomodorify keeps its own.')) return;
    githubSettings.clearToken();
    $('settings-popup').close();
    showScreen();
}

// --- wiring ---

$('token-form').addEventListener('submit', (event) => {
    event.preventDefault();
    githubSettings.setToken($('token-input').value);
    $('token-input').value = '';
    connect();
});
$('create-plan-button').addEventListener('click', (e) => busy(e.target, async () => {
    if (await attempt('Creating your plan', async () => setPlan(await planApi.createPlan()))) await connect();
}));
$('capture-form').addEventListener('submit', capture);
$('capture-input').addEventListener('input', renderCapture);
$('pull-button').addEventListener('click', openPull);
$('pull-form').addEventListener('submit', pullIn);
$('pull-project').addEventListener('change', loadPullIssues);
$('pull-issue').addEventListener('change', () => choosePull(parseIssueRef($('pull-issue').value)));
$('pull-link').addEventListener('input', () => { const ref = parseIssueRef($('pull-link').value); if (ref) choosePull(ref); });
$('tabs').addEventListener('click', (e) => { if (e.target.dataset.view) { view = e.target.dataset.view; render(); } });
$('refresh-button').addEventListener('click', refresh);
$('settings-button').addEventListener('click', openSettings);
$('settings-form').addEventListener('submit', saveSettings);
$('suggest-button').addEventListener('click', (e) => busy(e.target, suggestIntoBox));
$('forget-token-button').addEventListener('click', forgetToken);
$('triage-form').addEventListener('submit', triage);
$('triage-project').addEventListener('change', loadEpics);
$('project-form').addEventListener('submit', createProject);
$('project-space').addEventListener('change', showNewSpace);
$('project-github').addEventListener('change', onGithubProjectChange);
$('project-cancel-button').addEventListener('click', () => $('project-popup').close());
$('item-popup').addEventListener('close', saveDescription);
$('item-start-button').addEventListener('click', () => { $('item-popup').close(); startTimer(store.get(openItemId)); });
$('item-close-button').addEventListener('click', () => $('item-popup').close());
$('item-remove-button').addEventListener('click', () => removeItem(store.get(openItemId)));
$('now-stop-button').addEventListener('click', stopTimer);

// Popups close on a click outside (Esc is built in).
for (const popup of document.querySelectorAll('dialog')) {
    popup.addEventListener('click', (e) => {
        const box = popup.getBoundingClientRect();
        const outside = e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
        if (e.target === popup && outside) popup.close();
    });
}

// "n" jumps to quick entry.
document.addEventListener('keydown', (e) => {
    if (e.key !== 'n' || e.metaKey || e.ctrlKey || e.altKey || !plan) return;
    if (e.target.closest('input, textarea, select') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    $('capture-input').focus();
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && plan && githubSettings.getToken() && Date.now() - loadedAt > STALE_MS) refresh();
});
window.addEventListener('pagehide', () => { leaving = true; });
window.addEventListener('pageshow', () => { leaving = false; });
setInterval(renderTimer, 1000);
connect();
