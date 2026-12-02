# The Valley project audit

Reviewed 2 December 2026 at commit `85022a5`. The walking camera, the final trail grade, and the development server’s file exposure deserve first review. All three project checks pass, including the trail check that reports a maximum grade of 21.8°.

## Fix verification on `fix/project-audit`

The numbered findings below describe the original review at `85022a5`. The follow-up changes share the rendered terrain grid with the walking camera, evaluate both the final tread and its underlying walking surface during route selection, and restrict the server to the loopback interface and browser assets.

| Measurement | Original review | Fixed branch |
| --- | --- | --- |
| Camera target below the terrain at trail stations | 4,686 of 12,157 | 0 of 12,853. Eye clearance was 1.696–1.704 m with linear filtering. |
| Finished tread segments above the 21.80° cap | 898, with a maximum of 53.24° | 0, with a maximum of 21.79°. The underlying ground also passed at every consecutive station, including the closing segment. |
| Terrain reads during startup | Separate query bake and synchronous 64 MiB read | One noise bake and an asynchronous 32 MiB packed read of the rendered vertices. The CPU retains 32 MiB of height samples, up from 16 MiB. |

- **Repeatable checks.** Run `node --test`, `node tools/check-trail.js`, `node tools/check-reveal.js`, and `node tools/check-biomes.js`. The trail check reads the same float32 ribbon positions uploaded to WebGL. The reveal check found both open ocean and ice visible from 82 of 128 sampled trail stations on the CPU mirror.
- **Browser verification.** Headless Edge with SwiftShader passed with linear and nearest height filtering. The checks covered walking and teleport height, offshore flight, held shortcuts, slider labels, far-ridge coverage, immediate sun projection, bloom sizing at DPR 2, a simulated 5 FPS, and visible startup errors.
- **Performance trade-off.** The route search now evaluates more terrain before entry. One loopback software-renderer run reached its first frame in about 2.0 s, compared with 1.8 s on the original commit. Physical GPU frame times and cross-driver performance remain unmeasured.

## High priority

### 1. The walking camera can settle underground on the ridge

`src/heightfield.js:54–59,89–107`, `src/controls.js:94–104`, `src/main.js:64–67`, `src/terrain.js:39–45,67–82`

At **4,686 of 12,157 trail stations**, the camera’s target eye height was below the fine terrain mesh. Clearance ranged from **11.56 m underground to 11.28 m above ground**. One location to inspect is world X/Z **(−2800, −8828)**. Both walking and the T shortcut use the affected query.

The CPU maps a normalized coordinate to `u * (n - 1)`. The bake stores texel centres at `(i + 0.5) / n`, so the corresponding index is `u * n - 0.5`, clamped before interpolation. Correcting just that mapping in the measurement reduced the underground count to **97**. The remaining error reached 4.14 m below ground. The CPU also samples a separate 2048² bake while the mesh interpolates triangles displaced from a 4096² texture.

**Second review.** Check eye clearance against the triangle under the player on steep terrain. Correct the coordinate mapping first, then use that comparison to choose a collision representation. Camera smoothing converges to the erroneous target even when the player stands still.

### 2. The finished trail exceeds its grade cap

`src/trail-route.js:49–58,146–166`, `src/trail.js:119–125,151–170`, `tools/check-trail.js:15,32–39`

The browser solver reported a steepest grade of **21.79°**. Measuring adjacent cross-section midpoints on the finished tread found **898 of 12,157 segments above the 21.80° cap**, with a maximum of **53.24°** near X/Z **(8079, 8353)**. The solver and checker compare endpoints about 64 m apart. The renderer then fits a spline in X/Z, constructs a ribbon and samples higher-resolution terrain along it. A short climb between two solver stations can disappear from the reported average.

**Second review.** Apply the grade check to the final tread, including its closing segment. Use the failing intervals to determine where the solver needs intermediate terrain samples or the smoothed path needs rerouting. On the offline terrain mirror alone, constructing the production `Trail` and sampling its final path also exposed grades up to 58.87°.

### 3. The development server makes the checkout available beyond localhost

`serve.js:8,16–25,33`

The server uses the repository root as its public directory and passes any matching file to `readFile`. That includes version-control metadata and local tool configuration present in this checkout. The log advertises localhost, but `listen(PORT)` binds to the unspecified address. Peers that can reach the port can read files outside the intended browser assets. This is a source finding. Network reachability depends on the host firewall. [Node listener behavior](https://nodejs.org/api/net.html#serverlistenport-host-backlog-callback)

**Second review.** Check the public file set against `index.html` and its runtime imports. Bind the default development listener to loopback and explicitly select the assets it serves.

## Other correctness and reliability findings

| ID | Priority | Finding and evidence | Second-review check |
| --- | --- | --- | --- |
| 4 | Medium | **GPU terrain and offline checks use different mountain settings.** The GLSL generator’s `toFixed(1)` turns relief **0.36 into 0.4** and lacunarity **2.07 into 2.1**. The CPU mirror keeps both original values. Changing only those two values in memory moved crest heights by **41.2 m on average and up to 155.8 m** across 720 equally spaced bearings at radius 10,500 m. This isolates the rounding from GPU hash precision. `src/config.js:108–113`, `src/terrain-height.glsl.js:10,20,49`, `tools/terrain-mirror.js:49,65–66`. | Inspect the generated shader literals and compare them to config after preserving the intended precision. Rebaseline the reveal, biome and trail checks against the same terrain. |
| 5 | Medium | **The visible terrain can end before the opposite ridge.** The camera-centred outer grid reaches 20,480 m per axis. At camera X = 10,500 m its snapped centre is 10,752 m and its western edge is −9,728 m. The nominal opposite crest at −10,500 m and the coast beyond are outside the mesh even though the camera far plane is 80,000 m. `src/terrain.js:18–23,75,203–206`, `src/config.js:14–19,214`. | Look west from the eastern ridge or fly above it. Check whether the full island fits the outermost level from all supported viewpoints. The missing geometry follows from the bounds. Its visual prominence depends on terrain and mist. |
| 6 | Medium | **Shader math has undefined results on valid viewing directions and biome values.** Several descending fades pass reversed edges to `smoothstep`. The sky also calls `pow` with a negative base wherever `dir.y < 0.06`. These expressions affect sky, aerial mist, dry-biome blending and the light shafts. The JavaScript biome check supplies its own deterministic reverse ramp. `src/atmosphere.js:43,69–74,97–98`, `src/biome.glsl.js:59`, `src/post.js:58`. [Khronos smoothstep reference](https://github.com/KhronosGroup/OpenGL-Refpages/blob/main/es3.0/smoothstep.xml) · [Khronos pow reference](https://github.com/KhronosGroup/OpenGL-Refpages/blob/main/es3.0/pow.xml) | Express descending fades as one minus an ascending ramp and square the signed sky term by multiplication. Compare horizon and dry-biome output across drivers. |
| 7 | Medium | **The solver can relax the grade cap despite a feasible closed route.** After two warm-up laps it tries closure at just one radius before increasing the cap. A four-layer fixture admitted a closed loop with maximum grade 0.283, yet the solver raised the cap from 0.4 to 0.5 and returned a loop with grade 0.471. The check accepts the solver’s relaxed cap. `src/trail-route.js:96–116`, `tools/check-trail.js:38–39`. | Use radii `[1,3,5,7]`, four equally spaced angles, lateral step 1, zero smoothing and default weights. Height rows by angle are `[[2,9,7,2],[0,7,3,8],[10,11,8,9],[5,5,9,1]]`. Zero-based radius indices `[2,1,2,2]` close within 0.4. Check other feasible starting radii before relaxing. |
| 8 | Medium | **Leaving fly mode offshore drops the player onto the seabed and blocks walking back.** Every attempted step whose destination is below the shore limit restores the previous X/Z. The vertical update then converges to that underwater point. A control-level check on a −140 m seabed settled at **−138.3 m** with no horizontal progress. `src/controls.js:47–50,87–104`. | Fly offshore, press F and try walking toward land. Guard the transition or restore a valid on-foot position. |
| 9 | Medium | **Failure to load a required module leaves “Click to enter” inert.** The entry module and its imports must load before the click handler exists. The window error listener misses the module element’s load failure. With the pinned Three.js module unavailable in the browser test, the error box and stats both stayed empty. `index.html:91–112`, `src/main.js:96–101`. | Handle failure at the module bootstrap boundary and repeat with the dependency unavailable. The existing veil can display the reason. |
| 10 | Medium | **A URL decoding error can stop the development server.** Request parsing and decoding happen before the handler’s `try`. A decoding exception rejects the async callback without a rejection handler, which can terminate Node under its default settings. `serve.js:16–24`. [Node rejection behavior](https://nodejs.org/api/cli.html#--unhandled-rejectionsmode) | Cover parsing in the request error boundary, return a client error for invalid input and verify the server still handles subsequent requests. |
| 11 | Low | **The sun shafts use the previous camera transform.** Controls change the quaternion before post-processing projects the sun. `project(camera)` reads the cached inverse matrix. The following `getWorldDirection` updates it too late for that projection. A 45° camera turn produced sun U = 0.50 on the first update and 1.366 on the second with no further movement. `src/main.js:82–92`, `src/post.js:135–141`. [Three.js r170 projection](https://github.com/mrdoob/three.js/blob/r170/src/math/Vector3.js) | Update the camera world matrix before projection and compare the disc and shafts immediately after a turn or teleport. |
| 12 | Low | **Resizing changes bloom resolution on high-DPI displays.** The composer already resizes every pass using physical pixels. The next line resizes bloom again using CSS pixels. At DPR 2 that halves each bloom dimension relative to its initial sizing. `src/post.js:146–149`, `src/main.js:17,73–77`. [Three.js r170 composer sizing](https://github.com/mrdoob/three.js/blob/r170/examples/jsm/postprocessing/EffectComposer.js) | Compare bloom target dimensions before and after a same-size resize at DPR 2. Give the composer ownership of pass sizing. |

## Performance and diagnostics

| Finding | Evidence and review action |
| --- | --- |
| **Startup bakes terrain twice and synchronously reads 64 MiB.** | The 4096² red float texture uses 64 MiB. The separate 2048² RGBA float query bake adds a 64 MiB target and a 64 MiB CPU transfer array to retain 16 MiB of heights. The readback and channel copy run on the startup path before input is bound. Evaluate this together with finding 1. Measure first-frame latency and memory while deriving collision samples from the render field. `src/heightfield.js:45–61,77–84`, `src/main.js:48–61`. |
| **Hidden water is shaded before opaque land.** | The sea spans the island and draws at order −1, before the terrain writes depth. Its fragment shader evaluates four five-octave ripple fields plus reflection and aerial shading, including where land will cover the result. Compare GPU time from the valley floor with land drawn first, then verify the shoreline from the ridge. The audit established draw order and shader work. Hardware frame-time savings require profiling. `src/ocean.js:40–54,59–65`, `src/noise.glsl.js:21–24`. |
| **The FPS counter masks the stalls it is meant to show.** | The UI accumulates the movement delta after its 0.1 s cap. Consistent 200 ms frames therefore display about 10 FPS while delivering 5 FPS. Both HUD text nodes also get rewritten every frame, including when their displayed values stay constant. Feed the counter raw frame time and update text when the displayed value changes. `src/main.js:82–90`, `src/ui.js:115–128`. |

## Unused files, data and smaller maintenance items

- **All 19 modules under `src/` are reachable from `src/main.js`.** The three check scripts and the palette script run independently. Three checks import `tools/terrain-mirror.js`. The tracked inventory contains no standalone asset dataset or obvious orphan file.
- **Two world settings can mislead editors.** `WORLD.seed` has no consumer. Changing it cannot change the world. `WORLD.oceanRadius` supplies only an informational sample distance in the reveal tool. The rendered sea takes its size from `iceWallRadius`. Remove the seed or wire it into generation, and give the diagnostic distance a name that describes its use. `src/config.js:8,18`, `src/ocean.js:59`, `tools/check-reveal.js:87`.
- **Three instance fields have no in-repository reader.** Candidates are `Trail.stats`, `Trail.markerCount` and `Post.renderer`. The local solver `stats.length` really is used to build the tread. The removable candidate is the assignment to the instance. `src/trail.js:117,124,237`, `src/post.js:112`.
- **Key repeat and slider labels affect the controls.** Holding F repeatedly switches travel mode, holding H repeatedly opens and closes the panel, and holding T repeatedly scans the path. The generated slider labels are siblings of their inputs and have no `for` association, leaving the sliders without accessible names. Check `event.repeat` for one-shot actions and inspect each range control’s accessible name. `src/controls.js:47–50`, `src/ui.js:63–82,99–105`, `src/main.js:64–67`.
- **The reveal test covers only part of its stated invariant.** It checks geometric occlusion from the valley, then uses atmospheric transmittance alone for ridge visibility. A nearer peak could still hide the sea from a trail viewpoint. The calculation also uses a nominal 4,800 m ice top while the shader adds the −300 m base and varies crest height and radius. Check sight lines from representative final trail points against the actual terrain and wall profile. `tools/check-reveal.js:18–19,43–53,83–99`, `src/ice-wall.js:65–75`.

## Verification notes

- Reviewed the tracked HTML, server, 19 source modules and five tools. All tracked JavaScript passed `node --check` with Node 26.13.1. Each of `node tools/check-trail.js`, `node tools/check-reveal.js`, `node tools/check-biomes.js` and `node tools/show-palette.js` exited successfully. The first three assert their own thresholds. The palette tool prints a diagnostic.
- The app started in headless Edge 158 with WebGL2, SwiftShader and float linear filtering. A loopback fixture supplied the project’s pinned Three.js 0.170.0 and added in-memory measurement code. The normal scene reached its HUD with an empty error box. Physical GPU performance, other browsers and external network reachability were outside these measurements.
- To repeat the geometry measurements, use the final `Trail.path`. At every station, compare `heightfield.sample(x,z) + CAMERA.eyeHeight` with the height interpolated from the three enclosing 8 m mesh vertices using the index diagonal in `buildLevelGeometry`. For tread grade, sample the render texture at both ribbon-edge vertices, add the tread lift, average each pair and divide successive height differences by horizontal distance around the closed loop. Counts and coordinates above are from this renderer and configuration.
