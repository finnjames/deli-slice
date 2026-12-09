# UI string review, round 2: em dashes and semicolons

**Status:** rows 2, 4, and 5 are applied, row 2 without its last sentence. Rows 6 and 7 are applied with an en dash (–) instead of a blank. Rows 1 and 3 are redrafted in [strings-review-3.md](strings-review-3.md).

These are the strings left out of round 1 because the current text or its proposed rewrite uses an em dash or a semicolon. None of the proposals below uses either. Row numbers in parentheses refer to [strings-review.md](strings-review.md). Values in braces are filled in at run time.

| # | Where | Current | Proposed |
|---|---|---|---|
| 1 (102) | Features panel, help text under the click tools | Grow and Pick segment act on a click; dragging still orbits. Both need the thickness pass to finish. Grow from a thin face (below the "Thin parts below" value) includes thinner edges; from a thicker face it stays within the tolerance both ways. | Grow and Pick segment act on a click, and dragging orbits. Both are available once part analysis finishes. From a thin face, Grow includes thinner edges. From a thicker face, it stays within the tolerance. |
| 2 (123) | Selected orientation, slicer instructions | **PrusaSlicer 2.9 / OrcaSlicer 2.5:** import the original file, select the object, set coordinates to **World**, type Rotate **X = {x}°** and press Enter, then Rotate **Y = {y}°** and press Enter (order matters; rotation about Z is free). Both slicers apply each typed value as a relative right-handed rotation about the world axis (verified in source: PrusaSlicer version_2.9.7, OrcaSlicer v2.5.3). Not verified for PrusaSlicer 3.0 alphas or other versions — use the exported file there. | **PrusaSlicer 2.9 / OrcaSlicer 2.5:** import the original file and set coordinates to **World**. Enter Rotate **X = {x}°**, then Rotate **Y = {y}°**, pressing Enter after each. Order matters, and Z is free. Verified against both slicers' source. For other versions, including PrusaSlicer 3.0, use the exported file. |
| 3 (136) | Results table, tooltip on the ★ column | Pareto front: no other row is at least as good on every metric and better on one. Metrics: support, rough, and feature long-axis elevation; in Auto mode, the three auto metrics and footprint. | Pareto front: no other row is at least as good on every metric and better on one. Auto uses its three metrics plus footprint. The other modes use support, rough, and feature long axes. |
| 4 (116) | Selected orientation, first line | Tilt {t}°, azimuth {a}° — top tips {lean} ({axes}) | Tilt {t}°, azimuth {a}° · top tips {lean} ({axes}) |
| 5 (145) | Comparison, column titles | A: tilt {t}°, az {a}° — {lean} | A: tilt {t}°, az {a}° · {lean} |
| 6 (new) | Any missing number, in the table, panels, and comparison | — | Leave the cell blank |
| 7 (new) | Base panel, before a model loads | — | Leave it blank (it fills in on load) |

Rows 4 and 5 use the middle dot (·) that the file info and feature lines already use as a separator.
