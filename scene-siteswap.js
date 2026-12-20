(function () {
  'use strict';

  var Juggler = window.Juggler;
  var util = Juggler.util;
  var clamp = util.clamp;
  var mod = util.mod;

  // World-space constants matching the stick-figure proportions of scene-juggled.
  // Calibrated so a 3-ball cascade at ~3.5 throws/s peaks ~250 px above the hands.
  var GRAVITY = 4700;
  var BALL_R = 9;
  var ARM_L1 = 92;
  var ARM_L2 = 92;
  var SH_LX = -52, SH_RX = 52, SH_Y = 40;
  var HEAD_RX = 24, HEAD_RY = 31;
  var DIM_ALPHA = 0.16;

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

  var STYLE_LABELS = {
    cascade: 'Cascade',
    reverse: 'Reverse cascade',
    shower: 'Shower',
    mills: 'Mills Mess',
    columns: 'Columns'
  };

  var PRESETS = [
    { label: '3 — Cascade', pattern: '3', style: 'cascade' },
    { label: '3 — Reverse cascade', pattern: '3', style: 'reverse' },
    { label: '3 — Mills Mess', pattern: '3', style: 'mills' },
    { label: '51 — Shower', pattern: '51', style: 'shower' },
    { label: '441 — Half-shower', pattern: '441', style: 'cascade' },
    { label: '531', pattern: '531', style: 'cascade' },
    { label: '423 — Takeouts', pattern: '423', style: 'cascade' },
    { label: '4 — Fountain', pattern: '4', style: 'columns' },
    { label: '(4,4) — Sync fountain', pattern: '(4,4)', style: 'columns' },
    { label: '(4,2x)(2x,4) — Box', pattern: '(4,2x)(2x,4)', style: 'cascade' },
    { label: '[32]3 — Multiplex (4 balls)', pattern: '[32]3', style: 'cascade' },
    { label: '5 — Cascade', pattern: '5', style: 'cascade' },
    { label: '744', pattern: '744', style: 'cascade' },
    { label: '5551', pattern: '5551', style: 'cascade' },
    { label: '6 — Fountain', pattern: '6', style: 'columns' },
    { label: '7 — Cascade', pattern: '7', style: 'cascade' },
    { label: '8 — Fountain', pattern: '8', style: 'columns' },
    { label: '9 — Cascade', pattern: '9', style: 'cascade' },
    { label: '(a,a) — 10-ball sync', pattern: '(a,a)', style: 'columns' },
    { label: 'b — 11-ball cascade', pattern: 'b', style: 'cascade' },
    { label: 'c — 12-ball fountain', pattern: 'c', style: 'columns' },
    { label: 'f — 15-ball cascade', pattern: 'f', style: 'cascade' },
    { label: 'k — 20-ball fountain', pattern: 'k', style: 'columns' }
  ];

  // ── math helpers ──────────────────────────────────────────────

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

  function parseHeightChar(ch) {
    var code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) return code - 48;       // '0'-'9'
    if (code >= 97 && code <= 122) return code - 87;      // 'a'-'z' -> 10..35
    return -1;
  }

  // ── siteswap parser & validator ───────────────────────────────

  function parseSyncSide(str, pos) {
    if (pos >= str.length) {
      return { error: 'Incomplete sync pair.' };
    }
    var throwsList = [];
    if (str[pos] === '[') {
      pos++;
      var start = pos;
      while (pos < str.length && str[pos] !== ']') {
        var mh = parseHeightChar(str[pos]);
        if (mh < 0) return { error: 'Invalid character "' + str[pos] + '" inside multiplex.' };
        pos++;
        var mx = false;
        if (pos < str.length && str[pos] === 'x') {
          mx = true;
          pos++;
        }
        if (mh === 0 && mx) return { error: '"0x" is not a valid throw.' };
        if (mh % 2 !== 0) return { error: 'Sync throws must be even numbers (got ' + mh + ').' };
        if (mh > 0) throwsList.push({ height: mh, crossing: mx });
      }
      if (pos === start || pos >= str.length || str[pos] !== ']') {
        return { error: 'Unclosed or empty multiplex bracket.' };
      }
      pos++;
      return { throws: throwsList, pos: pos };
    }

    var h = parseHeightChar(str[pos]);
    if (h < 0) return { error: 'Invalid character "' + str[pos] + '" in sync pair.' };
    pos++;
    var x = false;
    if (pos < str.length && str[pos] === 'x') {
      x = true;
      pos++;
    }
    if (h === 0 && x) return { error: '"0x" is not a valid throw.' };
    if (h % 2 !== 0) return { error: 'Sync throws must be even numbers (got ' + h + ').' };
    if (h > 0) throwsList.push({ height: h, crossing: x });
    return { throws: throwsList, pos: pos };
  }

  function parseSiteswap(raw) {
    var cleaned = String(raw || '').replace(/\s+/g, '').toLowerCase();
    if (!cleaned) return { error: 'Enter a siteswap pattern (e.g. 3, 531, (4,2x)*).' };

    var isSync = cleaned.indexOf('(') !== -1 || cleaned.indexOf(')') !== -1;
    if (isSync) {
      var expandMirror = false;
      if (cleaned[cleaned.length - 1] === '*') {
        expandMirror = true;
        cleaned = cleaned.slice(0, -1);
      }
      if (!cleaned) return { error: 'Missing sync pairs before "*".' };

      var pairs = [];
      var rawPairs = [];
      var pos = 0;
      while (pos < cleaned.length) {
        if (cleaned[pos] !== '(') {
          return { error: 'Expected "(" in synchronous pattern.' };
        }
        var pairStart = pos;
        pos++;
        var left = parseSyncSide(cleaned, pos);
        if (left.error) return left;
        pos = left.pos;
        if (pos >= cleaned.length || cleaned[pos] !== ',') {
          return { error: 'Expected "," inside sync pair.' };
        }
        pos++;
        var right = parseSyncSide(cleaned, pos);
        if (right.error) return right;
        pos = right.pos;
        if (pos >= cleaned.length || cleaned[pos] !== ')') {
          return { error: 'Expected ")" to close sync pair.' };
        }
        pos++;
        pairs.push({ left: left.throws, right: right.throws });
        rawPairs.push(cleaned.slice(pairStart, pos));
      }

      if (!pairs.length) return { error: 'No sync pairs found.' };

      if (expandMirror) {
        var origLen = pairs.length;
        for (var mp = 0; mp < origLen; mp++) {
          var orig = pairs[mp];
          pairs.push({
            left: orig.right.map(function (t) { return { height: t.height, crossing: t.crossing }; }),
            right: orig.left.map(function (t) { return { height: t.height, crossing: t.crossing }; })
          });
          var inner = rawPairs[mp].slice(1, -1);
          var comma = inner.indexOf(',');
          rawPairs.push('(' + inner.slice(comma + 1) + ',' + inner.slice(0, comma) + ')');
        }
      }

      var P = pairs.length * 2;
      var sumH = 0;
      var outCount = [];
      var inCount = [];
      var b, hand, i, th;
      for (b = 0; b < P; b++) {
        outCount.push([0, 0]);
        inCount.push([0, 0]);
      }

      for (var p = 0; p < pairs.length; p++) {
        var beat = p * 2;
        var sides = [pairs[p].left, pairs[p].right];
        for (hand = 0; hand < 2; hand++) {
          for (i = 0; i < sides[hand].length; i++) {
            th = sides[hand][i];
            sumH += th.height;
            outCount[beat][hand]++;
            var destBeat = (beat + th.height) % P;
            var destHand = th.crossing ? (1 - hand) : hand;
            inCount[destBeat][destHand]++;
          }
        }
      }

      if (sumH === 0) return { error: 'Pattern has 0 balls.' };
      if (sumH % P !== 0) {
        return { error: 'Average throw height (' + (sumH / P).toFixed(2) + ') must be a whole number.' };
      }

      for (b = 0; b < P; b += 2) {
        for (hand = 0; hand < 2; hand++) {
          if (inCount[b][hand] !== outCount[b][hand]) {
            return {
              error: 'Collision at pair ' + (b / 2 + 1) + ' (' + (hand ? 'right' : 'left') +
                ' hand receives ' + inCount[b][hand] + ', throws ' + outCount[b][hand] + ').'
            };
          }
        }
      }

      var syncTokens = rawPairs.map(function (txt, idx) {
        return { text: txt, beat: idx * 2, span: 2 };
      });

      return {
        sync: true,
        period: P,
        pairs: pairs,
        numBalls: sumH / P,
        tokens: syncTokens
      };
    }

    // Vanilla asynchronous siteswap (supports multiplex [...])
    var beats = [];
    var tokens = [];
    var idx = 0;
    while (idx < cleaned.length) {
      if (cleaned[idx] === '[') {
        var tokStart = idx;
        idx++;
        var mStart = idx;
        var mThrows = [];
        while (idx < cleaned.length && cleaned[idx] !== ']') {
          var mh2 = parseHeightChar(cleaned[idx]);
          if (mh2 < 0) return { error: 'Invalid character "' + cleaned[idx] + '" inside multiplex.' };
          if (mh2 > 0) mThrows.push(mh2);
          idx++;
        }
        if (idx === mStart || idx >= cleaned.length || cleaned[idx] !== ']') {
          return { error: 'Unclosed or empty multiplex bracket.' };
        }
        idx++;
        beats.push(mThrows);
        tokens.push({ text: cleaned.slice(tokStart, idx), beat: beats.length - 1, span: 1 });
      } else {
        var ch = cleaned[idx];
        var hv = parseHeightChar(ch);
        if (hv < 0) return { error: 'Invalid character "' + ch + '".' };
        beats.push(hv > 0 ? [hv] : []);
        tokens.push({ text: ch, beat: beats.length - 1, span: 1 });
        idx++;
      }
    }

    if (!beats.length) return { error: 'Empty pattern.' };
    var pa = beats.length;
    var sumA = 0;
    var outA = new Array(pa);
    var inA = new Array(pa);
    for (var bi = 0; bi < pa; bi++) {
      outA[bi] = 0;
      inA[bi] = 0;
    }

    for (var bj = 0; bj < pa; bj++) {
      for (var ti = 0; ti < beats[bj].length; ti++) {
        var hVal = beats[bj][ti];
        sumA += hVal;
        outA[bj]++;
        inA[(bj + hVal) % pa]++;
      }
    }

    if (sumA === 0) return { error: 'Pattern has 0 balls.' };
    if (sumA % pa !== 0) {
      return { error: 'Average throw height (' + (sumA / pa).toFixed(2) + ') must be a whole number.' };
    }

    for (var bk = 0; bk < pa; bk++) {
      if (inA[bk] !== outA[bk]) {
        return {
          error: 'Collision on beat ' + (bk + 1) + ' (' + inA[bk] + ' land, ' + outA[bk] + ' thrown).'
        };
      }
    }

    return {
      sync: false,
      period: pa,
      beats: beats,
      numBalls: sumA / pa,
      tokens: tokens
    };
  }

  // ── hand anchors, splines & arm IK ────────────────────────────

  function getHandAnchors(style, beat, hand, height, crossing) {
    var side = hand === 1 ? 1 : -1;
    if (style === 'reverse') {
      return { cx: side * 36, cy: 156, tx: side * 100, ty: 152 };
    }
    if (style === 'columns') {
      return { cx: side * 74, cy: 148, tx: side * 74, ty: 162 };
    }
    if (style === 'shower') {
      if (height === 1 || (height === 2 && crossing)) {
        return { cx: side * 102, cy: 146, tx: side * 34, ty: 158 };
      }
      return { cx: side * 42, cy: 158, tx: side * 104, ty: 148 };
    }
    if (style === 'mills') {
      var m = mod(beat, 6);
      var s = m < 3 ? 1 : -1;
      var k = m % 3;
      if (k === 0) return { cx: s * 10, cy: 152, tx: s * -55, ty: 158 };
      if (k === 1) return { cx: s * -75, cy: 150, tx: s * 50, ty: 154 };
      return { cx: s * 75, cy: 150, tx: s * 25, ty: 158 };
    }
    // default: cascade
    return { cx: side * 100, cy: 152, tx: side * 36, ty: 156 };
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

  function sampleHandSpline(handSpline, t, out) {
    var knots = handSpline.knots;
    var period = handSpline.period;
    if (!knots.length) {
      out[0] = handSpline.restX;
      out[1] = handSpline.restY;
      return out;
    }
    if (knots.length === 1) {
      out[0] = knots[0].x;
      out[1] = knots[0].y;
      return out;
    }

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

  // ── pattern compiler ──────────────────────────────────────────

  function compilePattern(parsed, style, dwellRatio) {
    var P = parsed.period;
    var cycleBeats = parsed.sync ? P : (P % 2 === 1 ? 2 * P : P);
    if (style === 'mills') {
      cycleBeats = lcm(cycleBeats, 6);
    }

    var events = [];
    var slots = []; // slots[beat][hand] = array of event IDs
    var b, hand, i, th;
    for (b = 0; b < cycleBeats; b++) {
      slots.push([[], []]);
    }

    for (b = 0; b < cycleBeats; b++) {
      if (parsed.sync) {
        if (b % 2 !== 0) continue;
        var pair = parsed.pairs[(b / 2) % parsed.pairs.length];
        var sides = [pair.left, pair.right];
        for (hand = 0; hand < 2; hand++) {
          for (i = 0; i < sides[hand].length; i++) {
            th = sides[hand][i];
            var evS = {
              id: events.length,
              beat: b,
              hand: hand,
              height: th.height,
              crossing: th.crossing,
              targetHand: th.crossing ? (1 - hand) : hand,
              isHold: th.height === 2 && !th.crossing,
              multiplexSlot: i,
              multiplexCount: sides[hand].length,
              nextId: -1,
              incomingHeight: 0,
              dwell: 0,
              anchor: getHandAnchors(style, b, hand, th.height, th.crossing)
            };
            events.push(evS);
            slots[b][hand].push(evS.id);
          }
        }
      } else {
        var beatHand = b % 2 === 0 ? 1 : 0; // even=Right, odd=Left
        var arr = parsed.beats[b % P];
        for (i = 0; i < arr.length; i++) {
          var hv = arr[i];
          var cross = hv % 2 === 1;
          var evA = {
            id: events.length,
            beat: b,
            hand: beatHand,
            height: hv,
            crossing: cross,
            targetHand: cross ? (1 - beatHand) : beatHand,
            isHold: hv === 2,
            multiplexSlot: i,
            multiplexCount: arr.length,
            nextId: -1,
            incomingHeight: 0,
            dwell: 0,
            anchor: getHandAnchors(style, b, beatHand, hv, cross)
          };
          events.push(evA);
          slots[b][beatHand].push(evA.id);
        }
      }
    }

    // Link each throw event to a unique receiving event at (destBeat, targetHand).
    var used = [];
    for (b = 0; b < cycleBeats; b++) {
      used.push([0, 0]);
    }
    var incomingMin = [];
    for (b = 0; b < cycleBeats; b++) {
      incomingMin.push([Infinity, Infinity]);
    }

    for (i = 0; i < events.length; i++) {
      var ev = events[i];
      var destBeat = (ev.beat + ev.height) % cycleBeats;
      var destHand = ev.targetHand;
      var targetSlot = slots[destBeat][destHand];
      var takeIdx = used[destBeat][destHand]++;
      var nextId = targetSlot[takeIdx];
      ev.nextId = nextId;
      events[nextId].incomingHeight = ev.height;
      if (!ev.isHold && ev.height < incomingMin[destBeat][destHand]) {
        incomingMin[destBeat][destHand] = ev.height;
      }
    }

    // Compute per-slot dwell duration (shared across events at the same beat & hand
    // so multiplex catches arrive in the hand cleanly).
    var baseDwell = dwellRatio * 1.3;
    var handDwell = [];
    for (b = 0; b < cycleBeats; b++) {
      handDwell.push([0, 0]);
      for (hand = 0; hand < 2; hand++) {
        if (isFinite(incomingMin[b][hand])) {
          handDwell[b][hand] = clamp(Math.min(baseDwell, incomingMin[b][hand] - 0.35), 0.15, baseDwell);
        }
      }
    }
    for (i = 0; i < events.length; i++) {
      var e = events[i];
      e.dwell = handDwell[e.beat][e.hand];
    }

    // Build cubic Hermite hand splines for left (0) and right (1).
    var handSplines = [
      { knots: [], period: cycleBeats, restX: -76, restY: 162 },
      { knots: [], period: cycleBeats, restX: 76, restY: 162 }
    ];

    for (hand = 0; hand < 2; hand++) {
      var rawKnots = [];
      for (b = 0; b < cycleBeats; b++) {
        var ids = slots[b][hand];
        if (!ids.length) continue;

        // Pick primary active throw on this beat/hand (prefer non-hold throws).
        var primary = null;
        for (i = 0; i < ids.length; i++) {
          var cand = events[ids[i]];
          if (!cand.isHold) {
            primary = cand;
            break;
          }
        }
        var d = handDwell[b][hand];
        if (!primary) {
          // Pure hold beat that still catches an incoming airborne throw:
          // add the catch knot so the ball lands cleanly in the hand.
          if (d > 0) {
            var holdEv = events[ids[0]];
            rawKnots.push({
              t: mod(b - d, cycleBeats),
              x: holdEv.anchor.cx,
              y: holdEv.anchor.cy,
              vx: 0,
              vy: 130,
              priority: 1
            });
          }
          continue;
        }

        var anchor = primary.anchor;
        if (d > 0) {
          rawKnots.push({
            t: mod(b - d, cycleBeats),
            x: anchor.cx,
            y: anchor.cy,
            vx: 0,
            vy: 130,
            priority: 1
          });
        }
        rawKnots.push({
          t: mod(b, cycleBeats),
          x: anchor.tx,
          y: anchor.ty,
          vx: 0,
          vy: -130,
          priority: 2
        });
      }

      rawKnots.sort(function (a, c) { return a.t - c.t; });
      // Merge knots that land virtually on the same instant.
      var cleanKnots = [];
      for (i = 0; i < rawKnots.length; i++) {
        var rk = rawKnots[i];
        if (cleanKnots.length && Math.abs(rk.t - cleanKnots[cleanKnots.length - 1].t) < 0.04) {
          if (rk.priority >= cleanKnots[cleanKnots.length - 1].priority) {
            cleanKnots[cleanKnots.length - 1] = rk;
          }
        } else {
          cleanKnots.push(rk);
        }
      }
      if (cleanKnots.length > 1 && (periodGap(cleanKnots[cleanKnots.length - 1].t, cleanKnots[0].t, cycleBeats) < 0.04)) {
        if (cleanKnots[0].priority >= cleanKnots[cleanKnots.length - 1].priority) {
          cleanKnots.pop();
        } else {
          cleanKnots.shift();
        }
      }
      handSplines[hand].knots = cleanKnots;
    }

    // Decompose throw permutation into disjoint orbits (cycles).
    var visited = new Array(events.length);
    var orbits = [];
    for (i = 0; i < events.length; i++) {
      if (visited[i]) continue;
      var cur = i;
      var segs = [];
      var relTime = 0;
      while (!visited[cur]) {
        visited[cur] = true;
        var ce = events[cur];
        var ne = events[ce.nextId];
        segs.push({
          start: relTime,
          end: relTime + ce.height,
          height: ce.height,
          hand: ce.hand,
          targetHand: ce.targetHand,
          isHold: ce.isHold,
          fromBeat: ce.beat,
          toBeat: ne.beat,
          fromX: ce.anchor.tx,
          fromY: ce.anchor.ty,
          toX: ne.anchor.cx,
          toY: ne.anchor.cy,
          catchDwell: ne.dwell,
          multiplexSlot: ce.multiplexSlot,
          multiplexCount: ce.multiplexCount,
          nextSlot: ne.multiplexSlot,
          nextCount: ne.multiplexCount
        });
        relTime += ce.height;
        cur = ce.nextId;
      }
      orbits.push({
        index: orbits.length,
        duration: relTime,
        ballCount: Math.round(relTime / cycleBeats),
        segments: segs,
        color: PALETTE_KEYS[orbits.length % PALETTE_KEYS.length]
      });
    }

    // Natural throw rate (beats per second), driven by throw heights rather than
    // raw ball count so multiplex patterns don't spin up artificially while tall
    // numbers-juggling patterns (9–20+ balls) stay brisk and cleanly framed.
    var sumHeight = 0;
    var maxHeight = 0;
    for (i = 0; i < events.length; i++) {
      var eh = events[i].height;
      sumHeight += eh;
      if (eh > maxHeight) maxHeight = eh;
    }
    var avgHeight = events.length ? (sumHeight / events.length) : parsed.numBalls;
    var tempoDrive = 0.7 * avgHeight + 0.3 * maxHeight;
    var baseBps = clamp(2.05 + 0.58 * Math.pow(tempoDrive, 0.88), 2.8, 10.5);
    if (parsed.sync) {
      baseBps = clamp(baseBps * 1.05, 3.0, 10.5);
    }

    // Build ball instances staggered by cycleBeats along each orbit.
    var ballList = [];
    var colorByBall = orbits.length === 1;
    for (i = 0; i < orbits.length; i++) {
      var orb = orbits[i];
      for (var k = 0; k < orb.ballCount; k++) {
        var bIdx = ballList.length;
        ballList.push({
          index: bIdx,
          orbit: orb,
          offset: k * cycleBeats,
          color: colorByBall ? PALETTE_KEYS[bIdx % PALETTE_KEYS.length] : orb.color
        });
      }
    }

    // Compute exact full loop duration.
    var fullLoopBeats = cycleBeats;
    for (i = 0; i < orbits.length; i++) {
      fullLoopBeats = lcm(fullLoopBeats, orbits[i].duration);
    }

    // Precompute viewBox by scanning parabolic peaks + hands + body bounds.
    var minX = -125, maxX = 125;
    var minY = -45, maxY = 295;
    var tmpPt = [0, 0];

    for (i = 0; i < orbits.length; i++) {
      var segList = orbits[i].segments;
      for (var si = 0; si < segList.length; si++) {
        var sg = segList[si];
        minX = Math.min(minX, sg.fromX, sg.toX);
        maxX = Math.max(maxX, sg.fromX, sg.toX);
        minY = Math.min(minY, sg.fromY, sg.toY);
        maxY = Math.max(maxY, sg.fromY, sg.toY);
        if (!sg.isHold) {
          var flightBeats = sg.height - sg.catchDwell;
          if (flightBeats > 0.02) {
            var T = flightBeats / baseBps;
            var vy0 = (sg.toY - sg.fromY - 0.5 * GRAVITY * T * T) / T;
            var tPeak = clamp(-vy0 / GRAVITY, 0, T);
            var yPeak = sg.fromY + vy0 * tPeak + 0.5 * GRAVITY * tPeak * tPeak;
            if (yPeak < minY) minY = yPeak;
          }
        }
      }
    }

    // Scan hand spline extents too.
    var handSamples = cycleBeats * 12;
    for (hand = 0; hand < 2; hand++) {
      for (var hs = 0; hs < handSamples; hs++) {
        sampleHandSpline(handSplines[hand], hs / 12, tmpPt);
        minX = Math.min(minX, tmpPt[0]);
        maxX = Math.max(maxX, tmpPt[0]);
        minY = Math.min(minY, tmpPt[1]);
        maxY = Math.max(maxY, tmpPt[1]);
      }
    }

    var halfW = Math.max(230, Math.max(Math.abs(minX), Math.abs(maxX)) + 75);
    var topY = minY - 65;
    var botY = maxY + 30;
    var boxH = Math.max(560, botY - topY);
    if (botY - topY < boxH) {
      topY = botY - boxH;
    }

    var viewBox = { x: -halfW, y: topY, w: halfW * 2, h: boxH };

    var compiled = {
      parsed: parsed,
      style: style,
      cycleBeats: cycleBeats,
      fullLoopBeats: fullLoopBeats,
      baseBps: baseBps,
      handSplines: handSplines,
      orbits: orbits,
      ballList: ballList,
      viewBox: viewBox,
      guidePaths: []
    };

    // Precompute closed guide-path polylines for each orbit.
    for (i = 0; i < orbits.length; i++) {
      var o = orbits[i];
      var samplesPerBeat = clamp(Math.floor(640 / o.duration), 8, 20);
      var totalSamples = Math.max(24, Math.min(640, o.duration * samplesPerBeat));
      var pts = new Float64Array(totalSamples * 2);
      for (var pi = 0; pi < totalSamples; pi++) {
        var sampleT = (pi / totalSamples) * o.duration;
        sampleOrbitAt(compiled, o, sampleT, 0, tmpPt);
        pts[2 * pi] = tmpPt[0];
        pts[2 * pi + 1] = tmpPt[1];
      }
      compiled.guidePaths.push({
        color: colorByBall ? PALETTE_KEYS[0] : o.color,
        points: pts,
        closed: true,
        dashed: false,
        alpha: 0.28
      });
    }

    return compiled;
  }

  function periodGap(tLast, tFirst, period) {
    return mod(tFirst - tLast, period);
  }

  function multiplexOffset(slot, count) {
    if (count <= 1) return 0;
    return (slot - (count - 1) / 2) * (BALL_R * 2.15);
  }

  function sampleOrbitAt(compiled, orbit, tOrbit, globalOffset, out) {
    var u = mod(tOrbit, orbit.duration);
    var segs = orbit.segments;
    var sg = segs[segs.length - 1];
    for (var i = 0; i < segs.length; i++) {
      if (u >= segs[i].start && u < segs[i].end) {
        sg = segs[i];
        break;
      }
    }

    var localBeat = u - sg.start;
    var handTime = sg.fromBeat + localBeat;

    if (sg.isHold) {
      var holdFrac = clamp(localBeat / sg.height, 0, 1);
      sampleHandSpline(compiled.handSplines[sg.hand], handTime, out);
      out[0] += multiplexOffset(sg.multiplexSlot, sg.multiplexCount) * (1 - holdFrac) +
                multiplexOffset(sg.nextSlot, sg.nextCount) * holdFrac;
      return out;
    }

    var flightBeats = sg.height - sg.catchDwell;
    if (localBeat <= flightBeats && flightBeats > 1e-4) {
      var T = flightBeats / compiled.baseBps;
      var tau = localBeat / compiled.baseBps;
      var frac = tau / T;
      var vx = (sg.toX - sg.fromX) / T;
      var vy = (sg.toY - sg.fromY - 0.5 * GRAVITY * T * T) / T;
      var mOff = multiplexOffset(sg.multiplexSlot, sg.multiplexCount) * (1 - frac) +
                 multiplexOffset(sg.nextSlot, sg.nextCount) * frac;
      out[0] = sg.fromX + vx * tau + mOff;
      out[1] = sg.fromY + vy * tau + 0.5 * GRAVITY * tau * tau;
      return out;
    }

    sampleHandSpline(compiled.handSplines[sg.targetHand], handTime, out);
    out[0] += multiplexOffset(sg.nextSlot, sg.nextCount);
    return out;
  }

  // ── scene definition ──────────────────────────────────────────

  var current = compilePattern(parseSiteswap('3'), 'cascade', 0.55);
  var lastPatternKey = '3|cascade|0.55';
  var lastError = '';
  var tmpHandL = [0, 0];
  var tmpHandR = [0, 0];
  var tmpElbow = [0, 0];
  var tmpBall = [0, 0];

  function makePresetOptions() {
    var opts = PRESETS.map(function (p, i) {
      return { value: String(i), label: p.label, values: { pattern: p.pattern, style: p.style } };
    });
    opts.push({ value: 'custom', label: 'Custom', values: null });
    return opts;
  }

  var scene = {
    id: 'siteswap',
    title: 'Siteswap',
    duration: current.fullLoopBeats,
    fps: current.baseBps,
    trailStep: current.baseBps / 60,
    stepSize: 0.25,
    viewBox: current.viewBox,
    ballRadius: BALL_R,
    maxBalls: current.ballList.length,
    palette: PALETTE,
    controls: [
      {
        type: 'presets',
        id: 'preset',
        label: 'Preset',
        default: '0',
        options: makePresetOptions()
      },
      {
        type: 'text',
        id: 'pattern',
        label: 'Siteswap pattern',
        placeholder: 'e.g. 531, b, (4,2x)*, [32]3',
        default: '3'
      },
      {
        type: 'select',
        id: 'style',
        label: 'Hand style',
        default: 'cascade',
        options: [
          { value: 'cascade', label: 'Cascade' },
          { value: 'reverse', label: 'Reverse cascade' },
          { value: 'shower', label: 'Shower' },
          { value: 'mills', label: 'Mills Mess' },
          { value: 'columns', label: 'Columns' }
        ]
      },
      {
        type: 'range',
        id: 'dwell',
        label: 'Dwell time',
        min: 0.2,
        max: 0.85,
        step: 0.05,
        default: 0.55,
        format: function (v) { return Math.round(v * 100) + '%'; }
      },
      {
        type: 'select',
        id: 'focus',
        label: 'Spotlight',
        default: 'none',
        options: [
          { value: 'none', label: 'All equal' },
          { value: 'ball', label: '1 ball' }
        ]
      }
    ],

    configure: function (state) {
      var patStr = state.pattern != null ? String(state.pattern) : '3';
      var style = state.style || 'cascade';
      var dwell = typeof state.dwell === 'number' ? clamp(state.dwell, 0.2, 0.85) : 0.55;
      var key = patStr + '|' + style + '|' + dwell.toFixed(2);
      if (key === lastPatternKey) {
        return { error: lastError };
      }

      var parsed = parseSiteswap(patStr);
      if (parsed.error) {
        lastError = parsed.error;
        lastPatternKey = key;
        return { error: lastError };
      }

      lastError = '';
      lastPatternKey = key;
      current = compilePattern(parsed, style, dwell);
      scene.duration = current.fullLoopBeats;
      scene.fps = current.baseBps;
      scene.trailStep = current.baseBps / 60;
      scene.viewBox = current.viewBox;
      scene.maxBalls = current.ballList.length;
      return { error: '', rebuilt: true };
    },

    createFrame: function () {
      var jugglers = [
        {
          visible: true,
          alpha: 1,
          bodyX: 0,
          head: { x: 0, y: 0, rx: HEAD_RX, ry: HEAD_RY },
          torso: [[40, 52, 145, 40]],
          legs: [[-34, 145, -52, 285], [34, 145, 52, 285]],
          arms: [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]]
        }
      ];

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
      var focusBall = state.focus === 'ball';
      var j = frame.jugglers[0];
      j.visible = true;
      j.alpha = focusBall ? DIM_ALPHA : 1;

      sampleHandSpline(current.handSplines[0], t, tmpHandL);
      sampleHandSpline(current.handSplines[1], t, tmpHandR);

      solveElbow(SH_LX, SH_Y, tmpHandL[0], tmpHandL[1], ARM_L1, ARM_L2, -1, tmpElbow);
      var armL = j.arms[0];
      armL[0] = SH_LX; armL[1] = SH_Y;
      armL[2] = tmpElbow[0]; armL[3] = tmpElbow[1];
      armL[4] = tmpHandL[0]; armL[5] = tmpHandL[1];

      solveElbow(SH_RX, SH_Y, tmpHandR[0], tmpHandR[1], ARM_L1, ARM_L2, 1, tmpElbow);
      var armR = j.arms[1];
      armR[0] = SH_RX; armR[1] = SH_Y;
      armR[2] = tmpElbow[0]; armR[3] = tmpElbow[1];
      armR[4] = tmpHandR[0]; armR[5] = tmpHandR[1];

      var list = current.ballList;
      for (var i = 0; i < list.length; i++) {
        var b = list[i];
        var out = frame.balls[i];
        out.visible = true;
        out.alpha = (focusBall && i !== 0) ? DIM_ALPHA : 1;
        if (i < state.balls) {
          sampleOrbitAt(current, b.orbit, t + b.offset, 0, tmpBall);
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
      return sampleOrbitAt(current, b.orbit, t + b.offset, 0, out);
    },

    getGuidePaths: function (state) {
      if (state.paths) return current.guidePaths;
      if (state.focus === 'ball' && current.guidePaths.length) {
        var first = current.guidePaths[0];
        return [{
          color: current.ballList[0].color,
          points: first.points,
          closed: true,
          dashed: false,
          alpha: 0.32
        }];
      }
      return [];
    },

    getHudState: function (t, state) {
      var p = current.parsed;
      var beatInP = mod(t, p.period);
      var activeIndex = 0;
      for (var i = 0; i < p.tokens.length; i++) {
        var tok = p.tokens[i];
        if (beatInP >= tok.beat && beatInP < tok.beat + tok.span) {
          activeIndex = i;
          break;
        }
      }
      var effBps = current.baseBps * (state.speed != null ? state.speed : 1);
      var ballWord = p.numBalls === 1 ? '1 ball' : (p.numBalls + ' balls');
      var styleLabel = STYLE_LABELS[current.style] || current.style;
      return {
        key: p.tokens.map(function (tok) { return tok.text; }).join('|'),
        tokens: p.tokens.map(function (tok) { return tok.text; }),
        activeIndex: activeIndex,
        caption: ballWord + ' \u00b7 ' + styleLabel + ' \u00b7 ' + effBps.toFixed(1) + ' throws/s'
      };
    }
  };

  Juggler.registerScene(scene);
})();
