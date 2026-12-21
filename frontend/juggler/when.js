// The When field: 'next', 'someday' or a date ('2027-01-15'). Stored as text in
// My plan. Dates are local calendar days, handled as ISO strings.

export const NEXT = 'next';
export const SOMEDAY = 'someday';

const DAY_MS = 86400000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
    'august', 'september', 'october', 'november', 'december'];
const DAY_NAMES = WEEKDAYS.map(d => d[0].toUpperCase() + d.slice(1, 3));
const MONTH_NAMES = MONTHS.map(m => m[0].toUpperCase() + m.slice(1, 3));

const pad = (n) => String(n).padStart(2, '0');

// The local calendar day of a timestamp.
export function localDay(ms = Date.now()) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Day arithmetic is done in UTC, so daylight saving never shifts it.
const toUtc = (iso) => Date.parse(`${iso}T00:00:00Z`);

// 'YYYY-MM-DD' if that day exists, else ''.
function makeDay(year, month, day) {
    const iso = `${year}-${pad(month)}-${pad(day)}`;
    const ms = toUtc(iso);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? iso : '';
}

export function isDay(value) {
    const m = ISO.exec(value || '');
    return Boolean(m) && makeDay(m[1], m[2], m[3]) === value;
}

export const addDays = (iso, days) => new Date(toUtc(iso) + days * DAY_MS).toISOString().slice(0, 10);

export const daysUntil = (iso, today) => Math.round((toUtc(iso) - toUtc(today)) / DAY_MS);

// A name's index, by its full name or an abbreviation of 3+ letters. -1 if none.
const indexOfName = (names, text) => (text.length < 3 ? -1 : names.findIndex(n => n.startsWith(text)));

// Month and day without a year mean the next time that day comes around.
function comingDay(month, day, today) {
    const year = Number(today.slice(0, 4));
    const thisYear = makeDay(year, month, day);
    return thisYear && thisYear >= today ? thisYear : makeDay(year + 1, month, day);
}

// What someone types: next, someday, today, tomorrow, fri, 3d, 2w, 1/15,
// 1/15/2027, jan 15, 2027-01-15. Returns '' if it isn't one of those.
export function parseWhen(text, today) {
    const t = String(text ?? '').trim().toLowerCase();
    if (t === NEXT || t === SOMEDAY) return t;
    if (t === 'today') return today;
    if (t === 'tomorrow') return addDays(today, 1);
    if (isDay(t)) return t;

    let m = /^(\d{1,3})([dw])$/.exec(t);
    if (m) return addDays(today, Number(m[1]) * (m[2] === 'w' ? 7 : 1));

    m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(t);
    if (m) return m[3] ? makeDay(m[3], Number(m[1]), Number(m[2])) : comingDay(Number(m[1]), Number(m[2]), today);

    m = /^([a-z]+)\s*(\d{1,2})$/.exec(t);
    if (m) {
        const month = indexOfName(MONTHS, m[1]);
        return month < 0 ? '' : comingDay(month + 1, Number(m[2]), today);
    }

    const weekday = indexOfName(WEEKDAYS, t);
    if (weekday < 0) return '';
    const ahead = (weekday - new Date(toUtc(today)).getUTCDay() + 7) % 7;
    return addDays(today, ahead || 7);  // today's own weekday means next week
}

// A stored value. Anything unreadable counts as Someday, the default.
export function normalizeWhen(stored) {
    const t = String(stored ?? '').trim().toLowerCase();
    return t === NEXT || isDay(t) ? t : SOMEDAY;
}

export function formatWhen(when, today) {
    if (when === NEXT) return 'Next';
    if (when === SOMEDAY) return 'Someday';
    const days = daysUntil(when, today);
    if (days < 0) return `${-days} day${days === -1 ? '' : 's'} overdue`;
    if (days === 0) return 'Today';
    if (days === 1) return 'Tomorrow';
    const d = new Date(toUtc(when));
    const date = `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
    if (days < 7) return `${DAY_NAMES[d.getUTCDay()]}, ${date}`;
    return when.slice(0, 4) === today.slice(0, 4) ? date : `${date}, ${when.slice(0, 4)}`;
}
