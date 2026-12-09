# deli-slice

A local, browser-based print-orientation analyzer for FDM-printed miniatures. Load an STL or 3MF, and it sweeps up-vectors, scores each orientation by how much surface area needs supports or will print rough, and exports the mesh already rotated for your slicer.

Everything runs in the browser tab: no uploads, no backend, no analytics.

## Run it

```sh
npm install
npm run dev      # serves the app (Vite)
npm test         # unit tests (Vitest)
npm run build    # type-check and build static files to dist/
```

To run the Thorn validation test, copy the model to `test-data/Thorn.stl`. That folder is gitignored. Without the file, the Thorn tests are skipped.

## Using it

1. Drop an STL (binary or ASCII) or a 3MF onto the page, or use **Open STL / 3MF**. For 3MF files, every mesh object in the build is loaded, with component and build-item transforms applied.
2. **Base.** The app detects a flat base and shows its top height. Drag the slider to override it.
   - **Base will be cut off** (default): base faces are excluded from every metric. The lowest point and build height come from the figure alone.
   - **Keep base**: base faces count, and the panel reports what touches the bed (flat contact area, or "edge/arc" or "point" when tilted).
3. **Ranking.** Pick a ranking mode. **Auto: protect detail and thin parts** needs no setup. It becomes available once the background part analysis finishes, and its progress shows under the ranking menu.
4. **Advanced: manual features** (collapsed by default) holds everything that needs hands-on selection:
   - **Detected thin parts:** regions thinner than the "Thin parts below" threshold, elongated ones first. Elongated parts can also offer a **tip** sub-candidate: the free end up to where the part widens, such as a blade without its hilt and hand. **Preview** highlights a candidate; **Use as 1 / 2 / 3** makes it a feature.
   - **Features:** up to three named features, each with principal axes and extents. Faces can be selected with Grow from click, Pick segment, Brush, or Box selection (face centroids). Alt/Option-click removes faces.
   - Closing the panel turns the click tools off.

   The toolbar can colour the model by overhangs, thickness, segments, or importance.
5. **Results.** The table lists every swept orientation. Click a header to sort, click a row to view it, and use the A/B radios plus **Compare A / B** for a side-by-side view. A ★ marks the Pareto front. A dot after the tilt marks a 1° refinement row.
6. **Export** the selected orientation as STL or 3MF, or type the displayed rotation angles into the slicer.

## Method

**Orientation.** An orientation is an up vector *u* in the model's original coordinates:
u = (sin t·cos a, sin t·sin a, cos t), with tilt t from 0 to 60° and azimuth a from 0 to 345°. Spinning the model about the vertical axis doesn't change overhangs, so that rotation is ignored.

**Sweep.**
- A coarse grid of 5° tilt × 15° azimuth gives 289 orientations, with tilt 0 counted once.
- Each of the current top 5 is then refined on a 1° grid: ±3° of tilt and ±8° of azimuth.
- Near vertical (seed tilt ≤ 5°), the refinement covers all azimuths at about 1° of arc instead.
- The sweep runs in a Web Worker on typed arrays. On Thorn.stl (418,938 triangles) it covers about 750 orientations in roughly 1.1–1.6 s in Chrome.

**Normals.** Face normals are recomputed from vertex winding. Facet normals stored in STL files are ignored because they are often wrong: in Thorn.stl, only about 5% agree with the winding.

**Per orientation**, over non-base faces, excluding faces whose centroid is within 0.3 mm (editable) of the lowest point:

| Metric | Definition |
|---|---|
| Slope θ of a downward face | θ = arccos(−n·u), counted only where n·u < 0. θ = 0 is a horizontal ceiling. |
| Support-needed area | Sum of the areas of downward faces with θ < support threshold (default 20°) |
| Rough-overhang area | Same, with θ < rough threshold (default 45°). This includes the support-needed faces. |
| Build height | Highest minus lowest vertex along u |
| Feature long-axis elevation | asin\|L·u\| — steeper is better for thin blades |
| Feature thickness-axis tilt | asin\|T·u\| |
| Feature support / rough area | The same area sums, restricted to the feature's faces |

**Feature axes.** Principal axes come from PCA of the feature's unique vertices: long axis (largest variance), width axis, and thickness axis (smallest variance). Extents are measured along each axis.

**Base detection.**
- Up-facing faces (normal z > 0.98) in the lower quarter of the model (at most 10 mm) are binned by centroid height in 0.05 mm bins.
- The heaviest bin, plus neighbouring bins holding more than 5% of its area, forms the flat top.
- The base top is the highest centroid in that region, and every face with a centroid at or below it counts as base.

**Ranking.**
- The default ranking is by support-needed area, then by rough-overhang area.
- **Auto: protect detail and thin parts** ranks by where the problems land, using the part-finding analysis (below). See [Auto ranking](#auto-ranking).
- **Weighted score** instead scales each metric to 0–1 across all rows and sums the weighted values; lower is better. The weighted metrics are support, rough, height, steepness of each feature's long axis (90° − elevation), and each feature's support area.
- Changing weights re-ranks immediately. Use **Re-run sweep** to refine around the new top 5.
- The Pareto front is computed over support area, rough area, and each feature's long-axis elevation (higher is better).

**Lean description.** Each row says which way the model's top tips when printed, in the model's own directions. You can set which axes are front and right; the defaults are front = −X and right = +Y. The top tips toward −u_horizontal. Component angles are side-view tilts, atan2(lean·dir, u_z). For example, tilt 35°, azimuth 255° reads "34° toward its right, slightly back (34° toward +Y, 10° toward +X)".

## Finding parts

**Thickness.**
- Each face gets a shape-diameter thickness, after Shapira, Shamir & Cohen-Or (2008).
- Five rays are cast inward from the face centroid: one along the inward normal and four on a 30° cone.
- A hit counts only where the ray leaves the solid, meaning the struck face points along the ray.
- The thickness is the mean of the distances within one standard deviation of their median.
- Values are smoothed over neighbouring faces in the log domain.
- Ray casting uses a bounding-volume hierarchy built in each worker. Faces are handed out in chunks to up to 8 parallel workers.
- On Thorn.stl this is about 8.6 s of CPU time in total: about 10 s in a single worker, and expected to take a few seconds on a multi-core machine. The orientation sweep doesn't wait for it.

**Thin parts (detection).**
- Connected regions of faces thinner than the threshold, excluding the base when it will be cut off, become candidates.
- Each candidate gets principal axes from its area-weighted face centroids. A long-to-width ratio of 2.5 or more counts as elongated.
- **Tip section** (heuristic): starting at each end of an elongated part, the app measures surface area in 0.5 mm geodesic bands. It cuts where a band is more than 1.4× the median of the previous 4 mm, two bands in a row, after at least 3 mm. It keeps the longer end section if that section is still elongated.

**Segmentation.**
- Thickness is log-normalised and clustered into 4 levels by area-weighted k-means.
- Labels are smoothed by iterated conditional modes. Boundaries are cheap along concave creases and expensive elsewhere; this stands in for the graph cut in Shapira et al.
- Connected components become segments, and segments under 0.4% of the surface are merged into the neighbour they share the most boundary with.

**Grow from click.**
- Growth runs Dijkstra over face centroids from the clicked face.
- It never crosses a concave crease sharper than 40°; convex edges never stop it.
- It never enters faces more than 60% thicker than the seed.
- If the seed is thicker than the thin-part threshold, it also never enters faces more than 60% thinner. So a click on the torso doesn't spread into every thinner part attached to it, while a click on a blade still includes its tapering edges.
- Three fill passes then add faces with at least two selected neighbours.

**Thorn.stl results** (reference sword box: x < −4, y > 2, 3 < z < 14):

| Selection | Area | Covers box | Inside box ±1 mm | Long axis vs. reference |
|---|---|---|---|---|
| Part 1 (blade + crossguard + grip + hand) | 151 mm² | 100% | 43% | 6.3° |
| Part 1 tip (blade) | 81 mm² | 100% | 81% | 0.2° |
| Grow from mid-blade (thickness 1.58 mm) | 177 mm² | 100% | — | — |
| Grow from torso / head | 36 / 90 mm² | — | — | — |

The thickness, thin-part, segmentation, and grow tools are heuristics on surface geometry. They know nothing about what the model depicts. Long thin parts that touch something equally thin, such as a staff resting against a cloak, will come out merged. Use grow with a distance limit, or the brush, to split them.

## Auto ranking

Auto mode decides automatically which surfaces matter, from geometry alone. It then ranks orientations by how much damage lands on those surfaces. It becomes available once the thickness pass finishes; until then, rows rank by support area.

**Importance per face.** Each face gets weight = 1 + 1.5 × thin + 1.5 × detail, giving a range of 1× to 4×.
- **thin** is 1 at or below half the thin-part threshold (0.8 mm by default). It fades to 0 at 1.25× the threshold (2 mm). Thin features chip, droop, and show support scars the most.
- **detail** ranks local curvature by surface area. Curvature here is the mean angle between neighbouring normals divided by their spacing, smoothed. Detail is 0 below the 60th percentile and rises to 1 at the 95th. That picks out sculpted detail (faces, straps, braids, hands) over smooth cloth and armour plates.
- The toolbar's **Color: importance** shows the weights.

**Tracked thin parts.**
- These are the five largest elongated thin parts. For each one, the tip section is used when it exists, because its axis is cleaner.
- Each part is weighted by area × (threshold / thickness), and the weights sum to 1.
- **Thin flat** is the weighted mean of cos²(long-axis elevation): 1 means every tracked part lies flat, 0 means all are vertical. A thin part's stair-stepping grows as it approaches horizontal, which is what made the sword slice jagged.

**Score** (lower is better):

  1.0 × important-surface support + 0.5 × important-surface rough + 1.0 × thin flat

- Important-surface support and rough are the importance-weighted areas, each scaled 0–1 across all rows.
- Thin flat is already on a 0–1 scale, so it isn't rescaled.
- The three weights have sliders. Selecting Auto re-runs the sweep so that the 1° refinement centres on the auto top 5.
- In Auto mode, the Pareto front uses these three metrics.

**On Thorn.stl,** Auto ranks first tilt 35°, azimuth 271° (35° toward its right):
- support 29.5 mm², rough 305 mm²
- tracked-part elevations 36°, 51°, 48°, 33°, and 22°, with the sword first

That is within a few degrees of the orientation picked by hand in the earlier analysis (35°, 255°). The orientation with the least plain support (about 44°, 128°) lays the sword at 14–16° and ranks far lower. Upright ranks near the bottom (#619 of 753).

**Limits.** Importance is a proxy. Curvature can't tell a face from a belt buckle, and a thick but prominent part (a face) counts only through its detail. If something specific matters, define it as a feature and use the Weighted score instead.

## Slicer rotation angles

The panel shows two angles to type into **PrusaSlicer 2.9** or **OrcaSlicer 2.5**: import the original file, set coordinates to **World**, enter Rotate **X** and press Enter, then enter Rotate **Y** and press Enter.

This is based on the source code, not on guesses:

- **PrusaSlicer, tag `version_2.9.7`.**
  - `ObjectManipulation::change_rotation_value` always applies a *relative* rotation, and the field shows 0 afterwards.
  - `Selection::rotate` builds the matrix with `Geometry::rotation_transform`, which is Eigen `AngleAxis` and so right-handed.
  - In World coordinates, `Selection::transform_instance_relative` pre-multiplies: `trafo * inst_trafo`.
  - Typing X = α and then Y = β therefore gives R = Ry(β)·Rx(α).
- **OrcaSlicer, tag `v2.5.3`.**
  - `GizmoObjectManipulation::change_rotation_value` and `Selection::transform_instance_relative` follow the same code path.
  - World is the default coordinate system.
- The app solves Ry(β)·Rx(α)·u = +Z, giving α = atan2(u_y, u_z) and β = atan2(−u_x, √(u_y² + u_z²)). The unit tests check this.
- In **Instance** coordinates, the rotations post-multiply, so the same numbers give a different result. Use World.
- These angles are **not verified for PrusaSlicer 3.0** (alpha builds restructure the GUI code) or for other versions. There, use the exported file, which is the reliable path anyway.

## Export

**Export STL / 3MF** writes the whole mesh rotated so that u points up. It is centred on the XY origin, with its lowest point on z = 0.

In "Base will be cut off" mode, the base is still included in the export, tilted. Cut it off in the slicer with the cut tool, or the slicer's own placement will sit the model on the base's edge. Cutting and capping the base inside this app is not implemented.

## Limits of the metrics

- **Surface angles only.** The metrics sum the areas of downward-facing triangles. They do not simulate a support generator: no tree or organic supports, no contact-point counts, and no support volume or removal effort.
- **No slicing.** This means:
  - Islands (regions that start in mid-air) are not detected.
  - Bridges, such as the recessed underside of a base in "Keep base" mode, are counted as support-needed area even though a slicer may bridge them.
  - Layer-height effects such as stair-stepping, and thin walls, are not modelled.
  - Vertex local-minimum counts were deliberately left out as an island proxy, because on sculpted meshes they are noise.
- **Thresholds are proxies.** Whether a 20° face actually needs support depends on printer, material, cooling, and how small the area is. Small sculpt details produce many tiny downward faces.
- **The 0.3 mm bed exclusion** treats faces near the lowest point as resting on the bed. For a tilted figure, that is a small patch around the contact point.
- **Feature axes** come from vertex PCA, so dense tessellation in one part of a feature pulls the axes toward it.

## Validation (Thorn.stl)

Comparison with the prior Python analysis, using the 20° support and 45° rough thresholds:

| tilt, azimuth | support mm² (expected / here) | rough mm² (expected / here) |
|---|---|---|
| 0, 0 | ~57 / 56.5 | ~344 / 343.4 |
| 35, 255 | ~31 / 30.5 | ~276 / 275.9 |
| 40, 135 | ~26 / 25.3 | ~251 / 250.6 |
| 25, 180 | ~63 / 62.6 | ~229 / 227.5 |

These are the values with figure faces defined as centroid z > 2.1. With z > 2.0, the support numbers are identical and the rough numbers are within 0.6 mm².

**Sword** (face centroids with x < −4, y > 2, and 3 < z < 14):
- Long axis ±(0.82, −0.37, 0.44), which matches the expected (−0.82, 0.37, −0.44) up to sign.
- Long-axis elevation: 26.1° upright, 26.5° at (35, 255), and 3.1° at (25, 180).

**Base:**
- The detected flat top is at z ≈ 2.13 mm. The up-facing top surface spans z ≈ 2.08–2.14, not exactly 2.0.
- Upright, only the rim touches the bed (about 91 mm² flat contact). The underside is recessed 0.7 mm.
- Tilted to (35, 255), the base touches only along a short arc, about 2.5 mm long.

The best orientation found under the default ranking is about tilt 44°, azimuth 128°, with 23.7 mm² support-needed area and 251.8 mm² rough overhang.

## Layout

```
src/core/      geometry, parsers, base detection, metrics, sweep, BVH, thickness,
               thin parts, segmentation, grow selection (no DOM, unit-tested)
src/worker/    sweep worker; geometry worker (thickness, parts)
src/ui/        three.js viewer, styles
src/main.ts    app wiring
tests/         Vitest tests (cube, plate, base, I/O, orientation math, parts, Thorn validation)
```
