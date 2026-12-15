// Hats for player 1, earned with achievements. Cosmetic only: scarves keep
// their colours so the two players stay easy to tell apart. No DOM.

export const HATS = [
    { id: 'none' },
    { id: 'beanie', unlock: 'firstWin' },
    { id: 'headband', unlock: 'rally20' },
    { id: 'gradcap', unlock: 'graduate' },
    { id: 'party', unlock: 'daily1' },
    { id: 'crown', unlock: 'beatHard' },
    { id: 'laurel', unlock: 'tour' },
    { id: 'helmet', unlock: 'survival10' },
    { id: 'cap', unlock: 'spike7' },
];
export const HAT_IDS = HATS.map(h => h.id);

export function hatUnlocked(stats, id) {
    const hat = HATS.find(h => h.id === id);
    return !!hat && (!hat.unlock || !!stats.achievements?.[hat.unlock]);
}

/** Hats that the achievements `ids` unlock. */
export const hatsFor = ids => HATS.filter(h => h.unlock && ids.includes(h.unlock)).map(h => h.id);

/** The hat an achievement unlocks, or null. */
export const hatOf = achievementId => HATS.find(h => h.unlock === achievementId)?.id || null;
