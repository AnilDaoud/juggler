(function () {
  'use strict';

  var Juggler = window.Juggler;
  var util = Juggler.util;
  var clamp = util.clamp;
  var mod = util.mod;
  var scenes = Juggler.scenes;
  var renderer = new Juggler.Renderer(document.getElementById('canvas'));

  function $(id) { return document.getElementById(id); }

  // ── DOM references ────────────────────────────────────────────

  var panel = $('panel');
  var toggle = $('panel-toggle');
  var playBtn = $('play');
  var resetBtn = $('reset');
  var stepBackBtn = $('step-back');
  var stepFwdBtn = $('step-fwd');
  var reverseBtn = $('reverse');
  var scrub = $('scrub');
  var scrubOut = $('scrub-out');
  var sceneSelect = $('scene');
  var globalContainer = $('global-controls');
  var sceneContainer = $('scene-controls');
  var learnLink = $('learn-link');
  var hudEl = $('hud');

  // ── schema helpers ────────────────────────────────────────────

  function getGlobalSchema(sc) {
    return [
      {
        type: 'range', id: 'speed', label: 'Speed',
        min: 0, max: 3, step: 0.05, default: 1,
        format: function (v) { return v.toFixed(2) + '\u00d7'; }
      },
      {
        type: 'range', id: 'size', label: 'Ball size',
        min: 0.4, max: 3, step: 0.05, default: 1,
        format: function (v) { return v.toFixed(2) + '\u00d7'; }
      },
      {
        type: 'range', id: 'line', label: 'Line thickness',
        min: 1, max: 8, step: 0.25, default: 3,
        format: function (v) { return v.toFixed(2).replace(/\.?0+$/, ''); }
      },
      {
        type: 'range', id: 'trail', label: 'Trails',
        min: 0, max: util.MAX_TRAIL, step: 1, integer: true, default: 0,
        format: function (v) { return v ? v + ' frames' : 'off'; }
      },
      {
        type: 'range', id: 'balls', label: 'Balls',
        min: 0, max: sc.maxBalls, step: 1, integer: true, default: sc.maxBalls,
        format: function (v) { return String(v); }
      },
      {
        type: 'range', id: 'hue', label: 'Ball colour shift',
        min: 0, max: 360, step: 1, integer: true, default: 0,
        format: function (v) { return v + '\u00b0'; }
      },
      { type: 'checkbox', id: 'paths', label: 'Show orbit paths', default: 0 },
      { type: 'checkbox', id: 'mirror', label: 'Mirror horizontally', default: 0 },
      { type: 'checkbox', id: 'dark', label: 'Dark theme', default: 0 }
    ];
  }

  function iterControls(schema, fn) {
    for (var i = 0; i < schema.length; i++) {
      var item = schema[i];
      if (item.type === 'toggles') {
        for (var j = 0; j < item.items.length; j++) {
          fn(item.items[j], 'toggle');
        }
      } else if (item.type !== 'presets') {
        fn(item, item.type);
      }
    }
  }

  function findScene(id) {
    for (var i = 0; i < scenes.length; i++) {
      if (scenes[i].id === id) return scenes[i];
    }
    return scenes[0];
  }

  // ── state ─────────────────────────────────────────────────────

  var params = new URLSearchParams(location.search);
  var scene = findScene(params.get('scene'));
  var globalSchema = getGlobalSchema(scene);
  var frame = null;
  var palette = {};
  var S = {};
  var defaults = {};
  var integerKeys = {};
  var controlUpdaters = {};
  var noteEls = {};
  var swatchEls = [];
  var presetSyncers = [];
  var lastMaxBalls = scene.maxBalls;

  function parseControlValue(def, kind, raw) {
    if (kind === 'select') {
      if (raw !== null) {
        for (var i = 0; i < def.options.length; i++) {
          if (def.options[i].value === raw) return raw;
        }
      }
      return def.default;
    }
    if (kind === 'text') {
      return raw !== null ? raw : def.default;
    }
    var v = parseFloat(raw);
    if (!isFinite(v)) return def.default;
    if (kind === 'range') {
      v = clamp(v, def.min, def.max);
      return def.integer ? Math.round(v) : v;
    }
    return clamp(Math.round(v), 0, 1);
  }

  function initState(sourceParams, keepGlobals) {
    var prev = S;
    var prevMax = lastMaxBalls;
    var hadBallsAtMax = keepGlobals && prev.balls === prevMax;

    // Configure scene first so its maxBalls/duration are accurate before
    // clamping global controls like `balls`.
    var sceneSchema = scene.controls || [];
    var nextSceneVals = {};
    iterControls(sceneSchema, function (def, kind) {
      nextSceneVals[def.id] = parseControlValue(def, kind, sourceParams ? sourceParams.get(def.id) : null);
    });
    if (scene.configure) {
      scene.configure(nextSceneVals);
    }

    globalSchema = getGlobalSchema(scene);
    S = {};
    defaults = {};
    integerKeys = {};

    iterControls(globalSchema, function (def, kind) {
      defaults[def.id] = def.default;
      if (def.integer || kind === 'checkbox' || kind === 'toggle') integerKeys[def.id] = true;
      if (keepGlobals && prev[def.id] !== undefined) {
        if (def.id === 'balls' && hadBallsAtMax) {
          S[def.id] = scene.maxBalls;
        } else {
          S[def.id] = parseControlValue(def, kind, String(prev[def.id]));
        }
      } else {
        S[def.id] = parseControlValue(def, kind, sourceParams ? sourceParams.get(def.id) : null);
      }
    });

    defaults.reverse = 0;
    integerKeys.reverse = true;
    S.reverse = (keepGlobals && prev.reverse !== undefined)
      ? (prev.reverse ? 1 : 0)
      : parseControlValue({ default: 0 }, 'checkbox', sourceParams ? sourceParams.get('reverse') : null);

    iterControls(sceneSchema, function (def, kind) {
      defaults[def.id] = def.default;
      if (def.integer || kind === 'checkbox' || kind === 'toggle') integerKeys[def.id] = true;
      S[def.id] = nextSceneVals[def.id];
    });

    lastMaxBalls = scene.maxBalls;
    frame = scene.createFrame();
  }

  initState(params, false);

  // Playback state. ?frame=N opens the page paused on that frame.
  var pos = 0;
  var playing = true;
  var frameParam = parseFloat(params.get('frame'));
  var pinnedFrame = isFinite(frameParam) ? params.get('frame') : null;
  if (isFinite(frameParam)) {
    pos = mod(frameParam, scene.duration);
    playing = false;
  }

  // ── colour & theme ────────────────────────────────────────────

  function updateSwatches() {
    for (var i = 0; i < swatchEls.length; i++) {
      var el = swatchEls[i];
      var key = el.getAttribute('data-swatch');
      el.style.backgroundColor = palette[key] || key;
    }
  }

  function rebuildColors() {
    var theme = util.THEMES[S.dark ? 1 : 0];
    palette = util.buildPalette(scene.palette || {}, S.hue, theme.lift);
    document.documentElement.setAttribute('data-theme', S.dark ? 'dark' : 'light');
    if (learnLink) {
      learnLink.href = S.dark ? 'juggler-learn.html?dark=1' : 'juggler-learn.html';
    }
    updateSwatches();
  }

  // ── URL sync ──────────────────────────────────────────────────

  function syncURL() {
    var p = new URLSearchParams();
    if (scenes.length > 1 && scene.id !== scenes[0].id) {
      p.set('scene', scene.id);
    }
    Object.keys(defaults).forEach(function (k) {
      if (S[k] !== defaults[k]) {
        p.set(k, integerKeys[k] ? S[k] : +Number(S[k]).toFixed(2));
      }
    });
    if (pinnedFrame !== null) p.set('frame', pinnedFrame);
    var qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  // ── HUD (beat ribbon) ─────────────────────────────────────────

  var lastHudKey = '';
  var lastHudActive = -1;
  var lastHudCaption = '';
  var hudTokenEls = [];
  var hudCaptionEl = null;

  function resetHudCache() {
    lastHudKey = '';
    lastHudActive = -1;
    lastHudCaption = '';
    hudTokenEls = [];
    hudCaptionEl = null;
  }

  function updateHud() {
    if (!hudEl || !scene.getHudState) {
      if (hudEl) hudEl.hidden = true;
      return;
    }
    var h = scene.getHudState(pos, S);
    if (!h) {
      hudEl.hidden = true;
      return;
    }
    hudEl.hidden = false;

    if (h.key !== lastHudKey) {
      lastHudKey = h.key;
      lastHudActive = -1;
      lastHudCaption = '';
      hudEl.innerHTML = '';

      var row = document.createElement('div');
      row.className = 'hud-tokens';
      hudTokenEls = h.tokens.map(function (tok) {
        var span = document.createElement('span');
        span.className = 'hud-tok';
        span.textContent = tok;
        row.appendChild(span);
        return span;
      });
      hudEl.appendChild(row);

      hudCaptionEl = document.createElement('div');
      hudCaptionEl.className = 'hud-cap';
      hudEl.appendChild(hudCaptionEl);
    }

    if (h.activeIndex !== lastHudActive) {
      if (lastHudActive >= 0 && hudTokenEls[lastHudActive]) {
        hudTokenEls[lastHudActive].classList.remove('active');
      }
      if (h.activeIndex >= 0 && hudTokenEls[h.activeIndex]) {
        hudTokenEls[h.activeIndex].classList.add('active');
      }
      lastHudActive = h.activeIndex;
    }

    if (h.caption !== lastHudCaption && hudCaptionEl) {
      hudCaptionEl.textContent = h.caption;
      lastHudCaption = h.caption;
    }
  }

  // ── transport & dynamic scene config ──────────────────────────

  function updateScrubReadout() {
    scrub.value = pos;
    scrubOut.textContent = Math.round(pos / scene.duration * 100) + '%';
  }

  function setPlaying(on) {
    playing = on;
    playBtn.textContent = on ? 'Pause' : 'Play';
    if (on && pinnedFrame !== null) {
      pinnedFrame = null;
      syncURL();
    }
  }

  function syncReverseBtn() {
    var on = !!S.reverse;
    reverseBtn.setAttribute('aria-pressed', String(on));
    reverseBtn.textContent = on ? 'Reverse \u25c0' : 'Reverse';
  }

  function stepFrame(delta) {
    setPlaying(false);
    pos = mod(pos + delta, scene.duration);
    if (pinnedFrame !== null) {
      pinnedFrame = null;
      syncURL();
    }
    updateScrubReadout();
    updateHud();
  }

  function setValidationNote(id, message) {
    var el = noteEls[id];
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
  }

  function syncPresets() {
    for (var i = 0; i < presetSyncers.length; i++) {
      presetSyncers[i]();
    }
  }

  function applySceneConfig() {
    if (!scene.configure) return;
    var res = scene.configure(S) || {};
    setValidationNote('pattern', res.error || '');

    if (res.rebuilt) {
      var prevMax = lastMaxBalls;
      if (S.balls === prevMax || S.balls > scene.maxBalls) {
        S.balls = scene.maxBalls;
      }
      lastMaxBalls = scene.maxBalls;
      defaults.balls = scene.maxBalls;

      var ballsInput = $('ctrl-balls');
      if (ballsInput) {
        ballsInput.max = scene.maxBalls;
      }
      if (controlUpdaters.balls) controlUpdaters.balls();

      scrub.max = scene.duration;
      var stepVal = scene.stepSize || 1;
      scrub.step = stepVal >= 1 ? 0.1 : stepVal;

      frame = scene.createFrame();
      pos = mod(pos, scene.duration);
      updateScrubReadout();
      resetHudCache();
      updateHud();
    }
  }

  // ── control mounting ──────────────────────────────────────────

  function mountControlGroup(container, schema, registerSwatch) {
    container.innerHTML = '';
    if (!schema || !schema.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;

    schema.forEach(function (def) {
      if (def.type === 'range') {
        var row = document.createElement('div');
        row.className = 'row';

        var label = document.createElement('label');
        label.htmlFor = 'ctrl-' + def.id;
        label.textContent = def.label;

        var out = document.createElement('output');
        out.id = 'ctrl-' + def.id + '-out';

        var input = document.createElement('input');
        input.id = 'ctrl-' + def.id;
        input.type = 'range';
        input.min = def.min;
        input.max = def.max;
        input.step = def.step;

        var update = function () {
          input.value = S[def.id];
          out.textContent = def.format(S[def.id]);
        };
        controlUpdaters[def.id] = update;
        update();

        input.addEventListener('input', function () {
          var v = parseFloat(input.value);
          S[def.id] = def.integer ? Math.round(v) : v;
          out.textContent = def.format(S[def.id]);
          if (def.id === 'hue') rebuildColors();
          if (scene.configure && container === sceneContainer) {
            applySceneConfig();
          }
          syncURL();
        });

        row.appendChild(label);
        row.appendChild(out);
        row.appendChild(input);
        container.appendChild(row);
      } else if (def.type === 'text') {
        var tRow = document.createElement('div');
        tRow.className = 'row';

        var tLabel = document.createElement('label');
        tLabel.htmlFor = 'ctrl-' + def.id;
        tLabel.textContent = def.label;

        var tInput = document.createElement('input');
        tInput.id = 'ctrl-' + def.id;
        tInput.type = 'text';
        tInput.autocomplete = 'off';
        tInput.spellcheck = false;
        if (def.placeholder) tInput.placeholder = def.placeholder;

        var note = document.createElement('div');
        note.className = 'ctrl-note';
        note.hidden = true;
        noteEls[def.id] = note;

        var updateText = function () {
          tInput.value = S[def.id];
        };
        controlUpdaters[def.id] = updateText;
        updateText();

        tInput.addEventListener('input', function () {
          S[def.id] = tInput.value;
          syncPresets();
          applySceneConfig();
          syncURL();
        });

        tRow.appendChild(tLabel);
        tRow.appendChild(tInput);
        tRow.appendChild(note);
        container.appendChild(tRow);
      } else if (def.type === 'checkbox') {
        var lbl = document.createElement('label');
        lbl.className = 'check';

        var cb = document.createElement('input');
        cb.id = 'ctrl-' + def.id;
        cb.type = 'checkbox';

        var span = document.createElement('span');
        span.textContent = def.label;

        var updateCb = function () {
          cb.checked = !!S[def.id];
        };
        controlUpdaters[def.id] = updateCb;
        updateCb();

        cb.addEventListener('change', function () {
          S[def.id] = cb.checked ? 1 : 0;
          if (def.id === 'dark') rebuildColors();
          syncURL();
        });

        lbl.appendChild(cb);
        lbl.appendChild(span);
        container.appendChild(lbl);
      } else if (def.type === 'select') {
        var sRow = document.createElement('div');
        sRow.className = 'row';

        var sLabel = document.createElement('label');
        sLabel.htmlFor = 'ctrl-' + def.id;
        sLabel.textContent = def.label;

        var sel = document.createElement('select');
        sel.id = 'ctrl-' + def.id;
        def.options.forEach(function (opt) {
          var o = document.createElement('option');
          o.value = opt.value;
          o.textContent = opt.label;
          sel.appendChild(o);
        });

        var updateSel = function () {
          sel.value = S[def.id];
        };
        controlUpdaters[def.id] = updateSel;
        updateSel();

        sel.addEventListener('change', function () {
          S[def.id] = sel.value;
          syncPresets();
          if (scene.configure && container === sceneContainer) {
            applySceneConfig();
          }
          syncURL();
        });

        sRow.appendChild(sLabel);
        sRow.appendChild(sel);
        container.appendChild(sRow);
      } else if (def.type === 'presets') {
        var pRow = document.createElement('div');
        pRow.className = 'row';

        var pLabel = document.createElement('label');
        pLabel.htmlFor = 'ctrl-' + def.id;
        pLabel.textContent = def.label;

        var pSel = document.createElement('select');
        pSel.id = 'ctrl-' + def.id;
        def.options.forEach(function (opt) {
          var o = document.createElement('option');
          o.value = opt.value;
          o.textContent = opt.label;
          pSel.appendChild(o);
        });

        var matchPreset = function () {
          var matched = 'custom';
          for (var i = 0; i < def.options.length; i++) {
            var opt = def.options[i];
            if (!opt.values) continue;
            var ok = true;
            var keys = Object.keys(opt.values);
            for (var k = 0; k < keys.length; k++) {
              var key = keys[k];
              var a = String(S[key] != null ? S[key] : '').replace(/\s+/g, '').toLowerCase();
              var b = String(opt.values[key]).replace(/\s+/g, '').toLowerCase();
              if (a !== b) { ok = false; break; }
            }
            if (ok) { matched = opt.value; break; }
          }
          pSel.value = matched;
        };
        presetSyncers.push(matchPreset);
        matchPreset();

        pSel.addEventListener('change', function () {
          var picked = null;
          for (var i = 0; i < def.options.length; i++) {
            if (def.options[i].value === pSel.value) {
              picked = def.options[i];
              break;
            }
          }
          if (!picked || !picked.values) return;
          Object.keys(picked.values).forEach(function (k) {
            S[k] = picked.values[k];
            if (controlUpdaters[k]) controlUpdaters[k]();
          });
          applySceneConfig();
          syncURL();
        });

        pRow.appendChild(pLabel);
        pRow.appendChild(pSel);
        container.appendChild(pRow);
      } else if (def.type === 'toggles') {
        var group = document.createElement('div');
        group.className = 'toggles-block';
        group.setAttribute('role', 'group');

        var headingId = 'grp-' + def.items[0].id;
        group.setAttribute('aria-labelledby', headingId);

        var heading = document.createElement('span');
        heading.id = headingId;
        heading.className = 'group-label';
        heading.textContent = def.label;
        group.appendChild(heading);

        var wrap = document.createElement('div');
        wrap.className = 'toggles';

        def.items.forEach(function (item) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pill';
          btn.id = 'ctrl-' + item.id;

          if (item.swatch) {
            var dot = document.createElement('span');
            dot.className = 'swatch';
            dot.setAttribute('data-swatch', item.swatch);
            registerSwatch(dot);
            btn.appendChild(dot);
          }
          btn.appendChild(document.createTextNode(item.label));

          var updatePill = function () {
            btn.setAttribute('aria-pressed', String(!!S[item.id]));
          };
          controlUpdaters[item.id] = updatePill;
          updatePill();

          btn.addEventListener('click', function () {
            S[item.id] = S[item.id] ? 0 : 1;
            updatePill();
            syncURL();
          });

          wrap.appendChild(btn);
        });

        group.appendChild(wrap);
        container.appendChild(group);
      }
    });
  }

  function mountAllControls() {
    controlUpdaters = {};
    noteEls = {};
    swatchEls = [];
    presetSyncers = [];
    var registerSwatch = function (el) { swatchEls.push(el); };

    scrub.max = scene.duration;
    var stepVal = scene.stepSize || 1;
    scrub.step = stepVal >= 1 ? 0.1 : stepVal;

    mountControlGroup(globalContainer, globalSchema, registerSwatch);
    mountControlGroup(sceneContainer, scene.controls || [], registerSwatch);

    if (scene.configure) {
      var res = scene.configure(S) || {};
      setValidationNote('pattern', res.error || '');
    }

    syncPresets();
    syncReverseBtn();
    rebuildColors();
    updateScrubReadout();
    resetHudCache();
    updateHud();
  }

  // ── scene switcher ────────────────────────────────────────────

  function setPanelOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) updateScrubReadout();
  }

  if (scenes.length > 1) {
    scenes.forEach(function (sc) {
      var o = document.createElement('option');
      o.value = sc.id;
      o.textContent = sc.title;
      sceneSelect.appendChild(o);
    });
    sceneSelect.value = scene.id;
    sceneSelect.hidden = false;

    sceneSelect.addEventListener('change', function () {
      scene = findScene(sceneSelect.value);
      pos = 0;
      pinnedFrame = null;
      initState(null, true);
      mountAllControls();
      if (scene.openPanelOnSelect && panel.hidden) {
        setPanelOpen(true);
      }
      syncURL();
    });
  }

  // ── static control events ─────────────────────────────────────

  var scrubbing = false;

  playBtn.addEventListener('click', function () { setPlaying(!playing); });

  reverseBtn.addEventListener('click', function () {
    S.reverse = S.reverse ? 0 : 1;
    syncReverseBtn();
    syncURL();
  });

  stepBackBtn.addEventListener('click', function (e) {
    stepFrame(-(scene.stepSize || 1) * (e.shiftKey ? 5 : 1));
  });

  stepFwdBtn.addEventListener('click', function (e) {
    stepFrame((scene.stepSize || 1) * (e.shiftKey ? 5 : 1));
  });

  scrub.addEventListener('pointerdown', function () { scrubbing = true; });
  ['pointerup', 'pointercancel', 'blur'].forEach(function (ev) {
    scrub.addEventListener(ev, function () { scrubbing = false; });
  });
  scrub.addEventListener('input', function () {
    pos = parseFloat(scrub.value);
    scrubOut.textContent = Math.round(pos / scene.duration * 100) + '%';
    updateHud();
    if (pinnedFrame !== null) {
      pinnedFrame = null;
      syncURL();
    }
  });

  resetBtn.addEventListener('click', function () {
    Object.keys(defaults).forEach(function (k) { S[k] = defaults[k]; });
    applySceneConfig();
    Object.keys(controlUpdaters).forEach(function (k) { controlUpdaters[k](); });
    syncPresets();
    pinnedFrame = null;
    syncReverseBtn();
    rebuildColors();
    syncURL();
  });

  toggle.addEventListener('click', function () {
    setPanelOpen(panel.hidden);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !panel.hidden) {
      setPanelOpen(false);
      return;
    }

    var tag = e.target && e.target.tagName;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      var mult = e.shiftKey ? 5 : 1;
      var step = (scene.stepSize || 1) * mult;
      stepFrame(e.key === 'ArrowRight' ? step : -step);
      return;
    }

    if (e.code === 'Space' || e.key === ' ') {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      setPlaying(!playing);
    }
  });

  window.addEventListener('resize', function () { renderer.resize(); });

  mountAllControls();
  setPlaying(playing);

  // ── animation loop ────────────────────────────────────────────

  var last = null;

  function tick(now) {
    if (last !== null && playing) {
      var dt = Math.min(now - last, 100);
      var dir = S.reverse ? -1 : 1;
      pos = mod(pos + dir * (dt / 1000) * scene.fps * S.speed, scene.duration);
    }
    last = now;
    scene.sample(pos, S, frame);
    renderer.render(scene, frame, pos, S, palette);
    updateHud();
    if (!panel.hidden && !scrubbing) {
      updateScrubReadout();
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
