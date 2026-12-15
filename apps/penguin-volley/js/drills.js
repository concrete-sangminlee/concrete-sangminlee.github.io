// Practice drills. Serve practice: serve into a target. Spike practice: the
// ball is tossed up near the net and you spike it into a target. No DOM.
import { NET, resetRally } from './physics.js';

export const DRILL_ATTEMPTS = 10;
const SERVE_TARGETS = [480, 600, 720];
// Spike landing spots measured from the toss below (scripts/penguin-volley.test.mjs
// checks that each target can be hit).
const SPIKE_TARGETS = [590, 680, 750];
const TARGET_WIDTH = { serve: 82, spike: 90 };
export const SPIKE_PLAYER_X = 300;
export const SPIKE_TOSS = Object.freeze({ x: 285, y: 200, vx: 0.4, vy: -7 });

/** Target for attempt `n` (0-based); `pick` in [0, 1) varies it. */
export function drillTarget(drill, n, pick = Math.random()) {
    const centers = drill === 'spike' ? SPIKE_TARGETS : SERVE_TARGETS;
    const i = (n + Math.floor(pick * centers.length)) % centers.length;
    return { x: centers[i], side: 1, width: TARGET_WIDTH[drill] || TARGET_WIDTH.serve };
}

/** Put player 1 under the net-side toss and launch the ball. */
export function setupSpikeToss(world) {
    resetRally(world, 0);
    world.players[0].x = SPIKE_PLAYER_X;
    Object.assign(world.ball, SPIKE_TOSS, { angle: 0, touches: 0, touchSeq: 0, lastSide: -1 });
}

/**
 * Result of an attempt once the ball is down at `x`. Serve: in the target.
 * Spike: in the target with a spike as the last touch. Returns
 * { hit, note } with note 'notSpike' when a bump or power hit landed there.
 */
export function judgeDrill(drill, target, x, lastTouch) {
    const inTarget = x > NET.x && Math.abs(x - target.x) <= target.width / 2;
    if (drill !== 'spike') return { hit: inTarget, note: null };
    if (inTarget && lastTouch !== 'spike') return { hit: false, note: 'notSpike' };
    return { hit: inTarget, note: null };
}
