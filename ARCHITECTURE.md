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

## Variables and equations

`doc.variables` holds the user's named values (`wall = 0.375`). Each is a length, or a plain number with no unit.

- `src/core/expr.ts` reads what is typed in a number box (`readBox`). It keeps lengths and plain numbers apart, so `wall * wall` or a length in a spindle speed box is refused.
- A box that follows its equation keeps the text in `exprs`, next to the plain number it works out to. Code that builds or cuts only reads the number.
- `src/core/formulas.ts` lists every box that can hold an equation. After each command, `applyCommand` works out variables, steps and stock again; a change that would leave a box with a value it can't take is refused, so the job never holds a bad number. Toolpath equations can also use the model's values (`Pocket1.depth`), so `cam/plan.ts` works those out, and a bad one stops that toolpath.
- Sketch sizes, moves, offsets and bits take the number once and don't keep the equation. Bits are shared between jobs, and sketch sizes will follow variables through dimensions.
- Renaming a variable or step rewrites the equations that use it. Changing the job's units first writes the old units into them, so no size changes.
- `src/core/parameters.ts` lists the same boxes for the parameter table, each with the command that changes it. A new box goes in both files.

## Patterns

`doc.patterns` holds repeats the user can change later: some source curves and a layout (rows and columns, or around a circle). `src/core/patterns.ts` does all of it.

- Copies are real curves in the sketch, so everything that reads the sketch sees them. They are made again after every command that changes the sketch or a pattern, and are never edited themselves; a pattern picked whole moves as a whole, a copy on its own can't be changed, and deleting one skips its place.
- A copy's id comes from its source, its pattern and its place (`C4~A9.2`), so it stays the same curve when the count or spacing changes.
- Steps and toolpaths store only the originals. `withCopies` adds the copies when the model or a toolpath is worked out, unless the pattern has Repeat cuts turned off.
- Smart CAM gives a pattern's holes, pockets or parts one toolpath, which grows and shrinks with the pattern.
- Counts from an equation are rounded down.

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
