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

// A description with the due date as its last line, for repos without a date field.
export const withDue = (body, day) => [String(body ?? '').trim(), `Due: ${day}`].filter(Boolean).join('\n\n');

// A to-do. `when` is always 'next', 'someday' or a date.
export function toItem(id, content, when) {
    const base = { id, title: content.title, when: normalizeWhen(when) };
    if (content.__typename === 'DraftIssue') return { ...base, kind: 'draft', draftId: content.id, body: content.body ?? '' };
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

    async function repoId(repo) {
        const [owner, name] = repo.split('/');
        const data = await graphql('query($o: String!, $n: String!) { repository(owner: $o, name: $n) { id } }', { o: owner, n: name });
        return data.repository.id;
    }

    // The id of the org's due date field ("Target date" and the like), which its issues
    // all have. null if there's none, as in a personal repo.
    async function dueFieldId(repo) {
        const [owner, name] = repo.split('/');
        const data = await graphql(`query($o: String!, $n: String!) { repository(owner: $o, name: $n) { owner { ... on Organization {
            issueFields(first: 50) { nodes { ... on IssueFieldDate { id name } } } } } } }`, { o: owner, n: name });
        const fields = (data.repository.owner?.issueFields?.nodes ?? []).filter(f => f?.id);
        for (const wanted of DEADLINE_FIELDS) {
            const field = fields.find(f => f.name.toLowerCase() === wanted);
            if (field) return field.id;
        }
        return null;
    }

    // Puts a due date on an issue: in the org's date field, else in the description.
    async function setDue(issueId, repo, body, day) {
        const field = await dueFieldId(repo);
        if (field) {
            await graphql(`mutation($i: ID!, $f: ID!, $d: String!) {
                setIssueFieldValue(input: { issueId: $i, issueFields: [{ fieldId: $f, dateValue: $d }] }) { clientMutationId } }`,
                { i: issueId, f: field, d: day });
        } else {
            await graphql('mutation($i: ID!, $b: String!) { updateIssue(input: { id: $i, body: $b }) { clientMutationId } }',
                { i: issueId, b: withDue(body, day) });
        }
    }

    async function setWhen(plan, itemId, when) {
        await graphql(`mutation($p: ID!, $i: ID!, $f: ID!, $v: String!) {
            updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: { text: $v } }) { clientMutationId } }`,
            { p: plan.id, i: itemId, f: plan.whenField, v: when }, KEEP);
    }

    return {
        setWhen,
        projectId,
        repoId,

        // A new GitHub project owned by the repo's owner (an org or you), linked to the
        // repo. Returns its path for the settings: 'orgs/x/projects/9'.
        async createProject(title, repo) {
            const [owner, name] = repo.split('/');
            const data = await graphql('query($o: String!, $n: String!) { repository(owner: $o, name: $n) { id owner { id } } }', { o: owner, n: name });
            const { id, owner: { id: ownerId } } = data.repository;
            const made = await graphql(`mutation($o: ID!, $t: String!, $r: ID!) { createProjectV2(input: { ownerId: $o, title: $t, repositoryId: $r }) {
                projectV2 { resourcePath } } }`, { o: ownerId, t: title, r: id });
            return made.createProjectV2.projectV2.resourcePath.replace(/^\//, '');
        },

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
                        content { __typename ... on DraftIssue { id title body } ... on Issue { ${ISSUE} } } } } } } }`,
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

        async addDraft(plan, title, when, body = '') {
            const data = await graphql(`mutation($p: ID!, $t: String!, $b: String) { addProjectV2DraftIssue(input: { projectId: $p, title: $t, body: $b }) {
                projectItem { id content { ... on DraftIssue { id } } } } }`, { p: plan.id, t: title, b: body });
            const { id, content } = data.addProjectV2DraftIssue.projectItem;
            await setWhen(plan, id, when);
            return toItem(id, { __typename: 'DraftIssue', id: content.id, title, body }, when);
        },

        async setDraftBody(item, body) {
            await graphql('mutation($d: ID!, $b: String!) { updateProjectV2DraftIssue(input: { draftIssueId: $d, body: $b }) { clientMutationId } }',
                { d: item.draftId, b: body });
        },

        // Creates an issue with its description and due date in one request, so it can't
        // end up without them. input: { repoId, repo, title, body, when, issueTypeId?,
        // parentIssueId?, projectId?, labelIds, assigneeIds, issueFields }. Returns the
        // same shape as the track app's createIssue.
        async createIssue(input) {
            const due = isDay(input.when) ? input.when : '';
            const field = due && await dueFieldId(input.repo);
            const data = await graphql(`mutation($repo: ID!, $title: String!, $body: String, $type: ID, $parent: ID,
                    $projects: [ID!], $labels: [ID!], $assignees: [ID!], $fields: [IssueFieldCreateOrUpdateInput!]) {
                createIssue(input: { repositoryId: $repo, title: $title, body: $body, issueTypeId: $type, parentIssueId: $parent,
                    projectV2Ids: $projects, labelIds: $labels, assigneeIds: $assignees, issueFields: $fields }) {
                    issue { id number title updatedAt repository { id nameWithOwner } } } }`, {
                repo: input.repoId,
                title: input.title,
                body: due && !field ? withDue(input.body, due) : input.body,
                type: input.issueTypeId || null,
                parent: input.parentIssueId || null,
                projects: input.projectId ? [input.projectId] : null,
                labels: input.labelIds,
                assignees: input.assigneeIds,
                fields: [...input.issueFields, ...(field ? [{ fieldId: field, dateValue: due }] : [])],
            });
            const { id, number, title, updatedAt, repository } = data.createIssue.issue;
            return { id, number, title, updatedAt, repoId: repository.id, repo: repository.nameWithOwner };
        },

        // Turns a draft into an issue in the project's repo, then files it under the
        // project and epic. Its description comes along, and a When that's a date becomes
        // its due date. The plan item and its When stay. onConverted is called as
        // soon as the issue exists, so a later failure doesn't lose track of it.
        async triage(item, entry, epic = null, onConverted = () => {}) {
            const data = await graphql(`mutation($i: ID!, $r: ID!) { convertProjectV2DraftIssueItemToIssue(input: { itemId: $i, repositoryId: $r }) {
                item { id content { __typename ... on Issue { ${ISSUE} body } } } } }`, { i: item.id, r: await repoId(entry.repo) });
            const { content } = data.convertProjectV2DraftIssueItemToIssue.item;
            let issue = toItem(item.id, content, item.when);
            onConverted(issue);
            let dueError = null;  // a due date that fails doesn't stop the filing below
            if (isDay(item.when)) {
                await setDue(issue.issueId, entry.repo, content.body, item.when).catch((error) => { dueError = error; });
            }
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
            if (dueError) throw new Error(`the issue was created, but without its due date: ${dueError.message}`);
            return issue;
        },

        // { repo, number } -> the issue with its deadline.
        async getIssue({ repo, number }) {
            const [owner, name] = repo.split('/');
            const data = await graphql(`query($o: String!, $n: String!, $num: Int!) { repository(owner: $o, name: $n) {
                issue(number: $num) { __typename ${ISSUE} ${DATES} } } }`, { o: owner, n: name, num: number });
            return data.repository.issue;
        },

        // Pulls an existing issue in.
        async pullIn(plan, issue, when) {
            const data = await graphql(`mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: { projectId: $p, contentId: $c }) { item { id } } }`,
                { p: plan.id, c: issue.id });
            const { id } = data.addProjectV2ItemById.item;
            await setWhen(plan, id, when);
            return toItem(id, issue, when);
        },

        // Puts an item right after another in My plan (null: first).
        async move(plan, itemId, afterId) {
            await graphql(`mutation($p: ID!, $i: ID!, $a: ID) {
                updateProjectV2ItemPosition(input: { projectId: $p, itemId: $i, afterId: $a }) { clientMutationId } }`,
                { p: plan.id, i: itemId, a: afterId }, KEEP);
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

        // Undoes complete: reopens the issue, or unarchives the draft.
        async uncomplete(plan, item) {
            if (item.kind === 'issue') {
                await graphql(`mutation($i: ID!) { reopenIssue(input: { issueId: $i }) { clientMutationId } }`, { i: item.issueId });
            } else {
                await graphql(`mutation($p: ID!, $i: ID!) { unarchiveProjectV2Item(input: { projectId: $p, itemId: $i }) { clientMutationId } }`,
                    { p: plan.id, i: item.id });
            }
        },

        // Takes an item out of My plan. An issue stays as it is on GitHub; a draft is deleted.
        async remove(plan, item) {
            await graphql(`mutation($p: ID!, $i: ID!) { deleteProjectV2Item(input: { projectId: $p, itemId: $i }) { deletedItemId } }`,
                { p: plan.id, i: item.id }, KEEP);
        },

        // Every open project you can see, each with the repo most of its issues are in,
        // plus your own `juggler` repo if there is one: [{ name, project?, repo }].
        async suggestProjects() {
            const projects = `projectsV2(first: 30, query: "is:open") { nodes { title closed resourcePath
                items(first: 30) { nodes { content { ... on Issue { repository { nameWithOwner } } } } } } }`;
            const { viewer } = await graphql(`query { viewer { login repository(name: "juggler") { nameWithOwner }
                ${projects} organizations(first: 20) { nodes { login ${projects} } } } }`);
            return [
                ...(viewer.repository ? [{ name: 'Personal', repo: viewer.repository.nameWithOwner }] : []),
                ...[viewer, ...viewer.organizations.nodes].flatMap(owner => owner.projectsV2?.nodes ?? [])
                    .filter(p => p && !p.closed && p.title !== PLAN_TITLE)
                    .map(p => ({
                        name: p.title,
                        project: p.resourcePath.replace(/^\//, ''),
                        repo: mostCommon(p.items.nodes.map(i => i?.content?.repository?.nameWithOwner).filter(Boolean)),
                    })),
            ];
        },
    };
}
