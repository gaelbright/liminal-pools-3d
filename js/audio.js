// ============================================================================
// audio.js — Generative Spatial 3D Natatorium Audio Engine (Web Audio API)
// Zero external sound assets: procedural 3.1s tiled-hall convolver reverb,
// dynamic wet/wading/swimming footsteps, spatial water droplets, hydraulic
// valve surges, acoustic sonar echo pings, and glass-harmonic resonator chords.
// ============================================================================

import { clamp } from './math.js';

export class NatatoriumAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.reverbNode = null;
    this.reverbSend = null;
    this.ambientGain = null;
    this.volume = 0.78;
    this.initialized = false;
    this._dripTimer = 0;
  }

  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(ctx.destination);

      // Synthesize a lush 3.1-second Ceramic Tiled Pool Hall Impulse Response!
      this.reverbNode = ctx.createConvolver();
      this.reverbNode.buffer = this._buildTiledHallImpulse(3.1, 2.5);

      this.reverbSend = ctx.createGain();
      this.reverbSend.gain.value = 0.62;
      this.reverbSend.connect(this.reverbNode);
      this.reverbNode.connect(this.masterGain);

      // Subtle continuous liminal pool-room hum & gentle water ambience
      this._startAmbientBed();
      this.initialized = true;
    } catch (_) {
      // Gracefully ignore if autoplay policy blocks until next gesture
    }
  }

  setVolume(v) {
    this.volume = clamp(v, 0, 1);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
  }

  _buildTiledHallImpulse(durationSec, decayRate) {
    const ctx = this.ctx;
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * durationSec);
    const impulse = ctx.createBuffer(2, length, rate);

    // Early specular wall slapback reflection delays (ms -> samples)
    const slaps = [
      { sample: Math.floor(rate * 0.023), amp: 0.45 },
      { sample: Math.floor(rate * 0.049), amp: 0.34 },
      { sample: Math.floor(rate * 0.083), amp: 0.25 },
      { sample: Math.floor(rate * 0.128), amp: 0.18 }
    ];

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decayRate);
        const white = (Math.random() * 2 - 1);
        // Gentle high-frequency damping over decay time (humid pool air absorption)
        const damp = 0.28 + 0.55 * (1 - t);
        lp = lp + damp * (white - lp);
        data[i] = lp * env * 0.38;
      }
      for (const sl of slaps) {
        const idx = sl.sample + ch * 37;
        if (idx < length) {
          data[idx] += (ch === 0 ? 1 : -1) * sl.amp;
        }
      }
    }
    return impulse;
  }

  _createNoiseBuffer(durationSec) {
    const ctx = this.ctx;
    const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  _startAmbientBed() {
    const ctx = this.ctx;
    this.ambientGain = ctx.createGain();
    this.ambientGain.gain.value = 0.055;
    this.ambientGain.connect(this.masterGain);

    // Distant sub-pump hydraulic resonance (56 Hz + 112.5 Hz)
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.value = 56.0;

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.value = 112.4;
    const g2 = ctx.createGain();
    g2.gain.value = 0.32;

    osc1.connect(this.ambientGain);
    osc2.connect(g2);
    g2.connect(this.ambientGain);

    osc1.start();
    osc2.start();
  }

  // Called each frame to trigger occasional reverberant 3D water droplets
  updateAmbience(dt) {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    this._dripTimer -= dt;
    if (this._dripTimer <= 0) {
      this._dripTimer = 1.8 + Math.random() * 3.8;
      this.playWaterDrip((Math.random() * 2 - 1) * 0.85, 0.04 + Math.random() * 0.05);
    }
  }

  playWaterDrip(pan = 0, gainVal = 0.06) {
    if (!this.initialized || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;

    const baseF = 1050 + Math.random() * 680;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseF * 0.72, now);
    osc.frequency.exponentialRampToValueAtTime(baseF * 1.38, now + 0.065);

    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gainVal, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

    osc.connect(g);
    if (panner) {
      panner.pan.value = clamp(pan, -1, 1);
      g.connect(panner);
      panner.connect(this.masterGain);
      panner.connect(this.reverbSend);
    } else {
      g.connect(this.masterGain);
      g.connect(this.reverbSend);
    }

    osc.start(now);
    osc.stop(now + 0.095);
  }

  // Dynamic Footstep: dry ceramic slap vs ankle splash vs deep wading/swimming slosh
  playFootstep(waterDepth = 0, isSwimming = false) {
    if (!this.initialized || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    if (waterDepth <= 0.02) {
      // Crisp wet ceramic tile heel-tap
      const noise = ctx.createBufferSource();
      noise.buffer = this._createNoiseBuffer(0.055);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1280 + (Math.random() - 0.5) * 260;
      bp.Q.value = 2.4;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.13, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.052);

      // Subtle low sole thud
      const thud = ctx.createOscillator();
      const tg = ctx.createGain();
      thud.type = 'triangle';
      thud.frequency.setValueAtTime(170, now);
      thud.frequency.exponentialRampToValueAtTime(68, now + 0.045);
      tg.gain.setValueAtTime(0.08, now);
      tg.gain.exponentialRampToValueAtTime(0.001, now + 0.048);

      noise.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      g.connect(this.reverbSend);

      thud.connect(tg);
      tg.connect(this.masterGain);

      noise.start(now);
      thud.start(now);
      thud.stop(now + 0.055);
    } else {
      // Wading splash or deep buoyant swim stroke
      const dur = isSwimming ? 0.34 : clamp(0.14 + waterDepth * 0.16, 0.14, 0.30);
      const noise = ctx.createBufferSource();
      noise.buffer = this._createNoiseBuffer(dur);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const startF = isSwimming ? 260 : (720 - clamp(waterDepth, 0, 1) * 320);
      const endF = isSwimming ? 540 : (1480 - clamp(waterDepth, 0, 1) * 420);
      bp.frequency.setValueAtTime(startF + Math.random() * 110, now);
      bp.frequency.exponentialRampToValueAtTime(endF, now + dur * 0.75);
      bp.Q.value = isSwimming ? 1.6 : 2.1;

      const g = ctx.createGain();
      const peak = isSwimming ? 0.14 : 0.17;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peak, now + dur * 0.18);
      g.gain.exponentialRampToValueAtTime(0.0008, now + dur);

      noise.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      g.connect(this.reverbSend);
      noise.start(now);

      // Tiny trailing water droplet sparkle on shallow splashes
      if (!isSwimming && Math.random() < 0.65) {
        setTimeout(() => this.playWaterDrip((Math.random() - 0.5) * 0.4, 0.035), 90);
      }
    }
  }

  // Acoustic Sonar Echo Ping + Directional Delayed Reply from Nearest Unactivated Objective
  playEchoPing(replyPan = 0, replyDelaySec = 0.55, replyFreq = 523.25, hasTarget = true) {
    if (!this.initialized || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Outgoing player sonar pulse
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784.0, now); // G5
    osc.frequency.exponentialRampToValueAtTime(780.0, now + 0.35);

    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0005, now + 0.42);

    osc.connect(g);
    g.connect(this.masterGain);
    g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.45);

    if (!hasTarget) return;

    // Directional reverberant harmonic reply from the distant Resonator/Exit!
    const tReply = now + clamp(replyDelaySec, 0.25, 1.35);
    const rOsc = ctx.createOscillator();
    const rOsc2 = ctx.createOscillator();
    const rg = ctx.createGain();
    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;

    rOsc.type = 'sine';
    rOsc.frequency.setValueAtTime(replyFreq, tReply);
    rOsc2.type = 'sine';
    rOsc2.frequency.setValueAtTime(replyFreq * 1.5, tReply);

    const gSub = ctx.createGain();
    gSub.gain.value = 0.35;

    rg.gain.setValueAtTime(0.0001, tReply);
    rg.gain.linearRampToValueAtTime(0.13, tReply + 0.04);
    rg.gain.exponentialRampToValueAtTime(0.0004, tReply + 1.15);

    rOsc.connect(rg);
    rOsc2.connect(gSub);
    gSub.connect(rg);

    if (panner) {
      panner.pan.setValueAtTime(clamp(replyPan, -1, 1), tReply);
      rg.connect(panner);
      panner.connect(this.reverbSend);
      panner.connect(this.masterGain);
    } else {
      rg.connect(this.reverbSend);
      rg.connect(this.masterGain);
    }

    rOsc.start(tReply);
    rOsc2.start(tReply);
    rOsc.stop(tReply + 1.2);
    rOsc2.stop(tReply + 1.2);
  }

  // Hydraulic Valve Wheel Groan + Rushing Water Level Surge
  playValveSurge(isDraining = true) {
    if (!this.initialized || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Brass valve wheel metallic squeak/turn
    const squeak = ctx.createOscillator();
    const sg = ctx.createGain();
    squeak.type = 'sawtooth';
    squeak.frequency.setValueAtTime(290, now);
    squeak.frequency.linearRampToValueAtTime(410, now + 0.18);
    squeak.frequency.linearRampToValueAtTime(240, now + 0.42);

    const sFilter = ctx.createBiquadFilter();
    sFilter.type = 'bandpass';
    sFilter.frequency.value = 620;
    sFilter.Q.value = 6.0;

    sg.gain.setValueAtTime(0.001, now);
    sg.gain.linearRampToValueAtTime(0.09, now + 0.05);
    sg.gain.exponentialRampToValueAtTime(0.0008, now + 0.46);

    squeak.connect(sFilter);
    sFilter.connect(sg);
    sg.connect(this.masterGain);
    sg.connect(this.reverbSend);
    squeak.start(now);
    squeak.stop(now + 0.48);

    // 2.6-second rushing hydraulic water cascade
    const surge = ctx.createBufferSource();
    surge.buffer = this._createNoiseBuffer(2.6);
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(isDraining ? 680 : 320, now + 0.15);
    lp.frequency.exponentialRampToValueAtTime(isDraining ? 210 : 780, now + 2.5);
    lp.Q.value = 1.1;

    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.0001, now + 0.1);
    wg.gain.linearRampToValueAtTime(0.20, now + 0.55);
    wg.gain.exponentialRampToValueAtTime(0.0008, now + 2.65);

    surge.connect(lp);
    lp.connect(wg);
    wg.connect(this.masterGain);
    wg.connect(this.reverbSend);
    surge.start(now + 0.1);
  }

  // Resonator Activation Ethereal Glass-Bell Chord
  playResonatorChord(baseFreq = 440, activatedCount = 1) {
    if (!this.initialized || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const ratios = [1.0, 1.25, 1.5, 2.0];
    ratios.forEach((r, idx) => {
      const t0 = now + idx * 0.075;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(baseFreq * r, t0);

      const amp = (0.14 / (1 + idx * 0.4)) * (0.85 + activatedCount * 0.06);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0005, t0 + 2.2);

      osc.connect(g);
      g.connect(this.masterGain);
      g.connect(this.reverbSend);
      osc.start(t0);
      osc.stop(t0 + 2.3);
    });
  }

  playGateLatch() {
    if (!this.initialized || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.25);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(g);
    g.connect(this.masterGain);
    g.connect(this.reverbSend);
    osc.start(now);
    osc.stop(now + 0.38);
  }
}
