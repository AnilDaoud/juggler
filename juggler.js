(function () {
  'use strict';

  var D = window.JUGGLER_DATA;
  var canvas = document.getElementById('canvas');
  var ctx = canvas.getContext('2d');

  // Everything below is in the coordinate space of the reference recording
  // (1206 px wide). The view box is fitted and centred to the window.
  var VIEW = { x: 150, y: 130, w: 910, h: 1520 };

  var FPS = 60;
  var N = D.N;              // frames in the full small-juggler cycle
  var PERIOD = D.period;    // frames between identical looks (N / 5 jugglers)
  var NUM_SMALL = 5;

  var INK = '#1a1923';
  var BALL_R = 7.5;
  var COLORS = { orange: '#e77e17', red: '#b90e21', navy: '#150b75' };

  var HEAD_SMALL = { rx: 23.5, ry: 30.5, line: 3 };
  var HEAD_BIG = { rx: 25, ry: 31, line: 3 };

  // ?frame=N freezes the animation on one frame (handy for comparing to the reference)
  var q = /[?&]frame=(\d+(?:\.\d+)?)/.exec(location.search);
  var FIXED = q ? parseFloat(q[1]) : null;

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

  // ── sampling ──────────────────────────────────────────────────

  function cr(p0, p1, p2, p3, u) {
    var u2 = u * u, u3 = u2 * u;
    return 0.5 * ((2 * p1) + (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
  }

  // Sample a looping track of `len` entries; each entry is an array of numbers.
  function sample(track, len, f, out) {
    f = ((f % len) + len) % len;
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
    ctx.lineWidth = h.line;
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
    ctx.lineWidth = 3;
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
    ctx.lineWidth = 3;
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

  // ── scene ─────────────────────────────────────────────────────

  var tmp = [0, 0], tmp8 = new Array(8);
  var ballTracks = [];
  ['orange', 'red', 'navy'].forEach(function (c) {
    D[c].forEach(function (orbit) { ballTracks.push({ color: c, orbit: orbit }); });
  });

  function render(now) {
    var f = FIXED !== null ? FIXED : (now / 1000) * FPS;   // fractional frame index

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offX, dpr * offY);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = INK;

    // big juggler
    var bigA = sample(D.bigArms, PERIOD, f, tmp8);
    drawBig(D.bigHead[0], D.bigHead[1], bigA);

    // the five small jugglers share one looping track, evenly staggered
    for (var j = 0; j < NUM_SMALL; j++) {
      var fj = f + j * PERIOD;
      var hp = sample(D.head, N, fj, tmp);
      var hx = hp[0], hy = hp[1];
      var a = sample(D.arms, N, fj, tmp8);
      drawSmall(hx, hy, a);
    }

    // balls on top: every orbit holds five balls, staggered by one slot
    for (var t = 0; t < ballTracks.length; t++) {
      var tr = ballTracks[t];
      ctx.fillStyle = COLORS[tr.color];
      for (var k = 0; k < NUM_SMALL; k++) {
        var p = sample(tr.orbit, N, f + k * PERIOD, tmp);
        ctx.beginPath();
        ctx.arc(p[0], p[1], BALL_R, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function frame(now) {
    render(now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
