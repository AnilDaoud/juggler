(function () {
  'use strict';

  var D = window.JUGGLER_DATA;
  var canvas = document.getElementById('canvas');
  var ctx = canvas.getContext('2d');

  // Everything is drawn in the coordinate space of the reference recording
  // (1206 px wide). The view box is fitted and centred to the window.
  var VIEW = { x: 150, y: 130, w: 910, h: 1520 };

  var FPS = 60;
  var N = D.N;              // frames in the full small-juggler cycle
  var PERIOD = D.period;    // frames between identical looks (N / 5 jugglers)
  var NUM_SMALL = 5;

  var BALL_R = 7.5;
  var MAX_TRAIL = 60;

  var HEAD_SMALL = { rx: 23.5, ry: 30.5 };
  var HEAD_BIG = { rx: 25, ry: 31 };

  var THEMES = [
    { bg: '#ffffff', ink: '#1a1923', lift: 0 },
    { bg: '#111017', ink: '#ecebf2', lift: 0.35 }
  ];
  var BASE_COLORS = { orange: '#e77e17', red: '#b90e21', navy: '#150b75' };

  // ── settings ──────────────────────────────────────────────────

  var DEFAULTS = { speed: 1, size: 1, line: 3, trail: 0, balls: 20, hue: 0, dark: 0 };
  var LIMITS = {
    speed: [0, 3], size: [0.4, 3], line: [1, 8], trail: [0, MAX_TRAIL],
    balls: [0, 20], hue: [0, 360], dark: [0, 1]
  };
  var INTEGER = { trail: 1, balls: 1, hue: 1, dark: 1 };

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function mod(a, n) { return ((a % n) + n) % n; }

  var params = new URLSearchParams(location.search);
  var S = {};
  Object.keys(DEFAULTS).forEach(function (k) {
    var v = parseFloat(params.get(k));
    if (!isFinite(v)) { S[k] = DEFAULTS[k]; return; }
    v = clamp(v, LIMITS[k][0], LIMITS[k][1]);
    S[k] = INTEGER[k] ? Math.round(v) : v;
  });

  // Playback state. ?frame=N opens the page paused on that frame.
  var pos = 0;
  var playing = true;
  var frameParam = parseFloat(params.get('frame'));
  var pinnedFrame = isFinite(frameParam) ? params.get('frame') : null;
  if (isFinite(frameParam)) { pos = mod(frameParam, N); playing = false; }

  // ── canvas sizing ─────────────────────────────────────────────

  var W, H, dpr, scale, offX, offY;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    scale = Math.min(W / VIEW.w, H / VIEW.h);
    offX = (W - VIEW.w * scale) / 2 - VIEW.x * scale;
    offY = (H - VIEW.h * scale) / 2 - VIEW.y * scale;
  }
  window.addEventListener('resize', resize);
  resize();

  // ── colours ───────────────────────────────────────────────────

  function hexToHsl(hex) {
    var r = parseInt(hex.slice(1, 3), 16) / 255;
    var g = parseInt(hex.slice(3, 5), 16) / 255;
    var b = parseInt(hex.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var d = max - min, l = (max + min) / 2, h = 0, s = 0;
    if (d) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s * 100, l * 100];
  }

  var BASE_HSL = {};
  Object.keys(BASE_COLORS).forEach(function (c) { BASE_HSL[c] = hexToHsl(BASE_COLORS[c]); });

  var ballColor = {};
  function rebuildColors() {
    var theme = THEMES[S.dark];
    Object.keys(BASE_HSL).forEach(function (c) {
      var hsl = BASE_HSL[c];
      var l = hsl[2] + (100 - hsl[2]) * theme.lift;
      ballColor[c] = 'hsl(' + ((hsl[0] + S.hue) % 360).toFixed(1) + ' ' +
        hsl[1].toFixed(1) + '% ' + l.toFixed(1) + '%)';
    });
    document.documentElement.setAttribute('data-theme', S.dark ? 'dark' : 'light');
    var learnLink = $('learn-link');
    if (learnLink) learnLink.href = S.dark ? 'juggler-learn.html?dark=1' : 'juggler-learn.html';
  }
  rebuildColors();

  // ── sampling ──────────────────────────────────────────────────

  function cr(p0, p1, p2, p3, u) {
    var u2 = u * u, u3 = u2 * u;
    return 0.5 * ((2 * p1) + (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
  }

  // Sample a looping track of `len` entries; each entry is an array of numbers.
  function sample(track, len, f, out) {
    f = mod(f, len);
    var i = Math.floor(f), u = f - i;
    var a = track[(i - 1 + len) % len], b = track[i % len],
        c = track[(i + 1) % len], d = track[(i + 2) % len];
    for (var k = 0; k < b.length; k++) out[k] = cr(a[k], b[k], c[k], d[k], u);
    return out;
  }

  // ── drawing primitives ────────────────────────────────────────

  function line(pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (var i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.stroke();
  }

  function head(x, y, h) {
    ctx.beginPath();
    ctx.ellipse(x, y, h.rx, h.ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  function arms(hx, hy, shL, shR, a) {
    // a = [lex, ley, lhx, lhy, rex, rey, rhx, rhy] relative to head centre
    line([shL[0], shL[1], hx + a[0], hy + a[1], hx + a[2], hy + a[3]]);
    line([shR[0], shR[1], hx + a[4], hy + a[5], hx + a[6], hy + a[7]]);
  }

  function drawSmall(hx, hy, a) {
    var cx = hx + 1.5;
    head(hx, hy, HEAD_SMALL);
    ctx.beginPath();
    ctx.moveTo(cx - 52, hy + 40);
    ctx.lineTo(cx + 52, hy + 40);
    ctx.lineTo(cx + 40.5, hy + 141);
    ctx.lineTo(cx - 40.5, hy + 141);
    ctx.closePath();
    ctx.stroke();
    arms(hx, hy, [cx - 52, hy + 40], [cx + 52, hy + 40], a);
  }

  function drawBig(hx, hy, a) {
    var cx = hx + 0.5, top = hy + 41;
    head(hx, hy, HEAD_BIG);
    // three stacked trapezoids, widest on top
    var ys = [top, top + 103, top + 172, top + 244];
    var hw = [51.5, 43, 35.5, 29];
    for (var i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(cx - hw[i], ys[i]);
      ctx.lineTo(cx + hw[i], ys[i]);
      ctx.lineTo(cx + hw[i + 1], ys[i + 1]);
      ctx.lineTo(cx - hw[i + 1], ys[i + 1]);
      ctx.closePath();
      ctx.stroke();
    }
    // legs run off the bottom of the frame
    line([cx - 29, ys[3], cx - 29 - 0.41 * 150, ys[3] + 150]);
    line([cx + 29, ys[3], cx + 29 + 0.41 * 150, ys[3] + 150]);
    arms(hx, hy, [cx - 51.5, top], [cx + 51.5, top], a);
  }

  // ── balls ─────────────────────────────────────────────────────

  // Four orbits (2 orange, 1 red, 1 navy), each carrying five balls staggered
  // one slot apart. Listed slot by slot so a lower ball count still keeps a
  // balanced mix of colours.
  var orbits = [];
  ['orange', 'red', 'navy'].forEach(function (c) {
    D[c].forEach(function (orbit) { orbits.push({ color: c, orbit: orbit }); });
  });
  var ballList = [];
  for (var slot = 0; slot < NUM_SMALL; slot++) {
    orbits.forEach(function (o) {
      ballList.push({ color: o.color, orbit: o.orbit, offset: slot * PERIOD });
    });
  }
  var TRAIL_STRIDE = (MAX_TRAIL + 1) * 2;
  var trailBuf = new Float64Array(ballList.length * TRAIL_STRIDE);

  // ── scene ─────────────────────────────────────────────────────

  var tmp = [0, 0], tmp8 = new Array(8);

  function render() {
    var f = pos;
    var theme = THEMES[S.dark];

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offX, dpr * offY);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = S.line;

    // big juggler
    drawBig(D.bigHead[0], D.bigHead[1], sample(D.bigArms, PERIOD, f, tmp8));

    // the five small jugglers share one looping track, evenly staggered
    for (var j = 0; j < NUM_SMALL; j++) {
      var fj = f + j * PERIOD;
      var hp = sample(D.head, N, fj, tmp);
      var hx = hp[0], hy = hp[1];
      drawSmall(hx, hy, sample(D.arms, N, fj, tmp8));
    }

    var r = BALL_R * S.size;
    var K = S.trail;
    var i, b, base;

    // trails first, so every ball sits on top of every trail
    if (K > 0) {
      ctx.lineCap = 'butt';
      for (i = 0; i < S.balls; i++) {
        b = ballList[i];
        base = i * TRAIL_STRIDE;
        for (j = 0; j <= K; j++) {
          sample(b.orbit, N, f + b.offset - j, tmp);
          trailBuf[base + 2 * j] = tmp[0];
          trailBuf[base + 2 * j + 1] = tmp[1];
        }
        ctx.strokeStyle = ballColor[b.color];
        for (j = 0; j < K; j++) {
          var u = 1 - (j + 1) / (K + 1);   // 1 at the ball, fading to 0
          ctx.globalAlpha = 0.6 * u;
          ctx.lineWidth = 2 * r * (0.3 + 0.7 * u);
          ctx.beginPath();
          ctx.moveTo(trailBuf[base + 2 * j], trailBuf[base + 2 * j + 1]);
          ctx.lineTo(trailBuf[base + 2 * j + 2], trailBuf[base + 2 * j + 3]);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    for (i = 0; i < S.balls; i++) {
      b = ballList[i];
      sample(b.orbit, N, f + b.offset, tmp);
      ctx.fillStyle = ballColor[b.color];
      ctx.beginPath();
      ctx.arc(tmp[0], tmp[1], r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ── controls ──────────────────────────────────────────────────

  function $(id) { return document.getElementById(id); }

  var FORMAT = {
    speed: function (v) { return v.toFixed(2) + '\u00d7'; },
    size: function (v) { return v.toFixed(2) + '\u00d7'; },
    line: function (v) { return v.toFixed(2).replace(/\.?0+$/, ''); },
    trail: function (v) { return v ? v + ' frames' : 'off'; },
    balls: function (v) { return String(v); },
    hue: function (v) { return v + '\u00b0'; }
  };

  var panel = $('panel'), toggle = $('panel-toggle');
  var scrub = $('scrub'), scrubOut = $('scrub-out'), playBtn = $('play');
  var scrubbing = false;

  function showValue(k) {
    $(k + '-out').textContent = FORMAT[k](S[k]);
  }

  function syncURL() {
    var p = new URLSearchParams();
    Object.keys(DEFAULTS).forEach(function (k) {
      if (S[k] !== DEFAULTS[k]) p.set(k, INTEGER[k] ? S[k] : +S[k].toFixed(2));
    });
    if (pinnedFrame !== null) p.set('frame', pinnedFrame);
    var qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  function setPlaying(on) {
    playing = on;
    playBtn.textContent = on ? 'Pause' : 'Play';
    if (on && pinnedFrame !== null) { pinnedFrame = null; syncURL(); }
  }

  Object.keys(FORMAT).forEach(function (k) {
    var el = $(k);
    el.value = S[k];
    showValue(k);
    el.addEventListener('input', function () {
      var v = parseFloat(el.value);
      S[k] = INTEGER[k] ? Math.round(v) : v;
      showValue(k);
      if (k === 'hue') rebuildColors();
      syncURL();
    });
  });

  var darkBox = $('dark');
  darkBox.checked = !!S.dark;
  darkBox.addEventListener('change', function () {
    S.dark = darkBox.checked ? 1 : 0;
    rebuildColors();
    syncURL();
  });

  playBtn.addEventListener('click', function () { setPlaying(!playing); });

  scrub.addEventListener('pointerdown', function () { scrubbing = true; });
  ['pointerup', 'pointercancel', 'blur'].forEach(function (ev) {
    scrub.addEventListener(ev, function () { scrubbing = false; });
  });
  scrub.addEventListener('input', function () {
    pos = parseFloat(scrub.value);
    if (pinnedFrame !== null) { pinnedFrame = null; syncURL(); }
  });

  $('reset').addEventListener('click', function () {
    Object.keys(DEFAULTS).forEach(function (k) { S[k] = DEFAULTS[k]; });
    Object.keys(FORMAT).forEach(function (k) { $(k).value = S[k]; showValue(k); });
    darkBox.checked = false;
    pinnedFrame = null;
    rebuildColors();
    syncURL();
  });

  toggle.addEventListener('click', function () {
    var open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !panel.hidden) {
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      return;
    }
    if (e.code === 'Space' || e.key === ' ') {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      setPlaying(!playing);
    }
  });

  setPlaying(playing);
  rebuildColors();

  // ── loop ──────────────────────────────────────────────────────

  var last = null;

  function frame(now) {
    if (last !== null && playing) {
      var dt = Math.min(now - last, 100);   // ignore long gaps (background tabs)
      pos = mod(pos + (dt / 1000) * FPS * S.speed, N);
    }
    last = now;
    render();
    if (!panel.hidden && !scrubbing) {
      scrub.value = pos;
      scrubOut.textContent = Math.round(pos / N * 100) + '%';
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
