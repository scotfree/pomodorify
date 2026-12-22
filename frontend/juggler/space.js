// The current space: remembered in this browser, or given in the URL (?space=SCS).

import { projectOf } from './views.js';

export const SPACE_KEY = 'juggler_space';

// The name of the space to use: the URL's, else the remembered one, else the first.
// Names match in any case; ones that aren't in the settings are ignored. '' if there are none.
export function chooseSpace(settings, fromUrl, remembered) {
    const find = (name) => settings.spaces.find(s => name && s.name.toLowerCase() === name.toLowerCase())?.name;
    return find(fromUrl) ?? find(remembered) ?? settings.spaces[0]?.name ?? '';
}

export const projectsIn = (settings, space) => settings.spaces.find(s => s.name === space)?.projects ?? [];

// The space and settings entry a to-do belongs to. `current` wins if the project is
// in several spaces, and is used for a draft, which has no project yet. entry is
// null for a draft, and space '' for an issue from an unlisted repo.
export function placeEntryOf(item, settings, current) {
    if (item.kind === 'draft') return { space: current, entry: null };
    const spaces = [...settings.spaces].sort((a, b) => (b.name === current) - (a.name === current));
    for (const space of spaces) {
        const entry = projectOf(item, space.projects);
        if (entry) return { space: space.name, entry };
    }
    return { space: '', entry: null };
}

// The space and project names to log a to-do under. An issue from an unlisted
// repo goes under the repo's name, in no space.
export function placeOf(item, settings, current) {
    const { space, entry } = placeEntryOf(item, settings, current);
    if (item.kind === 'draft') return { space, project: '' };
    return { space, project: entry ? entry.name : item.repo.split('/')[1] };
}
