// Playable spectrogram: synthesises notes, analyses them with an FFT and names the note or chord.
(() => {
  const canvas = document.getElementById("spectrogram");
  const readout = document.getElementById("readout");
  const keyboard = document.getElementById("keys");
  const g = canvas.getContext("2d");

  const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  const F_MIN = 90, F_MAX = 2000;
  const W = 720, H = 240;
  canvas.width = W;
  canvas.height = H;

  const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

  // Colour map from silence to loud.
  const STOPS = [[18, 15, 46], [91, 42, 134], [179, 48, 122], [242, 160, 61], [255, 243, 196]];
  const colour = (v) => {
    const x = Math.min(Math.max(v, 0), 1) * (STOPS.length - 1);
    const i = Math.min(Math.floor(x), STOPS.length - 2);
    return STOPS[i].map((c, k) => c + (STOPS[i + 1][k] - c) * (x - i));
  };

  const column = g.createImageData(2, H);
  const freqAt = (y) => F_MIN * (F_MAX / F_MIN) ** (1 - y / (H - 1));
  function drawColumn(x, level) {
    for (let y = 0; y < H; y++) {
      const [r, gr, b] = colour(level(freqAt(y)));
      for (let i = 0; i < 2; i++) column.data.set([r, gr, b, 255], (y * 2 + i) * 4);
    }
    g.putImageData(column, x, 0);
  }

  // Opening picture: a C, A minor, F, G progression computed from its harmonics.
  const INTRO = [[48, 52, 55], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
  function introLevel(x) {
    const span = W / INTRO.length;
    const chord = INTRO[Math.min(Math.floor(x / span), INTRO.length - 1)];
    const t = (x % span) / span;
    const env = t < 0.04 ? t / 0.04 : Math.exp(-1.1 * t);
    return (f) => {
      let v = 0.04 * Math.random();
      for (const note of chord) {
        for (let h = 1; h <= 4; h++) {
          const d = Math.log2(f / (hz(note) * h)) * 80;
          v += (env / h ** 0.8) * Math.exp(-d * d) * 1.25;
        }
      }
      return v;
    };
  }

  let introX = 0;
  function intro() {
    for (let n = 0; n < 6 && introX < W; n++, introX += 2) drawColumn(introX, introLevel(introX));
    if (introX < W && !audio) requestAnimationFrame(intro);
  }

  let audio, analyser, bins, master, running = false, quietFrames = 0;

  function start() {
    if (!audio) {
      audio = new (window.AudioContext || window.webkitAudioContext)();
      analyser = audio.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0.5;
      bins = new Float32Array(analyser.frequencyBinCount);
      master = audio.createGain();
      master.gain.value = 0.18;
      master.connect(analyser);
      analyser.connect(audio.destination);
    }
    audio.resume();
    quietFrames = 0;
    if (!running) {
      running = true;
      requestAnimationFrame(frame);
    }
  }

  function frame() {
    analyser.getFloatFrequencyData(bins);
    const perBin = audio.sampleRate / analyser.fftSize;
    g.drawImage(canvas, -2, 0);
    drawColumn(W - 2, (f) => (bins[Math.round(f / perBin)] + 95) / 70);

    const name = identify(perBin);
    if (name) {
      if (readout.textContent !== name) readout.textContent = name;
      quietFrames = 0;
    } else {
      quietFrames++;
    }
    // Stop scrolling once it has been silent for a while.
    if (quietFrames < 90) requestAnimationFrame(frame);
    else running = false;
  }

  function identify(perBin) {
    const lo = Math.floor(F_MIN / perBin), hi = Math.ceil(F_MAX / perBin);
    let max = -Infinity;
    for (let i = lo; i <= hi; i++) max = Math.max(max, bins[i]);
    if (max < -60) return null;

    const fundamentals = [];
    for (let i = lo; i <= hi; i++) {
      if (bins[i] < max - 18 || bins[i] <= bins[i - 1] || bins[i] < bins[i + 1]) continue;
      // Parabolic interpolation for a finer frequency estimate.
      const a = bins[i - 1], b = bins[i], c = bins[i + 1];
      const f = (i + (0.5 * (a - c)) / (a - 2 * b + c)) * perBin;
      const harmonic = fundamentals.some((f0) => {
        const r = f / f0;
        return r > 1.5 && Math.abs(r - Math.round(r)) < 0.03 * r;
      });
      if (!harmonic) fundamentals.push(f);
    }
    if (!fundamentals.length) return null;

    const midi = fundamentals.map((f) => Math.round(69 + 12 * Math.log2(f / 440)));
    const classes = new Set(midi.map((m) => m % 12));
    if (classes.size === 1) return NAMES[midi[0] % 12] + (Math.floor(midi[0] / 12) - 1);
    for (let root = 0; root < 12; root++) {
      for (const [quality, third] of [["major", 4], ["minor", 3]]) {
        const triad = [root, (root + third) % 12, (root + 7) % 12];
        if (classes.size === 3 && triad.every((n) => classes.has(n))) return `${NAMES[root]} ${quality}`;
      }
    }
    return [...classes].map((n) => NAMES[n]).join(" + ");
  }

  const keyFor = new Map();
  function play(notes) {
    start();
    const now = audio.currentTime;
    for (const note of notes) {
      const env = audio.createGain();
      env.gain.setValueAtTime(0, now);
      env.gain.linearRampToValueAtTime(1, now + 0.02);
      env.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
      env.connect(master);
      [1, 0.3, 0.1].forEach((amp, i) => {
        const osc = audio.createOscillator();
        const partial = audio.createGain();
        osc.frequency.value = hz(note) * (i + 1);
        partial.gain.value = amp;
        osc.connect(partial).connect(env);
        osc.start(now);
        osc.stop(now + 1.45);
      });
      const key = keyFor.get(note);
      if (key) {
        key.classList.add("down");
        setTimeout(() => key.classList.remove("down"), 350);
      }
    }
  }

  // Two octaves from C3.
  let whites = 0;
  for (let note = 48; note < 72; note++) {
    const name = NAMES[note % 12];
    const black = name.includes("♯");
    const key = document.createElement("button");
    key.type = "button";
    key.className = `key ${black ? "black" : "white"}`;
    key.setAttribute("aria-label", name + (Math.floor(note / 12) - 1));
    if (black) key.style.left = `${(whites / 14) * 100}%`;
    else whites++;
    key.addEventListener("click", () => play([note]));
    keyboard.append(key);
    keyFor.set(note, key);
  }

  document.querySelectorAll("[data-chord]").forEach((button) => {
    button.addEventListener("click", () => play(button.dataset.chord.split(",").map(Number)));
  });

  const TYPED = "awsedftgyhujk";
  document.addEventListener("keydown", (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const i = TYPED.indexOf(e.key.toLowerCase());
    if (i >= 0) play([60 + i]);
  });

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (; introX < W; introX += 2) drawColumn(introX, introLevel(introX));
  } else {
    intro();
  }
})();
