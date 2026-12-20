(function () {
  'use strict';

  var Juggler = window.Juggler;
  var D = window.JUGGLER_DATA;
  var mod = Juggler.util.mod;

  var N = D.N;            // frames in the full small-juggler cycle
  var PERIOD = D.period;  // frames between identical looks (N / 5 jugglers)
  var NUM_SMALL = 5;

  var VIEW = { x: 150, y: 130, w: 910, h: 1520 };
  var BALL_R = 7.5;
  var HEAD_SMALL = { rx: 23.5, ry: 30.5 };
  var HEAD_BIG = { rx: 25, ry: 31 };
  var PALETTE = { orange: '#e77e17', red: '#b90e21', navy: '#150b75' };
  var DIM_ALPHA = 0.16;

  // Catmull-Rom spline interpolation
  function cr(p0, p1, p2, p3, u) {
    var u2 = u * u, u3 = u2 * u;
    return 0.5 * ((2 * p1) + (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
  }

  function sampleTrack(track, len, f, out) {
    f = mod(f, len);
    var i = Math.floor(f), u = f - i;
    var a = track[(i - 1 + len) % len], b = track[i % len],
        c = track[(i + 1) % len], d = track[(i + 2) % len];
    for (var k = 0; k < b.length; k++) out[k] = cr(a[k], b[k], c[k], d[k], u);
    return out;
  }

  // Four orbits (2 orange, 1 red, 1 navy), each carrying five balls staggered
  // one slot apart. Listed slot by slot so a lower ball count still keeps a
  // balanced mix of colours.
  var orbits = [];
  ['orange', 'red', 'navy'].forEach(function (c) {
    D[c].forEach(function (orbit) {
      orbits.push({ color: c, orbit: orbit });
    });
  });

  var ballList = [];
  for (var slot = 0; slot < NUM_SMALL; slot++) {
    for (var oi = 0; oi < orbits.length; oi++) {
      var o = orbits[oi];
      ballList.push({
        index: ballList.length,
        color: o.color,
        orbitIndex: oi,
        orbit: o.orbit,
        offset: slot * PERIOD
      });
    }
  }

  // Precompute closed guide-path polylines once
  var tmp = [0, 0];
  var smallHeadPoints = new Float64Array(N * 2);
  for (var f = 0; f < N; f++) {
    sampleTrack(D.head, N, f, tmp);
    smallHeadPoints[2 * f] = tmp[0];
    smallHeadPoints[2 * f + 1] = tmp[1];
  }
  var smallHeadPath = {
    color: 'ink',
    points: smallHeadPoints,
    closed: true,
    dashed: true,
    alpha: 0.22
  };

  var orbitPaths = orbits.map(function (o) {
    var pts = new Float64Array(N * 2);
    for (var k = 0; k < N; k++) {
      sampleTrack(o.orbit, N, k, tmp);
      pts[2 * k] = tmp[0];
      pts[2 * k + 1] = tmp[1];
    }
    return {
      color: o.color,
      points: pts,
      closed: true,
      dashed: false,
      alpha: 0.28
    };
  });

  var focusOrbitPaths = {
    ball: { color: orbitPaths[0].color, points: orbitPaths[0].points, closed: true, dashed: false, alpha: 0.32 },
    red: { color: orbitPaths[2].color, points: orbitPaths[2].points, closed: true, dashed: false, alpha: 0.32 },
    navy: { color: orbitPaths[3].color, points: orbitPaths[3].points, closed: true, dashed: false, alpha: 0.32 }
  };

  var tmp8 = new Array(8);

  function fillSmallJuggler(j, hx, hy, a, visible, alpha) {
    var cx = hx + 1.5;
    j.visible = visible;
    j.alpha = alpha;
    j.bodyX = cx;
    j.head.x = hx;
    j.head.y = hy;
    var t = j.torso[0];
    t[0] = hy + 40;
    t[1] = 52;
    t[2] = hy + 141;
    t[3] = 40.5;
    var armL = j.arms[0];
    armL[0] = cx - 52; armL[1] = hy + 40;
    armL[2] = hx + a[0]; armL[3] = hy + a[1];
    armL[4] = hx + a[2]; armL[5] = hy + a[3];
    var armR = j.arms[1];
    armR[0] = cx + 52; armR[1] = hy + 40;
    armR[2] = hx + a[4]; armR[3] = hy + a[5];
    armR[4] = hx + a[6]; armR[5] = hy + a[7];
  }

  function fillBigJuggler(j, hx, hy, a, visible, alpha) {
    var cx = hx + 0.5, top = hy + 41;
    j.visible = visible;
    j.alpha = alpha;
    j.bodyX = cx;
    j.head.x = hx;
    j.head.y = hy;

    var ys0 = top, ys1 = top + 103, ys2 = top + 172, ys3 = top + 244;
    var t0 = j.torso[0]; t0[0] = ys0; t0[1] = 51.5; t0[2] = ys1; t0[3] = 43;
    var t1 = j.torso[1]; t1[0] = ys1; t1[1] = 43;   t1[2] = ys2; t1[3] = 35.5;
    var t2 = j.torso[2]; t2[0] = ys2; t2[1] = 35.5; t2[2] = ys3; t2[3] = 29;

    var legL = j.legs[0];
    legL[0] = cx - 29; legL[1] = ys3;
    legL[2] = cx - 29 - 0.41 * 150; legL[3] = ys3 + 150;
    var legR = j.legs[1];
    legR[0] = cx + 29; legR[1] = ys3;
    legR[2] = cx + 29 + 0.41 * 150; legR[3] = ys3 + 150;

    var armL = j.arms[0];
    armL[0] = cx - 51.5; armL[1] = top;
    armL[2] = hx + a[0]; armL[3] = hy + a[1];
    armL[4] = hx + a[2]; armL[5] = hy + a[3];
    var armR = j.arms[1];
    armR[0] = cx + 51.5; armR[1] = top;
    armR[2] = hx + a[4]; armR[3] = hy + a[5];
    armR[4] = hx + a[6]; armR[5] = hy + a[7];
  }

  var FOCUS_BALL = { ball: 0, red: 2, navy: 3 };

  var scene = {
    id: 'juggled-jugglers',
    title: 'Juggled jugglers',
    duration: N,
    fps: 60,
    stepSize: 1,
    viewBox: VIEW,
    ballRadius: BALL_R,
    maxBalls: ballList.length,
    palette: PALETTE,
    controls: [
      {
        type: 'toggles',
        label: 'Visible layers',
        items: [
          { id: 'big', label: 'Big', default: 1 },
          { id: 'small', label: 'Small', default: 1 },
          { id: 'orange', label: 'Orange', default: 1, swatch: 'orange' },
          { id: 'red', label: 'Red', default: 1, swatch: 'red' },
          { id: 'navy', label: 'Navy', default: 1, swatch: 'navy' }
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
          { value: 'ball', label: '1 orange ball' },
          { value: 'red', label: '1 red ball' },
          { value: 'navy', label: '1 navy ball' }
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

    createFrame: function () {
      var jugglers = [
        {
          visible: true,
          alpha: 1,
          bodyX: 0,
          head: { x: 0, y: 0, rx: HEAD_BIG.rx, ry: HEAD_BIG.ry },
          torso: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
          legs: [[0, 0, 0, 0], [0, 0, 0, 0]],
          arms: [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]]
        }
      ];
      for (var j = 0; j < NUM_SMALL; j++) {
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

      var balls = ballList.map(function (b) {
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
      var focusBallIndex = FOCUS_BALL[focus] != null ? FOCUS_BALL[focus] : -1;
      var dimOthers = focus !== 'none';

      var showBig = !!state.big;
      var bigAlpha = showBig ? (dimOthers ? DIM_ALPHA : 1) : 0;
      fillBigJuggler(
        frame.jugglers[0],
        D.bigHead[0], D.bigHead[1],
        sampleTrack(D.bigArms, PERIOD, t, tmp8),
        showBig,
        bigAlpha
      );

      var showSmall = !!state.small;
      for (var j = 0; j < NUM_SMALL; j++) {
        var fj = t + j * PERIOD;
        var hp = sampleTrack(D.head, N, fj, tmp);
        var isFocusedJuggler = focus === 'juggler' && j === 0;
        var sAlpha = showSmall ? (dimOthers && !isFocusedJuggler ? DIM_ALPHA : 1) : 0;
        fillSmallJuggler(
          frame.jugglers[j + 1],
          hp[0], hp[1],
          sampleTrack(D.arms, N, fj, tmp8),
          showSmall,
          sAlpha
        );
      }

      for (var i = 0; i < ballList.length; i++) {
        var b = ballList[i];
        var out = frame.balls[i];
        var visible = !!state[b.color];
        out.visible = visible;
        out.alpha = visible ? (dimOthers && i !== focusBallIndex ? DIM_ALPHA : 1) : 0;
        if (visible && i < state.balls) {
          sampleTrack(b.orbit, N, t + b.offset, tmp);
          out.x = tmp[0];
          out.y = tmp[1];
        }
      }
    },

    sampleBall: function (index, t, state, out) {
      var b = ballList[index];
      return sampleTrack(b.orbit, N, t + b.offset, out);
    },

    getGuidePaths: function (state) {
      var out = [];
      if (state.paths) {
        for (var i = 0; i < orbitPaths.length; i++) {
          if (state[orbitPaths[i].color]) out.push(orbitPaths[i]);
        }
        if (state.small) out.push(smallHeadPath);
        return out;
      }

      var focus = state.focus || 'none';
      if (focus === 'juggler' && state.small) {
        out.push(smallHeadPath);
      } else if (focusOrbitPaths[focus] && state[focusOrbitPaths[focus].color]) {
        out.push(focusOrbitPaths[focus]);
      }
      return out;
    },

    getFocusPoint: function (t, state, out) {
      if (state.cam !== 'follow') return null;
      return sampleTrack(D.head, N, t, out);
    }
  };

  Juggler.registerScene(scene);
})();
