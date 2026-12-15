// Local achievements. Each rule reads the saved records and, for the ones that
// depend on how a match went, a summary of the match just finished. Rules that
// only read records also unlock retroactively from older saved records.

const LEVEL_GROUPS = s => [s.cpu, s.competitive, s.bo3?.arcade, s.bo3?.competitive].filter(Boolean);
const winsAt = (s, levels) => LEVEL_GROUPS(s).reduce((n, g) => n + levels.reduce((m, l) => m + (g[l]?.w || 0), 0), 0);

/**
 * goal/value: progress shown while locked. test: an extra condition on the
 * finished match (`m`: { mode, won, format, sets, comeback, deuceSet } or null).
 */
export const ACHIEVEMENTS = [
    { id: 'firstWin', goal: 1, value: s => winsAt(s, ['easy', 'normal', 'hard']) },
    { id: 'beatNormal', goal: 1, value: s => winsAt(s, ['normal', 'hard']) },
    { id: 'beatHard', goal: 1, value: s => winsAt(s, ['hard']) },
    { id: 'sweep', test: (s, m) => m?.mode === 'cpu' && m.won && m.format === 'bo3' && m.sets?.[1] === 0 },
    { id: 'comeback', test: (s, m) => m?.mode === 'cpu' && !!m.comeback },
    { id: 'deuce', test: (s, m) => m?.mode === 'cpu' && !!m.deuceSet },
    { id: 'streak3', goal: 3, value: s => s.bestStreak },
    { id: 'rally20', goal: 20, value: s => s.longestRally },
    { id: 'perfect10', goal: 10, value: s => s.perfectHits },
    { id: 'practice7', goal: 7, value: s => s.practiceBest },
    { id: 'spike7', goal: 7, value: s => s.spikePracticeBest },
    { id: 'tour', goal: 1, value: s => s.toursCompleted },
    { id: 'graduate', goal: 1, value: s => s.tutorialsCompleted },
    { id: 'daily1', goal: 1, value: s => s.daily?.wins },
    { id: 'daily3', goal: 3, value: s => s.daily?.bestStreak },
    { id: 'survival10', goal: 10, value: s => s.survivalBest },
];

/** Ids earned now but not yet unlocked in `stats.achievements`. */
export function newlyEarned(stats, match = null) {
    const have = stats.achievements || {};
    return ACHIEVEMENTS
        .filter(a => !have[a.id] && (a.test ? a.test(stats, match) : a.value(stats) >= a.goal))
        .map(a => a.id);
}

/** { done, value, goal } for the records list; goal is 0 for match-based rules. */
export function achievementProgress(stats, a) {
    const done = !!stats.achievements?.[a.id];
    if (a.test) return { done, value: done ? 1 : 0, goal: 0 };
    return { done, value: Math.min(a.goal, a.value(stats) || 0), goal: a.goal };
}
