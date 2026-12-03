// Temporary browser checks for Penguin Volley v4 (removed before merge).
import { chromium, devices } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:8080/penguin-volley/';
const OUT = 'pv9-shots';
fs.mkdirSync(OUT, { recursive: true });
const results = [];
let failed = 0;
function check(name, ok, detail = '') {
    results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
    if (!ok) failed++;
}

async function open(context, query = '?debug') {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await page.goto(BASE + query);
    if (query.includes('debug')) await page.waitForFunction(() => window.__penguinVolley);
    return { page, errors };
}

const state = page => page.evaluate(() => {
    const g = window.__penguinVolley.game;
    return { phase: g.phase, scores: [...g.scores], sets: [...g.sets], setNumber: g.setNumber, server: g.server, message: g.message, winner: g.winner, lastEvent: g.lastEvent, format: g.format, mode: g.mode };
});
const waitPhase = (page, phase, timeout = 15000) => page.waitForFunction(p => window.__penguinVolley.game.phase === p, phase, { timeout });

/** Get from ready/serve into play; the human serves with Space. */
async function toPlay(page) {
    await page.waitForFunction(() => ['serve', 'play'].includes(window.__penguinVolley.game.phase), null, { timeout: 15000 });
    const s = await state(page);
    if (s.phase === 'serve' && s.server === 0) {
        await page.keyboard.down('Space');
        await page.waitForTimeout(80);
        await page.keyboard.up('Space');
    }
    await waitPhase(page, 'play');
}

/** Hold the rally (ball high above the court), then drop the ball on the loser's side. */
async function forcePoint(page, scorer, scoresBefore) {
    await toPlay(page);
    await page.evaluate(scores => {
        const g = window.__penguinVolley.game;
        if (scores) g.scores = [...scores];
        const b = g.world.ball;
        b.x = 400; b.y = -600; b.vx = 0; b.vy = 0;
    }, scoresBefore);
    await page.waitForTimeout(800); // enough rally frames for a highlight
    await page.evaluate(side => {
        const g = window.__penguinVolley.game;
        const loser = 1 - side;
        g.world.players[loser].cooldown = 40;
        g.world.players[side].cooldown = 40;
        const b = g.world.ball;
        b.x = loser === 1 ? 620 : 180; b.y = 372; b.vx = 0; b.vy = 4;
        b.lastSide = -1; b.touches = 0;
    }, scorer);
    await page.waitForFunction(() => ['point', 'over'].includes(window.__penguinVolley.game.phase), null, { timeout: 5000 });
}

const browser = await chromium.launch();
async function section(name, fn) {
    try {
        await fn();
    } catch (err) {
        check(`${name} section finished`, false, err.message.split('\n')[0]);
    }
}

// ---------------------------------------------------------------- desktop, English
await section('desktop', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    const { page, errors } = await open(context);
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    check('defaults keep single set and arcade', await page.evaluate(() => {
        const s = window.__penguinVolley.settings;
        return s.format === 'single' && s.rules === 'arcade' && s.theme === 'ice';
    }));
    await page.click('[data-format="bo3"]');
    await page.click('[data-points="5"]');
    await page.click('[data-theme="night"]');
    check('format/theme buttons pressed', await page.evaluate(() =>
        document.querySelector('[data-format="bo3"]').getAttribute('aria-pressed') === 'true'
        && document.querySelector('[data-theme="night"]').getAttribute('aria-pressed') === 'true'));
    check('night arena on html and theme-color', await page.evaluate(() =>
        document.documentElement.dataset.arena === 'night' && document.querySelector('meta[name="theme-color"]').content === '#101b42'));
    check('touch layout hidden on desktop', await page.evaluate(() => document.querySelector('.touch-pref').hidden));
    await page.screenshot({ path: `${OUT}/01-menu-night.png` });

    await page.click('[data-mode="cpu"]');
    // Set 1: 3-3 -> CPU point (3-4: set point CPU) -> P1 point (4-4: Arcade tie, set point both) -> P1 wins 5-4.
    await forcePoint(page, 1, [3, 3]);
    await waitPhase(page, 'ready');
    let s = await state(page);
    check('set point for leader', s.message === 'Set point!' && s.scores.join() === '3,4', s);
    await forcePoint(page, 0);
    await waitPhase(page, 'ready');
    s = await state(page);
    check('arcade tie at 4-4 is set point', s.message === 'Set point!' && s.scores.join() === '4,4', s);
    await page.screenshot({ path: `${OUT}/02-night-setpoint.png` });
    await forcePoint(page, 0);
    s = await state(page);
    check('set 1 won message', s.message === 'P1 wins set 1' && s.sets.join() === '1,0', s);
    await waitPhase(page, 'ready', 8000);
    s = await state(page);
    check('set 2 starts 0-0, CPU serves', s.setNumber === 2 && s.scores.join() === '0,0' && s.server === 1, s);
    // Set 2: 3-2 -> P1 (4-2: match point) -> P1 wins.
    await forcePoint(page, 0, [3, 2]);
    await waitPhase(page, 'ready');
    s = await state(page);
    check('match point in set 2', s.message === 'Match point!', s);
    await forcePoint(page, 0);
    await waitPhase(page, 'over', 8000);
    await page.waitForFunction(() => document.activeElement?.closest('#over'), null, { timeout: 2000 }).catch(() => {});
    const over = await page.evaluate(() => ({
        title: document.querySelector('#over-title').textContent,
        score: document.querySelector('#over-score').textContent,
        detail: document.querySelector('#over-detail').textContent,
        replay: !document.querySelector('#replay').hidden,
        share: !document.querySelector('#share').hidden,
        sets: document.querySelector('#game-status-sets').textContent,
        bo3: window.__penguinVolley.stats.bo3.arcade.normal,
        single: window.__penguinVolley.stats.cpu.normal,
        focus: document.activeElement?.closest('#over') !== null,
    }));
    check('bo3 result screen', over.title === 'You win!' && over.score === '2 : 0' && over.detail === '1: 5–4 · 2: 5–2', over);
    check('replay and share offered', over.replay && over.share, over);
    check('sets status localized', over.sets === '2 to 0', over.sets);
    check('bo3 stats recorded separately', over.bo3.w === 1 && over.single.w === 0, over);
    check('focus moves into result dialog', over.focus);
    const btns = await page.evaluate(() => ['#replay', '#share'].map(id => document.querySelector(id).getBoundingClientRect()).map(r => ({ w: Math.round(r.width), h: Math.round(r.height) })));
    check('result actions fit on one line', btns.every(b => b.h <= 40 && b.w > 80), btns);
    await page.screenshot({ path: `${OUT}/03-bo3-result.png` });

    // Replay: start, Escape, start again and let it finish.
    await page.click('#replay');
    await waitPhase(page, 'replay');
    await page.waitForTimeout(400);
    const rp = await page.evaluate(() => ({
        skip: !document.querySelector('#replay-skip').hidden,
        badge: !document.querySelector('#replay-badge').hidden,
        focus: document.activeElement?.id,
        overHidden: document.querySelector('#over').hidden,
        index: window.__penguinVolley.game.replayState.index,
        frames: window.__penguinVolley.game.replayState.frames.length,
        viewed: window.__penguinVolley.stats.highlightsViewed,
    }));
    check('replay UI', rp.skip && rp.badge && rp.focus === 'replay-skip' && rp.overHidden && rp.index > 0 && rp.viewed === 1, rp);
    await page.screenshot({ path: `${OUT}/04-replay.png` });
    await page.keyboard.press('Escape');
    await waitPhase(page, 'over', 3000);
    check('Escape ends replay', await page.evaluate(() => !document.querySelector('#over').hidden && document.querySelector('#replay-skip').hidden));
    await page.click('#replay');
    const t0 = Date.now();
    await waitPhase(page, 'replay');
    await waitPhase(page, 'over', 20000);
    const took = (Date.now() - t0) / 1000;
    check('replay plays to the end in about real time', took > 1 && took < 12, `${took.toFixed(1)} s for ${rp.frames} snapshots`);

    // Share: clipboard fallback, then a failing Web Share, an aborted one, and a working one.
    await page.click('#share');
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Result copied', null, { timeout: 3000 }).catch(() => {});
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('share falls back to clipboard', clip.startsWith('Penguin Volley: I won 2–0 (5–4, 5–2).') && clip.includes('/penguin-volley/'), clip);
    await page.evaluate(() => { navigator.share = () => Promise.reject(new DOMException('denied', 'NotAllowedError')); document.querySelector('#toast').textContent = ''; });
    await page.click('#share');
    await page.waitForTimeout(300);
    check('rejected Web Share copies instead', await page.evaluate(() => document.querySelector('#toast').textContent === 'Result copied' && window.__penguinVolley.stats.shares === 2));
    await page.evaluate(() => { navigator.share = () => Promise.reject(new DOMException('closed', 'AbortError')); document.querySelector('#toast').textContent = ''; });
    await page.click('#share');
    await page.waitForTimeout(300);
    check('aborted share is silent', await page.evaluate(() => document.querySelector('#toast').textContent === '' && window.__penguinVolley.stats.shares === 2));
    await page.evaluate(() => { navigator.share = () => Promise.resolve(); });
    await page.click('#share');
    await page.waitForTimeout(300);
    check('Web Share success', await page.evaluate(() => document.querySelector('#toast').textContent === 'Result shared' && window.__penguinVolley.stats.shares === 3));

    // Power hits: rematch, then set up a standing swing just before contact.
    await page.click('#over [data-action="rematch"]');
    await toPlay(page);
    const hit = async age => page.evaluate(a => {
        const g = window.__penguinVolley.game;
        const p = g.world.players[0];
        Object.assign(p, { x: 200, y: 400, vx: 0, vy: 0, state: 'ground', swing: 10 - a, swingAge: a - 1, cooldown: 0 });
        g.world.players[1].cooldown = 40;
        Object.assign(g.world.ball, { x: 200, y: 296, vx: 0, vy: 2, lastSide: 1, touches: 1 });
        g.lastEvent = 'served';
        return new Promise(resolve => setTimeout(() => resolve({ ev: g.lastEvent, perfect: g.perfectHits, vx: g.world.ball.vx, toast: document.querySelector('#toast').textContent }), 120));
    }, age);
    const perfect = await hit(5);
    check('perfect power hit', perfect.ev === 'perfect' && perfect.perfect === 1 && perfect.vx > 0 && perfect.toast === 'Perfect!', perfect);
    const good = await hit(1);
    check('good power hit', good.ev === 'powerHit' && good.perfect === 1 && good.vx > 0, good);

    // Theme and resize while playing.
    await page.setViewportSize({ width: 900, height: 600 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${OUT}/05-night-resized.png` });
    check('no console errors (desktop)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- competitive and practice
await section('rules', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    await page.click('[data-rules="competitive"]');
    await page.click('[data-format="bo3"]');
    await page.click('[data-points="5"]');
    await page.click('[data-mode="cpu"]');
    await forcePoint(page, 0, [4, 3]);
    let s = await state(page);
    check('competitive 5-3 wins the set', s.sets.join() === '1,0', s);
    await waitPhase(page, 'ready', 8000);
    await forcePoint(page, 0, [4, 4]);
    await waitPhase(page, 'ready');
    s = await state(page);
    check('competitive 5-4 is match point, not a win', s.sets.join() === '1,0' && s.message === 'Match point!', s);
    await toPlay(page);
    await page.evaluate(() => {
        const g = window.__penguinVolley.game;
        g.scores = [4, 4];
        const p = g.world.players[0];
        Object.assign(p, { x: 200, y: 400, vx: 0, vy: 0, state: 'ground', swing: 0, cooldown: 0 });
        g.world.players[1].cooldown = 40;
        Object.assign(g.world.ball, { x: 200, y: 296, vx: 0, vy: 2, lastSide: 0, touches: 3 });
    });
    await page.waitForFunction(() => ['point', 'over'].includes(window.__penguinVolley.game.phase), null, { timeout: 5000 });
    const reason = await page.evaluate(() => window.__penguinVolley.game.pointReason);
    await waitPhase(page, 'ready', 5000);
    s = await state(page);
    // 4-5 in set 2 with sets 1-0: CPU has set point (6-4 would win), P1 does not.
    check('fourth touch is a fault', reason === 'touchFault' && s.scores.join() === '4,5' && s.message === 'Set point!', { reason, ...s });

    await page.evaluate(() => window.__penguinVolley.startMatch('practice'));
    s = await state(page);
    check('practice ignores best of 3', s.mode === 'practice' && s.format === 'single', s);
    await page.evaluate(() => { window.__penguinVolley.game.practice.attempts = 9; });
    await waitPhase(page, 'serve', 15000);
    await page.keyboard.down('Space');
    await page.waitForTimeout(80);
    await page.keyboard.up('Space');
    await waitPhase(page, 'over', 15000);
    const pr = await page.evaluate(() => ({ replay: document.querySelector('#replay').hidden, share: !document.querySelector('#share').hidden, title: document.querySelector('#over-title').textContent, shareW: document.querySelector('#share').getBoundingClientRect().width, rematchW: document.querySelector('#over [data-action="rematch"]').getBoundingClientRect().width }));
    check('practice result: no replay, share offered', pr.replay && pr.share && pr.title === 'Practice complete', pr);
    check('single result action is full width', Math.abs(pr.shareW - pr.rematchW) < 2, pr);
    await page.screenshot({ path: `${OUT}/09-practice-result.png` });
    check('no console errors (rules)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- phone, Korean, left-handed
await section('phone', async () => {
    const phone = devices['Pixel 7 landscape'] || { ...devices['Pixel 7'], viewport: { width: 863, height: 360 } };
    const context = await browser.newContext({ ...phone, locale: 'ko-KR' });
    const { page, errors } = await open(context);
    const intro = await page.evaluate(() => ({ lang: document.documentElement.lang, touchPref: !document.querySelector('.touch-pref').hidden, replay: window.__penguinVolley.settings.replay, level: window.__penguinVolley.settings.level, hand: document.querySelector('[data-hand="right"]').textContent }));
    check('phone defaults: Korean, touch layout option, easy', intro.lang === 'ko' && intro.touchPref && intro.level === 'easy' && intro.hand === '오른손', intro);
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    await page.click('[data-hand="left"]');
    check('left-handed class', await page.evaluate(() => document.querySelector('#touch').classList.contains('is-left-handed')));
    await page.screenshot({ path: `${OUT}/06-phone-menu-ko.png` });
    await page.click('[data-mode="cpu"]');
    await waitPhase(page, 'ready');
    await page.waitForTimeout(300);
    const box = sel => page.locator(sel).boundingBox();
    const [hitB, upB, leftB, rightB] = [await box('#touch [data-key="hit"]'), await box('#touch [data-key="up"]'), await box('#touch [data-key="left"]'), await box('#touch [data-key="right"]')];
    check('left-handed order: hit, jump | left, right', hitB.x < upB.x && upB.x < leftB.x && leftB.x < rightB.x, { hit: hitB.x, up: upB.x, left: leftB.x, right: rightB.x });
    await page.screenshot({ path: `${OUT}/07-phone-left-handed.png` });
    await page.evaluate(() => document.fullscreenElement && document.exitFullscreen().catch(() => {}));
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 412, height: 915 });
    await page.waitForTimeout(400);
    check('portrait phone rotates the match', await page.evaluate(() => document.documentElement.classList.contains('is-rotated')));
    await page.screenshot({ path: `${OUT}/08-phone-portrait-rotated.png` });
    check('no console errors (phone)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- offline
await section('offline', async () => {
    const context = await browser.newContext({ locale: 'en-US' });
    const { page, errors } = await open(context, '');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
    await context.setOffline(true);
    await page.reload();
    const ok = await page.evaluate(() => document.querySelector('#menu-title').textContent === 'Penguin Volley' && !document.querySelector('#menu').hidden);
    check('works offline after first visit', ok);
    check('no console errors (offline)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v5: CPU tour, achievements, comeback
await section('tour', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    const intro = await page.evaluate(() => ({ btn: document.querySelector('#tour-btn').textContent, ach: document.querySelector('#ach-summary').textContent, items: document.querySelectorAll('#ach-list li').length, done: document.querySelectorAll('#ach-list li.is-done').length }));
    check('menu shows tour and achievements', intro.btn === 'CPU tour' && intro.ach === 'Achievements · 0/16' && intro.items === 16 && intro.done === 0, intro);
    await page.click('[data-points="5"]');
    await page.screenshot({ path: `${OUT}/10-menu-tour.png` });
    const stageStart = async n => {
        const st = await page.evaluate(() => {
            const g = window.__penguinVolley.game;
            return { message: g.message, stage: g.tour?.stage, label: g.ais[1] ? 'ai' : 'none', mode: g.mode };
        });
        return st;
    };
    const overInfo = () => page.evaluate(() => ({
        record: document.querySelector('#over-record').textContent,
        rematch: document.querySelector('#rematch').textContent,
        stage: window.__penguinVolley.settings.tourStage,
        toast: document.querySelector('#toast').textContent,
        ach: Object.keys(window.__penguinVolley.stats.achievements).sort(),
        tours: window.__penguinVolley.stats.toursCompleted,
        easyW: window.__penguinVolley.stats.cpu.easy.w, normalW: window.__penguinVolley.stats.cpu.normal.w, normalL: window.__penguinVolley.stats.cpu.normal.l, hardW: window.__penguinVolley.stats.cpu.hard.w,
    }));

    await page.click('#tour-btn');
    let st = await stageStart();
    check('tour stage 1 opens on Easy', st.mode === 'cpu' && st.stage === 0 && st.message === 'Stage 1 · Easy', st);
    await forcePoint(page, 0, [4, 0]);
    await waitPhase(page, 'over', 8000);
    let o = await overInfo();
    check('stage 1 win advances the tour', o.record.startsWith('Tour stage 1 of 3 cleared') && o.rematch === 'Next: Normal' && o.stage === 1 && o.easyW === 1, o);
    check('first win unlocks with a toast', o.ach.includes('firstWin') && o.toast.startsWith('Achievement: First win') && o.record.includes('Achievement: First win'), o);
    await page.screenshot({ path: `${OUT}/11-tour-stage1.png` });

    await page.click('#rematch');
    st = await stageStart();
    check('stage 2 opens on Normal', st.stage === 1 && st.message === 'Stage 2 · Normal', st);
    await forcePoint(page, 1, [0, 4]);
    await waitPhase(page, 'over', 8000);
    o = await overInfo();
    check('losing keeps the stage', o.rematch === 'Try again' && o.stage === 1 && o.record.startsWith('Win to move on') && o.normalL === 1, o);
    await page.click('#over [data-action="menu"]');
    await page.waitForTimeout(200);
    const mid = await page.evaluate(() => document.querySelector('#tour-btn').textContent);
    check('menu shows tour progress', mid === 'CPU tour · 2/3', mid);
    await page.click('#tour-btn');
    st = await stageStart();
    check('menu resumes the tour at stage 2', st.stage === 1 && st.message === 'Stage 2 · Normal', st);
    await forcePoint(page, 0, [4, 1]);
    await waitPhase(page, 'over', 8000);
    o = await overInfo();
    check('stage 2 win', o.rematch === 'Next: Hard' && o.stage === 2 && o.normalW === 1 && o.ach.includes('beatNormal'), o);

    await page.click('#rematch');
    st = await stageStart();
    check('stage 3 opens on Hard with the level label', st.stage === 2 && st.message === 'Stage 3 · Hard', st);
    // Comeback: CPU leads 4-0, then P1 wins 5-4.
    await forcePoint(page, 1, [0, 3]);
    await waitPhase(page, 'ready');
    await forcePoint(page, 0, [4, 4]);
    await waitPhase(page, 'over', 8000);
    o = await overInfo();
    check('tour complete', o.record.startsWith('Tour complete!') && o.rematch === 'New tour' && o.stage === 0 && o.tours === 1 && o.hardW === 1, o);
    check('tour, Hard and comeback achievements', o.ach.join() === 'beatHard,beatNormal,comeback,firstWin,tour', o);
    await page.screenshot({ path: `${OUT}/12-tour-complete.png` });
    await page.click('#over [data-action="menu"]');
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    const list = await page.evaluate(() => ({
        btn: document.querySelector('#tour-btn').textContent,
        ach: document.querySelector('#ach-summary').textContent,
        done: [...document.querySelectorAll('#ach-list li.is-done b')].map(b => b.textContent),
        perfect: [...document.querySelectorAll('#ach-list li')].find(li => li.textContent.includes('Perfect timing'))?.querySelector('.ach-state').textContent,
        tours: [...document.querySelectorAll('#rec-extra li')].map(li => li.textContent).find(t => t.startsWith('CPU tours')),
    }));
    check('records list achievements and tours', list.btn === 'CPU tour' && list.ach === 'Achievements · 5/16' && list.done.length === 5 && list.perfect === 'Locked, 0/10' && list.tours === 'CPU tours completed: 1', list);
    await page.locator('.achievements').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/13-achievements.png` });
    // Achievements survive a reload.
    await page.reload();
    await page.waitForFunction(() => window.__penguinVolley);
    const kept = await page.evaluate(() => Object.keys(window.__penguinVolley.stats.achievements).length);
    check('achievements persist', kept === 5, kept);
    check('no console errors (tour)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v5: deuce, rally counter, pause quick settings
await section('v5 play', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    await page.click('[data-rules="competitive"]');
    await page.click('[data-points="5"]');
    await page.click('[data-mode="cpu"]');
    await forcePoint(page, 0, [3, 4]);
    await waitPhase(page, 'ready');
    let s = await state(page);
    check('4-4 in Competitive is deuce', s.message === 'Deuce!' && s.scores.join() === '4,4', s);
    await forcePoint(page, 0, [5, 4]);
    await waitPhase(page, 'over', 8000);
    const deuce = await page.evaluate(() => Object.keys(window.__penguinVolley.stats.achievements));
    check('winning after deuce unlocks Nerves of ice', deuce.includes('deuce') && deuce.includes('firstWin'), deuce);

    // Rally counter: watch what the renderer is asked to draw.
    await page.click('#rematch');
    await toPlay(page);
    await page.evaluate(() => {
        const pv = window.__penguinVolley;
        const draw = pv.renderer.draw;
        pv.renderer.draw = st => { window.__lastDraw = { rallyLabel: st.rallyLabel, rallyRecord: st.rallyRecord }; draw(st); };
        const b = pv.game.world.ball;
        b.x = 400; b.y = -600; b.vx = 0; b.vy = 0;
        pv.game.rallyTouches = 4;
    });
    await page.waitForTimeout(100);
    const r4 = await page.evaluate(() => window.__lastDraw);
    await page.evaluate(() => { window.__penguinVolley.game.rallyTouches = 6; });
    await page.waitForTimeout(100);
    const r6 = await page.evaluate(() => window.__lastDraw);
    await page.screenshot({ path: `${OUT}/14-rally-counter.png` });
    await page.evaluate(() => { window.__penguinVolley.stats.longestRally = 6; window.__penguinVolley.game.rallyTouches = 7; });
    await page.waitForTimeout(100);
    const r7 = await page.evaluate(() => window.__lastDraw);
    await page.screenshot({ path: `${OUT}/15-rally-record.png` });
    check('rally counter appears from 5 touches', r4.rallyLabel === null && r6.rallyLabel === 'Rally 6' && r6.rallyRecord === false, { r4, r6 });
    check('rally counter turns gold past the record', r7.rallyLabel === 'Rally 7' && r7.rallyRecord === true, r7);

    // Pause quick settings.
    await page.keyboard.press('Escape');
    await waitPhase(page, 'paused');
    await page.waitForTimeout(100);
    let p = await page.evaluate(() => ({ focus: document.activeElement?.dataset.action, sound: document.querySelector('#pause-sound').textContent, guide: document.querySelector('#pause-guide').getAttribute('aria-pressed') }));
    check('pause opens on Resume with quick settings', p.focus === 'resume' && p.sound === 'Sound: On' && p.guide === 'false', p);
    await page.screenshot({ path: `${OUT}/16-pause-settings.png` });
    await page.click('#pause-sound');
    await page.click('#pause-guide');
    p = await page.evaluate(() => ({
        sound: document.querySelector('#pause-sound').textContent,
        pressed: document.querySelector('#pause-sound').getAttribute('aria-pressed'),
        menuSound: document.querySelector('#sound').getAttribute('aria-pressed'),
        guide: window.__penguinVolley.settings.guide,
        saved: JSON.parse(localStorage.getItem('penguin-volley')).sound,
        focus: document.activeElement?.id,
        phase: window.__penguinVolley.game.phase,
    }));
    check('pause toggles sound and guide', p.sound === 'Sound: Off' && p.pressed === 'false' && p.menuSound === 'false' && p.guide === true && p.saved === false && p.focus === 'pause-guide' && p.phase === 'paused', p);
    await page.keyboard.press('Tab');
    const wrapped = await page.evaluate(() => document.activeElement?.dataset.action);
    check('focus stays inside the pause dialog', wrapped === 'resume', wrapped);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__penguinVolley.game.phase !== 'paused', null, { timeout: 3000 });
    check('Escape resumes', true);
    check('no console errors (v5 play)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v5: phone menu, Korean
await section('v5 phone', async () => {
    const phone = devices['Pixel 7 landscape'] || { ...devices['Pixel 7'], viewport: { width: 863, height: 360 } };
    const context = await browser.newContext({ ...phone, locale: 'ko-KR' });
    const { page, errors } = await open(context);
    const box = sel => page.locator(sel).boundingBox();
    const [cpu, tour, daily, surv, two, practice, spike, tut] = [await box('[data-mode="cpu"]'), await box('#tour-btn'), await box('#daily-btn'), await box('[data-mode="survival"]'), await box('[data-mode="2p"]'), await box('[data-mode="practice"]'), await box('[data-mode="spike"]'), await box('[data-mode="tutorial"]')];
    const sameRow = (a, b) => Math.abs(a.y - b.y) < 1 && Math.abs(a.height - b.height) < 1;
    check('short landscape menu: 3 + 3 + 2 filling each row', sameRow(cpu, tour) && sameRow(tour, daily) && sameRow(surv, two) && sameRow(two, practice) && sameRow(spike, tut) && surv.y > cpu.y && tut.y > surv.y && Math.abs(cpu.width - daily.width) < 1 && Math.abs(spike.width - tut.width) < 1 && spike.width > cpu.width * 1.4 && Math.abs(tut.x + tut.width - (daily.x + daily.width)) < 1, { cpu, daily, spike, tut });
    const menuFits = await page.evaluate(() => { const c = document.querySelector('#menu .card').getBoundingClientRect(); return c.bottom <= innerHeight + 1 && c.top >= -1; });
    check('phone menu card fits the screen with sections closed', menuFits);
    const ko = await page.evaluate(() => ({ tour: document.querySelector('#tour-btn').textContent, ach: document.querySelector('#ach-summary').textContent, first: document.querySelector('#ach-list li b').textContent }));
    check('Korean tour and achievements', ko.tour === 'CPU 투어' && ko.ach === '업적 · 0/16' && ko.first === '첫 승리', ko);
    await page.screenshot({ path: `${OUT}/17-phone-menu-ko.png` });
    await page.click('#tour-btn');
    await page.waitForTimeout(300);
    const msg = await page.evaluate(() => window.__penguinVolley.game.message);
    check('Korean stage message', msg === '1단계 · 쉬움', msg);
    await page.screenshot({ path: `${OUT}/18-phone-tour-ko.png` });
    check('no console errors (v5 phone)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v6: tutorial
const drawSpy = page => page.evaluate(() => {
    const pv = window.__penguinVolley;
    if (pv.__spy) return;
    pv.__spy = true;
    const draw = pv.renderer.draw;
    pv.renderer.draw = st => { window.__lastDraw = { banner: st.banner, target: st.target, hideBall: st.hideBall, scores: st.scores, phase: st.phase, hint: st.hint, message: st.message, guide: !!st.guide }; draw(st); };
});
const lessonState = page => page.evaluate(() => {
    const g = window.__penguinVolley.game;
    return { phase: g.phase, id: g.lesson?.id, index: g.lesson?.index, message: g.message, hint: g.hint, passed: [...(g.tutorial?.passed || [])], skipped: g.tutorial?.skipped, mode: g.mode };
});
const waitLesson = (page, id, phase) => page.waitForFunction(([i, p]) => {
    const g = window.__penguinVolley.game;
    return g.lesson?.id === i && g.phase === p;
}, [id, phase], { timeout: 15000 });
/** Make the current ball lesson pass on the next frame with touch `type`. */
const forceLessonPass = (page, type, grade = null) => page.evaluate(([ty, gr]) => {
    const g = window.__penguinVolley.game;
    g.lesson.last = ty;
    g.lesson.grade = gr;
    Object.assign(g.world.ball, { x: 470, y: 200, vx: 4, vy: -2 });
}, [type, grade]);
/** Put a diving player 1 just under the ball so the next frames make a real dig. */
const forceDig = page => page.evaluate(() => {
    const g = window.__penguinVolley.game;
    const p = g.world.players[0];
    Object.assign(p, { state: 'dive', timer: 12, y: 400, vx: 0, vy: 0, cooldown: 0 });
    Object.assign(g.world.ball, { x: p.x, y: 322, vx: 0, vy: 2 });
});
async function tapKey(page, key, hold = 90) {
    await page.keyboard.down(key);
    await page.waitForTimeout(hold);
    await page.keyboard.up(key);
}

await section('tutorial', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await drawSpy(page);
    const menu = await page.evaluate(() => ({ tut: document.querySelector('[data-mode="tutorial"]').textContent, daily: document.querySelector('#daily-btn').textContent }));
    check('menu has tutorial and daily buttons', menu.tut === 'Tutorial' && menu.daily === 'Daily challenge', menu);
    await page.screenshot({ path: `${OUT}/20-menu-v6.png` });
    await page.click('[data-mode="tutorial"]');
    let st = await lessonState(page);
    check('tutorial opens on lesson 1', st.mode === 'tutorial' && st.phase === 'lessonIntro' && st.message === 'Move' && String(st.hint).includes('A / D or ← / →'), st);
    check('skip button shown', await page.evaluate(() => !document.querySelector('#lesson-skip').hidden));
    await waitLesson(page, 'move', 'lesson');
    await page.waitForTimeout(100);
    let d = await page.evaluate(() => window.__lastDraw);
    check('lesson banner, ring, no scores, no ball', d.banner?.title === 'Lesson 1/7 · Move' && d.banner.text.startsWith('Walk to the yellow rings') && d.target?.x === 360 && d.hideBall === true && d.scores === null, d);
    await page.screenshot({ path: `${OUT}/21-lesson-move.png` });
    // Move: walk right to the first ring, then back left to the second.
    await page.keyboard.down('KeyD');
    await page.waitForFunction(() => window.__penguinVolley.game.lesson.marker >= 1, null, { timeout: 5000 });
    await page.keyboard.up('KeyD');
    d = await page.evaluate(() => window.__lastDraw);
    check('second ring after the first', d.target?.x === 280, d.target);
    await page.keyboard.down('KeyA');
    await waitLesson(page, 'move', 'lessonResult');
    await page.keyboard.up('KeyA');
    st = await lessonState(page);
    check('move lesson passes by walking', st.message === 'Nice!' && st.passed.join() === 'move', st);
    // Jump.
    await waitLesson(page, 'jump', 'lesson');
    await tapKey(page, 'KeyW');
    await waitLesson(page, 'jump', 'lessonResult');
    st = await lessonState(page);
    check('jump lesson passes by jumping', st.message === 'Nice!' && st.passed.includes('jump'), st);
    // Bump: guide is shown in ball lessons even with the setting off.
    await waitLesson(page, 'bump', 'lesson');
    await page.waitForTimeout(250);
    d = await page.evaluate(() => window.__lastDraw);
    check('ball lessons show the landing guide', d.guide === true && d.hideBall === false, d);
    await forceLessonPass(page, 'hit');
    await waitLesson(page, 'bump', 'lessonResult');
    st = await lessonState(page);
    check('bump passes when the ball crosses the net', st.message === 'Nice!' && st.passed.includes('bump'), st);
    // Spike: standing still fails, then skip.
    await waitLesson(page, 'spike', 'lesson');
    await waitLesson(page, 'spike', 'lessonResult');
    st = await lessonState(page);
    check('standing still fails the spike lesson with advice', st.message === 'Try again' && ['Jump first, then hit near the ball.', 'The ball hit the ice.'].includes(st.hint), st);
    await page.screenshot({ path: `${OUT}/22-lesson-fail.png` });
    await waitLesson(page, 'spike', 'lessonIntro');
    check('a failed lesson restarts', true);
    await page.click('#lesson-skip');
    st = await lessonState(page);
    check('skip moves to the next lesson', st.id === 'power' && st.skipped === 1 && !st.passed.includes('spike'), st);
    // Power hit: a Perfect grade gets its own message.
    await waitLesson(page, 'power', 'lesson');
    await forceLessonPass(page, 'powerHit', 'perfect');
    await waitLesson(page, 'power', 'lessonResult');
    st = await lessonState(page);
    check('perfect power hit message', st.message === 'Perfect!', st);
    await waitLesson(page, 'dive', 'lesson');
    await forceDig(page);
    await waitLesson(page, 'dive', 'lessonResult');
    st = await lessonState(page);
    check('a dig passes the dive lesson', st.message === 'Nice!' && st.passed.includes('dive'), st);
    // Pause in the middle of the tutorial and resume.
    await waitLesson(page, 'serve', 'lesson');
    await page.keyboard.press('Escape');
    await waitPhase(page, 'paused');
    check('pause dialog offers Skip lesson in the tutorial', await page.evaluate(() => !document.querySelector('#pause-skip').hidden));
    await page.keyboard.press('Escape');
    await waitLesson(page, 'serve', 'lesson');
    // The mouse-clicked Skip button got focus back on resume: Space must still serve, not skip.
    const focused = await page.evaluate(() => document.activeElement?.id);
    check('pause and resume inside a lesson', focused === 'lesson-skip', focused);
    await page.waitForTimeout(150);
    d = await page.evaluate(() => window.__lastDraw);
    check('serve lesson shows the serve aim', d.phase === 'serve', d.phase);
    await page.keyboard.down('KeyW');
    await tapKey(page, 'Space');
    await page.keyboard.up('KeyW');
    await waitLesson(page, 'serve', 'lessonResult');
    st = await lessonState(page);
    check('deep serve passes the serve lesson', st.message === 'Nice!' && st.hint === 'Deep serve.', st);
    await waitPhase(page, 'over', 8000);
    let over = await page.evaluate(() => ({
        title: document.querySelector('#over-title').textContent,
        score: document.querySelector('#over-score').textContent,
        record: document.querySelector('#over-record').textContent,
        rematch: document.querySelector('#rematch').textContent,
        actions: getComputedStyle(document.querySelector('.result-actions')).display,
        stats: document.querySelector('#match-stats').hidden,
        skip: document.querySelector('#lesson-skip').hidden,
        grad: window.__penguinVolley.stats.tutorialsCompleted,
    }));
    check('tutorial result with a skip', over.title === 'Tutorial complete' && over.score === '6 / 7' && over.record.startsWith('Skipped 1') && over.rematch === '1P vs CPU' && over.actions === 'none' && over.stats && over.skip && over.grad === 0, over);
    await page.screenshot({ path: `${OUT}/23-tutorial-result.png` });

    // Second run: pass everything for Graduate.
    await page.click('#over [data-action="menu"]');
    await page.click('[data-mode="tutorial"]');
    for (const id of ['move', 'jump', 'bump', 'spike', 'power', 'dive', 'serve']) {
        await waitLesson(page, id, 'lesson');
        if (id === 'move') await page.evaluate(() => { window.__penguinVolley.game.lesson.marker = 2; });
        else if (id === 'jump') await tapKey(page, 'KeyW');
        else if (id === 'serve') await tapKey(page, 'Space');
        else if (id === 'dive') await forceDig(page);
        else await forceLessonPass(page, { bump: 'hit', spike: 'spike', power: 'powerHit' }[id]);
        await waitLesson(page, id, 'lessonResult');
    }
    await waitPhase(page, 'over', 8000);
    over = await page.evaluate(() => ({
        score: document.querySelector('#over-score').textContent,
        record: document.querySelector('#over-record').textContent,
        grad: window.__penguinVolley.stats.tutorialsCompleted,
        ach: Object.keys(window.__penguinVolley.stats.achievements),
        toast: document.querySelector('#toast').textContent,
    }));
    check('passing every lesson earns Graduate', over.score === '7 / 7' && over.record === 'Achievement: Graduate\nNew hat: Graduation cap (Settings → Hat)' && over.grad === 1 && over.ach.includes('graduate') && over.toast === 'Achievement: Graduate', over);
    await page.click('#rematch');
    st = await state(page);
    check('tutorial result button starts a CPU match', st.mode === 'cpu' && st.phase === 'ready', st);
    check('no console errors (tutorial)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v6: daily challenge and match stats
await section('daily', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    const { page, errors } = await open(context);
    await page.click('#daily-btn');
    const info = await page.evaluate(() => {
        const g = window.__penguinVolley.game;
        return { daily: g.daily, scores: [...g.scores], message: g.message, hint: g.hint, mode: g.mode, format: g.format, ai: g.ais[1]?.cfg === undefined ? null : true, today: (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date()) };
    });
    const dl = info.daily;
    check('daily challenge opens with its brief', info.mode === 'cpu' && dl.id === info.today && info.scores.join() === dl.start.join() && info.message === `Daily #${dl.number}` && Array.isArray(info.hint) && info.hint[0].includes(`start ${dl.start[0]}–${dl.start[1]} · first to 7`) && info.format === 'single', info);
    await page.screenshot({ path: `${OUT}/24-daily-start.png` });
    const rulesOk = await page.evaluate(() => {
        const g = window.__penguinVolley.game;
        return { rules: g.daily.rules, settingsRules: window.__penguinVolley.settings.rules, settingsPoints: window.__penguinVolley.settings.points };
    });
    check('daily does not change your settings', rulesOk.settingsRules === 'arcade' && rulesOk.settingsPoints === 15, rulesOk);
    // P1 serves first; drop the ball untouched on the CPU side: an ace, then the win.
    await forcePoint(page, 0, [6, dl.start[1]]);
    await waitPhase(page, 'over', 8000);
    const over = await page.evaluate(() => ({
        record: document.querySelector('#over-record').textContent,
        detail: document.querySelector('#over-detail').textContent,
        daily: window.__penguinVolley.stats.daily,
        hard: window.__penguinVolley.stats.cpu.hard.w + window.__penguinVolley.stats.competitive.hard.w + window.__penguinVolley.stats.cpu.normal.w + window.__penguinVolley.stats.competitive.normal.w,
        stats: !document.querySelector('#match-stats').hidden,
        open: document.querySelector('#match-stats').open,
        heads: [document.querySelector('#stat-h0').textContent, document.querySelector('#stat-h1').textContent],
        rows: [...document.querySelectorAll('#stat-body tr')].map(tr => [...tr.children].map(c => c.textContent)),
        rematch: document.querySelector('#rematch').textContent,
    }));
    check('daily win recorded with a streak', over.record.startsWith('Daily challenge won · 1-day streak') && over.daily.wins === 1 && over.daily.lastWin === info.today && over.detail === `Daily #${dl.number}`, over);
    check('daily matches stay out of level records', over.hard === 0, over.hard);
    const levelName = dl.level === 'hard' ? 'Hard' : 'Normal';
    check('match stats table with an ace', over.stats && over.open && over.heads.join() === `P1,CPU · ${levelName}` && over.rows.length === 4 && over.rows[3].join() === 'Aces,1,0', over);
    await page.screenshot({ path: `${OUT}/25-daily-result.png` });
    await page.click('#share');
    await page.waitForTimeout(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('daily share text', clip.startsWith(`Penguin Volley daily #${dl.number}: won 7–${dl.start[1]} against the ${levelName} CPU after starting ${dl.start[1]} down.`), clip);
    // Focus order: the stats summary is reachable and focus stays in the dialog.
    await page.focus('#over [data-action="menu"]');
    await page.keyboard.press('Tab');
    const f1 = await page.evaluate(() => document.activeElement?.tagName);
    await page.keyboard.press('Tab');
    const f2 = await page.evaluate(() => document.activeElement?.id);
    check('Tab reaches match stats and wraps inside the dialog', f1 === 'SUMMARY' && ['replay', 'share'].includes(f2), { f1, f2 });
    await page.click('#rematch');
    await forcePoint(page, 0, [6, 0]);
    await waitPhase(page, 'over', 8000);
    const again = await page.evaluate(() => ({ record: document.querySelector('#over-record').textContent, wins: window.__penguinVolley.stats.daily.wins }));
    check('a second win the same day does not count', again.record.startsWith('Already won today') && again.wins === 1, again);
    await page.click('#over [data-action="menu"]');
    await page.waitForTimeout(200);
    const btn = await page.evaluate(() => ({ text: document.querySelector('#daily-btn').textContent, label: document.querySelector('#daily-btn').getAttribute('aria-label') }));
    check('menu marks the daily challenge as won', btn.text === 'Daily challenge ✓' && btn.label === 'Daily challenge, won today', btn);
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    const rec = await page.evaluate(() => ({ daily: [...document.querySelectorAll('#rec-extra li')].map(li => li.textContent).find(x => x.startsWith('Daily')), ach: document.querySelector('#ach-summary').textContent }));
    check('records show daily wins and the new achievement', rec.daily === 'Daily challenges won: 1 · streak 1 (best 1)' && /^Achievements · [1-9]\/16$/.test(rec.ach), rec);
    // Regular CPU match: match stats count a P1 spike.
    await page.click('[data-mode="cpu"]');
    await toPlay(page);
    await page.evaluate(() => {
        const g = window.__penguinVolley.game;
        g.scores = [14, 0];
        const p = g.world.players[0];
        Object.assign(p, { x: 330, y: 300, vx: 0, vy: -2, state: 'air', spike: 8, autoSpike: true, cooldown: 0 });
        g.world.players[1].cooldown = 60;
        Object.assign(g.world.ball, { x: 330, y: 215, vx: 0, vy: 1, lastSide: 1, touches: 1 });
    });
    await waitPhase(page, 'over', 10000);
    const spikeRow = await page.evaluate(() => [...document.querySelectorAll('#stat-body tr')][0].textContent);
    check('match stats count a spike', /^Spikes1/.test(spikeRow), spikeRow);
    check('no console errors (daily)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v6: phone tutorial in Korean
await section('v6 phone', async () => {
    const phone = devices['Pixel 7 landscape'] || { ...devices['Pixel 7'], viewport: { width: 863, height: 360 } };
    const context = await browser.newContext({ ...phone, locale: 'ko-KR' });
    const { page, errors } = await open(context);
    await drawSpy(page);
    const ko = await page.evaluate(() => ({ tut: document.querySelector('[data-mode="tutorial"]').textContent, daily: document.querySelector('#daily-btn').textContent }));
    check('Korean menu labels', ko.tut === '튜토리얼' && ko.daily === '오늘의 도전', ko);
    await page.click('[data-mode="tutorial"]');
    const st = await lessonState(page);
    check('touch lesson text in Korean', st.message === '이동' && st.hint === '노란 원까지 이동하세요 (◀ ▶).', st);
    await waitLesson(page, 'move', 'lesson');
    await page.waitForTimeout(150);
    const d = await page.evaluate(() => window.__lastDraw);
    check('Korean banner', d.banner?.title === '레슨 1/7 · 이동', d.banner);
    // The ring must not sit under a touch button.
    const ring = await page.evaluate(() => {
        const c = document.querySelector('#court').getBoundingClientRect();
        const t = window.__lastDraw.target;
        return { x: c.left + (t.x / 800) * c.width, y: c.top + (401 / 450) * c.height };
    });
    const covered = await page.evaluate(({ x, y }) => [...document.querySelectorAll('#touch button')].some(b => {
        const r = b.getBoundingClientRect();
        return x >= r.left - 20 && x <= r.right + 20 && y >= r.top && y <= r.bottom;
    }), ring);
    check('lesson ring is clear of the touch buttons', !covered, ring);
    await page.screenshot({ path: `${OUT}/26-phone-lesson-ko.png` });
    // Hold the on-screen left button until the first ring.
    const skipBox = await page.locator('#lesson-skip').boundingBox();
    const pauseBox = await page.locator('#pause-btn').boundingBox();
    check('skip button sits clear of the pause button', skipBox && pauseBox && skipBox.x > pauseBox.x + pauseBox.width, { skipBox, pauseBox });
    await page.locator('#lesson-skip').tap();
    const next = await lessonState(page);
    check('touch skip works', next.id === 'jump', next);
    check('no console errors (v6 phone)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v7 helpers
const spy7 = page => page.evaluate(() => {
    const pv = window.__penguinVolley;
    if (pv.__spy7) return;
    pv.__spy7 = true;
    const draw = pv.renderer.draw;
    pv.renderer.draw = st => { window.__draw7 = { labels: st.labels, lives: st.lives, hats: st.hats, scores: st.scores }; draw(st); };
});
const winQuick = async (page, scores = [4, 0]) => {
    await forcePoint(page, 0, scores);
    await waitPhase(page, 'over', 8000);
};

// ---------------------------------------------------------------- v7: survival
await section('survival', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    const { page, errors } = await open(context);
    await spy7(page);
    const menu = await page.evaluate(() => {
        const r = sel => document.querySelector(sel).getBoundingClientRect();
        return { surv: document.querySelector('[data-mode="survival"]').textContent, two: document.querySelector('[data-mode="2p"]').textContent, tutW: r('[data-mode="tutorial"]').width, cpuW: r('[data-mode="cpu"]').width, twoH: r('[data-mode="2p"]').height, cpuH: r('[data-mode="cpu"]').height, spikeY: r('[data-mode="spike"]').y, tutY: r('[data-mode="tutorial"]').y };
    });
    check('menu has Survival; eight modes in two columns', menu.surv === 'Survival' && menu.two === '2 players' && Math.abs(menu.tutW - menu.cpuW) < 1 && Math.abs(menu.spikeY - menu.tutY) < 1 && Math.abs(menu.twoH - menu.cpuH) < 1, menu);
    await page.click('[data-mode="survival"]');
    await page.waitForTimeout(150);
    let g = await page.evaluate(() => { const x = window.__penguinVolley.game; return { mode: x.mode, message: x.message, hint: x.hint, noise: x.ais[1].cfg.noise, format: x.format }; });
    let d = await page.evaluate(() => window.__draw7);
    check('survival opens on CPU level 1 with its brief', g.mode === 'cpu' && g.message === 'Survival' && g.hint[0].startsWith('The CPU levels up') && g.noise === 40 && g.format === 'single' && d.labels.join() === 'P1,CPU · Lv 1' && d.lives.left === 3 && d.lives.max === 3, { g, d });
    await page.screenshot({ path: `${OUT}/30-survival-start.png` });
    await forcePoint(page, 0);
    g = await page.evaluate(() => window.__penguinVolley.game.message);
    check('a point levels the CPU up', g === 'Level 2!', g);
    await waitPhase(page, 'ready', 5000);
    await page.waitForTimeout(100);
    g = await page.evaluate(() => window.__penguinVolley.game.ais[1].cfg.noise);
    d = await page.evaluate(() => window.__draw7);
    check('level 2 CPU is a step towards Normal', g > 13 && g < 40 && d.labels[1] === 'CPU · Lv 2', { noise: g, labels: d.labels });
    await forcePoint(page, 1);
    await waitPhase(page, 'ready', 5000);
    await forcePoint(page, 1);
    await waitPhase(page, 'ready', 5000);
    await page.waitForTimeout(100);
    const last = await page.evaluate(() => ({ message: window.__penguinVolley.game.message, lives: window.__draw7.lives }));
    check('two misses: last life', last.message === 'Last life!' && last.lives.left === 1, last);
    await page.screenshot({ path: `${OUT}/31-survival-last-life.png` });
    await forcePoint(page, 1);
    await waitPhase(page, 'over', 8000);
    let over = await page.evaluate(() => ({
        title: document.querySelector('#over-title').textContent,
        score: document.querySelector('#over-score').textContent,
        detail: document.querySelector('#over-detail').textContent,
        record: document.querySelector('#over-record').textContent,
        rematch: document.querySelector('#rematch').textContent,
        best: window.__penguinVolley.stats.survivalBest,
        runs: window.__penguinVolley.stats.survivalRuns,
        level: window.__penguinVolley.stats.cpu.normal,
        streak: window.__penguinVolley.stats.streak,
    }));
    check('run over screen', over.title === 'Run over' && over.score === '1 point' && over.detail === 'Reached CPU level 2' && over.record.startsWith('New survival best: 1') && over.rematch === 'Try again', over);
    check('survival records, level records untouched', over.best === 1 && over.runs === 1 && over.level.w === 0 && over.level.l === 0 && over.streak === 0, over);
    await page.screenshot({ path: `${OUT}/32-survival-over.png` });
    await page.click('#share');
    await page.waitForTimeout(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('survival share text', clip.startsWith('Penguin Volley survival: 1 point, reached CPU level 2.'), clip);
    await page.click('#rematch');
    g = await page.evaluate(() => { const x = window.__penguinVolley.game; return { scores: [...x.scores], noise: x.ais[1].cfg.noise, survival: !!x.survival }; });
    check('Try again restarts at level 1', g.survival && g.scores.join() === '0,0' && g.noise === 40, g);
    await forcePoint(page, 0, [9, 0]);
    await waitPhase(page, 'ready', 5000);
    await page.waitForTimeout(100);
    g = await page.evaluate(() => ({ noise: window.__penguinVolley.game.ais[1].cfg.noise, label: window.__draw7.labels[1] }));
    check('level 11 CPU plays like Hard', g.noise === 7 && g.label === 'CPU · Lv 11', g);
    await forcePoint(page, 1, [10, 2]);
    await waitPhase(page, 'over', 8000);
    over = await page.evaluate(() => ({ record: document.querySelector('#over-record').textContent, score: document.querySelector('#over-score').textContent, ach: Object.keys(window.__penguinVolley.stats.achievements) }));
    check('10 points: Unstoppable and the ice helmet', over.score === '10 points' && over.record.includes('New survival best: 10') && over.record.includes('Achievement: Unstoppable') && over.record.includes('New hat: Ice helmet (Settings → Hat)') && over.ach.includes('survival10'), over);
    await page.click('#over [data-action="menu"]');
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    const rec = await page.evaluate(() => [...document.querySelectorAll('#rec-extra li')].map(li => li.textContent).find(x => x.startsWith('Survival')));
    check('records show the survival best', rec === 'Survival best: 10 points', rec);
    check('no console errors (survival)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v7: hats
await section('hats', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await spy7(page);
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    let opts = await page.evaluate(() => [...document.querySelectorAll('#hat option')].map(o => ({ v: o.value, t: o.textContent, d: o.disabled })));
    check('only "None" is open at first', opts.length === 9 && opts.filter(o => !o.d).map(o => o.v).join() === 'none' && opts.find(o => o.v === 'crown').t === 'Crown (locked: Beat the Hard CPU)', opts);
    const reward = await page.evaluate(() => [...document.querySelectorAll('#ach-list li')].find(li => li.textContent.includes('First win')).querySelector('small').textContent);
    check('achievements list their hat', reward === 'Beat the CPU · Reward: Beanie', reward);
    await page.click('[data-points="5"]');
    await page.click('[data-mode="cpu"]');
    await winQuick(page);
    const note = await page.evaluate(() => document.querySelector('#over-record').textContent);
    check('first win announces the beanie', note.includes('New hat: Beanie (Settings → Hat)'), note);
    await page.click('#over [data-action="menu"]');
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    await page.selectOption('#hat', 'beanie');
    await page.waitForTimeout(100);
    let d = await page.evaluate(() => ({ hats: window.__draw7.hats, setting: window.__penguinVolley.settings.hat }));
    check('choosing a hat puts it on player 1 only', d.setting === 'beanie' && d.hats.join() === 'beanie,', d);
    await page.reload();
    await page.waitForFunction(() => window.__penguinVolley);
    d = await page.evaluate(() => ({ setting: window.__penguinVolley.settings.hat, value: document.querySelector('#hat').value }));
    check('the hat choice persists', d.setting === 'beanie' && d.value === 'beanie', d);
    // A locked hat in saved settings falls back to none.
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('penguin-volley')); s.hat = 'crown'; localStorage.setItem('penguin-volley', JSON.stringify(s)); });
    await page.reload();
    await page.waitForFunction(() => window.__penguinVolley);
    d = await page.evaluate(() => window.__penguinVolley.settings.hat);
    check('a locked hat in saved settings is not worn', d === 'none', d);
    // Gallery of every hat, cut from the court while player 1 stands still.
    await page.evaluate(() => { window.__penguinVolley.settings.matchesStarted = 9; });
    await page.evaluate(() => window.__penguinVolley.startMatch('cpu'));
    await page.waitForTimeout(300);
    const ids = ['none', 'beanie', 'headband', 'gradcap', 'party', 'crown', 'laurel', 'helmet', 'cap'];
    const png = await page.evaluate(async list => {
        const pv = window.__penguinVolley;
        const src = document.querySelector('#court');
        const k = src.width / 800;
        const [sx, sy, sw, sh] = [105 * k, 262 * k, 130 * k, 150 * k];
        const out = document.createElement('canvas');
        out.width = Math.round(sw * list.length);
        out.height = Math.round(sh);
        const g = out.getContext('2d');
        for (let i = 0; i < list.length; i++) {
            pv.settings.hat = list[i];
            await new Promise(r => setTimeout(r, 90));
            g.drawImage(src, sx, sy, sw, sh, i * sw, 0, sw, sh);
        }
        return out.toDataURL('image/png');
    }, ids);
    fs.writeFileSync(`${OUT}/33-hats.png`, Buffer.from(png.split(',')[1], 'base64'));
    check('hat gallery drawn', png.length > 5000, png.length);
    check('no console errors (hats)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v7: records backup
await section('backup', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    const { page, errors } = await open(context);
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    await page.click('[data-points="5"]');
    await page.click('[data-mode="cpu"]');
    await winQuick(page);
    await page.click('#over [data-action="menu"]');
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    await page.selectOption('#hat', 'beanie');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#rec-export')]);
    const name = download.suggestedFilename();
    const body = fs.readFileSync(await download.path(), 'utf8');
    const file = JSON.parse(body);
    check('export downloads a records file', /^penguin-volley-records-\d{4}-\d{2}-\d{2}\.json$/.test(name) && file.format === 'penguin-volley-records' && file.stats.cpu.normal.w === 1 && !!file.stats.achievements.firstWin, { name, cpu: file.stats.cpu.normal });
    check('export toast', await page.evaluate(() => document.querySelector('#toast').textContent === 'Records saved to a file'));
    page.once('dialog', dlg => dlg.accept());
    await page.click('#rec-reset');
    await page.waitForTimeout(150);
    let st = await page.evaluate(() => ({ w: window.__penguinVolley.stats.cpu.normal.w, ach: Object.keys(window.__penguinVolley.stats.achievements).length, hat: window.__penguinVolley.settings.hat, beanie: document.querySelector('#hat option[value="beanie"]').disabled }));
    check('reset clears records and takes the hat off', st.w === 0 && st.ach === 0 && st.hat === 'none' && st.beanie === true, st);
    // A file that is not a records file changes nothing.
    await page.setInputFiles('#rec-import-file', { name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from('{"hello": 1}') });
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'That file is not a Penguin Volley records file', null, { timeout: 3000 });
    // Declining the confirmation changes nothing.
    let asked = '';
    page.once('dialog', dlg => { asked = dlg.message(); dlg.dismiss(); });
    await page.setInputFiles('#rec-import-file', { name, mimeType: 'application/json', buffer: Buffer.from(body) });
    await page.waitForTimeout(300);
    st = await page.evaluate(() => window.__penguinVolley.stats.cpu.normal.w);
    check('import asks first and can be declined', asked === "Replace the records in this browser with the file's (1 CPU win, 2 achievements)?" && st === 0, { asked, w: st });
    page.once('dialog', dlg => dlg.accept());
    await page.setInputFiles('#rec-import-file', { name, mimeType: 'application/json', buffer: Buffer.from(body) });
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Records imported', null, { timeout: 3000 });
    st = await page.evaluate(() => ({ w: window.__penguinVolley.stats.cpu.normal.w, first: !!window.__penguinVolley.stats.achievements.firstWin, beanie: document.querySelector('#hat option[value="beanie"]').disabled, saved: JSON.parse(localStorage.getItem('penguin-volley-stats')).cpu.normal.w }));
    check('import restores records and hats', st.w === 1 && st.first && st.beanie === false && st.saved === 1, st);
    await page.locator('.rec-actions').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/34-records-backup.png` });
    check('no console errors (backup)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v7: controller rumble
await section('rumble', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    await context.addInitScript(() => {
        window.__rumbles = [];
        const button = { pressed: false, touched: false, value: 0 };
        const pad = {
            connected: true, index: 0, id: 'Test pad', mapping: 'standard', timestamp: 0,
            buttons: Array.from({ length: 17 }, () => button), axes: [0, 0, 0, 0],
            vibrationActuator: { type: 'dual-rumble', playEffect: (type, params) => { window.__rumbles.push({ type, ...params }); return Promise.resolve('complete'); } },
        };
        Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [pad, null, null, null] });
    });
    const { page, errors } = await open(context);
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    const vis = await page.evaluate(() => ({ hidden: document.querySelector('#vibration').hidden, text: document.querySelector('#vibration').textContent }));
    check('vibration setting shows with a controller', !vis.hidden && vis.text === 'Vibration: On', vis);
    await page.click('[data-mode="cpu"]');
    await page.waitForTimeout(100);
    const hint = await page.evaluate(() => window.__penguinVolley.game.hint);
    check('controller hint', hint === 'Stick move · A jump · B hit', hint);
    await toPlay(page);
    await page.evaluate(() => { window.__rumbles.length = 0; });
    await page.evaluate(() => {
        const g = window.__penguinVolley.game;
        const p = g.world.players[0];
        Object.assign(p, { x: 330, y: 300, vx: 0, vy: -2, state: 'air', spike: 8, autoSpike: true, cooldown: 0 });
        g.world.players[1].cooldown = 60;
        Object.assign(g.world.ball, { x: 330, y: 215, vx: 0, vy: 1, lastSide: 1, touches: 1 });
    });
    await page.waitForFunction(() => window.__rumbles.length > 0, null, { timeout: 3000 });
    const r = await page.evaluate(() => window.__rumbles[0]);
    check('a spike rumbles the controller', r.type === 'dual-rumble' && r.duration === 30 && r.strongMagnitude > 0.5 && r.strongMagnitude <= 1, r);
    await page.keyboard.press('Escape');
    await page.click('#pause [data-action="menu"]');
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    await page.evaluate(() => { window.__rumbles.length = 0; });
    await page.click('#vibration');
    await page.waitForTimeout(100);
    const off = await page.evaluate(() => ({ n: window.__rumbles.length, text: document.querySelector('#vibration').textContent }));
    await page.click('#vibration');
    await page.waitForTimeout(100);
    const on = await page.evaluate(() => window.__rumbles.map(x => x.duration));
    check('vibration off stops rumble; on gives a test buzz', off.n === 0 && off.text === 'Vibration: Off' && on.join() === '20', { off, on });
    check('no console errors (rumble)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v7: phone, Korean
await section('v7 phone', async () => {
    const phone = devices['Pixel 7 landscape'] || { ...devices['Pixel 7'], viewport: { width: 863, height: 360 } };
    const context = await browser.newContext({ ...phone, locale: 'ko-KR' });
    const { page, errors } = await open(context);
    await spy7(page);
    const ko = await page.evaluate(() => ({ surv: document.querySelector('[data-mode="survival"]').textContent, two: document.querySelector('[data-mode="2p"]').textContent, hat: document.querySelector('#hat option[value="crown"]').textContent }));
    check('Korean survival and hat labels', ko.surv === '서바이벌' && ko.two === '2인 대전' && ko.hat === '왕관 (잠김: 어려움 CPU 이기기)', ko);
    await page.screenshot({ path: `${OUT}/35-phone-menu-ko.png` });
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.locator('#hat').scrollIntoViewIfNeeded();
    const sel = await page.locator('#hat').boundingBox();
    const card = await page.locator('#menu .card').boundingBox();
    check('hat select fits inside the settings card', sel && card && sel.x >= card.x && sel.x + sel.width <= card.x + card.width + 1 && sel.height >= 30, { sel, card });
    await page.screenshot({ path: `${OUT}/36-phone-settings-ko.png` });
    await page.click('[data-mode="survival"]');
    await page.waitForTimeout(200);
    const msg = await page.evaluate(() => ({ m: window.__penguinVolley.game.message, label: window.__draw7.labels[1] }));
    check('Korean survival start', msg.m === '서바이벌' && msg.label === 'CPU · Lv 1', msg);
    await page.screenshot({ path: `${OUT}/37-phone-survival-ko.png` });
    check('no console errors (v7 phone)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v8: keyboard keys
const keycapText = (page, player, action) => page.evaluate(([p, a]) => document.querySelector(`#keymap-body .keycap[data-player="${p}"][data-action="${a}"]`).textContent, [player, action]);
const clickKeycap = (page, player, action) => page.click(`#keymap-body .keycap[data-player="${player}"][data-action="${action}"]`);
const toastText = page => page.evaluate(() => document.querySelector('#toast').textContent);

await section('keys', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await page.evaluate(() => { document.querySelector('#setup').open = true; document.querySelector('#keymap').open = true; });
    const table = await page.evaluate(() => ({
        rows: [...document.querySelectorAll('#keymap-body tr')].map(tr => [...tr.children].map(c => c.textContent)),
        label: document.querySelector('#keymap-body .keycap[data-player="0"][data-action="hit"]').getAttribute('aria-label'),
        hidden: document.querySelector('#keymap').hidden,
    }));
    check('key table lists both players', !table.hidden && JSON.stringify(table.rows) === JSON.stringify([['Left', 'A', '←'], ['Right', 'D', '→'], ['Jump / up', 'W', '↑'], ['Down', 'S', '↓'], ['Hit', 'Space', 'Enter']]) && table.label === 'P1 Hit: Space. Change', table);
    await page.locator('#keymap').scrollIntoViewIfNeeded();
    await clickKeycap(page, 0, 'hit');
    let cap = await page.evaluate(() => { const b = document.querySelector('.keycap.is-capturing'); return { text: b?.textContent, focus: document.activeElement === b, label: b?.getAttribute('aria-label') }; });
    check('choosing a key waits for a new one', cap.text === 'Press a key…' && cap.focus && cap.label === 'P1 Hit: press a new key, or Escape to cancel', cap);
    await page.screenshot({ path: `${OUT}/40-keymap-capture.png` });
    await page.keyboard.press('Escape');
    cap = await page.evaluate(() => ({ capturing: !!document.querySelector('.keycap.is-capturing'), menu: !document.querySelector('#menu').hidden, phase: window.__penguinVolley.game.phase, focus: document.activeElement?.dataset.action }));
    check('Escape cancels', !cap.capturing && cap.menu && cap.phase === 'menu' && cap.focus === 'hit' && (await keycapText(page, 0, 'hit')) === 'Space', cap);
    await clickKeycap(page, 0, 'hit');
    await page.keyboard.press('KeyP');
    const reserved = await toastText(page);
    await page.keyboard.press('Tab');
    cap = await page.evaluate(() => ({ capturing: !!document.querySelector('.keycap.is-capturing'), focus: document.activeElement?.classList.contains('is-capturing') }));
    check('P and Tab cannot be bound; still waiting', reserved === 'P is kept for pausing and moving focus' && cap.capturing && cap.focus, { reserved, cap });
    await page.keyboard.press('KeyJ');
    let st = await page.evaluate(() => ({ saved: JSON.parse(localStorage.getItem('penguin-volley')).keys[0].hit, capturing: !!document.querySelector('.keycap.is-capturing'), howto: [...document.querySelectorAll('#howto-list li')][0].textContent }));
    check('J becomes player 1 Hit', (await keycapText(page, 0, 'hit')) === 'J' && st.saved === 'KeyJ' && !st.capturing && (await toastText(page)) === 'P1 Hit: J' && st.howto === 'Player 1 A / D move · W jump · J hit', st);
    // Taking player 2's key swaps them.
    await clickKeycap(page, 0, 'hit');
    await page.keyboard.press('Enter');
    check('taking a used key swaps it', (await keycapText(page, 0, 'hit')) === 'Enter' && (await keycapText(page, 1, 'hit')) === 'J' && (await toastText(page)) === 'Enter moved here; P2 Hit is now J');
    // Space: its keyup must not click the focused key button again.
    await clickKeycap(page, 1, 'hit');
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    st = await page.evaluate(() => ({ capturing: !!document.querySelector('.keycap.is-capturing') }));
    check('binding Space does not restart the capture', !st.capturing && (await keycapText(page, 1, 'hit')) === 'Space', st);
    await page.click('#keys-reset');
    check('reset keys', (await keycapText(page, 0, 'hit')) === 'Space' && (await keycapText(page, 1, 'hit')) === 'Enter' && (await toastText(page)) === 'Keys reset');
    // P1 Hit on J, then play: Space does nothing, J serves, and the hint says J.
    await clickKeycap(page, 0, 'hit');
    await page.keyboard.press('KeyJ');
    await page.reload();
    await page.waitForFunction(() => window.__penguinVolley);
    check('keys persist across reloads', (await keycapText(page, 0, 'hit')) === 'J');
    await page.click('[data-mode="cpu"]');
    const hint = await page.evaluate(() => window.__penguinVolley.game.hint);
    check('match hint uses the new key', hint === 'A / D or ← / → move · W / ↑ jumps · J hits', hint);
    await waitPhase(page, 'serve', 10000);
    await page.keyboard.press('Space');
    await page.waitForTimeout(250);
    const still = await page.evaluate(() => window.__penguinVolley.game.phase);
    await page.keyboard.press('KeyJ');
    await waitPhase(page, 'play', 3000);
    check('Space no longer serves; J does', still === 'serve');
    // 2P: player 2 moves with a remapped key.
    await page.keyboard.press('Escape');
    await page.click('#pause [data-action="menu"]');
    await page.evaluate(() => { document.querySelector('#setup').open = true; document.querySelector('#keymap').open = true; });
    await clickKeycap(page, 1, 'left');
    await page.keyboard.press('KeyK');
    await page.click('[data-mode="2p"]');
    await waitPhase(page, 'serve', 10000);
    await page.keyboard.press('KeyJ');
    await waitPhase(page, 'play', 3000);
    await page.evaluate(() => { const b = window.__penguinVolley.game.world.ball; b.x = 200; b.y = -600; b.vx = 0; b.vy = 0; });
    const x0 = await page.evaluate(() => window.__penguinVolley.game.world.players[1].x);
    await page.keyboard.down('KeyK');
    await page.waitForTimeout(300);
    await page.keyboard.up('KeyK');
    const x1 = await page.evaluate(() => window.__penguinVolley.game.world.players[1].x);
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(300);
    await page.keyboard.up('ArrowLeft');
    const x2 = await page.evaluate(() => window.__penguinVolley.game.world.players[1].x);
    check('player 2 moves with K, not ←', x1 < x0 - 40 && Math.abs(x2 - x1) < 1, { x0, x1, x2 });
    check('no console errors (keys)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v8: recent matches and restart
await section('history', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    const recent = () => page.evaluate(() => [...document.querySelectorAll('#recent li')].map(li => ({ text: li.textContent, cls: li.querySelector('span')?.className || li.className })));
    let list = await recent();
    check('no matches yet', list.length === 1 && list[0].text === 'No matches yet', list);
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.click('[data-points="5"]');
    await page.click('[data-mode="cpu"]');
    // Restart from pause: scores back to 0-0.
    await forcePoint(page, 0, [2, 1]);
    await waitPhase(page, 'ready', 5000);
    await page.keyboard.press('Escape');
    await waitPhase(page, 'paused');
    const order = await page.evaluate(() => [...document.querySelectorAll('#pause .modes .btn:not([hidden])')].map(b => b.textContent));
    check('pause has Restart after Resume', order.join() === 'Resume,Restart,Menu', order);
    await page.click('#pause-restart');
    let g = await page.evaluate(() => { const x = window.__penguinVolley.game; return { phase: x.phase, scores: [...x.scores], mode: x.mode, paused: !document.querySelector('#pause').hidden }; });
    check('Restart starts the match over', g.phase === 'ready' && g.scores.join() === '0,0' && g.mode === 'cpu' && !g.paused, g);
    await forcePoint(page, 0, [4, 0]);
    await waitPhase(page, 'over', 8000);
    await page.click('#over [data-action="menu"]');
    // Survival restart refills lives; then a lost run.
    await page.click('[data-mode="survival"]');
    await forcePoint(page, 1);
    await waitPhase(page, 'ready', 5000);
    await page.keyboard.press('Escape');
    await page.click('#pause-restart');
    g = await page.evaluate(() => ({ lives: window.__penguinVolley.game.survival.lives, scores: [...window.__penguinVolley.game.scores] }));
    check('Restart refills survival lives', g.lives === 3 && g.scores.join() === '0,0', g);
    await forcePoint(page, 1, [0, 2]);
    await waitPhase(page, 'over', 8000);
    await page.click('#over [data-action="menu"]');
    // 2P, player 2 wins.
    await page.click('[data-mode="2p"]');
    await forcePoint(page, 1, [0, 4]);
    await waitPhase(page, 'over', 8000);
    await page.click('#over [data-action="menu"]');
    list = await recent();
    const date = /^\d{2}\/\d{2} · /;
    check('recent matches, newest first', list.length === 3 && list.every(x => date.test(x.text))
        && list[0].text.endsWith('2 players · P2 won 0–5')
        && list[1].text.endsWith('Survival · 0 points, Lv 1')
        && list[2].text.endsWith('CPU Normal · Won 5–0') && list[2].cls === 'won', list);
    await page.evaluate(() => { document.querySelector('.records').open = true; });
    await page.locator('#recent').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/41-recent.png` });
    // Daily restart puts the deficit back.
    await page.click('#daily-btn');
    const start = await page.evaluate(() => [...window.__penguinVolley.game.daily.start]);
    await forcePoint(page, 0, [...start]);
    await waitPhase(page, 'ready', 5000);
    await page.keyboard.press('Escape');
    await page.click('#pause-restart');
    g = await page.evaluate(() => [...window.__penguinVolley.game.scores]);
    check('Restart in the daily challenge starts behind again', g.join() === start.join(), { g, start });
    check('history is saved', (await page.evaluate(() => JSON.parse(localStorage.getItem('penguin-volley-stats')).history.length)) === 3);
    check('no console errors (history)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v8: phone button size, Korean
await section('v8 phone', async () => {
    const phone = devices['Pixel 7 landscape'] || { ...devices['Pixel 7'], viewport: { width: 863, height: 360 } };
    const context = await browser.newContext({ ...phone, locale: 'ko-KR' });
    const { page, errors } = await open(context);
    const sizes = () => page.evaluate(() => ['left', 'up', 'hit'].map(k => Math.round(document.querySelector(`#touch [data-key="${k}"]`).getBoundingClientRect().width)));
    const ui = await page.evaluate(() => ({ keymap: document.querySelector('#keymap').hidden, size: document.querySelectorAll('.touch-pref')[1].hidden, pressed: document.querySelector('[data-tsize="m"]').getAttribute('aria-pressed'), label: document.querySelector('#tsize-label').textContent, empty: document.querySelector('#recent li').textContent }));
    check('phone: button size shown, key table hidden', ui.keymap && !ui.size && ui.pressed === 'true' && ui.label === '버튼 크기' && ui.empty === '아직 경기가 없습니다', ui);
    const m = await sizes();
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.click('[data-tsize="l"]');
    const l = await sizes();
    await page.click('[data-tsize="s"]');
    const sm = await sizes();
    check('button size scales the touch buttons', l.every((v, i) => v > m[i] * 1.12) && sm.every((v, i) => v < m[i] * 0.9), { sm, m, l });
    await page.click('[data-tsize="l"]');
    await page.reload();
    await page.waitForFunction(() => window.__penguinVolley);
    const kept = await page.evaluate(() => document.documentElement.dataset.touchSize);
    check('button size persists', kept === 'l', kept);
    await page.click('[data-mode="cpu"]');
    await page.waitForTimeout(300);
    const fit = await page.evaluate(() => [...document.querySelectorAll('#touch button')].every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; }));
    check('large buttons stay on screen', fit);
    const gaps = await page.evaluate(() => [...document.querySelectorAll('#touch .pad')].map(pad => {
        const r = [...pad.querySelectorAll('button')].map(b => b.getBoundingClientRect());
        return Math.round(r[1].left - r[0].right);
    }));
    check('large buttons do not overlap', gaps.every(g => g >= 8), gaps);
    await page.screenshot({ path: `${OUT}/42-phone-large-buttons.png` });
    check('no console errors (v8 phone)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v9 helpers
const frameAtLeast = (page, n) => page.waitForFunction(k => window.__penguinVolley.game.phase === 'play' && window.__penguinVolley.game.world.rallyFrame >= k, n, { timeout: 5000, polling: 'raf' });
/** Drop the ball on the CPU side at x as if `lastTouch` sent it there. */
const landAt = (page, x, lastTouch) => page.evaluate(([px, lt]) => {
    const g = window.__penguinVolley.game;
    g.practice.lastTouch = lt;
    Object.assign(g.world.ball, { x: px, y: 372, vx: 0, vy: 4, lastSide: 0, touches: 1 });
}, [x, lastTouch]);
const pngSize = buf => ({ sig: buf.slice(1, 4).toString(), w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });

// ---------------------------------------------------------------- v9: spike practice
await section('spike practice', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
    const { page, errors } = await open(context);
    await page.click('[data-mode="spike"]');
    let g = await page.evaluate(() => { const x = window.__penguinVolley.game; return { mode: x.mode, drill: x.practice.drill, hint: x.hint, target: x.target, message: x.message, p1: x.world.players[0].x, ball: [x.world.ball.x, x.world.ball.y] }; });
    check('spike practice opens with its hint and a target', g.mode === 'practice' && g.drill === 'spike' && g.message === 'Ready?' && g.hint === 'The ball is tossed up by the net: jump (W or ↑), then spike it (Space) into the target. Hold down (S or ↓) for short, up (W or ↑) for deep.' && [590, 680, 750].includes(g.target.x) && g.p1 === 300 && g.ball.join() === '285,200', g);
    await page.screenshot({ path: `${OUT}/50-spike-ready.png` });
    // A real keyboard spike: jump on frame 18, hit on frame 28.
    await frameAtLeast(page, 18);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(60);
    await page.keyboard.up('KeyW');
    await frameAtLeast(page, 28);
    await page.keyboard.down('Space');
    await page.waitForTimeout(60);
    await page.keyboard.up('Space');
    await page.waitForFunction(() => window.__penguinVolley.game.phase === 'point', null, { timeout: 8000 });
    g = await page.evaluate(() => { const x = window.__penguinVolley.game; return { last: x.practice.lastTouch, attempts: x.practice.attempts, message: x.message, x: Math.round(x.world.ball.x) }; });
    check('a keyboard spike crosses the net and is judged', g.last === 'spike' && g.attempts === 1 && ['Target!', 'Miss'].includes(g.message) && g.x > 400, g);
    // A bump into the target does not count.
    await waitPhase(page, 'play', 8000);
    let target = await page.evaluate(() => window.__penguinVolley.game.target.x);
    await landAt(page, target, 'hit');
    await page.waitForFunction(() => window.__penguinVolley.game.phase === 'point', null, { timeout: 5000 });
    g = await page.evaluate(() => ({ message: window.__penguinVolley.game.message, attempts: window.__penguinVolley.game.practice.attempts }));
    check('a bump into the target: "Spike it!"', g.message === 'Spike it!' && g.attempts === 2, g);
    await page.screenshot({ path: `${OUT}/51-spike-it.png` });
    // Finish: 7 of 10.
    await waitPhase(page, 'play', 8000);
    await page.evaluate(() => { const p = window.__penguinVolley.game.practice; p.attempts = 9; p.hits = 6; });
    target = await page.evaluate(() => window.__penguinVolley.game.target.x);
    await landAt(page, target, 'spike');
    await waitPhase(page, 'over', 8000);
    const over = await page.evaluate(() => ({
        title: document.querySelector('#over-title').textContent,
        score: document.querySelector('#over-score').textContent,
        record: document.querySelector('#over-record').textContent,
        best: window.__penguinVolley.stats.spikePracticeBest,
        serveBest: window.__penguinVolley.stats.practiceBest,
        hist: window.__penguinVolley.stats.history[0],
        save: !document.querySelector('#save-card').hidden,
    }));
    check('spike practice result', over.title === 'Practice complete' && over.score === '7 / 10' && over.record === 'New spike record: 7 / 10\nAchievement: Spike specialist\nNew hat: Sports cap (Settings → Hat)' && over.best === 7 && over.serveBest === 0 && over.hist.mode === 'spike' && over.save, over);
    await page.click('#share');
    await page.waitForTimeout(300);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check('spike practice share text', clip.startsWith('Penguin Volley spike practice: 7 / 10 targets.'), clip);
    await page.click('#rematch');
    g = await page.evaluate(() => ({ drill: window.__penguinVolley.game.practice?.drill, attempts: window.__penguinVolley.game.practice?.attempts }));
    check('Play again restarts spike practice', g.drill === 'spike' && g.attempts === 0, g);
    await page.keyboard.press('Escape');
    await page.click('#pause-restart');
    g = await page.evaluate(() => window.__penguinVolley.game.practice?.drill);
    check('Restart keeps the drill', g === 'spike', g);
    await page.keyboard.press('Escape');
    await page.click('#pause [data-action="menu"]');
    await page.click('[data-mode="practice"]');
    g = await page.evaluate(() => ({ drill: window.__penguinVolley.game.practice.drill, target: window.__penguinVolley.game.target, ball: Math.round(window.__penguinVolley.game.world.ball.x) }));
    check('serve practice is unchanged', g.drill === 'serve' && [480, 600, 720].includes(g.target.x) && g.target.width === 82 && g.ball !== 285, g);
    await page.keyboard.press('Escape');
    await page.click('#pause [data-action="menu"]');
    await page.evaluate(() => document.querySelectorAll('details').forEach(x => { x.open = true; }));
    const rec = await page.evaluate(() => ({ line: [...document.querySelectorAll('#rec-extra li')].map(li => li.textContent).find(x => x.startsWith('Spike practice')), recent: document.querySelector('#recent li').textContent, cap: document.querySelector('#hat option[value="cap"]').disabled }));
    check('records show the spike best, recent entry and the cap', rec.line === 'Spike practice best: 7 / 10' && rec.recent.endsWith('Spike practice · 7 / 10 targets') && rec.cap === false, rec);
    check('no console errors (spike practice)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v9: result card
await section('card', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    const { page, errors } = await open(context);
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.click('[data-points="5"]');
    await page.click('[data-format="bo3"]');
    await page.click('[data-mode="cpu"]');
    await forcePoint(page, 0, [4, 2]);
    await waitPhase(page, 'ready', 8000);
    await forcePoint(page, 0, [4, 3]);
    await waitPhase(page, 'over', 8000);
    await page.waitForTimeout(300);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#save-card')]);
    const buf = fs.readFileSync(await dl.path());
    const size = pngSize(buf);
    check('Save image downloads a 1200 x 630 PNG', /^penguin-volley-\d{4}-\d{2}-\d{2}\.png$/.test(dl.suggestedFilename()) && size.sig === 'PNG' && size.w === 1200 && size.h === 630 && buf.length > 30000, { name: dl.suggestedFilename(), ...size, bytes: buf.length });
    fs.writeFileSync(`${OUT}/52-card-bo3.png`, buf);
    check('save toast', await page.evaluate(() => document.querySelector('#toast').textContent === 'Image saved'));
    // Web Share with files.
    await page.evaluate(() => {
        navigator.canShare = d => Array.isArray(d.files) && d.files.every(f => f.type === 'image/png');
        navigator.share = d => { window.__shared = { files: d.files?.map(f => ({ name: f.name, type: f.type, size: f.size })), text: d.text, url: d.url }; return Promise.resolve(); };
    });
    await page.click('#share');
    await page.waitForTimeout(200);
    let sh = await page.evaluate(() => window.__shared);
    check('Share attaches the card image', sh.files?.length === 1 && sh.files[0].name === 'penguin-volley-result.png' && sh.files[0].type === 'image/png' && sh.files[0].size > 30000 && sh.text.startsWith('Penguin Volley: I won 2–0 (5–2, 5–3).') && sh.text.includes('/penguin-volley/') && sh.url === undefined, sh);
    await page.evaluate(() => { navigator.canShare = () => false; });
    await page.click('#share');
    await page.waitForTimeout(200);
    sh = await page.evaluate(() => window.__shared);
    check('without file sharing: text and link only', !sh.files && sh.url.endsWith('/penguin-volley/') && sh.text === 'Penguin Volley: I won 2–0 (5–2, 5–3).', sh);
    // Night arena, colour-blind palette, a hat, a loss.
    await page.click('#over [data-action="menu"]');
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.click('[data-theme="night"]');
    await page.click('[data-palette="cb"]');
    await page.selectOption('#hat', 'beanie');
    await page.click('[data-format="single"]');
    await page.click('[data-mode="cpu"]');
    await forcePoint(page, 1, [1, 4]);
    await waitPhase(page, 'over', 8000);
    await page.waitForTimeout(300);
    const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#save-card')]);
    fs.writeFileSync(`${OUT}/53-card-night-cb.png`, fs.readFileSync(await dl2.path()));
    check('second card saved', pngSize(fs.readFileSync(await dl2.path())).w === 1200);
    check('no console errors (card)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v9: volume and music
await section('audio', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    let ui = await page.evaluate(() => ({
        music: document.querySelector('#music').textContent, pressed: document.querySelector('#music').getAttribute('aria-pressed'),
        vol: document.querySelector('#volume').value, mvol: document.querySelector('#music-volume').value,
        vlabel: document.querySelector('label[for="volume"]').textContent, vtext: document.querySelector('#volume').getAttribute('aria-valuetext'),
        playing: window.__penguinVolley.audio.musicPlaying,
    }));
    check('music off by default; volumes 100 / 50', ui.music === 'Music: Off' && ui.pressed === 'false' && ui.vol === '100' && ui.mvol === '50' && ui.vlabel === 'Effects volume' && ui.vtext === '100%' && !ui.playing, ui);
    // Render two bars offline and measure them.
    const level = await page.evaluate(async () => {
        const m = await import(new URL('js/audio.js', location.href).href);
        const rate = 44100;
        const ctx = new OfflineAudioContext(1, Math.ceil(rate * m.BAR_SECONDS * 2), rate);
        m.scheduleBar(ctx, ctx.destination, 0, 0);
        m.scheduleBar(ctx, ctx.destination, m.BAR_SECONDS, 1);
        const d = (await ctx.startRendering()).getChannelData(0);
        let sum = 0;
        let peak = 0;
        let silentQuarters = 0;
        const q = Math.floor(d.length / 8);
        for (let k = 0; k < 8; k++) {
            let qs = 0;
            for (let i = k * q; i < (k + 1) * q; i++) qs += d[i] * d[i];
            if (Math.sqrt(qs / q) < 0.005) silentQuarters++;
        }
        for (const v of d) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
        return { rms: Math.sqrt(sum / d.length), peak, silentQuarters };
    });
    check('the music renders: audible, no gaps, no clipping', level.rms > 0.02 && level.peak < 0.9 && level.silentQuarters === 0, level);
    await page.click('#music');
    await page.waitForTimeout(400);
    let st = await page.evaluate(() => ({ text: document.querySelector('#music').textContent, playing: window.__penguinVolley.audio.musicPlaying, saved: JSON.parse(localStorage.getItem('penguin-volley')).music }));
    check('Music on starts the loop and is saved', st.text === 'Music: On' && st.playing && st.saved === true, st);
    await page.click('#sound');
    st = await page.evaluate(() => window.__penguinVolley.audio.musicPlaying);
    await page.click('#sound');
    const back = await page.evaluate(() => window.__penguinVolley.audio.musicPlaying);
    check('Sound off silences the music; on resumes it', st === false && back === true, { st, back });
    // Hidden page holds the music.
    await page.click('[data-mode="cpu"]');
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    st = await page.evaluate(() => ({ playing: window.__penguinVolley.audio.musicPlaying, phase: window.__penguinVolley.game.phase }));
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
    const shown = await page.evaluate(() => window.__penguinVolley.audio.musicPlaying);
    check('hidden page pauses the game and holds the music', st.playing === false && st.phase === 'paused' && shown === true, { st, shown });
    await page.click('#pause-music');
    st = await page.evaluate(() => ({ playing: window.__penguinVolley.audio.musicPlaying, text: document.querySelector('#pause-music').textContent, menu: document.querySelector('#music').getAttribute('aria-pressed') }));
    check('pause dialog turns music off', !st.playing && st.text === 'Music: Off' && st.menu === 'false', st);
    await page.click('#pause [data-action="menu"]');
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    // Volume by keyboard: two steps down.
    await page.focus('#volume');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);
    st = await page.evaluate(() => ({ v: document.querySelector('#volume').value, setting: window.__penguinVolley.settings.volume, audio: window.__penguinVolley.audio.volume, text: document.querySelector('#volume').getAttribute('aria-valuetext'), saved: JSON.parse(localStorage.getItem('penguin-volley')).volume }));
    check('effects volume by keyboard, saved', st.v === '90' && st.setting === 90 && Math.abs(st.audio - 0.9) < 1e-9 && st.text === '90%' && st.saved === 90, st);
    await page.evaluate(() => {
        const r = document.querySelector('#music-volume');
        r.value = '20';
        r.dispatchEvent(new Event('input', { bubbles: true }));
        r.dispatchEvent(new Event('change', { bubbles: true }));
    });
    st = await page.evaluate(() => ({ setting: window.__penguinVolley.settings.musicVolume, audio: window.__penguinVolley.audio.musicVolume }));
    check('music volume slider', st.setting === 20 && Math.abs(st.audio - 0.2) < 1e-9, st);
    await page.reload();
    await page.waitForFunction(() => window.__penguinVolley);
    st = await page.evaluate(() => ({ v: document.querySelector('#volume').value, m: document.querySelector('#music-volume').value, music: window.__penguinVolley.settings.music }));
    check('volumes persist', st.v === '90' && st.m === '20' && st.music === false, st);
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.locator('#volume').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/54-audio-settings.png` });
    check('no console errors (audio)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v9: colour-blind palette
await section('palette', async () => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context);
    const scarves = () => page.evaluate(() => {
        const c = document.querySelector('#court');
        const k = c.width / 800;
        const px = (x, y) => [...c.getContext('2d').getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
        return [px(170, 343), px(630, 343)];
    });
    await page.click('[data-mode="cpu"]');
    await page.waitForTimeout(200);
    const std = await scarves();
    check('standard scarves are blue and red', std[0][2] > 180 && std[0][0] < 90 && std[1][0] > 180 && std[1][1] < 110 && std[1][2] < 100, std);
    await page.keyboard.press('Escape');
    await page.click('#pause [data-action="menu"]');
    await page.evaluate(() => { document.querySelector('#setup').open = true; });
    await page.click('[data-palette="cb"]');
    const pressed = await page.evaluate(() => ({ cb: document.querySelector('[data-palette="cb"]').getAttribute('aria-pressed'), saved: JSON.parse(localStorage.getItem('penguin-volley')).palette }));
    await page.click('[data-mode="cpu"]');
    await page.waitForTimeout(200);
    const cb = await scarves();
    // Okabe-Ito blue #0072b2 and orange #e69f00.
    check('colour-blind palette: blue and orange', pressed.cb === 'true' && pressed.saved === 'cb' && Math.abs(cb[0][0] - 0) < 30 && Math.abs(cb[0][1] - 114) < 30 && Math.abs(cb[0][2] - 178) < 30 && Math.abs(cb[1][0] - 230) < 30 && Math.abs(cb[1][1] - 159) < 30 && cb[1][2] < 60, { pressed, cb });
    await page.screenshot({ path: `${OUT}/55-palette-cb.png` });
    check('no console errors (palette)', errors.length === 0, errors.join(' | '));
    await context.close();
});

// ---------------------------------------------------------------- v9: phone, Korean
await section('v9 phone', async () => {
    const phone = devices['Pixel 7 landscape'] || { ...devices['Pixel 7'], viewport: { width: 863, height: 360 } };
    const context = await browser.newContext({ ...phone, locale: 'ko-KR' });
    const { page, errors } = await open(context);
    const ko = await page.evaluate(() => ({ spike: document.querySelector('[data-mode="spike"]').textContent, palette: document.querySelector('#palette-label').textContent, vol: document.querySelector('label[for="volume"]').textContent, music: document.querySelector('#music').textContent, save: document.querySelector('#save-card').textContent }));
    check('Korean v9 labels', ko.spike === '스파이크 연습' && ko.palette === '선수 색' && ko.vol === '효과음 크기' && ko.music === '음악: 끄기' && ko.save === '이미지 저장', ko);
    await page.screenshot({ path: `${OUT}/56-phone-menu-ko.png` });
    await page.click('[data-mode="spike"]');
    const hint = await page.evaluate(() => window.__penguinVolley.game.hint);
    check('touch spike hint', hint === '네트 앞으로 공이 올라옵니다. 점프(▲)한 뒤 스파이크(● 또는 공중에서 ▲)로 표적에 넣으세요.', hint);
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${OUT}/57-phone-spike-ko.png` });
    // One-thumb spike with the touch buttons: ▲ to jump, ▲ again to spike.
    await page.evaluate(() => { const p = window.__penguinVolley.game.practice; p.attempts = 9; });
    await frameAtLeast(page, 18);
    await page.locator('#touch [data-key="up"]').tap();
    await frameAtLeast(page, 28);
    await page.locator('#touch [data-key="up"]').tap();
    await waitPhase(page, 'over', 10000);
    const res = await page.evaluate(() => ({ last: window.__penguinVolley.game.practice.lastTouch, title: document.querySelector('#over-title').textContent }));
    check('touch one-thumb spike in practice', res.last === 'spike' && res.title === '연습 완료', res);
    await page.screenshot({ path: `${OUT}/58-phone-spike-result-ko.png` });
    check('no console errors (v9 phone)', errors.length === 0, errors.join(' | '));
    await context.close();
});

await browser.close();
const text = results.join('\n');
console.log(text);
fs.writeFileSync(`${OUT}/results.txt`, text + '\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + text + '\n```\n');
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
