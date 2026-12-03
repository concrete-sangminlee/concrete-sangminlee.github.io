// Tutorial lessons. Each lesson sets up the court, then stepLesson() advances
// one frame with player 1's input and reports 'pass' or 'fail'. No DOM, so the
// tests can check that every lesson can be passed.
import { NET, BALL_R, HOME_X, NO_INPUT, stepWorld, resetRally, placeServe, launchServe } from './physics.js';

const TOUCHES = new Set(['hit', 'powerHit', 'spike']);
const LESSON_FRAMES = 900; // 15 s per attempt
const MARKER_REACH = 20;

/**
 * kind: what the lesson watches. need: the touch that must send the ball over
 * the net ('any' accepts every touch; 'dig' passes on a touch while diving).
 */
export const LESSONS = [
    // Rings near the net: on phones the touch buttons cover x < 250 of the floor.
    // The player starts at 170, so this is a walk right, then back left.
    { id: 'move', kind: 'move', markers: [360, 280] },
    { id: 'jump', kind: 'jump' },
    { id: 'bump', kind: 'ball', need: 'any', player: 200, ball: { x: 200, y: 110, vx: 0, vy: 0 } },
    { id: 'spike', kind: 'ball', need: 'spike', player: 300, ball: { x: 285, y: 200, vx: 0.4, vy: -7 } },
    { id: 'power', kind: 'ball', need: 'powerHit', player: 200, ball: { x: 206, y: 110, vx: 0, vy: 0 } },
    { id: 'dive', kind: 'ball', need: 'dig', player: 280, ball: { x: 110, y: 150, vx: -1, vy: 0 } },
    { id: 'serve', kind: 'serve' },
];

/** Reset the court for lesson `index` and return its attempt state. */
export function startLesson(world, index) {
    const def = LESSONS[index];
    resetRally(world, 0);
    const p = world.players[0];
    if (def.player) p.x = def.player;
    if (def.kind === 'ball') {
        Object.assign(world.ball, def.ball, { angle: 0, touches: 0, touchSeq: 0, lastSide: -1 });
    } else if (def.kind === 'serve') {
        placeServe(world, 0);
    } else {
        // No ball in play: park it out of sight; stepLesson keeps it there.
        Object.assign(world.ball, { x: HOME_X[1], y: -600, vx: 0, vy: 0 });
    }
    return { index, id: def.id, frames: 0, marker: 0, last: null, grade: null, prevHit: false };
}

/** The ring to walk to in the move lesson, for the renderer. */
export function lessonTarget(lesson) {
    const def = LESSONS[lesson.index];
    if (def.kind !== 'move' || lesson.marker >= def.markers.length) return null;
    return { x: def.markers[lesson.marker], side: 0, width: 52 };
}

/**
 * Advance one frame. Returns { result: 'pass' | 'fail' | null, note, events }.
 * note: pass 'perfect' | 'good' (power hit) or 'deep' | 'short' | 'neutral'
 * (serve); fail 'down' | 'wrong' | 'time'.
 */
export function stepLesson(lesson, world, input = NO_INPUT) {
    const def = LESSONS[lesson.index];
    lesson.frames++;
    if (def.kind === 'serve') {
        // As in a match, the server stands still until the serve.
        const pressed = !!input.hit && !lesson.prevHit;
        lesson.prevHit = !!input.hit;
        if (!pressed) return { result: null, events: [] };
        launchServe(world, 0, input);
        return { result: 'pass', note: input.up ? 'deep' : input.down ? 'short' : 'neutral', events: [] };
    }

    const parked = def.kind === 'ball' ? null : { ...world.ball };
    world.rallyFrame = 0; // no Ice Wind tiebreaker in lessons
    const res = stepWorld(world, [input, NO_INPUT], { allowContacts: def.kind === 'ball' });
    if (parked) Object.assign(world.ball, parked);
    const events = res.events.filter(e => e.type !== 'ground' || def.kind === 'ball');
    const p = world.players[0];

    if (def.kind === 'move') {
        if (p.state === 'ground' && Math.abs(p.x - def.markers[lesson.marker]) < MARKER_REACH) lesson.marker++;
        if (lesson.marker >= def.markers.length) return { result: 'pass', events };
    } else if (def.kind === 'jump') {
        if (events.some(e => e.type === 'land' && e.side === 0)) return { result: 'pass', events };
    } else {
        for (const e of events) {
            if (!TOUCHES.has(e.type) || e.side !== 0) continue;
            const dig = e.type === 'hit' && p.state === 'dive';
            lesson.last = dig ? 'dig' : e.type;
            lesson.grade = e.grade || null;
            if (def.need === 'dig' && dig) return { result: 'pass', events };
        }
        const b = world.ball;
        if (def.need !== 'dig' && lesson.last && b.x > NET.x + NET.halfW + BALL_R) {
            const ok = def.need === 'any' || lesson.last === def.need;
            return { result: ok ? 'pass' : 'fail', note: ok ? lesson.grade || undefined : 'wrong', events };
        }
        if (res.scorer >= 0) {
            const wrongTouch = lesson.last && def.need !== 'any' && lesson.last !== def.need;
            return { result: 'fail', note: wrongTouch ? 'wrong' : 'down', events };
        }
    }
    if (lesson.frames >= LESSON_FRAMES) return { result: 'fail', note: 'time', events };
    return { result: null, events };
}
