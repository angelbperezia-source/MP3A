/* ==========================================================================
   MP3 A — MODO DJ  (motor Web Audio)
   Requiere index.html (usa: tracks, currentTheme, THEME_LOGOS, DJ_THEME_NAMES,
   customAudioEl, isPlaying, updatePlayUI) y dj.css en la misma carpeta.
   ========================================================================== */
(() => {
'use strict';

const PPS = 200;                 // puntos de forma de onda por segundo
const ZOOM_SECS = 8;             // ventana de la onda ampliada
const HOT_COLORS = ['#f87171', '#fbbf24', '#34d399', '#60a5fa'];
const SIDES = ['a', 'b'];
const other = s => (s === 'a' ? 'b' : 'a');
const U = s => s.toUpperCase();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const $ = id => document.getElementById(id);
const fmt = s => {
    if (!Number.isFinite(s) || s < 0) s = 0;
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
};
const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
};

/* ---------------------------------------------------------------- estado */
const PREF_KEY = 'mp3a-dj-prefs';
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch (_) { return {}; } };
const savePrefs = () => {
    try { localStorage.setItem(PREF_KEY, JSON.stringify({ curve: dj.curve, fade: dj.fade, master: dj.vals.g.master, fx: dj.vals.g.fx })); } catch (_) { /* sin almacenamiento */ }
};
const prefs = loadPrefs();

function newDeck(side) {
    return {
        side, audio: null, src: null, track: null, url: null, info: null, peaks: null, lows: null,
        bpm: 0, beatOffset: 0, pps: PPS, analyzing: false, pitch: 0, bend: 0, keylock: true, cue: 0,
        loop: { in: 0, out: 0, active: false, beats: 0 }, hot: [null, null, null, null],
        ov: null, ovKey: '', ui: {}, token: 0, scratch: null, preview: false, braking: false, level: 0
    };
}

const dj = {
    built: false, open: false, ctx: null, ch: {}, master: null, limiter: null, mAnalyser: null, mData: null,
    recDest: null, fx: null, fxOn: { echo: false, rev: false },
    decks: { a: newDeck('a'), b: newDeck('b') },
    vals: {
        a: { hi: 0, mid: 0, lo: 0, filt: 0, gain: 0.85 },
        b: { hi: 0, mid: 0, lo: 0, filt: 0, gain: 0.85 },
        g: { master: prefs.master ?? 0.85, fx: prefs.fx ?? 0.35 }, x: 0.5
    },
    curve: prefs.curve || 'smooth', fade: prefs.fade || 8,
    auto: false, autoBusy: false, mixing: false, mixCancel: false, lastAuto: 0, raf: 0,
    accent: '#3b82f6', rec: null, selected: -1, lastCount: -1, analyzingAll: false, cancelAll: false, mLevel: 0, hold: null
};

/* ---------------------------------------------------------- audio graph */
const sp = (param, v, t = 0.015) => {
    if (!dj.ctx) return;
    try { param.cancelScheduledValues(dj.ctx.currentTime); param.setTargetAtTime(v, dj.ctx.currentTime, t); } catch (_) { param.value = v; }
};

function makeImpulse(ctx, secs, decay) {
    const len = Math.floor(ctx.sampleRate * secs), buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
}

function ensureCtx() {
    if (dj.ctx) {
        if (dj.ctx.state === 'suspended') dj.ctx.resume().catch(() => {});
        return dj.ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    dj.ctx = ctx;
    dj.master = ctx.createGain();
    dj.limiter = ctx.createDynamicsCompressor();
    dj.limiter.threshold.value = -3; dj.limiter.knee.value = 6; dj.limiter.ratio.value = 12;
    dj.limiter.attack.value = 0.003; dj.limiter.release.value = 0.25;
    dj.mAnalyser = ctx.createAnalyser(); dj.mAnalyser.fftSize = 512; dj.mData = new Uint8Array(512);
    dj.master.connect(dj.limiter); dj.limiter.connect(dj.mAnalyser); dj.mAnalyser.connect(ctx.destination);
    try { dj.recDest = ctx.createMediaStreamDestination(); dj.limiter.connect(dj.recDest); } catch (_) { dj.recDest = null; }

    const fx = { input: ctx.createGain() };
    fx.delay = ctx.createDelay(2); fx.delay.delayTime.value = 0.375;
    fx.fb = ctx.createGain(); fx.fb.gain.value = 0.42;
    fx.echoWet = ctx.createGain(); fx.echoWet.gain.value = 0;
    fx.input.connect(fx.delay); fx.delay.connect(fx.fb); fx.fb.connect(fx.delay);
    fx.delay.connect(fx.echoWet); fx.echoWet.connect(dj.master);
    fx.conv = ctx.createConvolver(); fx.conv.buffer = makeImpulse(ctx, 2.2, 2.6);
    fx.revWet = ctx.createGain(); fx.revWet.gain.value = 0;
    fx.input.connect(fx.conv); fx.conv.connect(fx.revWet); fx.revWet.connect(dj.master);
    dj.fx = fx;

    SIDES.forEach(s => {
        const c = {};
        c.input = ctx.createGain();
        c.lo = ctx.createBiquadFilter(); c.lo.type = 'lowshelf'; c.lo.frequency.value = 250;
        c.mid = ctx.createBiquadFilter(); c.mid.type = 'peaking'; c.mid.frequency.value = 1100; c.mid.Q.value = 0.8;
        c.hi = ctx.createBiquadFilter(); c.hi.type = 'highshelf'; c.hi.frequency.value = 3500;
        c.hp = ctx.createBiquadFilter(); c.hp.type = 'highpass'; c.hp.frequency.value = 20; c.hp.Q.value = 0.9;
        c.lp = ctx.createBiquadFilter(); c.lp.type = 'lowpass'; c.lp.frequency.value = 20000; c.lp.Q.value = 0.9;
        c.trim = ctx.createGain();
        c.vu = ctx.createAnalyser(); c.vu.fftSize = 256; c.vuData = new Uint8Array(256);
        c.xf = ctx.createGain();
        c.input.connect(c.lo); c.lo.connect(c.mid); c.mid.connect(c.hi); c.hi.connect(c.hp); c.hp.connect(c.lp);
        c.lp.connect(c.trim); c.trim.connect(c.vu); c.trim.connect(c.xf);
        c.xf.connect(dj.master); c.xf.connect(fx.input);
        dj.ch[s] = c;
    });
    dj.master.gain.value = dj.vals.g.master;
    SIDES.forEach(applyChannel);
    applyCrossfader(true);
    applyFX();
    return ctx;
}

function applyChannel(s) {
    const c = dj.ch[s], v = dj.vals[s];
    if (!c) return;
    sp(c.lo.gain, v.lo); sp(c.mid.gain, v.mid); sp(c.hi.gain, v.hi);
    sp(c.trim.gain, v.gain);
    let lp = 20000, hp = 20;
    if (v.filt < -0.02) lp = 20000 * Math.pow(0.006, -v.filt);
    else if (v.filt > 0.02) hp = 20 * Math.pow(75, v.filt);
    sp(c.lp.frequency, lp, 0.02); sp(c.hp.frequency, hp, 0.02);
}

function xfGains(x) {
    if (dj.curve === 'linear') return [1 - x, x];
    if (dj.curve === 'sharp') return [clamp((1 - x) * 8, 0, 1), clamp(x * 8, 0, 1)];
    return [Math.cos(x * Math.PI / 2), Math.sin(x * Math.PI / 2)];
}

function applyCrossfader(instant) {
    if (!dj.ctx) return;
    const [ga, gb] = xfGains(dj.vals.x);
    sp(dj.ch.a.xf.gain, ga, instant ? 0.001 : 0.012);
    sp(dj.ch.b.xf.gain, gb, instant ? 0.001 : 0.012);
}

function setCross(v) {
    dj.vals.x = clamp(v, 0, 1);
    const inp = $('djx-x');
    if (inp) inp.value = dj.vals.x;
    applyCrossfader();
}

function applyFX() {
    if (!dj.fx) return;
    const wet = dj.vals.g.fx;
    const live = SIDES.map(s => dj.decks[s]).find(d => d.bpm && d.audio && !d.audio.paused);
    sp(dj.fx.delay.delayTime, live ? clamp(60 / (live.bpm * (1 + live.pitch / 100)) * 0.75, 0.05, 1.9) : 0.375, 0.05);
    sp(dj.fx.echoWet.gain, dj.fxOn.echo ? wet : 0);
    sp(dj.fx.revWet.gain, dj.fxOn.rev ? wet * 1.4 : 0);
}

/* ------------------------------------------------------------- análisis */
const tick0 = () => new Promise(r => setTimeout(r, 0));

async function analyzeBuffer(buf) {
    const sr = buf.sampleRate, n = buf.length;
    const c0 = buf.getChannelData(0), c1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : c0;
    const hop = Math.max(1, Math.round(sr / PPS)), total = Math.ceil(n / hop), fps = sr / hop;
    const peaks = new Float32Array(total), lows = new Float32Array(total);
    const lowE = new Float32Array(total), highE = new Float32Array(total);
    const alpha = 1 - Math.exp(-2 * Math.PI * 150 / sr);
    let lp = 0, px = 0;
    for (let f = 0; f < total; f++) {
        const s = f * hop, e = Math.min(n, s + hop);
        let pk = 0, lk = 0, le = 0, he = 0;
        for (let i = s; i < e; i++) {
            const x = (c0[i] + c1[i]) * 0.5, ax = x < 0 ? -x : x;
            if (ax > pk) pk = ax;
            lp += alpha * (x - lp);
            const al = lp < 0 ? -lp : lp;
            if (al > lk) lk = al;
            le += lp * lp;
            const dx = x - px; px = x; he += dx * dx;
        }
        const m = (e - s) || 1;
        peaks[f] = pk; lows[f] = lk; lowE[f] = Math.sqrt(le / m); highE[f] = Math.sqrt(he / m);
        if ((f & 2047) === 2047) await tick0();
    }
    let mp = 1e-9;
    for (let i = 0; i < total; i++) if (peaks[i] > mp) mp = peaks[i];
    for (let i = 0; i < total; i++) { peaks[i] /= mp; lows[i] /= mp; }
    await tick0();
    const t = detectTempo(lowE, highE, fps);
    return { peaks, lows, duration: buf.duration, pps: fps, bpm: t.bpm, beatOffset: t.offset };
}

function acf(on, lag) {
    const L = on.length, li = Math.floor(lag), fr = lag - li;
    let s = 0;
    for (let i = 0; i + li + 1 < L; i++) {
        const v = on[i];
        if (v > 0) s += v * (on[i + li] * (1 - fr) + on[i + li + 1] * fr);
    }
    return s;
}

function detectTempo(lowE, highE, fps = PPS) {
    const total = lowE.length;
    if (total < fps * 20) return { bpm: 0, offset: 0 };
    let ml = 1e-9, mh = 1e-9;
    for (let i = 0; i < total; i++) { if (lowE[i] > ml) ml = lowE[i]; if (highE[i] > mh) mh = highE[i]; }
    const env = new Float32Array(total);
    for (let i = 0; i < total; i++) env[i] = lowE[i] / ml + 0.6 * highE[i] / mh;
    const on = new Float32Array(total);
    for (let i = 2; i < total - 1; i++) {
        const a = (env[i - 2] + env[i - 1] + env[i]) / 3, b = (env[i - 1] + env[i] + env[i + 1]) / 3;
        on[i] = b > a ? b - a : 0;
    }
    const score = (seg, lag, mult) => {
        let s = 0;
        for (let k = 0; k < mult.length; k++) s += mult[k][1] * acf(seg, lag * mult[k][0]);
        return s;
    };
    const f0 = Math.floor(total * 0.12);
    const seg = on.subarray(f0, Math.min(total, f0 + fps * 90));
    let best = 0, bestS = 0;
    for (let bpm = 70; bpm <= 180; bpm += 0.25) {
        const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 125) / 0.7, 2));
        const s = score(seg, 60 / bpm * fps, [[1, 1], [2, 0.6], [4, 0.35]]) * prior;
        if (s > bestS) { bestS = s; best = bpm; }
    }
    if (!best) return { bpm: 0, offset: 0 };
    const g0 = Math.floor(total * 0.05);
    const seg2 = on.subarray(g0, Math.min(total, g0 + fps * 150));
    let fine = best, fineS = 0;
    for (let bpm = best - 0.5; bpm <= best + 0.5; bpm += 0.02) {
        const s = score(seg2, 60 / bpm * fps, [[1, 1], [2, 1], [4, 1], [8, 1]]);
        if (s > fineS) { fineS = s; fine = bpm; }
    }
    let bpm = fine;
    if (Math.abs(bpm - Math.round(bpm)) < 0.12) bpm = Math.round(bpm);
    bpm = Math.round(bpm * 100) / 100;
    const P = 60 / bpm * fps;
    let bestPhi = 0, bestPS = -1;
    for (let phi = 0; phi < P; phi++) {
        let s = 0;
        for (let t = phi; t < seg2.length - 1; t += P) {
            const i = Math.round(t);
            s += Math.max(seg2[i], seg2[i - 1] || 0, seg2[i + 1] || 0);
        }
        if (s > bestPS) { bestPS = s; bestPhi = phi; }
    }
    const beatLen = 60 / bpm;
    return { bpm, offset: (((g0 + bestPhi) / fps) % beatLen + beatLen) % beatLen };
}

async function analyzeFile(file) {
    if (file.size > 90 * 1024 * 1024) return null;
    const ctx = ensureCtx();
    const data = await file.arrayBuffer();
    let audioBuf;
    try { audioBuf = await ctx.decodeAudioData(data); } catch (_) { return null; }
    return analyzeBuffer(audioBuf);
}

/* ---------------------------------------------------------------- decks */
async function resolveFile(track) {
    let file = track.localFile || null;
    if (!file && track.fileHandle) {
        const perm = await track.fileHandle.requestPermission({ mode: 'read' });
        if (perm !== 'granted') throw new Error('permission');
        file = await track.fileHandle.getFile();
    }
    if (!file) throw new Error('missing');
    return file;
}

function teardown(d) {
    d.braking = false; d.preview = false; d.scratch = null;
    if (d.audio) { d.audio.pause(); d.audio.removeAttribute('src'); try { d.audio.load(); } catch (_) { /* nada */ } }
    try { if (d.src) d.src.disconnect(); } catch (_) { /* nada */ }
    if (d.url) URL.revokeObjectURL(d.url);
    d.audio = d.src = d.url = null; d.peaks = d.lows = null; d.ov = null; d.bpm = 0; d.beatOffset = 0;
    d.loop.active = false; d.analyzing = false;
}

async function loadDeck(side, track, fileOverride) {
    const d = dj.decks[side];
    if (!track) return false;
    const token = ++d.token;
    let file;
    try { file = fileOverride || await resolveFile(track); } catch (_) {
        toast('No se pudo abrir la canción (permiso denegado o archivo no disponible)');
        return false;
    }
    ensureCtx();
    teardown(d);
    d.track = track;
    d.info = track.__dj || (track.__dj = {});
    d.url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = 'auto'; a.src = d.url;
    d.audio = a;
    d.src = dj.ctx.createMediaElementSource(a);
    d.src.connect(dj.ch[side].input);
    ['play', 'pause', 'ended'].forEach(ev => a.addEventListener(ev, () => { if (d.audio === a) syncPlayUI(side); }));
    d.keylock = true;
    const key = $('djx-key-' + side); if (key) key.classList.add('on');
    setPitch(d, 0);
    d.cue = d.info.cue || 0;
    d.hot = d.info.hot || (d.info.hot = [null, null, null, null]);
    if (d.info.peaks) applyInfo(d);
    $('djx-title-' + side).textContent = track.title || 'Sin título';
    $('djx-artist-' + side).textContent = track.artist || '';
    refreshPads(d); syncPlayUI(side); renderLibrary();
    if (!d.info.peaks) {
        d.analyzing = true;
        try {
            const res = await analyzeFile(file);
            if (token !== d.token) return true;
            if (res) { Object.assign(d.info, res); applyInfo(d); }
            else toast('No se pudo analizar esta canción (sigue funcionando sin BPM)');
        } catch (_) { /* sin análisis */ }
        if (token === d.token) { d.analyzing = false; renderLibrary(); }
    }
    return true;
}

function applyInfo(d) {
    d.peaks = d.info.peaks; d.lows = d.info.lows; d.pps = d.info.pps || PPS; d.bpm = d.info.bpm || 0; d.beatOffset = d.info.beatOffset || 0;
    d.ov = null; d.analyzing = false;
}

function syncPlayUI(side) {
    const d = dj.decks[side], btn = $('djx-play-' + side);
    if (!btn) return;
    const playing = !!(d.audio && !d.audio.paused && !d.audio.ended);
    btn.querySelector('i').className = 'fa-solid ' + (playing ? 'fa-pause' : 'fa-play');
    applyFX();
}

function applyRate(d) {
    const a = d.audio;
    if (!a || d.braking) return;
    a.preservesPitch = a.mozPreservesPitch = a.webkitPreservesPitch = d.keylock;
    a.playbackRate = clamp(1 + d.pitch / 100 + d.bend, 0.25, 4);
}

function setPitch(d, p) {
    d.pitch = clamp(Math.round(p * 10) / 10, -16, 16);
    if (d.ui.pitch) d.ui.pitch.value = d.pitch;
    applyRate(d);
}

async function togglePlay(side) {
    const d = dj.decks[side];
    if (!d.audio) { toast(`Deck ${U(side)} vacío: carga una canción con el botón ${U(side)} de la biblioteca`); return; }
    ensureCtx();
    if (d.audio.paused || d.audio.ended) {
        d.braking = false; applyRate(d);
        if (d.audio.ended) d.audio.currentTime = 0;
        try { await d.audio.play(); } catch (_) { /* bloqueado por el navegador */ }
    } else d.audio.pause();
}

function cueDown(side) {
    const d = dj.decks[side], a = d.audio;
    if (!a) return;
    ensureCtx();
    if (!a.paused) { a.pause(); a.currentTime = d.cue; return; }
    if (Math.abs(a.currentTime - d.cue) < 0.06) { d.preview = true; a.play().catch(() => {}); }
    else { d.cue = a.currentTime; d.info.cue = d.cue; toast(`Cue ${U(side)} guardado en ${fmt(d.cue)}`); }
}
function cueUp(side) {
    const d = dj.decks[side];
    if (d.preview && d.audio) { d.preview = false; d.audio.pause(); d.audio.currentTime = d.cue; }
}

function brake(side) {
    const d = dj.decks[side], a = d.audio;
    if (!a || a.paused || d.braking) return;
    d.braking = true;
    const r0 = a.playbackRate, t0 = performance.now(), D = 1200;
    a.preservesPitch = a.mozPreservesPitch = a.webkitPreservesPitch = false;
    const step = () => {
        if (!d.braking || d.audio !== a) return;
        const k = (performance.now() - t0) / D;
        if (k >= 1) { d.braking = false; a.pause(); applyRate(d); return; }
        a.playbackRate = Math.max(0.0625, r0 * Math.pow(1 - k, 1.8));
        requestAnimationFrame(step);
    };
    step();
}

function otherBeat(d) { return d.bpm ? 60 / d.bpm : 0; }

function alignPhase(d, o) {
    const ol = otherBeat(o), dl = otherBeat(d);
    if (!ol || !dl) return;
    const ph = (((o.audio.currentTime - o.beatOffset) / ol) % 1 + 1) % 1;
    const fr = (((d.audio.currentTime - d.beatOffset) / dl) % 1 + 1) % 1;
    let diff = ph - fr;
    if (diff > 0.5) diff -= 1; if (diff < -0.5) diff += 1;
    d.audio.currentTime = Math.max(0, d.audio.currentTime + diff * dl);
}

function syncDeck(side, quiet) {
    const d = dj.decks[side], o = dj.decks[other(side)];
    if (!d.audio || !o.audio) { if (!quiet) toast('Carga una canción en los dos decks para sincronizar'); return; }
    if (d.bpm && o.bpm) {
        const target = o.bpm * (1 + o.pitch / 100);
        let best = null;
        [1, 0.5, 2].forEach(m => {
            const p = (target * m / d.bpm - 1) * 100;
            if (Math.abs(p) <= 16 && (best === null || Math.abs(p) < Math.abs(best))) best = p;
        });
        if (best === null) { if (!quiet) toast('Los BPM son muy distintos: fuera del rango de pitch (±16%)'); return; }
        setPitch(d, best);
        if (!d.audio.paused && !o.audio.paused) alignPhase(d, o);
        if (!quiet) toast(`Deck ${U(side)} sincronizado a ${(d.bpm * (1 + d.pitch / 100)).toFixed(1)} BPM`);
    } else {
        setPitch(d, o.pitch);
        if (!quiet) toast('BPM no detectado: se copió el pitch del otro deck');
    }
}

function loopBeats(side, beats) {
    const d = dj.decks[side], a = d.audio;
    if (!a) return;
    if (d.loop.active && d.loop.beats === beats) { exitLoop(side); return; }
    const bl = d.bpm ? 60 / d.bpm : 0.5;
    let start = a.currentTime;
    if (d.bpm) start = Math.max(0, d.beatOffset + Math.floor((start - d.beatOffset) / bl) * bl);
    d.loop = { in: start, out: start + beats * bl, active: true, beats };
    refreshPads(d);
}
function exitLoop(side) { const d = dj.decks[side]; d.loop.active = false; d.loop.beats = 0; refreshPads(d); }

function hotCue(side, i, remove) {
    const d = dj.decks[side], a = d.audio;
    if (!a) return;
    if (remove) { d.hot[i] = null; }
    else if (d.hot[i] === null) { d.hot[i] = a.currentTime; toast(`Hot cue ${i + 1} (${U(side)}) en ${fmt(a.currentTime)}`); }
    else a.currentTime = d.hot[i];
    refreshPads(d);
}

function refreshPads(d) {
    const s = d.side;
    for (let i = 0; i < 4; i++) {
        const b = $(`djx-hot-${s}-${i}`);
        if (!b) continue;
        b.classList.toggle('set', d.hot[i] !== null);
        b.title = d.hot[i] !== null ? `Hot cue ${i + 1}: ${fmt(d.hot[i])} · clic derecho = borrar` : `Hot cue ${i + 1}: clic = guardar aquí`;
    }
    [1, 2, 4, 8].forEach(n => { const b = $(`djx-loop-${s}-${n}`); if (b) b.classList.toggle('on', d.loop.active && d.loop.beats === n); });
}

/* ---------------------------------------------------- mezcla / AutoDJ */
function animateCross(to, secs) {
    return new Promise(res => {
        const from = dj.vals.x, t0 = performance.now();
        dj.mixCancel = false;
        const step = () => {
            if (dj.mixCancel || !dj.open) { res(false); return; }
            const k = clamp((performance.now() - t0) / (secs * 1000), 0, 1);
            const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
            setCross(from + (to - from) * e);
            if (k >= 1) res(true); else requestAnimationFrame(step);
        };
        step();
    });
}

async function startMix(from, to, secs = dj.fade) {
    if (dj.mixing) return false;
    const f = dj.decks[from], t = dj.decks[to];
    if (!t.audio) { toast(`Carga una canción en el deck ${U(to)} para mezclar`); return false; }
    dj.mixing = true;
    try {
        if (t.audio.paused) {
            if (f.audio && !f.audio.paused && f.bpm && t.bpm) syncDeck(to, true);
            await togglePlay(to);
        }
        toast(`Mezclando ${U(from)} → ${U(to)} (${secs} s)`);
        const ok = await animateCross(to === 'b' ? 1 : 0, secs);
        if (ok && dj.auto && f.audio) { f.audio.pause(); f.audio.currentTime = f.cue || 0; }
        return ok;
    } finally { dj.mixing = false; }
}

async function runAutoMix(live) {
    const to = other(live), t = dj.decks[to], f = dj.decks[live];
    const fresh = t.audio && t.audio.paused && t.audio.currentTime < 1 && t.track !== f.track;
    if (!fresh) {
        const next = (tracks.indexOf(f.track) + 1) % tracks.length;
        if (!(await loadDeck(to, tracks[next]))) return;
    }
    await startMix(live, to, dj.fade);
}

function autoTick(now) {
    if (!dj.auto || dj.mixing || dj.autoBusy || now - dj.lastAuto < 400) return;
    dj.lastAuto = now;
    const [ga, gb] = xfGains(dj.vals.x);
    const playing = SIDES.filter(s => dj.decks[s].audio && !dj.decks[s].audio.paused);
    if (!playing.length) return;
    const live = playing.sort((p, q) => (q === 'a' ? ga : gb) - (p === 'a' ? ga : gb))[0];
    const d = dj.decks[live], dur = d.audio.duration;
    if (!Number.isFinite(dur)) return;
    if ((dur - d.audio.currentTime) / d.audio.playbackRate > dj.fade + 6) return;
    if (tracks.length < 2) { toast('AutoDJ necesita al menos 2 canciones en la biblioteca'); dj.auto = false; updateAutoUI(); return; }
    dj.autoBusy = true;
    runAutoMix(live).finally(() => { dj.autoBusy = false; });
}

function updateAutoUI() {
    const b = $('djx-auto');
    if (b) b.classList.toggle('on', dj.auto);
}

/* ------------------------------------------------------------ grabación */
function toggleRec() {
    if (dj.rec) { dj.rec.mr.stop(); return; }
    ensureCtx();
    if (!dj.recDest || !window.MediaRecorder) { toast('Este navegador no permite grabar la mezcla'); return; }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported(m));
    const mr = new MediaRecorder(dj.recDest.stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    mr.onstop = () => {
        const type = mr.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const url = URL.createObjectURL(new Blob(chunks, { type }));
        const a = document.createElement('a');
        const now = new Date(), p = n => String(n).padStart(2, '0');
        a.href = url; a.download = `MP3A-DJ-mix-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.${ext}`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        dj.rec = null; updateRecUI();
        toast('Mezcla guardada en tus descargas');
    };
    mr.start(1000);
    dj.rec = { mr, t0: Date.now() };
    updateRecUI();
    toast('Grabando la mezcla…');
}

function updateRecUI() {
    const b = $('djx-rec');
    if (!b) return;
    b.classList.toggle('on', !!dj.rec);
    b.querySelector('span').textContent = dj.rec ? 'REC ' + fmt((Date.now() - dj.rec.t0) / 1000) : 'REC';
}

/* ------------------------------------------------------------- biblioteca */
function renderLibrary() {
    const list = $('djx-list');
    if (!list) return;
    const q = ($('djx-search').value || '').trim().toLowerCase(), sort = $('djx-sort').value;
    const rows = tracks.map((t, i) => ({ t, i })).filter(({ t }) => !q || `${t.title} ${t.artist}`.toLowerCase().includes(q));
    if (sort === 'name') rows.sort((x, y) => String(x.t.title).localeCompare(String(y.t.title), 'es'));
    else if (sort === 'bpm') rows.sort((x, y) => ((x.t.__dj && x.t.__dj.bpm) || 999) - ((y.t.__dj && y.t.__dj.bpm) || 999));
    const keep = list.scrollTop;
    list.textContent = '';
    dj.lastCount = tracks.length;
    if (!rows.length) {
        list.appendChild(el('p', 'djx-empty', tracks.length ? 'No se encontraron canciones' : 'Carga música desde "Biblioteca Local" para usarla aquí'));
        return;
    }
    rows.forEach(({ t, i }) => {
        const row = el('div', 'djx-row' + (dj.selected === i ? ' sel' : '') + (dj.decks.a.track === t ? ' in-a' : '') + (dj.decks.b.track === t ? ' in-b' : ''));
        row.draggable = true;
        row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/mp3a-track', String(i)); e.dataTransfer.effectAllowed = 'copy'; });
        row.addEventListener('click', () => { dj.selected = i; showDetails(i); renderLibrary(); });
        row.addEventListener('dblclick', () => {
            const target = !dj.decks.a.audio ? 'a' : !dj.decks.b.audio ? 'b' : (dj.decks.a.audio.paused ? 'a' : 'b');
            loadDeck(target, t);
        });
        const txt = el('div', 't');
        txt.append(el('b', '', t.title || 'Sin título'), el('small', '', t.artist || ''));
        const bpm = el('div', 'bpm', t.__dj && t.__dj.bpm ? t.__dj.bpm.toFixed(0) : '—');
        const ba = el('button', 'a', 'A'), bb = el('button', 'b', 'B');
        ba.type = bb.type = 'button';
        ba.addEventListener('click', e => { e.stopPropagation(); loadDeck('a', t); });
        bb.addEventListener('click', e => { e.stopPropagation(); loadDeck('b', t); });
        row.append(el('span', 'grip', '⋮⋮'), txt, bpm, ba, bb);
        list.appendChild(row);
    });
    list.scrollTop = keep;
}

function showDetails(i) {
    const t = tracks[i], box = $('djx-details');
    if (!t || !box) return;
    const info = t.__dj || {};
    box.textContent = '';
    const line = (label, value) => { const p = el('div'); p.append(el('b', '', label + ': '), document.createTextNode(value)); box.appendChild(p); };
    box.appendChild(el('b', '', t.title || 'Sin título'));
    line('Artista', t.artist || '—');
    line('BPM', info.bpm ? info.bpm.toFixed(1) : 'sin analizar');
    line('Duración', info.duration ? fmt(info.duration) : '—');
    line('Género', t.genre || '—');
}

async function analyzeAll() {
    const btn = $('djx-analyze');
    if (dj.analyzingAll) { dj.cancelAll = true; return; }
    if (!tracks.length) { toast('No hay canciones para analizar'); return; }
    dj.analyzingAll = true; dj.cancelAll = false;
    let n = 0;
    for (let i = 0; i < tracks.length && !dj.cancelAll && dj.open; i++) {
        const t = tracks[i];
        if (t.__dj && t.__dj.bpm) continue;
        btn.textContent = `Analizando ${i + 1}/${tracks.length}… (cancelar)`;
        try {
            const res = await analyzeFile(await resolveFile(t));
            if (res) { t.__dj = Object.assign(t.__dj || {}, res); n++; }
        } catch (_) { /* se omite */ }
        renderLibrary();
    }
    dj.analyzingAll = false;
    btn.textContent = 'Analizar BPM de todo';
    toast(`BPM analizado en ${n} ${n === 1 ? 'canción' : 'canciones'}`);
}

/* ---------------------------------------------------------------- dibujo */
function fitCanvas(cv) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; return true; }
    return false;
}

function paintOverview(g, d, w, h) {
    const n = d.peaks.length, mid = h / 2;
    for (let x = 0; x < w; x++) {
        const i0 = Math.floor(x / w * n), i1 = Math.max(i0 + 1, Math.floor((x + 1) / w * n));
        let pk = 0, lw = 0;
        for (let i = i0; i < i1 && i < n; i++) { if (d.peaks[i] > pk) pk = d.peaks[i]; if (d.lows[i] > lw) lw = d.lows[i]; }
        g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(x, mid - pk * mid * 0.95, 1, pk * mid * 1.9);
        g.fillStyle = dj.accent; g.fillRect(x, mid - lw * mid * 0.95, 1, lw * mid * 1.9);
    }
}

function drawOverview(d) {
    const cv = d.ui.ov, g = cv.getContext('2d');
    fitCanvas(cv);
    const w = cv.width, h = cv.height, a = d.audio;
    g.clearRect(0, 0, w, h);
    if (!a) return;
    const dur = Number.isFinite(a.duration) ? a.duration : (d.info && d.info.duration) || 0;
    if (d.peaks) {
        const key = `${w}x${h}|${dj.accent}|${d.peaks.length}`;
        if (!d.ov || d.ovKey !== key) {
            d.ov = document.createElement('canvas'); d.ov.width = w; d.ov.height = h;
            paintOverview(d.ov.getContext('2d'), d, w, h); d.ovKey = key;
        }
        g.drawImage(d.ov, 0, 0);
    } else {
        g.fillStyle = 'rgba(255,255,255,.7)'; g.font = `${Math.round(h * 0.4)}px sans-serif`; g.textBaseline = 'middle';
        g.fillText(d.analyzing ? 'Analizando…' : 'Sin análisis', 8, h / 2);
    }
    if (!dur) return;
    const x = a.currentTime / dur * w;
    g.fillStyle = 'rgba(0,0,0,.4)'; g.fillRect(0, 0, x, h);
    d.hot.forEach((t, i) => { if (t !== null) { g.fillStyle = HOT_COLORS[i]; g.fillRect(t / dur * w - 1, 0, 3, h * 0.45); } });
    if (d.loop.active) { g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(d.loop.in / dur * w, 0, (d.loop.out - d.loop.in) / dur * w, h); }
    g.fillStyle = '#fff'; g.fillRect(x - 1, 0, 2, h);
}

function drawZoom(d) {
    const cv = d.ui.zoom, g = cv.getContext('2d');
    fitCanvas(cv);
    const w = cv.width, h = cv.height, mid = h / 2, a = d.audio;
    g.clearRect(0, 0, w, h);
    if (!a) { g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(0, mid - 1, w, 2); return; }
    const now = a.currentTime, half = ZOOM_SECS / 2, t0 = now - half, dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.max(2, Math.round(2 * dpr));
    if (d.peaks) {
        const n = d.peaks.length;
        for (let x = 0; x < w; x += bw) {
            const i0 = Math.floor((t0 + x / w * ZOOM_SECS) * d.pps), i1 = Math.max(i0, Math.floor((t0 + (x + bw) / w * ZOOM_SECS) * d.pps));
            if (i1 < 0 || i0 >= n) continue;
            let pk = 0, lw = 0;
            for (let i = Math.max(0, i0); i <= i1 && i < n; i++) { if (d.peaks[i] > pk) pk = d.peaks[i]; if (d.lows[i] > lw) lw = d.lows[i]; }
            g.globalAlpha = x < w / 2 ? 0.45 : 1;
            g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(x, mid - pk * mid * 0.92, bw - 1, pk * mid * 1.84);
            g.fillStyle = dj.accent; g.fillRect(x, mid - lw * mid * 0.92, bw - 1, lw * mid * 1.84);
        }
        g.globalAlpha = 1;
        if (d.bpm) {
            const bl = 60 / d.bpm;
            for (let k = Math.ceil((t0 - d.beatOffset) / bl); ; k++) {
                const t = d.beatOffset + k * bl;
                if (t > now + half) break;
                if (t < 0) continue;
                const x = (t - t0) / ZOOM_SECS * w;
                g.fillStyle = k % 4 === 0 ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.28)';
                g.fillRect(x, 0, k % 4 === 0 ? 2 : 1, h);
            }
        }
    } else {
        g.fillStyle = 'rgba(255,255,255,.7)'; g.font = `${Math.round(h * 0.28)}px sans-serif`; g.textBaseline = 'middle';
        g.fillText(d.analyzing ? 'Analizando la canción…' : 'Sin forma de onda', 10, mid);
    }
    d.hot.forEach((t, i) => {
        if (t === null || t < t0 || t > now + half) return;
        const x = (t - t0) / ZOOM_SECS * w;
        g.fillStyle = HOT_COLORS[i]; g.fillRect(x - 1, 0, 3, h);
    });
    if (d.loop.active) {
        const x0 = (d.loop.in - t0) / ZOOM_SECS * w, x1 = (d.loop.out - t0) / ZOOM_SECS * w;
        g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(x0, 0, x1 - x0, h);
    }
    g.fillStyle = '#fff'; g.shadowColor = '#fff'; g.shadowBlur = 8; g.fillRect(w / 2 - 1, 0, 2, h); g.shadowBlur = 0;
}

function meterLevel(analyser, data, prev) {
    analyser.getByteTimeDomainData(data);
    let pk = 0;
    for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i] - 128); if (v > pk) pk = v; }
    return Math.max(pk / 128, prev * 0.86);
}

function updateDeck(s, now) {
    const d = dj.decks[s], u = d.ui, a = d.audio;
    if (a && d.loop.active && a.currentTime >= d.loop.out - 0.008) a.currentTime = d.loop.in;
    if (d.scratch && a && !a.paused && now - d.scratch.last > 60) a.playbackRate = 0.0625;
    const t = a ? a.currentTime : 0;
    const dur = a && Number.isFinite(a.duration) ? a.duration : (d.info && d.info.duration) || 0;
    const tt = fmt(t); if (u.tt !== tt) { u.tt = tt; u.time.textContent = tt; }
    const rr = '-' + fmt(Math.max(0, dur - t)); if (u.rr !== rr) { u.rr = rr; u.rem.textContent = rr; }
    if (!u.seeking && dur) u.seek.value = Math.round(t / dur * 1000);
    const bt = d.bpm ? (d.bpm * (1 + d.pitch / 100)).toFixed(1) : (d.analyzing ? '…' : '---');
    if (u.bt !== bt) { u.bt = bt; u.bpm.textContent = bt; }
    const pt = (d.pitch > 0 ? '+' : '') + d.pitch.toFixed(1) + '%';
    if (u.pt !== pt) { u.pt = pt; u.pread.textContent = pt; }
    const ang = Math.round((t * 200) % 360 * 5) / 5;
    if (u.ang !== ang) { u.ang = ang; u.disc.style.transform = `rotate(${ang}deg)`; }
    if (d.bpm && a) {
        const bi = Math.floor((t - d.beatOffset) / (60 / d.bpm));
        const idx = ((bi % 4) + 4) % 4;
        if (u.bi !== idx) { u.bi = idx; [...u.beats.children].forEach((n, i) => n.classList.toggle('on', i === idx)); }
    }
    drawOverview(d); drawZoom(d);
    if (dj.ctx && dj.ch[s]) {
        d.level = meterLevel(dj.ch[s].vu, dj.ch[s].vuData, d.level);
        u.vu.style.transform = `scaleY(${Math.min(1, d.level * 1.1).toFixed(3)})`;
    }
}

function loop(now) {
    if (!dj.open) { dj.raf = 0; return; }
    dj.raf = requestAnimationFrame(loop);
    SIDES.forEach(s => updateDeck(s, now));
    if (dj.ctx) {
        dj.mLevel = meterLevel(dj.mAnalyser, dj.mData, dj.mLevel);
        $('djx-vu-m').style.transform = `scaleY(${Math.min(1, dj.mLevel * 1.1).toFixed(3)})`;
    }
    if (dj.rec) updateRecUI();
    if (dj.lastCount !== tracks.length) renderLibrary();
    autoTick(now);
}

/* ----------------------------------------------------------- knobs UI */
function createKnob(node, cfg) {
    const { min, max, def, onInput } = cfg;
    const dial = node.querySelector('i');
    const toVal = p => (p < 0 ? def + p * (def - min) : def + p * (max - def));
    const toPos = v => (v < def ? -(def - v) / (def - min) : (v - def) / ((max - def) || 1));
    let val = cfg.value, drag = null;
    const render = () => {
        dial.style.transform = `rotate(${toPos(val) * 135}deg)`;
        node.setAttribute('aria-valuenow', val.toFixed(2));
        node.classList.toggle('kill', min < -20 && val <= min + 1);
    };
    const set = (v, silent) => {
        val = clamp(v, min, max);
        if (Math.abs(val - def) < (max - min) * 0.015) val = def;
        render();
        if (!silent) onInput(val);
    };
    node.addEventListener('pointerdown', e => { node.setPointerCapture(e.pointerId); drag = { y: e.clientY, pos: toPos(val) }; e.preventDefault(); });
    node.addEventListener('pointermove', e => { if (drag) set(toVal(clamp(drag.pos + (drag.y - e.clientY) / (e.shiftKey ? 500 : 130), -1, 1))); });
    const end = () => { drag = null; };
    node.addEventListener('pointerup', end); node.addEventListener('pointercancel', end);
    node.addEventListener('dblclick', () => set(def));
    node.addEventListener('wheel', e => { e.preventDefault(); set(toVal(clamp(toPos(val) - Math.sign(e.deltaY) * 0.06, -1, 1))); }, { passive: false });
    render();
    return { set };
}

/* --------------------------------------------------------------- toasts */
function toast(msg) {
    const box = $('djx-toast');
    if (!box) return;
    const n = el('div', '', msg);
    box.appendChild(n);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => n.remove(), 2600);
}

/* ------------------------------------------------------------ plantilla */
const SHORTCUTS = [
    ['Reproducir / pausar A', 'Z'], ['Reproducir / pausar B', '/'], ['Cue A (mantener = previa)', 'X'], ['Cue B (mantener = previa)', '.'],
    ['Sincronizar A', 'C'], ['Sincronizar B', ','], ['Hot cues A', '1 2 3 4'], ['Hot cues B', '7 8 9 0'],
    ['Bucle de 4 tiempos A', 'Q'], ['Bucle de 4 tiempos B', 'P'], ['Crossfader', '← →'], ['Centrar crossfader', '↓'],
    ['Mezclar hacia el otro deck', 'Enter'], ['AutoDJ', 'T'], ['Eco / Reverb', 'E / R'], ['Ayuda / Cerrar', 'H / Esc']
];

function deckTpl(s) {
    const L = U(s);
    return `<section class="djx-deck" id="djx-deck-${s}" data-side="${s}" aria-label="Deck ${L}">
  <div class="djx-deck-head">
    <span class="djx-badge">${L}</span>
    <div class="djx-titles"><div class="djx-title" id="djx-title-${s}">Deck ${L} vacío</div><div class="djx-artist" id="djx-artist-${s}">Arrastra una canción aquí o cárgala con el botón ${L}</div></div>
    <div class="djx-read" data-act="bpmflip" data-side="${s}" style="cursor:pointer" title="Clic: duplicar / dividir a la mitad el BPM detectado"><b id="djx-bpm-${s}">---</b><small>BPM</small></div>
    <div class="djx-read"><b id="djx-pread-${s}">0.0%</b><small>PITCH</small></div>
  </div>
  <canvas class="djx-overview" id="djx-ov-${s}"></canvas>
  <canvas class="djx-zoom" id="djx-zoom-${s}"></canvas>
  <div class="djx-body">
    <div class="djx-platter" id="djx-platter-${s}">
      <div class="djx-disc" id="djx-disc-${s}"></div>
      <div class="djx-beats" id="djx-beats-${s}"><i class="bar"></i><i></i><i></i><i></i></div>
      <span class="djx-hint">Arrastra el plato para ajustar el tempo</span>
    </div>
    <div class="djx-pitch">
      <button type="button" class="djx-mini" data-hold="bend+" data-side="${s}" title="Acelerar un poco (mantén pulsado)">+</button>
      <input type="range" id="djx-pitch-${s}" min="-16" max="16" step="0.1" value="0" aria-label="Pitch deck ${L}" title="Pitch (doble clic: 0%)">
      <button type="button" class="djx-mini" data-hold="bend-" data-side="${s}" title="Frenar un poco (mantén pulsado)">−</button>
      <button type="button" class="djx-mini on" id="djx-key-${s}" data-act="key" data-side="${s}" title="Keylock: mantiene el tono al cambiar el pitch">KEY</button>
    </div>
  </div>
  <div class="djx-transport">
    <button type="button" class="djx-btn cue" data-hold="cue" data-side="${s}" title="CUE (${s === 'a' ? 'X' : '.'}): mantén pulsado para escuchar">CUE</button>
    <button type="button" class="djx-btn primary" id="djx-play-${s}" data-act="play" data-side="${s}" aria-label="Reproducir deck ${L}"><i class="fa-solid fa-play"></i></button>
    <button type="button" class="djx-btn" data-act="sync" data-side="${s}" title="Sincroniza BPM y compás con el otro deck">SYNC</button>
    <button type="button" class="djx-btn" data-act="brake" data-side="${s}" title="Freno de vinilo">BRAKE</button>
    <div class="djx-time"><input type="range" id="djx-seek-${s}" min="0" max="1000" value="0" aria-label="Posición deck ${L}"><div><span id="djx-time-${s}">00:00</span><span id="djx-rem-${s}">-00:00</span></div></div>
  </div>
  <div class="djx-pads">
    <div>${[0, 1, 2, 3].map(i => `<button type="button" class="djx-pad" id="djx-hot-${s}-${i}" data-act="hot" data-side="${s}" data-i="${i}" style="--pc:${HOT_COLORS[i]}">${i + 1}</button>`).join('')}</div>
    <div>${[1, 2, 4, 8].map(b => `<button type="button" class="djx-pad" id="djx-loop-${s}-${b}" data-act="loop" data-side="${s}" data-beats="${b}" title="Bucle de ${b} ${b === 1 ? 'tiempo' : 'tiempos'}">${b}</button>`).join('')}<button type="button" class="djx-pad" data-act="loopexit" data-side="${s}" title="Salir del bucle">EXIT</button></div>
  </div>
</section>`;
}

function knobTpl(key, label, min, max, def, title) {
    return `<div class="djx-knob" tabindex="0" role="slider" aria-label="${label}" aria-valuemin="${min}" aria-valuemax="${max}" data-knob="${key}" data-min="${min}" data-max="${max}" data-def="${def}" title="${title || label} (arrastra · rueda · doble clic: reiniciar)"><div class="djx-knob-dial"><i></i></div><span>${label}</span></div>`;
}

function stripTpl(s) {
    return `<div class="djx-strip"><b>CANAL ${U(s)}</b>
    ${knobTpl(s + ':hi', 'AGUDOS', -40, 6, 0)}${knobTpl(s + ':mid', 'MEDIOS', -40, 6, 0)}${knobTpl(s + ':lo', 'GRAVES', -40, 6, 0)}${knobTpl(s + ':filt', 'FILTRO', -1, 1, 0, 'Filtro DJ: izquierda graves, derecha agudos')}
    <div class="djx-fader"><div class="djx-vu"><i id="djx-vu-${s}"></i></div><input type="range" id="djx-gain-${s}" min="0" max="1" step="0.01" value="0.85" aria-label="Volumen canal ${U(s)}"></div></div>`;
}

function buildUI() {
    const root = $('dj-mode');
    root.innerHTML = `
<header class="djx-header">
  <div class="djx-brand"><div class="djx-logo"><img id="dj-brand-logo" src="./ICONO NEW.jpg" alt=""></div>
    <div><b>MP3 A <span style="color:var(--accent)">DJ</span></b><small>Mesa de mezclas · Tema activo: <span id="dj-theme-name">Oscuro</span></small></div></div>
  <div class="djx-tools">
    <button type="button" class="djx-tbtn" id="djx-auto" data-act="auto" title="AutoDJ: mezcla sola la biblioteca (T)"><i class="fa-solid fa-wand-magic-sparkles"></i> AutoDJ</button>
    <button type="button" class="djx-tbtn rec" id="djx-rec" data-act="rec" title="Grabar la mezcla"><i class="fa-solid fa-circle"></i> <span>REC</span></button>
    <button type="button" class="djx-tbtn" data-act="search"><i class="fa-solid fa-music"></i> Biblioteca</button>
    <button type="button" class="djx-tbtn" data-act="help" aria-label="Atajos de teclado">?</button>
    <button type="button" class="djx-tbtn" data-act="close" aria-label="Cerrar modo DJ"><i class="fa-solid fa-xmark"></i></button>
  </div>
</header>
<div class="djx-main">
  <div class="djx-studio">
    ${deckTpl('a')}
    <aside class="djx-mixer" aria-label="Mixer DJ">
      <div class="djx-strips">${stripTpl('a')}${stripTpl('b')}</div>
      <div class="djx-master">
        <div style="display:flex;gap:8px;align-items:center">${knobTpl('g:master', 'MASTER', 0, 1, 0.85)}<div class="djx-vu" style="height:38px"><i id="djx-vu-m"></i></div></div>
        <div class="djx-fx">
          <button type="button" class="djx-btn" id="djx-fx-echo" data-act="fx" data-fx="echo" title="Eco sincronizado con el BPM (E)">ECO</button>
          <button type="button" class="djx-btn" id="djx-fx-rev" data-act="fx" data-fx="rev" title="Reverb (R)">REVERB</button>
          ${knobTpl('g:fx', 'FX', 0, 1, 0.35, 'Cantidad de efecto')}
        </div>
      </div>
      <div class="djx-xfader">
        <div class="djx-xrow"><span>A</span><input type="range" id="djx-x" min="0" max="1" step="0.001" value="0.5" aria-label="Crossfader"><span>B</span></div>
        <div class="djx-xopts">
          <select class="djx-select" id="djx-curve" title="Curva del crossfader"><option value="smooth">Suave</option><option value="linear">Lineal</option><option value="sharp">Corte</option></select>
          <select class="djx-select" id="djx-fade" title="Duración de la mezcla automática"><option value="4">4 s</option><option value="8">8 s</option><option value="16">16 s</option><option value="32">32 s</option></select>
          <button type="button" class="djx-btn" style="height:28px" data-act="mix" data-from="a" data-to="b" title="Mezcla automática de A a B">A→B</button>
          <button type="button" class="djx-btn" style="height:28px" data-act="mix" data-from="b" data-to="a" title="Mezcla automática de B a A">B→A</button>
        </div>
      </div>
    </aside>
    ${deckTpl('b')}
  </div>
  <aside class="djx-library" aria-label="Biblioteca para modo DJ">
    <div class="djx-side"><h4>Biblioteca local</h4>
      <input class="djx-input" id="djx-search" type="search" placeholder="Buscar...">
      <select class="djx-select" id="djx-sort"><option value="list">Orden: lista</option><option value="name">Nombre A-Z</option><option value="bpm">Por BPM</option></select>
      <button type="button" class="djx-tbtn" id="djx-analyze" data-act="analyzeAll" style="height:30px;font-size:10px">Analizar BPM de todo</button>
    </div>
    <div class="djx-list" id="djx-list"></div>
    <div class="djx-details" id="djx-details">Elige una canción con A o B para cargarla en un deck, o arrástrala sobre el deck.</div>
  </aside>
</div>
<div id="djx-toast" aria-live="polite"></div>
<div id="djx-help" role="dialog" aria-label="Atajos de teclado"><div class="card"><h3>Atajos del modo DJ</h3>
  <div class="grid">${SHORTCUTS.map(([t, k]) => `<div><span>${t}</span><kbd>${k}</kbd></div>`).join('')}</div>
  <p style="margin-top:10px;font-size:10px;opacity:.7">Consejos: arrastra canciones desde la biblioteca (o desde tu PC) hasta un deck · arrastra la onda ampliada para ajustar la posición · clic derecho en un hot cue lo borra.</p>
  <button type="button" class="djx-tbtn" data-act="help" style="margin-top:12px">Cerrar</button></div></div>`;
    wireUI(root);
    dj.built = true;
    refreshTheme();
}

/* ---------------------------------------------------------------- eventos */
const actions = {
    close: () => closeDJMode(),
    help: () => toggleHelp(),
    search: () => { const s = $('djx-search'); if (s) { s.focus(); s.scrollIntoView({ block: 'nearest' }); } },
    rec: () => toggleRec(),
    auto: () => {
        dj.auto = !dj.auto; updateAutoUI();
        toast(dj.auto ? 'AutoDJ activado: reproduce un deck y mezclará solo' : 'AutoDJ desactivado');
    },
    analyzeAll: () => analyzeAll(),
    bpmflip: s => {
        const d = dj.decks[s];
        if (!d.bpm) { toast('Este deck todavía no tiene BPM detectado'); return; }
        d.bpm = d.bpm < 100 ? d.bpm * 2 : d.bpm / 2;
        if (d.info) d.info.bpm = d.bpm;
        toast(`Deck ${U(s)}: BPM ajustado a ${d.bpm.toFixed(1)}`);
    },
    play: s => togglePlay(s),
    sync: s => syncDeck(s),
    brake: s => brake(s),
    key: (s, b) => { const d = dj.decks[s]; d.keylock = !d.keylock; b.classList.toggle('on', d.keylock); applyRate(d); },
    hot: (s, b) => hotCue(s, +b.dataset.i, false),
    loop: (s, b) => loopBeats(s, +b.dataset.beats),
    loopexit: s => exitLoop(s),
    mix: (s, b) => startMix(b.dataset.from, b.dataset.to),
    fx: (s, b) => {
        const k = b.dataset.fx;
        dj.fxOn[k] = !dj.fxOn[k]; b.classList.toggle('on', dj.fxOn[k]);
        ensureCtx(); applyFX();
    }
};

function toggleHelp(force) {
    const h = $('djx-help');
    if (h) h.classList.toggle('open', force === undefined ? !h.classList.contains('open') : force);
}

function wireUI(root) {
    root.addEventListener('click', e => {
        const b = e.target.closest('[data-act]');
        if (b && actions[b.dataset.act]) actions[b.dataset.act](b.dataset.side, b, e);
    });
    root.addEventListener('contextmenu', e => {
        const b = e.target.closest('[data-act="hot"]');
        if (b) { e.preventDefault(); hotCue(b.dataset.side, +b.dataset.i, true); }
    });
    root.addEventListener('pointerdown', e => {
        const b = e.target.closest('[data-hold]');
        if (!b) return;
        const s = b.dataset.side, k = b.dataset.hold;
        dj.hold = { s, k };
        if (k === 'cue') cueDown(s);
        else { const d = dj.decks[s]; d.bend = k === 'bend+' ? 0.05 : -0.05; applyRate(d); }
    });
    const release = () => {
        if (!dj.hold) return;
        const { s, k } = dj.hold; dj.hold = null;
        if (k === 'cue') cueUp(s);
        else { const d = dj.decks[s]; d.bend = 0; applyRate(d); }
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);

    $('djx-search').addEventListener('input', renderLibrary);
    $('djx-sort').addEventListener('change', renderLibrary);
    const curve = $('djx-curve'), fade = $('djx-fade'), x = $('djx-x');
    curve.value = dj.curve; fade.value = String(dj.fade);
    curve.addEventListener('change', () => { dj.curve = curve.value; applyCrossfader(); savePrefs(); });
    fade.addEventListener('change', () => { dj.fade = +fade.value; savePrefs(); });
    x.addEventListener('input', e => { if (e.isTrusted) dj.mixCancel = true; dj.vals.x = +x.value; applyCrossfader(); });
    x.addEventListener('dblclick', () => setCross(0.5));

    SIDES.forEach(s => {
        const d = dj.decks[s];
        d.ui = {
            ov: $('djx-ov-' + s), zoom: $('djx-zoom-' + s), time: $('djx-time-' + s), rem: $('djx-rem-' + s), seek: $('djx-seek-' + s),
            bpm: $('djx-bpm-' + s), pread: $('djx-pread-' + s), disc: $('djx-disc-' + s), beats: $('djx-beats-' + s),
            vu: $('djx-vu-' + s), pitch: $('djx-pitch-' + s), seeking: false
        };
        const u = d.ui;
        u.seek.addEventListener('pointerdown', () => { u.seeking = true; });
        u.seek.addEventListener('input', () => {
            if (d.audio && Number.isFinite(d.audio.duration)) d.audio.currentTime = u.seek.value / 1000 * d.audio.duration;
        });
        const stopSeek = () => { u.seeking = false; };
        u.seek.addEventListener('pointerup', stopSeek); u.seek.addEventListener('change', stopSeek);
        u.pitch.addEventListener('input', () => setPitch(d, +u.pitch.value));
        u.pitch.addEventListener('dblclick', () => setPitch(d, 0));
        $('djx-gain-' + s).addEventListener('input', e => { dj.vals[s].gain = +e.target.value; applyChannel(s); });

        const seekFromOverview = e => {
            if (!d.audio || !Number.isFinite(d.audio.duration)) return;
            const r = u.ov.getBoundingClientRect();
            d.audio.currentTime = clamp((e.clientX - r.left) / r.width, 0, 1) * d.audio.duration;
        };
        let ovDrag = false;
        u.ov.addEventListener('pointerdown', e => { ovDrag = true; u.ov.setPointerCapture(e.pointerId); seekFromOverview(e); });
        u.ov.addEventListener('pointermove', e => { if (ovDrag) seekFromOverview(e); });
        u.ov.addEventListener('pointerup', () => { ovDrag = false; });

        let zDrag = null;
        u.zoom.addEventListener('pointerdown', e => { if (!d.audio) return; zDrag = e.clientX; u.zoom.setPointerCapture(e.pointerId); });
        u.zoom.addEventListener('pointermove', e => {
            if (zDrag === null || !d.audio) return;
            const dx = e.clientX - zDrag; zDrag = e.clientX;
            d.audio.currentTime = clamp(d.audio.currentTime - dx / u.zoom.clientWidth * ZOOM_SECS, 0, d.audio.duration || 0);
        });
        const zEnd = () => { zDrag = null; };
        u.zoom.addEventListener('pointerup', zEnd); u.zoom.addEventListener('pointercancel', zEnd);

        const platter = $('djx-platter-' + s), disc = u.disc;
        platter.addEventListener('pointerdown', e => {
            if (!d.audio || !e.target.closest('.djx-disc')) return;
            const r = disc.getBoundingClientRect();
            d.scratch = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, ang: 0, v: 0, last: performance.now(), t: performance.now() };
            d.scratch.ang = Math.atan2(e.clientY - d.scratch.cy, e.clientX - d.scratch.cx);
            platter.setPointerCapture(e.pointerId); disc.classList.add('is-scratch');
        });
        platter.addEventListener('pointermove', e => {
            const sc = d.scratch, a = d.audio;
            if (!sc || !a) return;
            const ang = Math.atan2(e.clientY - sc.cy, e.clientX - sc.cx), now = performance.now();
            let da = ang - sc.ang;
            if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
            const dt = Math.max(1, now - sc.t) / 1000;
            sc.v = sc.v * 0.6 + (da / dt) * 0.4; sc.ang = ang; sc.t = sc.last = now;
            const base = 1 + d.pitch / 100, nominal = 3.49;
            if (!a.paused) a.playbackRate = clamp(sc.v >= 0 ? base * (1 + sc.v / nominal * 0.9) : base * (1 + sc.v / nominal), 0.0625, 3);
            else a.currentTime = clamp(a.currentTime + da / (2 * Math.PI) * 1.8, 0, a.duration || 0);
        });
        const endScratch = () => { if (d.scratch) { d.scratch = null; disc.classList.remove('is-scratch'); applyRate(d); } };
        platter.addEventListener('pointerup', endScratch); platter.addEventListener('pointercancel', endScratch);

        const deckEl = $('djx-deck-' + s);
        deckEl.addEventListener('dragover', e => { e.preventDefault(); deckEl.classList.add('is-drop'); });
        deckEl.addEventListener('dragleave', e => { if (!deckEl.contains(e.relatedTarget)) deckEl.classList.remove('is-drop'); });
        deckEl.addEventListener('drop', e => {
            e.preventDefault(); deckEl.classList.remove('is-drop');
            const idx = e.dataTransfer.getData('text/mp3a-track');
            if (idx !== '' && tracks[+idx]) { loadDeck(s, tracks[+idx]); return; }
            const f = [...e.dataTransfer.files].find(x => /^audio\//.test(x.type) || /\.(mp3|wav|ogg|m4a|flac|aac|opus|webm)$/i.test(x.name));
            if (f) loadDeck(s, { title: f.name.replace(/\.[^/.]+$/, ''), artist: 'Archivo suelto', genre: 'DJ', localFile: f });
            else toast('Suelta un archivo de audio o una canción de la biblioteca');
        });
    });

    root.querySelectorAll('[data-knob]').forEach(node => {
        const [side, name] = node.dataset.knob.split(':');
        const cfg = { min: +node.dataset.min, max: +node.dataset.max, def: +node.dataset.def, value: dj.vals[side][name] };
        cfg.onInput = v => {
            dj.vals[side][name] = v;
            if (side === 'g') {
                if (name === 'master' && dj.ctx) sp(dj.master.gain, v);
                if (name === 'fx') applyFX();
                savePrefs();
            } else applyChannel(side);
        };
        createKnob(node, cfg);
    });
    $('djx-fx-echo').classList.toggle('on', dj.fxOn.echo);
}

window.addEventListener('keydown', e => {
    if (!dj.open) return;
    const t = e.target;
    const typing = t instanceof HTMLElement && t.matches('input[type="search"], input[type="text"], textarea, select, [contenteditable="true"]');
    if (typing) { if (e.key === 'Escape') t.blur(); return; }
    e.stopImmediatePropagation();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') { e.preventDefault(); if ($('djx-help').classList.contains('open')) toggleHelp(false); else closeDJMode(); return; }
    const onButton = t instanceof HTMLElement && t.closest('button');
    const onRange = t instanceof HTMLInputElement && t.type === 'range';
    if (e.repeat && (k === 'x' || k === '.')) return;
    const map = {
        z: () => togglePlay('a'), '/': () => togglePlay('b'), x: () => cueDown('a'), '.': () => cueDown('b'),
        c: () => syncDeck('a'), ',': () => syncDeck('b'), q: () => loopBeats('a', 4), p: () => loopBeats('b', 4),
        '1': () => hotCue('a', 0), '2': () => hotCue('a', 1), '3': () => hotCue('a', 2), '4': () => hotCue('a', 3),
        '7': () => hotCue('b', 0), '8': () => hotCue('b', 1), '9': () => hotCue('b', 2), '0': () => hotCue('b', 3),
        t: () => actions.auto(), h: () => toggleHelp(), '?': () => toggleHelp(),
        e: () => $('djx-fx-echo').click(), r: () => $('djx-fx-rev').click(),
        arrowdown: () => setCross(0.5),
        enter: () => { if (!onButton) startMix(dj.vals.x < 0.5 ? 'a' : 'b', dj.vals.x < 0.5 ? 'b' : 'a'); }
    };
    if ((k === 'arrowleft' || k === 'arrowright') && !onRange) { dj.mixCancel = true; setCross(dj.vals.x + (k === 'arrowleft' ? -0.05 : 0.05)); e.preventDefault(); return; }
    if (map[k] && !(k === 'enter' && onButton)) { map[k](); if (k !== 'enter') e.preventDefault(); }
}, true);

window.addEventListener('keyup', e => {
    if (!dj.open) return;
    const k = e.key.toLowerCase();
    if (k === 'x') cueUp('a'); else if (k === '.') cueUp('b');
}, true);

/* ----------------------------------------------------------------- tema */
function refreshTheme() {
    const cs = getComputedStyle(document.body);
    dj.accent = (cs.getPropertyValue('--accent') || '#3b82f6').trim();
    SIDES.forEach(s => { dj.decks[s].ov = null; });
    const logo = $('dj-brand-logo');
    if (logo && typeof THEME_LOGOS !== 'undefined') logo.src = THEME_LOGOS[currentTheme] || THEME_LOGOS.default;
    const nm = $('dj-theme-name');
    if (nm && typeof DJ_THEME_NAMES !== 'undefined') nm.textContent = DJ_THEME_NAMES[currentTheme] || 'Oscuro';
}
new MutationObserver(() => { if (dj.built) refreshTheme(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

/* ------------------------------------------------------ abrir y cerrar */
function openDJMode() {
    const root = $('dj-mode');
    if (!dj.built) buildUI();
    try {
        if (typeof customAudioEl !== 'undefined' && customAudioEl) customAudioEl.pause();
        isPlaying = false; updatePlayUI();
    } catch (_) { /* el reproductor principal sigue como estaba */ }
    root.classList.add('is-open'); root.setAttribute('aria-hidden', 'false');
    dj.open = true;
    refreshTheme(); renderLibrary();
    if (dj.ctx && dj.ctx.state === 'suspended') dj.ctx.resume().catch(() => {});
    if (!dj.raf) dj.raf = requestAnimationFrame(loop);
}

function closeDJMode() {
    const root = $('dj-mode');
    if (dj.rec) dj.rec.mr.stop();
    dj.mixCancel = true; dj.cancelAll = true;
    SIDES.forEach(s => { const d = dj.decks[s]; d.braking = false; d.preview = false; if (d.audio) d.audio.pause(); syncPlayUI(s); });
    toggleHelp(false);
    dj.open = false;
    root.classList.remove('is-open'); root.setAttribute('aria-hidden', 'true');
    if (dj.ctx) dj.ctx.suspend().catch(() => {});
}

window.openDJMode = openDJMode;
window.closeDJMode = closeDJMode;
window.toggleDJLibrary = actions.search;
window.MP3ADJ = { state: dj, analyzeBuffer, detectTempo };
})();
