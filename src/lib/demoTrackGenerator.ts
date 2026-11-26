// MONOLITH — Procedural Demo Track Generator
// Generates real synthesized audio tracks using Web Audio API

export interface GeneratedTrack {
  buffer: AudioBuffer;
  waveform: number[];
}

type NoteFreq = number;

function noteToFreq(note: number): NoteFreq {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function createNoise(ctx: BaseAudioContext, duration: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * duration);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }
  return buffer;
}

// Render an offline audio context to buffer
async function renderTrack(sampleRate: number, duration: number, renderFn: (ctx: OfflineAudioContext) => void): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(sampleRate * duration), sampleRate);
  renderFn(ctx);
  return ctx.startRendering();
}

// =======================
// GENRE GENERATORS
// =======================

export async function generatePhonk(duration = 30): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const sr = ctx.sampleRate;
    const master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);

    // Sub bass (808)
    const bassNotes = [36, 36, 33, 36, 36, 33, 31, 33]; // C2, A1, G1
    const beatLen = 0.5;
    bassNotes.forEach((note, i) => {
      const time = (i * beatLen * 2) % duration;
      for (let rep = 0; rep < Math.ceil(duration / (bassNotes.length * beatLen * 2)); rep++) {
        const t = time + rep * bassNotes.length * beatLen * 2;
        if (t >= duration) return;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(noteToFreq(note), t);
        osc.frequency.exponentialRampToValueAtTime(noteToFreq(note) * 0.5, t + 0.4);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.9, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
        // Distortion via waveshaper
        const dist = ctx.createWaveShaper();
        const curve = new Float32Array(256);
        for (let j = 0; j < 256; j++) {
          const x = (j * 2) / 256 - 1;
          curve[j] = Math.tanh(x * 2.5);
        }
        dist.curve = curve;
        osc.connect(env);
        env.connect(dist);
        dist.connect(master);
        osc.start(t);
        osc.stop(t + 0.6);
      }
    });

    // Hi-hats
    for (let i = 0; i < duration / 0.25; i++) {
      const t = i * 0.25;
      const noiseLen = 0.05;
      const noiseBuf = createNoise(ctx, noiseLen);
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 8000;
      const env = ctx.createGain();
      env.gain.setValueAtTime(i % 2 === 0 ? 0.15 : 0.08, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + noiseLen);
      src.connect(hpf);
      hpf.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + noiseLen);
    }

    // Kick drum
    for (let i = 0; i < duration / 1; i++) {
      const t = i * 1;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(30, t + 0.15);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.8, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      osc.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + 0.3);
    }

    // Dark melody (detuned saw)
    const melodyNotes = [60, 63, 67, 70, 72, 70, 67, 63];
    melodyNotes.forEach((note, i) => {
      for (let rep = 0; rep < Math.ceil(duration / (melodyNotes.length * 0.5)); rep++) {
        const t = i * 0.5 + rep * melodyNotes.length * 0.5;
        if (t >= duration) return;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = noteToFreq(note);
        const osc2 = ctx.createOscillator();
        osc2.type = 'sawtooth';
        osc2.frequency.value = noteToFreq(note) * 1.005; // Slight detune
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.06, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
        const lpf = ctx.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.frequency.value = 1500;
        lpf.Q.value = 2;
        osc.connect(lpf);
        osc2.connect(lpf);
        lpf.connect(env);
        env.connect(master);
        osc.start(t);
        osc2.start(t);
        osc.stop(t + 0.5);
        osc2.stop(t + 0.5);
      }
    });
  });
}

export async function generateDarkSynthwave(duration = 30): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.3;
    master.connect(ctx.destination);

    // Arpeggio
    const arpNotes = [48, 55, 60, 64, 67, 72, 67, 64, 60, 55];
    const arpSpeed = 0.15;
    for (let i = 0; i < duration / arpSpeed; i++) {
      const t = i * arpSpeed;
      const note = arpNotes[i % arpNotes.length];
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = noteToFreq(note);
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 2000 + Math.sin(t * 0.5) * 1000;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.12, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + arpSpeed * 0.9);
      osc.connect(lpf);
      lpf.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + arpSpeed);
    }

    // Pad
    const padNotes = [36, 43, 48, 55];
    padNotes.forEach((note) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = noteToFreq(note);
      const osc2 = ctx.createOscillator();
      osc2.type = 'sawtooth';
      osc2.frequency.value = noteToFreq(note) * 1.003;
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 800;
      const env = ctx.createGain();
      env.gain.value = 0.04;
      osc.connect(lpf);
      osc2.connect(lpf);
      lpf.connect(env);
      env.connect(master);
      osc.start(0);
      osc2.start(0);
      osc.stop(duration);
      osc2.stop(duration);
    });

    // Kick
    for (let i = 0; i < duration / 0.5; i++) {
      const t = i * 0.5;
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(200, t);
      osc.frequency.exponentialRampToValueAtTime(40, t + 0.1);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.6, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      osc.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + 0.25);
    }

    // Snare / clap on 2 & 4
    for (let i = 0; i < duration / 1; i++) {
      const t = i * 1 + 0.5;
      if (t >= duration) break;
      const noise = createNoise(ctx, 0.1);
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const bpf = ctx.createBiquadFilter();
      bpf.type = 'bandpass';
      bpf.frequency.value = 3000;
      bpf.Q.value = 1;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.25, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      src.connect(bpf);
      bpf.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + 0.12);
    }
  });
}

export async function generateAmbient(duration = 45): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.25;
    master.connect(ctx.destination);

    // Evolving pad
    const chordNotes = [48, 55, 60, 64, 67];
    chordNotes.forEach((note) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = noteToFreq(note);
      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = noteToFreq(note) * 1.001;
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      // Slowly sweep filter
      lpf.frequency.setValueAtTime(400, 0);
      lpf.frequency.linearRampToValueAtTime(2000, duration * 0.4);
      lpf.frequency.linearRampToValueAtTime(600, duration * 0.8);
      lpf.frequency.linearRampToValueAtTime(300, duration);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0, 0);
      env.gain.linearRampToValueAtTime(0.08, 3);
      env.gain.linearRampToValueAtTime(0.06, duration - 3);
      env.gain.linearRampToValueAtTime(0, duration);
      osc.connect(lpf);
      osc2.connect(lpf);
      lpf.connect(env);
      env.connect(master);
      osc.start(0);
      osc2.start(0);
      osc.stop(duration);
      osc2.stop(duration);
    });

    // Shimmer high notes
    const shimmerNotes = [84, 88, 91, 96, 91, 88];
    shimmerNotes.forEach((note, i) => {
      for (let rep = 0; rep < Math.ceil(duration / (shimmerNotes.length * 3)); rep++) {
        const t = i * 3 + rep * shimmerNotes.length * 3;
        if (t >= duration) return;
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = noteToFreq(note);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(0.03, t + 1);
        env.gain.linearRampToValueAtTime(0, t + 2.8);
        osc.connect(env);
        env.connect(master);
        osc.start(t);
        osc.stop(t + 3);
      }
    });

    // Sub drone
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = noteToFreq(36);
    const subEnv = ctx.createGain();
    subEnv.gain.setValueAtTime(0, 0);
    subEnv.gain.linearRampToValueAtTime(0.15, 5);
    subEnv.gain.linearRampToValueAtTime(0.1, duration - 5);
    subEnv.gain.linearRampToValueAtTime(0, duration);
    sub.connect(subEnv);
    subEnv.connect(master);
    sub.start(0);
    sub.stop(duration);
  });
}

export async function generateTechno(duration = 30): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);
    const bpm = 130;
    const beatDur = 60 / bpm;

    // Four-on-the-floor kick
    for (let i = 0; i < duration / beatDur; i++) {
      const t = i * beatDur;
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(300, t);
      osc.frequency.exponentialRampToValueAtTime(35, t + 0.08);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.9, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + 0.3);
    }

    // Open hi-hat (offbeat)
    for (let i = 0; i < duration / beatDur; i++) {
      const t = i * beatDur + beatDur * 0.5;
      if (t >= duration) break;
      const noise = createNoise(ctx, 0.08);
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 9000;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.12, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      src.connect(hpf);
      hpf.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + 0.1);
    }

    // Acid bass line
    const acidNotes = [36, 36, 48, 36, 39, 36, 48, 43];
    const acidStepDur = beatDur * 0.5;
    for (let i = 0; i < duration / acidStepDur; i++) {
      const t = i * acidStepDur;
      const note = acidNotes[i % acidNotes.length];
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = noteToFreq(note);
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(3000 + Math.sin(t * 0.3) * 2000, t);
      lpf.frequency.exponentialRampToValueAtTime(300, t + acidStepDur * 0.8);
      lpf.Q.value = 12;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.15, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + acidStepDur * 0.9);
      osc.connect(lpf);
      lpf.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + acidStepDur);
    }

    // Clap on 2 and 4
    for (let i = 0; i < duration / (beatDur * 2); i++) {
      const t = i * beatDur * 2 + beatDur;
      if (t >= duration) break;
      const noise = createNoise(ctx, 0.06);
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const bpf = ctx.createBiquadFilter();
      bpf.type = 'bandpass';
      bpf.frequency.value = 2500;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.3, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      src.connect(bpf);
      bpf.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + 0.08);
    }
  });
}

export async function generateLofi(duration = 35): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.3;
    master.connect(ctx.destination);

    // Lo-fi filter
    const lofiFilter = ctx.createBiquadFilter();
    lofiFilter.type = 'lowpass';
    lofiFilter.frequency.value = 3500;
    lofiFilter.connect(master);

    // Chords (Rhodes-like)
    const chordProgressions = [
      [60, 64, 67, 72], // Cmaj7
      [65, 69, 72, 77], // Fmaj7
      [62, 65, 69, 74], // Dm7
      [67, 71, 74, 79], // G7
    ];
    const chordDur = 2;
    for (let bar = 0; bar < duration / chordDur; bar++) {
      const t = bar * chordDur;
      const chord = chordProgressions[bar % chordProgressions.length];
      chord.forEach((note) => {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = noteToFreq(note);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.06, t);
        env.gain.exponentialRampToValueAtTime(0.02, t + chordDur * 0.5);
        env.gain.exponentialRampToValueAtTime(0.001, t + chordDur);
        osc.connect(env);
        env.connect(lofiFilter);
        osc.start(t);
        osc.stop(t + chordDur);
      });
    }

    // Mellow drums (boom bap)
    const beatDur = 0.5;
    for (let i = 0; i < duration / beatDur; i++) {
      const t = i * beatDur;
      const beatInBar = i % 8;

      // Kick on 1 and 5-ish
      if (beatInBar === 0 || beatInBar === 5) {
        const osc = ctx.createOscillator();
        osc.frequency.setValueAtTime(120, t);
        osc.frequency.exponentialRampToValueAtTime(40, t + 0.12);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.5, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
        osc.connect(env);
        env.connect(lofiFilter);
        osc.start(t);
        osc.stop(t + 0.25);
      }

      // Snare on 3 and 7
      if (beatInBar === 2 || beatInBar === 6) {
        const noise = createNoise(ctx, 0.1);
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const bpf = ctx.createBiquadFilter();
        bpf.type = 'bandpass';
        bpf.frequency.value = 2000;
        bpf.Q.value = 0.5;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.15, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
        src.connect(bpf);
        bpf.connect(env);
        env.connect(lofiFilter);
        src.start(t);
        src.stop(t + 0.12);
      }

      // Hi-hat
      if (beatInBar % 2 === 0) {
        const noise = createNoise(ctx, 0.03);
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const hpf = ctx.createBiquadFilter();
        hpf.type = 'highpass';
        hpf.frequency.value = 7000;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.06, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
        src.connect(hpf);
        hpf.connect(env);
        env.connect(lofiFilter);
        src.start(t);
        src.stop(t + 0.04);
      }
    }

    // Vinyl crackle
    const crackleNoise = createNoise(ctx, duration);
    const crackleSrc = ctx.createBufferSource();
    crackleSrc.buffer = crackleNoise;
    const crackleBpf = ctx.createBiquadFilter();
    crackleBpf.type = 'bandpass';
    crackleBpf.frequency.value = 5000;
    crackleBpf.Q.value = 2;
    const crackleEnv = ctx.createGain();
    crackleEnv.gain.value = 0.01;
    crackleSrc.connect(crackleBpf);
    crackleBpf.connect(crackleEnv);
    crackleEnv.connect(master);
    crackleSrc.start(0);
    crackleSrc.stop(duration);
  });
}

export async function generateDarkTrap(duration = 30): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);

    // 808 slide bass
    const bassPattern = [0, 0, 1, 0, 0, 1, 0, 1]; // 1 = play
    const stepDur = 0.25;
    for (let i = 0; i < duration / stepDur; i++) {
      const t = i * stepDur;
      if (bassPattern[i % bassPattern.length] === 1) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(noteToFreq(36), t);
        osc.frequency.exponentialRampToValueAtTime(noteToFreq(24), t + 0.6);
        const dist = ctx.createWaveShaper();
        const curve = new Float32Array(256);
        for (let j = 0; j < 256; j++) {
          const x = (j * 2) / 256 - 1;
          curve[j] = Math.tanh(x * 3);
        }
        dist.curve = curve;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.7, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.8);
        osc.connect(dist);
        dist.connect(env);
        env.connect(master);
        osc.start(t);
        osc.stop(t + 0.9);
      }
    }

    // Rolling hi-hats (triplet feel)
    const hhStepDur = 60 / 140 / 3; // triplet 16ths at 140 BPM
    for (let i = 0; i < duration / hhStepDur; i++) {
      const t = i * hhStepDur;
      const noise = createNoise(ctx, 0.03);
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 10000;
      const env = ctx.createGain();
      const vel = i % 3 === 0 ? 0.12 : 0.06;
      env.gain.setValueAtTime(vel, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.025);
      src.connect(hpf);
      hpf.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + 0.04);
    }

    // Dark bell melody
    const bellNotes = [72, 75, 72, 68, 67, 68, 72, 75];
    const bellStep = 0.5;
    for (let i = 0; i < duration / bellStep; i++) {
      const t = i * bellStep;
      const note = bellNotes[i % bellNotes.length];
      // FM synthesis for bell
      const carrier = ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.value = noteToFreq(note);
      const modulator = ctx.createOscillator();
      modulator.type = 'sine';
      modulator.frequency.value = noteToFreq(note) * 2.01;
      const modGain = ctx.createGain();
      modGain.gain.setValueAtTime(noteToFreq(note) * 0.5, t);
      modGain.gain.exponentialRampToValueAtTime(1, t + 0.4);
      modulator.connect(modGain);
      modGain.connect(carrier.frequency);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.08, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      carrier.connect(env);
      env.connect(master);
      carrier.start(t);
      modulator.start(t);
      carrier.stop(t + 0.5);
      modulator.stop(t + 0.5);
    }

    // Kick
    for (let i = 0; i < duration / 1; i++) {
      const t = i * 1;
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(180, t);
      osc.frequency.exponentialRampToValueAtTime(30, t + 0.12);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.8, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + 0.3);
    }
  });
}

export async function generateDrumAndBass(duration = 30): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);
    const bpm = 174;
    const beatDur = 60 / bpm;

    // Reese bass
    for (let bar = 0; bar < duration / (beatDur * 4); bar++) {
      const t = bar * beatDur * 4;
      const note = [31, 31, 36, 34][bar % 4];
      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = noteToFreq(note);
      const osc2 = ctx.createOscillator();
      osc2.type = 'sawtooth';
      osc2.frequency.value = noteToFreq(note) * 1.008;
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(600, t);
      lpf.frequency.linearRampToValueAtTime(1200, t + beatDur * 2);
      lpf.frequency.linearRampToValueAtTime(400, t + beatDur * 4);
      lpf.Q.value = 3;
      const env = ctx.createGain();
      env.gain.value = 0.12;
      osc1.connect(lpf);
      osc2.connect(lpf);
      lpf.connect(env);
      env.connect(master);
      osc1.start(t);
      osc2.start(t);
      osc1.stop(Math.min(t + beatDur * 4, duration));
      osc2.stop(Math.min(t + beatDur * 4, duration));
    }

    // Breakbeat pattern (Amen-ish)
    const pattern = [1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0]; // K=1, S=snare positions
    const stepDur = beatDur / 2;
    for (let i = 0; i < duration / stepDur; i++) {
      const t = i * stepDur;
      const step = i % pattern.length;

      if (step === 0 || step === 6 || step === 10) {
        // Kick
        const osc = ctx.createOscillator();
        osc.frequency.setValueAtTime(250, t);
        osc.frequency.exponentialRampToValueAtTime(40, t + 0.06);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.7, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
        osc.connect(env);
        env.connect(master);
        osc.start(t);
        osc.stop(t + 0.2);
      }

      if (step === 4 || step === 12) {
        // Snare
        const noise = createNoise(ctx, 0.08);
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.3, t);
        env.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        src.connect(env);
        env.connect(master);
        src.start(t);
        src.stop(t + 0.1);
      }

      // Hi-hat every step
      const noise = createNoise(ctx, 0.02);
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 11000;
      const env = ctx.createGain();
      env.gain.setValueAtTime(pattern[step] ? 0.07 : 0.03, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.015);
      src.connect(hpf);
      hpf.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + 0.03);
    }
  });
}

export async function generateIndustrial(duration = 30): Promise<AudioBuffer> {
  return renderTrack(44100, duration, (ctx) => {
    const master = ctx.createGain();
    master.gain.value = 0.3;
    master.connect(ctx.destination);

    // Distorted kick
    for (let i = 0; i < duration / 0.5; i++) {
      const t = i * 0.5;
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(400, t);
      osc.frequency.exponentialRampToValueAtTime(25, t + 0.1);
      const dist = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let j = 0; j < 256; j++) {
        const x = (j * 2) / 256 - 1;
        curve[j] = Math.sign(x) * Math.pow(Math.abs(x), 0.3);
      }
      dist.curve = curve;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.8, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      osc.connect(dist);
      dist.connect(env);
      env.connect(master);
      osc.start(t);
      osc.stop(t + 0.35);
    }

    // Metallic noise stabs
    for (let i = 0; i < duration / 0.25; i++) {
      const t = i * 0.25;
      if (i % 4 !== 2 && i % 4 !== 3) continue;
      const noise = createNoise(ctx, 0.06);
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const bpf = ctx.createBiquadFilter();
      bpf.type = 'bandpass';
      bpf.frequency.value = 1500 + Math.sin(i * 0.7) * 1000;
      bpf.Q.value = 10;
      const dist = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let j = 0; j < 256; j++) {
        const x = (j * 2) / 256 - 1;
        curve[j] = Math.tanh(x * 5);
      }
      dist.curve = curve;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.2, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      src.connect(bpf);
      bpf.connect(dist);
      dist.connect(env);
      env.connect(master);
      src.start(t);
      src.stop(t + 0.08);
    }

    // Drone
    const drone = ctx.createOscillator();
    drone.type = 'sawtooth';
    drone.frequency.value = noteToFreq(24);
    const droneLPF = ctx.createBiquadFilter();
    droneLPF.type = 'lowpass';
    droneLPF.frequency.value = 200;
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.1;
    drone.connect(droneLPF);
    droneLPF.connect(droneGain);
    droneGain.connect(master);
    drone.start(0);
    drone.stop(duration);
  });
}

// Generate waveform peaks from AudioBuffer
export function generateWaveformPeaks(buffer: AudioBuffer, numPeaks = 200): number[] {
  const channelData = buffer.getChannelData(0);
  const samplesPerPeak = Math.floor(channelData.length / numPeaks);
  const peaks: number[] = [];
  for (let i = 0; i < numPeaks; i++) {
    let max = 0;
    for (let j = 0; j < samplesPerPeak; j++) {
      const idx = i * samplesPerPeak + j;
      if (idx < channelData.length) {
        const abs = Math.abs(channelData[idx]);
        if (abs > max) max = abs;
      }
    }
    peaks.push(max);
  }
  return peaks;
}
