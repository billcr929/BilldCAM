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
- Offsets (`src/core/offset.ts`) keep arcs as true arcs and refuse results that would fold over themselves.
- `src/core/nodes.ts` finds nodes, open ends and gaps; `src/core/nodeCommands.ts` changes shapes node by node (close, join, break, add, delete, smooth, convert). When a change swaps one curve for others, it also updates the curve ids that build steps use to name their shapes.
- `src/views/nodeEdit.ts` is the mouse side of node editing.
- Arcs always run counter-clockwise from `start` to `end`; the radius is the centre-to-start distance.
- Each curve belongs to a layer. Deleting a layer deletes its curves. Points no curve uses are removed automatically.
- `src/core/sketchQuery.ts` answers questions about the sketch (hit testing, box select, snap points, bounds) for both views.
- `src/views/tools.ts` turns the user's clicks into an `addCurves` command. Selection, the tool in use and snaps are view state, not saved.

## CAM

Stock and accepted toolpaths are part of the model (`doc.stock`, `doc.toolpaths`), set by commands in `src/core/camCommands.ts`. Everything else about cutting is worked out from the model each time, in `src/cam`, and never stored:

- `recognize.ts` reads the finished 3D model (not the steps that built it) and finds what has to be cut: stock above the model (surface), pockets, through holes and outlines. So a recess cut down into a block and one left by extruding a ring around it give the same toolpaths. Steps are only used to name what it found.
- `plan.ts` turns those features into toolpaths: accepted ones keep their settings (anything not set follows the stock's material), features with no toolpath yet come back as proposals for the user to OK.
- `pocket.ts` and `profile.ts` make the moves. Every move stays inside the area the tool may be in, so walls can't be gouged.
- `post.ts` writes G-code from a post-processor definition (`post/mach3.json`, PureCutCNC's format).
- `sim.ts` reads the written G-code back (with PureCutCNC's parser) and cuts a height grid with it. The tests compare that grid with the model, and `golden/` holds the exact G-code for known jobs: a change that alters a toolpath fails there. Update them on purpose with `UPDATE_GOLDEN=1 npx vitest run src/cam/post.test.ts`.

## Tracing pictures

`src/trace` turns a picture into sketch shapes. It is our own code (no tracing library: the usual one, Potrace, is GPL) and works on plain arrays, in a worker (`worker.ts`), so the app stays smooth and nothing leaves the computer.

1. `image.ts` gets the picture ready: light and shade out of photos, ink from paper, colours into a palette. The result is a field: how much ink is in each pixel. Many pictures from the web have been sharpened, which leaves a bright or dark fringe along every edge; when it finds that, fringe pixels count as the colour they sit on. Colours share their boundaries, so neighbours meet along one line.
2. `contour.ts` finds outlines between pixels, using soft edges to place them to a small part of a pixel. `centreline.ts` finds the middle of each stroke instead.
3. `fit.ts` turns those points into the fewest lines, arcs, circles and curves, with sharp corners put back and arcs tangent to the lines beside them. Each piece is then measured against the outline and fitted again if it strays.
4. `tidy.ts` is the "Merge closer than" setting: small patches of colour go to their neighbours, close nodes become one where the outline can stay put, and small shapes go.
5. `toSketch.ts` makes the command that adds them (`importLayers`), as one undo step.

A step that cleans up the picture first (background removal, say) goes before all this: it takes a `Picture` and gives back a `Picture`, with what it removes made clear. The settings and preview are view state (`src/ui/useTrace.ts`); the picture isn't saved in the job.

The tests draw shapes of known size and check what comes back.

## Units

The model stores every length in millimetres. Units (`in` / `mm`, default inches) only change how numbers are shown and typed (`src/core/units.ts`).

## Folders

| Folder | What it holds | Rules |
|---|---|---|
| `src/core` | Model, commands, store, file format, units | No React, no DOM, no three.js. Fully unit-tested. |
| `src/cam` | Smart CAM, toolpaths, G-code, simulator | No React, no DOM, no three.js. Fully unit-tested, with golden G-code. |
| `src/trace` | Pictures to shapes | No React, no DOM. Fully unit-tested. |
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
