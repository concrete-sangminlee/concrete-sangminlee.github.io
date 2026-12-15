// Penguin Volley physics. Pure and deterministic: no DOM, fixed 60 Hz steps,
// randomness only from the world's seeded generator. Units are logical pixels
// on an 800 x 450 court; y grows downwards.

export const W = 800;
export const H = 450;
export const GROUND = 400;
export const NET = { x: 400, halfW: 6, top: 252 };
export const BALL_R = 18;

const PLAYER = {
    halfW: 30,        // half body width, for walls and the net
    hitR: 38,         // contact circle radius (standing / jumping)
    hitY: 46,         // contact circle centre above the feet
    speed: 5.4,
    jumpV: -14,
    gravity: 0.7,
};
const BALL_G = 0.34;
const BALL_MAX = 19;
const NET_BOUNCE = 0.8;
const HIT_COOLDOWN = 10;   // frames a player cannot touch the ball again
const SPIKE_WINDOW = 10;   // frames after pressing hit in the air that a touch is a spike
const SWING_WINDOW = 10;   // contact-eligible frames after a standing hit press
const PERFECT_SWING_START = 4;
const PERFECT_SWING_END = 5;
const DIVE_FRAMES = 22;
const RECOVER_FRAMES = 16;
const DIVE_SPEED = 10.5;

export const HOME_X = [200, 600];

/** Small seeded PRNG (mulberry32). */
export function makeRng(seed = 1) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const NO_INPUT = Object.freeze({ left: false, right: false, up: false, down: false, hit: false });

export function createPlayer(side) {
    return {
        side,
        x: HOME_X[side] - (side === 0 ? 30 : -30),
        y: GROUND,
        vx: 0,
        vy: 0,
        state: 'ground', // ground | air | dive | recover
        timer: 0,
        spike: 0,
        swing: 0,
        swingAge: 0,
        cooldown: 0,
        face: side === 0 ? 1 : -1,
        input: NO_INPUT,
        prev: NO_INPUT,
        squash: 0, // landing squash, decays (visual only)
        autoSpike: false,
    };
}

export function createBall(server) {
    return {
        x: server === 0 ? 170 : 630,
        y: 110,
        vx: 0,
        vy: 0,
        angle: 0,
        touches: 0,
        touchSeq: 0,
        lastSide: -1,
    };
}

export function createWorld(seed = 1, server = 0) {
    return { players: [createPlayer(0), createPlayer(1)], ball: createBall(server), frame: 0, rallyFrame: 0, rng: makeRng(seed) };
}

/** Put players and ball back for a new rally served by `server`. */
export function resetRally(world, server) {
    world.players = [createPlayer(0), createPlayer(1)];
    world.ball = createBall(server);
    world.rallyFrame = 0;
}

/** Put a stationary ball beside `side`'s player, ready to be launched. */
export function placeServe(world, side) {
    const server = side === 1 ? 1 : 0;
    const p = world.players[server];
    const toNet = server === 0 ? 1 : -1;
    const b = createBall(server);
    // Start just outside the normal hit circle so the serve is not also counted
    // as a player touch on its first frame.
    b.x = p.x + toNet * (PLAYER.hitR + BALL_R + 4);
    b.y = p.y - PLAYER.hitY;
    world.ball = b;
    return b;
}

/**
 * Velocity for short (down), neutral, or deep (up) serves. The input naming
 * matches spike controls, while the modest speeds keep every serve playable.
 */
export function serveVelocity(side, input = NO_INPUT, power = 1) {
    const toNet = side === 1 ? -1 : 1;
    // Keep power adjustments narrow enough that every profile still clears the
    // net. Walls remain live, so a long serve stays in play rather than faulting.
    const scale = Number.isFinite(power) ? Math.max(0.95, Math.min(1.05, power)) : 1;
    let vx = 6.2;
    let vy = -10;
    if (input.down) { vx = 4; vy = -11; }
    else if (input.up) { vx = 8.1; vy = -10.2; }
    return { vx: toNet * vx * scale, vy: vy * scale };
}

/** Place and launch a serve. It begins a normal rally; there are no serve faults. */
export function launchServe(world, side, input = NO_INPUT, power = 1) {
    const server = side === 1 ? 1 : 0;
    const b = placeServe(world, server);
    const velocity = serveVelocity(server, input, power);
    b.vx = velocity.vx;
    b.vy = velocity.vy;
    // The serve button can still be held on the first rally frame. Preserve only
    // that edge so launching a serve does not also begin a standing swing.
    world.players[server].prev = { ...world.players[server].prev, hit: !!input.hit };
    return b;
}

const minX = side => (side === 0 ? PLAYER.halfW : NET.x + NET.halfW + PLAYER.halfW);
const maxX = side => (side === 0 ? NET.x - NET.halfW - PLAYER.halfW : W - PLAYER.halfW);

/** Contact circle of a player (lower and smaller while diving or getting up). */
export function hitCircle(p) {
    return p.state === 'dive' || p.state === 'recover'
        ? { cx: p.x, cy: p.y - 24, r: 32 }
        : { cx: p.x, cy: p.y - PLAYER.hitY, r: PLAYER.hitR };
}

function stepPlayer(p, input, events) {
    const pressed = k => input[k] && !p.prev[k];
    const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    p.input = input;
    if (p.cooldown > 0) p.cooldown--;
    if (p.spike > 0) p.spike--;
    if (p.swing > 0) {
        p.swing--;
        p.swingAge++;
    }
    if (p.squash > 0) p.squash *= 0.8;

    switch (p.state) {
    case 'ground':
        p.vx = dir * PLAYER.speed;
        if (dir) p.face = dir;
        if (pressed('hit') && dir !== 0) {
            p.state = 'dive';
            p.timer = DIVE_FRAMES;
            p.swing = 0;
            p.swingAge = 0;
            p.vx = dir * DIVE_SPEED;
            p.vy = -3.5;
            p.face = dir;
            events.push({ type: 'dive', side: p.side, x: p.x, y: p.y });
        } else if (pressed('hit')) {
            p.swing = SWING_WINDOW;
            p.swingAge = 0;
        } else if (pressed('up')) {
            p.state = 'air';
            p.swing = 0;
            p.swingAge = 0;
            p.vy = PLAYER.jumpV;
            events.push({ type: 'jump', side: p.side, x: p.x, y: p.y });
        }
        break;
    case 'air':
        p.vx = dir * PLAYER.speed;
        if (dir) p.face = dir;
        // Hit spikes. Pressing jump again also spikes (one-thumb play on phones):
        // that spike picks its own direction, since "up" is held on purpose.
        if (pressed('hit')) { p.spike = SPIKE_WINDOW; p.autoSpike = false; }
        else if (pressed('up')) { p.spike = SPIKE_WINDOW; p.autoSpike = true; }
        break;
    case 'dive':
        p.vx *= 0.965;
        if (--p.timer <= 0 && p.y >= GROUND) {
            p.state = 'recover';
            p.timer = RECOVER_FRAMES;
            p.vx = 0;
        }
        break;
    case 'recover':
        p.vx = 0;
        if (--p.timer <= 0) p.state = 'ground';
        break;
    }

    p.vy += PLAYER.gravity;
    p.x += p.vx;
    p.y += p.vy;
    if (p.y >= GROUND) {
        if (p.state === 'air') {
            p.state = 'ground';
            p.squash = 1;
            events.push({ type: 'land', side: p.side, x: p.x, y: GROUND });
        }
        p.y = GROUND;
        p.vy = 0;
    }
    const lo = minX(p.side);
    const hi = maxX(p.side);
    if (p.x < lo) p.x = lo;
    if (p.x > hi) p.x = hi;
    // Keep facing the net while standing still.
    if (p.state === 'ground' && dir === 0) p.face = p.side === 0 ? 1 : -1;
    p.prev = input;
}

function clampSpeed(b) {
    const s = Math.hypot(b.vx, b.vy);
    if (s > BALL_MAX) {
        b.vx *= BALL_MAX / s;
        b.vy *= BALL_MAX / s;
    }
}

/**
 * Pick the rounded net-tip normal when the ball is effectively dead-centre.
 * Incoming motion wins; lastSide supplies the same answer for a vertical ball.
 * The final fallback only applies to synthetic balls with neither history.
 */
function netTipNormalX(b) {
    if (Math.abs(b.vx) > 0.01) return b.vx > 0 ? -0.3 : 0.3;
    if (b.lastSide === 0) return -0.3;
    if (b.lastSide === 1) return 0.3;
    return b.x <= NET.x ? -0.3 : 0.3;
}

/** Walls and net only: shared by the game and by the AI's prediction. */
export function moveBall(b, rng, events) {
    // Retained for compatibility; net-tip ties no longer consume randomness.
    void rng;
    b.vy += BALL_G;
    b.x += b.vx;
    b.y += b.vy;
    b.angle += b.vx * 0.045;
    if (b.y < -600) b.y = -600; // no ceiling, but stay within reach of gravity

    if (b.x < BALL_R) {
        b.x = BALL_R;
        b.vx = Math.abs(b.vx);
        events?.push({ type: 'wall', x: b.x, y: b.y });
    } else if (b.x > W - BALL_R) {
        b.x = W - BALL_R;
        b.vx = -Math.abs(b.vx);
        events?.push({ type: 'wall', x: b.x, y: b.y });
    }

    // Net: a post with a rounded top.
    const L = NET.x - NET.halfW;
    const R = NET.x + NET.halfW;
    if (b.y < NET.top) {
        const dx = b.x - NET.x;
        const dy = b.y - NET.top;
        const d = Math.hypot(dx, dy);
        const min = BALL_R + NET.halfW;
        if (d < min) {
            let nx = d > 0 ? dx / d : 0;
            let ny = d > 0 ? dy / d : -1;
            if (Math.abs(nx) < 0.05) {
                // Keep prediction and live play identical.
                nx = netTipNormalX(b);
                const n = Math.hypot(nx, ny);
                nx /= n;
                ny /= n;
            }
            b.x = NET.x + nx * min;
            b.y = NET.top + ny * min;
            const vn = b.vx * nx + b.vy * ny;
            if (vn < 0) {
                b.vx -= (1 + NET_BOUNCE) * vn * nx;
                b.vy -= (1 + NET_BOUNCE) * vn * ny;
            }
            events?.push({ type: 'net', x: b.x, y: b.y });
        }
    } else if (b.x + BALL_R > L && b.x - BALL_R < R) {
        if (b.x < NET.x) {
            b.x = L - BALL_R;
            b.vx = -Math.abs(b.vx) * NET_BOUNCE;
        } else {
            b.x = R + BALL_R;
            b.vx = Math.abs(b.vx) * NET_BOUNCE;
        }
        events?.push({ type: 'net', x: b.x, y: b.y });
    }
}

/** Ball velocity after a spike by `side` with keys `inp` held (down: steep, up: lob). */
export function spikeVelocity(side, inp) {
    const toNet = side === 0 ? 1 : -1;
    let vx;
    let vy;
    if (inp.down) { vx = toNet * 11.5; vy = 12.5; }
    else if (inp.up) { vx = toNet * 8.5; vy = -9; }
    else { vx = toNet * 17.5; vy = 3; }
    const held = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    if (held === -toNet) vx *= 0.55; // pulling back: softer, steeper
    return { vx, vy };
}

/** Timing grade for a zero-based standing swing age. */
export function standingHitGrade(age) {
    return age >= PERFECT_SWING_START && age <= PERFECT_SWING_END ? 'perfect' : 'good';
}

// Standing power hits start below the net top, so a fixed angle either hits
// the net from the back court or flies out over the far wall from the front.
// Instead each aim asks for a clearance over the net and takes the flattest
// launch that gets it and still lands in the far court.
const POWER_CLEARANCE = { drive: 8, normal: 30, lob: 110 };
const POWER_GOOD_EXTRA_CLEARANCE = 14; // an early or late swing rises more
const POWER_SPEED = { perfect: 18.5, good: 16 };
const POWER_AWAY_SCALE = 0.8; // holding away from the net: softer, shorter

/** Does a launch from (x, y) pass `clearance` px above the net and land on the far side? */
function powerShotClears(side, x, y, vx, vy, clearance) {
    const b = { x, y, vx, vy, angle: 0, touches: 0, touchSeq: 0, lastSide: side };
    const fixed = () => 0.5;
    const events = [];
    for (let t = 1; t <= 120; t++) {
        moveBall(b, fixed, events);
        if (events.some(e => e.type === 'net')) return false;
        const crossed = side === 0 ? b.x >= NET.x : b.x <= NET.x;
        if (crossed) {
            if (b.y > NET.top - NET.halfW - BALL_R - clearance) return false;
            break;
        }
        if (b.y + BALL_R >= GROUND) return false;
        if (t === 120) return false;
    }
    const land = predictLanding({ x, y, vx, vy, angle: 0, lastSide: side });
    return !!land && land.side !== side;
}

/**
 * Velocity for a standing power hit from contact point `ball`. Down drives it
 * low over the tape, up lobs it, no vertical key is in between. Holding away
 * from the net softens it. A Perfect swing is faster and keeps its clearance;
 * a good one is slower and rises a little more.
 * @param {0 | 1} side
 * @param {{ up?: boolean, down?: boolean, left?: boolean, right?: boolean }} inp
 * @param {'perfect' | 'good'} [grade]
 * @param {{ x: number, y: number }} [ball] contact point (defaults to a home-court contact)
 */
export function standingHitVelocity(side, inp, grade = 'good', ball) {
    const toNet = side === 0 ? 1 : -1;
    const x = ball && Number.isFinite(ball.x) ? ball.x : HOME_X[side];
    const y = ball && Number.isFinite(ball.y) ? ball.y : GROUND - PLAYER.hitY - PLAYER.hitR;
    const vertical = (inp.down ? 1 : 0) - (inp.up ? 1 : 0);
    const held = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    const away = held * toNet < 0;
    const aim = vertical > 0 ? 'drive' : vertical < 0 ? 'lob' : 'normal';
    const clearance = POWER_CLEARANCE[aim] + (grade === 'perfect' ? 0 : POWER_GOOD_EXTRA_CLEARANCE);
    const full = grade === 'perfect' ? POWER_SPEED.perfect : POWER_SPEED.good;
    // Flattest angle first. A soft shot that cannot reach falls back to full
    // speed; a hard shot that would sail over the far wall and back is tried
    // softer; a clearance that cannot be met falls back to just clearing.
    const scales = away ? [POWER_AWAY_SCALE, 1, 0.7, 0.55] : [1, 0.85, 0.7, 0.55];
    for (const need of [clearance, 0]) {
        for (const scale of scales) {
            const speed = full * scale;
            for (let deg = 4; deg <= 80; deg += 2) {
                const r = (deg * Math.PI) / 180;
                const vx = toNet * speed * Math.cos(r);
                const vy = -speed * Math.sin(r);
                if (powerShotClears(side, x, y, vx, vy, need)) return { vx, vy };
            }
        }
    }
    // Pressed against the net or a wall: pop it straight up and over.
    const r = (70 * Math.PI) / 180;
    return { vx: toNet * full * 0.55 * Math.cos(r), vy: -full * 0.55 * Math.sin(r) };
}

const AUTO_SPIKES = [{ down: true }, {}, { up: true }];

/** Keys for a one-thumb spike from ball position `b`: the first that lands across the net. */
export function autoSpikeKeys(side, b) {
    for (const keys of AUTO_SPIKES) {
        const v = spikeVelocity(side, keys);
        const land = predictLanding({ x: b.x, y: b.y, vx: v.vx, vy: v.vy, angle: 0, lastSide: side });
        if (land && land.side !== side) return keys;
    }
    return AUTO_SPIKES[1];
}

function contactCandidate(p, b) {
    if (p.cooldown > 0) return null;
    const h = hitCircle(p);
    const dx = b.x - h.cx;
    const dy = b.y - h.cy;
    const d = Math.hypot(dx, dy);
    const min = BALL_R + h.r;
    if (d >= min) return null;
    return {
        h,
        dx,
        dy,
        d,
        min,
        nx: d > 0 ? dx / d : 0,
        ny: d > 0 ? dy / d : -1,
    };
}

function touchBall(p, b, events, contact = contactCandidate(p, b)) {
    if (!contact) return false;
    const { h, min, nx, ny } = contact;
    b.x = h.cx + nx * min;
    b.y = h.cy + ny * min;
    const toNet = p.side === 0 ? 1 : -1;
    const inp = p.input;
    let type = 'hit';
    let grade;
    if (p.state === 'ground' && p.swing > 0) {
        grade = standingHitGrade(p.swingAge);
        const v = standingHitVelocity(p.side, inp, grade, b);
        b.vx = v.vx;
        b.vy = v.vy;
        p.swing = 0;
        type = 'powerHit';
    } else if (p.state === 'air' && p.spike > 0) {
        // Jump-button spike (one thumb): the steepest of smash, drive and lob
        // that clears the net from where the ball is.
        const keys = p.autoSpike ? autoSpikeKeys(p.side, b) : inp;
        const v = spikeVelocity(p.side, keys);
        b.vx = v.vx;
        b.vy = v.vy;
        p.spike = 0;
        type = 'spike';
    } else if (p.state === 'dive') {
        b.vx = toNet * 3 + p.vx * 0.2;
        b.vy = -12.5;
    } else {
        const sp = Math.max(9.5, Math.hypot(b.vx, b.vy) * 0.8);
        b.vx = nx * sp + p.vx * 0.45;
        b.vy = ny * sp + Math.min(0, p.vy) * 0.4;
        if (ny < 0.6) b.vy = Math.min(b.vy, -8.5);
        // A bump carries the ball a little towards the net unless the player pulls
        // away, so a ball cannot bounce on one spot forever.
        const held = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
        if (held !== -toNet) b.vx += toNet * 2;
    }
    clampSpeed(b);
    p.cooldown = HIT_COOLDOWN;
    b.touches = b.lastSide === p.side ? b.touches + 1 : 1;
    b.touchSeq++;
    b.lastSide = p.side;
    const event = { type, side: p.side, x: b.x, y: b.y, power: Math.hypot(b.vx, b.vy) };
    if (grade) event.grade = grade;
    events.push(event);
    return true;
}

/** Resolve two contacts found from the same pre-contact ball state. */
function clashBall(players, b, contacts, events) {
    // Move the ball just above both contact circles without preferring either
    // player. Cooldowns prevent an immediate repeat contact next frame.
    let clearY = b.y;
    for (const { h, min } of contacts) {
        const dx = b.x - h.cx;
        if (Math.abs(dx) < min) {
            clearY = Math.min(clearY, h.cy - Math.sqrt(min * min - dx * dx));
        }
    }
    b.y = clearY;
    b.vx = b.vx * 0.25 + (players[0].vx + players[1].vx) * 0.25;
    b.vy = -12.5;
    clampSpeed(b);
    for (const p of players) {
        p.cooldown = HIT_COOLDOWN;
        p.spike = 0;
        p.swing = 0;
    }
    b.touches = 0;
    b.lastSide = -1;
    b.touchSeq++;
    events.push({ type: 'clash', sides: [0, 1], x: b.x, y: b.y, power: Math.hypot(b.vx, b.vy) });
}

/** Where the ball lands if nobody touches it: { x, side, t } (side 0 = left court), or null. */
export function predictLanding(ball, maxSteps = 200) {
    const b = { ...ball };
    const fixed = () => 0.5;
    for (let t = 1; t <= maxSteps; t++) {
        moveBall(b, fixed, null);
        if (b.y + BALL_R >= GROUND) return { x: b.x, side: b.x < NET.x ? 0 : 1, t };
    }
    return null;
}

/**
 * Advance one frame. `inputs` is [p1, p2]. `options.maxTouches` is opt-in;
 * null, zero, or omission leaves touches unlimited.
 * `options.allowContacts` is true (default), false, or [side0, side1] to let
 * only some players touch the ball (spike practice: player 2 stands aside).
 * @param {{ maxTouches?: number | null, allowContacts?: boolean | boolean[] }} [options]
 */
export function stepWorld(world, inputs, options = {}) {
    const events = /** @type {any[]} */ ([]);
    world.frame++;
    world.rallyFrame = (world.rallyFrame || 0) + 1;
    world.players.forEach((p, i) => stepPlayer(p, inputs[i] || NO_INPUT, events));
    const b = world.ball;
    moveBall(b, world.rng, events);
    // Exceptional rallies get an increasing icy downdraft after 45 seconds.
    // It is symmetric, deterministic, and guarantees arcade matches progress.
    if (world.rallyFrame === 2701) events.push({ type: 'iceWind' });
    if (world.rallyFrame > 2700) b.vy += Math.min(1.2, (world.rallyFrame - 2700) * 0.01);

    // Detect against one shared ball state. Sequential detection gave side 1 an
    // ordering advantage because side 0 could move the ball before its check.
    let contactSide = -1;
    const allow = options.allowContacts;
    if (allow !== false) {
        const contacts = world.players.map((p, i) => (Array.isArray(allow) && !allow[i] ? null : contactCandidate(p, b)));
        if (contacts[0] && contacts[1]) {
            clashBall(world.players, b, contacts, events);
        } else if (contacts[0]) {
            touchBall(world.players[0], b, events, contacts[0]);
            contactSide = 0;
        } else if (contacts[1]) {
            touchBall(world.players[1], b, events, contacts[1]);
            contactSide = 1;
        }
    }

    const maxTouches = Number.isFinite(options.maxTouches) && options.maxTouches > 0
        ? Math.floor(options.maxTouches)
        : 0;
    if (maxTouches && contactSide >= 0 && b.touches > maxTouches) {
        const scorer = 1 - contactSide;
        events.push({
            type: 'touchFault',
            offender: contactSide,
            side: scorer,
            x: b.x,
            y: b.y,
            touches: b.touches,
            maxTouches,
        });
        return { events, scorer, reason: 'touchFault' };
    }

    if (b.y + BALL_R >= GROUND) {
        b.y = GROUND - BALL_R;
        const scorer = b.x < NET.x ? 1 : 0;
        events.push({ type: 'ground', x: b.x, y: GROUND, side: scorer === 1 ? 0 : 1 });
        return { events, scorer, reason: 'ground' };
    }
    return { events, scorer: -1, reason: null };
}
