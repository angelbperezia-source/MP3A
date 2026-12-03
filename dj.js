/* ==========================================================================
   MP3 A — MODO DJ  (motor Web Audio)
   Requiere index.html (usa: tracks, currentTheme, THEME_LOGOS, DJ_THEME_NAMES,
   customAudioEl, isPlaying, updatePlayUI) y dj.css en la misma carpeta.
   ========================================================================== */
(() => {
'use strict';

const PPS = 200;                 // puntos de forma de onda por segundo
const ZOOM_SECS = 8;             // ventana de la onda ampliada
const DJ_API_URL = window.MP3A_DJ_API_URL || 'http://127.0.0.1:8000/api/analyze-dj';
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
    try { localStorage.setItem(PREF_KEY, JSON.stringify({ curve: dj.curve, fade: dj.fade, master: dj.vals.g.master, fx: dj.vals.g.fx, trans: dj.trans, repeat: dj.repeat, queue: dj.queue.filter(t => !t.__loose).map(trackKey) })); } catch (_) { /* sin almacenamiento */ }
};
const prefs = loadPrefs();

const trackKey = t => `${t.title || ''}|${t.artist || ''}`;
const TRANS = { fade: 'Suave', filter: 'Filtro', cut: 'Corte' };
const CUE_KEY = 'mp3a_dj_cues', LISTS_KEY = 'mp3a_dj_lists';
const readJSON = (k, fb) => { try { const v = JSON.parse(localStorage.getItem(k)); return v && typeof v === 'object' ? v : fb; } catch (_) { return fb; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* sin almacenamiento */ } };
const loadCue = t => (t && Number(readJSON(CUE_KEY, {})[trackKey(t)])) || 0;
function saveCue(t, sec) {
    if (!t) return;
    const m = readJSON(CUE_KEY, {});
    if (sec > 0.05) m[trackKey(t)] = Math.round(sec * 100) / 100; else delete m[trackKey(t)];
    writeJSON(CUE_KEY, m);
}
const isCompactMobile = () => window.matchMedia('(max-width: 640px) and (pointer: coarse)').matches;

/* Paletas de dibujo de cada tema (ondas, radar y fondos) */
const PAL = {
    default:   { ovw: 'rgba(255,255,255,.55)', wave: 'rgba(255,255,255,.85)', low: null, dim: 'rgba(0,0,0,.4)', head: '#fff', beat: 'rgba(255,255,255,.28)', bar: 'rgba(255,255,255,.7)', text: 'rgba(255,255,255,.7)', radar: null },
    retro:     { ovw: '#f4f4f4', wave: '#f4f4f4', low: '#ffcd75', dim: 'rgba(26,28,44,.6)', head: '#ff004d', beat: 'rgba(255,255,255,.25)', bar: '#ffffff', text: '#f4f4f4', radar: '#ffcd75', block: true },
    futbool:   { ovw: '#ffffff', wave: '#ffffff', low: '#38bdf8', dim: 'rgba(8,36,64,.5)', head: '#fde047', beat: 'rgba(255,255,255,.3)', bar: '#fde047', text: '#ffffff', radar: '#ffffff' },
    hacker:    { ovw: 'rgba(0,255,65,.45)', wave: 'rgba(0,255,65,.5)', low: '#00ff41', dim: 'rgba(0,0,0,.5)', head: '#b6ffc8', beat: 'rgba(0,255,65,.25)', bar: 'rgba(0,255,65,.8)', text: '#00ff41', radar: '#00ff41' },
    synthwave: { ovw: '#01cdfe', wave: '#01cdfe', low: '#ff71ce', dim: 'rgba(20,5,36,.55)', head: '#fffb96', beat: 'rgba(255,113,206,.35)', bar: '#fffb96', text: '#ff71ce', radar: '#ff71ce' },
    comic:     { ovw: '#0f172a', wave: '#0f172a', low: '#ef4444', dim: 'rgba(255,255,255,.6)', head: '#000', beat: 'rgba(0,0,0,.25)', bar: '#000', text: '#0f172a', radar: '#ef4444' }
};
const skinName = () => { const t = typeof currentTheme !== 'undefined' ? currentTheme : 'default'; return PAL[t] ? t : 'default'; };
const pal = () => PAL[skinName()];
function rgba(hex, a) {
    let m = String(hex).trim().replace('#', '');
    if (m.length === 3) m = m.split('').map(c => c + c).join('');
    if (!/^[0-9a-f]{6}$/i.test(m)) return `rgba(59,130,246,${a})`;
    const n = parseInt(m, 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
function specBands(spec, n) {
    const out = new Array(n).fill(0);
    if (!spec) return out;
    const max = Math.min(spec.length, 140);
    for (let i = 0; i < n; i++) {
        const a = Math.floor(Math.pow(i / n, 1.7) * (max - 2)) + 1;
        const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / n, 1.7) * (max - 2)) + 2);
        let s = 0; for (let k = a; k < b; k++) s += spec[k];
        out[i] = s / (b - a) / 255;
    }
    return out;
}


function newDeck(side) {
    return {
        side, audio: null, src: null, track: null, url: null, info: null, peaks: null, lows: null,
        bpm: 0, beatOffset: 0, pps: PPS, analyzing: false, pitch: 0, bend: 0, keylock: true, cue: 0,
        loop: { in: 0, out: 0, active: false, beats: 0 }, hot: [null, null, null, null],
        ov: null, ovKey: '', ui: {}, token: 0, scratch: null, preview: false, braking: false, level: 0, bass: 0
    };
}

const dj = {
    built: false, open: false, ctx: null, ch: {}, master: null, limiter: null, mAnalyser: null, mData: null,
    fx: null, fxOn: { echo: false, rev: false },
    decks: { a: newDeck('a'), b: newDeck('b') },
    vals: {
        a: { hi: 0, mid: 0, lo: 0, filt: 0, gain: 0.85 },
        b: { hi: 0, mid: 0, lo: 0, filt: 0, gain: 0.85 },
        g: { master: prefs.master ?? 0.85, fx: prefs.fx ?? 0.35 }, x: 0.5
    },
    curve: prefs.curve || 'smooth', fade: prefs.fade || 8,
    auto: false, autoBusy: false, mixing: false, mixCancel: false, lastAuto: 0, raf: 0,
    queue: [], pendingKeys: Array.isArray(prefs.queue) ? prefs.queue : [], repeat: prefs.repeat ?? true,
    trans: ['fade', 'filter', 'cut'].includes(prefs.trans) ? prefs.trans : 'fade', bad: new Set(), selTab: 'lib', preloading: false,
    preloadPromise: null, preloadTrack: null,
    accent: '#3b82f6', rec: null, selected: -1, lastCount: -1, analyzingAll: false, cancelAll: false, mLevel: 0, hold: null,
    mobileSeeking: false, mobileTrack: null, mobileLastSide: null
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
        c.vu = ctx.createAnalyser(); c.vu.fftSize = 1024;
        c.vuData = new Uint8Array(c.vu.fftSize); c.freqData = new Uint8Array(c.vu.frequencyBinCount);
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
    try {
        const form = new FormData();
        form.append('file', file, file.name);
        const response = await fetch(DJ_API_URL, { method: 'POST', body: form });
        if (response.ok) {
            const result = await response.json();
            if (result && result.peaks && result.bpm) return result;
        }
    } catch (_) { /* servidor Python no disponible: usar Pyodide */ }

    try {
        const result = await analyzeWithPyodide(audioBuf);
        if (result) return result;
    } catch (_) { /* Pyodide no disponible: usar motor JavaScript */ }

    return analyzeBuffer(audioBuf);
}

let pyodidePromise = null;

async function ensurePyodide() {
    if (window.loadPyodide) {
        if (!pyodidePromise) pyodidePromise = window.loadPyodide({
            indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'
        });
        return pyodidePromise;
    }

    await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js';
        script.onload = resolve;
        script.onerror = () => reject(new Error('No se pudo cargar Pyodide'));
        document.head.appendChild(script);
    });

    if (!pyodidePromise) pyodidePromise = window.loadPyodide({
        indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'
    });
    return pyodidePromise;
}

async function analyzeWithPyodide(audioBuf) {
    const base = await analyzeBuffer(audioBuf);
    if (!base) return null;

    const pyodide = await ensurePyodide();
    await pyodide.loadPackage('numpy');

    const channel = audioBuf.getChannelData(0);
    const fps = 100;
    const hop = Math.max(1, Math.round(audioBuf.sampleRate / fps));
    const energy = new Float32Array(Math.ceil(channel.length / hop));
    let index = 0;

    for (let start = 0; start < channel.length; start += hop) {
        let sum = 0;
        const end = Math.min(channel.length, start + hop);
        for (let i = start; i < end; i++) {
            sum += channel[i] * channel[i];
        }
        energy[index++] = Math.sqrt(sum / Math.max(1, end - start));
    }

    const energyProxy = pyodide.toPy(Array.from(energy));
    pyodide.globals.set('energy_values', energyProxy);
    const result = await pyodide.runPythonAsync(`
import numpy as np

energy = np.asarray(energy_values, dtype=np.float64)
if len(energy) < 200:
    result = {"bpm": 0.0, "beatOffset": 0.0}
else:
    energy = np.maximum(energy - np.mean(energy), 0)
    peak = float(np.max(energy))
    if peak <= 1e-9:
        result = {"bpm": 0.0, "beatOffset": 0.0}
    else:
        best_bpm = 0.0
        best_score = -1.0
        for bpm in np.arange(70.0, 180.25, 0.25):
            lag = round(60.0 * ${fps} / float(bpm))
            if lag <= 0 or lag >= len(energy):
                continue
            score = float(np.dot(energy[:-lag], energy[lag:]))
            prior = float(np.exp(-0.5 * ((np.log2(float(bpm) / 125.0) / 0.7) ** 2)))
            score *= prior
            if score > best_score:
                best_score = score
                best_bpm = float(bpm)

        beat_length = 60.0 / best_bpm if best_bpm else 0.0
        offset = 0.0
        if beat_length > 0:
            lag = max(1, round(beat_length * ${fps} * 0.75))
            local = energy
            best_index = 0
            for i in range(lag, len(local)):
                if local[i] >= local[i-lag] and local[i] > local[best_index]:
                    best_index = i
            offset = float((best_index / ${fps}) % beat_length)
        result = {"bpm": round(best_bpm, 2), "beatOffset": offset}
result
`);

    energyProxy.destroy();
    const pythonResult = result.toJs({ dict_converter: Object.fromEntries });
    result.destroy();

    if (pythonResult && pythonResult.bpm > 0) {
        base.bpm = pythonResult.bpm;
        base.beatOffset = pythonResult.beatOffset || 0;
    }
    return base;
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
    d.cue = d.info.cue || loadCue(track);
    if (d.cue && !d.info.cue) d.info.cue = d.cue;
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
    const deck = $('djx-deck-' + side);
    if (deck) deck.classList.toggle('is-playing', playing);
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
        try {
            await d.audio.play();
        } catch (_) {
            toast('El navegador bloqueó la reproducción. Pulsa de nuevo para continuar');
        }
    } else d.audio.pause();
}

function cueDown(side) {
    const d = dj.decks[side], a = d.audio;
    if (!a) return;
    ensureCtx();
    if (!a.paused) { a.pause(); a.currentTime = d.cue; return; }
    if (Math.abs(a.currentTime - d.cue) < 0.06) { d.preview = true; a.play().catch(() => {}); }
    else { d.cue = a.currentTime; d.info.cue = d.cue; saveCue(d.track, d.cue); toast(`Cue ${U(side)} guardado en ${fmt(d.cue)} · es el punto donde entra al mezclar`); }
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
const transSecs = () => (dj.trans === 'cut' ? 1.5 : dj.fade);

function animateCross(to, secs, onStep) {
    return new Promise(res => {
        const from = dj.vals.x, t0 = performance.now();
        dj.mixCancel = false;
        // setTimeout (no requestAnimationFrame) para que la mezcla siga con la pantalla apagada
        const step = () => {
            if (dj.mixCancel || !dj.open) { res(false); return; }
            const k = clamp((performance.now() - t0) / (secs * 1000), 0, 1);
            const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
            setCross(from + (to - from) * e);
            if (onStep) onStep(e);
            if (k >= 1) res(true); else setTimeout(step, 40);
        };
        step();
    });
}

function setFilt(s, v) {
    dj.vals[s].filt = v;
    const k = document.querySelector(`[data-knob="${s}:filt"]`);
    if (k && k._knob) k._knob.set(v, true);
    applyChannel(s);
}

function easePitchHome(d) {
    const a = d.audio, p0 = d.pitch;
    if (!a || Math.abs(p0) < 0.1) return;
    const t0 = performance.now(), D = isCompactMobile() ? 3000 : 12000;
    let last = p0;
    const id = setInterval(() => {
        if (d.audio !== a || a.paused || d.scratch || Math.abs(d.pitch - last) > 0.25) { clearInterval(id); return; }
        const k = clamp((performance.now() - t0) / D, 0, 1);
        setPitch(d, p0 * (1 - k)); last = d.pitch;
        if (k >= 1) clearInterval(id);
    }, 250);
}

async function startMix(from, to, secs = transSecs(), opts = {}) {
    if (dj.mixing) return false;
    const f = dj.decks[from], t = dj.decks[to];
    if (!t.audio) { toast(`Carga una canción en el deck ${U(to)} para mezclar`); return false; }
    dj.mixing = true;
    const sweep = dj.trans === 'filter';
    try {
        if (t.audio.paused) {
            if (t.cue > 0.5 && t.audio.currentTime < 0.5) t.audio.currentTime = t.cue;
            const both = () => f.audio && !f.audio.paused && f.bpm && t.bpm;
            if (f.audio && !f.audio.paused) syncDeck(to, true);
            if (sweep) setFilt(to, 0.8);
            await togglePlay(to);
            if (both() && !t.audio.paused) alignPhase(t, f);
        }
        toast(`Mezclando ${U(from)} → ${U(to)} (${secs} s)`);
        const ok = await animateCross(to === 'b' ? 1 : 0, secs, sweep ? e => { setFilt(from, -0.97 * e); setFilt(to, 0.8 * (1 - e)); } : null);
        const pause = ok && (dj.auto || opts.pause);
        if (pause && f.audio) { f.audio.pause(); f.audio.currentTime = f.cue || 0; }
        if (pause) easePitchHome(t);
        return ok;
    } finally {
        if (sweep) { setFilt(from, 0); setFilt(to, 0); }
        dj.mixing = false;
    }
}

/* ------------------------------------------------- cola / lista del set */
function nextInQueue(cur) {
    const q = dj.queue.length ? dj.queue : tracks;
    if (q.length < 2) return null;
    const i = q.indexOf(cur);
    for (let step = 1; step <= q.length; step++) {
        const j = i === -1 ? step - 1 : i + step;
        if (j >= q.length && !dj.repeat) return null;
        const t = q[j % q.length];
        if (t !== cur && !dj.bad.has(t)) return t;
    }
    return null;
}

function liveSide() {
    const [ga, gb] = xfGains(dj.vals.x);
    const playing = SIDES.filter(s => dj.decks[s].audio && !dj.decks[s].audio.paused);
    if (!playing.length) return null;
    return playing.sort((p, q) => (q === 'a' ? ga : gb) - (p === 'a' ? ga : gb))[0];
}

function activeSetSide() {
    const live = liveSide();
    if (live) { dj.mobileLastSide = live; return live; }
    const remembered = dj.mobileLastSide;
    if (remembered) {
        const d = dj.decks[remembered];
        if (d.track && d.audio && !d.audio.ended) return remembered;
    }
    return SIDES.find(s => {
        const d = dj.decks[s];
        return d.track && d.audio && !d.audio.ended;
    }) || null;
}

async function runAutoMix(live, nextTrack) {
    const to = other(live), t = dj.decks[to], f = dj.decks[live];
    const next = nextTrack || nextInQueue(f.track);
    if (!next) return false;
    if (dj.preloadPromise) {
        const preloadTrack = dj.preloadTrack;
        const loaded = await dj.preloadPromise;
        if (preloadTrack === next && !loaded) return false;
    }
    if (!(t.track === next && t.audio && t.audio.paused && t.audio.currentTime < Math.max(1, (t.cue || 0) + 1))) {
        if (!(await loadDeck(to, next))) { dj.bad.add(next); return false; }
    }
    return startMix(live, to, transSecs(), { pause: true });
}

function autoTick(now) {
    if (!dj.open || !dj.auto || dj.mixing || dj.autoBusy || now - dj.lastAuto < 400) return;
    dj.lastAuto = now;
    const live = liveSide();
    if (!live) {
        // un deck terminó sin mezcla (canción corta o falló la mezcla): sigue con la lista
        const ended = SIDES.find(s => dj.decks[s].audio && dj.decks[s].audio.ended);
        if (!ended) return;
        const nx = nextInQueue(dj.decks[ended].track), to = other(ended);
        if (!nx) { dj.auto = false; updateAutoUI(); toast('Fin de la lista: el set terminó'); return; }
        dj.autoBusy = true;
        (async () => {
            if (await loadDeck(to, nx)) { setCross(to === 'b' ? 1 : 0); await togglePlay(to); } else dj.bad.add(nx);
        })().finally(() => { dj.autoBusy = false; });
        return;
    }
    const f = dj.decks[live], dur = f.audio.duration;
    if (!Number.isFinite(dur)) return;
    const left = (dur - f.audio.currentTime) / (f.audio.playbackRate || 1);
    const next = nextInQueue(f.track);
    if (!next) {
        if (left < 1.5) {
            dj.auto = false; updateAutoUI();
            toast(!dj.queue.length && tracks.length < 2 ? 'AutoDJ necesita al menos 2 canciones en la biblioteca' : 'Fin de la lista: el set terminó');
        }
        return;
    }
    const idle = dj.decks[other(live)];
    if (left > transSecs() + 2) {
        // precarga y analiza la siguiente con tiempo para que el BPM esté listo al mezclar
        if (!(idle.track === next && idle.audio) && (!idle.audio || idle.audio.paused) && !dj.preloading) {
            dj.preloading = true;
            dj.preloadTrack = next;
            const preload = loadDeck(other(live), next)
                .then(ok => { if (!ok) dj.bad.add(next); return ok; })
                .finally(() => {
                    if (dj.preloadPromise === preload) {
                        dj.preloading = false;
                        dj.preloadPromise = null;
                        dj.preloadTrack = null;
                    }
                });
            dj.preloadPromise = preload;
        }
        return;
    }
    dj.autoBusy = true;
    runAutoMix(live, next).finally(() => { dj.autoBusy = false; });
}

function skipNext() {
    if (dj.mixing || dj.autoBusy) return;
    const live = liveSide();
    if (!live) { toast('No hay nada sonando'); return; }
    const next = nextInQueue(dj.decks[live].track);
    if (!next) { toast('No hay más canciones en la cola'); return; }
    dj.autoBusy = true;
    runAutoMix(live, next).finally(() => { dj.autoBusy = false; });
}

async function startSet() {
    if (!tracks.length && !dj.queue.length) { toast('Carga música desde "Biblioteca Local" para armar un set'); return; }
    if (!dj.queue.length) { dj.queue = tracks.slice(); queueChanged(); toast('La cola estaba vacía: uso toda la biblioteca'); }
    if (dj.queue.length < 2) toast('Con una sola canción no hay mezcla: agrega más a la cola');
    dj.mixCancel = true;
    await new Promise(r => setTimeout(r, 80));
    dj.mixCancel = false; dj.bad = new Set();
    SIDES.forEach(s => { const d = dj.decks[s]; if (d.audio) d.audio.pause(); });
    setCross(0);
    let started = null;
    for (const t of dj.queue) { if (await loadDeck('a', t)) { started = t; break; } dj.bad.add(t); }
    if (!started) { toast('No se pudo abrir ninguna canción de la cola'); return; }
    dj.auto = true; updateAutoUI();
    if (dj.decks.a.cue > 0.5 && dj.decks.a.audio) dj.decks.a.audio.currentTime = dj.decks.a.cue;
    await togglePlay('a');
    if (dj.selTab !== 'queue') actions.tab(null, { dataset: { tab: 'queue' } });
    toast(`Set iniciado · ${dj.queue.length} canciones · mezcla ${TRANS[dj.trans].toLowerCase()}`);
}

function addToQueue(t, at) {
    if (!t) return false;
    if (dj.queue.includes(t)) { toast('Esa canción ya está en la cola'); return false; }
    if (at === undefined || at >= dj.queue.length) dj.queue.push(t); else dj.queue.splice(Math.max(0, at), 0, t);
    queueChanged();
    return true;
}
function removeFromQueue(i) { dj.queue.splice(i, 1); queueChanged(); }
function moveInQueue(from, to) {
    if (to < 0 || to >= dj.queue.length || from === to) return;
    const [t] = dj.queue.splice(from, 1);
    dj.queue.splice(to, 0, t);
    queueChanged();
}
function queueChanged() { savePrefs(); renderLibrary(); }

function restoreQueue() {
    if (!tracks.length) return;
    if (dj.pendingKeys && dj.pendingKeys.length && !dj.queue.length) {
        dj.pendingKeys.forEach(k => { const t = tracks.find(x => trackKey(x) === k && !dj.queue.includes(x)); if (t) dj.queue.push(t); });
        dj.pendingKeys = [];
    }
    // si se recargó la biblioteca, vuelve a enlazar las canciones por título y artista
    if (dj.queue.some(t => !t.__loose && !tracks.includes(t))) {
        const fixed = [];
        dj.queue.forEach(t => {
            const m = t.__loose || tracks.includes(t) ? t : tracks.find(x => trackKey(x) === trackKey(t));
            if (m && !fixed.includes(m)) fixed.push(m);
        });
        dj.queue = fixed;
    }
}

function renderListSelect() {
    const sel = $('djx-lists');
    if (!sel) return;
    const lists = readJSON(LISTS_KEY, {}), names = Object.keys(lists).sort((a, b) => a.localeCompare(b, 'es'));
    sel.textContent = '';
    const first = document.createElement('option');
    first.value = ''; first.textContent = names.length ? 'Listas guardadas…' : 'Sin listas guardadas';
    sel.appendChild(first);
    names.forEach(n => { const o = document.createElement('option'); o.value = n; o.textContent = `${n} (${lists[n].length})`; sel.appendChild(o); });
    sel.value = dj.listName && lists[dj.listName] ? dj.listName : '';
}
function saveCurrentList() {
    const keys = dj.queue.filter(t => !t.__loose).map(trackKey);
    if (!keys.length) { toast('Arma primero la cola para poder guardarla'); return; }
    const name = (window.prompt('Nombre de la lista (si ya existe, se reemplaza):', dj.listName || '') || '').trim().slice(0, 40);
    if (!name) return;
    const lists = readJSON(LISTS_KEY, {});
    lists[name] = keys; writeJSON(LISTS_KEY, lists);
    dj.listName = name; renderListSelect();
    toast(`Lista "${name}" guardada (${keys.length} canciones)`);
}
function loadSavedList(name) {
    const keys = readJSON(LISTS_KEY, {})[name];
    if (!keys) return;
    const next = [], missing = [];
    keys.forEach(k => { const t = tracks.find(x => trackKey(x) === k && !next.includes(x)); if (t) next.push(t); else missing.push(k); });
    if (!next.length) { toast('No encontré esas canciones en tu biblioteca actual'); return; }
    dj.queue = next; dj.listName = name; dj.pendingKeys = [];
    queueChanged();
    toast(`Lista "${name}": ${next.length} canciones` + (missing.length ? ` · faltan ${missing.length} en la biblioteca` : ''));
}
function deleteSavedList() {
    const sel = $('djx-lists'), name = sel && sel.value;
    if (!name) { toast('Elige una lista guardada para borrarla'); return; }
    if (!window.confirm(`¿Borrar la lista "${name}"?`)) return;
    const lists = readJSON(LISTS_KEY, {});
    delete lists[name]; writeJSON(LISTS_KEY, lists);
    if (dj.listName === name) dj.listName = '';
    renderListSelect(); toast('Lista borrada');
}

function queueAction(act) {
    const q = dj.queue;
    if (act === 'clear') { q.length = 0; toast('Cola vaciada'); }
    else if (act === 'shuffle') { for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; } toast('Cola mezclada al azar'); }
    else if (act === 'bpm') { q.sort((x, y) => ((x.__dj && x.__dj.bpm) || 999) - ((y.__dj && y.__dj.bpm) || 999)); toast('Cola ordenada por BPM (las no analizadas van al final)'); }
    else if (act === 'all') { tracks.forEach(t => { if (!q.includes(t)) q.push(t); }); toast(`${q.length} canciones en la cola`); }
    else if (act === 'repeat') { dj.repeat = !dj.repeat; toast(dj.repeat ? 'La lista se repite al terminar' : 'La lista termina al final'); }
    queueChanged();
}

function toggleViz(force) {
    dj.viz = typeof force === 'boolean' ? force : !dj.viz;
    const root = $('dj-mode'), v = $('djx-viz');
    root.classList.toggle('viz', dj.viz);
    if (v) { v.hidden = !dj.viz; v.classList.remove('idle'); }
    dj.vizT = performance.now();
    if (dj.viz) { toggleThemeSettings(false); toggleHelp(false); }
    try {
        if (dj.viz && root.requestFullscreen && !document.fullscreenElement) root.requestFullscreen().catch(() => {});
        else if (!dj.viz && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    } catch (_) { /* pantalla completa no disponible */ }
    if (dj.viz) toast('Modo visualizador · doble clic o Esc para salir');
}

function updateViz() {
    const v = $('djx-viz');
    if (!v || !dj.viz) return;
    const side = activeSetSide(), d = side && dj.decks[side], a = d && d.audio, tr = d && d.track;
    const put = (id, txt) => { const n = $(id); if (n && n.textContent !== txt) n.textContent = txt; };
    put('djx-viz-title', tr ? (tr.title || 'Sin título') : 'Sin música sonando');
    put('djx-viz-artist', tr ? (tr.artist || '') : 'Carga una canción o inicia el set');
    const next = tr && dj.auto ? nextInQueue(tr) : null;
    put('djx-viz-next', next ? 'Sigue: ' + (next.title || 'Sin título') : '');
    const playing = !!(a && !a.paused && !a.ended);
    if (playing) dj.vizAngle = ((dj.vizAngle || 0) + 1.6 * (a.playbackRate || 1)) % 360;
    const disc = $('djx-viz-disc');
    if (disc) disc.style.transform = `rotate(${(dj.vizAngle || 0).toFixed(1)}deg)`;
    const dur = a && Number.isFinite(a.duration) ? a.duration : 0, bar = $('djx-viz-bar');
    if (bar) bar.style.width = dur ? (a.currentTime / dur * 100).toFixed(1) + '%' : '0%';
    const icon = $('djx-viz-playicon');
    if (icon) { const cls = 'fa-solid ' + (playing ? 'fa-pause' : 'fa-play'); if (icon.className !== cls) icon.className = cls; }
    const idle = performance.now() - dj.vizT > 4000;
    if (v.classList.contains('idle') !== idle) v.classList.toggle('idle', idle);
}

function drawVizSpectrum(g, w, h, spec) {
    const P = pal(), skin = skinName(), n = w < 600 ? 32 : 72, b = specBands(spec, n), gap = skin === 'retro' ? 4 : 3;
    const bw = (w - gap * (n + 1)) / n, base = h - 16, maxH = h * 0.42;
    for (let i = 0; i < n; i++) {
        const x = gap + i * (bw + gap), bh = Math.max(4, b[i] * maxH);
        if (skin === 'retro') {
            for (let y = 0; y < bh; y += 12) { g.fillStyle = y < maxH * 0.5 ? '#38b764' : y < maxH * 0.8 ? '#ffcd75' : '#b13e53'; g.fillRect(x, base - y - 10, bw, 10); }
            continue;
        }
        const gr = g.createLinearGradient(0, base - bh, 0, base);
        gr.addColorStop(0, P.head); gr.addColorStop(1, P.low || dj.accent);
        g.fillStyle = gr; g.fillRect(x, base - bh, bw, bh);
        if (skin === 'comic') { g.strokeStyle = '#000'; g.lineWidth = 2; g.strokeRect(x, base - bh, bw, bh); }
    }
}

function updateAutoUI() {
    const b = $('djx-auto'), s = $('djx-set');
    if (b) b.classList.toggle('on', dj.auto);
    if (s) s.classList.toggle('on', dj.auto);
    const mobileSet = $('djx-mobile-set');
    if (mobileSet) {
        mobileSet.classList.toggle('on', dj.auto);
        mobileSet.textContent = dj.auto ? 'SET ACTIVO' : 'INICIAR SET';
    }
}

function updateMobileUI() {
    const player = $('djx-mobile-player');
    if (!player) return;
    const side = activeSetSide(), d = side && dj.decks[side], a = d && d.audio;
    const track = d && d.track;
    const playing = !!(a && !a.paused && !a.ended);
    const title = $('djx-mobile-title'), artist = $('djx-mobile-artist'), cover = $('djx-mobile-cover');
    if (dj.mobileTrack !== track) {
        dj.mobileTrack = track || null;
        if (title) title.textContent = track ? (track.title || 'Sin título') : 'Tu música, en un solo lugar';
        if (artist) artist.textContent = track ? (track.artist || 'MP3 A DJ') : 'Carga música y comienza tu SET automático';
        if (cover) cover.alt = track ? (track.title || 'Portada de la canción') : 'MP3 A DJ';
    }
    const status = $('djx-mobile-status');
    if (status) status.textContent = dj.auto
        ? (playing ? 'AUTO DJ EN MARCHA' : 'AUTO DJ PAUSADO')
        : (playing ? 'REPRODUCIENDO' : 'SET DETENIDO');
    const play = $('djx-mobile-play');
    if (play) {
        const icon = play.querySelector('i');
        if (icon) icon.className = 'fa-solid ' + (playing ? 'fa-pause' : 'fa-play');
        play.setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
    }
    const queueCount = $('djx-mobile-qcount');
    if (queueCount) queueCount.textContent = String(dj.queue.length);
    const seek = $('djx-mobile-seek');
    const duration = a && Number.isFinite(a.duration) ? a.duration : 0;
    if (seek) {
        seek.disabled = !duration;
        if (!dj.mobileSeeking) seek.value = duration ? String(Math.round(a.currentTime / duration * 1000)) : '0';
    }
    const elapsed = $('djx-mobile-elapsed'), remaining = $('djx-mobile-remaining');
    if (elapsed) elapsed.textContent = fmt(a ? a.currentTime : 0);
    if (remaining) remaining.textContent = '-' + fmt(duration ? Math.max(0, duration - a.currentTime) : 0);
}

async function playMobileTrack(track, side) {
    if (!track || !side) return;
    if (dj.mixing || dj.autoBusy) return;
    const d = dj.decks[side];
    if (d.audio && !d.audio.paused && !d.audio.ended) {
        dj.autoBusy = true;
        try { await runAutoMix(side, track); }
        finally { dj.autoBusy = false; }
        return;
    }
    if (await loadDeck(side, track)) {
        setCross(side === 'b' ? 1 : 0);
        await togglePlay(side);
    }
}

function mobileSkipNext() {
    const side = activeSetSide();
    if (!side) { toast('No hay nada sonando'); return; }
    const next = nextInQueue(dj.decks[side].track);
    if (!next) { toast('No hay más canciones en la cola'); return; }
    return playMobileTrack(next, side);
}

function mobileSkipPrevious() {
    const side = activeSetSide();
    if (!side) { toast('No hay nada sonando'); return; }
    const d = dj.decks[side], a = d.audio;
    if (a && a.currentTime > 3) { a.currentTime = 0; return; }
    const q = dj.queue.length ? dj.queue : tracks, index = q.indexOf(d.track);
    const previous = index > 0 ? q[index - 1] : dj.repeat ? q[q.length - 1] : null;
    if (!previous || previous === d.track) { toast('No hay una canción anterior en la cola'); return; }
    return playMobileTrack(previous, side);
}

function stopMobilePlayback() {
    dj.auto = false;
    dj.mixCancel = true;
    updateAutoUI();
    SIDES.forEach(s => {
        const d = dj.decks[s];
        if (d.audio) {
            d.audio.pause();
            d.audio.currentTime = 0;
        }
        syncPlayUI(s);
    });
    setCross(0);
    updateMobileUI();
}

function markQueue(cur, next) {
    const key = (cur ? tracks.indexOf(cur) : -1) + '|' + (next ? tracks.indexOf(next) : -1) + '|' + dj.queue.length;
    if (dj.mk === key) return;
    dj.mk = key;
    const rows = document.querySelectorAll('#djx-qlist .djx-qrow');
    rows.forEach((r, i) => {
        const t = dj.queue[i];
        r.classList.toggle('now', !!cur && t === cur);
        r.classList.toggle('next', !!next && t === next);
        const n = r.querySelector('.n');
        if (n) n.textContent = cur && t === cur ? '♪' : String(i + 1);
    });
}

function updateSetBar(now) {
    const live = liveSide(), f = live && dj.decks[live];
    const cur = f ? f.track : null, next = cur ? nextInQueue(cur) : null;
    markQueue(cur, dj.auto ? next : null);
    updateMobileUI();
    const bar = $('djx-setbar');
    if (!bar) return;
    if (bar.hidden === dj.auto) bar.hidden = !dj.auto;
    if (!dj.auto) return;
    const put = (id, v) => { const n = $(id); if (n && n.textContent !== v) n.textContent = v; };
    const a = f && f.audio, dur = a && Number.isFinite(a.duration) ? a.duration : 0;
    const left = dur ? (dur - a.currentTime) / (a.playbackRate || 1) : 0;
    const q = dj.queue.length ? dj.queue : tracks, idx = cur ? q.indexOf(cur) + 1 : 0;
    put('djx-sb-pos', idx ? `${idx}/${q.length}` : '');
    put('djx-sb-now', cur ? (cur.title || 'Sin título') : 'Esperando…');
    put('djx-sb-next', dj.mixing ? 'mezclando…' : next ? (next.title || 'Sin título') : (cur ? 'fin de la lista' : '—'));
    put('djx-sb-eta', next && !dj.mixing && dur ? 'mezcla en ' + fmt(Math.max(0, left - transSecs())) : '');
    const p = $('djx-sb-prog');
    if (p && dur) p.style.width = (a.currentTime / dur * 100).toFixed(1) + '%';
    if ('mediaSession' in navigator && cur && dj.msKey !== trackKey(cur)) {
        dj.msKey = trackKey(cur);
        try { navigator.mediaSession.metadata = new MediaMetadata({ title: cur.title || 'Sin título', artist: cur.artist || 'MP3 A DJ', album: 'MP3 A DJ · Set', artwork: [{ src: './app-icon-512.png', sizes: '512x512', type: 'image/png' }] }); } catch (_) { /* sin media session */ }
    }
}

/* ------------------------------------------------------------ grabación */
function releaseRecording(rec) {
    if (rec.processor) {
        rec.processor.onaudioprocess = null;
        rec.processor.disconnect();
        dj.limiter.disconnect(rec.processor);
    }
    if (rec.silence) rec.silence.disconnect();
    rec.worker.terminate();
    if (dj.rec === rec) dj.rec = null;
    updateRecUI();
}

function stopRecording(rec) {
    if (rec.stopping) return;
    rec.stopping = true;
    rec.active = false;
    if (rec.processor) {
        rec.processor.onaudioprocess = null;
        rec.processor.disconnect();
        dj.limiter.disconnect(rec.processor);
        rec.silence.disconnect();
        rec.processor = rec.silence = null;
    }
    updateRecUI();
    rec.worker.postMessage({ type: 'finish' });
}

function toggleRec() {
    if (dj.rec) { stopRecording(dj.rec); return; }
    const ctx = ensureCtx();
    if (!ctx.createScriptProcessor) { toast('Este navegador no permite grabar la mezcla en MP3'); return; }
    if (![8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000].includes(ctx.sampleRate)) {
        toast(`Frecuencia de audio no compatible con MP3: ${ctx.sampleRate} Hz`);
        return;
    }

    const worker = new Worker('./dj-mp3-encoder-worker.js');
    const rec = { worker, processor: null, silence: null, active: false, stopping: false, t0: 0 };
    dj.rec = rec;
    updateRecUI();
    worker.onmessage = event => {
        const message = event.data;
        if (dj.rec !== rec) return;
        if (message.type === 'ready') {
            if (rec.stopping) return;
            const processor = ctx.createScriptProcessor(4096, 2, 2);
            const silence = ctx.createGain();
            silence.gain.value = 0;
            processor.onaudioprocess = audioEvent => {
                if (dj.rec !== rec || rec.stopping) return;
                const input = audioEvent.inputBuffer;
                const left = new Float32Array(input.getChannelData(0));
                const right = input.numberOfChannels > 1
                    ? new Float32Array(input.getChannelData(1))
                    : new Float32Array(left);
                worker.postMessage({ type: 'samples', left, right }, [left.buffer, right.buffer]);
            };
            rec.processor = processor;
            rec.silence = silence;
            dj.limiter.connect(processor);
            processor.connect(silence);
            silence.connect(ctx.destination);
            rec.active = true;
            rec.t0 = Date.now();
            updateRecUI();
            toast('Grabando la mezcla en MP3…');
        } else if (message.type === 'done') {
            releaseRecording(rec);
            if (!message.buffer || !message.buffer.byteLength) {
                toast('No se generó audio MP3 para guardar');
                return;
            }
            const url = URL.createObjectURL(new Blob([message.buffer], { type: 'audio/mpeg' }));
            const a = document.createElement('a');
            const now = new Date(), p = n => String(n).padStart(2, '0');
            a.href = url; a.download = `MP3A-DJ-mix-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.mp3`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            toast('Mezcla MP3 guardada en tus descargas');
        } else if (message.type === 'error') {
            releaseRecording(rec);
            console.error('No se pudo codificar la mezcla MP3:', message.error);
            toast('No se pudo codificar la mezcla en MP3');
        }
    };
    worker.onerror = event => {
        if (dj.rec !== rec) return;
        releaseRecording(rec);
        console.error('Falló el codificador de MP3:', event.message);
        toast('Falló el codificador de MP3');
    };
    worker.postMessage({ type: 'start', sampleRate: ctx.sampleRate, bitrate: 192 });
}

function updateRecUI() {
    const b = $('djx-rec');
    if (!b) return;
    b.classList.toggle('on', !!dj.rec);
    b.querySelector('span').textContent = !dj.rec ? 'REC'
        : dj.rec.active ? 'REC ' + fmt((Date.now() - dj.rec.t0) / 1000)
            : dj.rec.stopping ? 'MP3…' : 'PREP…';
}

/* ------------------------------------------------------------- biblioteca */
function loadToFree(t) {
    const target = !dj.decks.a.audio ? 'a' : !dj.decks.b.audio ? 'b' : (dj.decks.a.audio.paused ? 'a' : 'b');
    return loadDeck(target, t);
}

function dropOnQueue(e, at) {
    const q = e.dataTransfer.getData('text/mp3a-q'), tr = e.dataTransfer.getData('text/mp3a-track');
    if (q !== '') { moveInQueue(+q, at === undefined ? dj.queue.length - 1 : at); return; }
    if (tr !== '' && tracks[+tr]) { addToQueue(tracks[+tr], at); return; }
    const files = [...e.dataTransfer.files].filter(x => /^audio\//.test(x.type) || /\.(mp3|wav|ogg|m4a|flac|aac|opus|webm)$/i.test(x.name));
    if (files.length) {
        files.forEach(f => dj.queue.push({ title: f.name.replace(/\.[^/.]+$/, ''), artist: 'Archivo suelto', genre: 'DJ', localFile: f, __loose: true }));
        queueChanged();
    }
}

function renderQueue() {
    const box = $('djx-qlist');
    if (!box) return;
    const cnt = $('djx-qcount');
    if (cnt) cnt.textContent = String(dj.queue.length);
    const info = $('djx-qinfo');
    if (info) {
        const known = dj.queue.filter(t => t.__dj && t.__dj.duration);
        const total = known.reduce((s, t) => s + t.__dj.duration, 0);
        info.textContent = dj.queue.length
            ? `${dj.queue.length} ${dj.queue.length === 1 ? 'canción' : 'canciones'}${known.length ? ' · ' + fmt(total) + (known.length < dj.queue.length ? '+' : '') : ''}`
            : 'Cola vacía';
    }
    const rep = $('djx-q-repeat');
    if (rep) rep.classList.toggle('on', dj.repeat);
    const keep = box.scrollTop, cues = readJSON(CUE_KEY, {});
    box.textContent = '';
    dj.mk = null;
    if (!dj.queue.length) {
        box.appendChild(el('p', 'djx-empty', 'La cola está vacía. Pulsa "+" en una canción de la biblioteca, arrástrala hasta aquí o usa "TODA". El set las mezcla solo, en este orden.'));
        return;
    }
    dj.queue.forEach((t, i) => {
        const row = el('div', 'djx-qrow');
        row.draggable = true;
        row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/mp3a-q', String(i)); e.dataTransfer.effectAllowed = 'move'; });
        row.addEventListener('dragover', e => { e.preventDefault(); row.classList.add('drop'); });
        row.addEventListener('dragleave', () => row.classList.remove('drop'));
        row.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); row.classList.remove('drop'); dropOnQueue(e, i); });
        row.addEventListener('dblclick', () => loadToFree(t));
        const txt = el('div', 't');
        const enter = cues[trackKey(t)];
        txt.append(el('b', '', t.title || 'Sin título'), el('small', '', (t.artist || '') + (enter ? ` · entra en ${fmt(enter)}` : '')));
        const bpm = el('div', 'bpm', t.__dj && t.__dj.bpm ? t.__dj.bpm.toFixed(0) : '—');
        const mk = (cls, label, title, fn) => {
            const b = el('button', cls, label); b.type = 'button'; b.title = title;
            b.addEventListener('click', e => { e.stopPropagation(); fn(); });
            return b;
        };
        row.append(el('span', 'n', String(i + 1)), txt, bpm,
            mk('up', '▲', 'Subir', () => moveInQueue(i, i - 1)),
            mk('dn', '▼', 'Bajar', () => moveInQueue(i, i + 1)),
            mk('rm', '✕', 'Quitar de la cola', () => removeFromQueue(i)));
        box.appendChild(row);
    });
    box.scrollTop = keep;
}

function renderLibrary() {
    restoreQueue();
    renderQueue();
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
        const inQ = dj.queue.includes(t);
        const row = el('div', 'djx-row' + (dj.selected === i ? ' sel' : '') + (dj.decks.a.track === t ? ' in-a' : '') + (dj.decks.b.track === t ? ' in-b' : '') + (inQ ? ' in-q' : ''));
        row.draggable = true;
        row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/mp3a-track', String(i)); e.dataTransfer.effectAllowed = 'copy'; });
        row.addEventListener('click', () => { dj.selected = i; showDetails(i); renderLibrary(); });
        row.addEventListener('dblclick', () => loadToFree(t));
        const txt = el('div', 't');
        txt.append(el('b', '', t.title || 'Sin título'), el('small', '', t.artist || ''));
        const bpm = el('div', 'bpm', t.__dj && t.__dj.bpm ? t.__dj.bpm.toFixed(0) : '—');
        const bq = el('button', 'q' + (inQ ? ' in' : ''), inQ ? '✓' : '+'), ba = el('button', 'a', 'A'), bb = el('button', 'b', 'B');
        bq.type = ba.type = bb.type = 'button';
        bq.title = inQ ? 'Quitar de la cola del set' : 'Agregar a la cola del set';
        bq.addEventListener('click', e => { e.stopPropagation(); if (inQ) removeFromQueue(dj.queue.indexOf(t)); else addToQueue(t); });
        ba.addEventListener('click', e => { e.stopPropagation(); loadDeck('a', t); });
        bb.addEventListener('click', e => { e.stopPropagation(); loadDeck('b', t); });
        row.append(el('span', 'grip', '⋮⋮'), txt, bpm, bq, ba, bb);
        list.appendChild(row);
    });
    list.scrollTop = keep;
}

async function handleDJLibraryUpload(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files || []).filter(file =>
        /^audio\//.test(file.type) || /\.(mp3|wav|ogg|m4a|flac|aac|opus|webm)$/i.test(file.name)
    );
    input.value = '';
    if (!files.length) { toast('Selecciona uno o más archivos de audio para la biblioteca DJ'); return; }
    if (typeof ingestLocalAudioEntries !== 'function') {
        console.error('No está disponible la carga de archivos a la biblioteca local');
        toast('No se pudo abrir la biblioteca de música');
        return;
    }
    try {
        await ingestLocalAudioEntries(files, 'Biblioteca DJ', false);
        renderLibrary();
    } catch (error) {
        console.error('No se pudieron cargar archivos en la biblioteca DJ:', error);
        toast('No se pudieron cargar los archivos de música');
    }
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

function drawRadar(d, now) {
    const cv = d.ui.radar;
    if (!cv) return;
    if (skinName() !== 'hacker') {
        if (d.ui.radarVisible) {
            const context = cv.getContext('2d');
            context.setTransform(1, 0, 0, 1, 0, 0);
            context.clearRect(0, 0, cv.width, cv.height);
            d.ui.radarVisible = false;
        }
        return;
    }
    if (now - (d.ui.radarTime || 0) < 30) return;
    d.ui.radarTime = now;
    const width = cv.clientWidth, height = cv.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
    if (cv.width !== pixelWidth || cv.height !== pixelHeight) { cv.width = pixelWidth; cv.height = pixelHeight; }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    d.ui.radarVisible = true;
    const skin = skinName(), P = PAL[skin];
    const cx = width / 2, cy = height / 2, radius = Math.min(width, height) * 0.48;
    const color = P.radar || dj.accent;
    const beatLength = d.bpm ? 60 / d.bpm : 0;
    const phase = beatLength && d.audio
        ? (((d.audio.currentTime - d.beatOffset) % beatLength) + beatLength) % beatLength / beatLength
        : (now / 3200) % 1;
    const angle = phase * Math.PI * 2 - Math.PI / 2;

    g.save();
    g.translate(cx, cy);
    g.strokeStyle = color;
    g.lineWidth = skin === 'comic' ? 2.2 : 0.7;
    g.globalAlpha = skin === 'hacker' ? 0.24 : skin === 'comic' ? 0.5 : 0.16;
    [0.34, 0.62, 0.92].forEach(scale => {
        g.beginPath();
        if (skin === 'retro') g.rect(-radius * scale, -radius * scale, radius * scale * 2, radius * scale * 2);
        else g.arc(0, 0, radius * scale, 0, Math.PI * 2);
        g.stroke();
    });
    g.beginPath();
    g.moveTo(-radius, 0); g.lineTo(radius, 0);
    g.moveTo(0, -radius); g.lineTo(0, radius);
    g.stroke();

    g.globalAlpha = 0.3 + d.bass * 0.35;
    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, radius, angle - 0.34, angle);
    g.closePath();
    if (skin === 'synthwave') {
        const gr = g.createRadialGradient(0, 0, 0, 0, 0, radius);
        gr.addColorStop(0, '#01cdfe'); gr.addColorStop(1, '#ff71ce');
        g.fillStyle = gr;
    } else g.fillStyle = color;
    g.fill();

    g.globalAlpha = 0.9;
    g.lineWidth = skin === 'comic' ? 3 : 1.2;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    g.stroke();

    if (d.bass > 0.05) {
        const pulseRadius = radius * (0.72 + d.bass * 0.23);
        const pingX = Math.cos(angle) * pulseRadius, pingY = Math.sin(angle) * pulseRadius;
        g.globalAlpha = Math.min(0.9, d.bass);
        g.beginPath();
        if (skin === 'retro') g.rect(pingX - 3, pingY - 3, 6 + d.bass * 4, 6 + d.bass * 4);
        else g.arc(pingX, pingY, 2 + d.bass * 4, 0, Math.PI * 2);
        g.fillStyle = color;
        g.shadowColor = color;
        g.shadowBlur = skin === 'comic' || skin === 'retro' ? 0 : 12;
        g.fill();
    }
    g.restore();
}

/* ------------------------------------------- fondos y efectos por tema */
const BG = {}, FG = {};

BG.default = (g, w, h, now, lvl, bass, spec, st) => {
    if (!st.orbs) st.orbs = Array.from({ length: 14 }, () => ({ x: Math.random(), y: Math.random(), r: 50 + Math.random() * 100, s: 0.00004 + Math.random() * 0.00008, p: Math.random() * 6.28 }));
    const col = dj.accent;
    st.orbs.forEach(o => {
        const x = (o.x + Math.sin(now * o.s + o.p) * 0.08) * w, y = (o.y + Math.cos(now * o.s * 1.3 + o.p) * 0.08) * h, r = o.r * (1 + bass * 0.45);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, rgba(col, 0.15 + lvl * 0.12)); gr.addColorStop(1, rgba(col, 0));
        g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    });
    const n = Math.max(20, Math.floor(w / 26)), b = specBands(spec, n), bw = w / n;
    g.fillStyle = rgba(col, 0.2);
    for (let i = 0; i < n; i++) { const bh = 5 + b[i] * h * 0.2; g.fillRect(i * bw + 2, h - bh, bw - 4, bh); }
};

BG.retro = (g, w, h, now, lvl, bass, spec, st) => {
    const px = 4;
    if (!st.stars) st.stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), s: 1 + Math.floor(Math.random() * 3), v: 0.01 + Math.random() * 0.04 }));
    st.stars.forEach(s => {
        s.y += s.v * 0.12 * (1 + bass * 3);
        if (s.y > 1) { s.y = 0; s.x = Math.random(); }
        g.fillStyle = s.s === 3 ? '#ffcd75' : s.s === 2 ? '#73eff7' : '#94b0c2';
        const z = s.s > 2 ? px * 2 : px;
        g.fillRect(Math.floor(s.x * w / px) * px, Math.floor(s.y * h / px) * px, z, z);
    });
    const cols = Math.max(10, Math.floor(w / 24)), b = specBands(spec, cols), cw = w / cols, bh = 8;
    for (let i = 0; i < cols; i++) {
        const n = Math.round(b[i] * 12);
        for (let k = 0; k < n; k++) {
            g.fillStyle = k < 6 ? '#38b764' : k < 9 ? '#ffcd75' : '#b13e53';
            g.fillRect(Math.floor(i * cw) + 3, h - (k + 1) * (bh + 2), Math.floor(cw) - 6, bh);
        }
    }
};

BG.futbool = (g, w, h, now, lvl, bass, spec, st) => {
    const sw = w / 9;
    for (let i = 0; i < 9; i++) { g.fillStyle = i % 2 ? 'rgba(255,255,255,.07)' : 'rgba(56,189,248,.11)'; g.fillRect(i * sw, 0, sw, h); }
    g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 2;
    g.strokeRect(w * 0.03, h * 0.06, w * 0.94, h * 0.88);
    g.beginPath(); g.moveTo(w / 2, h * 0.06); g.lineTo(w / 2, h * 0.94); g.stroke();
    g.beginPath(); g.arc(w / 2, h / 2, Math.min(w, h) * (0.15 + bass * 0.012), 0, Math.PI * 2); g.stroke();
    const gr = g.createRadialGradient(w / 2, 0, 0, w / 2, 0, h * 0.8);
    gr.addColorStop(0, 'rgba(253,224,71,' + (0.1 + lvl * 0.1) + ')'); gr.addColorStop(1, 'rgba(253,224,71,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    const n = Math.max(24, Math.floor(w / 22)), b = specBands(spec, n), bw = w / n;
    g.fillStyle = 'rgba(255,255,255,.2)';
    for (let i = 0; i < n; i++) { const bh = 4 + b[i] * h * 0.18; g.beginPath(); g.arc(i * bw + bw / 2, h - bh, bw * 0.28, 0, 6.3); g.fill(); g.fillRect(i * bw + bw / 2 - 1, h - bh, 2, bh); }
};

BG.hacker = (g, w, h, now, pulse, bass, spec, st) => {
    const grid = 42, drift = (now * 0.018) % grid;
    g.strokeStyle = `rgba(0,255,65,${0.07 + pulse * 0.1})`; g.lineWidth = 1;
    for (let x = 0; x < w; x += grid) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let y = -grid + drift; y < h; y += grid) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    if (!st.rain) st.rain = Array.from({ length: Math.ceil(w / 22) }, () => ({ y: Math.random() * h, v: 1.5 + Math.random() * 3.5 }));
    g.font = '14px "Fira Code", monospace';
    const chars = '01アイウエオカキクケコ<>/{}$#=+*';
    st.rain.forEach((c, i) => {
        c.y += c.v * (1 + bass * 2.2);
        if (c.y > h + 90) { c.y = -20; c.v = 1.5 + Math.random() * 3.5; }
        for (let k = 0; k < 6; k++) {
            g.fillStyle = `rgba(0,255,65,${k === 0 ? 0.55 + bass * 0.3 : 0.22 - k * 0.032})`;
            g.fillText(chars[(i * 7 + k * 13 + Math.floor(now / 140)) % chars.length], i * 22, c.y - k * 15);
        }
    });
    const scanY = (now * 0.07) % h, glow = g.createLinearGradient(0, scanY - 18, 0, scanY + 18);
    glow.addColorStop(0, 'rgba(0,255,65,0)'); glow.addColorStop(0.5, `rgba(0,255,65,${0.05 + pulse * 0.14})`); glow.addColorStop(1, 'rgba(0,255,65,0)');
    g.fillStyle = glow; g.fillRect(0, scanY - 18, w, 36);
};

BG.synthwave = (g, w, h, now, lvl, bass, spec, st) => {
    const hz = h * 0.58;
    const sky = g.createLinearGradient(0, 0, 0, hz);
    sky.addColorStop(0, 'rgba(20,5,36,0)'); sky.addColorStop(0.6, 'rgba(120,20,120,.28)'); sky.addColorStop(1, 'rgba(255,62,157,.4)');
    g.fillStyle = sky; g.fillRect(0, 0, w, hz);
    const sr = Math.min(w, h) * (0.2 + bass * 0.03), sx = w / 2, sy = hz - sr * 0.5;
    const sg = g.createLinearGradient(0, sy - sr, 0, sy + sr);
    sg.addColorStop(0, 'rgba(255,241,118,.9)'); sg.addColorStop(1, 'rgba(255,50,150,.9)');
    g.save(); g.beginPath(); g.arc(sx, sy, sr, 0, Math.PI * 2); g.clip();
    g.fillStyle = sg; g.fillRect(sx - sr, sy - sr, sr * 2, sr * 2);
    g.fillStyle = '#1a0630';
    for (let i = 0; i < 7; i++) g.fillRect(sx - sr, sy + sr * (0.02 + i * 0.14), sr * 2, 2 + i * 1.7);
    g.restore();
    if (!st.mtn) { st.mtn = []; for (let i = 0; i <= 16; i++) st.mtn.push(0.04 + Math.abs(Math.sin(i * 1.9) * Math.cos(i * 0.7)) * 0.16); }
    g.fillStyle = '#12041f'; g.beginPath(); g.moveTo(0, hz);
    st.mtn.forEach((m, i) => g.lineTo(i / 16 * w, hz - m * h));
    g.lineTo(w, hz); g.closePath(); g.fill();
    g.fillStyle = '#12041f'; g.fillRect(0, hz, w, h - hz);
    const off = (now * 0.00035 * (1 + lvl * 2)) % 1;
    g.lineWidth = 1.2; g.strokeStyle = `rgba(255,113,206,${0.32 + lvl * 0.3})`;
    for (let i = 0; i < 14; i++) {
        const k = (i + off) / 14, y = hz + (h - hz) * k * k;
        g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    }
    g.strokeStyle = `rgba(1,205,254,${0.28 + lvl * 0.3})`;
    for (let k = -12; k <= 12; k++) { g.beginPath(); g.moveTo(w / 2 + k * w * 0.012, hz); g.lineTo(w / 2 + k * w * 0.16, h); g.stroke(); }
    g.strokeStyle = 'rgba(255,113,206,.8)'; g.beginPath(); g.moveTo(0, hz); g.lineTo(w, hz); g.stroke();
};

BG.comic = (g, w, h, now, lvl, bass, spec, st) => {
    const cx = w / 2, cy = h / 2, R = Math.hypot(w, h), n = 28;
    g.save(); g.translate(cx, cy); g.rotate(now * 0.00005);
    g.fillStyle = 'rgba(239,68,68,.12)';
    for (let i = 0; i < n; i += 2) { g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, R, i * 2 * Math.PI / n, (i + 1) * 2 * Math.PI / n); g.closePath(); g.fill(); }
    g.restore();
    const step = 26; g.fillStyle = 'rgba(15,23,42,.14)';
    for (let y = 0, row = 0; y < h + step; y += step, row++) {
        for (let x = row % 2 ? step / 2 : 0; x < w + step; x += step) {
            const r = (1 - Math.hypot(x - w * 0.1, y - h * 0.95) / R) * (5 + bass * 3);
            if (r > 0.7) { g.beginPath(); g.arc(x, y, r, 0, 6.3); g.fill(); }
        }
    }
};

FG.futbool = (g, w, h, now, bass, st) => {
    st.conf = st.conf || [];
    if (bass > 0.6 && now - (st.last || 0) > 300) {
        st.last = now;
        const cols = ['#ffffff', '#38bdf8', '#fde047'];
        for (let i = 0; i < 20 && st.conf.length < 200; i++) st.conf.push({ x: Math.random() * w, y: -10, vx: (Math.random() - 0.5) * 1.6, vy: 1.8 + Math.random() * 2.6, r: Math.random() * 6.3, vr: (Math.random() - 0.5) * 0.3, c: cols[i % 3], s: 4 + Math.random() * 5 });
    }
    st.conf = st.conf.filter(p => p.y < h + 20);
    st.conf.forEach(p => {
        p.x += p.vx; p.y += p.vy; p.r += p.vr;
        g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c; g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); g.restore();
    });
};

FG.comic = (g, w, h, now, bass, st) => {
    st.pops = st.pops || [];
    if (bass > 0.62 && now - (st.last || 0) > 420) {
        st.last = now;
        const words = ['POW!', 'BAM!', 'ZAP!', 'BOOM!', 'WOW!', 'YEAH!'], cols = ['#fde047', '#ef4444', '#38bdf8', '#ffffff'];
        st.pops.push({ t: now, x: w * (0.08 + Math.random() * 0.84), y: h * (0.2 + Math.random() * 0.6), txt: words[Math.floor(Math.random() * words.length)], rot: (Math.random() - 0.5) * 0.6, c: cols[Math.floor(Math.random() * cols.length)] });
        if (st.pops.length > 4) st.pops.shift();
    }
    st.pops = st.pops.filter(p => now - p.t < 900);
    st.pops.forEach(p => {
        const k = (now - p.t) / 900, sc = k < 0.25 ? 0.4 + k / 0.25 * 0.9 : 1.3 - (k - 0.25) * 0.3;
        g.save(); g.globalAlpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
        g.translate(p.x, p.y); g.rotate(p.rot); g.scale(sc, sc);
        g.font = '900 46px Bangers, Impact, cursive'; g.textAlign = 'center'; g.lineJoin = 'round';
        g.lineWidth = 9; g.strokeStyle = '#000'; g.strokeText(p.txt, 3, 3); g.strokeText(p.txt, 0, 0);
        g.fillStyle = p.c; g.fillText(p.txt, 0, 0);
        g.restore();
    });
};

FG.retro = (g, w, h, now, bass, st) => {
    st.stars = st.stars || [];
    const STAR = ['..#..', '.###.', '#####', '.###.', '.#.#.'];
    if (bass > 0.6 && now - (st.last || 0) > 320) {
        st.last = now;
        for (let i = 0; i < 4 && st.stars.length < 30; i++) st.stars.push({ x: Math.random() * w, y: h + 10, vy: 2 + Math.random() * 2.5, c: ['#ffcd75', '#73eff7', '#ff004d', '#a7f070'][i % 4] });
    }
    st.stars = st.stars.filter(s => s.y > -20);
    st.stars.forEach(s => {
        s.y -= s.vy;
        STAR.forEach((row, ry) => [...row].forEach((c, rx) => { if (c === '#') { g.fillStyle = s.c; g.fillRect(Math.floor(s.x / 4) * 4 + rx * 4, Math.floor(s.y / 4) * 4 + ry * 4, 4, 4); } }));
    });
};

FG.synthwave = (g, w, h, now, bass, st) => {
    st.rings = st.rings || [];
    if (bass > 0.6 && now - (st.last || 0) > 380) { st.last = now; st.rings.push({ t: now, c: st.rings.length % 2 ? '#01cdfe' : '#ff71ce' }); if (st.rings.length > 5) st.rings.shift(); }
    st.rings = st.rings.filter(r => now - r.t < 1100);
    st.rings.forEach(r => {
        const k = (now - r.t) / 1100;
        g.globalAlpha = (1 - k) * 0.55; g.strokeStyle = r.c; g.lineWidth = 3 * (1 - k) + 1;
        g.shadowColor = r.c; g.shadowBlur = 14;
        g.beginPath(); g.arc(w / 2, h * 0.5, k * Math.hypot(w, h) * 0.5, 0, 6.3); g.stroke();
    });
    g.globalAlpha = 1; g.shadowBlur = 0;
};

FG.hacker = (g, w, h, now, bass, st) => {
    if (bass > 0.62 && now - (st.last || 0) > 450) { st.last = now; st.glitch = { t: now, bars: Array.from({ length: 3 }, () => ({ y: Math.random() * h, h: 6 + Math.random() * 22, dx: (Math.random() - 0.5) * 40 })) }; }
    if (st.glitch && now - st.glitch.t < 160) {
        st.glitch.bars.forEach(b => { g.fillStyle = 'rgba(0,255,65,.10)'; g.fillRect(b.dx, b.y, w, b.h); g.fillStyle = 'rgba(0,255,255,.07)'; g.fillRect(-b.dx, b.y + b.h, w, 2); });
    }
};

function sizeLayer(cv, maxDpr) {
    const width = cv.clientWidth, height = cv.clientHeight;
    if (!width || !height) return null;
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    const pw = Math.round(width * dpr), ph = Math.round(height * dpr);
    const resized = cv.width !== pw || cv.height !== ph;
    if (resized) { cv.width = pw; cv.height = ph; }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    return { g, width, height, resized };
}

function drawBackground(now) {
    const cv = $('djx-cyber-canvas');
    if (!cv || now - (dj.bgT || 0) < 33) return;
    dj.bgT = now;
    const L = sizeLayer(cv, 1.5);
    if (!L) return;
    const skin = skinName();
    if (L.resized || !dj.bg || dj.bg.skin !== skin) dj.bg = { skin };
    let spec = null;
    if (dj.mAnalyser) {
        if (!dj.mFreq) dj.mFreq = new Uint8Array(dj.mAnalyser.frequencyBinCount);
        dj.mAnalyser.getByteFrequencyData(dj.mFreq); spec = dj.mFreq;
    }
    const bassNow = spec ? clamp((spec[1] + spec[2] + spec[3] + spec[4]) / 4 / 200, 0, 1) : 0;
    dj.bgBass = Math.max(bassNow, (dj.bgBass || 0) * 0.85);
    (BG[skin] || BG.default)(L.g, L.width, L.height, now, dj.mLevel, dj.bgBass, spec, dj.bg);
    if (dj.viz && spec) drawVizSpectrum(L.g, L.width, L.height, spec);
}

function drawForeground(now) {
    const cv = $('djx-fx-canvas');
    if (!cv) return;
    const skin = skinName(), fn = FG[skin];
    if (!fn) {
        if (dj.fgSkin !== skin) { dj.fgSkin = skin; dj.fg = {}; cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); }
        return;
    }
    if (now - (dj.fgT || 0) < 33) return;
    dj.fgT = now;
    const L = sizeLayer(cv, 1.25);
    if (!L) return;
    if (dj.fgSkin !== skin) { dj.fgSkin = skin; dj.fg = {}; }
    fn(L.g, L.width, L.height, now, dj.bgBass || 0, dj.fg);
}

function paintOverview(g, d, w, h) {
    const P = pal(), n = d.peaks.length, mid = h / 2, step = P.block ? 3 : 1;
    for (let x = 0; x < w; x += step) {
        const i0 = Math.floor(x / w * n), i1 = Math.max(i0 + 1, Math.floor((x + step) / w * n));
        let pk = 0, lw = 0;
        for (let i = i0; i < i1 && i < n; i++) { if (d.peaks[i] > pk) pk = d.peaks[i]; if (d.lows[i] > lw) lw = d.lows[i]; }
        const bw = P.block ? step - 1 : 1;
        g.fillStyle = P.ovw; g.fillRect(x, mid - pk * mid * 0.95, bw, pk * mid * 1.9);
        g.fillStyle = P.low || dj.accent; g.fillRect(x, mid - lw * mid * 0.95, bw, lw * mid * 1.9);
    }
}

function drawOverview(d) {
    const cv = d.ui.ov, g = cv.getContext('2d'), P = pal();
    fitCanvas(cv);
    const w = cv.width, h = cv.height, a = d.audio;
    g.clearRect(0, 0, w, h);
    if (!a) return;
    const dur = Number.isFinite(a.duration) ? a.duration : (d.info && d.info.duration) || 0;
    if (d.peaks) {
        const key = `${w}x${h}|${dj.accent}|${skinName()}|${d.peaks.length}`;
        if (!d.ov || d.ovKey !== key) {
            d.ov = document.createElement('canvas'); d.ov.width = w; d.ov.height = h;
            paintOverview(d.ov.getContext('2d'), d, w, h); d.ovKey = key;
        }
        g.drawImage(d.ov, 0, 0);
    } else {
        g.fillStyle = P.text; g.font = `${Math.round(h * 0.4)}px sans-serif`; g.textBaseline = 'middle';
        g.fillText(d.analyzing ? 'Analizando…' : 'Sin análisis', 8, h / 2);
    }
    if (!dur) return;
    const x = a.currentTime / dur * w;
    g.fillStyle = P.dim; g.fillRect(0, 0, x, h);
    d.hot.forEach((t, i) => { if (t !== null) { g.fillStyle = HOT_COLORS[i]; g.fillRect(t / dur * w - 1, 0, 3, h * 0.45); } });
    if (d.loop.active) { g.fillStyle = 'rgba(255,255,255,.25)'; g.fillRect(d.loop.in / dur * w, 0, (d.loop.out - d.loop.in) / dur * w, h); }
    g.fillStyle = P.head; g.fillRect(x - 1, 0, 2, h);
}

function drawZoom(d) {
    const cv = d.ui.zoom, g = cv.getContext('2d'), P = pal();
    fitCanvas(cv);
    const w = cv.width, h = cv.height, mid = h / 2, a = d.audio;
    g.clearRect(0, 0, w, h);
    if (!a) { g.fillStyle = P.beat; g.fillRect(0, mid - 1, w, 2); return; }
    const now = a.currentTime, half = ZOOM_SECS / 2, t0 = now - half, dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = P.block ? Math.max(5, Math.round(5 * dpr)) : Math.max(2, Math.round(2 * dpr));
    const q = v => (P.block ? Math.ceil(v * 8) / 8 : v);
    if (d.peaks) {
        const n = d.peaks.length;
        for (let x = 0; x < w; x += bw) {
            const i0 = Math.floor((t0 + x / w * ZOOM_SECS) * d.pps), i1 = Math.max(i0, Math.floor((t0 + (x + bw) / w * ZOOM_SECS) * d.pps));
            if (i1 < 0 || i0 >= n) continue;
            let pk = 0, lw = 0;
            for (let i = Math.max(0, i0); i <= i1 && i < n; i++) { if (d.peaks[i] > pk) pk = d.peaks[i]; if (d.lows[i] > lw) lw = d.lows[i]; }
            pk = q(pk); lw = q(lw);
            g.globalAlpha = x < w / 2 ? 0.45 : 1;
            g.fillStyle = P.wave; g.fillRect(x, mid - pk * mid * 0.92, bw - 1, pk * mid * 1.84);
            g.fillStyle = P.low || dj.accent; g.fillRect(x, mid - lw * mid * 0.92, bw - 1, lw * mid * 1.84);
        }
        g.globalAlpha = 1;
        if (d.bpm) {
            const bl = 60 / d.bpm;
            for (let k = Math.ceil((t0 - d.beatOffset) / bl); ; k++) {
                const t = d.beatOffset + k * bl;
                if (t > now + half) break;
                if (t < 0) continue;
                const x = (t - t0) / ZOOM_SECS * w;
                g.fillStyle = k % 4 === 0 ? P.bar : P.beat;
                g.fillRect(x, 0, k % 4 === 0 ? 2 : 1, h);
            }
        }
    } else {
        g.fillStyle = P.text; g.font = `${Math.round(h * 0.28)}px sans-serif`; g.textBaseline = 'middle';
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
    g.fillStyle = P.head; g.shadowColor = P.head; g.shadowBlur = 8; g.fillRect(w / 2 - 1, 0, 2, h); g.shadowBlur = 0;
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
    if (dj.ctx && dj.ch[s]) {
        const channel = dj.ch[s];
        d.level = meterLevel(channel.vu, channel.vuData, d.level);
        u.vu.style.transform = `scaleY(${Math.min(1, d.level * 1.1).toFixed(3)})`;
        channel.vu.getByteFrequencyData(channel.freqData);
        let bassTotal = 0;
        for (let i = 1; i < 5; i++) bassTotal += channel.freqData[i];
        const bassNow = clamp((bassTotal / 4) / 170, 0, 1);
        d.bass = Math.max(bassNow, d.bass * 0.82);
    }
    drawRadar(d, now);
    drawOverview(d); drawZoom(d);
}

function loop(now) {
    if (!dj.open) { dj.raf = 0; return; }
    dj.raf = requestAnimationFrame(loop);
    if (isCompactMobile()) {
        SIDES.forEach(s => {
            const d = dj.decks[s], a = d.audio;
            if (a && d.loop.active && a.currentTime >= d.loop.out - 0.008) a.currentTime = d.loop.in;
        });
    } else {
        SIDES.forEach(s => updateDeck(s, now));
        if (dj.ctx) {
            dj.mLevel = meterLevel(dj.mAnalyser, dj.mData, dj.mLevel);
            $('djx-vu-m').style.transform = `scaleY(${Math.min(1, dj.mLevel * 1.1).toFixed(3)})`;
        }
    }
    drawBackground(now); drawForeground(now);
    const p = Math.round(dj.mLevel * 20) / 20;
    if (p !== dj.pp) { dj.pp = p; dj.root.style.setProperty('--pulse', String(p)); }
    if (now - (dj.sbT || 0) > 250) { dj.sbT = now; updateSetBar(now); }
    if (dj.viz) updateViz();
    if (dj.rec) updateRecUI();
    if (dj.lastCount !== tracks.length) renderLibrary();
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
    ['Mezclar hacia el otro deck', 'Enter'], ['AutoDJ', 'T'], ['Iniciar / detener el set', 'S'], ['Modo visualizador', 'V'], ['Siguiente de la cola', 'N'], ['Eco / Reverb', 'E / R'], ['Ayuda / Cerrar', 'H / Esc']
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
      <canvas class="djx-radar" id="djx-radar-${s}" aria-hidden="true"></canvas>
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
    dj.root = root;
    root.innerHTML = `
<header class="djx-header">
  <div class="djx-brand"><div class="djx-logo"><img id="dj-brand-logo" src="./ICONO NEW.jpg" alt=""></div>
    <div><b>MP3 A <span style="color:var(--accent)">DJ</span></b><small>Mesa de mezclas · Tema activo: <span id="dj-theme-name">Oscuro</span> · <span id="djx-engine-status" class="djx-engine-status">Comprobando Python</span></small></div></div>
  <div class="djx-tools">
    <button type="button" class="djx-tbtn set" id="djx-set" data-act="set" title="Set automático: reproduce y mezcla solo tu cola, como un reproductor (S)"><i class="fa-solid fa-circle-play"></i> <span>SET</span></button>
    <button type="button" class="djx-tbtn" id="djx-auto" data-act="auto" title="AutoDJ: cuando termina la canción mezcla con la siguiente de la cola (T)"><i class="fa-solid fa-wand-magic-sparkles"></i> AutoDJ</button>
    <button type="button" class="djx-tbtn rec" id="djx-rec" data-act="rec" title="Grabar la mezcla"><i class="fa-solid fa-circle"></i> <span>REC</span></button>
    <button type="button" class="djx-tbtn" data-act="viz" title="Modo visualizador a pantalla completa (V)"><i class="fa-solid fa-expand"></i> <span>VISUAL</span></button>
    <button type="button" class="djx-tbtn" data-act="search"><i class="fa-solid fa-music"></i> Biblioteca</button>
    <button type="button" class="djx-tbtn" data-act="help" aria-label="Atajos de teclado">?</button>
    <button type="button" class="djx-tbtn djx-settings-btn" id="djx-settings" data-act="settings" aria-label="Configuración de tema" aria-controls="djx-theme-settings" aria-expanded="false" title="Cambiar tema"><i class="fa-solid fa-gear"></i></button>
    <button type="button" class="djx-tbtn" data-act="close" aria-label="Cerrar modo DJ"><i class="fa-solid fa-xmark"></i></button>
  </div>
  <section class="djx-theme-settings" id="djx-theme-settings" aria-label="Configuración del tema" hidden>
    <h3>Elegir tema</h3>
    <div class="djx-theme-options" role="group" aria-label="Temas disponibles">
      ${Object.entries(DJ_THEME_NAMES).map(([theme, name]) => `<button type="button" class="djx-theme-option" data-act="theme" data-theme="${theme}" aria-pressed="${theme === skinName()}">${name}</button>`).join('')}
    </div>
  </section>
  <nav class="djx-mobile-tabs" aria-label="Vista del modo DJ">
    <button type="button" class="djx-mobile-tab" data-act="mobileview" data-view="a">DECK A</button>
    <button type="button" class="djx-mobile-tab" data-act="mobileview" data-view="mixer">MIXER</button>
    <button type="button" class="djx-mobile-tab" data-act="mobileview" data-view="b">DECK B</button>
  </nav>
</header>
<div class="djx-cyber-bg" aria-hidden="true"><canvas id="djx-cyber-canvas"></canvas></div>
<canvas class="djx-fx-layer" id="djx-fx-canvas" aria-hidden="true"></canvas>
<main class="djx-mobile-player" id="djx-mobile-player" aria-label="Reproductor DJ">
  <div class="djx-mobile-top">
    <span id="djx-mobile-status">SET DETENIDO</span>
    <button type="button" class="djx-mobile-library-button" data-act="mobile-library" aria-label="Abrir biblioteca y cola">
      <i class="fa-solid fa-music"></i> Biblioteca <b id="djx-mobile-qcount">0</b>
    </button>
  </div>
  <div class="djx-mobile-art">
    <img id="djx-mobile-cover" src="./app-icon-512.png" alt="MP3 A DJ">
    <div class="djx-mobile-radar" aria-hidden="true"><i></i><b></b></div>
  </div>
  <div class="djx-mobile-track">
    <h1 id="djx-mobile-title">Tu música, en un solo lugar</h1>
    <p id="djx-mobile-artist">Carga música y comienza tu SET automático</p>
  </div>
  <div class="djx-mobile-progress">
    <input id="djx-mobile-seek" type="range" min="0" max="1000" value="0" aria-label="Posición de la canción" disabled>
    <div><span id="djx-mobile-elapsed">00:00</span><span id="djx-mobile-remaining">-00:00</span></div>
  </div>
  <div class="djx-mobile-controls" aria-label="Controles del reproductor">
    <button type="button" data-act="mobile-previous" aria-label="Canción anterior" title="Anterior"><i class="fa-solid fa-backward-step"></i></button>
    <button type="button" id="djx-mobile-play" class="play" data-act="mobile-play" aria-label="Reproducir" title="Reproducir o pausar"><i class="fa-solid fa-play"></i></button>
    <button type="button" data-act="mobile-stop" aria-label="Detener" title="Detener"><i class="fa-solid fa-stop"></i></button>
    <button type="button" data-act="mobile-next" aria-label="Siguiente canción" title="Siguiente"><i class="fa-solid fa-forward-step"></i></button>
  </div>
  <button type="button" id="djx-mobile-set" class="djx-mobile-set" data-act="mobile-set">INICIAR SET</button>
</main>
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
  <div class="djx-setbar" id="djx-setbar" hidden>
    <span class="tag"><i class="fa-solid fa-circle-play"></i> SET <em id="djx-sb-pos"></em></span>
    <span class="now"><small>AHORA</small><b id="djx-sb-now">—</b></span>
    <span class="next"><small>SIGUE</small><b id="djx-sb-next">—</b></span>
    <span class="eta" id="djx-sb-eta"></span>
    <button type="button" class="djx-tbtn" data-act="skip" title="Mezclar ya con la siguiente (N)"><i class="fa-solid fa-forward-step"></i></button>
    <button type="button" class="djx-tbtn" data-act="set" title="Detener el set (S)"><i class="fa-solid fa-stop"></i></button>
    <div class="prog"><i id="djx-sb-prog"></i></div>
  </div>
  <aside class="djx-library" aria-label="Biblioteca y cola del set">
    <div class="djx-side"><h4>Biblioteca local</h4>
      <button type="button" class="djx-tbtn djx-mobile-library-close" data-act="mobile-library-close"><i class="fa-solid fa-arrow-left"></i> Volver al reproductor</button>
      <input class="djx-input" id="djx-search" type="search" placeholder="Buscar...">
      <select class="djx-select" id="djx-sort"><option value="list">Orden: lista</option><option value="name">Nombre A-Z</option><option value="bpm">Por BPM</option></select>
      <button type="button" class="djx-tbtn" data-act="upload" style="height:30px;font-size:10px"><i class="fa-solid fa-upload"></i> Cargar música</button>
      <input id="djx-upload" type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.aac,.opus,.webm" multiple hidden>
      <button type="button" class="djx-tbtn" id="djx-analyze" data-act="analyzeAll" style="height:30px;font-size:10px">Analizar BPM de todo</button>
      <button type="button" class="djx-tbtn" data-act="qact" data-q="all" style="height:30px;font-size:10px" title="Agrega toda la biblioteca a la cola del set">+ Toda a la cola</button>
    </div>
    <div class="djx-listwrap">
      <div class="djx-tabs" role="tablist">
        <button type="button" class="djx-tab on" data-act="tab" data-tab="lib" role="tab">BIBLIOTECA</button>
        <button type="button" class="djx-tab" id="djx-tab-q" data-act="tab" data-tab="queue" role="tab">COLA DEL SET <em id="djx-qcount">0</em></button>
      </div>
      <div class="djx-list" id="djx-list"></div>
      <div class="djx-qpane" id="djx-qpane" hidden>
        <div class="djx-qtools">
          <button type="button" class="djx-tbtn djx-qgo" data-act="set" title="Empieza por la primera de la cola y mezcla todo solo (S)"><i class="fa-solid fa-play"></i> INICIAR SET</button>
          <button type="button" class="djx-tbtn" data-act="qact" data-q="shuffle" title="Mezclar el orden al azar"><i class="fa-solid fa-shuffle"></i></button>
          <button type="button" class="djx-tbtn" data-act="qact" data-q="bpm" title="Ordenar por BPM de menor a mayor"><span>BPM</span> <i class="fa-solid fa-arrow-up-1-9"></i></button>
          <button type="button" class="djx-tbtn" id="djx-q-repeat" data-act="qact" data-q="repeat" title="Repetir la lista al terminar"><i class="fa-solid fa-repeat"></i></button>
          <button type="button" class="djx-tbtn" data-act="qact" data-q="clear" title="Vaciar la cola"><i class="fa-solid fa-trash"></i></button>
          <select class="djx-select" id="djx-trans" title="Estilo de transición entre canciones"><option value="fade">Mezcla suave</option><option value="filter">Barrido de filtro</option><option value="cut">Corte rápido</option></select>
          <select class="djx-select" id="djx-lists" title="Listas guardadas: elige una para cargarla"></select>
          <button type="button" class="djx-tbtn" data-act="qsave" title="Guardar la cola actual como lista con nombre"><i class="fa-solid fa-floppy-disk"></i></button>
          <button type="button" class="djx-tbtn" data-act="qdel" title="Borrar la lista guardada elegida"><i class="fa-solid fa-xmark"></i></button>
          <span class="djx-qinfo" id="djx-qinfo">Cola vacía</span>
        </div>
        <div class="djx-list djx-qlist" id="djx-qlist"></div>
      </div>
    </div>
    <div class="djx-details" id="djx-details">Elige una canción con A o B para cargarla en un deck, o arrástrala sobre el deck.</div>
  </aside>
</div>
<div class="djx-viz" id="djx-viz" hidden>
  <div class="djx-disc djx-viz-disc" id="djx-viz-disc"></div>
  <div class="djx-viz-info">
    <small>SONANDO AHORA</small>
    <h2 id="djx-viz-title">—</h2>
    <p id="djx-viz-artist"></p>
    <p class="next" id="djx-viz-next"></p>
  </div>
  <div class="djx-viz-prog"><i id="djx-viz-bar"></i></div>
  <div class="djx-viz-btns">
    <button type="button" class="djx-tbtn" data-act="vizplay" aria-label="Reproducir o pausar"><i class="fa-solid fa-play" id="djx-viz-playicon"></i></button>
    <button type="button" class="djx-tbtn" data-act="skip" aria-label="Siguiente canción"><i class="fa-solid fa-forward-step"></i></button>
    <button type="button" class="djx-tbtn" data-act="viz" aria-label="Salir del visualizador"><i class="fa-solid fa-compress"></i> SALIR</button>
  </div>
</div>
<div id="djx-toast" aria-live="polite"></div>
<div id="djx-help" role="dialog" aria-label="Atajos de teclado"><div class="card"><h3>Atajos del modo DJ</h3>
  <div class="grid">${SHORTCUTS.map(([t, k]) => `<div><span>${t}</span><kbd>${k}</kbd></div>`).join('')}</div>
  <p style="margin-top:10px;font-size:10px;opacity:.7">Consejos: arrastra canciones desde la biblioteca (o desde tu PC) hasta un deck · arrastra la onda ampliada para ajustar la posición · clic derecho en un hot cue lo borra.</p>
  <button type="button" class="djx-tbtn" data-act="help" style="margin-top:12px">Cerrar</button></div></div>`;
    wireUI(root);
    dj.built = true;
    refreshTheme();
    // el set sigue mezclando aunque la pantalla se apague (los temporizadores siguen, requestAnimationFrame no)
    setInterval(() => { const n = performance.now(); autoTick(n); if (document.hidden && dj.open) updateSetBar(n); }, 500);
}

/* ---------------------------------------------------------------- eventos */
const actions = {
    close: () => closeDJMode(),
    help: () => toggleHelp(),
    settings: () => toggleThemeSettings(),
    theme: (s, b) => {
        if (!PAL[b.dataset.theme] || typeof setTheme !== 'function') return;
        setTheme(b.dataset.theme);
        toggleThemeSettings(false);
    },
    search: () => { const s = $('djx-search'); if (s) { s.focus(); s.scrollIntoView({ block: 'nearest' }); } },
    'mobile-library': () => { const root = $('dj-mode'); if (root) root.classList.add('mobile-library-open'); },
    'mobile-library-close': () => { const root = $('dj-mode'); if (root) root.classList.remove('mobile-library-open'); },
    'mobile-set': () => {
        if (dj.auto) {
            dj.auto = false;
            updateAutoUI();
            toast('AutoDJ desactivado; la canción sigue sonando');
        } else startSet();
    },
    'mobile-play': () => {
        const side = activeSetSide();
        if (side) togglePlay(side);
        else startSet();
    },
    'mobile-stop': () => stopMobilePlayback(),
    'mobile-next': () => mobileSkipNext(),
    'mobile-previous': () => mobileSkipPrevious(),
    upload: () => { const input = $('djx-upload'); if (input) { input.value = ''; input.click(); } },
    mobileview: (s, b) => {
        const studio = document.querySelector('.djx-studio');
        if (!studio) return;
        const view = b.dataset.view;
        const target = view === 'mixer'
            ? studio.querySelector('.djx-mixer')
            : studio.querySelector(view === 'a' ? '[data-side="a"]' : '[data-side="b"]');
        if (target) studio.scrollTo({ left: target.offsetLeft - studio.offsetLeft, behavior: 'smooth' });
        document.querySelectorAll('.djx-mobile-tab').forEach(tab => tab.classList.toggle('on', tab === b));
    },
    rec: () => toggleRec(),
    auto: () => {
        dj.auto = !dj.auto; updateAutoUI();
        if (dj.auto) dj.bad = new Set();
        toast(dj.auto ? 'AutoDJ activado: al final de cada canción mezcla con la siguiente de la cola' : 'AutoDJ desactivado');
    },
    set: () => {
        const playing = SIDES.some(s => dj.decks[s].audio && !dj.decks[s].audio.paused);
        if (dj.auto && playing) { dj.auto = false; updateAutoUI(); toast('Set detenido: la música sigue, pero ya no se mezcla sola'); }
        else startSet();
    },
    skip: () => skipNext(),
    tab: (s, b) => {
        const tab = b.dataset.tab;
        dj.selTab = tab;
        const lib = $('djx-list'), qp = $('djx-qpane');
        if (lib) lib.hidden = tab === 'queue';
        if (qp) qp.hidden = tab !== 'queue';
        document.querySelectorAll('.djx-tab').forEach(x => x.classList.toggle('on', x.dataset.tab === tab));
    },
    qact: (s, b) => queueAction(b.dataset.q),
    qsave: () => saveCurrentList(),
    qdel: () => deleteSavedList(),
    viz: () => toggleViz(),
    vizplay: () => { const side = activeSetSide(); if (side) togglePlay(side); else toast('No hay nada cargado'); },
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

function toggleThemeSettings(force) {
    const panel = $('djx-theme-settings'), button = $('djx-settings');
    if (!panel || !button) return;
    const open = force === undefined ? panel.hidden : force;
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
}

function wireUI(root) {
    root.addEventListener('click', e => {
        const b = e.target.closest('[data-act]');
        if (b && actions[b.dataset.act]) actions[b.dataset.act](b.dataset.side, b, e);
        if (!e.target.closest('.djx-theme-settings, #djx-settings')) toggleThemeSettings(false);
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
    $('djx-upload').addEventListener('change', handleDJLibraryUpload);
    const mobileSeek = $('djx-mobile-seek');
    mobileSeek.addEventListener('pointerdown', () => { dj.mobileSeeking = true; });
    mobileSeek.addEventListener('input', () => {
        const side = activeSetSide(), a = side && dj.decks[side].audio;
        if (a && Number.isFinite(a.duration)) a.currentTime = mobileSeek.value / 1000 * a.duration;
    });
    const endMobileSeek = () => { dj.mobileSeeking = false; };
    mobileSeek.addEventListener('pointerup', endMobileSeek);
    mobileSeek.addEventListener('change', endMobileSeek);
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
            vu: $('djx-vu-' + s), pitch: $('djx-pitch-' + s), radar: $('djx-radar-' + s),
            seeking: false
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
            const qi = e.dataTransfer.getData('text/mp3a-q');
            if (qi !== '' && dj.queue[+qi]) { loadDeck(s, dj.queue[+qi]); return; }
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
        node._knob = createKnob(node, cfg);
    });
    $('djx-fx-echo').classList.toggle('on', dj.fxOn.echo);
    const trans = $('djx-trans');
    trans.value = dj.trans;
    trans.addEventListener('change', () => { dj.trans = trans.value; savePrefs(); toast('Transición: ' + TRANS[dj.trans].toLowerCase()); });
    const tq = $('djx-tab-q'), ql = $('djx-qlist');
    [tq, ql].forEach(n => {
        n.addEventListener('dragover', e => e.preventDefault());
        n.addEventListener('drop', e => { e.preventDefault(); dropOnQueue(e); });
    });
    updateAutoUI();
    renderListSelect();
    $('djx-lists').addEventListener('change', e => { if (e.target.value) loadSavedList(e.target.value); });
    ['mousemove', 'pointerdown', 'touchstart'].forEach(ev => root.addEventListener(ev, () => { dj.vizT = performance.now(); }, { passive: true }));
    $('djx-viz').addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleViz(false); });
    document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && dj.viz) toggleViz(false); });
}

window.addEventListener('keydown', e => {
    if (!dj.open) return;
    const t = e.target;
    const typing = t instanceof HTMLElement && t.matches('input[type="search"], input[type="text"], textarea, select, [contenteditable="true"]');
    if (typing) { if (e.key === 'Escape') t.blur(); return; }
    e.stopImmediatePropagation();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') {
        e.preventDefault();
        if (!$('djx-theme-settings').hidden) toggleThemeSettings(false);
        else if ($('djx-help').classList.contains('open')) toggleHelp(false);
        else if (dj.viz) toggleViz(false);
        else closeDJMode();
        return;
    }
    const onButton = t instanceof HTMLElement && t.closest('button');
    const onRange = t instanceof HTMLInputElement && t.type === 'range';
    if (e.repeat && (k === 'x' || k === '.')) return;
    const map = {
        z: () => togglePlay('a'), '/': () => togglePlay('b'), x: () => cueDown('a'), '.': () => cueDown('b'),
        c: () => syncDeck('a'), ',': () => syncDeck('b'), q: () => loopBeats('a', 4), p: () => loopBeats('b', 4),
        '1': () => hotCue('a', 0), '2': () => hotCue('a', 1), '3': () => hotCue('a', 2), '4': () => hotCue('a', 3),
        '7': () => hotCue('b', 0), '8': () => hotCue('b', 1), '9': () => hotCue('b', 2), '0': () => hotCue('b', 3),
        t: () => actions.auto(), v: () => toggleViz(), s: () => actions.set(), n: () => skipNext(), h: () => toggleHelp(), '?': () => toggleHelp(),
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
    const skin = skinName(), root = $('dj-mode');
    if (root && root.dataset.skin !== skin) { root.dataset.skin = skin; dj.bg = null; dj.fg = {}; dj.fgSkin = null; }
    document.querySelectorAll('#djx-theme-settings [data-theme]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.theme === skin));
    });
    const cs = getComputedStyle(document.body);
    dj.accent = (cs.getPropertyValue('--accent') || '#3b82f6').trim();
    SIDES.forEach(s => { dj.decks[s].ov = null; });
    const logo = $('dj-brand-logo');
    if (logo && typeof THEME_LOGOS !== 'undefined') logo.src = THEME_LOGOS[currentTheme] || THEME_LOGOS.default;
    const nm = $('dj-theme-name');
    if (nm && typeof DJ_THEME_NAMES !== 'undefined') nm.textContent = DJ_THEME_NAMES[currentTheme] || 'Oscuro';
    const engine = $('djx-engine-status');
    if (engine) {
        fetch(DJ_API_URL.replace('/analyze-dj', '/health'), { cache: 'no-store' })
            .then(r => r.ok ? r.json() : Promise.reject())
            .then(() => {
                engine.textContent = 'Python activo';
                engine.classList.remove('offline');
            })
            .catch(() => {
                engine.textContent = 'Modo respaldo';
                engine.classList.add('offline');
            });
    }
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
    document.querySelectorAll('.djx-mobile-tab').forEach((tab, i) => tab.classList.toggle('on', i === 0));
    const studio = document.querySelector('.djx-studio');
    if (studio && window.matchMedia('(max-width: 640px)').matches) studio.scrollLeft = 0;
    if (dj.ctx && dj.ctx.state === 'suspended') dj.ctx.resume().catch(() => {});
    if (!dj.raf) dj.raf = requestAnimationFrame(loop);
}

function closeDJMode() {
    const root = $('dj-mode');
    if (dj.rec) stopRecording(dj.rec);
    dj.mixCancel = true; dj.cancelAll = true;
    SIDES.forEach(s => { const d = dj.decks[s]; d.braking = false; d.preview = false; if (d.audio) d.audio.pause(); syncPlayUI(s); });
    toggleHelp(false); toggleViz(false);
    root.classList.remove('mobile-library-open');
    dj.open = false;
    root.classList.remove('is-open'); root.setAttribute('aria-hidden', 'true');
    if (dj.ctx) dj.ctx.suspend().catch(() => {});
}

window.openDJMode = openDJMode;
window.closeDJMode = closeDJMode;
window.toggleDJLibrary = actions.search;
window.MP3ADJ = { state: dj, analyzeBuffer, detectTempo };
})();
