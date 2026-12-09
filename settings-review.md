# Settings and controls review

Every setting and control the user can change, rated by how much it needs to be visible. Automatic outputs (status lines, legends, detected values) are left out except where a control depends on them.

**Status:** all applied. A/B compare is removed entirely rather than tucked away. One correction: changing a weight did not re-sweep, so the sliders now re-sweep on release, replacing “Refine around the top 5”.

**Ratings**

- **Keep visible:** most users need it on most models.
- **Tuck away:** useful sometimes. Move it behind a collapsed section, or show it only when needed.
- **Remove:** redundant, superseded by Auto, or a debugging aid. Drop the control and keep the default.

## Summary

| Rating | Controls |
|---|---|
| Keep visible | Cut off / Keep base · Support needed under · Original orientation · View from below · Reset camera · Color · Divider · ★ only · See more · Export STL / 3MF · See metrics · Theme switch |
| Tuck away | Base top (show when detection fails) · Thin parts under · Ranking mode · Auto weight sliders · Minimum footprint · Model directions · Compare A / B · Advanced: manual features |
| Remove | Refine around the top 5 · Rough overhang under · Ignore faces near the bed · Footprint trim · Ignore parts under · Segmentation settings · Color: thickness and Color: segments (keep as Advanced at most) |

If the side panel loses everything rated Tuck away or Remove, what's left is the base choice and the support angle. The side panel could then collapse into a narrow strip or a single "Settings" drawer, giving the 3D view and the table the full width.

## Base

| Control | Rating | Why |
|---|---|---|
| Cut off base / Keep base | Keep visible | It changes what every metric counts and what touches the bed. Users with based minis and users who clip bases need different answers. |
| Base top (mm), slider, and “Reset to detected” | Tuck away | Detection found Thorn's base correctly, and most bases are flat discs. Show the controls when no base is found, or behind an “Adjust” link next to the detected line. |

## Thresholds

| Control | Rating | Why |
|---|---|---|
| Support needed under (°) | Keep visible | It should match the overhang threshold in the user's slicer, which varies by person and profile. Every support number depends on it. Label it as matching the slicer setting. |
| Rough overhang under (°) | Remove | It only splits unsupported faces into “rough” and “fine”. Auto weights rough overhang at half of support, so the exact value barely moves the ranking. Keep 45°. |
| Ignore faces near the bed (mm) | Remove | It skips faces within 0.3 mm of the bed, a detail of how the metrics are computed. No user has a reason to change it. |
| Footprint trim (mm) | Remove | It only feeds the footprint metric. If footprint is replaced by a model of PrusaSlicer's stability check, it goes away anyway. |
| Thin parts under (mm) | Tuck away | Auto's importance depends on it, and the right value scales with the model: 1.6 mm suits 32 mm minis, not 75 mm busts. The default is fine for most minis. |

## Ranking

| Control | Rating | Why |
|---|---|---|
| Ranking mode | Tuck away | Auto is the default and the reason for the app. “Least support, then least rough overhang” is a useful plain-English check. “Manually weighted” only matters with manual features, so it belongs with them in Advanced. |
| Auto weight sliders (4) | Tuck away | The defaults are tuned on Thorn. Most users won't know what to move. Keep them for people who disagree with a ranking. |
| Minimum footprint (mm²) | Tuck away | Same as the sliders. It goes away if footprint is replaced by the stability model. |
| Tracked thin parts list (links) | Tuck away | Output, not a setting, but the links that highlight each part are a good way to understand Auto. Keep it next to the sliders. |
| Refine around the top 5 | Remove | Changing any weight already re-sweeps and refines around the new top 5 automatically. The button repeats that. |

## Model directions

| Control | Rating | Why |
|---|---|---|
| Front / Right | Tuck away | They only change the words in “top tips 28° toward its right”. The axis version, “28° toward +Y”, is always shown too. Worth setting once if the words read wrong, but not worth panel space. |

## Advanced: manual features

| Control | Rating | Why |
|---|---|---|
| The whole section | Tuck away (already collapsed) | Auto supersedes manual features for most models. Keep it for models where Auto misses what matters. If Auto proves reliable, remove the section. |
| Ignore parts under (mm²) | Remove | It only filters a list of detected parts. 2 mm² is fine. |
| Segmentation settings (levels, smoothness, Re-segment) | Remove | They tune a coloring that only “Pick segment” uses. A debugging aid. |
| Click tools and their options (Grow, Pick segment, Brush, crease angle, tolerance, distance, radius) | Tuck away | Needed only to define a feature by hand. They live in Advanced already. |
| Box selection, feature names, Clear | Tuck away | Same as the click tools. |

## 3D view

| Control | Rating | Why |
|---|---|---|
| Original orientation | Keep visible | It's the quickest way to see what the rotation does. |
| View from below | Keep visible | Supports go underneath, so this is where the user checks them. |
| Show features | Keep visible (it only appears when features exist) | Already conditional. |
| Color: importance and Color: overhangs | Keep visible | Importance explains Auto. Overhangs shows where support goes. |
| Color: thickness and Color: segments | Remove, or move to Advanced | They show the inputs to part analysis. Useful for debugging, not for choosing an orientation. |
| Reset camera | Keep visible | It's small and gets used. |
| Divider | Keep visible | |

## Results table

| Control | Rating | Why |
|---|---|---|
| ★ only | Keep visible | It now cuts 773 rows to about 15. |
| See more / See fewer | Keep visible | |
| Compare A / B, and the A / B columns | Tuck away | With about 15 starred rows, comparing two is useful but occasional. The two radio columns take space in every row. Option: a “Compare” mode that shows the radio columns only when it's on. |
| Sorting by column | Keep visible | It costs no space. |
| Columns | Tuck away, in part | The table shows 13 columns in Auto. By default, # · ★ · Tilt · Az · Top tips · Support · Imp. support · Thin flat · Score would cover choosing a row. The rest could appear with “See metrics” or a column picker. |

## Selected orientation and header

| Control | Rating | Why |
|---|---|---|
| Export STL / Export 3MF | Keep visible | The exported file is the reliable path for any slicer version. |
| See metrics | Keep visible | It's the toggle itself. |
| Open STL or 3MF | Keep visible | |
| Theme switch | Keep visible | It's small, in the header. |
