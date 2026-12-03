// Keyboard bindings: one physical key (KeyboardEvent.code) per action for each
// player, labels for the keys, and {left1}-style placeholders in help text.
// No DOM, so the rules are unit-tested.

export const ACTIONS = ['left', 'right', 'up', 'down', 'hit'];
export const DEFAULT_BINDINGS = Object.freeze([
    Object.freeze({ left: 'KeyA', right: 'KeyD', up: 'KeyW', down: 'KeyS', hit: 'Space' }),
    Object.freeze({ left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', hit: 'Enter' }),
]);
// Pause, focus moves and the system keys stay as they are.
export const RESERVED = new Set(['Escape', 'Tab', 'KeyP', 'MetaLeft', 'MetaRight', 'ContextMenu', 'CapsLock', 'NumLock', 'ScrollLock', 'Pause', 'PrintScreen']);
// Keys that behave like another bound key (the keypad Enter is also Enter).
const ALIASES = { NumpadEnter: 'Enter' };
const CODE = /^[A-Za-z0-9]{1,24}$/;

export const bindable = code => typeof code === 'string' && CODE.test(code) && !RESERVED.has(code) && !/^F\d+$/.test(code);

const copy = b => b.map(p => ({ ...p }));

/** Saved bindings, or the defaults where a value is missing, invalid or used twice. */
export function normalizeBindings(value) {
    const out = copy(DEFAULT_BINDINGS);
    if (!Array.isArray(value)) return out;
    const used = new Set();
    for (let player = 0; player < 2; player++) {
        for (const action of ACTIONS) {
            const code = value[player]?.[action];
            if (bindable(code) && !used.has(code)) out[player][action] = code;
            used.add(out[player][action]);
        }
    }
    // A default kept for one slot may clash with a saved key elsewhere: reset all then.
    const all = out.flatMap(p => ACTIONS.map(a => p[a]));
    return new Set(all).size === all.length ? out : copy(DEFAULT_BINDINGS);
}

/**
 * Bind `code` to player/action. If another slot already uses it, that slot
 * takes this one's old key, so no key ever does two things. Returns new
 * bindings, or null when the key cannot be bound.
 */
export function bindKey(bindings, player, action, code) {
    const key = ALIASES[code] || code;
    if (!bindable(key) || !ACTIONS.includes(action) || (player !== 0 && player !== 1)) return null;
    const out = copy(bindings);
    const old = out[player][action];
    for (let p = 0; p < 2; p++) {
        for (const a of ACTIONS) if (out[p][a] === key) out[p][a] = old;
    }
    out[player][action] = key;
    return out;
}

/** Map from KeyboardEvent.code to [player, action] pairs. */
export function codeMap(bindings) {
    const map = new Map();
    bindings.forEach((p, player) => ACTIONS.forEach(action => map.set(p[action], [player, action])));
    for (const [alias, code] of Object.entries(ALIASES)) if (map.has(code)) map.set(alias, map.get(code));
    return map;
}

const NAMED = {
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
    Space: 'Space', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
    Home: 'Home', End: 'End', PageUp: 'Page Up', PageDown: 'Page Down',
    ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt', AltRight: 'Right Alt', NumpadEnter: 'Num Enter',
    NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .',
};

/**
 * Label for a key. `layout` (from navigator.keyboard.getLayoutMap(), when the
 * browser has it) gives what the key prints on this keyboard: on AZERTY the
 * KeyA position shows Q.
 */
export function keyLabel(code, layout = null) {
    if (NAMED[code]) return NAMED[code];
    const printed = layout?.get?.(code);
    if (typeof printed === 'string' && printed.trim()) return printed.length === 1 ? printed.toUpperCase() : printed;
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^Numpad\d$/.test(code)) return `Num ${code.slice(6)}`;
    return code;
}

/** Labels for both players: [{ left, right, up, down, hit }, ...]. */
export const bindingLabels = (bindings, layout = null) => bindings.map(p => Object.fromEntries(ACTIONS.map(a => [a, keyLabel(p[a], layout)])));

/** Replace {left1}, {hit2} and so on in `text` with key labels. */
export function fillKeys(text, labels) {
    if (typeof text !== 'string') return text;
    return text.replace(/\{(left|right|up|down|hit)([12])\}/g, (m, action, n) => labels[Number(n) - 1]?.[action] ?? m);
}
