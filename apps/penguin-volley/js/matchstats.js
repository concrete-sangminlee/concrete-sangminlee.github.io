// Per-match counts for the result screen: spikes, Perfect hits, digs (touches
// while diving) and aces (serves the receiver never touched) for each side.
// Feed it the physics events and each point; no DOM.

export const MATCH_STAT_ROWS = ['spikes', 'perfects', 'digs', 'aces'];

const side = () => ({ spikes: 0, perfects: 0, digs: 0, aces: 0 });

export function createMatchStats() {
    return { sides: [side(), side()], rally: { server: 0, touched: [false, false] } };
}

/** A new rally served by `server`. */
export function startRallyStats(ms, server) {
    ms.rally = { server, touched: [false, false] };
}

/** Count one physics event. `world` is read right after the step that produced it. */
export function countEvent(ms, e, world) {
    if (e.type === 'clash') {
        ms.rally.touched = [true, true];
        return;
    }
    if (!['hit', 'powerHit', 'spike'].includes(e.type) || (e.side !== 0 && e.side !== 1)) return;
    const s = ms.sides[e.side];
    ms.rally.touched[e.side] = true;
    if (e.type === 'spike') s.spikes++;
    else if (e.type === 'powerHit' && e.grade === 'perfect') s.perfects++;
    else if (e.type === 'hit' && world.players[e.side]?.state === 'dive') s.digs++;
}

/** Count the end of a rally. Only a serve that lands untouched is an ace. */
export function countPoint(ms, scorer, reason = 'ground') {
    const { server, touched } = ms.rally;
    if (reason === 'ground' && scorer === server && !touched[1 - server]) ms.sides[server].aces++;
}
