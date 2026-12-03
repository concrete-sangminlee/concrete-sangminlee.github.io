// Canvas drawing: an icy beach, two penguins, a ball, particles and the score.
// Everything is drawn with paths; there are no image files.
import { W, H, GROUND, NET, BALL_R } from './physics.js';

// Player colours: scarves, scores and pips. 'cb' is safe for the common
// colour-vision deficiencies (Okabe-Ito blue and orange).
export const PALETTES = { standard: ['#2f7de1', '#e2483d'], cb: ['#0072b2', '#e69f00'] };
let SCARF = PALETTES.standard;
const FONT = 'system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", Roboto, sans-serif';
const ARENAS = new Set(['ice', 'sunset', 'night']);
// Score labels and empty pips: dark on the day skies, light on the night sky.
const INK = {
    day: { label: '#35506a', empty: 'rgba(53,80,106,0.25)' },
    night: { label: '#eaf4ff', empty: 'rgba(234,244,255,0.32)' },
};

export function createRenderer(canvas) {
    const ctx = canvas.getContext('2d');
    let scale = 1;
    let bg = null;
    let arena = 'ice';

    function resize() {
        // Layout width, not the on-screen box: the game may be rotated 90° on phones.
        const cssWidth = canvas.clientWidth || canvas.getBoundingClientRect().width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const w = Math.max(320, Math.round(cssWidth * dpr));
        canvas.width = w;
        canvas.height = Math.round(w * H / W);
        scale = canvas.width / W;
        bg = drawBackground(canvas.width, canvas.height, scale, arena);
    }

    function setTheme(next) {
        const value = ARENAS.has(next) ? next : 'ice';
        if (value === arena && bg) return;
        arena = value;
        bg = drawBackground(canvas.width, canvas.height, scale, arena);
    }

    function draw(s) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (bg) ctx.drawImage(bg, 0, 0);
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        if (s.shake > 0 && !s.reducedMotion) ctx.translate((Math.random() - 0.5) * s.shake, (Math.random() - 0.5) * s.shake);
        const animT = s.reducedMotion ? 0 : s.t;
        drawClouds(ctx, animT);
        if (s.target) drawTarget(ctx, s.target, animT);
        if (s.guide) drawGuide(ctx, s.guide, animT);
        if (s.phase === 'serve') drawServeAim(ctx, s.world.ball, s.server, animT);
        drawNet(ctx);
        const b = s.world.ball;
        if (!s.hideBall) drawShadow(ctx, b.x, b.y);
        s.world.players.forEach(p => drawShadow(ctx, p.x, p.y - 40, 34));
        s.world.players.forEach(p => drawPenguin(ctx, p, animT, s.poses?.[p.side], s.hats?.[p.side]));
        drawParticles(ctx, s.particles);
        if (s.trail?.length) drawTrail(ctx, s.trail);
        if (!s.hideBall) drawBall(ctx, b, s.squash);
        if (s.scores) {
            const ink = arena === 'night' ? INK.night : INK.day;
            drawScore(ctx, s, ink);
            if (s.maxTouches) drawTouches(ctx, s.world.ball, s.maxTouches, !!s.sets, ink);
        }
        if (s.rallyLabel) drawRally(ctx, s.rallyLabel, s.rallyRecord);
        if (s.banner) drawBanner(ctx, s.banner);
        if (s.message) drawMessage(ctx, s.message, s.messageAge, s.hint);
        if (s.flash > 0) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = `rgba(255, 255, 255, ${s.flash})`;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
    }

    function setPalette(name) {
        SCARF = PALETTES[name] || PALETTES.standard;
    }

    return { resize, draw, setTheme, setPalette };
}

function drawBackground(w, h, scale, arena = 'ice') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.scale(scale, scale);
    // sky
    let grad = g.createLinearGradient(0, 0, 0, 300);
    grad.addColorStop(0, '#8fd3ff');
    grad.addColorStop(1, '#e8f7ff');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    // sun
    g.fillStyle = 'rgba(255, 244, 196, 0.9)';
    g.beginPath();
    g.arc(660, 70, 34, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255, 244, 196, 0.25)';
    g.beginPath();
    g.arc(660, 70, 52, 0, Math.PI * 2);
    g.fill();
    // distant icebergs
    g.fillStyle = '#d7eefb';
    poly(g, [[0, 300], [60, 230], [110, 255], [170, 205], [240, 268], [300, 300]]);
    poly(g, [[470, 300], [540, 236], [580, 258], [650, 214], [720, 262], [800, 238], [800, 300]]);
    // snow caps: follow both slopes of each peak, with a soft zigzag edge
    g.fillStyle = '#f4fbff';
    poly(g, [[170, 205], [192, 225], [182, 222], [172, 230], [162, 222], [150, 222]]);
    poly(g, [[650, 214], [671, 228], [661, 226], [651, 233], [641, 226], [631, 227]]);
    // sea
    grad = g.createLinearGradient(0, 290, 0, GROUND);
    grad.addColorStop(0, '#5ab6ea');
    grad.addColorStop(1, '#2f86c8');
    g.fillStyle = grad;
    g.fillRect(0, 290, W, GROUND - 290);
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 2;
    for (const [x, y, l] of [[60, 312, 40], [250, 330, 60], [520, 318, 50], [700, 342, 40], [380, 356, 30], [120, 370, 50], [610, 376, 44]]) {
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + l, y);
        g.stroke();
    }
    // ice floor
    grad = g.createLinearGradient(0, GROUND, 0, H);
    grad.addColorStop(0, '#f4fbff');
    grad.addColorStop(1, '#cbe6f6');
    g.fillStyle = grad;
    g.fillRect(0, GROUND - 6, W, H - GROUND + 6);
    g.fillStyle = 'rgba(160, 205, 230, 0.6)';
    for (let x = 14; x < W; x += 46) g.fillRect(x, GROUND + 14 + ((x * 7) % 20), 18, 2);
    g.strokeStyle = '#ffffff';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(0, GROUND - 5);
    g.lineTo(W, GROUND - 5);
    g.stroke();
    applyArena(g, arena);
    return c;
}

function applyArena(g, arena) {
    if (arena === 'ice') return;
    g.save();
    if (arena === 'sunset') {
        const glow = g.createLinearGradient(0, 0, 0, H);
        glow.addColorStop(0, 'rgba(255, 119, 88, 0.38)');
        glow.addColorStop(0.58, 'rgba(255, 191, 105, 0.2)');
        glow.addColorStop(1, 'rgba(112, 53, 91, 0.18)');
        g.fillStyle = glow;
        g.fillRect(0, 0, W, H);
    } else if (arena === 'night') {
        // Moonlit rather than dark: the penguins' dark backs must stay visible
        // against the sky and sea, and the floor stays light.
        g.fillStyle = 'rgba(5, 18, 55, 0.5)';
        g.fillRect(0, 0, W, GROUND - 6);
        g.fillStyle = 'rgba(5, 18, 55, 0.18)';
        g.fillRect(0, GROUND - 6, W, H - GROUND + 6);
        // The sun becomes a pale moon with a crescent shadow.
        g.fillStyle = 'rgba(220, 232, 255, 0.16)';
        g.beginPath();
        g.arc(660, 70, 50, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#eef3ff';
        g.beginPath();
        g.arc(660, 70, 35, 0, Math.PI * 2); // covers the darkened sun disc (r 34)
        g.fill();
        g.save();
        g.clip(); // the moon disc just drawn
        g.fillStyle = '#6a89ab'; // the sky plus halo at this height
        g.beginPath();
        g.arc(676, 61, 30, 0, Math.PI * 2);
        g.fill();
        g.restore();
        g.fillStyle = 'rgba(255,255,220,0.9)';
        for (let i = 0; i < 34; i++) {
            const x = (i * 137 + 41) % W;
            const y = (i * 71 + 29) % 235;
            g.beginPath();
            g.arc(x, y, i % 5 === 0 ? 1.7 : 1, 0, Math.PI * 2);
            g.fill();
        }
    }
    g.restore();
}

function poly(g, pts) {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
}

function drawClouds(g, t) {
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (const [x0, y, s, v] of [[80, 70, 1, 0.12], [360, 46, 0.8, 0.08], [560, 120, 0.7, 0.1]]) {
        const x = ((x0 + t * v) % (W + 160)) - 80;
        for (const [ox, oy, rx, ry] of [[0, 0, 34, 14], [24, -8, 22, 15], [-22, 2, 20, 11]]) {
            g.beginPath();
            g.ellipse(x + ox * s, y + oy * s, rx * s, ry * s, 0, 0, Math.PI * 2);
            g.fill();
        }
    }
}

function drawNet(g) {
    const x = NET.x;
    g.fillStyle = '#9fb3c4';
    g.fillRect(x - NET.halfW, NET.top, NET.halfW * 2, GROUND - NET.top);
    g.fillStyle = '#c9d8e4';
    g.fillRect(x - NET.halfW + 2, NET.top, 3, GROUND - NET.top);
    g.fillStyle = '#e2483d';
    g.beginPath();
    g.arc(x, NET.top, NET.halfW + 1, 0, Math.PI * 2);
    g.fill();
    // flag
    g.fillStyle = '#ffcc33';
    g.beginPath();
    g.moveTo(x, NET.top - 6);
    g.lineTo(x + 22, NET.top - 14);
    g.lineTo(x, NET.top - 22);
    g.closePath();
    g.fill();
    g.fillStyle = '#7d8f9e';
    g.fillRect(x - 1, NET.top - 24, 2, 20);
}

function drawShadow(g, x, y, base = BALL_R) {
    const hgt = Math.max(0, GROUND - y);
    const k = Math.max(0.25, 1 - hgt / 420);
    g.fillStyle = `rgba(40, 90, 130, ${0.22 * k})`;
    g.beginPath();
    g.ellipse(x, GROUND + 2, base * 1.1 * k, 5 * k, 0, 0, Math.PI * 2);
    g.fill();
}

/** Practice target zone. */
function drawTarget(g, target, t) {
    const pulse = 1 + Math.sin(t * 0.18) * 0.06;
    g.save();
    g.translate(target.x, GROUND + 1);
    g.scale(pulse, pulse);
    g.fillStyle = 'rgba(255, 204, 51, 0.3)';
    g.strokeStyle = '#d89a00';
    g.lineWidth = 4;
    g.beginPath();
    g.ellipse(0, 0, target.width / 2, 13, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#d89a00';
    g.beginPath();
    g.arc(0, 0, 5, 0, Math.PI * 2);
    g.fill();
    g.restore();
}

/** Three serve choices fan out from the held ball. */
function drawServeAim(g, ball, side, t) {
    const dir = side === 0 ? 1 : -1;
    g.save();
    g.globalAlpha = 0.55 + Math.sin(t * 0.2) * 0.12;
    g.strokeStyle = SCARF[side];
    g.fillStyle = SCARF[side];
    g.lineWidth = 3;
    g.setLineDash([7, 6]);
    for (const [dx, dy] of [[125, -52], [145, -10], [105, 32]]) {
        g.beginPath();
        g.moveTo(ball.x + dir * 23, ball.y);
        g.quadraticCurveTo(ball.x + dir * dx * 0.55, ball.y + dy - 25, ball.x + dir * dx, ball.y + dy);
        g.stroke();
    }
    g.setLineDash([]);
    g.restore();
}

/** Competitive-rule touch counter under the score of the side in possession. */
function drawTouches(g, ball, max, hasSets = false, ink = INK.day) {
    if (ball.lastSide < 0 || ball.touches < 1) return;
    const x = ball.lastSide === 0 ? W * 0.25 : W * 0.75;
    g.save();
    g.translate(x - (max - 1) * 8, hasSets ? 110 : 93);
    for (let i = 0; i < max; i++) {
        g.fillStyle = i < ball.touches ? SCARF[ball.lastSide] : ink.empty;
        g.beginPath();
        g.arc(i * 16, 0, 5, 0, Math.PI * 2);
        g.fill();
    }
    g.restore();
}

/** Where the ball will land: a ring on the ice in the colour of that court's player. */
function drawGuide(g, guide, t) {
    const pulse = 1 + Math.sin(t * 0.25) * 0.08;
    g.save();
    g.translate(guide.x, GROUND + 2);
    g.scale(pulse, pulse);
    g.globalAlpha = 0.85;
    g.strokeStyle = SCARF[guide.side];
    g.lineWidth = 3;
    g.setLineDash([6, 5]);
    g.beginPath();
    g.ellipse(0, 0, 24, 7, 0, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = SCARF[guide.side];
    g.beginPath();
    g.ellipse(0, 0, 5, 2, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
}

function drawTrail(g, trail) {
    trail.forEach((p, i) => {
        const k = (i + 1) / trail.length;
        g.fillStyle = `rgba(255, 255, 255, ${0.35 * k})`;
        g.beginPath();
        g.arc(p.x, p.y, BALL_R * (0.45 + 0.5 * k), 0, Math.PI * 2);
        g.fill();
    });
}

function drawBall(g, b, squash = 0) {
    g.save();
    g.translate(b.x, b.y);
    if (squash > 0) {
        g.translate(0, BALL_R * 0.3 * squash);
        g.scale(1 + 0.3 * squash, 1 - 0.3 * squash);
    }
    g.rotate(b.angle);
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(0, 0, BALL_R, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.clip();
    g.lineWidth = 5;
    g.strokeStyle = '#2f7de1';
    g.beginPath();
    g.arc(-BALL_R * 1.1, 0, BALL_R * 1.25, -0.9, 0.9);
    g.stroke();
    g.strokeStyle = '#ffcc33';
    g.beginPath();
    g.arc(BALL_R * 1.1, 0, BALL_R * 1.25, Math.PI - 0.9, Math.PI + 0.9);
    g.stroke();
    g.restore();
    g.lineWidth = 2;
    g.strokeStyle = '#2b3a4a';
    g.beginPath();
    g.arc(0, 0, BALL_R, 0, Math.PI * 2);
    g.stroke();
    g.restore();
}

/** A penguin with its feet at (p.x, p.y), facing p.face. pose: 'win' | 'lose'. */
function drawPenguin(g, p, t, pose, hat) {
    g.save();
    g.translate(p.x, p.y);
    g.scale(p.face, 1);
    const moving = p.state === 'ground' && Math.abs(p.vx) > 0.1;
    const swinging = p.state === 'ground' && p.swing > 0;
    let lift = 0;
    if (p.state === 'dive') {
        g.translate(0, -18);
        g.rotate(Math.PI / 2);
        g.translate(0, 18);
    } else if (p.state === 'recover') {
        const k = p.timer / 16;
        g.translate(0, -18 * k);
        g.rotate((Math.PI / 2) * k);
        g.translate(0, 18 * k);
    } else {
        if (moving) g.rotate(Math.sin(t * 0.45) * 0.1);
        if (swinging) g.rotate(-0.08 + Math.sin((10 - p.swing) * 0.55) * 0.1);
        if (pose === 'win') lift = Math.abs(Math.sin(t * 0.12)) * 18;
        const sq = p.squash || 0;
        const air = p.state === 'air' ? Math.min(0.08, Math.abs(p.vy) * 0.006) : 0;
        g.scale(1 + 0.12 * sq - air, 1 - 0.12 * sq + air);
        if (p.state === 'ground' && !moving && !pose) g.translate(0, Math.sin(t * 0.08) * 1.2);
    }
    g.translate(0, -lift);

    const step = moving ? Math.sin(t * 0.45) * 3 : 0;
    // feet
    g.fillStyle = '#f59f1a';
    g.beginPath();
    g.ellipse(-10, -4 - Math.max(0, step), 11, 5, 0, 0, Math.PI * 2);
    g.ellipse(13, -4 - Math.max(0, -step), 11, 5, 0, 0, Math.PI * 2);
    g.fill();

    // back flipper
    const spiking = p.state === 'air' && (p.spike > 0 || p.vy < -4);
    const flapBack = pose === 'win' ? -2.4 : spiking ? -2.2 : p.state === 'dive' ? -1.5 : pose === 'lose' ? 0.15 : 0.35;
    flipper(g, -24, -56, flapBack, '#121a26'); // far flipper, behind the body

    // body and belly
    g.fillStyle = '#1f2a3c';
    g.beginPath();
    g.ellipse(0, -46, 31, 43, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#f8fbff';
    g.beginPath();
    g.ellipse(8, -40, 21, 32, 0, 0, Math.PI * 2);
    g.fill();

    // scarf
    const col = SCARF[p.side];
    g.save();
    g.beginPath();
    g.ellipse(0, -46, 31, 43, 0, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = col;
    g.fillRect(-32, -62, 64, 9);
    g.restore();
    const wave = Math.sin(t * 0.25 + p.side) * 4 + (p.state === 'air' ? 6 : 0) + Math.min(10, Math.abs(p.vx) * 1.2);
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(-26, -60);
    g.quadraticCurveTo(-42, -56 + wave * 0.3, -50, -46 + wave);
    g.lineTo(-42, -44 + wave);
    g.quadraticCurveTo(-34, -52, -24, -53);
    g.closePath();
    g.fill();

    // face
    const sad = pose === 'lose';
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.ellipse(14, -74, 7, sad ? 4 : 8, 0, 0, Math.PI * 2);
    g.ellipse(-1, -75, 5.5, sad ? 3.5 : 7, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#111827';
    g.beginPath();
    g.arc(16, -73, 3.6, 0, Math.PI * 2);
    g.arc(1, -74, 3, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(17, -75, 1.2, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255, 140, 160, 0.55)';
    g.beginPath();
    g.ellipse(20, -60, 4.5, 3, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#f59f1a';
    g.beginPath();
    g.moveTo(22, -67);
    g.quadraticCurveTo(38, -64, 40, -60);
    g.quadraticCurveTo(32, -57, 22, -58);
    g.closePath();
    g.fill();

    if (hat && hat !== 'none') drawHat(g, hat, t);

    // front flipper
    const flapFront = pose === 'win' ? -2.6 : spiking ? -2.5 : swinging ? -1.8 + p.swing * 0.12 : p.state === 'dive' ? -1.2 : pose === 'lose' ? 0.05 : 0.25 + (moving ? Math.sin(t * 0.45) * 0.2 : 0);
    // near flipper sits on the dark side of the body, behind the belly
    flipper(g, -15, -54, flapFront, '#2a374c');
    g.restore();
}

/**
 * A hat in penguin coordinates (feet at 0, facing +x; the head top is near
 * (2, -89) and the eyes start at y = -83, so hats stay above that line).
 */
function drawHat(g, id, t) {
    g.save();
    switch (id) {
    case 'beanie':
        g.fillStyle = '#ffcf4a';
        g.beginPath();
        g.ellipse(3, -88, 24, 17, 0, Math.PI, 0);
        g.fill();
        g.fillStyle = '#ffffff';
        roundRect(g, -22, -92, 50, 8, 4);
        g.fill();
        g.beginPath();
        g.arc(3, -106, 6, 0, Math.PI * 2);
        g.fill();
        break;
    case 'headband': {
        g.fillStyle = '#ff7a59';
        g.beginPath();
        g.ellipse(0, -46, 31.5, 43.5, 0, 0, Math.PI * 2);
        g.clip();
        g.fillRect(-33, -89, 66, 6);
        g.restore();
        g.save();
        const wave = Math.sin(t * 0.3) * 3;
        g.fillStyle = '#ff7a59';
        g.beginPath();
        g.moveTo(-24, -88);
        g.quadraticCurveTo(-36, -92 + wave, -44, -86 + wave);
        g.lineTo(-40, -82 + wave);
        g.quadraticCurveTo(-32, -86, -23, -83);
        g.closePath();
        g.fill();
        break;
    }
    case 'gradcap':
        g.fillStyle = '#22262e';
        roundRect(g, -14, -97, 34, 10, 3);
        g.fill();
        poly(g, [[3, -108], [32, -100], [3, -93], [-26, -100]]);
        g.strokeStyle = '#ffcc33';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(3, -100);
        g.lineTo(-20, -97);
        g.lineTo(-20, -84);
        g.stroke();
        g.fillStyle = '#ffcc33';
        g.beginPath();
        g.arc(-20, -83, 3, 0, Math.PI * 2);
        g.fill();
        break;
    case 'party':
        g.fillStyle = '#a46bf5';
        poly(g, [[-12, -88], [18, -88], [2, -122]]);
        g.strokeStyle = '#ffffff';
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(-6, -100);
        g.lineTo(12, -100);
        g.moveTo(-1, -111);
        g.lineTo(7, -111);
        g.stroke();
        g.fillStyle = '#ffcc33';
        g.beginPath();
        g.arc(2, -123, 4.5, 0, Math.PI * 2);
        g.fill();
        break;
    case 'crown':
        g.fillStyle = '#f5b919';
        poly(g, [[-16, -87], [22, -87], [24, -106], [14, -96], [3, -111], [-8, -96], [-18, -106]]);
        g.fillStyle = '#d6372c';
        g.beginPath();
        g.arc(3, -93, 3, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(-10, -92, 2, 0, Math.PI * 2);
        g.arc(16, -92, 2, 0, Math.PI * 2);
        g.fill();
        break;
    case 'laurel':
        g.fillStyle = '#5aa63a';
        for (const dir of [-1, 1]) {
            for (let i = 0; i < 5; i++) {
                const a = Math.PI * (1.5 + dir * (0.12 + i * 0.1));
                const x = 3 + Math.cos(a) * 27;
                const y = -78 + Math.sin(a) * 15;
                g.save();
                g.translate(x, y);
                g.rotate(a + Math.PI / 2 + dir * 0.6);
                g.beginPath();
                g.ellipse(0, 0, 7, 3.2, 0, 0, Math.PI * 2);
                g.fill();
                g.restore();
            }
        }
        break;
    case 'helmet':
        g.fillStyle = '#bfe6ff';
        g.beginPath();
        g.ellipse(2, -86, 30, 20, 0, Math.PI, 0);
        g.fill();
        g.fillStyle = 'rgba(255, 255, 255, 0.85)';
        g.beginPath();
        g.ellipse(-8, -96, 9, 4, -0.4, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#7cc2ef';
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(-28, -86);
        g.lineTo(32, -86);
        g.stroke();
        break;
    case 'cap':
        // Sports cap with the brim forward (the penguin faces +x).
        g.fillStyle = '#e94f8a';
        g.beginPath();
        g.ellipse(2, -86, 25, 15, 0, Math.PI, 0);
        g.fill();
        g.fillStyle = '#c23a72';
        g.beginPath();
        g.moveTo(18, -88);
        g.quadraticCurveTo(40, -91, 44, -85);
        g.quadraticCurveTo(34, -83, 18, -84);
        g.closePath();
        g.fill();
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(2, -101, 3, 0, Math.PI * 2);
        g.fill();
        break;
    }
    g.restore();
}

/**
 * A 1200 x 630 result card for sharing: the arena, both penguins (winner
 * celebrating, with player 1's hat) and the result in a panel.
 * card: { arena, header, title, score, detail, mode, footer, winner, hats }.
 */
export const CARD_W = 1200;
export const CARD_H = 630;
export function drawResultCard(canvas, card) {
    canvas.width = CARD_W;
    canvas.height = CARD_H;
    const g = canvas.getContext('2d');
    const k = CARD_W / W;          // court units to card pixels
    const dy = CARD_H - GROUND * k - 30; // the ice floor fills the bottom 30 px
    g.drawImage(drawBackground(CARD_W, Math.round(H * k), k, ARENAS.has(card.arena) ? card.arena : 'ice'), 0, dy);
    g.setTransform(k, 0, 0, k, 0, dy);
    drawClouds(g, 0);
    const pose = side => (card.winner < 0 ? null : card.winner === side ? 'win' : 'lose');
    for (const side of [0, 1]) {
        const p = { side, x: side === 0 ? 95 : 705, y: GROUND, vx: 0, vy: 0, face: side === 0 ? 1 : -1, state: 'ground', spike: 0, swing: 0, squash: 0, timer: 0 };
        drawShadow(g, p.x, p.y - 40, 34);
        drawPenguin(g, p, 0, pose(side), card.hats?.[side]);
    }
    drawBall(g, { x: card.winner === 1 ? 705 : 95, y: GROUND - 150, vx: 0, vy: 0, angle: 0.6 }, 0);
    g.setTransform(1, 0, 0, 1, 0, 0);

    // Result panel.
    const [px, py, pw, ph] = [270, 70, 660, 470];
    g.fillStyle = 'rgba(255, 255, 255, 0.92)';
    g.shadowColor = 'rgba(15, 40, 70, 0.35)';
    g.shadowBlur = 30;
    g.shadowOffsetY = 10;
    roundRect(g, px, py, pw, ph, 28);
    g.fill();
    g.shadowColor = 'transparent';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const cx = px + pw / 2;
    const fit = (text, size, weight, max) => {
        let n = size;
        do g.font = `${weight} ${n--}px ${FONT}`; while (g.measureText(text).width > max && n > 12);
    };
    g.fillStyle = '#4a5b6e';
    fit(card.header, 26, 800, pw - 80);
    g.fillText(card.header, cx, py + 58);
    g.fillStyle = '#1f2a3c';
    fit(card.title, 64, 900, pw - 60);
    g.fillText(card.title, cx, py + 145);
    g.fillStyle = card.winner === 1 ? SCARF[1] : SCARF[0];
    fit(card.score, 96, 900, pw - 60);
    g.fillText(card.score, cx, py + 260);
    g.fillStyle = '#4a5b6e';
    let y = py + 320;
    for (const line of [card.detail, card.mode].filter(Boolean)) {
        fit(line, 30, 700, pw - 60);
        g.fillText(line, cx, y);
        y += 44;
    }
    g.fillStyle = '#6b7b8e';
    fit(card.footer, 22, 600, pw - 60);
    g.fillText(card.footer, cx, py + ph - 30);
    return canvas;
}

function flipper(g, x, y, angle, color) {
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(0, 18, 7.5, 21, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
}

function drawParticles(g, list) {
    for (const q of list) {
        g.globalAlpha = Math.max(0, q.life / q.max);
        g.fillStyle = q.color;
        g.beginPath();
        g.arc(q.x, q.y, q.size, 0, Math.PI * 2);
        g.fill();
    }
    g.globalAlpha = 1;
}

function drawScore(g, s, ink = INK.day) {
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    for (const side of [0, 1]) {
        const x = side === 0 ? W * 0.25 : W * 0.75;
        g.font = `800 46px ${FONT}`;
        g.lineWidth = 6;
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.strokeText(String(s.scores[side]), x, 58);
        g.fillStyle = SCARF[side];
        g.fillText(String(s.scores[side]), x, 58);
        g.font = `700 14px ${FONT}`;
        g.fillStyle = ink.label;
        g.fillText(s.labels[side], x, 78);
        if (s.lives && side === 0) {
            // Survival: misses left, as ice-blue dots under player 1.
            for (let i = 0; i < s.lives.max; i++) {
                g.fillStyle = i < s.lives.left ? '#5ab6ea' : ink.empty;
                g.beginPath();
                g.arc(x - (s.lives.max - 1) * 7 + i * 14, 94, 4.5, 0, Math.PI * 2);
                g.fill();
            }
        }
        if (s.sets) {
            for (let i = 0; i < 2; i++) {
                g.fillStyle = i < s.sets[side] ? SCARF[side] : ink.empty;
                g.beginPath();
                g.arc(x - 7 + i * 14, 94, 4.5, 0, Math.PI * 2);
                g.fill();
            }
        }
        if (s.server === side) {
            g.fillStyle = '#ffcc33';
            g.beginPath();
            g.arc(x + (side === 0 ? -44 : 44), 42, 6, 0, Math.PI * 2);
            g.fill();
        }
    }
}

function drawMessage(g, text, age = 30, hint = null) {
    const k = Math.min(1, age / 10);
    g.save();
    g.translate(W / 2, 175);
    g.scale(0.7 + 0.3 * k, 0.7 + 0.3 * k);
    g.globalAlpha = k;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `900 52px ${FONT}`;
    g.lineWidth = 10;
    g.strokeStyle = '#1f2a3c';
    g.strokeText(text, 0, 0);
    g.fillStyle = '#ffffff';
    g.fillText(text, 0, 0);
    if (hint) {
        // Controls reminder (one line per player), daily brief or lesson
        // instructions; long lines wrap to stay inside the court.
        g.font = `700 17px ${FONT}`;
        const lines = (Array.isArray(hint) ? hint : [hint]).flatMap(l => wrap(g, l, 600));
        const w = Math.max(...lines.map(l => g.measureText(l).width)) + 32;
        const h = lines.length * 26 + 14;
        g.fillStyle = 'rgba(31, 42, 60, 0.82)';
        roundRect(g, -w / 2, 42, w, h, 12);
        g.fill();
        g.fillStyle = '#ffffff';
        lines.forEach((l, i) => g.fillText(l, 0, 42 + 20 + i * 26));
    }
    g.restore();
}

/** Split `text` into lines no wider than `max` with the current font. */
function wrap(g, text, max) {
    const lines = [];
    let line = '';
    for (const word of text.split(' ')) {
        const next = line ? `${line} ${word}` : word;
        if (line && g.measureText(next).width > max) {
            lines.push(line);
            line = word;
        } else {
            line = next;
        }
    }
    if (line) lines.push(line);
    return lines;
}

/** Tutorial instructions at the top of the court while a lesson runs. */
function drawBanner(g, { title, text }) {
    const MAX = 520;
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `600 16px ${FONT}`;
    const lines = wrap(g, text, MAX);
    const w = Math.min(MAX, Math.max(...lines.map(l => g.measureText(l).width))) + 36;
    const h = 30 + lines.length * 21 + 8;
    g.fillStyle = 'rgba(31, 42, 60, 0.84)';
    roundRect(g, W / 2 - w / 2, 12, w, h, 12);
    g.fill();
    g.fillStyle = '#ffcc33';
    g.font = `800 13px ${FONT}`;
    g.fillText(title, W / 2, 30);
    g.fillStyle = '#ffffff';
    g.font = `600 16px ${FONT}`;
    lines.forEach((l, i) => g.fillText(l, W / 2, 52 + i * 21));
    g.restore();
}

/** Rally counter pill at the top centre; gold while it beats the saved record. */
function drawRally(g, text, record) {
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `800 17px ${FONT}`;
    const w = g.measureText(text).width + 24;
    g.fillStyle = record ? 'rgba(255, 204, 51, 0.95)' : 'rgba(255, 255, 255, 0.85)';
    roundRect(g, W / 2 - w / 2, 18, w, 28, 14);
    g.fill();
    g.fillStyle = '#1f2a3c';
    g.fillText(text, W / 2, 33);
    g.restore();
}

function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
}
