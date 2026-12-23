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
- Arcs always run counter-clockwise from `start` to `end`; the radius is the centre-to-start distance.
- Each curve belongs to a layer. Deleting a layer deletes its curves. Points no curve uses are removed automatically.
- `src/core/sketchQuery.ts` answers questions about the sketch (hit testing, box select, snap points, bounds) for both views.
- `src/views/tools.ts` turns the user's clicks into an `addCurves` command. Selection, the tool in use and snaps are view state, not saved.

## CAM

Stock and accepted toolpaths are part of the model (`doc.stock`, `doc.toolpaths`), set by commands in `src/core/camCommands.ts`. Everything else about cutting is worked out from the model each time, in `src/cam`, and never stored:

- `recognize.ts` reads the finished 3D model (not the steps that built it) and finds what has to be cut: stock above the model (surface), pockets, through holes and outlines. So a recess cut down into a block and one left by extruding a ring around it give the same toolpaths. Steps are only used to name what it found.
- `plan.ts` turns those features into toolpaths: accepted ones keep their settings (anything not set follows the stock's material), features with no toolpath yet come back as proposals for the user to OK.
- Nothing has to be built in 3D: a toolpath with `shapes` cuts closed shapes of the sketch, with its own depths, in stock of a typed thickness. Both routes use the same code from there on, and `vectors.test.ts` checks they write the same G-code.
- `pocket.ts` and `profile.ts` make the moves. Every move stays inside the area the tool may be in, so walls can't be gouged.
- `ramp.ts` gets the bit down into the material: a slope along the path about to be cut, a helix where the path is tiny, a straight plunge only where neither fits (or when the user turns ramping off). A move of kind `ramp` is slowed so it never sinks faster than the plunge rate.
- `arcs.ts` turns runs of short straight moves back into arcs for the writer. Generators only ever make straight moves; nothing else needs to know about arcs.
- `bitLibrary.ts` is the user's bit library: one list of bits, each with one set of starting values, and the user's own cutting numbers per material, kept on the computer by `src/ui/library.ts`. The job holds its own copy of the bits (`doc.stock.material`), so old jobs cut the same after the library changes. `jobMaterial` decides what a library edit does to the open job: only what was edited, and never removing a bit a toolpath uses.
- `src/core/bits.ts` says what each bit type is: its sizes, whether they make sense, its outline, and what can cut with it. Pockets and profiles take end mills only; every other type is refused with a message, both in `plan.ts` and again in `export.ts`, and never cut as if it were flat. A toolpath that learns to cut with another type changes that rule there.
- `bitFiles.ts` reads and writes bit library files: BilldCAM's own `.billdbits` (JSON, all types and numbers) and Fusion tool libraries (`.json`, or zipped `.tools`), import only. Bits that can't be read exactly are listed with the reason.
- `post.ts` writes G-code from a post-processor definition (`post/mach3.json`, PureCutCNC's format).
- `sim.ts` reads the written G-code back (with PureCutCNC's parser) and cuts a height grid with it. The tests compare that grid with the model, and `golden/` holds the exact G-code for known jobs: a change that alters a toolpath fails there. Update them on purpose with `UPDATE_GOLDEN=1 npx vitest run src/cam/post.test.ts`.

### 3D carving

`doc.reliefs` holds imported 3D models: their triangles (as packed text, so the job file needs nothing else), size, turn and place. Commands for them are in `src/core/reliefCommands.ts`. The cutting is in `src/cam/relief`, apart from the 2D toolpaths:

- `stl.ts` reads STL files, broken ones too: it joins corners, closes cracks and holes, drops bad triangles and simplifies very large scans. It doesn't care which way faces are wound. STL has no units, so the import window guesses and asks.
- `cutter.ts` and `drop.ts` answer one question exactly: how low can this bit go here before it touches the model? No grid is involved, so finishing can't gouge by rounding.
- `finish.ts` follows that surface in lines with a ball nose or tapered ball nose. `rough.ts` clears layers with an end mill, using a grid of heights that always errs toward leaving wood, and reuses `pocket.ts` for each layer.
- `heights.ts` also keeps track of the wood left. Where a finishing line would bite deeper than the pass depth, lighter passes go first.
- `reach.ts` works out how much cutting length and stick-out a toolpath needs. A bit needs all four of its sizes (cutting length, shank, stick-out, collet nut) to carve in 3D, and a toolpath whose shank or nut would touch wood is refused.
- `job.ts` runs all the 3D toolpaths in cutting order. It is slow for big models, so the app runs it in a web worker (`worker.ts`, `runner.ts`), and results are kept until something they depend on changes. While one is pending, no G-code can be saved.

A 2D toolpath doesn't know about 3D models: it can cut into one.

### The safety check

`src/safety` checks the G-code a second way. It has its own reading of Mach3 G-code (`interpreter.ts`) and its own block of wood (`checker.ts`), and shares no code with `src/cam`'s toolpaths, writer or simulator, so a mistake in those can't hide itself. `jobs.ts` makes up random jobs from a seed, sends them through the app with the same commands the screen uses, and works out from the shapes themselves what the finished wood should be. `verify.ts` compares the two. It reports rapids into wood, moves made before Z is known, bites over the pass depth, cuts below the stock, plunges that are too fast, wrong feeds, speeds or bits, cuts into the part, wood left standing, and lost tabs.

`carvings.ts` does the same for 3D carving: made-up models written as STL files, some damaged, brought in and carved. It works out the finished surface from the triangles with its own maths, and `checker.ts` also watches the shank and collet nut. For a long run: `CARVE_JOBS=200 SAFETY_SEED=5000 npx vitest run src/safety/carving`.

A normal test run does a couple of dozen jobs. For a long one: `SAFETY_JOBS=2000 SAFETY_SEED=5000 npx vitest run src/safety`. A failure names its seed; `makeJob(seed)` builds the same job again.

What it can't see: slivers thinner than its grid (0.25 mm or more), including tall splinters one grid cell wide that a bit clips on its way past, clamps, the shank and collet nut of a bit without its sizes, and anything about the machine itself.

## Units

The model stores every length in millimetres. Units (`in` / `mm`, default inches) only change how numbers are shown and typed (`src/core/units.ts`).

## Folders

| Folder | What it holds | Rules |
|---|---|---|
| `src/core` | Model, commands, store, file format, units | No React, no DOM, no three.js. Fully unit-tested. |
| `src/cam` | Smart CAM, toolpaths, G-code, simulator | No React, no DOM, no three.js. Fully unit-tested, with golden G-code. |
| `src/safety` | Second, separate check of the G-code, with made-up jobs | Test-only. `interpreter.ts` and `checker.ts` import nothing from `src/cam`. |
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
