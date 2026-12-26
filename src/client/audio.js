// Synthesised sound effects. Sound is optional: every failure is swallowed.
const STORAGE_KEY = 'time-shift-muted';

function readMuted() {
  try { return window.localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

function writeMuted(muted) {
  try { window.localStorage.setItem(STORAGE_KEY, muted ? '1' : '0'); } catch { /* not remembered */ }
}

export function createAudio() {
  let context = null;
  let master = null;
  let noise = null;
  let muted = readMuted();

  /** Browsers only allow sound after a user gesture, so call this from one. */
  function unlock() {
    try {
      if (!context) {
        const Context = window.AudioContext ?? window.webkitAudioContext;
        if (!Context) return;
        context = new Context();
        master = context.createGain();
        master.gain.value = muted ? 0 : 0.5;
        master.connect(context.destination);
        noise = context.createBuffer(1, context.sampleRate / 2, context.sampleRate);
        const samples = noise.getChannelData(0);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      }
      if (context.state === 'suspended') context.resume().catch(() => {});
    } catch {
      context = null;
    }
  }

  function envelope(volume, start, duration) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    gain.connect(master);
    return gain;
  }

  function tone({ type = 'triangle', from, to = from, duration, volume, delay = 0 }) {
    const start = context.currentTime + delay;
    const oscillator = context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(from, start);
    oscillator.frequency.exponentialRampToValueAtTime(to, start + duration);
    oscillator.connect(envelope(volume, start, duration));
    oscillator.start(start);
    oscillator.stop(start + duration);
  }

  function hiss({ frequency, duration, volume }) {
    const start = context.currentTime;
    const source = context.createBufferSource();
    source.buffer = noise;
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    source.connect(filter);
    filter.connect(envelope(volume, start, duration));
    source.start(start);
    source.stop(start + duration);
  }

  const sounds = {
    fire({ owner, ghostRound }) {
      const pitch = [620, 780, 700, 880][owner];
      if (ghostRound === null) tone({ type: 'square', from: pitch, to: 170, duration: 0.11, volume: 0.13 });
      else tone({ type: 'triangle', from: pitch * 0.7, to: 150, duration: 0.09, volume: 0.09 });
    },
    wallHit({ ghostRound }) {
      hiss({ frequency: 2600, duration: 0.05, volume: ghostRound === null ? 0.16 : 0.07 });
    },
    eliminated() {
      hiss({ frequency: 700, duration: 0.4, volume: 0.7 });
      tone({ type: 'sawtooth', from: 340, to: 45, duration: 0.45, volume: 0.28 });
    },
    countdown() { tone({ from: 440, duration: 0.12, volume: 0.25 }); },
    roundStart() { tone({ from: 880, duration: 0.3, volume: 0.28 }); },
    roundOver() { tone({ from: 180, to: 1100, duration: 0.6, volume: 0.16 }); }, // the tape rewinds
    matchOver() {
      [523, 659, 784, 1047].forEach((from, i) => tone({ from, duration: 0.35, volume: 0.25, delay: 0.25 + i * 0.12 }));
    },
  };

  return {
    unlock,
    /** Plays the sound for a sim event, or for { type: 'countdown' }. */
    play(event) {
      if (muted || context?.state !== 'running' || !Object.hasOwn(sounds, event.type)) return;
      try { sounds[event.type](event); } catch { /* sound is optional */ }
    },
    toggleMute() {
      muted = !muted;
      writeMuted(muted);
      if (master) master.gain.value = muted ? 0 : 0.5;
      return muted;
    },
    get muted() { return muted; },
  };
}
