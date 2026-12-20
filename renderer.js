(function () {
  'use strict';

  var Juggler = window.Juggler = window.Juggler || {};
  Juggler.scenes = Juggler.scenes || [];
  Juggler.registerScene = function (scene) {
    Juggler.scenes.push(scene);
  };

  var MAX_TRAIL = 60;
  var THEMES = [
    { bg: '#ffffff', ink: '#1a1923', lift: 0 },
    { bg: '#111017', ink: '#ecebf2', lift: 0.35 }
  ];

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function mod(a, n) {
    return ((a % n) + n) % n;
  }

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

  function buildPalette(baseColors, hueShift, lift) {
    var out = {};
    Object.keys(baseColors).forEach(function (key) {
      var hsl = hexToHsl(baseColors[key]);
      var l = hsl[2] + (100 - hsl[2]) * lift;
      out[key] = 'hsl(' + ((hsl[0] + hueShift) % 360).toFixed(1) + ' ' +
        hsl[1].toFixed(1) + '% ' + l.toFixed(1) + '%)';
    });
    return out;
  }

  Juggler.util = {
    clamp: clamp,
    mod: mod,
    hexToHsl: hexToHsl,
    buildPalette: buildPalette,
    THEMES: THEMES,
    MAX_TRAIL: MAX_TRAIL
  };

  function strokePolyline(ctx, pts) {
    if (!pts || pts.length < 4) return;
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (var i = 2; i < pts.length; i += 2) {
      ctx.lineTo(pts[i], pts[i + 1]);
    }
    ctx.stroke();
  }

  function drawGuidePaths(ctx, paths, theme, palette, lineWidth) {
    if (!paths || !paths.length) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, lineWidth * 0.65);

    for (var i = 0; i < paths.length; i++) {
      var p = paths[i];
      var pts = p.points;
      if (!pts || pts.length < 4) continue;
      ctx.strokeStyle = p.color === 'ink' ? theme.ink : (palette[p.color] || p.color);
      ctx.globalAlpha = p.alpha != null ? p.alpha : 0.25;
      ctx.setLineDash(p.dashed ? [10, 10] : []);
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (var k = 2; k < pts.length; k += 2) {
        ctx.lineTo(pts[k], pts[k + 1]);
      }
      if (p.closed) ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function drawJuggler(ctx, j, ink, lineWidth) {
    if (!j || j.visible === false || j.alpha <= 0) return;
    ctx.globalAlpha = j.alpha;
    ctx.strokeStyle = ink;
    ctx.lineWidth = lineWidth;

    if (j.head) {
      ctx.beginPath();
      ctx.ellipse(j.head.x, j.head.y, j.head.rx, j.head.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    var i;
    if (j.torso) {
      for (i = 0; i < j.torso.length; i++) {
        var t = j.torso[i];
        ctx.beginPath();
        ctx.moveTo(j.bodyX - t[1], t[0]);
        ctx.lineTo(j.bodyX + t[1], t[0]);
        ctx.lineTo(j.bodyX + t[3], t[2]);
        ctx.lineTo(j.bodyX - t[3], t[2]);
        ctx.closePath();
        ctx.stroke();
      }
    }

    if (j.legs) {
      for (i = 0; i < j.legs.length; i++) {
        strokePolyline(ctx, j.legs[i]);
      }
    }

    if (j.arms) {
      for (i = 0; i < j.arms.length; i++) {
        strokePolyline(ctx, j.arms[i]);
      }
    }
  }

  function Renderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = 0;
    this.H = 0;
    this.dpr = 1;
    this._trailBuf = null;
    this._trailCapacity = 0;
    this._trailStride = (MAX_TRAIL + 1) * 2;
    this._tmp = [0, 0];
    this._focus = [0, 0];
    this.resize();
  }

  Renderer.prototype.resize = function () {
    this.dpr = window.devicePixelRatio || 1;
    this.W = window.innerWidth;
    this.H = window.innerHeight;
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
  };

  Renderer.prototype._ensureTrailBuf = function (maxBalls) {
    if (maxBalls > this._trailCapacity) {
      this._trailCapacity = maxBalls;
      this._trailBuf = new Float64Array(maxBalls * this._trailStride);
    }
  };

  Renderer.prototype._drawTrailsPass = function (scene, balls, count, t, state, palette, r, K, dir, trailStep, fullOnly) {
    var ctx = this.ctx;
    var buf = this._trailBuf;
    var stride = this._trailStride;
    var tmp = this._tmp;
    var BANDS = 6;

    for (var i = 0; i < count; i++) {
      var b = balls[i];
      if (!b || b.visible === false || b.alpha <= 0) continue;
      if (fullOnly ? b.alpha < 1 : b.alpha >= 1) continue;

      var base = i * stride;
      for (var j = 0; j <= K; j++) {
        scene.sampleBall(b.index, t - dir * j * trailStep, state, tmp);
        buf[base + 2 * j] = tmp[0];
        buf[base + 2 * j + 1] = tmp[1];
      }

      ctx.strokeStyle = palette[b.color] || b.color;
      ctx.globalAlpha = 0.14 * b.alpha;
      for (var band = 0; band < BANDS; band++) {
        var len = Math.max(1, Math.round(K * (1 - band / BANDS)));
        var frac = (band + 1) / BANDS;
        ctx.lineWidth = 2 * r * (0.35 + 0.65 * frac);
        ctx.beginPath();
        ctx.moveTo(buf[base], buf[base + 1]);
        for (var s = 1; s <= len; s++) {
          ctx.lineTo(buf[base + 2 * s], buf[base + 2 * s + 1]);
        }
        ctx.stroke();
      }
    }
  };

  Renderer.prototype._drawBallsPass = function (balls, count, palette, r, fullOnly) {
    var ctx = this.ctx;
    for (var i = 0; i < count; i++) {
      var b = balls[i];
      if (!b || b.visible === false || b.alpha <= 0) continue;
      if (fullOnly ? b.alpha < 1 : b.alpha >= 1) continue;

      ctx.globalAlpha = b.alpha;
      ctx.fillStyle = palette[b.color] || b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  Renderer.prototype.render = function (scene, frame, t, state, palette) {
    var ctx = this.ctx;
    var W = this.W, H = this.H, dpr = this.dpr;
    var theme = THEMES[state.dark ? 1 : 0];
    var vb = scene.viewBox;
    var scale = Math.min(W / vb.w, H / vb.h);

    var focus = scene.getFocusPoint ? scene.getFocusPoint(t, state, this._focus) : null;
    var camX = focus ? focus[0] : (vb.x + vb.w / 2);
    var camY = focus ? focus[1] : (vb.y + vb.h / 2);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, W, H);

    ctx.translate(W / 2, H / 2);
    if (state.mirror) ctx.scale(-1, 1);
    ctx.scale(scale, scale);
    ctx.translate(-camX, -camY);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (scene.getGuidePaths) {
      drawGuidePaths(ctx, scene.getGuidePaths(state), theme, palette, state.line);
    }

    var jugglers = frame.jugglers;
    var i;
    for (i = 0; i < jugglers.length; i++) {
      if (jugglers[i].alpha < 1) drawJuggler(ctx, jugglers[i], theme.ink, state.line);
    }
    for (i = 0; i < jugglers.length; i++) {
      if (jugglers[i].alpha >= 1) drawJuggler(ctx, jugglers[i], theme.ink, state.line);
    }
    ctx.globalAlpha = 1;

    var balls = frame.balls;
    var count = Math.min(balls.length, state.balls);
    var r = scene.ballRadius * state.size;
    var K = clamp(Math.round(state.trail), 0, MAX_TRAIL);

    if (K > 0 && count > 0) {
      this._ensureTrailBuf(balls.length);
      var dir = state.reverse ? -1 : 1;
      var trailStep = scene.trailStep || (scene.fps / 60);
      ctx.lineCap = 'round';
      this._drawTrailsPass(scene, balls, count, t, state, palette, r, K, dir, trailStep, false);
      this._drawTrailsPass(scene, balls, count, t, state, palette, r, K, dir, trailStep, true);
      ctx.globalAlpha = 1;
    }

    if (count > 0) {
      this._drawBallsPass(balls, count, palette, r, false);
      this._drawBallsPass(balls, count, palette, r, true);
      ctx.globalAlpha = 1;
    }
  };

  Juggler.Renderer = Renderer;
})();
