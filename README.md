# Juggler

Two zero-dependency HTML5 Canvas juggling projects in plain JavaScript:

1. **Juggler juggling jugglers** — an interactive Canvas recreation of the looping "juggler juggling jugglers" animation (the main homepage at `/juggler/`).
2. **Juggler learns to juggle** — a browser-based neuroevolution demo linked from the top bar where a tiny neural network learns from scratch to catch, hold, and aim throws for 1, 2, and 3 balls.

## Live Demo

- **Homepage:** https://anil.diwi.org/juggler/ (links directly to **Watch it learn** in the top bar)
- **Juggler learns to juggle:** https://anil.diwi.org/juggler/juggler-learn.html

## Juggler Juggling Jugglers

Files: [`index.html`](index.html), [`juggler.js`](juggler.js), [`renderer.js`](renderer.js), [`scene-juggled.js`](scene-juggled.js), [`scene-juggled-proc.js`](scene-juggled-proc.js), [`scene-siteswap.js`](scene-siteswap.js), [`data.js`](data.js)

An interactive HTML5 Canvas recreation of one large juggler juggling 5 smaller jugglers who share a looping track while juggling 20 balls across 4 orbits (2 orange, 1 red, 1 navy).

- Structured around a reusable Canvas renderer ([`renderer.js`](renderer.js)), a schema-driven player ([`juggler.js`](juggler.js)), and a scene registry so additional animations can plug into the same UI and rendering pipeline.
- Includes a top-bar **Animation** switcher toggling between **Juggled jugglers**, **Juggled jugglers (procedural)** (adjustable small juggler count, balls per juggler, and passing pattern computed live with parabolic physics and arm IK), and the procedural 2D **Siteswap** animator.
- Smoothly interpolates keyframed tracks from [`data.js`](data.js) with Catmull-Rom splines over a 270-frame cycle (54-frame stagger between small jugglers).
- Scales cleanly to any viewport and device pixel ratio.
- Includes a top-right **Watch it learn** link to [`juggler-learn.html`](juggler-learn.html) that carries over the current theme.

**Controls:** play/pause (`Space`), step back/forward (`←`/`→`, `Shift` for 5×), reverse, loop scrubber, speed, ball size, line thickness, motion trails, ball count, ball hue shift, orbit paths, horizontal mirror, dark theme, layer toggles (big/small jugglers and orange/red/navy orbits), spotlight mode, follow-cam, and reset. All control values sync to URL query parameters, and `?frame=N` opens the animation paused on a specific frame.

### 2D Siteswap Animator

Switch to **Siteswap** from the top bar (or open `?scene=siteswap&pattern=531`) to animate any valid 2D juggling pattern directly from siteswap notation:

- **Supported notation:** vanilla asynchronous (`3`, `531`, `441`, `423`, `744`), synchronous pairs (`(4,4)`, `(4,2x)(2x,4)`, trailing `*` mirror shorthand like `(4,2x)*`), and multiplex brackets (`[32]3`). Validates throw heights, average ball count, and beat collisions live.
- **Physics & kinematics:** parabolic flights calibrated to the stick-figure proportions, cubic Hermite hand splines shaped by dwell time, analytical 2-segment arm inverse kinematics, and automatic viewport framing for tall throws.
- **Presets & styles:** curated presets plus hand-style options (**Cascade**, **Reverse cascade**, **Shower**, **Mills Mess**, **Columns**), dwell-time slider, spotlight mode, orbit paths, trails, mirror, reverse, and step controls.
- **Live beat ribbon:** top-left HUD highlights the active beat/pair along with ball count, hand style, and effective throw rate.

## Juggler Learns to Juggle

Files: [`juggler-learn.html`](juggler-learn.html), [`juggler-learn.js`](juggler-learn.js)

A small feedforward neural network controls two stick-figure hands and aims every throw—nobody hardcodes how to throw or catch.

- **Network:** `28 → 12 → 10 → 8` with `tanh` activations (**566 parameters**).
  - **Inputs (28):** up to 3 airborne balls sorted soonest-to-land first (position, velocity, predicted landing `x`, and time to land), plus each hand's position, velocity, and whether it is holding a ball.
  - **Outputs (8):** target velocity `(vx, vy)` for each hand and throw velocity `(vx, vy)` for each hand.
- **Physics & rendering:** 120 Hz simulation with 60 Hz control ticks and 2-segment inverse-kinematics arms.
- **Training (neuroevolution):** population of 48 networks, elitism (top 4), tournament selection over the top 12 parents, and Gaussian mutations across randomized mutation rates/scales.
- **Curriculum & verification:** in automatic mode, networks progress `1 → 2 → 3` balls after passing a 16-episode graduation check (allowing at most 1 drop), while continuing to evaluate on lower ball counts to prevent forgetting. Displayed champions only switch when a challenger beats them on a fixed 12-episode validation set.
- **Performance:** training runs off the main thread in a Web Worker (same `juggler-learn.js` file, with an automatic main-thread fallback if Web Workers aren't available).
- **Visualizers:** live firing network diagram (blue pushes, orange holds back, line thickness = weight magnitude) and a learning-curve chart showing best vs. average score across generations with dotted markers for level-ups.

**Controls:** pause/resume training (`Space`), start a new brain, switch between automatic curriculum and fixed 1/2/3-ball mode, adjust training speed and playback speed, and toggle dark theme (`?dark=1`).

## Running Locally

There are no dependencies or build steps.

- Opening [`index.html`](index.html) directly in a browser works as-is.
- Serving the directory over HTTP enables Web Worker training for [`juggler-learn.html`](juggler-learn.html) (opening it via `file://` also works via main-thread fallback):

  ```bash
  python3 -m http.server
  ```

  Then visit `http://localhost:8000/` or `http://localhost:8000/juggler-learn.html`.

## Project Files

| File | Description |
| --- | --- |
| [`index.html`](index.html) | Page and controls UI for the "juggler juggling jugglers" animation |
| [`juggler.js`](juggler.js) | Scene-agnostic player shell, schema-driven controls, transport, theme, and URL sync |
| [`renderer.js`](renderer.js) | Canvas renderer, scene registry, color helpers, guide paths, trails, and camera transforms |
| [`scene-juggled.js`](scene-juggled.js) | "Juggled jugglers" scene definition, spline sampling, layer/spotlight/follow-cam logic |
| [`scene-juggled-proc.js`](scene-juggled-proc.js) | Procedural "Juggled jugglers" scene with configurable juggler/ball counts, passing patterns, parabolic arcs, and arm IK |
| [`scene-siteswap.js`](scene-siteswap.js) | 2D siteswap parser, orbit compiler, parabolic physics, hand splines, and arm IK |
| [`data.js`](data.js) | Extracted looping tracks for the big juggler, small jugglers, and 4 ball orbits |
| [`favicon.ico`](favicon.ico) | Multi-size site icon (16×16, 32×32, 48×48) |
| [`juggler-learn.html`](juggler-learn.html) | Page, layout, stats, and controls UI for the neuroevolution demo |
| [`juggler-learn.js`](juggler-learn.js) | Simulation, neural net, neuroevolution trainer, Web Worker, and canvas visualizers |

## Credits & License

The motion data in [`data.js`](data.js) is a Canvas recreation traced from [**"Juggled jugglers [A]"**](https://www.reddit.com/r/perfectloops/comments/dq2hwa/juggled_jugglers_a/) by **u/omnikrabundi**, created in [Juggling Lab](https://jugglinglab.org/) (spotted via [this `@abakcus` post on X](https://x.com/abakcus/status/2052226646141231333)).

Code is released under the [MIT License](LICENSE).
