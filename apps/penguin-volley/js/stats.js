// Versioned local records (this browser only): results against each CPU
// level and format, win streaks, rally/spike totals, engagement counts,
// completed CPU tours and tutorials, daily-challenge and survival results, and
// unlocked achievements (id -> YYYY-MM-DD). Records can be exported to a file
// and imported in another browser.
import { previousDay } from './daily.js';

const KEY = 'penguin-volley-stats';
const SCHEMA_VERSION = 7;
export const HISTORY_MAX = 20;
const HISTORY_MODES = ['cpu', 'tour', 'daily', 'survival', '2p', 'practice', 'spike'];
export const EXPORT_FORMAT = 'penguin-volley-records';
const IMPORT_MAX_CHARS = 200000;
const LEVELS = ['easy', 'normal', 'hard'];

const nonnegative = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
const record = value => ({ w: nonnegative(value?.w), l: nonnegative(value?.l) });
const records = (value = undefined) => Object.fromEntries(LEVELS.map(level => [level, record(value?.[level])]));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const ACHIEVEMENT_ID = /^[a-zA-Z0-9]{1,24}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const achievements = value => Object.fromEntries(Object.entries(isObject(value) ? value : {})
    .filter(([id, day]) => ACHIEVEMENT_ID.test(id) && typeof day === 'string' && DAY.test(day)));

function empty() {
    return {
        version: SCHEMA_VERSION,
        cpu: records(),
        competitive: records(),
        bo3: {
            arcade: records(),
            competitive: records(),
        },
        streak: 0,
        bestStreak: 0,
        longestRally: 0,
        spikes: 0,
        matches2p: 0,
        practiceBest: 0,
        spikePracticeBest: 0,
        perfectHits: 0,
        highlightsViewed: 0,
        shares: 0,
        toursCompleted: 0,
        tutorialsCompleted: 0,
        daily: emptyDaily(),
        survivalBest: 0,
        survivalRuns: 0,
        history: [],
        achievements: {},
    };
}

function emptyDaily() {
    return { wins: 0, streak: 0, bestStreak: 0, lastWin: null, lastPlayed: null };
}

/** One finished match for the recent list, or null when it is not valid. */
function historyEntry(value) {
    if (!isObject(value) || !HISTORY_MODES.includes(value.mode) || !DAY.test(String(value.date))) return null;
    const pair = v => (Array.isArray(v) && v.length === 2 ? [nonnegative(v[0]), nonnegative(v[1])] : null);
    const score = pair(value.score);
    if (!score) return null;
    return {
        date: value.date,
        mode: value.mode,
        level: LEVELS.includes(value.level) ? value.level : null,
        lv: value.lv == null ? null : Math.min(999, nonnegative(value.lv)) || null,
        rules: ['arcade', 'competitive'].includes(value.rules) ? value.rules : null,
        format: value.format === 'bo3' ? 'bo3' : 'single',
        won: value.won === true,
        score,
        sets: value.format === 'bo3' ? pair(value.sets) : null,
    };
}
const normalizeHistory = value => (Array.isArray(value) ? value.slice(0, HISTORY_MAX).map(historyEntry).filter(Boolean) : []);

const dayOrNull = value => (typeof value === 'string' && DAY.test(value) ? value : null);
function normalizeDaily(value) {
    const source = isObject(value) ? value : {};
    return {
        wins: nonnegative(source.wins),
        streak: nonnegative(source.streak),
        bestStreak: nonnegative(source.bestStreak),
        lastWin: dayOrNull(source.lastWin),
        lastPlayed: dayOrNull(source.lastPlayed),
    };
}

function normalizeStats(value) {
    const source = isObject(value) ? value : {};
    return {
        version: SCHEMA_VERSION,
        cpu: records(source.cpu),
        competitive: records(source.competitive),
        bo3: {
            arcade: records(source.bo3?.arcade),
            competitive: records(source.bo3?.competitive),
        },
        streak: nonnegative(source.streak),
        bestStreak: nonnegative(source.bestStreak),
        longestRally: nonnegative(source.longestRally),
        spikes: nonnegative(source.spikes),
        matches2p: nonnegative(source.matches2p),
        practiceBest: Math.min(10, nonnegative(source.practiceBest)),
        spikePracticeBest: Math.min(10, nonnegative(source.spikePracticeBest)),
        perfectHits: nonnegative(source.perfectHits),
        highlightsViewed: nonnegative(source.highlightsViewed),
        shares: nonnegative(source.shares),
        toursCompleted: nonnegative(source.toursCompleted),
        tutorialsCompleted: nonnegative(source.tutorialsCompleted),
        daily: normalizeDaily(source.daily),
        survivalBest: nonnegative(source.survivalBest),
        survivalRuns: nonnegative(source.survivalRuns),
        history: normalizeHistory(source.history),
        achievements: achievements(source.achievements),
    };
}

function normalizeMutable(stats) {
    const normalized = normalizeStats(stats);
    if (!isObject(stats)) return normalized;
    Object.assign(stats, normalized);
    return stats;
}

export function loadStats() {
    try {
        return normalizeStats(JSON.parse(localStorage.getItem(KEY) || 'null'));
    } catch {
        return empty();
    }
}

function store(stats) {
    try { localStorage.setItem(KEY, JSON.stringify(stats)); } catch { /* private mode */ }
}

/** Record a finished match. Returns { stats, newBest: string[] } (which records improved). */
export function recordMatch(stats, {
    mode,
    level,
    rules = 'arcade',
    format = 'single',
    won,
    longestRally = 0,
    spikes = 0,
}) {
    stats = normalizeMutable(stats);
    let streakBest = false;
    let rallyBest = false;
    if (mode === 'cpu') {
        const competitive = rules === 'competitive';
        const group = format === 'bo3'
            ? stats.bo3[competitive ? 'competitive' : 'arcade']
            : stats[competitive ? 'competitive' : 'cpu'];
        const result = LEVELS.includes(level) ? group[level] : null;
        if (won) {
            if (result) result.w++;
            stats.streak++;
            if (stats.streak > stats.bestStreak) {
                stats.bestStreak = stats.streak;
                if (stats.bestStreak > 1) streakBest = true;
            }
        } else {
            if (result) result.l++;
            stats.streak = 0;
        }
        stats.spikes += nonnegative(spikes);
    } else if (mode === '2p') {
        stats.matches2p++;
    } else if (mode === 'daily' || mode === 'survival') {
        // These start behind or keep getting harder: not in the level records.
        stats.spikes += nonnegative(spikes);
    }
    const rally = nonnegative(longestRally);
    if (rally > stats.longestRally) {
        stats.longestRally = rally;
        rallyBest = true;
    }
    store(stats);
    const newBest = [
        ...(streakBest ? ['streak'] : []),
        ...(rallyBest ? ['rally'] : []),
    ];
    return { stats, newBest };
}

/** Record a finished practice of `drill` ('serve' or 'spike'). Returns { stats, improved }. */
export function recordPractice(stats, hits, drill = 'serve') {
    stats = normalizeMutable(stats);
    const key = drill === 'spike' ? 'spikePracticeBest' : 'practiceBest';
    const improved = hits > stats[key];
    stats[key] = Math.max(stats[key], Math.min(10, nonnegative(hits)));
    store(stats);
    return { stats, improved };
}

export function recordPerfectHits(stats, n) {
    stats = normalizeMutable(stats);
    stats.perfectHits += nonnegative(n);
    store(stats);
    return stats;
}

export function recordHighlightViewed(stats) {
    stats = normalizeMutable(stats);
    stats.highlightsViewed++;
    store(stats);
    return stats;
}

export function recordShare(stats) {
    stats = normalizeMutable(stats);
    stats.shares++;
    store(stats);
    return stats;
}

export function recordTourComplete(stats) {
    stats = normalizeMutable(stats);
    stats.toursCompleted++;
    store(stats);
    return stats;
}

/** Record a finished survival run of `points`. Returns { stats, improved }. */
export function recordSurvival(stats, points) {
    stats = normalizeMutable(stats);
    const n = nonnegative(points);
    const improved = n > stats.survivalBest;
    stats.survivalRuns++;
    stats.survivalBest = Math.max(stats.survivalBest, n);
    store(stats);
    return { stats, improved };
}

/** The records as a JSON file body. */
export function exportStats(stats, now = new Date()) {
    return JSON.stringify({ format: EXPORT_FORMAT, exported: now.toISOString(), stats: normalizeStats(stats) }, null, 2);
}

/** Records from an exported file, cleaned like saved records; null if it is not one. */
export function parseImport(text) {
    if (typeof text !== 'string' || text.length > IMPORT_MAX_CHARS) return null;
    let data;
    try { data = JSON.parse(text); } catch { return null; }
    if (!isObject(data) || data.format !== EXPORT_FORMAT || !isObject(data.stats)) return null;
    return normalizeStats(data.stats);
}

/** Replace the saved records with `stats` (from parseImport). */
export function replaceStats(stats) {
    const normalized = normalizeStats(stats);
    store(normalized);
    return normalized;
}

/** Add a finished match to the front of the recent list (newest first). */
export function recordHistory(stats, entry) {
    stats = normalizeMutable(stats);
    const item = historyEntry(entry);
    if (item) stats.history = [item, ...stats.history].slice(0, HISTORY_MAX);
    store(stats);
    return stats;
}

export function recordTutorialComplete(stats) {
    stats = normalizeMutable(stats);
    stats.tutorialsCompleted++;
    store(stats);
    return stats;
}

/**
 * Record a daily-challenge result for day `id`. Only the first win of a day
 * counts; the streak continues when the previous win was the day before.
 * Returns { stats, firstWin }.
 */
export function recordDaily(stats, id, won) {
    stats = normalizeMutable(stats);
    const d = stats.daily;
    d.lastPlayed = id;
    let firstWin = false;
    if (won && d.lastWin !== id) {
        firstWin = true;
        d.wins++;
        d.streak = d.lastWin === previousDay(id) ? d.streak + 1 : 1;
        d.bestStreak = Math.max(d.bestStreak, d.streak);
        d.lastWin = id;
    }
    store(stats);
    return { stats, firstWin };
}

/** Daily streak still alive on day `today` (won today or yesterday). */
export function currentDailyStreak(stats, today) {
    const d = stats.daily;
    return d.lastWin === today || d.lastWin === previousDay(today) ? d.streak : 0;
}

/** Mark `ids` unlocked today (local date). Already unlocked ids keep their date. */
export function unlockAchievements(stats, ids, now = new Date()) {
    stats = normalizeMutable(stats);
    if (!ids.length) return stats;
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    for (const id of ids) if (ACHIEVEMENT_ID.test(id) && !stats.achievements[id]) stats.achievements[id] = day;
    store(stats);
    return stats;
}

export function resetStats() {
    const stats = empty();
    store(stats);
    return stats;
}

export { LEVELS };
