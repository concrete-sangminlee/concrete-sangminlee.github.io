// Penguin Volley: game flow, menus and the main loop.
import { createWorld, stepWorld, resetRally, placeServe, launchServe, predictLanding, NO_INPUT, GROUND } from './physics.js';
import { createAI, aiInput, aiServeInput, aiConfigAt } from './ai.js';
import { createRenderer, drawResultCard } from './render.js';
import { createInput } from './input.js';
import { createAudio } from './audio.js';
import { STRINGS, detectLang } from './i18n.js';
import { loadStats, recordMatch, recordPractice, recordPerfectHits, recordHighlightViewed, recordShare, recordTourComplete, recordTutorialComplete, recordDaily, currentDailyStreak, recordSurvival, recordHistory, exportStats, parseImport, replaceStats, unlockAchievements, resetStats, LEVELS } from './stats.js';
import { HATS, HAT_IDS, hatUnlocked, hatsFor, hatOf } from './hats.js';
import { DRILL_ATTEMPTS, drillTarget, setupSpikeToss, judgeDrill } from './drills.js';
import { ACTIONS, normalizeBindings, bindKey, bindingLabels, fillKeys, keyLabel } from './keys.js';
import { LESSONS, startLesson, stepLesson, lessonTarget } from './tutorial.js';
import { createMatchStats, startRallyStats, countEvent, countPoint, MATCH_STAT_ROWS } from './matchstats.js';
import { dailyChallenge, dayId } from './daily.js';
import { ACHIEVEMENTS, newlyEarned, achievementProgress } from './achievements.js';

const STORE = 'penguin-volley';
const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotion = motionPreference.matches;
const coarsePointer = matchMedia('(hover: none) and (pointer: coarse)');
const portrait = matchMedia('(orientation: portrait)');
const isTouch = () => coarsePointer.matches;
const SPEED = { normal: 1, slow: 0.78 };
const HINT_MATCHES = 3; // show the controls reminder in the first matches
const REPLAY_SNAPSHOTS = 240;     // a snapshot every 2 frames: the last 8 seconds
const REPLAY_SLOW_SNAPSHOTS = 60; // the last 2 seconds replay at half speed
const TOUR = ['easy', 'normal', 'hard']; // CPU tour stages, in order
const RALLY_SHOWN = 5;            // touches before the rally counter appears
const COMEBACK_POINTS = 4;        // deficit a set win must overcome for Comeback
const SURVIVAL_LIVES = 3;         // CPU points that end a survival run
const IMPORT_MAX_BYTES = 200000;  // records files are a few kilobytes

// ------------------------------------------------------------------ settings
const oneOf = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
const percent = (value, fallback) => (Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Math.round(Number(value)))) : fallback);
const finiteInt = (value, fallback) => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : fallback;
function load() {
    let raw = {};
    try { raw = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* use defaults */ }
    return {
        level: oneOf(raw.level, LEVELS, isTouch() ? 'easy' : 'normal'),
        points: [5, 10, 15].includes(Number(raw.points)) ? Number(raw.points) : 15,
        sound: typeof raw.sound === 'boolean' ? raw.sound : true,
        lang: oneOf(raw.lang, ['ko', 'en'], null),
        speed: oneOf(raw.speed, Object.keys(SPEED), 'normal'),
        guide: typeof raw.guide === 'boolean' ? raw.guide : isTouch(),
        vibration: typeof raw.vibration === 'boolean' ? raw.vibration : true,
        rules: oneOf(raw.rules, ['arcade', 'competitive'], 'arcade'),
        format: oneOf(raw.format, ['single', 'bo3'], 'single'),
        replay: typeof raw.replay === 'boolean' ? raw.replay : !isTouch(),
        theme: oneOf(raw.theme, ['ice', 'sunset', 'night'], 'ice'),
        touchHand: oneOf(raw.touchHand, ['right', 'left'], 'right'),
        matchesStarted: finiteInt(raw.matchesStarted, 0),
        tourStage: Math.min(TOUR.length - 1, finiteInt(raw.tourStage, 0)),
        hat: oneOf(raw.hat, HAT_IDS, 'none'),
        keys: normalizeBindings(raw.keys),
        touchSize: oneOf(raw.touchSize, ['s', 'm', 'l'], 'm'),
        music: typeof raw.music === 'boolean' ? raw.music : false,
        volume: percent(raw.volume, 100),
        musicVolume: percent(raw.musicVolume, 50),
        palette: oneOf(raw.palette, ['standard', 'cb'], 'standard'),
    };
}
const settings = load();
function save() {
    try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch { /* private mode */ }
}
let lang = detectLang(settings.lang);
const t = () => STRINGS[lang];
let stats = loadStats();
// Achievements that only read records unlock quietly from older records.
stats = unlockAchievements(stats, newlyEarned(stats));
if (!hatUnlocked(stats, settings.hat)) settings.hat = 'none';

// ------------------------------------------------------------------ state
const canvas = $('#court');
const renderer = createRenderer(canvas);
const audio = createAudio();
audio.enabled = settings.sound;
audio.volume = settings.volume / 100;
audio.musicVolume = settings.musicVolume / 100;
audio.music = settings.music;
const input = createInput({
    bindings: settings.keys,
    isActive: () => game.phase === 'play' || game.phase === 'ready' || LESSON_PHASES.has(game.phase),
    onPadChange: (pad, on) => { toast(on ? t().padOn : t().padOff); applyText(); },
});

const game = {
    mode: 'demo',     // demo (attract, behind the menu) | cpu | 2p
    phase: 'menu',    // menu | ready | serve | play | point | over | paused
    resumePhase: null,
    world: createWorld(Date.now() & 0xffff, 0),
    ais: [],
    scores: [0, 0],
    server: 0,
    timer: 0,
    message: null,
    messageAge: 0,
    hint: null,
    particles: [],
    trail: [],
    shake: 0,
    flash: 0,
    whistle: 0,       // simulation frames until the referee whistle
    freeze: 0,        // hit-stop frames after a spike
    tick: 0,
    poses: null,
    winner: -1,
    rallyTouches: 0,
    longestRally: 0,
    spikes: 0,
    showHints: false,
    serveFrames: 0,
    pointReason: null,
    practice: null,
    target: null,
    sets: [0, 0],
    setHistory: [],
    setNumber: 1,
    setWinner: -1,
    format: 'single',
    result: null,
    perfectHits: 0,
    rallyReplay: [],
    rallyHighlight: 0,
    highlight: null,
    replayState: null,
    tour: null,       // { stage, done } during a CPU tour match
    daily: null,      // today's challenge during a daily match
    survival: null,   // { lives } during a survival run
    tutorial: null,   // { passed: lesson ids, skipped } during the tutorial
    lesson: null,     // current lesson attempt (tutorial.js)
    lessonOutcome: null,
    lessonBallDown: false,
    matchStats: createMatchStats(),
    feats: { comeback: false, deuceSet: false },
    setTrail: 0,      // largest deficit of player 1 in the current set
    setDeuce: false,  // the current set reached deuce
    lastEvent: 'opened',
    pausedEvent: null,
};

const matchLevel = () => (game.daily ? game.daily.level : game.tour ? TOUR[game.tour.stage] : settings.level);
// The daily challenge brings its own rules and target; other matches use the settings.
const matchRules = () => (game.daily ? game.daily.rules : settings.rules);
/** Survival CPU level: one up for every point player 1 has won. */
const survivalLevel = () => 1 + game.scores[0];
const matchPoints = () => (game.daily ? game.daily.points : settings.points);
const LESSON_PHASES = new Set(['lessonIntro', 'lesson', 'lessonResult']);
const scoredMode = () => game.mode === 'cpu' || game.mode === '2p';

function resetForRally(server) {
    resetRally(game.world, server);
    placeServe(game.world, server);
    if (game.practice?.drill === 'spike') setupSpikeToss(game.world);
    game.rallyReplay = [];
    game.rallyHighlight = 0;
    startRallyStats(game.matchStats, server);
    const seed = (Math.random() * 1e9) | 0;
    if (game.mode === 'demo') game.ais = [createAI(0, 'normal', seed), createAI(1, 'normal', seed ^ 0x5bd1e995)];
    else if (game.mode === 'cpu') game.ais = [null, createAI(1, matchLevel(), seed, game.survival ? aiConfigAt(survivalLevel()) : null)];
    else game.ais = [];
}

function startDemo() {
    game.mode = 'demo';
    game.tour = null;
    game.daily = null;
    game.survival = null;
    game.tutorial = null;
    game.lesson = null;
    game.world = createWorld((Math.random() * 1e9) | 0, 0);
    resetForRally(0);
    launchServe(game.world, 0, aiServeInput(game.ais[0], game.world));
    game.scores = [0, 0];
    game.phase = 'menu';
    game.message = null;
    game.hint = null;
    game.whistle = 0;
    game.freeze = 0;
    game.practice = null;
    game.target = null;
    game.sets = [0, 0];
    game.setHistory = [];
    game.result = null;
    game.highlight = null;
    game.replayState = null;
    game.lastEvent = 'menu';
    game.poses = null;
    game.trail = [];
    announce();
}

function startMatch(mode) {
    input.reset();
    game.tour = mode === 'tour' ? { stage: settings.tourStage, done: false } : null;
    game.daily = mode === 'daily' ? dailyChallenge() : null;
    game.survival = mode === 'survival' ? { lives: SURVIVAL_LIVES } : null;
    game.tutorial = mode === 'tutorial' ? { passed: [], skipped: 0 } : null;
    game.lesson = null;
    const drill = mode === 'spike' ? 'spike' : mode === 'practice' ? 'serve' : null;
    if (mode === 'spike') mode = 'practice';
    if (mode === 'tour' || mode === 'daily' || mode === 'survival') mode = 'cpu';
    game.mode = mode;
    returnFocus = null;
    game.world = createWorld((Math.random() * 1e9) | 0, 0);
    game.ais = [];
    game.scores = [0, 0];
    game.server = 0;
    game.winner = -1;
    game.poses = null;
    game.particles = [];
    game.trail = [];
    game.rallyTouches = 0;
    game.longestRally = 0;
    game.spikes = 0;
    game.pointReason = null;
    game.practice = drill ? { attempts: 0, hits: 0, total: DRILL_ATTEMPTS, drill, lastTouch: null } : null;
    game.target = null;
    game.sets = [0, 0];
    game.setHistory = [];
    game.setNumber = 1;
    game.setWinner = -1;
    game.format = mode === 'practice' || mode === 'tutorial' || game.daily || game.survival ? 'single' : settings.format;
    game.matchStats = createMatchStats();
    game.result = null;
    game.perfectHits = 0;
    game.rallyReplay = [];
    game.rallyHighlight = 0;
    game.highlight = null;
    game.replayState = null;
    game.lastEvent = 'ready';
    game.showHints = settings.matchesStarted < HINT_MATCHES;
    game.whistle = 0;
    game.freeze = 0;
    game.feats = { comeback: false, deuceSet: false };
    game.setTrail = 0;
    game.setDeuce = false;
    if (game.daily) {
        game.scores = [...game.daily.start];
        game.setTrail = game.scores[1] - game.scores[0];
    }
    if (mode !== 'tutorial') settings.matchesStarted++;
    save();
    $('#lesson-skip').hidden = mode !== 'tutorial';
    if (mode === 'tutorial') {
        beginLesson(0);
    } else {
        resetForRally(0);
        readyPhase(80, true);
    }
    showOverlay(null);
    document.body.classList.add('is-playing');
    document.activeElement?.blur?.();
    if (mode === '2p' && isTouch() && input.padCount < 2) toast(t().keyboardOnly);
    if (mode === 'practice') game.target = nextTarget();
    updateRotation();
    if (isTouch()) enterLandscape();
    announce();
}

function setPhase(phase, timer = 0, message = null, hint = null) {
    game.phase = phase;
    game.timer = timer;
    game.message = message;
    game.hint = hint;
    game.messageAge = 0;
}

function readyPhase(frames, opening = false) {
    const a = game.scores[0];
    const b = game.scores[1];
    const competitive = matchRules() === 'competitive' && game.mode !== 'practice';
    const deuce = !game.survival && competitive && a >= matchPoints() - 1 && b >= matchPoints() - 1 && a === b;
    // A side has set point when its next point would win the set; in Arcade
    // both sides can have it at once (for example 14-14 to 15).
    const scoring = game.mode !== 'practice';
    const setPointFor = side => scoring && wonSet(side, game.scores[side] + 1);
    const matchPoint = [0, 1].some(side => setPointFor(side) && (game.format === 'single' || game.sets[side] === 1));
    const setPoint = !matchPoint && [0, 1].some(setPointFor);
    let hint = opening && game.showHints ? hintText() : null;
    if (opening && game.daily) hint = [dailyBrief(), ...(hint ? [].concat(hint) : [])];
    if (opening && game.survival) hint = [t().survivalBrief, ...(hint ? [].concat(hint) : [])];
    if (deuce) game.setDeuce = true;
    const ready = opening && game.daily ? t().dailyTitle(game.daily.number)
        : opening && game.survival ? t().survival
            : opening && game.tour ? t().tourStage(game.tour.stage + 1, t()[matchLevel()]) : t().ready;
    // Survival has no match point for player 1; one more CPU point ends the run.
    const call = game.survival ? (matchPoint ? t().lastLife : ready)
        : deuce ? t().deuce : matchPoint ? t().matchPoint : setPoint ? t().setPoint : ready;
    game.lastEvent = 'ready';
    setPhase('ready', frames + (hint ? 50 : 0), call, hint);
    announce();
}

/** Controls reminder for the devices in use. */
function hintText() {
    const s = t();
    if (game.mode === 'practice') return game.practice?.drill === 'spike' ? s.hintSpike(lessonKeys()) : s.hintServe;
    if (game.mode === '2p') {
        if (input.padCount >= 2) return [`${s.p1}: ${s.hintPad}`, `${s.p2}: ${s.hintPad}`];
        return [keyText(s.hintKeys1), keyText(s.hintKeys2)];
    }
    if (isTouch() || input.touchUsed) return s.hintTouch;
    if (input.padCount > 0) return s.hintPad;
    return keyText(s.hintCpuKeys);
}

const labels = () => {
    if (game.mode === 'cpu' && game.survival) return [t().p1, `${t().cpu} · ${t().cpuLevel(survivalLevel())}`];
    if (game.mode === 'cpu') return [t().p1, game.tour || game.daily ? `${t().cpu} · ${t()[matchLevel()]}` : t().cpu];
    if (game.mode === 'practice') return [t().hits, t().attempts];
    return [t().p1, t().p2];
};
const maxTouches = () => matchRules() === 'competitive' && scoredMode() ? 3 : 0;
/** Has `side` won the set with `score` points (default: its current score)? */
const wonSet = (side, score = game.scores[side]) => (game.survival
    ? side === 1 && score >= SURVIVAL_LIVES
    : score >= matchPoints() && (matchRules() !== 'competitive' || score - game.scores[1 - side] >= 2));

function dailyBrief() {
    const s = t();
    const d = game.daily;
    return s.dailyBrief(s[d.level], s[d.rules], d.start[0], d.start[1], d.points);
}

const nextTarget = () => drillTarget(game.practice?.drill || 'serve', game.practice?.attempts || 0);

// ------------------------------------------------------------------ simulation
function inputs() {
    const w = game.world;
    if (game.mode === 'demo') return [aiInput(game.ais[0], w), aiInput(game.ais[1], w)];
    const human = input.read(game.mode === 'cpu');
    if (game.mode === 'cpu') human[1] = aiInput(game.ais[1], w);
    return human;
}

function step() {
    game.tick++;
    game.messageAge++;
    if (game.shake > 0) game.shake *= 0.85;
    if (game.shake < 0.3) game.shake = 0;
    game.flash = Math.max(0, game.flash - 0.04);
    updateParticles();
    if (game.whistle > 0 && --game.whistle === 0) audio.play('whistle');
    if (game.freeze > 0) { game.freeze--; return; }

    switch (game.phase) {
    case 'menu': {
        const res = stepWorld(game.world, inputs());
        if (res.scorer >= 0) {
            resetForRally(res.scorer);
            launchServe(game.world, res.scorer, aiServeInput(game.ais[res.scorer], game.world));
        }
        break;
    }
    case 'ready':
        // Everyone waits for the referee; then the server chooses a serve.
        if (--game.timer <= 0) (game.practice?.drill === 'spike' ? beginToss() : beginServe());
        break;
    case 'serve':
        stepServe();
        break;
    case 'play': {
        const spikeDrill = game.practice?.drill === 'spike';
        const controls = game.mode !== 'practice' ? inputs() : [spikeDrill ? input.read(true)[0] : NO_INPUT, NO_INPUT];
        // Serve practice: nobody touches the ball. Spike practice: only player 1.
        const allowContacts = game.mode !== 'practice' ? true : spikeDrill ? [true, false] : false;
        const res = stepWorld(game.world, controls, { maxTouches: maxTouches(), allowContacts });
        if (spikeDrill) {
            for (const e of res.events) if (e.side === 0 && (e.type === 'hit' || e.type === 'powerHit' || e.type === 'spike')) game.practice.lastTouch = e.type;
        }
        res.events.forEach(onEvent);
        if (scoredMode()) res.events.forEach(e => countEvent(game.matchStats, e, game.world));
        updateTrail();
        captureRallyFrame();
        if (res.scorer >= 0) {
            if (game.mode === 'practice') onPracticeLanding();
            else onPoint(res.scorer, res.reason);
        }
        break;
    }
    case 'point':
        // The ball stays where it landed; airborne penguins come down.
        stepPlayersOnly([NO_INPUT, NO_INPUT]);
        if (--game.timer <= 0) {
            if (game.winner >= 0) {
                setPhase('over');
                if (game.mode === 'practice') finishPractice();
                else finishMatch();
                showOverlay('over');
            } else if (game.setWinner >= 0) {
                startNextSet();
            } else {
                resetForRally(game.server);
                if (game.mode === 'practice') game.target = nextTarget();
                game.trail = [];
                readyPhase(50);
            }
        }
        break;
    case 'lessonIntro':
        if (--game.timer <= 0) {
            game.lastEvent = 'lesson';
            setPhase('lesson');
            announce();
        }
        break;
    case 'lesson': {
        const res = stepLesson(game.lesson, game.world, input.read(true)[0]);
        res.events.forEach(onEvent);
        updateTrail();
        if (res.result) lessonDone(res.result, res.note);
        break;
    }
    case 'lessonResult':
        // Let a launched ball finish its flight; then hold it where it landed.
        if (!game.lessonBallDown) {
            const res = stepWorld(game.world, [NO_INPUT, NO_INPUT], { allowContacts: false });
            res.events.filter(e => e.type === 'net' || e.type === 'wall').forEach(onEvent);
            if (res.scorer >= 0) game.lessonBallDown = true;
        } else {
            stepPlayersOnly([NO_INPUT, NO_INPUT]);
        }
        updateTrail();
        if (--game.timer <= 0) {
            if (game.lessonOutcome === 'pass') beginLesson(game.lesson.index + 1);
            else beginLesson(game.lesson.index);
        }
        break;
    case 'over':
        break;
    case 'replay': {
        // Snapshots are 2 frames apart: play them in real time, then slow the
        // last two seconds of the rally to half speed.
        const r = game.replayState;
        const slow = r.index >= r.frames.length - REPLAY_SLOW_SNAPSHOTS;
        if (++r.clock >= (slow ? 4 : 2)) {
            r.clock = 0;
            r.index++;
        }
        if (r.index >= r.frames.length) endReplay();
        break;
    }
    }
}

function stepPlayersOnly(playerInputs) {
    const b = game.world.ball;
    const keep = { ...b };
    stepWorld(game.world, playerInputs, { allowContacts: false });
    Object.assign(b, keep);
}

function beginServe() {
    input.reset();
    game.serveFrames = 0;
    game.lastEvent = 'serve';
    setPhase('serve', 240, t().serve, t().serveHint);
    announce();
}

function stepServe() {
    game.serveFrames++;
    const aiServing = game.mode === 'demo' || (game.mode === 'cpu' && game.server === 1);
    let serve = null;
    if (aiServing && game.serveFrames >= 35) serve = aiServeInput(game.ais[game.server], game.world);
    else if (!aiServing) {
        const controls = input.read(game.mode === 'cpu' || game.mode === 'practice');
        const current = controls[game.server] || controls[0];
        if (current.hit || game.timer <= 0) serve = current;
    }
    if (serve) {
        launchServe(game.world, game.server, serve);
        game.lastEvent = 'served';
        setPhase('play');
        audio.play('hit');
        announce();
        return;
    }
    game.timer--;
}

/** Spike practice: the ball goes up by the net as soon as the referee is ready. */
function beginToss() {
    input.reset();
    setupSpikeToss(game.world);
    game.practice.lastTouch = null;
    game.trail = [];
    game.lastEvent = 'served';
    setPhase('play');
    audio.play('jump');
    announce();
}

function onPracticeLanding() {
    const p = game.practice;
    const x = game.world.ball.x;
    const { hit, note } = judgeDrill(p.drill, game.target, x, p.lastTouch);
    p.attempts++;
    if (hit) p.hits++;
    game.scores = [p.hits, p.attempts];
    game.lastEvent = hit ? 'targetHit' : 'targetMiss';
    game.winner = p.attempts >= p.total ? 0 : -1;
    setPhase('point', hit ? 65 : 55, hit ? t().targetHit : note === 'notSpike' ? t().notSpike : t().targetMiss);
    announce();
}

// ------------------------------------------------------------------ tutorial
function lessonKeys() {
    const k = t().lessonKeys;
    if (isTouch() || input.touchUsed) return k.touch;
    if (input.padCount > 0) return k.pad;
    return Object.fromEntries(Object.entries(k.keys).map(([name, text]) => [name, keyText(text)]));
}

const lessonInstruction = () => t().lessonText[LESSONS[game.lesson.index].id](lessonKeys());

function beginLesson(index) {
    if (index >= LESSONS.length) {
        finishTutorial();
        return;
    }
    input.reset();
    game.lesson = startLesson(game.world, index);
    game.trail = [];
    game.lessonOutcome = null;
    game.lessonBallDown = false;
    game.lastEvent = 'lesson';
    setPhase('lessonIntro', 80, t().lessons[game.lesson.id], lessonInstruction());
    announce();
}

function lessonDone(result, note) {
    const s = t();
    const { id, index } = game.lesson;
    const kind = LESSONS[index].kind;
    let message;
    let hint = null;
    if (result === 'pass') {
        if (!game.tutorial.passed.includes(id)) game.tutorial.passed.push(id);
        message = note === 'perfect' ? s.lessonPerfect : s.lessonPass;
        hint = typeof s.lessonNotes[note] === 'string' ? s.lessonNotes[note] : null;
        audio.play('achievement');
        buzz(25);
        game.lastEvent = 'lessonPass';
    } else {
        message = s.lessonFail;
        hint = note === 'wrong' ? s.lessonNotes.wrong[id] : s.lessonNotes[note] || null;
        audio.play('net');
        game.lastEvent = 'lessonFail';
    }
    game.lessonOutcome = result;
    // Only a ball still in flight keeps moving during the feedback.
    game.lessonBallDown = note === 'down' || !(kind === 'ball' || (kind === 'serve' && result === 'pass'));
    setPhase('lessonResult', result === 'pass' ? 85 : 75, message, hint);
    announce();
}

function skipLesson() {
    if (game.mode !== 'tutorial' || !game.lesson) return;
    if (game.phase === 'paused') resume();
    if (!game.tutorial.passed.includes(game.lesson.id)) game.tutorial.skipped++;
    beginLesson(game.lesson.index + 1);
}

function finishTutorial() {
    const tut = game.tutorial;
    const passedAll = LESSONS.every(l => tut.passed.includes(l.id));
    if (passedAll) stats = recordTutorialComplete(stats);
    const notes = passedAll ? [] : [t().tutorialSkipped(LESSONS.length - tut.passed.length)];
    notes.push(...unlockEarned(null));
    $('#over-record').textContent = notes.join('\n');
    $('#lesson-skip').hidden = true;
    game.winner = 0;
    game.result = null;
    game.highlight = null;
    game.lastEvent = 'lessonPass';
    setPhase('over');
    renderRecords();
    showOverlay('over');
    announce();
}

function snapshotWorld(world) {
    return {
        frame: world.frame,
        rallyFrame: world.rallyFrame,
        ball: { ...world.ball },
        players: world.players.map(p => ({ ...p, input: { ...p.input }, prev: { ...p.prev } })),
    };
}

const replayFrameOf = () => ({ world: snapshotWorld(game.world), scores: [...game.scores], sets: [...game.sets], setNumber: game.setNumber, server: game.server });

function captureRallyFrame() {
    if (!settings.replay || game.mode === 'practice' || game.world.frame % 2) return;
    game.rallyReplay.push(replayFrameOf());
    if (game.rallyReplay.length > REPLAY_SNAPSHOTS) game.rallyReplay.shift();
}

function rememberHighlight(scorer, reason) {
    if (!settings.replay || game.mode === 'practice' || game.rallyReplay.length < 20) return;
    const score = game.rallyTouches + game.rallyHighlight + (reason === 'touchFault' ? 2 : 0);
    if (!game.highlight || score > game.highlight.score) {
        game.highlight = { score, scorer, reason, frames: [...game.rallyReplay, replayFrameOf()] };
    }
}

function startReplay() {
    if (!game.highlight?.frames.length) return;
    input.reset();
    game.replayState = { frames: game.highlight.frames, index: 0, clock: 0 };
    game.phase = 'replay';
    game.lastEvent = 'replay';
    game.message = t().replaying;
    document.body.classList.add('is-replay');
    $('#replay-skip').hidden = false;
    $('#replay-badge').hidden = false;
    showOverlay(null);
    stats = recordHighlightViewed(stats);
    requestAnimationFrame(() => $('#replay-skip').focus());
    announce();
}

function endReplay() {
    if (!game.replayState) return;
    game.replayState = null;
    game.phase = 'over';
    game.message = null;
    document.body.classList.remove('is-replay');
    $('#replay-skip').hidden = true;
    $('#replay-badge').hidden = true;
    showOverlay('over');
    announce();
}

function updateTrail() {
    const b = game.world.ball;
    if (Math.hypot(b.vx, b.vy) > 12 && !reducedMotion) game.trail.push({ x: b.x, y: b.y });
    else if (game.trail.length) game.trail.shift();
    if (game.trail.length > 6) game.trail.shift();
}

function onEvent(e) {
    // Feedback for the human whose penguin it is (both in 2P).
    const mine = game.mode !== 'demo' && (e.side === 0 || (game.mode === '2p' && e.side === 1));
    switch (e.type) {
    case 'hit':
        game.rallyTouches++;
        game.rallyHighlight += 1;
        audio.play('hit');
        burst(e.x, e.y, 6, '#ffffff', 2.2);
        if (mine) buzz(12, e.side);
        break;
    case 'powerHit': {
        game.rallyTouches++;
        const human = game.mode === '2p' || (game.mode === 'cpu' && e.side === 0);
        if (e.grade === 'perfect') {
            game.rallyHighlight += 7;
            if (human) {
                game.perfectHits++;
                toast(t().perfect); // CPU perfects get the flash, not a status message
            }
            game.lastEvent = 'perfect';
            game.flash = reducedMotion ? 0 : 0.18;
            game.freeze = reducedMotion ? 0 : 3;
        } else {
            game.rallyHighlight += 4;
            game.lastEvent = 'powerHit';
        }
        audio.play('spike');
        game.shake = e.grade === 'perfect' ? 6 : 3;
        burst(e.x, e.y, e.grade === 'perfect' ? 16 : 9, e.grade === 'perfect' ? '#ffea82' : '#ffffff', e.grade === 'perfect' ? 4.5 : 3);
        if (human) buzz(e.grade === 'perfect' ? [20, 20, 35] : 20, e.side);
        break;
    }
    case 'spike':
        game.rallyTouches++;
        game.rallyHighlight += 5;
        if (game.mode === 'cpu' && e.side === 0) game.spikes++;
        audio.play('spike');
        game.shake = 7;
        if (!reducedMotion) {
            game.freeze = 4;
            game.flash = 0.22;
        }
        burst(e.x, e.y, 14, '#ffe27a', 4);
        if (mine) buzz(30, e.side);
        break;
    case 'jump':
        audio.play('jump');
        break;
    case 'dive':
        audio.play('dive');
        burst(e.x, GROUND - 4, 12, '#ffffff', 3);
        if (mine) buzz(18, e.side);
        break;
    case 'land':
        burst(e.x, GROUND - 2, 5, '#ffffff', 1.6);
        break;
    case 'net':
        audio.play('net');
        break;
    case 'wall':
        audio.play('wall');
        break;
    case 'clash':
        game.rallyHighlight += 4;
        audio.play('spike');
        game.shake = 5;
        game.flash = reducedMotion ? 0 : 0.14;
        burst(e.x, e.y, 12, '#ffffff', 3.5);
        game.lastEvent = 'clash';
        break;
    case 'touchFault':
        game.lastEvent = 'touchFault';
        break;
    case 'iceWind':
        game.message = t().iceWind;
        game.messageAge = 0;
        game.lastEvent = 'iceWind';
        audio.play('whistle');
        announce();
        break;
    }
}

function startNextSet() {
    game.setNumber++;
    game.scores = [0, 0];
    game.server = (game.setNumber - 1) % 2; // alternate each set's opening serve
    game.setWinner = -1;
    game.setTrail = 0;
    game.setDeuce = false;
    game.poses = null;
    game.trail = [];
    resetForRally(game.server);
    readyPhase(90);
}

function onPoint(scorer, reason = 'ground') {
    const b = game.world.ball;
    audio.play(reason === 'touchFault' ? 'whistle' : 'ground');
    burst(b.x, reason === 'touchFault' ? b.y : GROUND - 4, 18, reason === 'touchFault' ? '#ff8b80' : '#ffffff', 4);
    game.shake = 4;
    game.trail = [];
    game.scores[scorer]++;
    if (game.survival) game.survival.lives = SURVIVAL_LIVES - game.scores[1];
    if (game.mode === 'cpu') game.setTrail = Math.max(game.setTrail, game.scores[1] - game.scores[0]);
    game.server = scorer;
    game.pointReason = reason;
    game.lastEvent = reason === 'touchFault' ? 'touchFault' : 'point';
    game.longestRally = Math.max(game.longestRally, game.rallyTouches);
    countPoint(game.matchStats, scorer, reason);
    rememberHighlight(scorer, reason);
    game.rallyTouches = 0;

    if (wonSet(scorer)) {
        game.setHistory.push([...game.scores]);
        game.sets[scorer]++;
        if (game.mode === 'cpu' && scorer === 0) {
            if (game.setTrail >= COMEBACK_POINTS) game.feats.comeback = true;
            if (game.setDeuce) game.feats.deuceSet = true;
        }
        game.poses = scorer === 0 ? ['win', 'lose'] : ['lose', 'win'];
        if (game.format === 'single' || game.sets[scorer] >= 2) game.winner = scorer;
        else game.setWinner = scorer;
    }

    if (game.winner >= 0) {
        audio.play('win');
        buzz(game.mode === 'cpu' && scorer === 1 ? [80] : [60, 40, 90]);
        setPhase('point', 110, game.mode === 'cpu' ? (scorer === 0 ? t().youWin : t().youLose) : t().wins(labels()[scorer]));
    } else if (game.setWinner >= 0) {
        audio.play('win');
        buzz([50, 30, 60]);
        setPhase('point', 125, t().setWins(game.setNumber, labels()[scorer]));
    } else {
        game.whistle = 15;
        buzz(40);
        const pointMessage = reason === 'touchFault' ? t().touchFault(labels()[1 - scorer])
            : game.survival && scorer === 0 ? t().survivalLevelUp(survivalLevel()) : t().point(labels()[scorer]);
        setPhase('point', 90, pointMessage);
    }
    announce();
}

function finishMatch() {
    const res = recordMatch(stats, {
        mode: game.daily ? 'daily' : game.survival ? 'survival' : game.mode, // not in level records
        level: matchLevel(),
        rules: matchRules(),
        format: game.format,
        won: game.winner === 0,
        longestRally: game.longestRally,
        spikes: game.spikes,
    });
    stats = res.stats;
    stats = recordPerfectHits(stats, game.perfectHits);
    stats = recordHistory(stats, {
        date: dayId(),
        mode: game.survival ? 'survival' : game.daily ? 'daily' : game.tour ? 'tour' : game.mode,
        level: game.mode === 'cpu' && !game.survival ? matchLevel() : null,
        lv: game.survival ? survivalLevel() : null,
        rules: matchRules(),
        format: game.format,
        won: game.winner === 0, // in 2P: player 1 won
        score: [...game.scores],
        sets: [...game.sets],
    });
    game.result = Object.freeze({
        mode: game.mode,
        winner: game.winner,
        format: game.format,
        rules: matchRules(),
        scores: [...game.scores],
        daily: game.daily ? { number: game.daily.number, deficit: game.daily.start[1] - game.daily.start[0] } : null,
        survival: game.survival ? { points: game.scores[0], level: survivalLevel() } : null,
        sets: [...game.sets],
        setHistory: game.setHistory.map(x => [...x]),
        level: matchLevel(),
        tour: game.tour ? { ...game.tour } : null,
        longestRally: game.longestRally,
        perfectHits: game.perfectHits,
    });
    const notes = [];
    if (game.tour) notes.push(advanceTour(game.winner === 0));
    if (game.survival) {
        const run = recordSurvival(stats, game.scores[0]);
        stats = run.stats;
        if (run.improved) notes.push(t().survivalBestNote(stats.survivalBest));
    }
    if (game.daily) {
        const won = game.winner === 0;
        const daily = recordDaily(stats, game.daily.id, won);
        stats = daily.stats;
        notes.push(!won ? t().dailyLost : daily.firstWin ? t().dailyWon(currentDailyStreak(stats, game.daily.id)) : t().dailyAgain);
    }
    if (res.newBest.includes('rally')) notes.push(t().newRecordRally(stats.longestRally));
    if (res.newBest.includes('streak')) notes.push(t().newRecordStreak(stats.bestStreak));
    notes.push(...unlockEarned({
        mode: game.mode,
        won: game.winner === 0,
        format: game.format,
        sets: [...game.sets],
        comeback: game.feats.comeback,
        deuceSet: game.feats.deuceSet,
    }));
    $('#over-record').textContent = notes.join('\n');
    renderRecords();
    applyTourButton();
    applyDailyButton();
}

/** Save tour progress after a tour match; returns the note for the result screen. */
function advanceTour(won) {
    const tour = game.tour;
    let note;
    if (won && tour.stage === TOUR.length - 1) {
        stats = recordTourComplete(stats);
        tour.done = true;
        settings.tourStage = 0;
        note = t().tourComplete;
    } else if (won) {
        settings.tourStage = tour.stage + 1;
        note = t().tourCleared(tour.stage + 1);
    } else {
        note = t().tourRetry;
    }
    save();
    return note;
}

/** Unlock what the records and `match` now earn; returns result-screen notes. */
function unlockEarned(match = null) {
    const ids = newlyEarned(stats, match);
    if (!ids.length) return [];
    stats = unlockAchievements(stats, ids);
    const text = t().achUnlocked(ids.map(id => t().ach[id][0]).join(', '));
    toast(text);
    audio.play('achievement');
    buzz([30, 40, 30]);
    const hats = hatsFor(ids);
    if (hats.length) applyHatSelect();
    return hats.length ? [text, t().newHat(hats.map(h => t().hats[h]).join(', '))] : [text];
}

function rematchLabel() {
    const s = t();
    const tour = game.tour;
    if (game.mode === 'tutorial') return s.vsCpu;
    if (game.daily) return game.winner === 0 ? s.rematch : s.tryAgain;
    if (game.survival) return s.tryAgain;
    if (!tour) return s.rematch;
    if (tour.done) return s.tourAgain;
    return game.winner === 0 ? s.tourNext(s[TOUR[tour.stage + 1]]) : s.tryAgain;
}

function applyDailyButton() {
    const s = t();
    const done = stats.daily.lastWin === dayId();
    const btn = $('#daily-btn');
    btn.textContent = done ? s.dailyDone : s.daily;
    if (done) btn.setAttribute('aria-label', s.dailyDoneLabel);
    else btn.removeAttribute('aria-label');
}

function renderMatchStats() {
    const s = t();
    const box = $('#match-stats');
    box.hidden = !scoredMode();
    if (box.hidden) return;
    box.open = !matchMedia('(max-height: 620px)').matches;
    const names = labels();
    $('#stat-h0').textContent = names[0];
    $('#stat-h1').textContent = names[1];
    $('#stat-body').replaceChildren(...MATCH_STAT_ROWS.map(key => {
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.scope = 'row';
        th.textContent = s[`stat${key[0].toUpperCase()}${key.slice(1)}`];
        tr.append(th, ...game.matchStats.sides.map(side => {
            const td = document.createElement('td');
            td.textContent = String(side[key]);
            return td;
        }));
        return tr;
    }));
}

function applyTourButton() {
    const s = t();
    $('#tour-btn').textContent = settings.tourStage > 0 ? s.tourProgress(settings.tourStage + 1) : s.tour;
}

function finishPractice() {
    const { drill } = game.practice;
    const res = recordPractice(stats, game.practice.hits, drill);
    stats = res.stats;
    game.result = Object.freeze({ mode: 'practice', drill, hits: game.practice.hits, attempts: game.practice.total });
    stats = recordHistory(stats, { date: dayId(), mode: drill === 'spike' ? 'spike' : 'practice', score: [game.practice.hits, game.practice.total] });
    const notes = !res.improved ? [] : drill === 'spike' ? [t().newSpikeBest(stats.spikePracticeBest)] : [t().newPracticeBest(stats.practiceBest)];
    notes.push(...unlockEarned({ mode: 'practice' }));
    $('#over-record').textContent = notes.join('\n');
    renderRecords();
}

// ------------------------------------------------------------------ feedback
/**
 * Phone vibration (player 1 only: the touch controls are player 1's) and
 * controller rumble for `side`'s pad (every pad when they all play player 1).
 */
function buzz(pattern, side = 0) {
    if (!settings.vibration) return;
    if (side === 0 && isTouch() && navigator.vibrate) navigator.vibrate(pattern);
    if (input.padCount === 0) return;
    const steps = [].concat(pattern);
    const on = steps.filter((_, i) => i % 2 === 0);
    const ms = on.reduce((a, b) => a + b, 0) + steps.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
    input.rumble(game.mode === '2p' ? side : null, ms, Math.min(1, 0.35 + Math.max(...on) / 100));
}

function burst(x, y, n, color, speed) {
    if (reducedMotion) n = Math.ceil(n / 3);
    for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const s = speed * (0.4 + Math.random() * 0.8);
        game.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 1.5, life: 30, max: 30, size: 2 + Math.random() * 2.5, color });
    }
    if (game.particles.length > 220) game.particles.splice(0, game.particles.length - 220);
}

function updateParticles() {
    for (const q of game.particles) {
        q.vy += 0.15;
        q.x += q.vx;
        q.y = Math.min(GROUND, q.y + q.vy);
        q.life--;
    }
    game.particles = game.particles.filter(q => q.life > 0);
}

// ------------------------------------------------------------------ loop
let last = performance.now();
let acc = 0;
function frame(now) {
    // Slow speed: the same 60 physics steps per game second, spread over more real time.
    const stepMs = 1000 / (60 * (SPEED[settings.speed] || 1));
    acc += Math.min(250, now - last);
    last = now;
    let n = 0;
    while (acc >= stepMs && n < 5) {
        if (game.phase !== 'paused') step();
        acc -= stepMs;
        n++;
    }
    // A suspended/backgrounded tab must not replay seconds of stale simulation.
    if (n === 5) acc = Math.min(acc, stepMs);
    if (input.startPressed()) {
        if (game.phase === 'replay') endReplay();
        else if (game.phase === 'paused') resume();
        else pause();
    }
    const inMatch = game.mode !== 'demo';
    const replayFrame = game.replayState?.frames[Math.min(game.replayState.index, game.replayState.frames.length - 1)];
    const viewWorld = replayFrame?.world || game.world;
    const b = viewWorld.ball;
    const displayScores = replayFrame?.scores || (game.mode === 'practice' && game.practice ? [game.practice.hits, game.practice.attempts] : game.scores);
    const displaySets = replayFrame?.sets || game.sets;
    const showRally = game.phase === 'play' && (game.mode === 'cpu' || game.mode === '2p') && game.rallyTouches >= RALLY_SHOWN;
    const lessonDef = game.mode === 'tutorial' && game.lesson ? LESSONS[game.lesson.index] : null;
    const lessonBall = lessonDef?.kind === 'ball' && game.phase === 'lesson';
    let guide = null;
    if ((lessonBall || (settings.guide && inMatch && game.phase === 'play')) && (b.vx || b.vy)) {
        const land = predictLanding(b);
        if (land) guide = land;
    }
    renderer.draw({
        world: viewWorld,
        t: game.tick,
        particles: game.particles,
        trail: game.trail,
        shake: game.shake,
        flash: game.flash,
        squash: game.phase === 'point' && game.messageAge < 14 ? 1 - game.messageAge / 14 : 0,
        guide,
        reducedMotion,
        scores: inMatch && !lessonDef ? displayScores : null,
        sets: game.format === 'bo3' ? displaySets : null,
        setNumber: replayFrame?.setNumber ?? game.setNumber,
        labels: labels(),
        server: inMatch && game.phase !== 'over' ? (replayFrame?.server ?? game.server) : -1,
        phase: lessonDef?.kind === 'serve' && game.phase === 'lesson' ? 'serve' : game.phase,
        maxTouches: maxTouches(),
        target: game.mode === 'practice' ? game.target : lessonDef && game.phase !== 'lessonResult' ? lessonTarget(game.lesson) : null,
        hideBall: !!lessonDef && (lessonDef.kind === 'move' || lessonDef.kind === 'jump'),
        banner: lessonDef && game.phase === 'lesson' ? { title: t().lessonStep(game.lesson.index + 1, LESSONS.length, t().lessons[lessonDef.id]), text: lessonInstruction() } : null,
        message: game.phase === 'paused' || game.phase === 'replay' ? null : game.message,
        hint: game.phase === 'ready' || game.phase === 'lessonIntro' || game.phase === 'lessonResult' ? game.hint : null,
        messageAge: game.messageAge,
        rallyLabel: showRally ? t().rally(game.rallyTouches) : null,
        rallyRecord: showRally && stats.longestRally >= RALLY_SHOWN && game.rallyTouches > stats.longestRally,
        poses: replayFrame ? null : game.poses, // the rally, not the final celebration
        hats: [settings.hat, null],
        lives: game.survival ? { left: SURVIVAL_LIVES - displayScores[1], max: SURVIVAL_LIVES } : null,
    });
    requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ phones: landscape
/**
 * On phones, a match goes full screen and locks to landscape where the browser
 * allows it (Android). Where it does not (iPhone, or a declined request), a
 * portrait screen shows the game rotated a quarter turn: CSS, .is-rotated.
 */
async function enterLandscape() {
    const el = document.documentElement;
    try {
        if (!document.fullscreenElement && el.requestFullscreen && document.fullscreenEnabled) await el.requestFullscreen({ navigationUI: 'hide' });
        await screen.orientation?.lock?.('landscape');
    } catch { /* not supported or not allowed: the CSS rotation covers it */ }
    updateRotation();
}

async function leaveLandscape() {
    document.documentElement.classList.remove('is-rotated');
    try { screen.orientation?.unlock?.(); } catch { /* unsupported */ }
    try { if (isTouch() && document.fullscreenElement) await document.exitFullscreen(); } catch { /* unsupported */ }
    renderer.resize();
}

function updateRotation() {
    const activeMatch = game.mode !== 'demo';
    document.documentElement.classList.toggle('is-rotated', activeMatch && isTouch() && portrait.matches);
    renderer.resize();
}

async function toggleFullscreen() {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else if (isTouch()) await enterLandscape();
        else await document.documentElement.requestFullscreen();
    } catch { /* ignored */ }
    updateRotation();
}

// ------------------------------------------------------------------ UI
let activeDialog = null;
let returnFocus = null;
let installEvent = null;
let updateWorker = null;
let reloadForUpdate = false;

const dialogNames = new Set(['pause', 'over', 'install-help']);
const focusable = root => [...root.querySelectorAll('button:not([hidden]):not([disabled]), summary, [href], [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.closest('[hidden]'));

function setGameplayInert(on) {
    [canvas, $('#pause-btn'), $('.hud-right'), $('#touch'), $('#lesson-skip')].forEach(el => { if (el) el.inert = on; });
}

function showOverlay(name) {
    if (dialogNames.has(name) && !activeDialog) returnFocus = document.activeElement;
    activeDialog = dialogNames.has(name) ? $(`#${name}`) : null;
    if (!activeDialog && name === 'menu') returnFocus = null;
    $$('.overlay').forEach(o => { o.hidden = o.id !== name; });
    setGameplayInert(!!activeDialog);
    document.body.classList.toggle('is-playing', !name || name === 'pause');
    if (name === 'over') {
        const w = game.winner;
        $('#over-title').textContent = game.mode === 'tutorial' ? t().tutorialComplete
            : game.survival ? t().survivalOver
                : game.mode === 'practice' ? t().practiceComplete
            : game.mode === 'cpu' ? (w === 0 ? t().youWin : t().youLose)
                : t().wins(labels()[w]);
        $('#over-score').textContent = game.mode === 'tutorial' ? `${game.tutorial.passed.length} / ${LESSONS.length}`
            : game.survival ? t().survivalScore(game.scores[0])
                : game.mode === 'practice' ? `${game.practice.hits} / ${game.practice.total}`
            : game.format === 'bo3' ? `${game.sets[0]} : ${game.sets[1]}` : `${game.scores[0]} : ${game.scores[1]}`;
        $('#over-detail').textContent = game.format === 'bo3' ? game.setHistory.map((x, i) => `${i + 1}: ${x[0]}–${x[1]}`).join(' · ')
            : game.daily ? t().dailyTitle(game.daily.number)
                : game.survival ? t().survivalReached(survivalLevel()) : '';
        renderMatchStats();
        $('#replay').hidden = !game.highlight?.frames.length;
        $('#share').hidden = !game.result;
        $('#save-card').hidden = !game.result;
        prepareCard();
        $('#rematch').textContent = rematchLabel();
    }
    // Focus after layout. The dialog may already be closed by then (a quick
    // click on Play again), so check it is still the open one.
    const dialog = activeDialog;
    if (dialog) requestAnimationFrame(() => { if (activeDialog === dialog) focusable(dialog)[0]?.focus(); });
}

function pause() {
    if (game.phase === 'paused' || game.phase === 'replay' || game.mode === 'demo' || game.phase === 'over') return;
    game.resumePhase = game.phase;
    game.pausedEvent = game.lastEvent;
    game.phase = 'paused';
    game.lastEvent = 'paused';
    input.reset();
    $('#pause-skip').hidden = game.mode !== 'tutorial';
    showOverlay('pause');
    announce();
}

function resume() {
    if (game.phase !== 'paused') return;
    game.phase = game.resumePhase;
    game.lastEvent = game.pausedEvent || (game.phase === 'serve' ? 'serve' : 'point');
    game.pausedEvent = null;
    showOverlay(null);
    input.reset();
    (returnFocus?.isConnected ? returnFocus : $('#pause-btn')).focus?.();
    returnFocus = null;
    announce();
}

function toMenu() {
    startDemo();
    game.whistle = 0;
    $('#lesson-skip').hidden = true;
    document.body.classList.remove('is-replay');
    $('#replay-skip').hidden = true;
    $('#replay-badge').hidden = true;
    showOverlay('menu');
    document.body.classList.remove('is-playing');
    input.reset();
    leaveLandscape();
    $('#menu [data-mode="cpu"]').focus();
}

function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('is-on');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('is-on'), 2600);
}

function announce() {
    const s = t();
    const score = game.mode === 'practice' && game.practice
        ? `${game.practice.hits} / ${game.practice.total}`
        : s.score(game.scores[0], game.scores[1]);
    const phase = s[`phase${game.phase[0].toUpperCase()}${game.phase.slice(1)}`] || game.phase;
    const server = game.mode === 'demo' || game.phase === 'menu' ? s.notSelected : labels()[game.server];
    const event = s[`event${game.lastEvent[0].toUpperCase()}${game.lastEvent.slice(1)}`] || game.lastEvent;
    $('#game-status-score').textContent = score;
    $('#game-status-sets').textContent = game.format === 'bo3' ? s.setScore(game.sets[0], game.sets[1]) : s.notSelected;
    $('#game-status-phase').textContent = phase;
    $('#game-status-server').textContent = server;
    $('#game-status-last-event').textContent = event;
    if (game.mode === 'demo') $('#status').textContent = '';
    else $('#status').textContent = [score, game.message || '', game.hint ? (Array.isArray(game.hint) ? game.hint.join('. ') : game.hint) : ''].filter(Boolean).join('. ');
}

function renderRecords() {
    const s = t();
    const rows = LEVELS.map(l => {
        const tr = document.createElement('tr');
        const a = stats.cpu[l];
        const c = stats.competitive[l];
        const ba = stats.bo3.arcade[l];
        const bc = stats.bo3.competitive[l];
        for (const v of [s[l], `${a.w}–${a.l}`, `${c.w}–${c.l}`, `${ba.w}–${ba.l} / ${bc.w}–${bc.l}`]) {
            const td = document.createElement(v === s[l] ? 'th' : 'td');
            td.textContent = String(v);
            tr.append(td);
        }
        return tr;
    });
    $('#rec-body').replaceChildren(...rows);
    renderAchievements();
    renderRecent();
    $('#rec-extra').replaceChildren(...[
        s.recStreak(stats.bestStreak),
        s.recRally(stats.longestRally),
        s.recSpikes(stats.spikes),
        s.recPractice(stats.practiceBest),
        s.recSpikePractice(stats.spikePracticeBest),
        s.recPerfect(stats.perfectHits),
        s.recTours(stats.toursCompleted),
        s.recDaily(stats.daily.wins, currentDailyStreak(stats, dayId()), stats.daily.bestStreak),
        s.recSurvival(stats.survivalBest),
    ].map(text => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
    }));
}

/** The menu mode that starts a match like the current one. */
const currentModeKey = () => (game.practice?.drill === 'spike' ? 'spike' : game.tour ? 'tour' : game.daily ? 'daily' : game.survival ? 'survival' : game.mode);

function renderRecent() {
    const s = t();
    const items = stats.history.slice(0, 10).map(h => {
        const li = document.createElement('li');
        const mode = s.histModes[h.mode] + (h.level ? ` ${s[h.level]}` : '');
        li.append(`${h.date.slice(5).replace('-', '/')} · ${mode} · `);
        const res = document.createElement('span');
        const score = h.format === 'bo3' && h.sets ? `${h.sets[0]}–${h.sets[1]}` : `${h.score[0]}–${h.score[1]}`;
        if (h.mode === 'practice' || h.mode === 'spike') res.textContent = s.histPractice(h.score[0]);
        else if (h.mode === 'survival') res.textContent = s.histSurvival(h.score[0], h.lv);
        else if (h.mode === '2p') res.textContent = `${h.won ? s.histP1 : s.histP2} ${score}`;
        else {
            res.className = h.won ? 'won' : 'lost';
            res.textContent = `${h.won ? s.histResult.won : s.histResult.lost} ${score}`;
        }
        li.append(res);
        return li;
    });
    if (!items.length) {
        const li = document.createElement('li');
        li.className = 'is-empty';
        li.textContent = s.recentEmpty;
        items.push(li);
    }
    $('#recent').replaceChildren(...items);
}

// ------------------------------------------------------------------ keyboard keys
let keyLayout = null; // navigator.keyboard layout map, where the browser has one
let capture = null;   // { player, action } while waiting for a new key
let swallowKeyUp = null;
const keyLabels = () => bindingLabels(settings.keys, keyLayout);
/** Help text with {left1}-style placeholders filled from the current keys. */
const keyText = text => fillKeys(text, keyLabels());

function renderKeymap() {
    const s = t();
    const labels = keyLabels();
    const names = [s.p1, s.p2];
    $('#keymap-body').replaceChildren(...ACTIONS.map(action => {
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.scope = 'row';
        th.textContent = s.actions[action];
        tr.append(th, ...[0, 1].map(player => {
            const td = document.createElement('td');
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'keycap';
            b.dataset.player = String(player);
            b.dataset.action = action;
            const waiting = capture?.player === player && capture.action === action;
            b.classList.toggle('is-capturing', waiting);
            b.textContent = waiting ? s.pressKey : labels[player][action];
            b.setAttribute('aria-label', waiting ? s.keyCaptureLabel(names[player], s.actions[action]) : s.keyButtonLabel(names[player], s.actions[action], labels[player][action]));
            td.append(b);
            return td;
        }));
        return tr;
    }));
}

const keycap = (player, action) => $(`#keymap-body .keycap[data-player="${player}"][data-action="${action}"]`);

function startCapture(player, action) {
    capture = { player, action };
    renderKeymap();
    keycap(player, action)?.focus();
    $('#status').textContent = t().keyCaptureLabel([t().p1, t().p2][player], t().actions[action]);
}

function endCapture(focus = true) {
    const was = capture;
    capture = null;
    renderKeymap();
    if (was && focus) keycap(was.player, was.action)?.focus();
}

function bindKeymap() {
    $('#keymap-body').addEventListener('click', e => {
        const b = e.target.closest('.keycap');
        if (b) startCapture(Number(b.dataset.player), b.dataset.action);
    });
    // Capture phase on window: runs before the game, pause and input handlers.
    addEventListener('keydown', e => {
        if (!capture) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.code === 'Escape') {
            endCapture();
            return;
        }
        if (e.repeat) return;
        const s = t();
        const { player, action } = capture;
        const next = bindKey(settings.keys, player, action, e.code);
        if (!next) {
            toast(s.keyReserved(keyLabel(e.code, keyLayout)));
            return; // still waiting
        }
        const old = settings.keys[player][action];
        let moved = null;
        for (let p = 0; p < 2; p++) for (const a of ACTIONS) if ((p !== player || a !== action) && settings.keys[p][a] !== next[p][a]) moved = [p, a];
        settings.keys = next;
        save();
        input.setBindings(next);
        swallowKeyUp = e.code; // its keyup must not click the focused button
        endCapture();
        applyText();
        keycap(player, action)?.focus();
        const names = [s.p1, s.p2];
        const label = keyLabel(next[player][action], keyLayout);
        toast(moved
            ? s.keySwapped(label, names[moved[0]], s.actions[moved[1]], keyLabel(old, keyLayout))
            : s.keySet(names[player], s.actions[action], label));
    }, true);
    addEventListener('keyup', e => {
        if (e.code !== swallowKeyUp) return;
        swallowKeyUp = null;
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);
    addEventListener('pointerdown', e => {
        if (capture && !e.target.closest?.('.keycap')) endCapture(false);
    }, true);
    addEventListener('blur', () => { if (capture) endCapture(false); });
    $('#keymap').addEventListener('toggle', () => { if (!$('#keymap').open && capture) endCapture(false); });
    $('#keys-reset').addEventListener('click', () => {
        settings.keys = normalizeBindings(null);
        save();
        input.setBindings(settings.keys);
        applyText();
        toast(t().keysResetDone);
    });
    // Label keys as printed on this keyboard (Chromium: AZERTY shows Q for the A position).
    const kb = navigator.keyboard;
    const loadLayout = () => kb?.getLayoutMap?.().then(m => { keyLayout = m; applyText(); }).catch(() => {});
    loadLayout();
    kb?.addEventListener?.('layoutchange', loadLayout);
}

function renderAchievements() {
    const s = t();
    const done = ACHIEVEMENTS.filter(a => stats.achievements[a.id]).length;
    $('#ach-summary').textContent = s.achCount(done, ACHIEVEMENTS.length);
    $('#ach-list').replaceChildren(...ACHIEVEMENTS.map(a => {
        const p = achievementProgress(stats, a);
        const [name, desc] = s.ach[a.id];
        const li = document.createElement('li');
        if (p.done) li.className = 'is-done';
        const mark = document.createElement('span');
        mark.className = 'ach-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = p.done ? '✓' : '';
        const text = document.createElement('span');
        const title = document.createElement('b');
        title.textContent = name;
        const small = document.createElement('small');
        const hat = hatOf(a.id);
        small.textContent = hat ? `${desc} · ${s.achReward(s.hats[hat])}` : desc;
        text.append(title, small);
        const state = document.createElement('span');
        state.className = 'ach-state';
        if (p.done) state.textContent = s.achDone;
        else if (p.goal > 1) {
            const hidden = document.createElement('span');
            hidden.className = 'sr-only';
            hidden.textContent = `${s.achLocked}, `;
            state.append(hidden, `${p.value}/${p.goal}`);
        } else state.textContent = s.achLocked;
        li.append(mark, text, state);
        return li;
    }));
}

const toggleLabel = (name, on) => `${t()[name]}: ${on ? t().on : t().off}`;

function applyText() {
    const s = t();
    document.documentElement.lang = lang;
    document.title = lang === 'ko' ? '펭귄 발리 · Penguin Volley' : 'Penguin Volley';
    $$('[data-i18n]').forEach(el => { el.textContent = s[el.dataset.i18n]; });
    $$('[data-i18n-label]').forEach(el => { el.setAttribute('aria-label', s[el.dataset.i18nLabel]); el.title = s[el.dataset.i18nLabel]; });
    canvas.setAttribute('aria-label', s.courtLabel);
    $('#lang').textContent = s.langSwitch;
    $('#lang').title = s.langTitle;
    $('#lang').setAttribute('aria-label', s.langTitle);
    for (const [id, key, on] of [['#sound', 'sound', audio.enabled], ['#guide', 'guide', settings.guide], ['#vibration', 'vibration', settings.vibration], ['#replay-toggle', 'replayToggle', settings.replay], ['#pause-sound', 'sound', audio.enabled], ['#pause-guide', 'guide', settings.guide], ['#music', 'music', settings.music], ['#pause-music', 'music', settings.music]]) {
        $(id).textContent = toggleLabel(key, on);
        $(id).setAttribute('aria-pressed', String(on));
    }
    $('#howto-list').replaceChildren(...s.howToBody.map(([k, v]) => {
        const li = document.createElement('li');
        const b = document.createElement('b');
        b.textContent = k;
        li.append(b, ' ', keyText(v));
        return li;
    }));
    $$('[data-level]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.level === settings.level)));
    $$('[data-points]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.points) === settings.points)));
    $$('[data-speed]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.speed === settings.speed)));
    $$('[data-rules]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.rules === settings.rules)));
    $$('[data-format]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.format === settings.format)));
    $$('[data-theme]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.theme === settings.theme)));
    $$('[data-hand]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.hand === settings.touchHand)));
    $('#touch').classList.toggle('is-left-handed', settings.touchHand === 'left');
    $$('[data-tsize]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tsize === settings.touchSize)));
    document.documentElement.dataset.touchSize = settings.touchSize;
    document.documentElement.dataset.arena = settings.theme;
    renderer.setTheme(settings.theme);
    renderer.setPalette(settings.palette);
    $$('[data-palette]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.palette === settings.palette)));
    for (const [id, value] of [['#volume', settings.volume], ['#music-volume', settings.musicVolume]]) {
        $(id).value = String(value);
        $(id).setAttribute('aria-valuetext', `${value}%`);
    }
    const colors = { ice: '#2f86c8', sunset: '#a84f62', night: '#101b42' };
    document.querySelector('meta[name="theme-color"]').content = colors[settings.theme];
    $('#rules-help').textContent = settings.rules === 'competitive' ? s.rulesCompetitiveHelp : s.rulesArcadeHelp;
    applyTourButton();
    applyDailyButton();
    $('#rematch').textContent = rematchLabel();
    const fs = !!document.fullscreenElement;
    $$('[data-action="fullscreen"]').forEach(b => {
        b.setAttribute('aria-label', fs ? s.exitFullscreen : s.fullscreen);
        b.title = fs ? s.exitFullscreen : s.fullscreen;
        if (b.dataset.text !== undefined) b.textContent = fs ? s.exitFullscreen : s.fullscreen;
    });
    $('#vibration').hidden = !(isTouch() || input.padCount > 0);
    $$('.touch-pref').forEach(el => { el.hidden = !isTouch(); });
    $('#keymap').hidden = isTouch();
    renderKeymap();
    applyHatSelect();
    renderRecords();
    announce();
}

/** Hat options: unlocked ones by name, locked ones disabled with what unlocks them. */
function applyHatSelect() {
    const s = t();
    if (!hatUnlocked(stats, settings.hat)) {
        settings.hat = 'none'; // e.g. after resetting or importing records
        save();
    }
    $('#hat').replaceChildren(...HATS.map(h => {
        const o = document.createElement('option');
        o.value = h.id;
        const open = hatUnlocked(stats, h.id);
        o.disabled = !open;
        o.textContent = open ? s.hats[h.id] : s.hatLocked(s.hats[h.id], s.ach[h.unlock][1]);
        o.selected = h.id === settings.hat;
        return o;
    }));
}

// ------------------------------------------------------------------ records backup
function exportRecords() {
    const blob = new Blob([exportStats(stats)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `penguin-volley-records-${dayId()}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t().exported);
}

async function importRecords(file) {
    let parsed = null;
    if (file && file.size <= IMPORT_MAX_BYTES) {
        try { parsed = parseImport(await file.text()); } catch { parsed = null; }
    }
    if (!parsed) {
        toast(t().importFailed);
        return;
    }
    const groups = [parsed.cpu, parsed.competitive, parsed.bo3.arcade, parsed.bo3.competitive];
    const wins = groups.reduce((n, g) => n + LEVELS.reduce((m, l) => m + g[l].w, 0), 0);
    if (!confirm(t().importConfirm(wins, Object.keys(parsed.achievements).length))) return;
    stats = replaceStats(parsed);
    stats = unlockAchievements(stats, newlyEarned(stats));
    save();
    applyText();
    toast(t().imported);
}

function bindUI() {
    const pick = (attr, key, parse = v => v) => $$(`[data-${attr}]`).forEach(b => b.addEventListener('click', () => {
        settings[key] = parse(b.dataset[attr]);
        save();
        applyText();
        audio.play('select');
    }));
    $$('[data-mode]').forEach(b => b.addEventListener('click', () => { audio.unlock(); audio.play('select'); startMatch(b.dataset.mode); }));
    pick('level', 'level');
    pick('points', 'points', Number);
    pick('speed', 'speed');
    pick('rules', 'rules');
    pick('format', 'format');
    pick('theme', 'theme');
    pick('hand', 'touchHand');
    pick('tsize', 'touchSize');
    pick('palette', 'palette');
    const toggleMusic = () => {
        settings.music = !settings.music;
        save();
        audio.unlock();
        audio.music = settings.music;
        applyText();
    };
    $('#music').addEventListener('click', toggleMusic);
    $('#pause-music').addEventListener('click', toggleMusic);
    $('#volume').addEventListener('input', e => {
        settings.volume = percent(e.target.value, 100);
        audio.volume = settings.volume / 100;
        e.target.setAttribute('aria-valuetext', `${settings.volume}%`);
    });
    $('#music-volume').addEventListener('input', e => {
        settings.musicVolume = percent(e.target.value, 50);
        audio.musicVolume = settings.musicVolume / 100;
        e.target.setAttribute('aria-valuetext', `${settings.musicVolume}%`);
    });
    for (const id of ['#volume', '#music-volume']) {
        $(id).addEventListener('change', () => {
            save();
            audio.unlock();
            audio.play('select'); // hear the new effects volume
        });
    }
    const toggleSound = () => {
        audio.enabled = !audio.enabled;
        settings.sound = audio.enabled;
        save();
        audio.unlock();
        audio.play('select');
        applyText();
    };
    const toggleGuide = () => { settings.guide = !settings.guide; save(); applyText(); audio.play('select'); };
    $('#sound').addEventListener('click', toggleSound);
    $('#pause-sound').addEventListener('click', toggleSound);
    $('#guide').addEventListener('click', toggleGuide);
    $('#pause-guide').addEventListener('click', toggleGuide);
    $('#vibration').addEventListener('click', () => { settings.vibration = !settings.vibration; save(); applyText(); buzz(20); });
    $('#replay-toggle').addEventListener('click', () => { settings.replay = !settings.replay; save(); applyText(); audio.play('select'); });
    $('#lang').addEventListener('click', () => { lang = lang === 'ko' ? 'en' : 'ko'; settings.lang = lang; save(); applyText(); });
    $('#rec-reset').addEventListener('click', () => {
        if (confirm(t().recResetConfirm)) { stats = resetStats(); applyText(); }
    });
    $('#rec-export').addEventListener('click', exportRecords);
    $('#rec-import').addEventListener('click', () => $('#rec-import-file').click());
    $('#rec-import-file').addEventListener('change', e => {
        const file = e.target.files?.[0];
        e.target.value = ''; // the same file can be chosen again
        importRecords(file);
    });
    $('#hat').addEventListener('change', e => {
        if (!hatUnlocked(stats, e.target.value)) return;
        settings.hat = e.target.value;
        save();
        audio.play('select');
    });
    $$('[data-action="rematch"]').forEach(b => b.addEventListener('click', () => startMatch(
        game.mode === 'demo' || game.mode === 'tutorial' ? 'cpu' : currentModeKey(),
    )));
    $('#pause-restart').addEventListener('click', () => startMatch(currentModeKey()));
    bindKeymap();
    $('#lesson-skip').addEventListener('click', skipLesson);
    $('#pause-skip').addEventListener('click', skipLesson);
    $$('[data-action="menu"]').forEach(b => b.addEventListener('click', toMenu));
    $$('[data-action="resume"]').forEach(b => b.addEventListener('click', resume));
    $('#replay').addEventListener('click', startReplay);
    $('#replay-skip').addEventListener('click', endReplay);
    $('#share').addEventListener('click', shareResult);
    $('#save-card').addEventListener('click', saveCard);
    $$('[data-action="fullscreen"]').forEach(b => b.addEventListener('click', toggleFullscreen));
    if (!document.fullscreenEnabled) $$('[data-action="fullscreen"]').forEach(b => { b.hidden = true; });
    document.addEventListener('fullscreenchange', () => { applyText(); updateRotation(); });
    $('#pause-btn').addEventListener('click', () => (game.phase === 'paused' ? resume() : pause()));
    addEventListener('keydown', e => {
        if (e.key === 'Tab' && activeDialog) {
            const list = focusable(activeDialog);
            if (!list.length) return;
            const first = list[0];
            const last = list[list.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            return;
        }
        if (e.code === 'Escape' && game.phase === 'replay') {
            e.preventDefault();
            endReplay();
            return;
        }
        if (e.code === 'Escape' && activeDialog?.id === 'install-help') {
            e.preventDefault();
            closeInstallHelp();
            return;
        }
        if (e.code === 'Escape' || e.code === 'KeyP') {
            if (game.phase === 'paused') resume();
            else pause();
        }
    });
    document.addEventListener('visibilitychange', () => {
        input.reset();
        if (document.hidden) pause();
        audio.holdMusic(document.hidden);
    });
    // The first touch or key unlocks audio (browsers require a user gesture).
    addEventListener('pointerdown', () => audio.unlock(), { once: true });
    addEventListener('keydown', () => audio.unlock(), { once: true });
    input.bindTouch($('#touch'));
    const onOrientation = () => { input.reset(); updateRotation(); };
    if (portrait.addEventListener) portrait.addEventListener('change', onOrientation);
    else portrait.addListener(onOrientation);
    if (coarsePointer.addEventListener) coarsePointer.addEventListener('change', () => { input.reset(); applyText(); updateRotation(); });
    const onMotion = e => { reducedMotion = e.matches; if (reducedMotion) { game.trail = []; game.flash = 0; game.shake = 0; game.freeze = 0; } };
    if (motionPreference.addEventListener) motionPreference.addEventListener('change', onMotion);
    else motionPreference.addListener(onMotion);
    if (!isTouch()) $$('.touch-pref').forEach(el => { el.hidden = true; });

    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios && !installed) $('#install').hidden = false;
    addEventListener('beforeinstallprompt', e => {
        e.preventDefault();
        installEvent = e;
        $('#install').hidden = false;
    });
    $('#install').addEventListener('click', async () => {
        if (!installEvent) {
            showOverlay('install-help');
            return;
        }
        installEvent.prompt();
        await installEvent.userChoice.catch(() => null);
        installEvent = null;
        $('#install').hidden = true;
    });
    $('#install-help-close').addEventListener('click', closeInstallHelp);
    $('#update').addEventListener('click', () => {
        if (!updateWorker) return;
        reloadForUpdate = true;
        updateWorker.postMessage({ type: 'SKIP_WAITING' });
    });
    addEventListener('appinstalled', () => {
        installEvent = null;
        $('#install').hidden = true;
        toast(t().offline);
    });
}

function resultText() {
    const r = game.result;
    if (!r) return '';
    if (r.mode === 'practice') return r.drill === 'spike' ? t().shareSpikePractice(r.hits) : t().sharePractice(r.hits);
    if (r.survival) return t().shareSurvival(r.survival.points, r.survival.level);
    if (r.daily) return t().shareDaily(r.daily.number, r.winner === 0, `${r.scores[0]}–${r.scores[1]}`, r.daily.deficit, t()[r.level]);
    const sets = r.format === 'bo3' ? `${r.sets[0]}–${r.sets[1]}` : `${r.scores[0]}–${r.scores[1]}`;
    const detail = r.format === 'bo3' ? r.setHistory.map(x => `${x[0]}–${x[1]}`).join(', ') : '';
    if (r.mode === 'cpu') return t().shareCpu(r.winner === 0, sets, detail);
    return t().share2p(labels()[r.winner], sets, detail);
}

// ------------------------------------------------------------------ result card
function cardData() {
    const s = t();
    const r = game.result;
    const key = r.mode === 'practice' ? (r.drill === 'spike' ? 'spike' : 'practice')
        : r.survival ? 'survival' : r.daily ? 'daily' : r.tour ? 'tour' : r.mode;
    const parts = [s.histModes[key]];
    if (r.mode === 'cpu' && !r.survival && r.level) parts.push(s[r.level]);
    if (r.mode !== 'practice' && r.rules) parts.push(s[r.rules]);
    if (r.format === 'bo3') parts.push(s.bo3);
    return {
        arena: settings.theme,
        header: s.title,
        title: $('#over-title').textContent,
        score: $('#over-score').textContent,
        detail: $('#over-detail').textContent,
        mode: parts.join(' · '),
        footer: s.cardFooter(dayId()),
        winner: r.mode === 'practice' ? -1 : r.winner,
        hats: [settings.hat, null],
    };
}

/** The result card as a PNG blob, or null. */
function cardBlob() {
    if (!game.result) return Promise.resolve(null);
    const canvas = drawResultCard(document.createElement('canvas'), cardData());
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

/** Render the card when the result opens, so Share can attach it without waiting. */
let card = null;
function prepareCard() {
    card = null;
    const result = game.result;
    cardBlob().then(blob => { if (game.result === result) card = blob; }).catch(() => {});
}

async function saveCard() {
    const blob = card || await cardBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `penguin-volley-${dayId()}.png`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t().imageSaved);
}

async function shareResult() {
    const text = resultText();
    if (!text) return;
    const url = new URL('./', location.href).href;
    if (navigator.share) {
        // Share the card image too where the browser can share files. The
        // card is already rendered: awaiting here could lose the tap that
        // Safari requires for share().
        let data = { title: t().title, text, url };
        try {
            const file = card && new File([card], 'penguin-volley-result.png', { type: 'image/png' });
            if (file && navigator.canShare?.({ files: [file] })) data = { title: t().title, text: `${text} ${url}`, files: [file] };
        } catch { /* text only */ }
        try {
            await navigator.share(data);
            stats = recordShare(stats);
            toast(t().shared);
            return;
        } catch (err) {
            if (err?.name === 'AbortError') return; // the person closed the share sheet
            // Otherwise (no permission, unsupported data) fall back to copying.
        }
    }
    try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(`${text} ${url}`);
        stats = recordShare(stats);
        toast(t().copied);
    } catch {
        toast(t().shareFailed);
    }
}

function closeInstallHelp() {
    const focus = returnFocus;
    showOverlay('menu');
    (focus?.isConnected ? focus : $('#install')).focus?.();
    returnFocus = null;
}

function offerUpdate(worker) {
    updateWorker = worker;
    $('#update').hidden = false;
    toast(t().updateReady);
}

function registerWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloadForUpdate) location.reload();
    });
    navigator.serviceWorker.register('./service-worker.js').then(reg => {
        if (reg.waiting) offerUpdate(reg.waiting);
        reg.addEventListener('updatefound', () => {
            const w = reg.installing;
            w?.addEventListener('statechange', () => {
                if (w.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(w);
                else if (w.state === 'activated' && !navigator.serviceWorker.controller) toast(t().offline);
            });
        });
    }).catch(() => { /* offline support is optional */ });
}

// ------------------------------------------------------------------ start
new ResizeObserver(() => renderer.resize()).observe(canvas);
updateRotation();
bindUI();
applyText();
startDemo();
showOverlay('menu');
requestAnimationFrame(frame);
registerWorker();

if (new URLSearchParams(location.search).has('debug')) {
    window.__penguinVolley = { game, startMatch, settings, renderer, audio, get stats() { return stats; } };
}
