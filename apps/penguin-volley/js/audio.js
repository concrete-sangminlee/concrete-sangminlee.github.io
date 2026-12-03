// Sound effects and background music synthesised with Web Audio: no sound
// files. Effects and music have separate volumes; the Sound setting mutes both.

// ------------------------------------------------------------------ music
// A four-bar loop (C, Am, F, G) at 112 BPM in sixteenth-note steps: bass,
// a square-wave arpeggio, a high sparkle on each bar and a soft hi-hat.
export const MUSIC_BPM = 112;
const STEP = 60 / MUSIC_BPM / 4;
export const BAR_SECONDS = STEP * 16;
const CHORDS = [
    { bass: 48, tones: [60, 64, 67, 72] }, // C
    { bass: 45, tones: [57, 60, 64, 69] }, // Am
    { bass: 41, tones: [53, 57, 60, 65] }, // F
    { bass: 43, tones: [55, 59, 62, 67] }, // G
];
const ARP = [0, 1, 2, 3, 2, 1, 0, 1];
const midi = n => 440 * 2 ** ((n - 69) / 12);

/**
 * Notes of bar `bar` (any integer; the loop repeats every four bars):
 * [{ t, dur, freq, type, gain }] with t in seconds from the bar start, and
 * hi-hats as { t, dur, gain, noise: true }.
 */
export function musicNotes(bar) {
    const chord = CHORDS[((bar % 4) + 4) % 4];
    const notes = [];
    ARP.forEach((k, i) => notes.push({ t: i * 2 * STEP, dur: STEP * 1.6, freq: midi(chord.tones[k]), type: 'square', gain: 0.045 }));
    for (const step of [0, 8, 12]) notes.push({ t: step * STEP, dur: STEP * (step === 12 ? 2 : 3.5), freq: midi(chord.bass), type: 'triangle', gain: 0.2 });
    notes.push({ t: 0, dur: STEP * 6, freq: midi(chord.tones[2] + 24), type: 'sine', gain: 0.035 });
    for (const step of [2, 6, 10, 14]) notes.push({ t: step * STEP, dur: 0.05, gain: 0.03, noise: true });
    return notes;
}

const noiseBuffers = new WeakMap();
function noiseBuffer(ctx) {
    let buf = noiseBuffers.get(ctx);
    if (!buf) {
        buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.25), ctx.sampleRate);
        const d = buf.getChannelData(0);
        let seed = 12345;
        for (let i = 0; i < d.length; i++) {
            seed = (seed * 1103515245 + 12345) >>> 0; // deterministic noise
            d[i] = (seed / 4294967296) * 2 - 1;
        }
        noiseBuffers.set(ctx, buf);
    }
    return buf;
}

/** Schedule bar `bar` on `ctx` into node `dest`, starting at time `t0`. Works with OfflineAudioContext too. */
export function scheduleBar(ctx, dest, t0, bar) {
    for (const n of musicNotes(bar)) {
        const t = t0 + n.t;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(n.gain, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + n.dur);
        g.connect(dest);
        let src;
        if (n.noise) {
            src = ctx.createBufferSource();
            src.buffer = noiseBuffer(ctx);
            const f = ctx.createBiquadFilter();
            f.type = 'highpass';
            f.frequency.value = 6000;
            src.connect(f).connect(g);
        } else {
            src = ctx.createOscillator();
            src.type = n.type;
            src.frequency.setValueAtTime(n.freq, t);
            src.connect(g);
        }
        src.start(t);
        src.stop(t + n.dur + 0.02);
    }
}

// ------------------------------------------------------------------ player
const SFX_LEVEL = 0.5;   // effects bus at 100 % (the level before volumes existed)
const MUSIC_LEVEL = 0.7; // music bus at 100 %
const LOOKAHEAD = 0.3;   // seconds of music scheduled ahead of the clock

export function createAudio() {
    let ctx = null;
    let sfx = null;
    let musicOut = null;
    let enabled = true;
    let volume = 1;
    let musicVolume = 0.5;
    let musicOn = false;
    let musicHeld = false; // paused while the page is hidden
    let session = null;    // { bus, nextTime, bar, timer } while music plays

    function ensure() {
        if (!enabled) return null;
        if (!ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return null;
            ctx = new AC();
            sfx = ctx.createGain();
            sfx.gain.value = SFX_LEVEL * volume;
            sfx.connect(ctx.destination);
            musicOut = ctx.createGain();
            musicOut.gain.value = MUSIC_LEVEL * musicVolume;
            musicOut.connect(ctx.destination);
        }
        if (ctx.state === 'suspended') ctx.resume();
        return ctx;
    }

    function tick() {
        if (!session || !ctx) return;
        // A throttled timer can fall behind: skip ahead instead of piling notes up.
        if (session.nextTime < ctx.currentTime) session.nextTime = ctx.currentTime + 0.05;
        while (session.nextTime < ctx.currentTime + LOOKAHEAD) {
            scheduleBar(ctx, session.bus, session.nextTime, session.bar++);
            session.nextTime += BAR_SECONDS;
        }
    }

    function startMusic() {
        if (session || !ctx) return;
        const bus = ctx.createGain();
        bus.gain.value = 1;
        bus.connect(musicOut);
        session = { bus, nextTime: ctx.currentTime + 0.1, bar: 0, timer: setInterval(tick, 80) };
        tick();
    }

    function stopMusic() {
        if (!session) return;
        const { bus, timer } = session;
        session = null;
        clearInterval(timer);
        // Notes already scheduled fade out with their bus.
        if (ctx) bus.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
        setTimeout(() => bus.disconnect(), 400);
    }

    function refreshMusic() {
        if (musicOn && enabled && !musicHeld && ctx && ctx.state !== 'closed') startMusic();
        else stopMusic();
    }

    function tone({ freq, to = freq, dur = 0.1, type = 'sine', gain = 0.3, delay = 0 }) {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + delay;
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq, t);
        o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
        g.gain.setValueAtTime(gain, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        o.connect(g).connect(sfx);
        o.start(t);
        o.stop(t + dur + 0.02);
    }

    function noise({ dur = 0.15, gain = 0.3, filter = 1200, delay = 0 }) {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + delay;
        const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
        const src = c.createBufferSource();
        src.buffer = buf;
        const f = c.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = filter;
        const g = c.createGain();
        g.gain.value = gain;
        src.connect(f).connect(g).connect(sfx);
        src.start(t);
    }

    const sounds = {
        hit: () => tone({ freq: 420, to: 260, dur: 0.09, type: 'triangle', gain: 0.35 }),
        spike: () => { noise({ dur: 0.12, gain: 0.35, filter: 2600 }); tone({ freq: 180, to: 70, dur: 0.16, type: 'square', gain: 0.18 }); },
        jump: () => tone({ freq: 300, to: 620, dur: 0.12, type: 'sine', gain: 0.15 }),
        dive: () => noise({ dur: 0.18, gain: 0.25, filter: 900 }),
        net: () => tone({ freq: 160, to: 120, dur: 0.08, type: 'sawtooth', gain: 0.12 }),
        wall: () => tone({ freq: 240, to: 200, dur: 0.05, type: 'triangle', gain: 0.12 }),
        ground: () => { noise({ dur: 0.25, gain: 0.4, filter: 500 }); tone({ freq: 110, to: 50, dur: 0.25, gain: 0.3 }); },
        whistle: () => { tone({ freq: 1900, to: 2100, dur: 0.18, type: 'square', gain: 0.06 }); tone({ freq: 2100, to: 1800, dur: 0.22, type: 'square', gain: 0.06, delay: 0.2 }); },
        win: () => [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f, dur: 0.18, type: 'triangle', gain: 0.22, delay: i * 0.12 })),
        // Played after the win jingle: a short rising chime.
        achievement: () => [784, 988, 1319].forEach((f, i) => tone({ freq: f, dur: 0.16, type: 'sine', gain: 0.18, delay: 0.15 + i * 0.09 })),
        select: () => tone({ freq: 660, to: 880, dur: 0.06, type: 'triangle', gain: 0.15 }),
    };

    const clamp01 = v => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1);

    return {
        play(name) { if (enabled && volume > 0 && sounds[name]) sounds[name](); },
        unlock() { ensure(); refreshMusic(); },
        get enabled() { return enabled; },
        set enabled(v) {
            enabled = !!v;
            if (!enabled && ctx) ctx.suspend();
            if (enabled && ctx) ctx.resume();
            refreshMusic();
        },
        get volume() { return volume; },
        set volume(v) {
            volume = clamp01(v);
            if (sfx) sfx.gain.setTargetAtTime(SFX_LEVEL * volume, ctx.currentTime, 0.02);
        },
        get musicVolume() { return musicVolume; },
        set musicVolume(v) {
            musicVolume = clamp01(v);
            if (musicOut) musicOut.gain.setTargetAtTime(MUSIC_LEVEL * musicVolume, ctx.currentTime, 0.02);
        },
        get music() { return musicOn; },
        set music(v) { musicOn = !!v; refreshMusic(); },
        /** Hold the music while the page is hidden (timers are throttled there). */
        holdMusic(on) { musicHeld = !!on; refreshMusic(); },
        get musicPlaying() { return !!session; },
    };
}
