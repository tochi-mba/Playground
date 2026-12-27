/**
 * 12 canonical drum voices & 6 radically distinct synthesized studio kits.
 * Every voice synthesis call returns { stop(fadeSec) } so choke groups can
 * realistically cut ringing hi-hats and cymbals on crisp Web Audio nodes.
 */

export const DRUM_VOICES = [
  { id: 'kick', label: 'Kick', short: 'KICK', defaultPan: 0.0, defaultChoke: 'none', color: '#f59e0b' },
  { id: 'snare', label: 'Snare', short: 'SNR', defaultPan: -0.14, defaultChoke: 'none', color: '#38bdf8' },
  { id: 'rimshot', label: 'Rimshot', short: 'RIM', defaultPan: -0.18, defaultChoke: 'none', color: '#7dd3fc' },
  { id: 'clap', label: 'Clap / Perc', short: 'CLP', defaultPan: 0.22, defaultChoke: 'none', color: '#fb7185' },
  { id: 'hihat_closed', label: 'Closed Hat', short: 'HH-C', defaultPan: -0.38, defaultChoke: 'hihat', color: '#34d399' },
  { id: 'hihat_open', label: 'Open Hat', short: 'HH-O', defaultPan: -0.40, defaultChoke: 'hihat', color: '#10b981' },
  { id: 'hihat_pedal', label: 'Pedal Hat', short: 'HH-P', defaultPan: -0.36, defaultChoke: 'hihat', color: '#6ee7b7' },
  { id: 'tom_high', label: 'High Tom', short: 'T1', defaultPan: -0.25, defaultChoke: 'none', color: '#f97316' },
  { id: 'tom_mid', label: 'Mid Tom', short: 'T2', defaultPan: 0.16, defaultChoke: 'none', color: '#ea580c' },
  { id: 'tom_floor', label: 'Floor Tom', short: 'FT', defaultPan: 0.42, defaultChoke: 'none', color: '#c2410c' },
  { id: 'crash', label: 'Crash', short: 'CRS', defaultPan: -0.52, defaultChoke: 'cymbal', color: '#eab308' },
  { id: 'ride', label: 'Ride', short: 'RDE', defaultPan: 0.52, defaultChoke: 'none', color: '#fde047' },
];

export const BUILT_IN_KITS = [
  {
    id: 'acoustic_maple',
    name: 'Acoustic Studio Maple',
    short: 'Maple',
    tag: 'Natural Studio',
    accent: '#f59e0b',
    reverbSize: 'studio',
    reverbWet: 0.24,
    kick: { startHz: 158, endHz: 46, decay: 0.34, punch: 0.72, drive: 0.18, clickHz: 2800 },
    snare: { toneHz: 192, endHz: 122, toneDecay: 0.15, noiseHz: 2400, noiseDecay: 0.22, snap: 0.85, q: 1.4 },
    rim: { hz: 980, decay: 0.065, click: 0.85 },
    clap: { hz: 1450, decay: 0.19, spread: 0.011, hits: 3 },
    hat: { baseHz: 330, hpHz: 6800, cDecay: 0.06, oDecay: 0.36, pDecay: 0.045, metallic: 0.78 },
    tom: { hi: 195, mid: 138, fl: 88, decay: 0.36, sweep: 1.55 },
    cymbal: { crashHz: 4900, crashDecay: 1.55, rideHz: 6200, rideBell: 2850, rideDecay: 1.25 },
  },
  {
    id: 'tr808_hiphop',
    name: 'TR-808 Hip-Hop',
    short: '808',
    tag: 'Sub Boom & Snap',
    accent: '#fb7185',
    reverbSize: 'booth',
    reverbWet: 0.14,
    kick: { startHz: 132, endHz: 38, decay: 0.78, punch: 0.42, drive: 0.35, clickHz: 1600 },
    snare: { toneHz: 215, endHz: 162, toneDecay: 0.11, noiseHz: 1900, noiseDecay: 0.17, snap: 0.92, q: 0.9 },
    rim: { hz: 1640, decay: 0.04, click: 0.7 },
    clap: { hz: 1220, decay: 0.26, spread: 0.013, hits: 4 },
    hat: { baseHz: 410, hpHz: 8400, cDecay: 0.052, oDecay: 0.42, pDecay: 0.04, metallic: 0.92 },
    tom: { hi: 182, mid: 122, fl: 74, decay: 0.44, sweep: 1.3 },
    cymbal: { crashHz: 5600, crashDecay: 1.35, rideHz: 7100, rideBell: 3420, rideDecay: 0.92 },
  },
  {
    id: 'tr909_house',
    name: 'TR-909 House',
    short: '909',
    tag: 'Club Punch',
    accent: '#38bdf8',
    reverbSize: 'room',
    reverbWet: 0.20,
    kick: { startHz: 198, endHz: 52, decay: 0.38, punch: 0.95, drive: 0.42, clickHz: 3800 },
    snare: { toneHz: 235, endHz: 150, toneDecay: 0.12, noiseHz: 2900, noiseDecay: 0.19, snap: 0.95, q: 1.1 },
    rim: { hz: 1380, decay: 0.048, click: 0.95 },
    clap: { hz: 1680, decay: 0.21, spread: 0.01, hits: 3 },
    hat: { baseHz: 375, hpHz: 7600, cDecay: 0.055, oDecay: 0.48, pDecay: 0.042, metallic: 0.88 },
    tom: { hi: 225, mid: 162, fl: 108, decay: 0.30, sweep: 1.72 },
    cymbal: { crashHz: 6200, crashDecay: 1.7, rideHz: 7800, rideBell: 3900, rideDecay: 1.15 },
  },
  {
    id: 'lofi_vinyl',
    name: 'Lo-Fi Dusty Vinyl',
    short: 'Lo-Fi',
    tag: 'Warm Tape',
    accent: '#a3e635',
    reverbSize: 'booth',
    reverbWet: 0.30,
    kick: { startHz: 128, endHz: 52, decay: 0.28, punch: 0.55, drive: 0.28, clickHz: 920 },
    snare: { toneHz: 168, endHz: 118, toneDecay: 0.14, noiseHz: 1250, noiseDecay: 0.20, snap: 0.65, q: 1.8 },
    rim: { hz: 740, decay: 0.07, click: 0.6 },
    clap: { hz: 980, decay: 0.22, spread: 0.016, hits: 3 },
    hat: { baseHz: 290, hpHz: 4600, cDecay: 0.075, oDecay: 0.28, pDecay: 0.05, metallic: 0.58 },
    tom: { hi: 165, mid: 118, fl: 76, decay: 0.32, sweep: 1.4 },
    cymbal: { crashHz: 3400, crashDecay: 1.1, rideHz: 4200, rideBell: 2100, rideDecay: 0.85 },
  },
  {
    id: 'arena_rock',
    name: 'Arena Rock & Metal',
    short: 'Rock',
    tag: 'Big Room Slam',
    accent: '#f97316',
    reverbSize: 'arena',
    reverbWet: 0.34,
    kick: { startHz: 215, endHz: 48, decay: 0.30, punch: 1.0, drive: 0.52, clickHz: 4600 },
    snare: { toneHz: 204, endHz: 112, toneDecay: 0.19, noiseHz: 3200, noiseDecay: 0.31, snap: 1.0, q: 0.95 },
    rim: { hz: 1180, decay: 0.06, click: 1.0 },
    clap: { hz: 1550, decay: 0.24, spread: 0.014, hits: 4 },
    hat: { baseHz: 360, hpHz: 7900, cDecay: 0.068, oDecay: 0.58, pDecay: 0.05, metallic: 0.9 },
    tom: { hi: 210, mid: 146, fl: 84, decay: 0.48, sweep: 1.68 },
    cymbal: { crashHz: 5400, crashDecay: 2.35, rideHz: 6900, rideBell: 3250, rideDecay: 1.7 },
  },
  {
    id: 'afrobeats_perc',
    name: 'Afrobeats & Percussion',
    short: 'Afro',
    tag: 'Log Drum & Wood',
    accent: '#2dd4bf',
    reverbSize: 'room',
    reverbWet: 0.26,
    kick: { startHz: 155, endHz: 55, decay: 0.29, punch: 0.78, drive: 0.24, clickHz: 2100 },
    snare: { toneHz: 268, endHz: 175, toneDecay: 0.12, noiseHz: 2800, noiseDecay: 0.13, snap: 0.72, q: 2.1 },
    rim: { hz: 1480, decay: 0.082, click: 0.92 },
    clap: { hz: 2250, decay: 0.11, spread: 0.008, hits: 2 },
    hat: { baseHz: 460, hpHz: 6200, cDecay: 0.085, oDecay: 0.24, pDecay: 0.04, metallic: 0.55 },
    tom: { hi: 295, mid: 212, fl: 132, decay: 0.34, sweep: 1.24 },
    cymbal: { crashHz: 5800, crashDecay: 1.15, rideHz: 6500, rideBell: 2480, rideDecay: 0.88 },
  },
];

export const KIT_MAP = new Map(BUILT_IN_KITS.map((k) => [k.id, k]));

export function getKitPreset(kitId) {
  return KIT_MAP.get(kitId) || BUILT_IN_KITS[0];
}

export function createDefaultPads(kitId = 'acoustic_maple') {
  return DRUM_VOICES.map((v) => ({
    id: v.id,
    label: v.label,
    short: v.short,
    color: v.color,
    kitId,
    voiceId: v.id,
    customSampleId: null,
    customSampleName: null,
    volume: v.id === 'kick' ? 0.95 : v.id === 'snare' ? 0.90 : v.id.startsWith('hihat') ? 0.72 : 0.82,
    pan: v.defaultPan,
    pitchSemi: 0,
    decayMult: 1.0,
    reverbSend: v.id === 'kick' ? 0.08 : v.id.includes('hat') ? 0.14 : v.id === 'crash' || v.id === 'ride' ? 0.42 : 0.24,
    chokeGroup: v.defaultChoke,
  }));
}

let cachedNoiseBuf = null;
function getNoiseBuffer(ctx) {
  if (cachedNoiseBuf && cachedNoiseBuf.sampleRate === ctx.sampleRate) return cachedNoiseBuf;
  const len = Math.floor(ctx.sampleRate * 1.5);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  cachedNoiseBuf = buf;
  return buf;
}

const METAL_RATIOS = [1, 1.342, 1.231, 1.653, 1.952, 2.152];

function makeSaturationCurve(amount = 0.25) {
  const k = Math.max(0.1, amount) * 18;
  const n = 256;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export function createStudioReverbIR(ctx, size = 'studio') {
  const specs = {
    booth: { sec: 0.45, decay: 4.5, lp: 4600 },
    studio: { sec: 1.05, decay: 3.1, lp: 5800 },
    room: { sec: 1.65, decay: 2.5, lp: 6400 },
    arena: { sec: 2.85, decay: 1.85, lp: 7200 },
  };
  const s = specs[size] || specs.studio;
  const len = Math.floor(ctx.sampleRate * s.sec);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lpState = 0;
    const alpha = Math.min(0.95, s.lp / ctx.sampleRate);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, s.decay);
      const raw = (Math.random() * 2 - 1) * env;
      lpState += (raw - lpState) * alpha;
      d[i] = lpState * (i < 180 ? 0.55 + (i / 180) * 0.45 : 1);
    }
  }
  return ir;
}

export function synthesizeVoice(ctx, dryOut, wetOut, kitId, voiceId, opts = {}) {
  const kit = getKitPreset(kitId);
  const now = opts.now ?? ctx.currentTime;
  const vel = Math.max(0.08, Math.min(1.0, opts.velocity ?? 0.85));
  const pitchMul = Math.pow(2, (opts.pitchSemi || 0) / 12) * (opts.humanizePitch || 1);
  const decayMul = Math.max(0.2, Math.min(2.5, opts.decayMult ?? 1));

  const voiceBus = ctx.createGain();
  voiceBus.gain.setValueAtTime(vel, now);
  voiceBus.connect(dryOut);
  if (wetOut) voiceBus.connect(wetOut);

  const activeNodes = [];
  const track = (n) => {
    activeNodes.push(n);
    return n;
  };

  if (voiceId === 'kick') {
    const p = kit.kick;
    const dec = p.decay * decayMul;
    const osc = track(ctx.createOscillator());
    osc.type = kitId === 'tr808_hiphop' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(p.startHz * pitchMul, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, p.endHz * pitchMul), now + Math.min(0.11, dec * 0.35));

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(1.18, now + 0.003);
    env.gain.exponentialRampToValueAtTime(0.001, now + dec);

    const shaper = ctx.createWaveShaper();
    shaper.curve = makeSaturationCurve(p.drive);
    osc.connect(shaper).connect(env).connect(voiceBus);
    osc.start(now);
    osc.stop(now + dec + 0.03);

    // Beater click transient
    const click = track(ctx.createBufferSource());
    click.buffer = getNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(p.clickHz * Math.min(1.5, pitchMul), now);
    bp.Q.setValueAtTime(1.6, now);
    const cEnv = ctx.createGain();
    cEnv.gain.setValueAtTime(p.punch * 0.55, now);
    cEnv.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
    click.connect(bp).connect(cEnv).connect(voiceBus);
    click.start(now);
    click.stop(now + 0.03);
  } else if (voiceId === 'snare') {
    const p = kit.snare;
    const dec = p.noiseDecay * decayMul;
    // Shell body
    const osc = track(ctx.createOscillator());
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(p.toneHz * pitchMul, now);
    osc.frequency.exponentialRampToValueAtTime(p.endHz * pitchMul, now + p.toneDecay * 0.7);
    const tEnv = ctx.createGain();
    tEnv.gain.setValueAtTime(0.75, now);
    tEnv.gain.exponentialRampToValueAtTime(0.001, now + p.toneDecay * decayMul);
    osc.connect(tEnv).connect(voiceBus);
    osc.start(now);
    osc.stop(now + p.toneDecay * decayMul + 0.03);

    // Snare wires noise
    const nSrc = track(ctx.createBufferSource());
    nSrc.buffer = getNoiseBuffer(ctx);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(900, now);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(p.noiseHz * pitchMul, now);
    bp.Q.setValueAtTime(p.q, now);
    const nEnv = ctx.createGain();
    nEnv.gain.setValueAtTime(p.snap * 0.92, now);
    nEnv.gain.exponentialRampToValueAtTime(0.001, now + dec);
    nSrc.connect(hp).connect(bp).connect(nEnv).connect(voiceBus);
    nSrc.start(now);
    nSrc.stop(now + dec + 0.03);
  } else if (voiceId === 'rimshot') {
    const p = kit.rim;
    const dec = p.decay * decayMul;
    const o1 = track(ctx.createOscillator());
    const o2 = track(ctx.createOscillator());
    o1.type = 'triangle';
    o2.type = 'square';
    o1.frequency.setValueAtTime(p.hz * pitchMul, now);
    o2.frequency.setValueAtTime(p.hz * 1.48 * pitchMul, now);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(p.hz * 1.15 * pitchMul, now);
    bp.Q.setValueAtTime(3.2, now);
    const env = ctx.createGain();
    env.gain.setValueAtTime(p.click * 0.72, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + dec);
    o1.connect(bp);
    o2.connect(bp);
    bp.connect(env).connect(voiceBus);
    o1.start(now);
    o2.start(now);
    o1.stop(now + dec + 0.02);
    o2.stop(now + dec + 0.02);
  } else if (voiceId === 'clap') {
    const p = kit.clap;
    const dec = p.decay * decayMul;
    const src = track(ctx.createBufferSource());
    src.buffer = getNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(p.hz * pitchMul, now);
    bp.Q.setValueAtTime(1.5, now);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    for (let h = 0; h < p.hits; h++) {
      const t0 = now + h * p.spread;
      env.gain.setValueAtTime(0.85, t0);
      env.gain.exponentialRampToValueAtTime(0.18, t0 + p.spread * 0.75);
    }
    const tailAt = now + (p.hits - 1) * p.spread;
    env.gain.setValueAtTime(0.75, tailAt);
    env.gain.exponentialRampToValueAtTime(0.001, tailAt + dec);
    src.connect(bp).connect(env).connect(voiceBus);
    src.start(now);
    src.stop(tailAt + dec + 0.03);
  } else if (voiceId === 'hihat_closed' || voiceId === 'hihat_open' || voiceId === 'hihat_pedal') {
    const p = kit.hat;
    const dec =
      (voiceId === 'hihat_open' ? p.oDecay : voiceId === 'hihat_pedal' ? p.pDecay : p.cDecay) * decayMul;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(p.hpHz * Math.min(1.4, pitchMul), now);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(p.hpHz * 1.25 * Math.min(1.4, pitchMul), now);
    bp.Q.setValueAtTime(0.9, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(voiceId === 'hihat_pedal' ? 0.58 : 0.78, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + dec);
    hp.connect(bp).connect(env).connect(voiceBus);

    for (const r of METAL_RATIOS) {
      const osc = track(ctx.createOscillator());
      osc.type = 'square';
      osc.frequency.setValueAtTime(p.baseHz * r * pitchMul, now);
      const og = ctx.createGain();
      og.gain.value = (0.14 * p.metallic) / METAL_RATIOS.length * 4;
      osc.connect(og).connect(hp);
      osc.start(now);
      osc.stop(now + dec + 0.03);
    }
    const nSrc = track(ctx.createBufferSource());
    nSrc.buffer = getNoiseBuffer(ctx);
    const ng = ctx.createGain();
    ng.gain.value = 0.55;
    nSrc.connect(ng).connect(hp);
    nSrc.start(now);
    nSrc.stop(now + dec + 0.03);
  } else if (voiceId === 'tom_high' || voiceId === 'tom_mid' || voiceId === 'tom_floor') {
    const p = kit.tom;
    const baseHz = voiceId === 'tom_high' ? p.hi : voiceId === 'tom_mid' ? p.mid : p.fl;
    const dec = p.decay * (voiceId === 'tom_floor' ? 1.22 : 1.0) * decayMul;
    const osc = track(ctx.createOscillator());
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseHz * p.sweep * pitchMul, now);
    osc.frequency.exponentialRampToValueAtTime(baseHz * pitchMul, now + 0.09);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.95, now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.001, now + dec);
    osc.connect(env).connect(voiceBus);
    osc.start(now);
    osc.stop(now + dec + 0.03);

    const slap = track(ctx.createBufferSource());
    slap.buffer = getNoiseBuffer(ctx);
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(baseHz * 5.2 * pitchMul, now);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.32, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    slap.connect(lp).connect(sg).connect(voiceBus);
    slap.start(now);
    slap.stop(now + 0.06);
  } else {
    // Crash / Ride shimmer cymbals
    const p = kit.cymbal;
    const isRide = voiceId === 'ride';
    const dec = (isRide ? p.rideDecay : p.crashDecay) * decayMul;
    const centerHz = (isRide ? p.rideHz : p.crashHz) * Math.min(1.35, pitchMul);

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(centerHz * 0.65, now);
    const env = ctx.createGain();
    env.gain.setValueAtTime(isRide ? 0.52 : 0.72, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + dec);
    hp.connect(env).connect(voiceBus);

    const nSrc = track(ctx.createBufferSource());
    nSrc.buffer = getNoiseBuffer(ctx);
    nSrc.connect(hp);
    nSrc.start(now);
    nSrc.stop(now + dec + 0.04);

    if (isRide) {
      // Metallic ping bell transient
      const bell = track(ctx.createOscillator());
      bell.type = 'sine';
      bell.frequency.setValueAtTime(p.rideBell * pitchMul, now);
      const bEnv = ctx.createGain();
      bEnv.gain.setValueAtTime(0.34, now);
      bEnv.gain.exponentialRampToValueAtTime(0.001, now + Math.min(0.45, dec));
      bell.connect(bEnv).connect(voiceBus);
      bell.start(now);
      bell.stop(now + Math.min(0.5, dec + 0.04));
    }
    for (const r of METAL_RATIOS.slice(0, isRide ? 3 : 5)) {
      const osc = track(ctx.createOscillator());
      osc.type = 'square';
      osc.frequency.setValueAtTime(340 * r * pitchMul, now);
      const og = ctx.createGain();
      og.gain.value = isRide ? 0.04 : 0.055;
      osc.connect(og).connect(hp);
      osc.start(now);
      osc.stop(now + dec + 0.04);
    }
  }

  return {
    stop(fadeSec = 0.03) {
      try {
        const t = ctx.currentTime;
        voiceBus.gain.cancelScheduledValues(t);
        voiceBus.gain.setValueAtTime(Math.max(0.0001, voiceBus.gain.value), t);
        voiceBus.gain.exponentialRampToValueAtTime(0.0001, t + fadeSec);
        for (const n of activeNodes) {
          try {
            n.stop(t + fadeSec + 0.01);
          } catch {}
        }
      } catch {}
    },
  };
}
