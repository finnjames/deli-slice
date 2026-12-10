# deli-slice

A local, browser-based print-orientation analyzer for FDM-printed miniatures. Load an STL or 3MF, and it sweeps up-vectors, scores each orientation by how much surface area needs supports or will print rough, and exports the mesh already rotated for your slicer.

Everything runs in the browser tab: no uploads, no backend, no analytics. The display font (Greek-Freak by PINISIART, `src/ui/fonts/Greek-Freak.woff2`) is bundled with the app, so the page makes no font requests. So is the label font, osifont by hikikomori82 (`src/ui/fonts/osifont-lgpl3fe.ttf`, LGPL-3.0 with font exception), which loads only when you type a label.

## Run it

```sh
npm install
npm run dev      # serves the app (Vite)
npm test         # unit tests (Vitest)
npm run build    # type-check and build static files to dist/
```

To run the Thorn validation test, copy the model to `test-data/Thorn.stl`. That folder is gitignored. Without the file, the Thorn tests are skipped.

## Using it

1. Drop an STL (binary or ASCII) or a 3MF onto the page, or use **Open STL or 3MF**. For 3MF files, every mesh object in the build is loaded, with component and build-item transforms applied.
2. **Settings** are in a panel beside the 3D view, always shown. The panel pushes the view over rather than covering it, and it's centered under the title shield. On phones it follows the results instead. Every setting has an **(i)** button that explains, on hover or tap, what it changes in the sweep or ranking and why you'd change it.
   - **Base:**
     - **Cut off base** (default): base faces are excluded from every metric. The lowest point and build height come from the figure alone. **Keep base**: base faces count, and this section reports what touches the bed.
     - The detected base top. **Adjust base top** opens on its own when no flat base is found.
     - **Label:** text on the underside of the base, in [osifont](https://github.com/hikikomori82/osifont). It reads from below with the model's front (from **Model directions**) at the top, centred on the base. **Debossed** (default) or **Embossed**, with **Letter height** (capital height, 4 mm by default) and **Depth** (0.6 mm, 10 layers at 0.06 mm). It needs **Keep base**, and it shows in the 3D view: red for letters cut in, gold for letters standing out. A note warns when the text runs past the base, when the underside isn't flat under it, and that embossed text lifts the base off the bed when printed flat. The label doesn't change the sweep or the ranking.
   - **Supports:** **Support needed under (deg)**, 15° by default. Set it to your slicer's overhang threshold. Angles are measured from horizontal.
   - **Thin parts under (mm):** what Automatic treats as thin. 1.6 mm suits 28–32 mm miniatures.
   - **Ranking:** **Weights** is **Automatic** by default. It has no controls, only a one-line summary. **Manual** starts from Automatic's exact weights and shows a slider for each of its five measures, **Minimum footprint**, **Build height**, and two sliders per feature you mark. Both modes wait for part analysis, showing a loading state instead of ranking by anything else.
   - **Model directions:** which axes are the model's front and right. They change the wording of "Top tips … toward its right" under **See metrics**, and which way a base label faces.
   - **Detected thin parts** (closed by default) and **Features** hold everything that needs hands-on selection:
     - **Detected thin parts:** regions thinner than "Thin parts under", elongated ones first. Elongated parts can also offer a **tip** sub-candidate: the free end up to where the part widens, such as a blade without its hilt and hand. **Preview** highlights a candidate; **Add as feature** then offers **1**–**3**, which replaces that feature with the part, and **New**, which adds a feature from it.
     - **Features:** none to start; **+ Add feature** adds one, named “Feature 1” and so on, up to three, and the last one can be removed. Each has principal axes and extents. **Paint** on a feature shows the paint tools at the top of that feature: Brush (the default), Grow from click, and Pick segment. Box selection (face centroids) is in each feature too. Alt/Option removes faces.
     - The toolbar's **Color: segments** shows the segments that Pick segment selects.

   The toolbar over the 3D view colours the model by importance (the default) or overhangs. The vertical switch in the header flips between light (sun, up) and dark (moon, down); the choice is saved and ignores later OS changes, and flipping back to the OS's current theme follows the OS again.
3. **Results.** Click a header to sort and a row to view it. A ★ marks the best trade-offs (see Pareto front below), and by default the table shows only ★ rows; click **★ only** to show every row. It shows the top three; **See more** shows the rest. In Automatic, the table shows the columns that decide the ranking; **All columns** adds rough overhang, build height, footprint, and rough overhang on important faces. A dot after the tilt marks a 1° refinement row. Drag the divider under the 3D view to resize it (arrow keys also work; double-click resets it); the view resizes when you let go.
4. **Export** the selected orientation as STL or 3MF, or type the displayed rotation angles into the slicer. The panel under the 3D view leads with the slicer steps; the selected orientation's numbers are in a table under **See metrics**, which stays open or closed as you pick rows.

Fixed at their defaults, with no control: rough overhang under 45°, stair-stepping on upward faces under 20°, faces within 0.3 mm of the bed ignored, footprint trim 0.5 mm, thin parts under 2 mm² ignored, and segmentation at 4 thickness levels with smoothness 3.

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
| Support-needed area | Sum of the areas of downward faces with θ < support threshold (default 15°) |
| Rough-overhang area | Same, with θ < rough threshold (default 45°). This includes the support-needed faces. |
| Build height | Highest minus lowest vertex along u |
| Footprint | Area of the cross-section 0.5 mm (editable) above the lowest vertex of the **whole mesh, base included**: the flat area left on the bed if the bottom were trimmed flat by that much |
| Feature long-axis elevation | asin\|L·u\| — steeper is better for thin blades |
| Feature thickness-axis tilt | asin\|T·u\| |
| Feature support / rough area | The same area sums, restricted to the feature's faces |

**Footprint.** Each triangle that crosses the trim plane contributes one segment of the cross-section. With outward winding, orienting each segment along u × n makes outer loops counter-clockwise and holes clockwise, so summing ½ u·(p × q) over the segments gives the net area without chaining loops. Triangles are bucketed into 2 mm cells with bounding spheres, so only cells near the bottom are visited: about 0.05 ms per orientation on Thorn.stl. The metric assumes a closed mesh.

**Feature axes.** Principal axes come from PCA of the feature's unique vertices: long axis (largest variance), width axis, and thickness axis (smallest variance). Extents are measured along each axis.

**Base detection.**
- Up-facing faces (normal z > 0.98) in the lower quarter of the model (at most 10 mm) are binned by centroid height in 0.05 mm bins.
- The heaviest bin, plus neighbouring bins holding more than 5% of its area, forms the flat top.
- The base top is the highest centroid in that region, and every face with a centroid at or below it counts as base.

**Ranking.**
- The default is **Automatic**, which ranks by where the problems land, using the part-finding analysis (below). See [Automatic ranking](#automatic-ranking).
- **Manual** uses the same score with your weights. It adds build height and, per feature, steepness of its long axis (90° − elevation) and its support area, each scaled 0–1 across all rows. At the default weights it ranks exactly like Automatic.
- Changing weights re-ranks immediately and re-sweeps, refining around the new top 5. A hollow dot on each slider marks its default; dragging near it snaps to it (arrow keys never snap).
- The Pareto front is computed over support area, rough area, and each feature's long-axis elevation (higher is better).

**Lean description.** **See metrics** says which way the model's top tips when printed, in the model's own directions. You can set which axes are front and right; the defaults are front = −X and right = +Y. The top tips toward −u_horizontal. Component angles are side-view tilts, atan2(lean·dir, u_z). For example, tilt 35°, azimuth 255° reads "34° toward its right, slightly back (34° toward +Y, 10° toward +X)".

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

## Automatic ranking

Automatic mode decides automatically which surfaces matter, from geometry alone. It then ranks orientations by how much damage lands on those surfaces. It needs part analysis, so while that runs, the table is empty and the panel under the 3D view shows a loading state with progress. Automatic never falls back to another ranking.

**Importance per face.** Each face gets weight = 1 + 1.5 × thin + 1.5 × detail, giving a range of 1× to 4×.
- **thin** is 1 at or below half the thin-part threshold (0.8 mm by default). It fades to 0 at 1.25× the threshold (2 mm). Thin features chip, droop, and show support scars the most.
- **detail** ranks local curvature by surface area. Curvature here is the mean angle between neighbouring normals divided by their spacing, smoothed. Detail is 0 below the 60th percentile and rises to 1 at the 95th. That picks out sculpted detail (faces, straps, braids, hands) over smooth cloth and armour plates.
- The toolbar's **Color: importance**, the default coloring, shows the weights.

**Tracked thin parts.**
- These are the five largest elongated thin parts. For each one, the tip section is used when it exists, because its axis is cleaner.
- Each part is weighted by area × (threshold / thickness), and the weights sum to 1.
- **Thin flat** is the weighted mean of cos²(long-axis elevation): 1 means every tracked part lies flat, 0 means all are vertical. A thin part's stair-stepping grows as it approaches horizontal, which is what made the sword slice jagged.

**Stair-stepping.** The importance-weighted area of upward faces flatter than 20° from horizontal. There each layer's step is at least 1 / tan 20° ≈ 3 layer heights wide, wide enough to show as rings. Faces within 1° of flat are skipped, since they print as one clean top layer. Downward faces are left to rough overhang. The base never counts, even in Keep base mode. Layer height scales every orientation's value equally, so it doesn't change the ranking. An earlier version summed cusp height (area × |n·u|) over every face; that total barely changes with orientation, so scaling it 0–1 amplified noise, and on Thorn even a 0.25 weight laid the sword flat.

**Footprint shortfall.** max(0, 1 − footprint / minimum), with a 10 mm² minimum by default. It is 0 at or above the minimum and 1 with no flat contact. Tilted thin bases touch the bed only along an edge or at a point, and on the printer those failed to stick without extra support enforcers painted around the base.

**Score** (lower is better):

  1.0 × important-surface support + 0.5 × important-surface rough + 0.5 × important-surface stair-stepping + 1.0 × thin flat + 0 × footprint shortfall

- Important-surface support, rough, and stair-stepping are importance-weighted areas, each scaled 0–1 across all rows.
- Thin flat and the footprint shortfall are already on a 0–1 scale, so they aren't rescaled.
- Automatic always uses these defaults. To change them, pick **Manual**. Switching mode re-runs the sweep so that the 1° refinement centres on the new top 5.
- **Footprint is off by default.** The app assumes the slicer adds supports that hold a tilted print down, such as PrusaSlicer 2.9's **Automatic painting** (see Slicer rotation angles). If your slicer can't, as with OrcaSlicer, raise **Small footprint** in Manual weights, or paint enforcers near the base by hand.
- The Pareto front uses every measure with a nonzero weight. Footprint enters as the shortfall, so footprint above **Minimum footprint** doesn't count as better. It also treats near-ties as ties: in score order, a row keeps its ★ only if no row already starred is within 5% of each metric's spread of it, or better, on every metric. The top-ranked row is always starred. On Thorn this gave 15 starred rows of 773 before stair-stepping (21 of 753 now); the exact front was 555 (592 with raw footprint).

**On Thorn.stl** (numbers measured with the earlier 20° support default), at a 0.5 mm trim the footprint is 145 mm² upright, 41 mm² at 5° tilt, 20 mm² at 14°, and 6–8 mm² from 35° to 60°. The base is a thin disc, so the footprint mostly tracks tilt.
- With the footprint penalty on (weight 1, 10 mm²), Automatic ranks first about tilt 28°, azimuth 267° (28° toward its right): support 32.8 mm², footprint 10.0 mm², sword elevation 33°. The winner sits at the minimum footprint, so the minimum effectively sets the tilt: with a 20 mm² minimum it is 14°, 268° (support 45.6 mm², sword 31°).
- With the footprint weight at 0 (now the default) and before stair-stepping, Automatic ranked first tilt 35°, azimuth 271° (35° toward its right): support 29.5 mm², rough 305 mm², footprint 8.0 mm², and tracked-part elevations 36°, 51°, 48°, 33°, and 22°, with the sword first. That is within a few degrees of the orientation picked by hand in the earlier analysis (35°, 255°).
- Now, with stair-stepping (0.5), no footprint penalty, and the 15° support default, Automatic ranks first tilt 32°, azimuth 273° (32° toward its right): support 16.5 mm², footprint 8.7 mm², tracked-part elevations 36°, 51°, 51°, 36°, and 25°.
- The orientation with the least plain support (about 44°, 128°) lays the sword at 14–16° and ranks far lower. Upright ranks near the bottom.

**Limits.** Importance is a proxy. Curvature can't tell a face from a belt buckle, and a thick but prominent part (a face) counts only through its detail. If something specific matters, define it as a feature and use **Manual** instead.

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
- After rotating, the app expects you to add stability supports in the slicer. PrusaSlicer 2.9's **Paint-on supports** tool has an **Automatic painting** button. It runs PrusaSlicer's support-spots generator, a layer-by-layer torque check: extruder and bed-movement forces and the part's weight against bed adhesion over the contact area. It paints enforcers where a part could lift off the bed, tip over, or hang unsupported. OrcaSlicer's painting tool has no automatic painting, only highlighting by overhang angle, so paint enforcers near the base by hand.
- These angles are **not verified for PrusaSlicer 3.0** (alpha builds restructure the GUI code) or for other versions. There, use the exported file, which is the reliable path anyway.

## Export

**Export STL / 3MF** writes the whole mesh rotated so that u points up. It is centred on the XY origin, with its lowest point on z = 0.

With a base label, 3MF export adds it to the same object as a second volume, with PrusaSlicer's own volume metadata (`Metadata/Slic3r_PE_model.config`): a **negative volume** for a debossed label, which PrusaSlicer subtracts when slicing, or a **part** for an embossed one. Both overlap the base by 0.1 mm so the slicer never meets two coplanar faces. STL can't carry a negative volume, so **Export STL** is disabled for a debossed label; an embossed label is written into the STL alongside the model. An embossed label counts for the lowest point; a debossed one doesn't, matching PrusaSlicer, which places objects by their parts only. The format is checked against PrusaSlicer 2.9.2's 3MF reader source, not yet by opening an export in PrusaSlicer or OrcaSlicer.

In "Cut off base" mode, the base is still included in the export, tilted. Cut it off in the slicer with the cut tool, or the slicer's own placement will sit the model on the base's edge. Cutting and capping the base inside this app is not implemented.

## Limits of the metrics

- **Surface angles only.** The metrics sum the areas of triangles by angle. They do not simulate a support generator: no contact-point counts, support volume, or removal effort. The app assumes tree (organic) supports, whose contacts scale roughly with the area they hold up, so support area stands in for scarring. This is not a setting.
- **No slicing.** This means:
  - Islands (regions that start in mid-air) are not detected.
  - Bridges, such as the recessed underside of a base in "Keep base" mode, are counted as support-needed area even though a slicer may bridge them.
  - Stair-stepping is estimated from surface angle alone (see Automatic ranking). Layer height only scales it, so it isn't a setting. Thin walls are not modelled.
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

The best orientation by support needed, then rough overhang, is about tilt 44°, azimuth 128°, with 23.7 mm² support-needed area and 251.8 mm² rough overhang.

## Layout

```
src/core/      geometry, parsers, base detection, metrics, footprint, sweep, BVH, thickness,
               thin parts, segmentation, grow selection (no DOM, unit-tested)
src/worker/    sweep worker; geometry worker (thickness, parts)
src/ui/        three.js viewer, styles
src/main.ts    app wiring
tests/         Vitest tests (cube, plate, base, footprint, I/O, orientation math, parts, Thorn validation)
```
