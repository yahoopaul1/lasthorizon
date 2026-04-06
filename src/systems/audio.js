/**
 * audio.js
 * Procedural Web Audio API — no asset files required.
 *
 * AMBIENT — "The Last Signal"
 *   Sparse bell tones drawn from an A-minor pentatonic scale, each with slow
 *   attack, long reverb tail, and a quiet second harmonic. Notes spawn at
 *   random intervals so the piece never mechanically repeats. A slow bass pad
 *   breathes underneath. Occasionally a distant high note surfaces — like a
 *   transmission from very far away — then fades. The music runs continuously
 *   across scene transitions rather than restarting.
 *
 * SFX types: 'click' | 'era' | 'vote' | 'fail' | 'event'
 *
 * AudioContext is created lazily; startAmbient / playSFX are silently
 * no-ops while _enabled === false (toggled by the ♪ button in the HUD).
 */

let _ctx     = null;
let _master  = null;
let _enabled = false;

// The ambient state — single continuous piece for all scenes
const _ambient = {
  nodes:    [],   // persistent oscillators (bass pad etc.)
  gain:     null, // master gain for the whole ambient mix
  sceneKey: null,
  timers:   []    // setTimeout IDs for the note-scheduling loop
};

// ─── Public API ───────────────────────────────────────────────────────────────

/** Toggle audio on or off. Off kills running music immediately. */
export function setAudioEnabled(val) {
  _enabled = val;
  if (!val) _killAmbient();
}

export function isAudioEnabled() { return _enabled; }

/**
 * Start the ambient piece.
 * If music is already playing, keeps it running — no abrupt restart.
 * Scene key is stored for reference but doesn't change the music.
 */
export function startAmbient(sceneKey) {
  if (!_enabled) return;
  _ambient.sceneKey = sceneKey;
  if (_ambient.gain) return;   // already playing — don't restart

  const ctx  = _getCtx();
  const mix  = ctx.createGain();
  mix.gain.value = 0;
  mix.connect(_master);

  // Fade in slowly — like a signal being found
  mix.gain.setTargetAtTime(1.0, ctx.currentTime, 2.5);

  const reverb = _createReverb(ctx);
  const dry    = ctx.createGain(); dry.gain.value = 0.25; dry.connect(mix);
  const wet    = ctx.createGain(); wet.gain.value = 0.75; wet.connect(reverb);
  reverb.connect(mix);

  const nodes = [];
  _startBassPad(ctx, mix, nodes);
  _scheduleNote(ctx, dry, wet, nodes, _ambient.timers);
  _scheduleDistantSignal(ctx, dry, wet, nodes, _ambient.timers);

  _ambient.gain  = mix;
  _ambient.nodes = nodes;
}

/**
 * Fade out and stop all ambient music.
 * @param {number} fadeSecs
 */
export function stopAmbient(fadeSecs = 2.0) {
  if (!_ambient.gain) return;
  const ctx = _getCtx();
  const tau = Math.max(0.2, fadeSecs / 4);

  _ambient.gain.gain.setTargetAtTime(0, ctx.currentTime, tau);

  // Cancel scheduled notes
  _ambient.timers.forEach(t => clearTimeout(t));
  _ambient.timers.length = 0;

  // Stop persistent oscillators after fade
  const stopAt = ctx.currentTime + fadeSecs + 0.5;
  _ambient.nodes.forEach(n => { try { n.stop(stopAt); } catch {} });

  _ambient.gain     = null;
  _ambient.nodes    = [];
  _ambient.sceneKey = null;
}

/**
 * Load and play an audio file through a "transmission" filter chain that
 * places it in the same acoustic space as the ambient music:
 *   high-pass 280 Hz  → strips low mud, implies distance
 *   low-pass 4200 Hz  → removes digital sparkle, lo-fi warmth
 *   waveshaper        → gentle harmonic saturation (tape/reel character)
 *   60/40 dry/wet reverb → same diffuse space as the ambient bells
 *
 * Plays once. Does not respect the _enabled mute flag — this is a
 * narrative stinger, not ambient music.
 *
 * @param {string} url        — path relative to the site root (e.g. '/audio/signal-2081.m4a')
 * @param {number} [volume]   — overall output level, default 0.78
 */
export function playAudioFile(url, volume = 0.78) {
  const ctx = _getCtx();

  fetch(url)
    .then(r => r.arrayBuffer())
    .then(buf => ctx.decodeAudioData(buf))
    .then(decoded => {
      const source = ctx.createBufferSource();
      source.buffer = decoded;

      // ── Filter chain ──────────────────────────────────────────────────────
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 280;
      hpf.Q.value = 0.7;

      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 4200;
      lpf.Q.value = 0.5;

      // Subtle tape-warmth saturation
      const shaper = ctx.createWaveShaper();
      shaper.curve = _warmthCurve(256);
      shaper.oversample = '2x';

      // Same diffuse reverb as the ambient bells
      const reverb  = _createReverb(ctx, 4.5, 2.2);
      const dryGain = ctx.createGain(); dryGain.gain.value = 0.60;
      const wetGain = ctx.createGain(); wetGain.gain.value = 0.40;
      const outGain = ctx.createGain(); outGain.gain.value = volume;

      // Fade in gently so it doesn't jar against silence
      outGain.gain.setValueAtTime(0, ctx.currentTime);
      outGain.gain.linearRampToValueAtTime(volume, ctx.currentTime + 1.2);

      // Wire it up
      source.connect(hpf);
      hpf.connect(lpf);
      lpf.connect(shaper);
      shaper.connect(dryGain); dryGain.connect(outGain);
      shaper.connect(wetGain); wetGain.connect(reverb); reverb.connect(outGain);
      outGain.connect(_master);

      source.start(ctx.currentTime);
    })
    .catch(() => {/* file unavailable — silent fail */});
}

/** Gentle S-curve waveshaper — adds odd harmonics for warmth without distortion. */
function _warmthCurve(samples) {
  const k    = 12;   // drive amount — higher = more saturation
  const deg  = Math.PI / 180;
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

/** One-shot sound effects. */
export function playSFX(type) {
  if (!_enabled) return;
  const ctx = _getCtx();
  const out = _master;
  switch (type) {
    case 'click': _sfxClick(ctx, out); break;
    case 'era':   _sfxEra(ctx, out);   break;
    case 'vote':  _sfxVote(ctx, out);  break;
    case 'fail':  _sfxFail(ctx, out);  break;
    case 'event': _sfxEvent(ctx, out); break;
  }
}

// ─── Context ──────────────────────────────────────────────────────────────────

function _getCtx() {
  if (!_ctx) {
    _ctx    = new (window.AudioContext || window.webkitAudioContext)();
    _master = _ctx.createGain();
    _master.gain.value = 0.72;
    _master.connect(_ctx.destination);
  }
  if (_ctx.state === 'suspended') _ctx.resume().catch(() => {});
  return _ctx;
}

// ─── Reverb ───────────────────────────────────────────────────────────────────

/**
 * Synthesise a convolution reverb impulse — long, diffuse, spacious.
 * Sounds like a large empty spacecraft interior or a frozen cathedral.
 */
function _createReverb(ctx) {
  const sr       = ctx.sampleRate;
  const duration = 6.5;   // seconds of tail
  const decay    = 2.8;   // higher = longer tail
  const length   = Math.floor(sr * duration);
  const ir       = ctx.createBuffer(2, length, sr);

  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      // Exponentially decaying white noise — classic plate reverb IR
      const t = i / length;
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
    }
  }

  const conv = ctx.createConvolver();
  conv.buffer = ir;
  return conv;
}

// ─── Bass pad ─────────────────────────────────────────────────────────────────

/**
 * A very quiet, sustained A1 sine — the subterranean heartbeat of the piece.
 * A slow LFO drifts the pitch ±6 Hz over 80 seconds, like a dying breath.
 */
function _startBassPad(ctx, out, nodes) {
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = 55;   // A1

  const lfo  = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = 0.013;   // one drift cycle every ~77 seconds
  const lfoG = ctx.createGain();
  lfoG.gain.value = 6;
  lfo.connect(lfoG);
  lfoG.connect(osc.frequency);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 140;

  const gain = ctx.createGain();
  gain.gain.value = 0.055;

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(out);

  osc.start();
  lfo.start();
  nodes.push(osc, lfo);
}

// ─── Note palette ─────────────────────────────────────────────────────────────

// A natural minor / Aeolian scale — two octaves, root at A2.
// These form the body of the piece: slow, overlapping, melancholic.
const _BODY_NOTES = [
  110.0,   // A2
  123.5,   // B2
  130.8,   // C3
  146.8,   // D3
  164.8,   // E3
  174.6,   // F3
  196.0,   // G3
  220.0,   // A3
  246.9,   // B3
  261.6,   // C4
  293.7,   // D4
  329.6,   // E4
];

// High, sparse "signal" notes — heard only once every 20-40 seconds.
// A4, C5, E5, A5 — the same chord, one octave up, barely audible.
const _SIGNAL_NOTES = [440.0, 523.3, 659.3, 880.0];

// ─── Note scheduling ──────────────────────────────────────────────────────────

/**
 * Spawn a single bell tone, then schedule the next one after a random interval.
 * The loop continues until stopAmbient() clears the timers.
 */
function _scheduleNote(ctx, dry, wet, nodes, timers) {
  const freq = _BODY_NOTES[Math.floor(Math.random() * _BODY_NOTES.length)];
  const vol  = 0.038 + Math.random() * 0.032;   // 0.038–0.070
  const dur  = 6.0 + Math.random() * 5.0;        // 6–11 s sustain

  _playBell(ctx, dry, wet, freq, vol, dur, nodes);

  // Random gap: 2.5–6.0 seconds between note onsets
  const gap = 2500 + Math.random() * 3500;
  const tid = setTimeout(() => {
    if (!_ambient.gain) return;
    _scheduleNote(ctx, dry, wet, nodes, timers);
  }, gap);
  timers.push(tid);
}

/**
 * Very occasionally play a faint high note — a distant transmission,
 * barely perceptible, like a signal half-heard across light-years.
 */
function _scheduleDistantSignal(ctx, dry, wet, nodes, timers) {
  const freq = _SIGNAL_NOTES[Math.floor(Math.random() * _SIGNAL_NOTES.length)];
  _playBell(ctx, dry, wet, freq, 0.016, 10.0, nodes);

  // 20–40 seconds between signals
  const gap = 20000 + Math.random() * 20000;
  const tid = setTimeout(() => {
    if (!_ambient.gain) return;
    _scheduleDistantSignal(ctx, dry, wet, nodes, timers);
  }, gap);
  timers.push(tid);
}

// ─── Bell voice ───────────────────────────────────────────────────────────────

/**
 * Synthesise one bell tone:
 *   - Fundamental: sine, slow attack, long exponential decay
 *   - 2nd harmonic: quiet sine, faster attack and decay (adds warmth)
 *   - 3rd harmonic: very quiet sine, near-instant (adds initial transient)
 *   - Slight random detuning on each note so chords breathe and shimmer
 *
 * Routes to both dry (present) and wet (reverb) outputs.
 */
function _playBell(ctx, dry, wet, freq, vol, dur, nodes) {
  const now    = ctx.currentTime;
  const attack = 0.7 + Math.random() * 0.6;   // 0.7–1.3 s attack — very slow
  const tau    = dur / 3.5;                     // exponential decay time constant

  // Fundamental
  const f1  = _osc(ctx, 'sine', freq + (Math.random() - 0.5) * 3);
  const e1  = _gain(ctx, 0);
  e1.gain.setValueAtTime(0, now);
  e1.gain.linearRampToValueAtTime(vol,   now + attack);
  e1.gain.setTargetAtTime(0,             now + attack, tau);
  f1.connect(e1); e1.connect(dry); e1.connect(wet);
  f1.start(now); f1.stop(now + attack + dur + 2);

  // 2nd harmonic — adds body
  const f2  = _osc(ctx, 'sine', freq * 2 + (Math.random() - 0.5) * 2);
  const e2  = _gain(ctx, 0);
  e2.gain.setValueAtTime(0, now);
  e2.gain.linearRampToValueAtTime(vol * 0.28, now + attack * 0.4);
  e2.gain.setTargetAtTime(0,                  now + attack * 0.4, tau * 0.55);
  f2.connect(e2); e2.connect(dry); e2.connect(wet);
  f2.start(now); f2.stop(now + attack + dur);

  // 3rd harmonic — brief metallic transient
  const f3  = _osc(ctx, 'sine', freq * 3);
  const e3  = _gain(ctx, 0);
  e3.gain.setValueAtTime(0, now);
  e3.gain.linearRampToValueAtTime(vol * 0.08, now + 0.08);
  e3.gain.setTargetAtTime(0,                  now + 0.08, tau * 0.2);
  f3.connect(e3); e3.connect(wet);   // reverb only — felt rather than heard
  f3.start(now); f3.stop(now + 2.0);

  // Ephemeral oscillators — don't need to be in the persistent nodes array;
  // they schedule their own stop. Push the fundamentals so _killAmbient can
  // force-stop them if needed.
  nodes.push(f1, f2);
}

// ─── SFX ──────────────────────────────────────────────────────────────────────

function _sfxClick(ctx, out) {
  const osc = _osc(ctx, 'sine', 1200);
  const env = _gain(ctx, 0);
  env.gain.setValueAtTime(0.09, ctx.currentTime);
  env.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);
  osc.connect(env); env.connect(out);
  osc.start(ctx.currentTime);
  osc.stop(ctx.currentTime + 0.09);
}

function _sfxEra(ctx, out) {
  // Rising chime — signals era boundary
  const osc = _osc(ctx, 'sine', 440);
  const env = _gain(ctx, 0);
  osc.frequency.setValueAtTime(440,  ctx.currentTime);
  osc.frequency.linearRampToValueAtTime(880,  ctx.currentTime + 0.25);
  osc.frequency.linearRampToValueAtTime(1320, ctx.currentTime + 0.48);
  env.gain.setValueAtTime(0,    ctx.currentTime);
  env.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 0.04);
  env.gain.setTargetAtTime(0,   ctx.currentTime + 0.40, 0.09);
  osc.connect(env); env.connect(out);
  osc.start(ctx.currentTime);
  osc.stop(ctx.currentTime + 0.85);
}

function _sfxVote(ctx, out) {
  // Ascending triad — confirmation
  [523, 659, 784].forEach((f, i) => {
    const osc = _osc(ctx, 'sine', f);
    const env = _gain(ctx, 0);
    const t   = ctx.currentTime + i * 0.10;
    env.gain.setValueAtTime(0,     t);
    env.gain.linearRampToValueAtTime(0.12, t + 0.02);
    env.gain.setTargetAtTime(0,    t + 0.06, 0.05);
    osc.connect(env); env.connect(out);
    osc.start(t); osc.stop(t + 0.28);
  });
}

function _sfxFail(ctx, out) {
  // Descending fall
  const osc = _osc(ctx, 'sawtooth', 220);
  const env = _gain(ctx, 0);
  osc.frequency.setValueAtTime(220, ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(48, ctx.currentTime + 1.1);
  env.gain.setValueAtTime(0,    ctx.currentTime);
  env.gain.linearRampToValueAtTime(0.18, ctx.currentTime + 0.06);
  env.gain.setTargetAtTime(0,   ctx.currentTime + 0.65, 0.20);
  osc.connect(env); env.connect(out);
  osc.start(ctx.currentTime);
  osc.stop(ctx.currentTime + 1.5);
}

function _sfxEvent(ctx, out) {
  // Two-tone alert
  [260, 390].forEach((f, i) => {
    const osc = _osc(ctx, 'square', f);
    const env = _gain(ctx, 0);
    const t   = ctx.currentTime + i * 0.13;
    env.gain.setValueAtTime(0,    t);
    env.gain.linearRampToValueAtTime(0.055, t + 0.01);
    env.gain.setTargetAtTime(0,   t + 0.06, 0.03);
    osc.connect(env); env.connect(out);
    osc.start(t); osc.stop(t + 0.22);
  });
}

// ─── Internal cleanup ─────────────────────────────────────────────────────────

function _killAmbient() {
  _ambient.timers.forEach(t => clearTimeout(t));
  _ambient.timers.length = 0;
  _ambient.nodes.forEach(n => { try { n.stop(); } catch {} });
  try { _ambient.gain?.disconnect(); } catch {}
  _ambient.nodes    = [];
  _ambient.gain     = null;
  _ambient.sceneKey = null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function _osc(ctx, type, frequency) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = frequency;
  return o;
}

function _gain(ctx, value) {
  const g = ctx.createGain();
  g.gain.value = value;
  return g;
}
