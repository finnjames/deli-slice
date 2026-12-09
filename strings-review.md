# UI string review

Every user-facing string in the app, with a proposed rewrite where it would help. Criteria: declarative, concise, and clear. **Keep** means no change proposed. Values in braces are filled in at run time.

Two changes run through many rows:

- **One name for the background work.** The app says both "thickness pass" and "part analysis" for the same thing. The proposals use "part analysis" everywhere.
- **"under" instead of "below" for thresholds.** "Support needed below (°)" can be read as a position. "under" reads as "less than".

**Status:** every proposal here is applied except rows 102, 123, and 136, which use semicolons or em dashes. Those, and two kept strings with em dashes, are in [strings-review-2.md](strings-review-2.md).

## Header

| # | Current | Proposed |
|---|---|---|
| 1 | Deli Slice | Keep |
| 2 | We are happy to slice for you | Keep |
| 3 | Open STL / 3MF | Open STL or 3MF |
| 4 | or drop a file anywhere | Keep |
| 5 | {file} · {n} triangles · {x}×{y}×{z} mm | Keep |
| 6 | Everything runs locally in this tab | Runs locally. Nothing is uploaded. |
| 7 | Switch label: Dark mode | Keep |
| 8 | Switch tooltip: Dark, following the system. Click for light. | Keep |
| 9 | Switch tooltip: Light, saved. Click for dark. | Light, your choice. Click for dark. |

## Status line

| # | Current | Proposed |
|---|---|---|
| 10 | Reading {file}… | Keep |
| 11 | Sweeping orientations… | Keep |
| 12 | {n} orientations in {t} s ({faces} faces). | Swept {n} orientations in {t} s. (The face count is already in the file info.) |
| 13 | Sweep failed: {error} | Keep |
| 14 | Worker error: {error} | Sweep worker crashed: {error} |
| 15 | Could not load {file}: {error} | Keep |
| 16 | Wait for the thickness pass to finish before using this tool. | This tool is available once part analysis finishes. |

## Base

| # | Current | Proposed |
|---|---|---|
| 17 | Base | Keep |
| 18 | Base will be cut off | Cut off base |
| 19 | Keep base | Keep |
| 20 | Detected flat base top at z = {z} mm ({a} mm² flat area). | Base top detected at z = {z} mm ({a} mm² flat). |
| 21 | No flat base detected; nothing is treated as base unless you raise the slider. | No flat base found. Raise the slider to mark one. |
| 22 | Base top (mm) | Keep |
| 23 | Reset to detected | Keep |
| 24 | Base on the bed: … / Figure (base removed) on the bed: … | Bed contact: … / Bed contact (figure only): … |
| 25 | flat contact, {a} mm² (span {s} mm) | {a} mm² flat, {s} mm across |
| 26 | touches only along an edge/arc about {s} mm long — no flat contact | a {s} mm edge, no flat area |
| 27 | touches at a point — no flat contact | a single point, no flat area |
| 28 | no contact | none |

## Thresholds

| # | Current | Proposed |
|---|---|---|
| 29 | Thresholds | Keep |
| 30 | Support needed below (°) | Support needed under (°) |
| 31 | Rough overhang below (°) | Rough overhang under (°) |
| 32 | Ignore faces within (mm) of bed | Ignore faces near the bed (mm) |
| 33 | Footprint trim (mm) | Keep |
| 34 | Tooltip: Footprint = the flat area left on the bed if this much is trimmed off the bottom of the whole mesh, base included | Footprint is the flat area left on the bed after trimming this much off the bottom, base included. |
| 35 | Thin parts below (mm) | Thin parts under (mm) |
| 36 | Angles are each downward face's slope from horizontal. The thin-part threshold drives Auto ranking. | Angles are measured from horizontal. Auto ranking uses the thin-part threshold. |

## Ranking

| # | Current | Proposed |
|---|---|---|
| 37 | Ranking | Keep |
| 38 | Auto: protect detail and thin parts | Keep |
| 39 | Least support, then least rough overhang | Applied |
| 40 | Manually weighted | Applied |
| 41 | Ranks by support and rough overhang on **important** surfaces (thin and finely detailed faces count up to 4×), by how flat the detected thin parts lie, and by whether the model keeps enough flat area on the bed. Use "Color: importance" to see the weights. | Penalizes support and rough overhang on thin and detailed faces (weighted up to 4×), thin parts lying flat, and a small footprint. Color by importance to see the weights. |
| 42 | Waiting for the thickness pass; rows are ranked by support area until it finishes. | Ranked by support area until part analysis finishes. |
| 43 | Supports on important faces | Support on important faces |
| 44 | Rough overhang on important faces | Keep |
| 45 | Thin parts lying flat | Keep |
| 46 | Small footprint | Keep |
| 47 | Tooltip: Importance-weighted support-needed area, scaled 0–1 across rows | Keep |
| 48 | Tooltip: Importance-weighted rough-overhang area, scaled 0–1 across rows | Keep |
| 49 | Tooltip: Weighted mean of cos²(elevation) over the tracked thin parts: 0 = all vertical, 1 = all flat | Keep |
| 50 | Tooltip: Shortfall below the minimum footprint: max(0, 1 − footprint / minimum). 0 at or above the minimum, 1 with no flat contact. | Keep |
| 51 | Minimum footprint (mm²) | Keep |
| 52 | Tooltip: Orientations whose footprint is at least this large get no penalty. Re-runs the sweep. | No penalty at or above this area. Changing it re-runs the sweep. |
| 53 | Tracked thin parts: #1 {len} mm ({w}%), … | Keep |
| 54 | Re-run sweep (refine around current top 5) | Refine around the top 5 |
| 55 | Manual: Support-needed area | Support area |
| 56 | Manual: Rough-overhang area | Rough overhang area |
| 57 | Manual: Build height | Keep |
| 58 | Manual: {feature}: steep long axis | Keep |
| 59 | Manual: {feature}: support area | Keep |
| 60 | Each metric is scaled 0–1 across all rows, then weighted and summed; lower is better. | Each metric is scaled 0–1 across rows, weighted, and summed. Lower is better. |

## Part analysis status

| # | Current | Proposed |
|---|---|---|
| 61 | Part analysis starts when a model loads. | Part analysis runs after a model loads. |
| 62 | Part analysis: measuring thickness ({n} workers)… | Keep |
| 63 | Part analysis: measuring thickness… {p}% | Keep |
| 64 | Part analysis: finding parts… | Keep |
| 65 | Part analysis done in {t} s: {n} elongated thin parts, {m} segments. | Keep |
| 66 | Part analysis failed: {error} | Keep |
| 67 | Part finding failed: {error} | Part analysis failed: {error} |
| 68 | Part analysis: segmenting… | Keep |
| 69 | Part analysis: {m} segments. | Re-segmented into {m} segments. |

## Model directions

| # | Current | Proposed |
|---|---|---|
| 70 | Model directions | Keep |
| 71 | Front / Right | Keep |
| 72 | Possessive | Removed: the model is always “its” |
| 73 | Front and right must be on different axes. | Keep |
| 74 | Right is mirrored relative to front (a figure facing front would have its right on the other side). | Right is mirrored: a model facing front would have its right on the other side. |

## Advanced: manual features

| # | Current | Proposed |
|---|---|---|
| 75 | Advanced: manual features | Keep |
| 76 | Detected thin parts | Keep |
| 77 | Turn a detected part into a feature to track its metrics in the table. | Keep |
| 78 | Ignore parts under (mm²) | Keep |
| 79 | No thin parts at this threshold. | Keep |
| 80 | elongated (badge) | Keep |
| 81 | Part {n} · {l} × {w} mm · {t} mm thick · {a} mm² | Keep |
| 82 | Part {n} tip / Region {n} | Keep |
| 83 | {n} other thin region(s) | Keep |
| 84 | Preview / Use as / 1 2 3 | Keep |
| 85 | Tooltip: Replace {feature} | Keep |
| 86 | Segmentation settings | Keep |
| 87 | Thickness levels / Smoothness / Re-segment | Keep |
| 88 | Features | Keep |
| 89 | Tooltip: Active for brush | The brush paints this feature |
| 90 | {n} faces / Clear | Keep |
| 91 | Long / Width / Thickness {vector} · {len} mm | Keep |
| 92 | Not defined. Use a detected part, a click tool, or box selection. | Empty. Add faces from a detected part, a click tool, or a box selection. |
| 93 | Box selection (face centroids) | Keep |
| 94 | min / max / x / y / z / replace / add / remove / Apply | Keep |
| 95 | Click tool (Alt/Option-click removes): | Click tool (Alt/Option-click to remove) |
| 96 | Orbit only / Grow from click / Pick segment / Brush | Keep |
| 97 | Stop at inner creases over (°) | Stop at concave creases over (°) |
| 98 | Thickness tolerance vs. seed (%) | Thickness tolerance from clicked face (%) |
| 99 | Max distance (mm, blank = none) | Max distance (mm, blank for none) |
| 100 | Brush radius (mm) | Keep |
| 101 | Orbit is paused while the brush is active. | The brush pauses orbiting. |
| 102 | Grow and Pick segment act on a click; dragging still orbits. Both need the thickness pass to finish. Grow from a thin face (below the "Thin parts below" value) includes thinner edges; from a thicker face it stays within the tolerance both ways. | Grow and Pick segment act on a click; drag to orbit. Both are available once part analysis finishes. Grow from a thin face includes thinner edges; from a thicker face, it stays within the tolerance. |
| 103 | feature 1 / feature 2 / feature 3 (default names) | Keep |

## 3D view

| # | Current | Proposed |
|---|---|---|
| 104 | Unrotated | Original orientation |
| 105 | Below view | View from below |
| 106 | Show features | Keep |
| 107 | Color: overhangs / thickness / segments / importance | Keep |
| 108 | Reset camera | Keep |
| 109 | Legend: support needed / rough overhang / fine | Needs support / Rough overhang / Fine |
| 110 | Legend: thin 0 mm … 4+ mm thick | Keep |
| 111 | Legend: importance 1× … 4× (thin or finely detailed) | Keep |
| 112 | Legend: One color per segment (thickness-based) | Keep |
| 113 | Legend: Segments appear after the thickness pass. | Segments appear after part analysis. |
| 114 | Divider label: Resize the 3D view | Keep |

## Selected orientation

| # | Current | Proposed |
|---|---|---|
| 115 | Load a model to analyze. | Keep |
| 116 | Tilt {t}°, azimuth {a}° — top tips {lean} ({axes}) | Keep |
| 117 | Support needed {x} mm² / Rough overhang {x} mm² / Build height {x} mm | Keep |
| 118 | Footprint {x} mm² at {t} mm trim | Keep |
| 119 | up vector ({x}, {y}, {z}) | Keep |
| 120 | Important-surface support {x} rough {x} thin parts lying flat {x} (long-axis elevation {a}°, …) | Important faces: support {x}, rough {x} · Thin parts lying flat {x} (long axes at {a}°, …) |
| 121 | {feature}: support {x} · rough {x} mm² · long axis {a}° · thickness axis {a}° | Keep |
| 122 | Export STL / Export 3MF | Keep |
| 123 | **PrusaSlicer 2.9 / OrcaSlicer 2.5:** import the original file, select the object, set coordinates to **World**, type Rotate **X = {x}°** and press Enter, then Rotate **Y = {y}°** and press Enter (order matters; rotation about Z is free). Both slicers apply each typed value as a relative right-handed rotation about the world axis (verified in source: PrusaSlicer version_2.9.7, OrcaSlicer v2.5.3). Not verified for PrusaSlicer 3.0 alphas or other versions — use the exported file there. | **PrusaSlicer 2.9 / OrcaSlicer 2.5:** import the original file and set coordinates to **World**. Enter Rotate **X = {x}°**, then Rotate **Y = {y}°**, pressing Enter after each. Order matters; Z is free. Verified against both slicers' source. For other versions, including PrusaSlicer 3.0, use the exported file. |
| 124 | Lean words: upright / {n}° toward its right / slightly back | Keep |

## Results table

| # | Current | Proposed |
|---|---|---|
| 125 | Pareto front only | Keep |
| 126 | Compare A / B | Keep |
| 127 | {n} of {m} rows · a dot after the tilt marks a 1° refinement row | {n} of {m} rows. A dot after the tilt marks a 1° refinement. |
| 128 | Header: # | Keep |
| 129 | Header: P | ★ (matches the marker in the column) |
| 130 | Header: Tilt° / Az° | Keep |
| 131 | Header: Lean (top tips…) | Top tips |
| 132 | Header: Support mm² / Rough mm² / Height mm / Footprint mm² | Keep |
| 133 | Header: Imp. sup | Imp. support |
| 134 | Header: Imp. rough / Thin flat / Score / A / B | Keep |
| 135 | Header: {feature} sup / rough / long∠ / thick∠ | Keep |
| 136 | Tooltip (P): Pareto front: no other row is at least as good on every metric and better on one. Metrics: support, rough, and feature long-axis elevation; in Auto mode, the three auto metrics and footprint. | Pareto front: no other row is at least as good on every metric and better on one. Auto uses its three metrics plus footprint; the other modes use support, rough, and feature long axes. |
| 137 | Tooltip (Footprint): Flat area left on the bed if the bottom of the whole mesh (base included) is trimmed by the footprint trim. Larger sticks better. | Flat area on the bed after the footprint trim, base included. Larger sticks better. |
| 138 | Tooltip (long∠): Long-axis elevation from horizontal, asin\|L·u\|. Steeper is better for thin blades. | Keep |
| 139 | Tooltip (thick∠): Thickness-axis tilt, asin\|T·u\| | Keep |
| 140 | Tooltip (Imp. sup): Importance-weighted support-needed area (mm² × weight) | Keep |
| 141 | Tooltip (Imp. rough): Importance-weighted rough-overhang area | Keep |
| 142 | Tooltip (Thin flat): How flat the tracked thin parts lie: weighted mean of cos²(long-axis elevation). 0 = vertical, 1 = flat. | Keep |
| 143 | See more / See fewer | Applied |

## Comparison and drop overlay

| # | Current | Proposed |
|---|---|---|
| 144 | Comparison / Close | Keep |
| 145 | A: tilt {t}°, az {a}° — {lean} | Keep |
| 146 | Metric / A / B / B − A | Keep |
| 147 | Support needed (mm²) / Rough overhang (mm²) / Build height (mm) / Footprint (mm²) | Keep |
| 148 | Important-surface support / Important-surface rough / Thin parts lying flat (0–1) | Support on important faces / Rough overhang on important faces / Keep |
| 149 | {feature} support / rough / long-axis elevation / thickness-axis tilt | Keep |
| 150 | Drop STL or 3MF | Keep |
