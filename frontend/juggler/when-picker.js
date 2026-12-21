// The When control: one small button showing the current value. Clicking it opens
// a menu with the other choices and a date field.

import { NEXT, SOMEDAY, isDay, localDay, formatWhen } from './when.js';

// Fills `host`. onPick(when) is called with a new choice. set(when) changes what's shown.
export function createWhenPicker(host, onPick) {
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'when-button' });
    const menu = Object.assign(document.createElement('div'), { className: 'when-menu', hidden: true });
    button.setAttribute('aria-haspopup', 'true');
    host.classList.add('when-picker');
    host.replaceChildren(button, menu);
    let current = SOMEDAY;

    function toggle(open) {
        menu.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
    }

    function pick(when) {
        toggle(false);
        onPick(when);
    }

    function open() {
        const lists = [[NEXT, 'Next'], [SOMEDAY, 'Someday']].filter(([value]) => value !== current);
        const date = Object.assign(document.createElement('input'), { type: 'date', value: isDay(current) ? current : '' });
        date.setAttribute('aria-label', 'Date');
        // While a year is being typed the field reports years like 0002, so wait for a real one.
        date.addEventListener('change', () => {
            if (isDay(date.value) && date.value >= '2000') pick(date.value);
        });
        menu.replaceChildren(...lists.map(([value, label]) => Object.assign(document.createElement('button'), {
            type: 'button', textContent: label, onclick: () => pick(value),
        })), date);
        toggle(true);
        menu.style.left = '0px';  // then shifted back if it runs off the screen
        const overflow = menu.getBoundingClientRect().right - (document.documentElement.clientWidth - 8);
        if (overflow > 0) menu.style.left = `${-overflow}px`;
    }

    button.addEventListener('click', () => (menu.hidden ? open() : toggle(false)));
    document.addEventListener('pointerdown', (e) => { if (!host.contains(e.target)) toggle(false); });
    host.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || menu.hidden) return;
        e.preventDefault();  // inside a <dialog>, close the menu, not the dialog
        toggle(false);
        button.focus();
    });

    return {
        set(when) {
            current = when;
            button.textContent = `${formatWhen(when, localDay())} ▾`;
        },
    };
}
