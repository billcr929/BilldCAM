# BilldCAM architecture

## One model, two views

There is one model: the `BilldDocument` in `src/core/model.ts`. It is the single source of truth and is what gets saved in a `.billd` file.

- The 2D view (`src/views/SketchView2D.tsx`) and the 3D view (`src/views/ModelView3D.tsx`) only **draw** the model and **send commands**. They never keep their own copy of anything that belongs in the job.
- Every change is a `Command` (`src/core/commands.ts`). `applyCommand` is the only code that makes a new document. It is pure: the same document and command always give the same result, and the old document is never changed.
- `DocumentStore` (`src/core/store.ts`) runs commands, keeps undo/redo history, and tells the views to redraw. It deep-freezes every document it hands out, so a view that tries to edit the model directly fails at once instead of causing a hidden bug.
- Because the views only send commands, picking things in 3D can be added later without touching the 2D view.

What is *not* in the model: camera position, zoom, which view is showing, which panels are open. That is view state and lives in the views or `src/ui/App.tsx`.

## The sketch

Everything drawn lives in `doc.sketch` (`src/core/model.ts`): a table of **points** and a table of **curves** (line, arc, circle) that refer to points by id. Curves that meet share one point, so a rectangle is 4 points and 4 lines. This is what lets later stages find closed areas, drag a corner, and hand the sketch to the constraint solver.

- Curves are line, arc, circle and cubic Bézier (whose two handles are sketch points too).
- Areas (`src/core/regions.ts`) are worked out from the sketch whenever it changes and are never saved: closed loops, with the loops directly inside them as holes.
- Crossing lines (`src/core/areas.ts`): `findAreas` gives the areas you see when lines cross without sharing a point. The sketch is not cut up; each area's key names the pieces round it by the crossings they run between, so a build step keeps its area while lines move or more are drawn, and turns red when the area is gone. `src/core/intersect.ts` finds the crossings.
- Trim (`src/core/trim.ts`) removes the piece of a curve between its nearest crossings. What stays keeps the curve's id, and cut ends join curve ends already there. The 2D view shows that piece (`trimPreview`) before the click. Areas and Trim work on the finished sketch: a corner that loses a side to a trim turns into plain lines and arcs, and a dimension the rest no longer meets is dropped, so nothing that stays moves. In an area's key a finished corner goes unnamed unless a line crosses it.
- An area between crossing lines stands for itself on screen, not for the whole lines round it: picking one never picks, moves or deletes those lines. `src/core/areaOffset.ts` offsets its own outline.
- Offsets (`src/core/offset.ts`) keep arcs as true arcs and refuse results that would fold over themselves.
- Arcs always run counter-clockwise from `start` to `end`; the radius is the centre-to-start distance.
- Each curve belongs to a layer. Deleting a layer deletes its curves. Points no curve uses are removed automatically.
- `src/core/sketchQuery.ts` answers questions about the sketch (hit testing, box select, snap points, bounds) for both views.
- `src/views/tools.ts` turns the user's clicks into an `addCurves` command. Selection, the tool in use and snaps are view state, not saved.

## Dimensions, constraints and fillets

`doc.constraints` holds geometric constraints (horizontal, tangent, equal …) and dimensions. A dimension with a number drives the sketch; one with `null` is a reference dimension that only shows the size. They refer to points and curves by id, or to the origin and the axes.

- `applyCommand` ends every command with `settle()` (`src/core/settle.ts`), which moves the sketch back in line with its constraints or refuses the command. So a new command that edits the sketch doesn't have to know about constraints. Constraints whose geometry is gone are dropped there too.
- Only geometry tied to a constraint is solved. A sketch without constraints goes through untouched.
- `constraints.ts` turns each constraint into equations. `nearest.ts` finds the arrangement closest to where things are (what makes a drag feel right), then planegcs, FreeCAD's solver, makes it exact (`solver.ts`, the only file that touches it). Every answer is checked against our own equations before it is used.
- `freedom.ts` works out which curves are fully defined and whether a new constraint adds anything. One that doesn't is refused, or added as a reference dimension.
- Finished corners (`doc.fillets`) never change the sketch: it keeps its sharp corners, so dimensions measure to those and a radius can be changed or removed at any time. `finishedSketch()` in `fillets.ts` gives the outline with the corners applied. **Use it for anything that is drawn, built or cut**; use `doc.sketch` for editing. A loop's key ignores fillets, so rounding a corner doesn't lose what was built on the shape.
- Dog bones and T-bones are the same thing with another shape: the space a bit of that size sweeps as it goes into the corner. They hold the bit's radius; the screen shows its diameter.
- `infer.ts` adds what a shape was drawn with (level lines, square corners, smooth joins) the first time it gets a dimension or constraint from the screen, so typing a rectangle's width doesn't skew it. Shapes nobody dimensions stay free.
- On screen: `useSketchTools.ts` holds the picks of the Dimension, Constrain and Fillet tools and sends the commands. While one is open it takes the 2D view's clicks through the `picker` prop. `dimensionPlace.ts` decides which dimension the picks mean, `dimensionLayout.ts` where its lines go, and `SketchMarks.tsx` draws them over the canvas.

## CAM

Stock and accepted toolpaths are part of the model (`doc.stock`, `doc.toolpaths`), set by commands in `src/core/camCommands.ts`. Everything else about cutting is worked out from the model each time, in `src/cam`, and never stored:

- `recognize.ts` reads the finished 3D model (not the steps that built it) and finds what has to be cut: stock above the model (surface), pockets, through holes and outlines. So a recess cut down into a block and one left by extruding a ring around it give the same toolpaths. Steps are only used to name what it found.
- `plan.ts` turns those features into toolpaths: accepted ones keep their settings (anything not set follows the stock's material), features with no toolpath yet come back as proposals for the user to OK.
- `pocket.ts` and `profile.ts` make the moves. Every move stays inside the area the tool may be in, so walls can't be gouged.
- `post.ts` writes G-code from a post-processor definition (`post/mach3.json`, PureCutCNC's format).
- `sim.ts` reads the written G-code back (with PureCutCNC's parser) and cuts a height grid with it. The tests compare that grid with the model, and `golden/` holds the exact G-code for known jobs: a change that alters a toolpath fails there. Update them on purpose with `UPDATE_GOLDEN=1 npx vitest run src/cam/post.test.ts`.

## Units

The model stores every length in millimetres. Units (`in` / `mm`, default inches) only change how numbers are shown and typed (`src/core/units.ts`).

## Folders

| Folder | What it holds | Rules |
|---|---|---|
| `src/core` | Model, commands, store, file format, units | No React, no DOM, no three.js. Fully unit-tested. |
| `src/cam` | Smart CAM, toolpaths, G-code, simulator | No React, no DOM, no three.js. Fully unit-tested, with golden G-code. |
| `src/views` | 2D and 3D views and their camera maths | Read the model, send commands. |
| `src/ui` | Panels, menus, toolbar, theme | Read the model, send commands. |
| `src/cam/purecut` | G-code parser copied from PureCutCNC (see NOTICE) | Checked by `tsconfig.import.json` with the original code's settings. |
| `src/import` | SVG and DXF readers (copied from PureCutCNC, see NOTICE) and `toSketch.ts`, which turns their shapes into sketch curves | Checked by `tsconfig.import.json` with the original code's settings. Doesn't import from the rest of the app. |
| `e2e` | Browser smoke tests of the whole app | |
| `src-tauri` | The native Windows window and installer | Kept thin; logic stays in TypeScript. |

## Quality rules

- Every change comes as a small pull request that runs the unit tests, the browser smoke tests and the Windows installer build.
- New behaviour in `src/core` comes with unit tests. Anything that makes toolpaths is checked by golden G-code and by simulating the G-code against the model.
- UI is light theme, terse labels, no tips text (see the approved screens).
