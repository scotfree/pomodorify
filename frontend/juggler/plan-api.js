// GitHub calls for My plan, the personal Projects v2 project that holds every
// to-do in Juggler. `github` is the track app's API object (createGithubApi).

import { normalizeWhen, isDay } from './when.js';

export const PLAN_TITLE = 'Juggler: My plan';
const WHEN_FIELD = 'When';
const KEEP = { keepalive: true };  // lets a one-request change finish if the page is closing
const DEADLINE_FIELDS = ['deadline', 'due', 'due date', 'target date', 'end date'];

const ISSUE = `id number title url state
    repository { nameWithOwner }
    parent { id title }
    labels(first: 10) { nodes { name } }
    projectItems(first: 10) { nodes { project { resourcePath } } }`;
const DATES = `milestone { dueOn }
    issueFieldValues(first: 50) { nodes { ... on IssueFieldDateValue { value field { ... on IssueFieldDate { name } } } } }
    projectItems(first: 10) { nodes { project { resourcePath }
        fieldValues(first: 30) { nodes { ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } } } } } }`;
// The field list, because asking for a field by a name it doesn't have is an error.
const PLAN = 'id title url closed fields(first: 50) { nodes { ... on ProjectV2Field { id name } } }';

// A to-do. `when` is always 'next', 'someday' or a date.
export function toItem(id, content, when) {
    const base = { id, title: content.title, when: normalizeWhen(when) };
    if (content.__typename === 'DraftIssue') return { ...base, kind: 'draft' };
    return {
        ...base,
        kind: 'issue',
        issueId: content.id,
        number: content.number,
        url: content.url,
        repo: content.repository.nameWithOwner,
        epic: content.parent ? { id: content.parent.id, title: content.parent.title } : null,
        labels: (content.labels?.nodes ?? []).map(l => l.name),
        projectPaths: (content.projectItems?.nodes ?? []).filter(Boolean).map(n => n.project.resourcePath.replace(/^\//, '')),
    };
}

// The deadline an issue already has: an issue field, then a project field, then
// its milestone's due date. '' if none.
export function issueDeadline(issue) {
    const values = [
        ...(issue.issueFieldValues?.nodes ?? []).map(v => ({ name: v?.field?.name, day: v?.value })),
        ...(issue.projectItems?.nodes ?? []).flatMap(n => n?.fieldValues?.nodes ?? [])
            .map(v => ({ name: v?.field?.name, day: v?.date })),
    ];
    const found = values.find(v => DEADLINE_FIELDS.includes(v.name?.toLowerCase()) && v.day);
    const day = String(found?.day ?? issue.milestone?.dueOn ?? '').slice(0, 10);
    return isDay(day) ? day : '';
}

function mostCommon(values) {
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

export function createPlanApi(github) {
    const { graphql } = github;

    async function findPlan() {
        const data = await graphql(`query($q: String!) { viewer { projectsV2(first: 20, query: $q) { nodes { ${PLAN} } } } }`,
            { q: PLAN_TITLE });
        return data.viewer.projectsV2.nodes.find(p => p?.title === PLAN_TITLE && !p.closed) ?? null;
    }

    async function addWhenField(planId) {
        const data = await graphql(`mutation($p: ID!) { createProjectV2Field(input: { projectId: $p, dataType: TEXT, name: "${WHEN_FIELD}" }) {
            projectV2Field { ... on ProjectV2Field { id } } } }`, { p: planId });
        return data.createProjectV2Field.projectV2Field.id;
    }

    const toPlan = async (project) => ({
        id: project.id,
        url: project.url,
        whenField: project.fields.nodes.find(f => f?.name === WHEN_FIELD)?.id ?? await addWhenField(project.id),
    });

    // GitHub's id for a settings entry's 'orgs/x/projects/4'.
    async function projectId(path) {
        const [kind, login, , number] = path.split('/');
        const owner = kind === 'orgs' ? 'organization' : 'user';
        const data = await graphql(`query($l: String!, $n: Int!) { ${owner}(login: $l) { projectV2(number: $n) { id } } }`,
            { l: login, n: Number(number) });
        return data[owner].projectV2.id;
    }

    async function setWhen(plan, itemId, when) {
        await graphql(`mutation($p: ID!, $i: ID!, $f: ID!, $v: String!) {
            updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: { text: $v } }) { clientMutationId } }`,
            { p: plan.id, i: itemId, f: plan.whenField, v: when }, KEEP);
    }

    return {
        setWhen,

        // My plan, or null if it hasn't been created.
        async getPlan() {
            const project = await findPlan();
            return project && toPlan(project);
        },

        async createPlan() {
            const { viewer } = await graphql('query { viewer { id } }');
            const data = await graphql(`mutation($o: ID!, $t: String!) { createProjectV2(input: { ownerId: $o, title: $t }) {
                projectV2 { ${PLAN} } } }`, { o: viewer.id, t: PLAN_TITLE });
            return toPlan(data.createProjectV2.projectV2);
        },

        // Every open to-do. Closed issues and pull requests are left out.
        async loadItems(plan) {
            const items = [];
            let after = null;
            do {
                const data = await graphql(`query($p: ID!, $after: String) { node(id: $p) { ... on ProjectV2 {
                    items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id
                        fieldValueByName(name: "${WHEN_FIELD}") { ... on ProjectV2ItemFieldTextValue { text } }
                        content { __typename ... on DraftIssue { title } ... on Issue { ${ISSUE} } } } } } } }`,
                    { p: plan.id, after });
                const { nodes, pageInfo } = data.node.items;
                for (const n of nodes) {
                    const type = n.content?.__typename;
                    if (type === 'DraftIssue' || (type === 'Issue' && n.content.state === 'OPEN')) {
                        items.push(toItem(n.id, n.content, n.fieldValueByName?.text));
                    }
                }
                after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
            } while (after);
            return items;
        },

        async addDraft(plan, title, when) {
            const data = await graphql(`mutation($p: ID!, $t: String!) { addProjectV2DraftIssue(input: { projectId: $p, title: $t }) {
                projectItem { id } } }`, { p: plan.id, t: title });
            const { id } = data.addProjectV2DraftIssue.projectItem;
            await setWhen(plan, id, when);
            return toItem(id, { __typename: 'DraftIssue', title }, when);
        },

        // Turns a draft into an issue in the project's repo, then files it under the
        // project and epic. The plan item and its When stay. onConverted is called as
        // soon as the issue exists, so a later failure doesn't lose track of it.
        async triage(item, entry, epic = null, onConverted = () => {}) {
            const [owner, name] = entry.repo.split('/');
            const { repository } = await graphql('query($o: String!, $n: String!) { repository(owner: $o, name: $n) { id } }',
                { o: owner, n: name });
            const data = await graphql(`mutation($i: ID!, $r: ID!) { convertProjectV2DraftIssueItemToIssue(input: { itemId: $i, repositoryId: $r }) {
                item { id content { __typename ... on Issue { ${ISSUE} } } } } }`, { i: item.id, r: repository.id });
            let issue = toItem(item.id, data.convertProjectV2DraftIssueItemToIssue.item.content, item.when);
            onConverted(issue);
            if (entry.project) {
                await graphql(`mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: { projectId: $p, contentId: $c }) { item { id } } }`,
                    { p: await projectId(entry.project), c: issue.issueId });
                issue = { ...issue, projectPaths: [...issue.projectPaths, entry.project] };
                onConverted(issue);
            }
            if (epic) {
                await graphql(`mutation($e: ID!, $s: ID!) { addSubIssue(input: { issueId: $e, subIssueId: $s }) { clientMutationId } }`,
                    { e: epic.id, s: issue.issueId });
                issue = { ...issue, epic };
                onConverted(issue);
            }
            return issue;
        },

        // { repo, number } -> the issue with its deadline.
        async getIssue({ repo, number }) {
            const [owner, name] = repo.split('/');
            const data = await graphql(`query($o: String!, $n: String!, $num: Int!) { repository(owner: $o, name: $n) {
                issue(number: $num) { __typename ${ISSUE} ${DATES} } } }`, { o: owner, n: name, num: number });
            return data.repository.issue;
        },

        // Open issues matching some words, in the given owners' repos.
        async searchIssues(words, owners) {
            const q = `is:issue is:open ${owners.map(o => `user:${o}`).join(' ')} ${words}`;
            const data = await graphql(`query($q: String!) { search(type: ISSUE, query: $q, first: 20) {
                nodes { ... on Issue { number title repository { nameWithOwner } } } } }`, { q });
            return data.search.nodes.filter(n => n?.number)
                .map(n => ({ repo: n.repository.nameWithOwner, number: n.number, title: n.title }));
        },

        // Pulls an existing issue in. Its own deadline wins over `fallback`.
        async pullIn(plan, issue, fallback) {
            const when = issueDeadline(issue) || fallback;
            const data = await graphql(`mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: { projectId: $p, contentId: $c }) { item { id } } }`,
                { p: plan.id, c: issue.id });
            const { id } = data.addProjectV2ItemById.item;
            await setWhen(plan, id, when);
            return toItem(id, issue, when);
        },

        // Done: closes the issue. A draft can't be closed, so it's archived in My plan.
        async complete(plan, item) {
            if (item.kind === 'issue') {
                await graphql(`mutation($i: ID!) { closeIssue(input: { issueId: $i, stateReason: COMPLETED }) { clientMutationId } }`,
                    { i: item.issueId }, KEEP);
            } else {
                await graphql(`mutation($p: ID!, $i: ID!) { archiveProjectV2Item(input: { projectId: $p, itemId: $i }) { clientMutationId } }`,
                    { p: plan.id, i: item.id }, KEEP);
            }
        },

        // Takes an item out of My plan. An issue stays as it is on GitHub; a draft is deleted.
        async remove(plan, item) {
            await graphql(`mutation($p: ID!, $i: ID!) { deleteProjectV2Item(input: { projectId: $p, itemId: $i }) { deletedItemId } }`,
                { p: plan.id, i: item.id }, KEEP);
        },

        // First-run settings: a space per GitHub owner with its open projects, each
        // with the repo most of its issues are in, plus your own `juggler` repo if there is one.
        async suggestSpaces() {
            const projects = `projectsV2(first: 30, query: "is:open") { nodes { title closed resourcePath
                items(first: 30) { nodes { content { ... on Issue { repository { nameWithOwner } } } } } } }`;
            const { viewer } = await graphql(`query { viewer { login repository(name: "juggler") { nameWithOwner }
                ${projects} organizations(first: 20) { nodes { login ${projects} } } } }`);
            return [viewer, ...viewer.organizations.nodes].map(owner => ({
                name: owner.login,
                projects: [
                    ...(owner.repository ? [{ name: 'Personal', repo: owner.repository.nameWithOwner }] : []),
                    ...(owner.projectsV2?.nodes ?? []).filter(p => p && !p.closed && p.title !== PLAN_TITLE).map(p => ({
                        name: p.title,
                        project: p.resourcePath.replace(/^\//, ''),
                        repo: mostCommon(p.items.nodes.map(i => i?.content?.repository?.nameWithOwner).filter(Boolean)),
                    })),
                ],
            })).filter(s => s.projects.length > 0);
        },
    };
}
