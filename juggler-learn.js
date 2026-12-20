(function () {
  'use strict';

  // ═══════════════════════════════════════════════════════════════
  //  SIMULATION
  //  A stick juggler with two hands. A small neural net looks at the
  //  balls and hands and says how fast each hand should move.
  //  World units match the replica page: y points down, floor at y=900.
  // ═══════════════════════════════════════════════════════════════

  var DT = 1 / 120;            // physics step (s)
  var TICK_STEPS = 2;          // the net decides at 60 Hz
  var G = 1800;                // gravity (units/s^2)
  var FLOOR = 900;             // a ball that reaches this line is dropped
  var CX = 500;                // juggler centre line
  var HAND_Y = 650;            // reference height for "where will the ball land"
  var SHOULDER = [[CX - 52, 580], [CX + 52, 580]];
  var HOME = [[CX - 90, 660], [CX + 90, 660]];
  var ARM = 120;               // upper arm and forearm length
  var REACH = 2 * ARM - 5;
  var VMAX = 1500;             // fastest a hand may be told to move
  var HAND_K = 14;             // how quickly a hand follows its target velocity
  var CATCH_R = 40;
  var DWELL = 0.12;            // a caught ball is held this long, then thrown
  var THROW_VX_MAX = 450;      // max horizontal throw velocity from net
  var THROW_VY_MIN = 550;      // softest upward throw speed
  var THROW_VY_MAX = 1250;     // highest upward throw speed
  var MAX_BALLS = 3;
  var EPISODE = 10;            // seconds per training run

  var LAYERS = [28, 12, 10, 8];
  var N_OUT = LAYERS[LAYERS.length - 1];
  var N_PARAMS = 0;
  for (var li = 0; li < LAYERS.length - 1; li++) {
    N_PARAMS += LAYERS[li] * LAYERS[li + 1] + LAYERS[li + 1];
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randn(rng) {
    var u = 1 - rng(), v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  // ── network ───────────────────────────────────────────────────

  function makeActs() {
    return LAYERS.map(function (n) { return new Float64Array(n); });
  }

  function forward(w, acts) {
    var off = 0;
    for (var l = 0; l < LAYERS.length - 1; l++) {
      var nIn = LAYERS[l], nOut = LAYERS[l + 1], a = acts[l], o = acts[l + 1];
      var bias = off + nIn * nOut;
      for (var j = 0; j < nOut; j++) {
        var s = w[bias + j], row = off + j * nIn;
        for (var i = 0; i < nIn; i++) s += w[row + i] * a[i];
        o[j] = Math.tanh(s);
      }
      off = bias + nOut;
    }
  }

  function randomWeights(rng) {
    var w = new Float64Array(N_PARAMS), off = 0;
    for (var l = 0; l < LAYERS.length - 1; l++) {
      var nIn = LAYERS[l], nOut = LAYERS[l + 1];
      var lim = Math.sqrt(6 / (nIn + nOut));
      for (var i = 0; i < nIn * nOut; i++) w[off + i] = (rng() * 2 - 1) * lim;
      off += nIn * nOut + nOut;     // biases start at zero
    }
    return w;
  }

  // ── world ─────────────────────────────────────────────────────

  function makeSim(nBalls, seed) {
    var rng = mulberry32(seed);
    var s = {
      t: 0, over: false, survived: false,
      alt: 0, same: 0, prox: 0, dropped: -1,
      hands: [], balls: []
    };
    for (var h = 0; h < 2; h++) {
      s.hands.push({
        x: HOME[h][0] + (rng() - 0.5) * 70, y: HOME[h][1] + (rng() - 0.5) * 50,
        vx: (rng() - 0.5) * 300, vy: (rng() - 0.5) * 300, ball: -1, hold: rng() * 0.1
      });
    }
    var first = rng() < 0.5 ? 0 : 1;   // which hand starts with a ball
    for (var i = 0; i < nBalls; i++) {
      var b = { x: 0, y: 0, vx: 0, vy: 0, held: -1, lastHand: -1, color: i % 3 };
      if (i < 2) {
        var hh = (first + i) % 2;
        b.held = hh; b.x = s.hands[hh].x; b.y = s.hands[hh].y;
        s.hands[hh].ball = i;
        if (i === 1) s.hands[hh].hold = DWELL - (0.32 + rng() * 0.16);
      } else {
        b.x = CX + (rng() - 0.5) * 160; b.y = 300 + rng() * 120; b.vx = (rng() - 0.5) * 120;
      }
      s.balls.push(b);
    }
    return s;
  }

  function landTime(b) {
    var disc = b.vy * b.vy + 2 * G * (HAND_Y - b.y);
    if (disc < 0) return 0;
    return Math.max(0, (-b.vy + Math.sqrt(disc)) / G);
  }

  var slotT = [0, 0, 0], slotB = [null, null, null];

  function observe(s, inp) {
    var i, k, n = 0;
    inp.fill(0);
    // up to three free balls, soonest-to-land first
    for (i = 0; i < s.balls.length; i++) {
      var b = s.balls[i];
      if (b.held >= 0) continue;
      var t = landTime(b);
      k = n < 3 ? n : 2;
      if (n >= 3 && t >= slotT[2]) continue;
      while (k > 0 && slotT[k - 1] > t) { slotT[k] = slotT[k - 1]; slotB[k] = slotB[k - 1]; k--; }
      slotT[k] = t; slotB[k] = b;
      if (n < 3) n++;
    }
    for (k = 0; k < n; k++) {
      var sb = slotB[k], st = slotT[k];
      inp[k * 6] = (sb.x - CX) / 300;
      inp[k * 6 + 1] = (sb.y - HAND_Y) / 300;
      inp[k * 6 + 2] = sb.vx / 1000;
      inp[k * 6 + 3] = sb.vy / 1000;
      inp[k * 6 + 4] = (sb.x + sb.vx * st - CX) / 300;   // where it will come down
      inp[k * 6 + 5] = st;                               // seconds until it does
    }
    for (var h = 0; h < 2; h++) {
      var hd = s.hands[h];
      inp[18 + 2 * h] = (hd.x - CX) / 300;
      inp[19 + 2 * h] = (hd.y - HAND_Y) / 300;
      inp[22 + 2 * h] = hd.vx / VMAX;
      inp[23 + 2 * h] = hd.vy / VMAX;
      inp[26 + h] = hd.ball >= 0 ? 1 : 0;
    }
  }

  function physics(s, out) {
    var h, i, hd, b;
    var alpha = 1 - Math.exp(-DT * HAND_K);

    for (h = 0; h < 2; h++) {
      hd = s.hands[h];
      hd.vx += (out[2 * h] * VMAX - hd.vx) * alpha;
      hd.vy += (out[2 * h + 1] * VMAX - hd.vy) * alpha;
      hd.x += hd.vx * DT;
      hd.y += hd.vy * DT;
      var dx = hd.x - SHOULDER[h][0], dy = hd.y - SHOULDER[h][1];
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d > REACH) {
        hd.x = SHOULDER[h][0] + dx * REACH / d;
        hd.y = SHOULDER[h][1] + dy * REACH / d;
        hd.vx *= 0.5; hd.vy *= 0.5;
      }
      if (hd.ball >= 0) hd.hold += DT;
    }

    for (i = 0; i < s.balls.length; i++) {
      b = s.balls[i];
      if (b.held >= 0) {
        hd = s.hands[b.held];
        b.x = hd.x; b.y = hd.y; b.vx = hd.vx; b.vy = hd.vy;
        if (hd.hold >= DWELL) {
          b.vx = clamp(out[4 + 2 * b.held] * THROW_VX_MAX + 0.15 * hd.vx, -700, 700);
          b.vy = -(THROW_VY_MIN + (out[5 + 2 * b.held] + 1) * 0.5 * (THROW_VY_MAX - THROW_VY_MIN)) + 0.15 * hd.vy;
          b.lastHand = b.held;
          hd.ball = -1; hd.hold = 0; b.held = -1;
        }
        continue;
      }
      b.vy += G * DT;
      b.x += b.vx * DT;
      b.y += b.vy * DT;

      if (b.vy > 0) {
        var best = -1, bestD = CATCH_R * CATCH_R;
        for (h = 0; h < 2; h++) {
          if (s.hands[h].ball >= 0) continue;
          var ex = b.x - s.hands[h].x, ey = b.y - s.hands[h].y;
          var dd = ex * ex + ey * ey;
          if (dd < bestD) { bestD = dd; best = h; }
        }
        if (best >= 0) {
          b.held = best;
          s.hands[best].ball = i;
          s.hands[best].hold = 0;
          if (b.lastHand === best) s.same++; else s.alt++;
          continue;
        }
      }

      if (b.y > FLOOR || b.x < -300 || b.x > 1300) {
        var near = Math.min(Math.abs(b.x - s.hands[0].x), Math.abs(b.x - s.hands[1].x));
        s.prox = 4 * Math.max(0, 1 - near / 300);
        s.dropped = i;
        s.over = true;
        return;
      }
    }
  }

  var outBuf = new Float64Array(N_OUT);

  function tick(s, w, acts) {
    observe(s, acts[0]);
    forward(w, acts);
    for (var k = 0; k < N_OUT; k++) outBuf[k] = acts[LAYERS.length - 1][k];
    for (var n = 0; n < TICK_STEPS && !s.over; n++) {
      physics(s, outBuf);
      s.t += DT;
    }
  }

  function fitness(s) {
    return 10 * s.alt + 2 * s.same + 2 * s.t + s.prox + (s.survived ? 20 : 0);
  }

  var evalActs = makeActs();

  function runEpisode(w, nBalls, seed, seconds) {
    var s = makeSim(nBalls, seed);
    var ticks = Math.round(seconds * 60);
    for (var i = 0; i < ticks && !s.over; i++) tick(s, w, evalActs);
    if (!s.over) s.survived = true;
    return { fitness: fitness(s), alt: s.alt, seconds: s.t, survived: s.survived };
  }

  // ═══════════════════════════════════════════════════════════════
  //  TRAINER  (neuroevolution)
  //  A population of networks is scored by juggling for a few seconds.
  //  The best are kept, and the rest are mutated copies of them.
  // ═══════════════════════════════════════════════════════════════

  var POP = 48, ELITE = 4, PARENTS = 12, EVAL_EPS = 4, VERIFY_EPS = 16, VAL_EPS = 12;

  function Trainer(seed, mode) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.mode = mode || 0;       // 0 = automatic curriculum, otherwise a fixed ball count
    this.autoLevel = 1;
    this.gen = 0;
    this.evalIdx = 0;
    this.history = [];
    this.levelUps = [];
    this.champion = null;
    this.mastered = false;
    this.pop = [];
    for (var i = 0; i < POP; i++) this.pop.push({ w: randomWeights(this.rng), fit: 0 });
  }

  Trainer.prototype.level = function () { return this.mode || this.autoLevel; };

  // In automatic mode every brain is also tested on the easier ball counts, so
  // moving up a level can't make it forget how to juggle fewer balls.
  Trainer.prototype.episodeLevel = function (e, total, fixed) {
    if (this.mode || this.autoLevel === 1) return this.mode || 1;
    var top = this.autoLevel, n = total || EVAL_EPS;
    var easier = Math.max(1, Math.floor(n / 4));
    if (e < n - easier) return top;
    return 1 + ((e + (fixed ? 0 : this.gen)) % (top - 1));
  };

  Trainer.prototype.validate = function (w) {
    var tot = 0, ok = true;
    for (var e = 0; e < VAL_EPS; e++) {
      var r = runEpisode(w, this.episodeLevel(e, VAL_EPS, true), 424242 + e * 131, EPISODE);
      tot += r.fitness / VAL_EPS; ok = ok && r.survived;
    }
    return { fit: tot, ok: ok };
  };

  Trainer.prototype.evalNext = function () {
    var g = this.pop[this.evalIdx];
    var fit = 0, alt = 1e9, sec = 1e9, ok = true;
    for (var e = 0; e < EVAL_EPS; e++) {
      var r = runEpisode(g.w, this.episodeLevel(e, EVAL_EPS, false), this.gen * 1013 + 17 + e * 997, EPISODE);
      fit += r.fitness / EVAL_EPS;
      alt = Math.min(alt, r.alt); sec = Math.min(sec, r.seconds); ok = ok && r.survived;
    }
    g.fit = fit; g.alt = alt; g.seconds = sec; g.survived = ok;
    this.evalIdx++;
    if (this.evalIdx === this.pop.length) this.finishGeneration();
  };

  Trainer.prototype.work = function (ms) {
    var end = performance.now() + ms;
    do { this.evalNext(); } while (performance.now() < end);
  };

  // Graduation exam: the brain may drop at most 1 of VERIFY_EPS runs (15/16),
  // with most of them on the current top ball count, so a fluke can't stall it.
  Trainer.prototype.verified = function (w) {
    var top = this.mode || this.autoLevel;
    var fails = 0;
    for (var k = 0; k < VERIFY_EPS; k++) {
      var lv = k < VERIFY_EPS - 2 * (top - 1) ? top : 1 + ((k - (VERIFY_EPS - 2 * (top - 1))) % (top - 1 || 1));
      if (!runEpisode(w, lv, 90001 + k * 77 + this.gen * 7, EPISODE).survived && ++fails > 1) return false;
    }
    return true;
  };

  Trainer.prototype.finishGeneration = function () {
    var pop = this.pop, rng = this.rng, i;
    pop.sort(function (a, b) { return b.fit - a.fit; });

    var sum = 0;
    for (i = 0; i < pop.length; i++) sum += pop[i].fit;
    this.history.push({ gen: this.gen, best: pop[0].fit, mean: sum / pop.length, level: this.level() });

    // The displayed champion only changes when a challenger beats it on a fixed
    // validation set, so it doesn't flicker with lucky generations.
    var valLevel = this.mode || this.autoLevel;
    if (this.champion && this.champion.valLevel !== valLevel) {
      var re = this.validate(this.champion.w);
      this.champion.val = re.fit; this.champion.valLevel = valLevel;
    }
    var challenger = pop[0], cv = this.validate(challenger.w);
    if (!this.champion || cv.fit > this.champion.val) {
      this.champion = {
        w: challenger.w, fit: challenger.fit, alt: challenger.alt, seconds: challenger.seconds,
        gen: this.gen, level: this.level(), val: cv.fit, valLevel: valLevel
      };
    }

    var champ = this.champion;
    if (champ.val > 0 && this.verified(champ.w)) {
      if (this.mode === 0 && this.autoLevel < MAX_BALLS) {
        this.autoLevel++;
        this.levelUps.push(this.gen);
      } else if (this.level() === MAX_BALLS) {
        this.mastered = true;
      }
    }

    var next = [{ w: champ.w, fit: 0 }];
    for (i = 0; next.length < ELITE; i++) {
      if (pop[i].w !== champ.w) next.push({ w: pop[i].w, fit: 0 });
    }
    while (next.length < POP) {
      var a = pop[Math.floor(rng() * PARENTS)], b = pop[Math.floor(rng() * PARENTS)];
      var parent = a.fit > b.fit ? a : b;
      next.push({ w: this.mutate(parent.w), fit: 0 });
    }
    this.pop = next;
    this.evalIdx = 0;
    this.gen++;
  };

  var RATES = [0.05, 0.15, 0.4];
  var SIGMAS = [0.05, 0.15, 0.4];

  Trainer.prototype.mutate = function (w) {
    var rng = this.rng;
    var rate = RATES[Math.floor(rng() * 3)], sigma = SIGMAS[Math.floor(rng() * 3)];
    var c = new Float64Array(w);
    for (var i = 0; i < c.length; i++) {
      if (rng() < rate) c[i] += randn(rng) * sigma;
    }
    return c;
  };

  function makeSnapshot(tr, prevHistLen, fullHistory, resetSim) {
    var ch = tr.champion ? {
      w: tr.champion.w, fit: tr.champion.fit, alt: tr.champion.alt,
      seconds: tr.champion.seconds, gen: tr.champion.gen, level: tr.champion.level,
      val: tr.champion.val, valLevel: tr.champion.valLevel
    } : null;
    var snap = {
      type: 'state',
      seed: tr.seed,
      gen: tr.gen,
      level: tr.level(),
      autoLevel: tr.autoLevel,
      mode: tr.mode,
      mastered: tr.mastered,
      levelUps: tr.levelUps.slice(),
      champion: ch,
      fallbackW: ch ? null : tr.pop[0].w,
      resetSim: !!resetSim
    };
    if (fullHistory) snap.history = tr.history.slice();
    else if (tr.history.length > prevHistLen) snap.historyDelta = tr.history.slice(prevHistLen);
    return snap;
  }

  var core = {
    LAYERS: LAYERS, N_PARAMS: N_PARAMS, Trainer: Trainer, runEpisode: runEpisode,
    makeSim: makeSim, tick: tick, makeActs: makeActs, fitness: fitness,
    forward: forward, EPISODE: EPISODE
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = core;
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  //  WORKER
  //  Runs training off the main thread so the animation stays smooth.
  // ═══════════════════════════════════════════════════════════════

  if (typeof document === 'undefined' && typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    var wTrainer = null, wRunning = true, wSpeed = 100, wTimer = null;

    function clearTimer() {
      if (wTimer !== null) { clearTimeout(wTimer); wTimer = null; }
    }

    function schedule(delay) {
      clearTimer();
      if (!wRunning || wSpeed <= 0 || !wTrainer) return;
      wTimer = setTimeout(runSlice, delay);
    }

    function runSlice() {
      wTimer = null;
      if (!wRunning || wSpeed <= 0 || !wTrainer) return;
      var t0 = performance.now();
      var prevHistLen = wTrainer.history.length;
      wTrainer.work(25);
      var elapsed = performance.now() - t0;
      if (wTrainer.history.length > prevHistLen) {
        self.postMessage(makeSnapshot(wTrainer, prevHistLen, false, false));
      }
      var delay = wSpeed >= 100 ? 0 : Math.round(elapsed * (100 - wSpeed) / wSpeed);
      schedule(delay);
    }

    self.onmessage = function (ev) {
      var m = ev.data;
      if (!m || !m.type) return;
      if (m.type === 'init') {
        clearTimer();
        wTrainer = new Trainer(m.seed, m.mode);
        wRunning = !!m.running;
        wSpeed = clamp(m.speed, 0, 100);
        self.postMessage(makeSnapshot(wTrainer, 0, true, true));
        schedule(0);
      } else if (m.type === 'speed') {
        var prevSpeed = wSpeed;
        wSpeed = clamp(m.speed, 0, 100);
        if (wSpeed <= 0) clearTimer();
        else if (wRunning && (wTimer === null || wSpeed > prevSpeed)) schedule(0);
      } else if (m.type === 'running') {
        wRunning = !!m.running;
        if (!wRunning) clearTimer();
        else if (wSpeed > 0 && wTimer === null) schedule(0);
      } else if (m.type === 'mode' && wTrainer) {
        wTrainer.mode = m.mode;
        wTrainer.mastered = false;
        wTrainer.evalIdx = 0;
        if (wTrainer.champion) {
          var re = wTrainer.validate(wTrainer.champion.w);
          wTrainer.champion.val = re.fit;
          wTrainer.champion.valLevel = wTrainer.level();
          wTrainer.champion.fit = re.fit;
          wTrainer.champion.level = wTrainer.level();
        }
        self.postMessage(makeSnapshot(wTrainer, wTrainer.history.length, false, true));
      }
    };
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  //  PAGE
  // ═══════════════════════════════════════════════════════════════

  var SCRIPT_URL = (document.currentScript && document.currentScript.src) || 'juggler-learn.js';

  function $(id) { return document.getElementById(id); }

  var THEMES = [
    {
      bg: '#ffffff', ink: '#1a1923', muted: 'rgba(26,25,35,0.65)',
      rule: 'rgba(26,25,35,0.25)', grid: 'rgba(26,25,35,0.35)', mean: 'rgba(26,25,35,0.4)',
      pos: '#2f6fb0', neg: '#d2551c', drop: '#c0182b',
      balls: ['#e77e17', '#b90e21', '#150b75']
    },
    {
      bg: '#111017', ink: '#ecebf2', muted: 'rgba(236,235,242,0.65)',
      rule: 'rgba(236,235,242,0.25)', grid: 'rgba(236,235,242,0.35)', mean: 'rgba(236,235,242,0.45)',
      pos: '#5aa0e8', neg: '#f07b42', drop: '#f05265',
      balls: ['#f0a960', '#e3485a', '#4f45d4']
    }
  ];

  var sceneCv = $('scene'), sceneCtx = sceneCv.getContext('2d');
  var netCv = $('net'), netCtx = netCv.getContext('2d');
  var chartCv = $('chart'), chartCtx = chartCv.getContext('2d');
  var lastChartKey = '';

  var state = {
    seed: 0, mode: 0, gen: 0, level: 1, mastered: false,
    history: [], levelUps: [], champion: null, fallbackW: null,
    speed: 100, demoSpeed: 1, training: true,
    worker: null, workerReady: false, localTrainer: null,
    dark: new URLSearchParams(location.search).get('dark') === '1' ? 1 : 0,
    sim: null, simAcc: 0, simW: null, pause: 0, acts: makeActs()
  };

  function applyTheme(syncUrl) {
    document.documentElement.setAttribute('data-theme', state.dark ? 'dark' : 'light');
    $('dark').checked = !!state.dark;
    var homeLink = $('home-link');
    if (homeLink) homeLink.href = state.dark ? 'index.html?dark=1' : 'index.html';
    lastChartKey = '';
    if (syncUrl) {
      var p = new URLSearchParams(location.search);
      if (state.dark) p.set('dark', '1'); else p.delete('dark');
      var qs = p.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    }
  }

  function syncFromSnapshot(m) {
    if (!m || m.seed !== state.seed) return;
    state.gen = m.gen;
    state.level = m.level;
    state.mastered = m.mastered;
    state.levelUps = m.levelUps;
    state.champion = m.champion;
    if (m.fallbackW) state.fallbackW = m.fallbackW;
    if (m.history) {
      state.history = m.history;
      lastChartKey = '';
    } else if (m.historyDelta) {
      for (var i = 0; i < m.historyDelta.length; i++) state.history.push(m.historyDelta[i]);
    }
    if (m.resetSim) ensureSim();
  }

  function enableFallback() {
    if (state.worker) {
      try { state.worker.terminate(); } catch (err) {}
      state.worker = null;
    }
    state.workerReady = false;
    if (!state.localTrainer) {
      state.localTrainer = new Trainer(state.seed, state.mode);
      syncFromSnapshot(makeSnapshot(state.localTrainer, 0, true, true));
    }
  }

  function initWorker() {
    if (typeof Worker === 'undefined') { enableFallback(); return; }
    try {
      var w = new Worker(SCRIPT_URL);
      w.onmessage = function (ev) {
        var m = ev.data;
        if (!m || m.type !== 'state' || m.seed !== state.seed) return;
        state.workerReady = true;
        syncFromSnapshot(m);
      };
      w.onerror = function () { enableFallback(); };
      state.worker = w;
    } catch (err) {
      enableFallback();
    }
  }

  function newTrainer() {
    state.seed = (Math.random() * 1e9) | 0;
    state.mode = parseInt($('mode').value, 10);
    state.gen = 0;
    state.level = state.mode || 1;
    state.mastered = false;
    state.history = [];
    state.levelUps = [];
    state.champion = null;
    state.fallbackW = randomWeights(mulberry32(state.seed));
    state.training = true;
    state.workerReady = false;
    $('train').textContent = 'Pause training';
    lastChartKey = '';
    ensureSim();
    if (state.worker) {
      state.worker.postMessage({
        type: 'init', seed: state.seed, mode: state.mode,
        running: state.training, speed: state.speed
      });
    } else {
      state.localTrainer = new Trainer(state.seed, state.mode);
      syncFromSnapshot(makeSnapshot(state.localTrainer, 0, true, true));
    }
  }

  function currentWeights() {
    return state.champion ? state.champion.w : state.fallbackW;
  }

  function ensureSim() {
    state.simW = currentWeights();
    state.sim = makeSim(state.level, (Math.random() * 1e9) | 0);
    state.acts = makeActs();
    state.simAcc = 0;
    state.pause = 0;
    state.trails = [];
    for (var i = 0; i < state.sim.balls.length; i++) state.trails.push([]);
  }

  // ── sizing ────────────────────────────────────────────────────

  function fit(cv) {
    var dpr = window.devicePixelRatio || 1;
    var r = cv.getBoundingClientRect();
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    return { dpr: dpr, w: r.width, h: r.height };
  }

  // ── scene ─────────────────────────────────────────────────────

  var VIEW = { x: 130, y: 80, w: 740, h: 890 };

  function elbow(sh, hand) {
    var dx = hand[0] - sh[0], dy = hand[1] - sh[1];
    var d = Math.sqrt(dx * dx + dy * dy) || 1e-3;
    var reach = Math.min(d, 2 * ARM - 1);
    var h = Math.sqrt(Math.max(0, ARM * ARM - reach * reach / 4));
    var mx = sh[0] + dx / 2, my = sh[1] + dy / 2;
    var nx = -dy / d, ny = dx / d;              // unit normal to the arm
    if (ny < 0) { nx = -nx; ny = -ny; }         // elbows always bend downward
    return [mx + nx * h, my + ny * h];
  }

  function drawScene() {
    var f = fit(sceneCv), c = sceneCtx, theme = THEMES[state.dark];
    var s = state.sim;
    var scale = Math.min(f.w / VIEW.w, f.h / VIEW.h);
    var ox = (f.w - VIEW.w * scale) / 2 - VIEW.x * scale;
    var oy = (f.h - VIEW.h * scale) / 2 - VIEW.y * scale;

    c.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
    c.fillStyle = theme.bg;
    c.fillRect(0, 0, f.w, f.h);
    c.setTransform(f.dpr * scale, 0, 0, f.dpr * scale, f.dpr * ox, f.dpr * oy);
    c.lineCap = 'round'; c.lineJoin = 'round';

    // floor
    c.strokeStyle = theme.rule;
    c.lineWidth = 2;
    c.setLineDash([10, 10]);
    c.beginPath(); c.moveTo(VIEW.x - 40, FLOOR); c.lineTo(VIEW.x + VIEW.w + 40, FLOOR); c.stroke();
    c.setLineDash([]);

    // body
    c.strokeStyle = theme.ink;
    c.lineWidth = 3;
    c.beginPath(); c.ellipse(CX, 538, 23.5, 30.5, 0, 0, Math.PI * 2); c.stroke();
    c.beginPath();
    c.moveTo(CX - 52, 580); c.lineTo(CX + 52, 580);
    c.lineTo(CX + 40.5, 682); c.lineTo(CX - 40.5, 682);
    c.closePath(); c.stroke();

    for (var h = 0; h < 2; h++) {
      var hd = s.hands[h], sh = SHOULDER[h];
      var el = elbow(sh, [hd.x, hd.y]);
      c.beginPath();
      c.moveTo(sh[0], sh[1]); c.lineTo(el[0], el[1]); c.lineTo(hd.x, hd.y);
      c.stroke();
    }

    // balls and trails
    var i, b, tr, j;
    for (i = 0; i < s.balls.length; i++) {
      b = s.balls[i];
      tr = state.trails[i];
      c.strokeStyle = theme.balls[b.color];
      for (j = 1; j < tr.length; j++) {
        c.globalAlpha = 0.35 * j / tr.length;
        c.lineWidth = 9 * j / tr.length + 1;
        c.beginPath(); c.moveTo(tr[j - 1][0], tr[j - 1][1]); c.lineTo(tr[j][0], tr[j][1]); c.stroke();
      }
    }
    c.globalAlpha = 1;
    for (h = 0; h < 2; h++) {
      c.fillStyle = theme.ink;
      c.beginPath(); c.arc(s.hands[h].x, s.hands[h].y, 4.5, 0, Math.PI * 2); c.fill();
    }
    for (i = 0; i < s.balls.length; i++) {
      b = s.balls[i];
      c.fillStyle = theme.balls[b.color];
      c.beginPath(); c.arc(b.x, Math.min(b.y, FLOOR), 10, 0, Math.PI * 2); c.fill();
    }
    if (s.over && s.dropped >= 0) {
      var d = s.balls[s.dropped];
      c.strokeStyle = theme.drop; c.lineWidth = 3;
      c.beginPath(); c.arc(Math.min(Math.max(d.x, VIEW.x), VIEW.x + VIEW.w), FLOOR, 20, 0, Math.PI * 2); c.stroke();
    }
  }

  // ── network picture ───────────────────────────────────────────

  var OUT_LABELS = ['left vx', 'left vy', 'right vx', 'right vy', 'L throw x', 'L throw y', 'R throw x', 'R throw y'];

  function nodePos(l, i, w, h) {
    var padX = 46, padY = 18;
    var x = padX + (w - padX - 78) * l / (LAYERS.length - 1);
    var n = LAYERS[l];
    var y = padY + (h - 2 * padY) * (n === 1 ? 0.5 : i / (n - 1));
    return [x, y];
  }

  function drawNet() {
    var f = fit(netCv), c = netCtx, w = currentWeights(), acts = state.acts, theme = THEMES[state.dark];
    c.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
    c.clearRect(0, 0, f.w, f.h);
    var off = 0, l, i, j, maxW = 1e-9;
    for (i = 0; i < w.length; i++) maxW = Math.max(maxW, Math.abs(w[i]));

    for (l = 0; l < LAYERS.length - 1; l++) {
      var nIn = LAYERS[l], nOut = LAYERS[l + 1];
      for (j = 0; j < nOut; j++) {
        var p2 = nodePos(l + 1, j, f.w, f.h);
        for (i = 0; i < nIn; i++) {
          var wt = w[off + j * nIn + i], mag = Math.abs(wt) / maxW;
          if (mag < 0.04) continue;
          var p1 = nodePos(l, i, f.w, f.h);
          c.strokeStyle = wt > 0 ? theme.pos : theme.neg;
          c.globalAlpha = Math.min(1, 0.08 + 0.8 * mag);
          c.lineWidth = 0.3 + 2.2 * mag;
          c.beginPath(); c.moveTo(p1[0], p1[1]); c.lineTo(p2[0], p2[1]); c.stroke();
        }
      }
      off += nIn * nOut + nOut;
    }
    c.globalAlpha = 1;

    for (l = 0; l < LAYERS.length; l++) {
      for (i = 0; i < LAYERS[l]; i++) {
        var p = nodePos(l, i, f.w, f.h);
        var a = clamp(acts[l][i], -1, 1);
        var r = l === 0 ? 3.4 : 6;
        c.beginPath(); c.arc(p[0], p[1], r, 0, Math.PI * 2);
        c.fillStyle = theme.bg; c.fill();
        c.globalAlpha = Math.abs(a);
        c.fillStyle = a >= 0 ? theme.pos : theme.neg; c.fill();
        c.globalAlpha = 1;
        c.strokeStyle = theme.ink; c.lineWidth = 1; c.stroke();
      }
    }
    c.fillStyle = theme.muted;
    c.font = '11px system-ui, sans-serif';
    c.textBaseline = 'middle';
    for (i = 0; i < OUT_LABELS.length; i++) {
      var po = nodePos(LAYERS.length - 1, i, f.w, f.h);
      c.fillText(OUT_LABELS[i], po[0] + 12, po[1]);
    }
    c.textBaseline = 'alphabetic';
    c.fillText('inputs', 6, f.h - 3);
    c.fillText('hidden', nodePos(1, 0, f.w, f.h)[0] - 14, f.h - 3);
    c.fillText('hidden', nodePos(2, 0, f.w, f.h)[0] - 14, f.h - 3);
    c.fillText('outputs', f.w - 48, f.h - 3);
  }

  // ── learning chart ────────────────────────────────────────────

  function drawChart() {
    var f = fit(chartCv), c = chartCtx, hist = state.history, theme = THEMES[state.dark];
    var key = state.seed + ':' + hist.length + ':' + state.dark + ':' + f.w + 'x' + f.h + '@' + f.dpr;
    if (key === lastChartKey) return;
    lastChartKey = key;

    c.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
    c.clearRect(0, 0, f.w, f.h);
    var L = 34, R = 8, T = 8, B = 20, pw = f.w - L - R, ph = f.h - T - B;
    c.strokeStyle = theme.rule; c.lineWidth = 1;
    c.strokeRect(L + 0.5, T + 0.5, pw, ph);
    c.fillStyle = theme.muted; c.font = '11px system-ui, sans-serif';
    if (hist.length < 2) { c.fillText('learning curve appears here', L + 10, T + ph / 2); return; }

    var n = hist.length, maxY = 40, k;
    for (k = 0; k < n; k++) maxY = Math.max(maxY, hist[k].best);
    maxY = Math.ceil(maxY / 20) * 20;
    function X(g) { return L + pw * g / (n - 1); }
    function Y(v) { return T + ph * (1 - v / maxY); }

    c.strokeStyle = theme.grid; c.setLineDash([3, 4]);
    for (k = 0; k < state.levelUps.length; k++) {
      var gx = X(Math.min(state.levelUps[k], n - 1));
      c.beginPath(); c.moveTo(gx, T); c.lineTo(gx, T + ph); c.stroke();
      c.fillText(String(k + 2), gx + 3, T + 11 + 12 * (k % 2));
    }
    c.setLineDash([]);

    function series(key, color, width) {
      c.strokeStyle = color; c.lineWidth = width; c.beginPath();
      for (var g = 0; g < n; g++) {
        var x = X(g), y = Y(hist[g][key]);
        if (g === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.stroke();
    }
    series('mean', theme.mean, 1.5);
    series('best', theme.pos, 2);

    c.fillStyle = theme.muted;
    c.fillText(String(maxY), 4, T + 8);
    c.fillText('0', 22, T + ph);
    c.fillText('generation ' + hist[n - 1].gen, L, f.h - 5);
    c.fillStyle = theme.pos; c.fillText('best', f.w - 78, f.h - 5);
    c.fillStyle = theme.muted; c.fillText('average', f.w - 46, f.h - 5);
  }

  // ── stats ─────────────────────────────────────────────────────

  function updateStats() {
    var ch = state.champion, s = state.sim;
    $('st-gen').textContent = state.gen;
    $('st-level').textContent = state.level + (state.level === 1 ? ' ball' : ' balls');
    $('st-best').textContent = ch ? ch.fit.toFixed(0) : '\u2013';
    $('st-catch').textContent = s.alt + s.same;
    $('st-time').textContent = s.t.toFixed(1) + ' s';
    var msg = 'learning\u2026';
    if (state.mastered) msg = 'has learned to juggle ' + MAX_BALLS + ' balls';
    else if (!state.training) msg = 'training paused';
    $('st-note').textContent = msg;
  }

  // ── main loop ─────────────────────────────────────────────────

  function stepDemo(dt) {
    var s = state.sim;
    if (s.over || s.t >= EPISODE) {
      state.pause += dt;
      if (s.t >= EPISODE) s.survived = true;
      if (state.pause > 0.9) ensureSim();
      return;
    }
    state.simAcc += dt * 60 * state.demoSpeed;
    var steps = Math.min(4, Math.floor(state.simAcc));
    state.simAcc -= Math.floor(state.simAcc);
    for (var i = 0; i < steps && !s.over && s.t < EPISODE; i++) {
      tick(s, state.simW, state.acts);
      for (var b = 0; b < s.balls.length; b++) {
        var tr = state.trails[b];
        tr.push([s.balls[b].x, s.balls[b].y]);
        if (tr.length > 22) tr.shift();
      }
    }
  }

  var last = null;
  function frame(now) {
    var dt = last === null ? 0 : Math.min((now - last) / 1000, 0.1);
    last = now;
    if (!state.worker && state.localTrainer && state.training && state.speed > 0) {
      var prevHistLen = state.localTrainer.history.length;
      state.localTrainer.work(Math.max(1, Math.round(state.speed * 0.2)));
      if (state.localTrainer.history.length > prevHistLen) {
        syncFromSnapshot(makeSnapshot(state.localTrainer, prevHistLen, false, false));
      }
    }
    stepDemo(dt);
    drawScene();
    drawNet();
    drawChart();
    updateStats();
    requestAnimationFrame(frame);
  }

  // ── controls ──────────────────────────────────────────────────

  function setTraining(on) {
    state.training = on;
    $('train').textContent = on ? 'Pause training' : 'Resume training';
    if (state.worker) state.worker.postMessage({ type: 'running', running: on });
  }

  $('budget').addEventListener('input', function () {
    state.speed = clamp(parseFloat(this.value), 0, 100);
    $('budget-out').textContent = state.speed === 0 ? 'off' : state.speed + '%';
    if (state.worker) state.worker.postMessage({ type: 'speed', speed: state.speed });
  });
  $('demo').addEventListener('input', function () {
    state.demoSpeed = parseFloat(this.value);
    $('demo-out').textContent = state.demoSpeed.toFixed(2) + '\u00d7';
  });
  $('mode').addEventListener('change', function () {
    state.mode = parseInt(this.value, 10);
    state.mastered = false;
    if (state.worker) {
      state.worker.postMessage({ type: 'mode', mode: state.mode });
    } else if (state.localTrainer) {
      var tr = state.localTrainer;
      tr.mode = state.mode;
      tr.mastered = false;
      tr.evalIdx = 0;
      if (tr.champion) {
        var re = tr.validate(tr.champion.w);
        tr.champion.val = re.fit;
        tr.champion.valLevel = tr.level();
        tr.champion.fit = re.fit;
        tr.champion.level = tr.level();
      }
      syncFromSnapshot(makeSnapshot(tr, tr.history.length, false, true));
    }
  });
  $('dark').addEventListener('change', function () {
    state.dark = this.checked ? 1 : 0;
    applyTheme(true);
  });
  $('train').addEventListener('click', function () {
    setTraining(!state.training);
  });
  $('reset').addEventListener('click', function () {
    newTrainer();
  });

  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space' || e.key === ' ') {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      setTraining(!state.training);
    }
  });

  applyTheme(false);
  initWorker();
  newTrainer();
  requestAnimationFrame(frame);
})();
