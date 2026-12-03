// Penguin Volley logic tests (node --test). The game modules have no DOM
// dependencies apart from main/render/input/audio, which are checked only for
// what they reference in index.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const DIR = new URL('../apps/penguin-volley/', import.meta.url);
const read = rel => fs.readFileSync(new URL(rel, DIR), 'utf8');
const physics = await import(new URL('js/physics.js', DIR));
const { createAI, aiInput, aiServeInput } = await import(new URL('js/ai.js', DIR));
const { STRINGS } = await import(new URL('js/i18n.js', DIR));
const statsMod = await import(new URL('js/stats.js', DIR));
const { ACHIEVEMENTS, newlyEarned } = await import(new URL('js/achievements.js', DIR));
const { LESSONS, startLesson, stepLesson } = await import(new URL('js/tutorial.js', DIR));
const ms = await import(new URL('js/matchstats.js', DIR));
const { dailyChallenge, previousDay, dayId, DAILY_POINTS } = await import(new URL('js/daily.js', DIR));
const { createWorld, stepWorld, resetRally, launchServe, standingHitVelocity, spikeVelocity, autoSpikeKeys, predictLanding, NO_INPUT, NET } = physics;

const press = (keys = {}) => ({ ...NO_INPUT, ...keys });

// ------------------------------------------------------------------ text and markup
test('English and Korean strings have the same shape', () => {
    const shape = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v)
        ? shape(v, `${p}${k}.`)
        : [`${p}${k}:${Array.isArray(v) ? `array${v.length}` : typeof v}`]));
    assert.deepEqual(shape(STRINGS.ko).sort(), shape(STRINGS.en).sort());
    for (const a of ACHIEVEMENTS) assert.equal(STRINGS.en.ach[a.id]?.length, 2, a.id);
    for (const l of LESSONS) {
        assert.equal(typeof STRINGS.en.lessons[l.id], 'string', l.id);
        for (const keys of Object.values(STRINGS.en.lessonKeys)) assert.equal(typeof STRINGS.en.lessonText[l.id](keys), 'string');
    }
});

test('index.html has every element main.js looks up and every data-i18n key', () => {
    const html = read('index.html');
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    const ids2 = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(ids.size, ids2.length, 'duplicate ids');
    const used = [...read('js/main.js').matchAll(/\$\('#([\w-]+)/g)].map(m => m[1]);
    for (const id of used) assert.ok(ids.has(id), `#${id} missing`);
    for (const [, key] of html.matchAll(/data-i18n(?:-label)?="([^"]+)"/g)) {
        assert.equal(typeof STRINGS.en[key], 'string', `en.${key}`);
        assert.equal(typeof STRINGS.ko[key], 'string', `ko.${key}`);
    }
});

test('the service worker precaches every module and icon', () => {
    const sw = read('service-worker.js');
    for (const dir of ['js', 'icons']) {
        for (const f of fs.readdirSync(new URL(`${dir}/`, DIR))) assert.ok(sw.includes(`'./${dir}/${f}'`), `${dir}/${f}`);
    }
});

// ------------------------------------------------------------------ physics and CPU
test('the simulation is deterministic', () => {
    const run = () => {
        const world = createWorld(42, 0);
        const ais = [createAI(0, 'normal', 1), createAI(1, 'hard', 2)];
        launchServe(world, 0, aiServeInput(ais[0], world));
        for (let f = 0; f < 1500; f++) {
            if (stepWorld(world, [aiInput(ais[0], world), aiInput(ais[1], world)]).scorer >= 0) {
                resetRally(world, 0);
                launchServe(world, 0, aiServeInput(ais[0], world));
            }
        }
        return JSON.stringify([world.ball, world.players.map(p => [p.x, p.y, p.state])]);
    };
    assert.equal(run(), run());
});

test('standing power hits from your own court land in the far court', () => {
    let ok = 0;
    let n = 0;
    for (const side of [0, 1]) {
        for (let x = 40; x <= 360; x += 20) {
            for (const y of [300, 320, 340]) {
                const bx = side === 0 ? x : 800 - x;
                for (const keys of [{}, { up: true }, { down: true }, { left: true }, { right: true }]) {
                    for (const grade of ['good', 'perfect']) {
                        const v = standingHitVelocity(side, keys, grade, { x: bx, y });
                        assert.ok(Math.hypot(v.vx, v.vy) <= 18.5 + 1e-9);
                        const land = predictLanding({ x: bx, y, vx: v.vx, vy: v.vy, angle: 0, lastSide: side });
                        n++;
                        if (land && land.side !== side) ok++;
                    }
                }
            }
        }
    }
    assert.ok(ok / n > 0.97, `${ok}/${n}`);
});

test('one-thumb spikes always clear the net', () => {
    for (const side of [0, 1]) {
        for (let x = 40; x <= 370; x += 10) {
            for (let y = 120; y <= 240; y += 10) {
                const bx = side === 0 ? x : 800 - x;
                const v = spikeVelocity(side, autoSpikeKeys(side, { x: bx, y }));
                const land = predictLanding({ x: bx, y, vx: v.vx, vy: v.vy, angle: 0, lastSide: side });
                assert.ok(land && land.side !== side, `side ${side} at ${bx},${y}`);
            }
        }
    }
});

test('CPU rallies always finish and never produce NaN', () => {
    for (const maxTouches of [0, 3]) {
        const world = createWorld(7, 0);
        const ais = [createAI(0, 'easy', 3), createAI(1, 'hard', 4)];
        let server = 0;
        for (let r = 0; r < 120; r++) {
            resetRally(world, server);
            launchServe(world, server, aiServeInput(ais[server], world));
            let res;
            for (let f = 0; f < 6000 && !(res?.scorer >= 0); f++) {
                res = stepWorld(world, [aiInput(ais[0], world), aiInput(ais[1], world)], { maxTouches });
                assert.ok([world.ball.x, world.ball.y, world.ball.vx, world.ball.vy].every(Number.isFinite));
            }
            assert.ok(res.scorer >= 0, 'stuck rally');
            server = res.scorer;
        }
    }
});

test('harder CPU levels win more points', () => {
    const share = (strong, weak) => {
        let won = 0;
        let total = 0;
        for (let i = 0; i < 12; i++) {
            const swap = i % 2 === 1;
            const levels = swap ? [weak, strong] : [strong, weak];
            const world = createWorld(900 + i, 0);
            const ais = [createAI(0, levels[0], i * 3 + 1), createAI(1, levels[1], i * 7 + 5)];
            const score = [0, 0];
            let server = i % 2;
            while (score[0] < 7 && score[1] < 7) {
                resetRally(world, server);
                launchServe(world, server, aiServeInput(ais[server], world));
                let res;
                do res = stepWorld(world, [aiInput(ais[0], world), aiInput(ais[1], world)]); while (res.scorer < 0);
                score[res.scorer]++;
                server = res.scorer;
            }
            won += score[swap ? 1 : 0];
            total += score[0] + score[1];
        }
        return won / total;
    };
    const ne = share('normal', 'easy');
    const hn = share('hard', 'normal');
    console.log(`level shares: normal-easy ${ne.toFixed(2)}, hard-normal ${hn.toFixed(2)}`);
    assert.ok(ne > 0.55, `normal vs easy ${ne.toFixed(2)}`);
    assert.ok(hn > 0.55, `hard vs normal ${hn.toFixed(2)}`);
});

// ------------------------------------------------------------------ tutorial
/** Run a lesson with `script(frame, world)` as input until it ends. */
function runLesson(index, script) {
    const world = createWorld(5, 0);
    const lesson = startLesson(world, index);
    for (let f = 0; f < 1000; f++) {
        const res = stepLesson(lesson, world, script(f, world));
        if (res.result) return res;
    }
    return { result: null };
}
const lessonIndex = id => LESSONS.findIndex(l => l.id === id);
const solvable = (id, scripts) => scripts.map(s => runLesson(lessonIndex(id), s)).filter(r => r.result === 'pass');

test('every tutorial lesson can be passed', () => {
    let marker = 0;
    assert.equal(runLesson(lessonIndex('move'), (f, w) => {
        const p = w.players[0];
        if (marker === 0 && Math.abs(p.x - 360) < 20) marker = 1;
        return press(marker === 0 ? { right: true } : { left: true });
    }).result, 'pass');
    assert.equal(runLesson(lessonIndex('jump'), f => press({ up: f === 2 })).result, 'pass');

    // Bump: stay a little behind the falling ball, as a person would.
    assert.equal(runLesson(lessonIndex('bump'), (f, w) => {
        const land = predictLanding(w.ball);
        const dx = (land ? land.x : w.ball.x) - 16 - w.players[0].x;
        return press({ left: dx < -4, right: dx > 4 });
    }).result, 'pass');

    const spikes = [];
    for (let jump = 0; jump < 40; jump += 2) for (let late = 4; late < 34; late += 2) spikes.push(f => press({ up: f === jump, hit: f === jump + late }));
    assert.ok(solvable('spike', spikes).length > 0, 'spike');

    const power = [];
    for (let k = 0; k < 45; k++) power.push(f => press({ hit: f === k }));
    const powerPasses = solvable('power', power);
    assert.ok(powerPasses.some(r => r.note === 'perfect'), 'perfect power hit');
    assert.ok(powerPasses.length >= 3, 'power hit window');

    const dives = [];
    for (let k = 0; k < 30; k++) dives.push(f => press({ left: f <= k + 25, hit: f === k }));
    assert.ok(solvable('dive', dives).length > 0, 'dive');

    assert.deepEqual(runLesson(lessonIndex('serve'), f => press({ hit: f === 3, up: true })), { result: 'pass', note: 'deep', events: [] });
});

test('tutorial lessons fail for the wrong move', () => {
    assert.deepEqual(runLesson(lessonIndex('bump'), () => NO_INPUT).result, 'fail');
    const spike = runLesson(lessonIndex('spike'), () => NO_INPUT);
    assert.equal(spike.result, 'fail');
    assert.equal(spike.note, 'wrong');
    assert.equal(runLesson(lessonIndex('dive'), () => NO_INPUT).note, 'down');
    // A serve needs a fresh press: holding Hit from before does nothing.
    assert.equal(runLesson(lessonIndex('serve'), () => press({ hit: true })).result, 'pass');
    const world = createWorld(1, 0);
    const lesson = startLesson(world, lessonIndex('serve'));
    lesson.prevHit = true;
    assert.equal(stepLesson(lesson, world, press({ hit: true })).result, null);
});

// ------------------------------------------------------------------ records
test('older saved records carry over to schema v4', () => {
    const v2 = { version: 2, cpu: { hard: { w: 3, l: 1 } }, bo3: { arcade: { easy: { w: 1, l: 0 } } }, longestRally: 12, shares: 'x', achievements: { firstWin: '2026-01-02', 'bad id!': '2026-01-02', sweep: 'yesterday' } };
    globalThis.localStorage = { getItem: () => JSON.stringify(v2), setItem() {} };
    try {
        const s = statsMod.loadStats();
        assert.equal(s.version, 4);
        assert.deepEqual(s.cpu.hard, { w: 3, l: 1 });
        assert.deepEqual(s.bo3.arcade.easy, { w: 1, l: 0 });
        assert.equal(s.shares, 0);
        assert.deepEqual(s.achievements, { firstWin: '2026-01-02' });
        assert.deepEqual(s.daily, { wins: 0, streak: 0, bestStreak: 0, lastWin: null, lastPlayed: null });
        assert.equal(s.tutorialsCompleted, 0);
    } finally {
        delete globalThis.localStorage;
    }
});

test('daily wins build a streak of consecutive days', () => {
    let s = statsMod.resetStats();
    s = statsMod.recordDaily(s, '2026-12-30', false).stats;
    assert.equal(s.daily.wins, 0);
    let r = statsMod.recordDaily(s, '2026-12-30', true);
    assert.ok(r.firstWin);
    r = statsMod.recordDaily(r.stats, '2026-12-30', true);
    assert.ok(!r.firstWin);
    s = statsMod.recordDaily(r.stats, '2026-12-31', true).stats;
    s = statsMod.recordDaily(s, '2027-01-01', true).stats;
    assert.deepEqual([s.daily.wins, s.daily.streak, s.daily.bestStreak], [3, 3, 3]);
    assert.equal(statsMod.currentDailyStreak(s, '2027-01-02'), 3);
    assert.equal(statsMod.currentDailyStreak(s, '2027-01-03'), 0);
    s = statsMod.recordDaily(s, '2027-01-03', true).stats;
    assert.deepEqual([s.daily.streak, s.daily.bestStreak], [1, 3]);
    assert.ok(newlyEarned(s).includes('daily1') && newlyEarned(s).includes('daily3'));
});

test('achievements read records and the finished match', () => {
    let s = statsMod.resetStats();
    assert.deepEqual(newlyEarned(s), []);
    s = statsMod.recordMatch(s, { mode: 'cpu', level: 'hard', rules: 'competitive', format: 'bo3', won: true, longestRally: 21 }).stats;
    assert.deepEqual(newlyEarned(s).sort(), ['beatHard', 'beatNormal', 'firstWin', 'rally20']);
    const match = { mode: 'cpu', won: true, format: 'bo3', sets: [2, 0], comeback: true, deuceSet: true };
    assert.ok(['sweep', 'comeback', 'deuce'].every(id => newlyEarned(s, match).includes(id)));
    assert.ok(!newlyEarned(s, { ...match, mode: '2p' }).includes('sweep'));
    s = statsMod.unlockAchievements(s, newlyEarned(s, match), new Date(2026, 9, 6));
    assert.equal(s.achievements.sweep, '2026-10-06');
    s = statsMod.unlockAchievements(s, ['sweep'], new Date(2027, 0, 1));
    assert.equal(s.achievements.sweep, '2026-10-06');
    s = statsMod.recordTutorialComplete(s);
    assert.deepEqual(newlyEarned(s), ['graduate']);
    // Daily matches stay out of the per-level records.
    const before = JSON.stringify(s.cpu);
    s = statsMod.recordMatch(s, { mode: 'daily', level: 'hard', won: true, spikes: 2 }).stats;
    assert.equal(JSON.stringify(s.cpu), before);
});

test('match stats count spikes, Perfect hits, digs and aces', () => {
    const m = ms.createMatchStats();
    const world = { players: [{ state: 'ground' }, { state: 'dive' }] };
    ms.startRallyStats(m, 0);
    ms.countPoint(m, 0, 'ground'); // untouched serve
    ms.startRallyStats(m, 0);
    ms.countEvent(m, { type: 'hit', side: 1 }, world); // a dig
    ms.countEvent(m, { type: 'spike', side: 0 }, world);
    ms.countEvent(m, { type: 'powerHit', side: 0, grade: 'perfect' }, world);
    ms.countEvent(m, { type: 'powerHit', side: 0, grade: 'good' }, world);
    ms.countPoint(m, 0, 'ground'); // touched: not an ace
    ms.startRallyStats(m, 1);
    ms.countPoint(m, 1, 'touchFault'); // a fault is not an ace
    assert.deepEqual(m.sides, [{ spikes: 1, perfects: 1, digs: 0, aces: 1 }, { spikes: 0, perfects: 0, digs: 1, aces: 0 }]);
});

// ------------------------------------------------------------------ daily challenge
test('the daily challenge is fixed per day and varies across days', () => {
    const a = dailyChallenge(new Date(2026, 9, 6, 8));
    assert.deepEqual(a, dailyChallenge(new Date(2026, 9, 6, 23, 59)));
    assert.equal(a.id, '2026-10-06');
    assert.equal(dailyChallenge(new Date(2026, 0, 1)).number, 1);
    const seen = { level: new Set(), rules: new Set(), deficit: new Set() };
    for (let d = 0; d < 60; d++) {
        const c = dailyChallenge(new Date(2026, 9, 1 + d));
        assert.ok(['normal', 'hard'].includes(c.level));
        assert.ok(['arcade', 'competitive'].includes(c.rules));
        assert.equal(c.points, DAILY_POINTS);
        assert.ok(c.start[0] === 0 && c.start[1] >= 2 && c.start[1] <= 4);
        seen.level.add(c.level);
        seen.rules.add(c.rules);
        seen.deficit.add(c.start[1]);
    }
    assert.deepEqual([seen.level.size, seen.rules.size, seen.deficit.size], [2, 2, 3]);
    assert.equal(previousDay('2027-01-01'), '2026-12-31');
    assert.equal(previousDay('2028-03-01'), '2028-02-29');
    assert.equal(dayId(new Date(2026, 1, 3)), '2026-02-03');
    assert.ok(NET.x === 400);
});
