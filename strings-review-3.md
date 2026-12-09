# UI string review, round 3: clarity rewrites

Two strings from round 2, rewritten for clarity even where that makes them longer. Row numbers in parentheses refer to [strings-review.md](strings-review.md). Neither rewrite uses an em dash or a semicolon. Names of buttons, settings, and menu items are in curly quotes, as in the rest of the app now. Line breaks in **Proposed** are separate paragraphs.

## 1 (102). Features panel, help text under the click tools

**Current:** Grow and Pick segment act on a click; dragging still orbits. Both need the thickness pass to finish. Grow from a thin face (below the "Thin parts below" value) includes thinner edges; from a thicker face it stays within the tolerance both ways.

**Proposed:**

> “Grow from click” and “Pick segment” add faces when you click the model. Dragging still rotates the view. Neither tool is available until part analysis finishes.
>
> “Pick segment” adds the whole segment you click. Choose “Color: segments” to see them.
>
> “Grow from click” spreads outward from the face you click. It stops at inward creases sharper than “Stop at concave creases over”, at “Max distance”, and at faces thicker than “Thickness tolerance” allows. If you click a face thinner than “Thin parts under”, it also takes in every thinner face, so, for example, a sword’s tapered edges are included. If you click a thicker face, it also stops at faces thinner than the tolerance allows, so a click on a torso doesn’t spread into an attached arm or blade.

## 2 (136). Results table, tooltip on the ★ column

**Current:** Pareto front: no other row is at least as good on every metric and better on one. Metrics: support, rough, and feature long-axis elevation; in Auto mode, the three auto metrics and footprint.

**Proposed:**

> ★ marks the best trade-offs. A row gets a ★ when no other orientation is at least as good on every metric and better on at least one. A row without a ★ has an alternative that is as good or better on every metric. In “Auto”, differences smaller than 5% of a metric’s range count as ties, and the top-ranked row always gets a ★.
>
> “Auto” compares support and rough overhang on important faces, thin parts lying flat, and footprint. The other modes compare support, rough overhang, and each feature’s long-axis elevation.

## 3 (125). Done differently: the ★ filter

The “Pareto front only” checkbox is now a **★ only** toggle, on by default. Its tooltip reads “Showing only ★ rows, the best trade-offs. Click to show every row.” or “Showing every row. Click to show only ★ rows, the best trade-offs.” With the filter on, the count line reads “6 of 24 ★ rows (773 in all).”

## 4 (16). Optional: the status message when you click with either tool too early

Matches the wording in row 1.

**Current:** This tool is available once part analysis finishes.

**Proposed:** This tool isn’t available until part analysis finishes.

## Applied in this round: curly quotes around control names

Help text now quotes the name of any button, setting, or menu item it mentions, so the name stands apart from the sentence. Apostrophes are curly too. Punctuation goes outside the quotes, so each quoted name matches the control exactly.

| Where | Now |
|---|---|
| Thresholds help | Angles are measured from horizontal. “Auto” ranking uses the “Thin parts under” threshold. |
| Detected thin parts help | Click “Use as” on a part to make it a feature and track its metrics in the table. |
| Brush note | “Brush” pauses orbiting. |
| Model directions | (“Possessive” setting removed: the model is always “its”) · “Front” and “Right” must be on different axes. · “Right” is mirrored: a model facing front would have its right on the other side. |
| Base, nothing detected | No flat base found. Raise “Base top” to mark one. |
| Empty feature | Empty. Add faces with a detected part’s “Use as”, a click tool, or “Box selection”. |
| “Use as” button tooltip | Replace “feature 1” |
| Auto intro | … Choose “Color: importance” to see the weights. |
| “Small footprint” tooltip | Shortfall below “Minimum footprint”: max(0, 1 − footprint / minimum). … |
| Footprint column tooltip | Flat area on the bed after trimming by “Footprint trim”, base included. Larger sticks better. |
| Shield tagline | Runs locally. Nothing is uploaded. (replaces “We are happy to slice for you”, and the separate note at the right of the header is gone) |
| Slicer instructions, new last line | Then turn on supports. In PrusaSlicer, open “Paint-on supports” and click “Automatic painting”: it adds enforcers where the print could lift off the bed or tip over. OrcaSlicer has no automatic painting, so paint enforcers near the base by hand. |
| Slicer instructions | … set coordinates to “World”. Under “Rotate”, enter **X = {x}°** and press Enter, then **Y = {y}°** and press Enter. Order matters, and Z is free. Verified against both slicers’ source. |
