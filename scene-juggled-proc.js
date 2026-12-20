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
  var SMALL_ARM_L1 = 92;
  var SMALL_ARM_L2 = 92;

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

  function findSplineSpan(knots, period, ft, out) {
    var n = knots.length;
    if (ft < knots[0].t) {
      out.k0 = knots[n - 1];
      out.k1 = knots[0];
      out.t0 = out.k0.t - period;
      out.t1 = out.k1.t;
    } else if (ft >= knots[n - 1].t) {
      out.k0 = knots[n - 1];
      out.k1 = knots[0];
      out.t0 = out.k0.t;
      out.t1 = out.k1.t + period;
    } else {
      var lo = 0;
      var hi = n - 1;
      while (lo + 1 < hi) {
        var mid = (lo + hi) >> 1;
        if (knots[mid].t <= ft) lo = mid;
        else hi = mid;
      }
      out.k0 = knots[lo];
      out.k1 = knots[hi];
      out.t0 = out.k0.t;
      out.t1 = out.k1.t;
    }
  }

  var tmpSpan = { k0: null, k1: null, t0: 0, t1: 0 };

  function sampleHandSpline(handSpline, t, out) {
    var ft = mod(t, handSpline.period);
    findSplineSpan(handSpline.knots, handSpline.period, ft, tmpSpan);
    var dt = tmpSpan.t1 - tmpSpan.t0;
    if (dt < 1e-6) {
      out[0] = tmpSpan.k1.x;
      out[1] = tmpSpan.k1.y;
      return out;
    }
    var u = (ft - tmpSpan.t0) / dt;
    out[0] = evalHermite(tmpSpan.k0.x, tmpSpan.k0.vx, tmpSpan.k1.x, tmpSpan.k1.vx, dt, u);
    out[1] = evalHermite(tmpSpan.k0.y, tmpSpan.k0.vy, tmpSpan.k1.y, tmpSpan.k1.vy, dt, u);
    return out;
  }

  // Smoothstep polar interpolation around a shoulder so arms swing in a
  // natural outward arc and never dip through the shoulder socket.
  function samplePolarHandSpline(handSpline, t, out) {
    var ft = mod(t, handSpline.period);
    findSplineSpan(handSpline.knots, handSpline.period, ft, tmpSpan);
    var dt = tmpSpan.t1 - tmpSpan.t0;
    var u = dt < 1e-6 ? 1 : (ft - tmpSpan.t0) / dt;
    var s = u * u * (3 - 2 * u);
    var r = tmpSpan.k0.r + (tmpSpan.k1.r - tmpSpan.k0.r) * s;
    var ang = tmpSpan.k0.ang + (tmpSpan.k1.ang - tmpSpan.k0.ang) * s;
    out[0] = handSpline.sx + handSpline.side * r * Math.cos(ang);
    out[1] = handSpline.sy + r * Math.sin(ang);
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
    samplePolarHandSpline(compiled.smallHandSplines[sg.toJuggler][sg.toHand], handTime, tmpHand);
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
      smallHandSplines: new Array(K),
      orbits: [],
      ballList: [],
      fullLoopMicro: M_LOOP,
      viewBox: { x: -400, y: -400, w: 800, h: 900 },
      smallHeadPaths: [],
      orbitPaths: [],
      focusBallPath: null
    };

    // First pass: build passing permutation and reverse lookup across (j, m)
    var totalEvents = K * M_LOOP;
    var eventNext = new Int32Array(totalEvents);
    var eventPrev = new Int32Array(totalEvents);
    var j, m, idx;

    for (j = 0; j < K; j++) {
      for (m = 0; m < M_LOOP; m++) {
        idx = j * M_LOOP + m;
        var toJ = (j + getPassDelta(passing, K, m)) % K;
        var toM = (m + B) % M_LOOP;
        var toIdx = toJ * M_LOOP + toM;
        eventNext[idx] = toIdx;
        eventPrev[toIdx] = idx;
      }
    }

    // Second pass: compute per-event trajectory-aware hand anchors & splines
    // so each small juggler actively reaches up/out/across to fetch incoming
    // balls and swings into each outgoing throw.
    var flightBeats = B - microDwell;
    var T_flight = Math.max(1e-4, flightBeats / microBps);
    var eventCatchX = new Float64Array(totalEvents);
    var eventCatchY = new Float64Array(totalEvents);
    var eventThrowX = new Float64Array(totalEvents);
    var eventThrowY = new Float64Array(totalEvents);
    var smallKnots = new Array(K);
    for (j = 0; j < K; j++) {
      smallKnots[j] = [[], []];
    }

    var pFrom = [0, 0];
    var pTo = [0, 0];
    var baseThrowX = (B % 2 === 1) ? 34 : 52;

    for (j = 0; j < K; j++) {
      for (m = 0; m < M_LOOP; m++) {
        idx = j * M_LOOP + m;
        var hand = (m % 2 === 0) ? 1 : 0;
        var side = hand === 1 ? 1 : -1;
        var sx = side * SMALL_SH_X;
        var sy = SMALL_SH_Y;

        // Incoming fetch direction (from previous sender toward this shoulder)
        var pIdx = eventPrev[idx];
        var pJ = Math.floor(pIdx / M_LOOP);
        var pM = pIdx % M_LOOP;
        var pSide = (pM % 2 === 0) ? 1 : -1;
        sampleSmallHead(compiled, pJ, pM, pFrom);
        sampleSmallHead(compiled, j, m - microDwell, pTo);
        var dxIn = (pFrom[0] + pSide * SMALL_SH_X) - (pTo[0] + sx);
        var dyIn = (pFrom[1] + SMALL_SH_Y) - (pTo[1] + sy);
        var arrVx = -dxIn / T_flight;
        var arrVy = (-dyIn + 0.5 * G_BALL * T_flight * T_flight) / T_flight;
        var arrLen = Math.hypot(arrVx, arrVy) || 1;
        var inX = -arrVx / arrLen;
        var inY = -arrVy / arrLen;
        var isPassIn = (pJ !== j);
        if (isPassIn) {
          var chInLen = Math.hypot(dxIn, dyIn) || 1;
          inX = inX * 0.45 + (dxIn / chInLen) * 0.55;
          inY = inY * 0.45 + (dyIn / chInLen) * 0.55;
          var blIn = Math.hypot(inX, inY) || 1;
          inX /= blIn;
          inY /= blIn;
        }

        // Outgoing launch direction (from this shoulder toward next receiver)
        var nIdx = eventNext[idx];
        var nJ = Math.floor(nIdx / M_LOOP);
        var nM = nIdx % M_LOOP;
        var nSide = (nM % 2 === 0) ? 1 : -1;
        sampleSmallHead(compiled, j, m, pFrom);
        sampleSmallHead(compiled, nJ, nM - microDwell, pTo);
        var dxOut = (pTo[0] + nSide * SMALL_SH_X) - (pFrom[0] + sx);
        var dyOut = (pTo[1] + SMALL_SH_Y) - (pFrom[1] + sy);
        var outVx = dxOut / T_flight;
        var outVy = (dyOut - 0.5 * G_BALL * T_flight * T_flight) / T_flight;
        var outLen = Math.hypot(outVx, outVy) || 1;
        var outX = outVx / outLen;
        var outY = outVy / outLen;
        var isPassOut = (nJ !== j);
        if (isPassOut) {
          var chOutLen = Math.hypot(dxOut, dyOut) || 1;
          outX = outX * 0.45 + (dxOut / chOutLen) * 0.55;
          outY = outY * 0.45 + (dyOut / chOutLen) * 0.55;
          var blOut = Math.hypot(outX, outY) || 1;
          outX /= blOut;
          outY /= blOut;
        }

        // Catch anchor (shoulder-relative polar): reach out/up purposefully to fetch ball
        var fx = inX * 0.85 + side * 0.35;
        var fy = inY * 0.85 - 0.08;
        var flen = Math.hypot(fx, fy) || 1;
        var catchR = clamp(isPassIn ? 148 : 112, 82, 156);
        var cAng = clamp(Math.atan2((fy / flen) * catchR, side * (fx / flen) * catchR), -0.45 * Math.PI, 0.55 * Math.PI);

        // Throw anchor (shoulder-relative polar): lower/closer, pushing toward receiver
        var throwBiasX = isPassOut ? 72 : 34;
        var throwBiasY = isPassOut ? 40 : 22;
        var rawTx = side * baseThrowX + outX * throwBiasX;
        var rawTy = 112 + outY * throwBiasY;
        var throwR = clamp(Math.hypot(rawTx - sx, rawTy - sy), 76, 146);
        var tAng = clamp(Math.atan2(rawTy - sy, side * (rawTx - sx)), -0.05 * Math.PI, 0.55 * Math.PI);
        // Keep dwell sweep compact (< 180 deg) so arms never swing the long way around
        if (tAng - cAng > 0.80 * Math.PI) cAng = tAng - 0.80 * Math.PI;
        if (cAng - tAng > 0.80 * Math.PI) cAng = tAng + 0.80 * Math.PI;

        var cx = sx + side * catchR * Math.cos(cAng);
        var cy = sy + catchR * Math.sin(cAng);
        var tx = sx + side * throwR * Math.cos(tAng);
        var ty = sy + throwR * Math.sin(tAng);

        eventCatchX[idx] = cx;
        eventCatchY[idx] = cy;
        eventThrowX[idx] = tx;
        eventThrowY[idx] = ty;

        smallKnots[j][hand].push({ t: mod(m - microDwell, M_LOOP), r: catchR, ang: cAng });
        smallKnots[j][hand].push({ t: mod(m, M_LOOP), r: throwR, ang: tAng });
      }
    }

    for (j = 0; j < K; j++) {
      smallKnots[j][0].sort(function (a, b) { return a.t - b.t; });
      smallKnots[j][1].sort(function (a, b) { return a.t - b.t; });
      compiled.smallHandSplines[j] = [
        { period: M_LOOP, sx: -SMALL_SH_X, sy: SMALL_SH_Y, side: -1, knots: smallKnots[j][0] },
        { period: M_LOOP, sx: SMALL_SH_X,  sy: SMALL_SH_Y, side: 1,  knots: smallKnots[j][1] }
      ];
    }

    // Third pass: build exact ball flight segments using the final per-event anchors
    var eventSegs = new Array(totalEvents);
    for (j = 0; j < K; j++) {
      for (m = 0; m < M_LOOP; m++) {
        idx = j * M_LOOP + m;
        var dstIdx = eventNext[idx];
        var dstJ = Math.floor(dstIdx / M_LOOP);
        var dstM = dstIdx % M_LOOP;
        var dstHand = (dstM % 2 === 0) ? 1 : 0;

        sampleSmallHead(compiled, j, m, pFrom);
        sampleSmallHead(compiled, dstJ, dstM - microDwell, pTo);

        eventSegs[idx] = {
          fromBeat: m,
          toJuggler: dstJ,
          toHand: dstHand,
          fromX: pFrom[0] + eventThrowX[idx],
          fromY: pFrom[1] + eventThrowY[idx],
          toX: pTo[0] + eventCatchX[dstIdx],
          toY: pTo[1] + eventCatchY[dstIdx]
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

    // Precompute viewBox scanning big juggler, small jugglers (hands + elbows),
    // and parabolic ball peaks.
    var minX = -260, maxX = 260;
    var minY = -45, maxY = 445;
    var pt = [0, 0];
    var vbHand = [0, 0];
    var vbElbow = [0, 0];

    var macroSamples = macroLoop * 12;
    for (var ms = 0; ms < macroSamples; ms++) {
      var mtMicro = (ms / 12) * sub;
      for (j = 0; j < K; j++) {
        sampleSmallHead(compiled, j, mtMicro, pt);
        minX = Math.min(minX, pt[0] - 50);
        maxX = Math.max(maxX, pt[0] + 50);
        minY = Math.min(minY, pt[1] - 35);
        maxY = Math.max(maxY, pt[1] + SMALL_GRAB_Y + 10);

        for (var vh = 0; vh < 2; vh++) {
          var vSide = vh === 1 ? 1 : -1;
          samplePolarHandSpline(compiled.smallHandSplines[j][vh], mtMicro, vbHand);
          var vhx = pt[0] + vbHand[0];
          var vhy = pt[1] + vbHand[1];
          solveElbow(pt[0] + vSide * SMALL_SH_X, pt[1] + SMALL_SH_Y, vhx, vhy, SMALL_ARM_L1, SMALL_ARM_L2, vSide, vbElbow);
          minX = Math.min(minX, vhx, vbElbow[0]);
          maxX = Math.max(maxX, vhx, vbElbow[0]);
          minY = Math.min(minY, vhy, vbElbow[1]);
          maxY = Math.max(maxY, vhy, vbElbow[1]);
        }
      }
    }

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
    var dwellSteps = 10;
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

      // Small jugglers each have their own trajectory-aware hand splines
      var showSmall = !!state.small;
      for (var j = 0; j < current.K; j++) {
        var sj = frame.jugglers[j + 1];
        var isFocusedJuggler = focus === 'juggler' && j === 0;
        sj.visible = showSmall;
        sj.alpha = showSmall ? (dimOthers && !isFocusedJuggler ? DIM_ALPHA : 1) : 0;
        if (!showSmall) continue;

        samplePolarHandSpline(current.smallHandSplines[j][0], t, tmpHandL);
        samplePolarHandSpline(current.smallHandSplines[j][1], t, tmpHandR);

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
