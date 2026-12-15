// Keyboard, touch and gamepad input.
// Keyboard: player 1 WASD + Space, player 2 arrow keys + Enter by default;
// setBindings() changes them (keys.js).
// Gamepads (standard mapping): first pad player 1, second pad player 2.
//   stick or d-pad: move · A or d-pad up: jump · B / X: hit · Start: pause
// Against the CPU, every keyboard key set, the touch buttons and any pad control player 1.

import { DEFAULT_BINDINGS, codeMap } from './keys.js';

const blank = () => ({ left: false, right: false, up: false, down: false, hit: false });
const STICK = 0.45;

function padState(pad) {
    const b = i => !!pad.buttons[i]?.pressed;
    const [ax = 0, ay = 0] = pad.axes;
    return {
        left: ax < -STICK || b(14),
        right: ax > STICK || b(15),
        up: b(0) || b(12) || ay < -0.75,
        down: ay > STICK || b(13),
        hit: b(1) || b(2) || b(5) || b(7),
        start: b(9),
    };
}

export function createInput({ isActive, onPadChange, bindings = DEFAULT_BINDINGS }) {
    const keys = [blank(), blank()];
    // Keys pressed since the last read(): a tap shorter than one frame (fast
    // fingers, or a slow frame on a weak phone) still counts once.
    const tapped = [blank(), blank()];
    const touchTapped = blank(); // the same for on-screen buttons
    let map = codeMap(bindings);
    const touch = blank();
    const touchButtons = new Map();
    let lastStart = false;
    let touchUsed = false;

    function clear(state) {
        Object.keys(state).forEach(name => { state[name] = false; });
    }

    function syncTouch(name) {
        touch[name] = [...touchButtons.values()].some(state =>
            state.name === name && (state.pointers.size > 0 || state.pulse),
        );
    }

    function reset() {
        keys.forEach(clear);
        tapped.forEach(clear);
        clear(touchTapped);
        clear(touch);
        lastStart = false;
        touchUsed = false;
        touchButtons.forEach((state, btn) => {
            state.pointers.clear();
            state.pulse = false;
            state.suppressClick = false;
            clearTimeout(state.pulseTimer);
            clearTimeout(state.suppressTimer);
            btn.classList.remove('is-down');
        });
    }

    function setKey(code, down) {
        const slot = map.get(code);
        if (!slot) return;
        keys[slot[0]][slot[1]] = down;
        if (down) tapped[slot[0]][slot[1]] = true;
    }
    addEventListener('keydown', e => {
        if (!map.has(e.code)) return;
        // While playing, Space and Enter belong to the game, also when a HUD
        // button (pause, skip) still has focus from a click; only dialogs keep
        // their usual keyboard behaviour.
        if (isActive() && !e.target.closest?.('.overlay')) e.preventDefault();
        if (!e.repeat) setKey(e.code, true);
    });
    addEventListener('keyup', e => setKey(e.code, false));
    addEventListener('blur', reset);
    addEventListener('gamepadconnected', e => onPadChange?.(e.gamepad, true));
    addEventListener('gamepaddisconnected', e => onPadChange?.(e.gamepad, false));

    function bindTouch(root) {
        root.querySelectorAll('[data-key]').forEach(btn => {
            if (touchButtons.has(btn)) return;
            const state = {
                name: btn.dataset.key,
                pointers: new Set(),
                pulse: false,
                pulseTimer: 0,
                suppressClick: false,
                suppressTimer: 0,
            };
            touchButtons.set(btn, state);

            const syncButton = () => {
                const pressed = state.pointers.size > 0 || state.pulse;
                btn.classList.toggle('is-down', pressed);
                syncTouch(state.name);
            };
            const on = e => {
                e.preventDefault();
                state.pointers.add(e.pointerId);
                state.suppressClick = true;
                clearTimeout(state.suppressTimer);
                state.suppressTimer = setTimeout(() => { state.suppressClick = false; }, 1000);
                touchUsed = true;
                touchTapped[state.name] = true;
                syncButton();
                btn.setPointerCapture?.(e.pointerId);
            };
            const off = e => {
                e.preventDefault();
                state.pointers.delete(e.pointerId);
                syncButton();
            };
            btn.addEventListener('pointerdown', on);
            btn.addEventListener('pointerup', off);
            btn.addEventListener('pointercancel', off);
            btn.addEventListener('lostpointercapture', off);
            btn.addEventListener('click', e => {
                // Pointer activation already produced held input. Keyboard and assistive
                // technology clicks have no preceding pointer and need a short pulse.
                if (state.suppressClick || e.detail > 0) {
                    state.suppressClick = false;
                    clearTimeout(state.suppressTimer);
                    return;
                }
                e.preventDefault();
                touchUsed = true;
                touchTapped[state.name] = true;
                state.pulse = true;
                clearTimeout(state.pulseTimer);
                state.pulseTimer = setTimeout(() => {
                    state.pulse = false;
                    syncButton();
                }, 100);
                syncButton();
            });
            btn.addEventListener('contextmenu', e => e.preventDefault());
        });
    }

    const connected = () => [...(navigator.getGamepads?.() || [])].filter(p => p && p.connected);
    const pads = () => connected().map(padState);

    /**
     * Rumble pad `index` (the same order as read(): first pad is player 1), or
     * every pad when index is null. Pads without a vibration actuator are skipped.
     */
    function rumble(index, duration, strength = 0.6) {
        const list = connected();
        const targets = index == null ? list : [list[index]].filter(Boolean);
        const strong = Math.max(0, Math.min(1, strength));
        for (const pad of targets) {
            try {
                pad.vibrationActuator?.playEffect?.('dual-rumble', {
                    duration: Math.max(1, Math.min(2000, Math.round(duration))),
                    strongMagnitude: strong,
                    weakMagnitude: Math.min(1, strong + 0.2),
                })?.catch?.(() => {});
            } catch { /* unsupported */ }
        }
    }

    /** Inputs for [player 1, player 2]. `merged`: one human using every control. */
    function read(merged) {
        const any = (...src) => {
            const o = blank();
            for (const s of src) for (const k in o) o[k] = o[k] || !!s?.[k];
            return o;
        };
        const p = pads();
        const out = merged
            ? [any(keys[0], keys[1], tapped[0], tapped[1], touch, touchTapped, ...p), blank()]
            : [any(keys[0], tapped[0], touch, touchTapped, p[0]), any(keys[1], tapped[1], p[1])];
        tapped.forEach(clear);
        clear(touchTapped);
        return out;
    }

    /** True once per press of Start on any pad. */
    function startPressed() {
        const now = pads().some(p => p.start);
        const edge = now && !lastStart;
        lastStart = now;
        return edge;
    }

    return {
        read,
        bindTouch,
        reset,
        startPressed,
        rumble,
        setBindings(next) {
            map = codeMap(next);
            keys.forEach(clear); // a key held while rebinding must not stay pressed
            tapped.forEach(clear);
        },
        get touchUsed() { return touchUsed; },
        get padCount() { return pads().length; },
    };
}
