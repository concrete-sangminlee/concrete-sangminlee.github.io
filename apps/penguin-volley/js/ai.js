// CPU player. It sees the same world as a person (positions and velocities),
// predicts the ball with the shared physics, and presses the same buttons.
// Difficulty changes how often it re-plans, how accurately it reads the ball,
// how often it attacks and how well it picks a spike; it never moves faster
// than a person can.
import { GROUND, NET, BALL_R, HOME_X, moveBall, hitCircle, spikeVelocity, standingHitVelocity, predictLanding, makeRng } from './physics.js';

// react: frames before the CPU responds after the opponent touches the ball
// (a person needs roughly 150-300 ms).
const LEVELS = {
    // powerHit: chance to try a timed standing hit on an incoming ball;
    // swingError: frames of timing spread; powerAim: chance to pick the best aim.
    // Easy stays close to the original Easy and Hard close to the original
    // Hard; Normal sits midway. Share of points over 60 CPU-vs-CPU matches to
    // 15 (Arcade): normal-easy 70%, hard-normal 73%, hard-easy 79%.
    easy: { replan: 14, noise: 40, attack: 0.3, dive: false, pick: 0, reach: 40, react: 18, serveRead: 0.15, powerHit: 0.05, swingError: 4, powerAim: 0.2 },
    normal: { replan: 5, noise: 13, attack: 0.75, dive: true, pick: 0.75, reach: 56, react: 12, serveRead: 0.65, powerHit: 0.45, swingError: 2, powerAim: 0.6 },
    hard: { replan: 3, noise: 7, attack: 0.95, dive: true, pick: 0.9, reach: 62, react: 10, serveRead: 0.85, powerHit: 0.65, swingError: 1, powerAim: 0.75 },
};
export const AI_LEVELS = Object.keys(LEVELS);

// Beyond Hard, for late Survival levels: steadier reads and choices, still with
// a human reaction time (react 9 frames = 150 ms) and the same movement speed.
const EXPERT = { replan: 2, noise: 3, attack: 1, dive: true, pick: 1, reach: 64, react: 9, serveRead: 0.95, powerHit: 0.75, swingError: 0, powerAim: 0.9 };
const RAMP = [LEVELS.easy, LEVELS.normal, LEVELS.hard, EXPERT];
export const SURVIVAL_STEP = 5; // Survival levels from one anchor to the next
const FRAME_FIELDS = ['replan', 'react', 'swingError'];

/**
 * CPU settings for Survival level `level`: 1 is Easy, 6 Normal, 11 Hard and
 * 16 or more Expert, blending the neighbouring anchors in between.
 */
export function aiConfigAt(level) {
    const x = Math.min(RAMP.length - 1, Math.max(0, (Math.floor(level) - 1) / SURVIVAL_STEP));
    const i = Math.min(RAMP.length - 2, Math.floor(x));
    const f = x - i;
    const a = RAMP[i];
    const b = RAMP[i + 1];
    const cfg = {};
    for (const k of Object.keys(a)) {
        cfg[k] = typeof a[k] === 'number' ? a[k] + (b[k] - a[k]) * f : (f < 0.5 ? a[k] : b[k]);
        if (FRAME_FIELDS.includes(k)) cfg[k] = Math.round(cfg[k]);
    }
    return cfg;
}

const CONTACT_Y = GROUND - 80; // ball height where a standing penguin meets it
const noRng = () => 0.5;
const SPIKES = [
    { down: true }, {}, { up: true },
    { down: true, back: true }, { back: true }, { up: true, back: true },
];
const POWER_AIMS = [{ down: true }, {}, { up: true }];

/** `cfg` (optional) replaces the level's settings, e.g. aiConfigAt(n). */
export function createAI(side, level = 'normal', seed = 7, cfg = null) {
    return {
        side,
        cfg: cfg || LEVELS[level] || LEVELS.normal,
        rng: makeRng(seed),
        timer: 0,
        plan: null,
        jumpArmed: true,
        hitArmed: true,
        swingArmed: true,
        swingKeys: null,
        swingTouchSeq: -1,
        swingPlanSeq: -1,
        swingGo: false,
        swingLead: 5,
        upLast: false,
        hitLast: false,
    };
}

/**
 * Choose a short, neutral, or deep serve using only AI-owned seeded state.
 * Better levels more often read whether the receiver is near or far from the
 * net; this function only returns controls and never changes the world.
 */
export function aiServeInput(ai, world) {
    const input = { left: false, right: false, up: false, down: false, hit: false };
    let serve;
    if (ai.rng() < ai.cfg.serveRead) {
        const receiver = world.players[1 - ai.side];
        const depth = Math.abs(receiver.x - NET.x);
        serve = depth < 150 ? 'deep' : depth > 210 ? 'short' : 'neutral';
    } else {
        serve = ['short', 'neutral', 'deep'][Math.floor(ai.rng() * 3)];
    }
    input.down = serve === 'short';
    input.up = serve === 'deep';
    return input;
}

/** Where (and in how many frames) the ball reaches contact height on `side`, or null. */
function predict(ball, side) {
    const b = { ...ball };
    for (let t = 1; t <= 160; t++) {
        moveBall(b, noRng, null);
        const mine = side === 0 ? b.x < NET.x : b.x > NET.x;
        if (b.vy > 0 && b.y >= CONTACT_Y) return mine ? { x: b.x, t } : null;
    }
    return null;
}

/**
 * If the ball will pass through spike height (well above a standing penguin) on
 * this side 13-21 frames from now, within reach of a penguin at `px`, return
 * where and when.
 */
function spikeWindow(ball, side, px, reach) {
    const b = { ...ball };
    for (let t = 1; t <= 21; t++) {
        moveBall(b, noRng, null);
        if (t < 13) continue;
        const mine = side === 0 ? b.x < NET.x - 10 : b.x > NET.x + 10;
        if (mine && b.y > GROUND - 260 && b.y < GROUND - 175 && Math.abs(b.x - px) < reach + 5.4 * t * 0.5) return { x: b.x, t };
    }
    return null;
}

const landing = ball => predictLanding(ball);

/** Keys for a spike: the best of the options that land in the other court, or a random one. */
function chooseSpike(ai, world) {
    const b = world.ball;
    const toNet = ai.side === 0 ? 1 : -1;
    const opp = world.players[1 - ai.side];
    const options = SPIKES.map(s => {
        const keys = { up: !!s.up, down: !!s.down, left: s.back ? toNet > 0 : toNet < 0, right: s.back ? toNet < 0 : toNet > 0 };
        const v = spikeVelocity(ai.side, keys);
        const land = landing({ ...b, vx: v.vx, vy: v.vy });
        const good = land && land.side !== ai.side;
        // Prefer balls that land far from the opponent and arrive quickly.
        const score = good ? Math.abs(land.x - opp.x) - land.t * 1.5 : -Infinity;
        return { keys, score };
    });
    if (ai.rng() < ai.cfg.pick) {
        options.sort((a, c) => c.score - a.score);
        return options[0].keys;
    }
    return options[Math.floor(ai.rng() * 3)].keys; // one of the forward options
}

/** Frames until a descending ball overlaps a stationary standing player. */
function standingContactIn(ball, player, maxSteps = 10) {
    const b = { ...ball };
    const h = hitCircle(player);
    for (let t = 1; t <= maxSteps; t++) {
        moveBall(b, noRng, null);
        if (b.vy > 0 && Math.hypot(b.x - h.cx, b.y - h.cy) < h.r + BALL_R) return t;
    }
    return 0;
}

/** Pick the vertical power-hit aim that best avoids the opponent. */
function choosePowerAim(ai, world) {
    const b = world.ball;
    const opp = world.players[1 - ai.side];
    const options = POWER_AIMS.map(keys => {
        const v = standingHitVelocity(ai.side, keys, 'perfect', b);
        const land = landing({ ...b, vx: v.vx, vy: v.vy });
        const good = land && land.side !== ai.side;
        const score = good ? Math.abs(land.x - opp.x) - land.t : -Infinity;
        return { keys, score };
    });
    if (ai.rng() < ai.cfg.powerAim) {
        options.sort((a, c) => c.score - a.score);
        return options[0].keys;
    }
    return options[Math.floor(ai.rng() * options.length)].keys;
}

export function aiInput(ai, world) {
    const p = world.players[ai.side];
    const b = world.ball;
    const cfg = ai.cfg;
    const toNet = ai.side === 0 ? 1 : -1;
    const input = { left: false, right: false, up: false, down: false, hit: false };

    // The opponent just touched the ball: keep the old plan for a moment.
    if (b.lastSide === 1 - ai.side && b.touchSeq !== ai.lastTouch) ai.timer = Math.max(ai.timer, cfg.react);
    ai.lastTouch = b.touchSeq;

    if (--ai.timer <= 0) {
        ai.timer = cfg.replan;
        const land = predict(b, ai.side);
        if (land) {
            const noise = (ai.rng() - 0.5) * 2 * cfg.noise * Math.min(1, land.t / 40);
            // Stand slightly behind the ball so the touch sends it towards the net.
            ai.plan = { x: land.x - toNet * 14 + noise, t: land.t };
        } else {
            ai.plan = null;
        }
    } else if (ai.plan) {
        ai.plan.t--;
    }

    const target = ai.plan ? ai.plan.x : HOME_X[ai.side];
    const dx = target - p.x;
    if (Math.abs(dx) > 5) {
        if (dx < 0) input.left = true;
        else input.right = true;
    }

    const ballMine = ai.side === 0 ? b.x < NET.x + 20 : b.x > NET.x - 20;

    if (p.swing === 0 && ai.swingKeys && (b.lastSide === ai.side || !ballMine || b.vy <= 0)) ai.swingKeys = null;
    if (!ballMine || b.vy <= 0 || (b.touchSeq !== ai.swingTouchSeq && b.lastSide !== ai.side)) ai.swingArmed = true;

    // Once a standing swing starts, hold its vertical aim without horizontal
    // movement. In particular, never combine the fresh Hit edge with movement,
    // because physics correctly interprets that combination as a dive.
    if (p.state === 'ground' && p.swing > 0) {
        input.left = false;
        input.right = false;
        input.up = !!ai.swingKeys?.up;
        input.down = !!ai.swingKeys?.down;
    }

    // Dive for a ball that will land out of reach.
    if (cfg.dive && ai.plan && p.state === 'ground' && p.swing === 0 && Math.abs(dx) > 110 && ai.plan.t < 16 && ai.hitArmed) {
        input.hit = true;
        input.left = dx < 0;
        input.right = dx > 0;
        ai.hitArmed = false;
    }

    // Start a standing swing near a predicted descending contact. Difficulty
    // controls both timing spread and how often the AI selects its best aim.
    if (!input.hit && p.state === 'ground' && p.swing === 0 && ai.plan && Math.abs(dx) <= 5 && ballMine && b.vy > 0 && ai.swingArmed) {
        // Decide once per incoming ball. Rolling every frame of the approach
        // made even a small powerHit rate fire on most balls and biased the
        // timing early.
        if (ai.swingPlanSeq !== b.touchSeq) {
            ai.swingPlanSeq = b.touchSeq;
            ai.swingGo = ai.rng() < cfg.powerHit;
            ai.swingLead = 5 + Math.round((ai.rng() - 0.5) * 2 * cfg.swingError);
        }
        const contactIn = standingContactIn(b, p);
        if (ai.swingGo && contactIn && contactIn <= ai.swingLead) {
            ai.swingKeys = choosePowerAim(ai, world);
            ai.swingArmed = false;
            ai.swingTouchSeq = b.touchSeq;
            input.left = false;
            input.right = false;
            input.up = !!ai.swingKeys.up;
            input.down = !!ai.swingKeys.down;
            input.hit = true;
        }
    }

    // Jump to attack: leave the ground when the ball will be at spike height near
    // the top of the jump (the penguin rises for about 20 frames).
    if (!input.hit && p.state === 'ground' && p.swing === 0 && ballMine && ai.jumpArmed) {
        const meet = spikeWindow(b, ai.side, p.x, cfg.reach);
        if (meet && ai.rng() < cfg.attack) {
            // A declined attack remains available while the window is open.
            // Disarm only after an actual jump input has been chosen.
            ai.jumpArmed = false;
            input.up = true;
            ai.plan = { x: meet.x - toNet * 12, t: meet.t };
        }
    }
    if (p.state === 'ground' && !(ballMine && b.y < GROUND - 160)) ai.jumpArmed = true;
    if (p.state === 'air') ai.plan = { x: b.x - toNet * 12, t: 0 }; // steer under the ball

    // In the air: spike when the ball is about to touch.
    if (p.state === 'air') {
        const h = hitCircle(p);
        const d = Math.hypot(b.x - h.cx, b.y - h.cy);
        if (d < h.r + BALL_R + 30 && ai.hitArmed) {
            ai.spikeKeys = chooseSpike(ai, world);
            input.hit = true;
            ai.hitArmed = false;
        }
        if (ai.spikeKeys) {
            // Up/down can be held all the way; left/right would move the penguin,
            // so they are pressed only as the ball touches.
            input.up = ai.spikeKeys.up;
            input.down = ai.spikeKeys.down;
            if (d < h.r + BALL_R + 6) {
                input.left = ai.spikeKeys.left;
                input.right = ai.spikeKeys.right;
            }
        }
    }
    if (p.state === 'ground') {
        if (!input.hit) ai.hitArmed = true;
        ai.spikeKeys = null;
    }

    // Buttons must be released between presses.
    if (input.up && ai.upLast) input.up = p.state === 'air' || p.swing > 0;
    if (input.hit && ai.hitLast) input.hit = false;
    ai.upLast = input.up;
    ai.hitLast = input.hit;
    return input;
}
