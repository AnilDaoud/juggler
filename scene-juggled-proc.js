(function () {
  'use strict';

  var Juggler = window.Juggler;
  var util = Juggler.util;
  var clamp = util.clamp;
  var mod = util.mod;

  // World-space physics and stick-figure proportions
  var G_MACRO = 1800; // gravity for small jugglers thrown by the big juggler
  var G_BALL = 4700;  // gravity for balls (G_BALL > G_MACRO gives upward arcs in free fall)
  var BALL_R = 7.5;
  var DIM_ALPHA = 0.16;

  var HEAD_BIG = { rx: 25, ry: 31 };
  var BIG_SH_X = 52;
  var BIG_SH_Y = 41;
  var BIG_ARM_L1 = 160;
  var BIG_ARM_L2 = 160;

  var HEAD_SMALL = { rx: 21, ry: 27 };
  var SMALL_SH_X = 44;
  var SMALL_SH_Y = 35;
  var SMALL_GRAB_Y = 125; // bottom-center of small torso where big juggler holds them
  var SMALL_ARM_L1 = 76;
  var SMALL_ARM_L2 = 76;

  var PALETTE = {
    c0: '#e77e17',
    c1: '#b90e21',
    c2: '#150b75',
    c3: '#0f766e',
    c4: '#7c3aed',
    c5: '#ca8a04',
    c6: '#be185d',
    c7: '#0369a1'
  };
  var PALETTE_KEYS = Object.keys(PALETTE);

  // ── math, spline & IK helpers ─────────────────────────────────

  function gcd(a, b) {
    a = Math.abs(Math.round(a));
    b = Math.abs(Math.round(b));
    while (b) {
      var t = b;
      b = a % b;
      a = t;
    }
    return a || 1;
  }

  function lcm(a, b) {
    return Math.round((a / gcd(a, b)) * b);
  }

  function evalHermite(p0, v0, p1, v1, dt, u) {
    var u2 = u * u;
    var u3 = u2 * u;
    var h00 = 2 * u3 - 3 * u2 + 1;
    var h10 = u3 - 2 * u2 + u;
    var h01 = -2 * u3 + 3 * u2;
    var h11 = u3 - u2;
    return h00 * p0 + h10 * v0 * dt + h01 * p1 + h11 * v1 * dt;
  }

  function makeHandSpline(period, catchT, catchX, catchY, catchVy, throwT, throwX, throwY, throwVy) {
    var knots = [
      { t: mod(catchT, period), x: catchX, y: catchY, vx: 0, vy: catchVy },
      { t: mod(throwT, period), x: throwX, y: throwY, vx: 0, vy: throwVy }
    ];
    knots.sort(function (a, b) { return a.t - b.t; });
    return { period: period, knots: knots };
  }

  function sampleHandSpline(handSpline, t, out) {
    var knots = handSpline.knots;
    var period = handSpline.period;
    var ft = mod(t, period);
    var n = knots.length;
    var k0, k1, t0, t1;

    if (ft < knots[0].t) {
      k0 = knots[n - 1];
      k1 = knots[0];
      t0 = k0.t - period;
      t1 = k1.t;
    } else if (ft >= knots[n - 1].t) {
      k0 = knots[n - 1];
      k1 = knots[0];
      t0 = k0.t;
      t1 = k1.t + period;
    } else {
      for (var i = 0; i < n - 1; i++) {
        if (ft >= knots[i].t && ft < knots[i + 1].t) {
          k0 = knots[i];
          k1 = knots[i + 1];
          t0 = k0.t;
          t1 = k1.t;
          break;
        }
      }
    }

    var dt = t1 - t0;
    if (dt < 1e-6) {
      out[0] = k1.x;
      out[1] = k1.y;
      return out;
    }
    var u = (ft - t0) / dt;
    out[0] = evalHermite(k0.x, k0.vx, k1.x, k1.vx, dt, u);
    out[1] = evalHermite(k0.y, k0.vy, k1.y, k1.vy, dt, u);
    return out;
  }

  function solveElbow(sx, sy, hx, hy, L1, L2, side, out) {
    var dx = hx - sx;
    var dy = hy - sy;
    var rawDist = Math.hypot(dx, dy);
    var dist = clamp(rawDist, 2, L1 + L2 - 0.5);
    var nx = rawDist > 1e-4 ? dx / rawDist : 0;
    var ny = rawDist > 1e-4 ? dy / rawDist : 1;
    var a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist);
    var h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    var mx = sx + a * nx;
    var my = sy + a * ny;
    out[0] = mx + side * h * ny;
    out[1] = my - side * h * nx;
    return out;
  }

  // ── macro & micro trajectory samplers ─────────────────────────

  function sampleMacroOrbit(compiled, orbit, uRaw, out) {
    var u = mod(uRaw, orbit.duration);
    var segs = orbit.segments;
    var segIdx = Math.min(segs.length - 1, Math.floor(u / compiled.K));
    var sg = segs[segIdx];
    var localMacro = u - segIdx * compiled.K;
    var flightMacro = compiled.K - compiled.macroDwell;

    if (localMacro <= flightMacro && flightMacro > 1e-4) {
      var T = flightMacro / compiled.macroBps;
      var tau = localMacro / compiled.macroBps;
      var vx = (sg.toX - sg.fromX) / T;
      var vy = (sg.toY - sg.fromY - 0.5 * G_MACRO * T * T) / T;
      out[0] = sg.fromX + vx * tau;
      out[1] = sg.fromY + vy * tau + 0.5 * G_MACRO * tau * tau;
      return out;
    }

    // Held by big juggler's target hand along the exact periodic hand spline.
    return sampleHandSpline(compiled.bigHandSplines[sg.toHand], u + sg.splinePhase, out);
  }

  function sampleSmallGrab(compiled, j, tMicro, out) {
    var tMacro = tMicro / compiled.sub;
    if (compiled.isOddK) {
      return sampleMacroOrbit(compiled, compiled.macroOrbits[0], tMacro + 2 * j, out);
    }
    if (j % 2 === 0) {
      return sampleMacroOrbit(compiled, compiled.macroOrbits[0], tMacro + j, out);
    }
    return sampleMacroOrbit(compiled, compiled.macroOrbits[1], tMacro + j - 2, out);
  }

  function sampleSmallHead(compiled, j, tMicro, out) {
    sampleSmallGrab(compiled, j, tMicro, out);
    out[1] -= SMALL_GRAB_Y;
    return out;
  }

  var tmpHead = [0, 0];
  var tmpHand = [0, 0];

  function sampleOrbitAt(compiled, orbit, tOrbit, out) {
    var u = mod(tOrbit, orbit.duration);
    var segs = orbit.segments;
    var segIdx = Math.min(segs.length - 1, Math.floor(u / compiled.B));
    var sg = segs[segIdx];
    var localBeat = u - segIdx * compiled.B;
    var flightBeats = compiled.B - compiled.microDwell;

    if (localBeat <= flightBeats && flightBeats > 1e-4) {
      var T = flightBeats / compiled.microBps;
      var tau = localBeat / compiled.microBps;
      var vx = (sg.toX - sg.fromX) / T;
      var vy = (sg.toY - sg.fromY - 0.5 * G_BALL * T * T) / T;
      out[0] = sg.fromX + vx * tau;
      out[1] = sg.fromY + vy * tau + 0.5 * G_BALL * tau * tau;
      return out;
    }

    var handTime = sg.fromBeat + localBeat;
    sampleSmallHead(compiled, sg.toJuggler, handTime, tmpHead);
    sampleHandSpline(compiled.smallHandSplines[sg.toHand], handTime, tmpHand);
    out[0] = tmpHead[0] + tmpHand[0];
    out[1] = tmpHead[1] + tmpHand[1];
    return out;
  }

  // ── pattern compiler ──────────────────────────────────────────

  function getPassDelta(passing, K, m) {
    if (passing === 'self') return 0;
    if (passing === 'next') return 1;
    if (passing === 'across') return K === 3 ? 2 : Math.floor(K / 2);
    // 'mixed': alternate self-throw (even micro beat / right hand) and pass (odd / left hand)
    return (m % 2 === 1) ? 1 : 0;
  }

  function normalizePassing(passing) {
    if (passing === 'mixed' || passing === 'next' || passing === 'across' || passing === 'self') {
      return passing;
    }
    return 'mixed';
  }

  function compilePattern(K, B, passing) {
    K = clamp(Math.round(K), 3, 9);
    B = clamp(Math.round(B), 1, 9);
    passing = normalizePassing(passing);

    var isOddK = K % 2 === 1;
    var macroLoop = isOddK ? 2 * K : K;
    var macroBps = clamp(1.0 + 0.27 * K, 1.6, 3.8);
    var macroDwell = 0.65;

    var bigThrowX = isOddK ? 125 : 155;
    var bigAnchors = [
      { cx: -245, cy: 115, tx: -bigThrowX, ty: 135 }, // Left (hand 0)
      { cx: 245,  cy: 115, tx: bigThrowX,  ty: 135 }  // Right (hand 1)
    ];

    // Right throws on even macro beats (0 mod 2), Left on odd macro beats (1 mod 2).
    var bigHandSplines = [
      makeHandSpline(2, 1 - macroDwell, bigAnchors[0].cx, bigAnchors[0].cy, 160, 1, bigAnchors[0].tx, bigAnchors[0].ty, -160),
      makeHandSpline(2, -macroDwell,    bigAnchors[1].cx, bigAnchors[1].cy, 160, 0, bigAnchors[1].tx, bigAnchors[1].ty, -160)
    ];

    var macroOrbits;
    if (isOddK) {
      // Single cascade orbit of length 2K shared by all K small jugglers.
      macroOrbits = [{
        duration: 2 * K,
        segments: [
          {
            fromX: bigAnchors[1].tx, fromY: bigAnchors[1].ty,
            toX: bigAnchors[0].cx,   toY: bigAnchors[0].cy,
            toHand: 0, splinePhase: 0
          },
          {
            fromX: bigAnchors[0].tx, fromY: bigAnchors[0].ty,
            toX: bigAnchors[1].cx,   toY: bigAnchors[1].cy,
            toHand: 1, splinePhase: 0
          }
        ]
      }];
    } else {
      // Two symmetric fountain orbits (even j -> Right, odd j -> Left).
      macroOrbits = [
        {
          duration: K,
          segments: [{
            fromX: bigAnchors[1].tx, fromY: bigAnchors[1].ty,
            toX: bigAnchors[1].cx,   toY: bigAnchors[1].cy,
            toHand: 1, splinePhase: 0
          }]
        },
        {
          duration: K,
          segments: [{
            fromX: bigAnchors[0].tx, fromY: bigAnchors[0].ty,
            toX: bigAnchors[0].cx,   toY: bigAnchors[0].cy,
            toHand: 0, splinePhase: 1
          }]
        }
      ];
    }

    // Micro timing synchronized as an integer subdivision of macro beats
    var idealMicroBps = Math.max(2.8, 2.05 + 0.58 * Math.pow(B, 0.88));
    var sub = clamp(Math.round(idealMicroBps / macroBps), 1, 4);
    var microBps = sub * macroBps;
    var M_LOOP = macroLoop * sub;
    var microDwell = B === 1 ? 0.35 : 0.55;

    var smallThrowX = (B % 2 === 1) ? 32 : 54;
    var smallAnchors = [
      { cx: -80, cy: 122, tx: -smallThrowX, ty: 126 }, // Left (hand 0)
      { cx: 80,  cy: 122, tx: smallThrowX,  ty: 126 }  // Right (hand 1)
    ];

    // Right throws on even micro beats (0 mod 2), Left on odd micro beats (1 mod 2).
    var smallHandSplines = [
      makeHandSpline(2, 1 - microDwell, smallAnchors[0].cx, smallAnchors[0].cy, 100, 1, smallAnchors[0].tx, smallAnchors[0].ty, -100),
      makeHandSpline(2, -microDwell,    smallAnchors[1].cx, smallAnchors[1].cy, 100, 0, smallAnchors[1].tx, smallAnchors[1].ty, -100)
    ];

    var compiled = {
      K: K,
      B: B,
      passing: passing,
      isOddK: isOddK,
      macroLoop: macroLoop,
      macroBps: macroBps,
      macroDwell: macroDwell,
      bigHandSplines: bigHandSplines,
      macroOrbits: macroOrbits,
      sub: sub,
      microBps: microBps,
      M_LOOP: M_LOOP,
      microDwell: microDwell,
      smallHandSplines: smallHandSplines,
      orbits: [],
      ballList: [],
      fullLoopMicro: M_LOOP,
      viewBox: { x: -400, y: -400, w: 800, h: 900 },
      smallHeadPaths: [],
      orbitPaths: [],
      focusBallPath: null
    };

    // Build passing permutation on (j, m) in {0..K-1} x {0..M_LOOP-1}
    var totalEvents = K * M_LOOP;
    var eventNext = new Int32Array(totalEvents);
    var eventSegs = new Array(totalEvents);
    var pFrom = [0, 0];
    var pTo = [0, 0];
    var j, m, idx;

    for (j = 0; j < K; j++) {
      for (m = 0; m < M_LOOP; m++) {
        idx = j * M_LOOP + m;
        var fromHand = (m % 2 === 0) ? 1 : 0;
        var toJ = (j + getPassDelta(passing, K, m)) % K;
        var toM = (m + B) % M_LOOP;
        var toHand = (toM % 2 === 0) ? 1 : 0;

        sampleSmallHead(compiled, j, m, pFrom);
        sampleSmallHead(compiled, toJ, toM - microDwell, pTo);

        eventNext[idx] = toJ * M_LOOP + toM;
        eventSegs[idx] = {
          fromBeat: m,
          toJuggler: toJ,
          toHand: toHand,
          fromX: pFrom[0] + smallAnchors[fromHand].tx,
          fromY: pFrom[1] + smallAnchors[fromHand].ty,
          toX: pTo[0] + smallAnchors[toHand].cx,
          toY: pTo[1] + smallAnchors[toHand].cy
        };
      }
    }

    // Group events into spatial equivalence classes under macro symmetry:
    // P_j(t) == P_{j + shiftJ}(t - 2 * sub)
    var shiftJ = isOddK ? 1 : 2;
    var shiftM = 2 * sub;
    var eventSpatial = new Int32Array(totalEvents);
    for (idx = 0; idx < totalEvents; idx++) eventSpatial[idx] = -1;
    var spatialCount = 0;
    var queue = [];

    for (var start = 0; start < totalEvents; start++) {
      if (eventSpatial[start] !== -1) continue;
      var cls = spatialCount++;
      eventSpatial[start] = cls;
      queue.length = 0;
      queue.push(start);
      while (queue.length) {
        var cur = queue.pop();
        var cj = Math.floor(cur / M_LOOP);
        var cm = cur % M_LOOP;
        var n0 = eventNext[cur];
        var n1 = ((cj + shiftJ) % K) * M_LOOP + ((cm - shiftM + M_LOOP) % M_LOOP);
        var n2 = ((cj - shiftJ + K) % K) * M_LOOP + ((cm + shiftM) % M_LOOP);
        if (eventSpatial[n0] === -1) { eventSpatial[n0] = cls; queue.push(n0); }
        if (eventSpatial[n1] === -1) { eventSpatial[n1] = cls; queue.push(n1); }
        if (eventSpatial[n2] === -1) { eventSpatial[n2] = cls; queue.push(n2); }
      }
    }

    // Decompose throw permutation into disjoint orbits
    var visited = new Uint8Array(totalEvents);
    var orbits = [];
    var spatialRepOrbit = new Array(spatialCount);
    var i;

    for (i = 0; i < totalEvents; i++) {
      if (visited[i]) continue;
      var eCur = i;
      var segs = [];
      while (!visited[eCur]) {
        visited[eCur] = 1;
        segs.push(eventSegs[eCur]);
        eCur = eventNext[eCur];
      }
      var dur = segs.length * B;
      var orb = {
        index: orbits.length,
        startBeat: i % M_LOOP,
        spatialClass: eventSpatial[i],
        segments: segs,
        duration: dur,
        ballCount: Math.round(dur / M_LOOP),
        color: PALETTE_KEYS[eventSpatial[i] % PALETTE_KEYS.length]
      };
      orbits.push(orb);
      if (!spatialRepOrbit[orb.spatialClass]) {
        spatialRepOrbit[orb.spatialClass] = orb;
      }
    }

    compiled.orbits = orbits;

    // Exact full loop duration in micro beats
    var fullLoopMicro = M_LOOP;
    for (i = 0; i < orbits.length; i++) {
      fullLoopMicro = lcm(fullLoopMicro, orbits[i].duration);
    }
    compiled.fullLoopMicro = fullLoopMicro;

    // Build ball instances round-robin across orbits so lowering the Balls
    // slider keeps a balanced mix across jugglers and colors.
    var ballList = [];
    var colorByBall = spatialCount === 1;
    var maxSlot = 0;
    for (i = 0; i < orbits.length; i++) {
      if (orbits[i].ballCount > maxSlot) maxSlot = orbits[i].ballCount;
    }
    for (var slot = 0; slot < maxSlot; slot++) {
      for (i = 0; i < orbits.length; i++) {
        var o = orbits[i];
        if (slot < o.ballCount) {
          var bIdx = ballList.length;
          ballList.push({
            index: bIdx,
            orbit: o,
            offset: slot * M_LOOP - o.startBeat,
            color: colorByBall ? PALETTE_KEYS[bIdx % PALETTE_KEYS.length] : o.color
          });
        }
      }
    }
    compiled.ballList = ballList;

    // Precompute viewBox scanning big juggler, small jugglers, and parabolic ball peaks
    var minX = -260, maxX = 260;
    var minY = -45, maxY = 445;
    var pt = [0, 0];

    var macroSamples = macroLoop * 12;
    for (j = 0; j < (isOddK ? 1 : 2); j++) {
      for (var ms = 0; ms < macroSamples; ms++) {
        sampleSmallHead(compiled, j, (ms / 12) * sub, pt);
        minX = Math.min(minX, pt[0] - 85);
        maxX = Math.max(maxX, pt[0] + 85);
        minY = Math.min(minY, pt[1] - 35);
        maxY = Math.max(maxY, pt[1] + SMALL_GRAB_Y + 10);
      }
    }

    var flightBeats = B - microDwell;
    if (flightBeats > 0.02) {
      var T = flightBeats / microBps;
      for (i = 0; i < orbits.length; i++) {
        var sgList = orbits[i].segments;
        for (var si = 0; si < sgList.length; si++) {
          var sg = sgList[si];
          minX = Math.min(minX, sg.fromX, sg.toX);
          maxX = Math.max(maxX, sg.fromX, sg.toX);
          minY = Math.min(minY, sg.fromY, sg.toY);
          maxY = Math.max(maxY, sg.fromY, sg.toY);
          var vy0 = (sg.toY - sg.fromY - 0.5 * G_BALL * T * T) / T;
          var tPeak = clamp(-vy0 / G_BALL, 0, T);
          var yPeak = sg.fromY + vy0 * tPeak + 0.5 * G_BALL * tPeak * tPeak;
          if (yPeak < minY) minY = yPeak;
        }
      }
    }

    var halfW = Math.max(360, Math.max(Math.abs(minX), Math.abs(maxX)) + 85);
    var topY = minY - 65;
    var botY = maxY + 35;
    var boxH = Math.max(700, botY - topY);
    compiled.viewBox = { x: -halfW, y: topY, w: halfW * 2, h: boxH };

    // Precompute dashed small-juggler head guide path(s)
    var headSamples = macroLoop * 24;
    var smallHeadPaths = [];
    for (var hi = 0; hi < (isOddK ? 1 : 2); hi++) {
      var hPts = new Float64Array(headSamples * 2);
      for (var hs = 0; hs < headSamples; hs++) {
        sampleSmallHead(compiled, hi, (hs / headSamples) * M_LOOP, pt);
        hPts[2 * hs] = pt[0];
        hPts[2 * hs + 1] = pt[1];
      }
      smallHeadPaths.push({
        color: 'ink',
        points: hPts,
        closed: true,
        dashed: true,
        alpha: 0.22
      });
    }
    compiled.smallHeadPaths = smallHeadPaths;

    // Precompute one closed guide polyline per distinct spatial orbit class,
    // sampling per segment so exact throw and catch cusps are always preserved.
    var orbitPaths = [];
    var spatialPathMap = new Array(spatialCount);
    var flightSteps = clamp(Math.round(flightBeats * 3), 8, 16);
    var dwellSteps = 4;
    var segSteps = flightSteps + dwellSteps;
    for (var sc = 0; sc < spatialCount; sc++) {
      var rep = spatialRepOrbit[sc];
      var nSeg = rep.segments.length;
      var oPts = new Float64Array(nSeg * segSteps * 2);
      var wp = 0;
      for (var rs = 0; rs < nSeg; rs++) {
        var baseT = rs * B;
        for (var fs = 0; fs < flightSteps; fs++) {
          sampleOrbitAt(compiled, rep, baseT + (fs / flightSteps) * flightBeats, pt);
          oPts[wp++] = pt[0];
          oPts[wp++] = pt[1];
        }
        // Sample exact catch cusp (localBeat = flightBeats) plus dwell motion
        for (var ds = 0; ds < dwellSteps; ds++) {
          sampleOrbitAt(compiled, rep, baseT + flightBeats + (ds / dwellSteps) * microDwell, pt);
          oPts[wp++] = pt[0];
          oPts[wp++] = pt[1];
        }
      }
      var gp = {
        color: colorByBall ? PALETTE_KEYS[0] : rep.color,
        points: oPts,
        closed: true,
        dashed: false,
        alpha: 0.24
      };
      orbitPaths.push(gp);
      spatialPathMap[sc] = gp;
    }
    compiled.orbitPaths = orbitPaths;

    var firstBall = ballList[0];
    var firstGuide = spatialPathMap[firstBall.orbit.spatialClass];
    compiled.focusBallPath = {
      color: firstBall.color,
      points: firstGuide.points,
      closed: true,
      dashed: false,
      alpha: 0.32
    };

    return compiled;
  }

  // ── scene definition ──────────────────────────────────────────

  var current = compilePattern(5, 3, 'mixed');
  var lastKey = '5|3|mixed';
  var tmpHandL = [0, 0];
  var tmpHandR = [0, 0];
  var tmpElbow = [0, 0];
  var tmpSmallHead = [0, 0];
  var tmpBall = [0, 0];

  var scene = {
    id: 'juggled-procedural',
    title: 'Juggled jugglers (procedural)',
    duration: current.fullLoopMicro,
    fps: current.microBps,
    trailStep: current.microBps / 60,
    stepSize: 0.25,
    viewBox: current.viewBox,
    ballRadius: BALL_R,
    maxBalls: current.ballList.length,
    palette: PALETTE,
    controls: [
      {
        type: 'range', id: 'jugglers', label: 'Small jugglers',
        min: 3, max: 9, step: 1, integer: true, default: 5,
        format: function (v) { return String(v); }
      },
      {
        type: 'range', id: 'perJuggler', label: 'Balls per juggler',
        min: 1, max: 9, step: 1, integer: true, default: 3,
        format: function (v) { return String(v); }
      },
      {
        type: 'select',
        id: 'passing',
        label: 'Ball pattern',
        default: 'mixed',
        options: [
          { value: 'mixed', label: 'Mixed (self + pass)' },
          { value: 'next', label: 'Pass around ring' },
          { value: 'across', label: 'Pass across' },
          { value: 'self', label: 'Self-juggle' }
        ]
      },
      {
        type: 'toggles',
        label: 'Visible layers',
        items: [
          { id: 'big', label: 'Big', default: 1 },
          { id: 'small', label: 'Small', default: 1 }
        ]
      },
      {
        type: 'select',
        id: 'focus',
        label: 'Spotlight',
        default: 'none',
        options: [
          { value: 'none', label: 'All equal' },
          { value: 'juggler', label: '1 small juggler' },
          { value: 'ball', label: '1 ball' }
        ]
      },
      {
        type: 'select',
        id: 'cam',
        label: 'Camera',
        default: 'fixed',
        options: [
          { value: 'fixed', label: 'Fixed view' },
          { value: 'follow', label: 'Follow 1 small juggler' }
        ]
      }
    ],

    configure: function (state) {
      var K = typeof state.jugglers === 'number' ? clamp(Math.round(state.jugglers), 3, 9) : 5;
      var B = typeof state.perJuggler === 'number' ? clamp(Math.round(state.perJuggler), 1, 9) : 3;
      var passing = normalizePassing(state.passing);
      var key = K + '|' + B + '|' + passing;
      if (key === lastKey) {
        return { rebuilt: false };
      }

      lastKey = key;
      current = compilePattern(K, B, passing);
      scene.duration = current.fullLoopMicro;
      scene.fps = current.microBps;
      scene.trailStep = current.microBps / 60;
      scene.viewBox = current.viewBox;
      scene.maxBalls = current.ballList.length;
      return { rebuilt: true };
    },

    createFrame: function () {
      var jugglers = [
        {
          visible: true,
          alpha: 1,
          bodyX: 0,
          head: { x: 0, y: 0, rx: HEAD_BIG.rx, ry: HEAD_BIG.ry },
          torso: [
            [41, 52, 144, 43],
            [144, 43, 213, 36],
            [213, 36, 285, 29]
          ],
          legs: [
            [-29, 285, -90, 435],
            [29, 285, 90, 435]
          ],
          arms: [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]]
        }
      ];

      for (var j = 0; j < current.K; j++) {
        jugglers.push({
          visible: true,
          alpha: 1,
          bodyX: 0,
          head: { x: 0, y: 0, rx: HEAD_SMALL.rx, ry: HEAD_SMALL.ry },
          torso: [[0, 0, 0, 0]],
          legs: null,
          arms: [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]]
        });
      }

      var balls = current.ballList.map(function (b) {
        return {
          index: b.index,
          color: b.color,
          x: 0,
          y: 0,
          visible: true,
          alpha: 1
        };
      });

      return { jugglers: jugglers, balls: balls };
    },

    sample: function (t, state, frame) {
      var focus = state.focus || 'none';
      var dimOthers = focus !== 'none';

      // Big juggler
      var showBig = !!state.big;
      var bigJ = frame.jugglers[0];
      bigJ.visible = showBig;
      bigJ.alpha = showBig ? (dimOthers ? DIM_ALPHA : 1) : 0;

      if (showBig) {
        var tMacro = t / current.sub;
        sampleHandSpline(current.bigHandSplines[0], tMacro, tmpHandL);
        sampleHandSpline(current.bigHandSplines[1], tMacro, tmpHandR);

        solveElbow(-BIG_SH_X, BIG_SH_Y, tmpHandL[0], tmpHandL[1], BIG_ARM_L1, BIG_ARM_L2, -1, tmpElbow);
        var bArmL = bigJ.arms[0];
        bArmL[0] = -BIG_SH_X; bArmL[1] = BIG_SH_Y;
        bArmL[2] = tmpElbow[0]; bArmL[3] = tmpElbow[1];
        bArmL[4] = tmpHandL[0]; bArmL[5] = tmpHandL[1];

        solveElbow(BIG_SH_X, BIG_SH_Y, tmpHandR[0], tmpHandR[1], BIG_ARM_L1, BIG_ARM_L2, 1, tmpElbow);
        var bArmR = bigJ.arms[1];
        bArmR[0] = BIG_SH_X; bArmR[1] = BIG_SH_Y;
        bArmR[2] = tmpElbow[0]; bArmR[3] = tmpElbow[1];
        bArmR[4] = tmpHandR[0]; bArmR[5] = tmpHandR[1];
      }

      // Small jugglers share local hand splines relative to their moving heads
      var showSmall = !!state.small;
      if (showSmall) {
        sampleHandSpline(current.smallHandSplines[0], t, tmpHandL);
        sampleHandSpline(current.smallHandSplines[1], t, tmpHandR);
      }

      for (var j = 0; j < current.K; j++) {
        var sj = frame.jugglers[j + 1];
        var isFocusedJuggler = focus === 'juggler' && j === 0;
        sj.visible = showSmall;
        sj.alpha = showSmall ? (dimOthers && !isFocusedJuggler ? DIM_ALPHA : 1) : 0;
        if (!showSmall) continue;

        sampleSmallHead(current, j, t, tmpSmallHead);
        var hx = tmpSmallHead[0];
        var hy = tmpSmallHead[1];
        sj.bodyX = hx;
        sj.head.x = hx;
        sj.head.y = hy;
        var st = sj.torso[0];
        st[0] = hy + SMALL_SH_Y;
        st[1] = SMALL_SH_X;
        st[2] = hy + SMALL_GRAB_Y;
        st[3] = 34;

        var hlx = hx + tmpHandL[0];
        var hly = hy + tmpHandL[1];
        solveElbow(hx - SMALL_SH_X, hy + SMALL_SH_Y, hlx, hly, SMALL_ARM_L1, SMALL_ARM_L2, -1, tmpElbow);
        var sArmL = sj.arms[0];
        sArmL[0] = hx - SMALL_SH_X; sArmL[1] = hy + SMALL_SH_Y;
        sArmL[2] = tmpElbow[0]; sArmL[3] = tmpElbow[1];
        sArmL[4] = hlx; sArmL[5] = hly;

        var hrx = hx + tmpHandR[0];
        var hry = hy + tmpHandR[1];
        solveElbow(hx + SMALL_SH_X, hy + SMALL_SH_Y, hrx, hry, SMALL_ARM_L1, SMALL_ARM_L2, 1, tmpElbow);
        var sArmR = sj.arms[1];
        sArmR[0] = hx + SMALL_SH_X; sArmR[1] = hy + SMALL_SH_Y;
        sArmR[2] = tmpElbow[0]; sArmR[3] = tmpElbow[1];
        sArmR[4] = hrx; sArmR[5] = hry;
      }

      // Balls
      var list = current.ballList;
      for (var i = 0; i < list.length; i++) {
        var b = list[i];
        var out = frame.balls[i];
        out.visible = true;
        out.alpha = (dimOthers && !(focus === 'ball' && i === 0)) ? DIM_ALPHA : 1;
        if (i < state.balls) {
          sampleOrbitAt(current, b.orbit, t + b.offset, tmpBall);
          out.x = tmpBall[0];
          out.y = tmpBall[1];
        }
      }
    },

    sampleBall: function (index, t, state, out) {
      var b = current.ballList[index];
      if (!b) {
        out[0] = 0;
        out[1] = 0;
        return out;
      }
      return sampleOrbitAt(current, b.orbit, t + b.offset, out);
    },

    getGuidePaths: function (state) {
      var out = [];
      var i;
      if (state.paths) {
        for (i = 0; i < current.orbitPaths.length; i++) {
          out.push(current.orbitPaths[i]);
        }
        if (state.small) {
          for (i = 0; i < current.smallHeadPaths.length; i++) {
            out.push(current.smallHeadPaths[i]);
          }
        }
        return out;
      }

      var focus = state.focus || 'none';
      if (focus === 'juggler' && state.small && current.smallHeadPaths.length) {
        out.push(current.smallHeadPaths[0]);
      } else if (focus === 'ball' && current.focusBallPath) {
        out.push(current.focusBallPath);
      }
      return out;
    },

    getFocusPoint: function (t, state, out) {
      if (state.cam !== 'follow') return null;
      return sampleSmallHead(current, 0, t, out);
    }
  };

  Juggler.registerScene(scene);
})();
