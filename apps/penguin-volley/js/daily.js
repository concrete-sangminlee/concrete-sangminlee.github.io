// Daily challenge: one comeback match per local calendar day. The date picks
// the CPU level, the rules and how far behind you start; everyone playing on
// the same day gets the same challenge. No DOM.
import { makeRng } from './physics.js';

const EPOCH = Date.UTC(2026, 0, 1); // challenge #1
const DAY_MS = 86400000;
export const DAILY_POINTS = 7;

const pad = n => String(n).padStart(2, '0');

/** Local calendar day as YYYY-MM-DD. */
export function dayId(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const utcOf = id => {
    const [y, m, d] = id.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
};

/** The day before `id` (YYYY-MM-DD). */
export function previousDay(id) {
    const d = new Date(utcOf(id) - DAY_MS);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function hash(text) {
    let h = 0x811c9dc5; // FNV-1a
    for (const ch of text) {
        h ^= ch.charCodeAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h;
}

/**
 * { id, number, level, rules, points, start: [you, cpu] } for the day of `date`.
 * You always start behind by 2 to 4 points; first to DAILY_POINTS wins.
 */
export function dailyChallenge(date = new Date()) {
    const id = dayId(date);
    const rng = makeRng(hash(`penguin-volley:${id}`));
    const level = rng() < 0.6 ? 'hard' : 'normal';
    const rules = rng() < 0.5 ? 'competitive' : 'arcade';
    const deficit = 2 + Math.floor(rng() * 3);
    return {
        id,
        number: Math.max(1, Math.round((utcOf(id) - EPOCH) / DAY_MS) + 1),
        level,
        rules,
        points: DAILY_POINTS,
        start: [0, deficit],
    };
}
