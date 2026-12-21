// Juggler's settings: how many days ahead dated to-dos join Next, and the
// spaces with their projects. Same JSON shape as the settings repo planned in
// DESIGN_JUGGLER.md; the prototype keeps it in this browser.

export const SETTINGS_KEY = 'juggler_settings';
export const DEFAULT_WINDOW_DAYS = 7;

const text = (value) => String(value ?? '').trim();

// project: 'orgs/<login>/projects/<n>' or 'users/<login>/projects/<n>'. Optional:
// a project can also be just a repo. repo: where its new to-dos are created.
function normalizeProject(entry) {
    const project = text(entry?.project).replace(/^(https:\/\/github\.com)?\//, '');
    const repo = text(entry?.repo);
    if (project && !/^(orgs|users)\/[^/]+\/projects\/\d+$/.test(project)) {
        throw new Error(`"${project}" should look like orgs/name/projects/4`);
    }
    if (repo && !/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`"${repo}" should look like owner/name`);
    if (!project && !repo) throw new Error('Every project needs a "project" or a "repo"');
    return { name: text(entry.name) || repo || project, tag: text(entry.tag), project, repo };
}

// Throws with a readable message if the shape is wrong.
export function normalizeSettings(raw) {
    const days = Number(raw?.windowDays ?? DEFAULT_WINDOW_DAYS);
    if (!Number.isInteger(days) || days < 0) throw new Error('Days ahead must be a whole number, 0 or more');
    const spaces = raw?.spaces ?? [];
    if (!Array.isArray(spaces)) throw new Error('"spaces" must be a list');
    return {
        windowDays: days,
        spaces: spaces.map(space => {
            if (!Array.isArray(space?.projects)) throw new Error('Every space needs a "projects" list');
            return { name: text(space.name) || 'Space', projects: space.projects.map(normalizeProject) };
        }),
    };
}

// projectKey: a stable id for an entry, used in dropdowns.
export const projectKey = (entry) => entry.project || entry.repo;

export const allProjects = (settings) => settings.spaces.flatMap(s => s.projects);

// Adds the projects that aren't in any space yet, as one new space to sort out by
// hand. Spaces are the user's own grouping, so nothing already there changes.
export function addMissingProjects(spaces, projects, name) {
    const known = new Set(spaces.flatMap(s => s.projects).map(projectKey));
    const missing = projects.filter(p => !known.has(projectKey(p)));
    return missing.length > 0 ? [...spaces, { name, projects: missing }] : spaces;
}

export function createSettingsStore(storage = globalThis.localStorage) {
    return {
        exists: () => storage.getItem(SETTINGS_KEY) !== null,
        load() {
            try {
                return normalizeSettings(JSON.parse(storage.getItem(SETTINGS_KEY)));
            } catch {
                return normalizeSettings({});
            }
        },
        save(raw) {
            const settings = normalizeSettings(raw);
            storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
            return settings;
        },
    };
}
