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

Moving picked curves (`transformCurves`) first lets go of points they only share by chance (`letGo` in `editCommands.ts`): circles on one centre, a circle on a corner, two whole shapes meeting at a corner. A line that ends on a picked one still stretches along.

- Curves are line, arc, circle and cubic Bézier (whose two handles are sketch points too).
- Areas (`src/core/regions.ts`) are worked out from the sketch whenever it changes and are never saved: closed loops, with the loops directly inside them as holes.
- Crossing lines (`src/core/areas.ts`): `findAreas` gives the areas you see when lines cross without sharing a point. The sketch is not cut up; each area's key names the pieces round it by the crossings they run between, so a build step keeps its area while lines move or more are drawn, and turns red when the area is gone. `src/core/intersect.ts` finds the crossings.
- Trim (`src/core/trim.ts`) removes the piece of a curve between its nearest crossings. What stays keeps the curve's id, and cut ends join curve ends already there. The 2D view shows that piece (`trimPreview`) before the click. Areas and Trim work on the finished sketch: a corner that loses a side to a trim turns into plain lines and arcs, and a dimension the rest no longer meets is dropped, so nothing that stays moves. In an area's key a finished corner goes unnamed unless a line crosses it.
- An area between crossing lines stands for itself on screen, not for the whole lines round it: picking one never picks, moves or deletes those lines. `src/core/areaOffset.ts` offsets its own outline.
- Offsets (`src/core/offset.ts`) keep arcs as true arcs and refuse results that would fold over themselves.
- `src/core/nodes.ts` finds nodes, open ends and gaps; `src/core/nodeCommands.ts` changes shapes node by node (close, join, break, add, delete, smooth, convert). When a change swaps one curve for others, it also updates the curve ids that build steps use to name their shapes.
- `src/views/nodeEdit.ts` is the mouse side of node editing.
- Arcs always run counter-clockwise from `start` to `end`; the radius is the centre-to-start distance.
- Each curve belongs to a layer. Deleting a layer deletes its curves. Points no curve uses are removed automatically.
- `src/core/sketchQuery.ts` answers questions about the sketch (hit testing, box select, snap points, bounds) for both views.
- `src/views/tools.ts` turns the user's clicks into an `addCurves` command. `src/views/shapeModes.ts` adds the other ways to draw each shape (from the center, 3 points …): the 2D view calls it, and it calls `tools.ts`. Selection, the tool in use and snaps are view state, not saved.
- Sizes typed while drawing go along in the same `addCurves` command (`sizes`) and stay as dimensions, so it is one step to undo. The app sends them only while the "Dimensions, constraints, fillets" section is on.
- Keys: Esc backs out one step at a time (menu or drag, shape, tool or bar, then the selection). While a bar is open, a number or Enter typed with the drawing in focus goes to the bar's `data-keys="box"` input and `data-keys="ok"` button; a new bar with a main size box should mark them too.

## The boxes on a shape

A picked closed shape has its size beside it in both views, with how far to build and the extrude, cut and carve icons right under (`src/ui/ShapeArrow.tsx`). The icons can be dragged. In 2D `boxSpot` keeps the boxes off the other shapes, so those can still be clicked; in 3D an arrow also stands on the face being moved. It is a second handle on the build bar, not a second way to build: `BuildBar` owns the step, reports it with `onState` and takes changes through its `ref`. `standsOn` in `solid.ts` decides whether a new extrude starts on what is built (all of the shape stands on one height) or on the sketch. The 3D view places it with its `overlay` prop.

Leaving a draw tool mid-shape keeps the shape. `pickTool` in `App.tsx` calls the 2D view's `finish()`, which commits what is typed, or turns the wrong or missing size red and returns false, and the tool stays. `keepSketch()` does the same for a build step and hands it the finished shape as its pick. Esc still drops the shape.

## Variables and equations

`doc.variables` holds the user's named values (`wall = 0.375`). Each is a length, or a plain number with no unit.

- `src/core/expr.ts` reads what is typed in a number box (`readBox`). It keeps lengths and plain numbers apart, so `wall * wall` or a length in a spindle speed box is refused.
- A box that follows its equation keeps the text in `exprs`, next to the plain number it works out to. Code that builds or cuts only reads the number.
- `src/core/formulas.ts` lists every box that can hold an equation. After each command, `applyCommand` works out variables, steps and stock again; a change that would leave a box with a value it can't take is refused, so the job never holds a bad number. Toolpath equations can also use the model's values (`Pocket1.depth`), so `cam/plan.ts` works those out, and a bad one stops that toolpath.
- Sketch sizes, moves, offsets and bits take the number once and don't keep the equation. Bits are shared between jobs. A sketch size follows a variable through a dimension (`expr` on the dimension or fillet).
- Renaming a variable or step rewrites the equations that use it. Changing the job's units first writes the old units into them, so no size changes.
- `src/core/parameters.ts` lists the same boxes for the parameter table, each with the command that changes it. A new box goes in both files.

## Patterns

`doc.patterns` holds repeats the user can change later: some source curves and a layout (rows and columns, or around a circle). `src/core/patterns.ts` does all of it.

- Copies are real curves in the sketch, so everything that reads the sketch sees them. They are made again after every command that changes the sketch or a pattern, and are never edited themselves; a pattern picked whole moves as a whole, a copy on its own can't be changed, and deleting one skips its place.
- A copy's id comes from its source, its pattern and its place (`C4~A9.2`), so it stays the same curve when the count or spacing changes.
- Steps and toolpaths store only the originals. `withCopies` adds the copies when the model or a toolpath is worked out, unless the pattern has Repeat cuts turned off.
- Smart CAM gives a pattern's holes, pockets or parts one toolpath, which grows and shrinks with the pattern.
- Counts from an equation are rounded down.
- Dimensions, constraints and finished corners belong to the originals (`drawnOnly`); `repeatPatterns` gives the copies the same corners. `src/core/settleDrawn.ts` runs all of this at the end of every command, in order.

## Dimensions, constraints and fillets

`doc.constraints` holds geometric constraints (horizontal, tangent, equal …) and dimensions. A dimension with a number drives the sketch; one with `null` is a reference dimension that only shows the size. They refer to points and curves by id, or to the origin and the axes.

- `applyCommand` ends every command with `settle()` (`src/core/settle.ts`, called from `settleDrawn.ts`), which moves the sketch back in line with its constraints or refuses the command. So a new command that edits the sketch doesn't have to know about constraints. Constraints whose geometry is gone are dropped there too.
- Only geometry tied to a constraint is solved. A sketch without constraints goes through untouched.
- `constraints.ts` turns each constraint into equations. `nearest.ts` finds the arrangement closest to where things are (what makes a drag feel right), then planegcs, FreeCAD's solver, makes it exact (`solver.ts`, the only file that touches it). Every answer is checked against our own equations before it is used.
- `freedom.ts` works out which curves are fully defined and whether a new constraint adds anything. One that doesn't is refused, or added as a reference dimension.
- Finished corners (`doc.fillets`) never change the sketch: it keeps its sharp corners, so dimensions measure to those and a radius can be changed or removed at any time. `finishedSketch()` in `fillets.ts` gives the outline with the corners applied. **Use it for anything that is drawn, built or cut**; use `doc.sketch` for editing. A loop's key ignores fillets, so rounding a corner doesn't lose what was built on the shape.
- Dog bones and T-bones are the same thing with another shape: the space a bit of that size sweeps as it goes into the corner. They hold the bit's radius; the screen shows its diameter.
- `infer.ts` adds what a shape was drawn with (level lines, square corners, smooth joins) the first time it gets a dimension or constraint from the screen, so typing a rectangle's width doesn't skew it. Shapes nobody dimensions stay free.
- On screen: `useSketchTools.ts` holds the picks of the Dimension, Constrain and Fillet tools and sends the commands. While one is open it takes the 2D view's clicks through the `picker` prop. `dimensionPlace.ts` decides which dimension the picks mean, `dimensionLayout.ts` where its lines go, and `SketchMarks.tsx` draws them over the canvas.

## CAM

Text is ordinary sketch curves plus a note of the wording they came from (`doc.texts`), so everything that works on shapes works on it. `textCommands.ts` keeps the two in step: retyping replaces the curves and points features, toolpaths and stock at the new letters; moving, turning or evenly scaling the whole text updates the note; any other change to the letters drops it and leaves plain shapes.

Stock and accepted toolpaths are part of the model (`doc.stock`, `doc.toolpaths`), set by commands in `src/core/camCommands.ts`. Everything else about cutting is worked out from the model each time, in `src/cam`, and never stored:

- `recognize.ts` reads the finished 3D model (not the steps that built it) and finds what has to be cut: stock above the model (surface), pockets, through holes and outlines. So a recess cut down into a block and one left by extruding a ring around it give the same toolpaths. Steps are only used to name what it found.
- `plan.ts` turns those features into toolpaths: accepted ones keep their settings (anything not set follows the stock's material), features with no toolpath yet come back as proposals for the user to OK.
- Nothing has to be built in 3D: a toolpath with `shapes` cuts closed shapes of the sketch, with its own depths, in stock of a typed thickness. Both routes use the same code from there on, and `vectors.test.ts` checks they write the same G-code.
- `pocketOrder.ts` decides which ring of a pocket is cut next and how the bit gets there: in once, furthest from the walls, then always to a ring beside one already cut, staying down over cut floor, walls last. It lifts only when the way round is long, and skips stretches of a ring with no wood left. Equal choices are settled the same way wherever the job sits on the stock.
- `pocket.ts` and `profile.ts` make the moves. Every move stays inside the area the tool may be in, so walls can't be gouged. A round hole the end mill's own size leaves no such area, so `plan.ts` drills it: straight down in passes, lifting out between them, with no ramp, tabs or finish passes.
- `medial.ts` finds the centre lines of an area and how far each point on them is from the edge. `vcarve.ts` runs a V-bit along them, with an optional flat floor cleared by an end mill first. `inlay.ts` makes both halves of an inlay from one shape: the plug is the V-carve of everything around the mirrored shape, so the two always match. `plan.ts` uses `vcarve.ts` for the V-carve operation. The end mill that clears a V-carve's flat floor is a toolpath of its own, in front of the V-carve and tied to it by `clears`; it has its own bit and numbers, and takes its area and depths from the V-carve; inlays are not connected to the panels yet.
- Rest machining is a smaller end mill behind a pocket: a toolpath of its own, tied to the pocket by `rest`, with the pocket's shapes, depths and material to leave. `rest.ts` works out what is left from the moves of the end mill pockets planned before it, never from settings, so a bigger bit's toolpath that is changed, turned off or moved simply stops counting and the small bit cuts that wood itself, in passes. Each pass clears everything still standing above its own height, so no pass finds wood taller than the one before left. Only pocketing counts as cut; profiles, V-carves, 3D carving and a two-sided job's other face don't.
- `ramp.ts` gets the bit down into the material: a slope along the path about to be cut, a helix where the path is tiny, a straight plunge only where neither fits (or when the user turns ramping off). A move of kind `ramp` is slowed so it never sinks faster than the plunge rate.
- `arcs.ts` turns runs of short straight moves back into arcs for the writer. Generators only ever make straight moves; nothing else needs to know about arcs.
- `bitLibrary.ts` is the user's bit library: one list of bits, each with one set of starting values, and the user's own cutting numbers per material, kept on the computer by `src/ui/library.ts`. The job holds its own copy of the bits (`doc.stock.material`), so old jobs cut the same after the library changes. `jobMaterial` decides what a library edit does to the open job: only what was edited, and never removing a bit a toolpath uses.
- `src/core/bits.ts` says what each bit type is: its sizes, whether they make sense, its outline, and what can cut with it. Pockets and profiles take end mills only and V-carves take pointed V-bits only; every other type is refused with a message, both in `plan.ts` and again in `export.ts`, and never cut as if it were flat. A toolpath that learns to cut with another type changes that rule there.
- `bitFiles.ts` reads and writes bit library files: BilldCAM's own `.billdbits` (JSON, all types and numbers) and Fusion tool libraries (`.json`, or zipped `.tools`), import only. Bits that can't be read exactly are listed with the reason.
- `post.ts` writes G-code from a post-processor definition, one file per machine in `post/` (PureCutCNC's format plus a few optional fields): Mach3, Mach4, GRBL and LinuxCNC. The moves are the same for all of them; only the lines around them differ. At the end of every file the bit lifts to safe Z above its last cut, or, with `doc.stock.endAt`, lifts, stops the spindle and goes to that spot, measured from X/Y zero. The machine is a setting on this computer (`src/ui/library.ts`), not part of the job. GRBL, Mach4 and LinuxCNC output has not been run on a real machine; it is written from their documentation and GRBL's source.
- `sim.ts` reads the written G-code back (with PureCutCNC's parser) and cuts a height grid with it, using a flat end mill or a V-bit. The tests compare that grid with the model, and `golden/` holds the exact G-code for known jobs: a change that alters a toolpath fails there. Update them on purpose with `UPDATE_GOLDEN=1 npx vitest run src/cam`. The inlay tests also turn the simulated plug over, press it into the simulated pocket and measure the gap everywhere.
- `simulateJob.ts` works out what a whole job leaves (both faces of a two-sided one), in the background, and hands the simulator its files.

### Big jobs

Nothing slow runs in the window's own thread, and nothing is worked out twice.

- `src/cam/background` plans the toolpaths and writes the G-code files in a web worker. `planner.ts` is the app's side: it sends what changed in the job (`patch.ts`), keeps the last toolpaths on screen until the new ones come, and never gives out a plan from before the last edit, so G-code can't be saved from an old one. `host.ts` is the worker's side. `planSteps` in `plan.ts` hands back control before every toolpath, so the worker can report how far it is, move on to a newer edit, or be cancelled. The tests check that the worker's G-code is the same as `planCam`'s.
- `src/core/memo.ts` remembers answers: `remember` by the parts of the document they depend on (they are frozen, and an edit keeps the ones it doesn't touch), `AreaMemo` by the corners of the areas. What a remembered function reads must all be in its list, or it will give an old answer.
- The simulator reads files and runs the job once in `simWorker.ts`. The finished cut of a 3D carving is written and simulated in the 3D carving's worker.
- `SketchView2D.tsx` keeps a picture of the drawing and paints it again only when the drawing or the view changes. What is hovered or being drawn goes on top.

### The simulator

The simulator (`src/ui/SimScreen.tsx`) is a screen of its own. It is fed only by G-code: the open job's files, exactly as they would be saved, or files from any program. It never looks at the drawing. A two-sided job plays one face at a time. 3D carving has too many moves to play, so only the finished cut is shown.

- `src/cam/gcode.ts` reads a file the way Mach3 would, into straight moves, and guesses the bits from comments. A line that could move the machine in a way it can't follow ends the reading there; anything only shown roughly is listed. Nothing is skipped quietly.
- `src/cam/playback.ts` puts the wood and the bit where they are at any second of the job, going by the feed rates in the file.
- `src/cam/simStock.ts` estimates the board when the file doesn't say.
- A new bit shape is added in `bitCut.ts` for the cut and in `bitProfile` (`src/views/simView.ts`) for the picture.
- With the simulator switched off (Sections), Simulate shows the finished cut in the 3D view.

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

`src/safety` checks the G-code a second way. It has its own reading of the G-code, with each machine's own rules (`interpreter.ts`), and its own block of wood (`checker.ts`), and shares no code with `src/cam`'s toolpaths, writer or simulator, so a mistake in those can't hide itself. `jobs.ts` makes up random jobs from a seed, sends them through the app with the same commands the screen uses, and works out from the shapes themselves what the finished wood should be. `verify.ts` compares the two. It reports rapids into wood, moves made before Z is known, bites over the pass depth, cuts below the stock, plunges that are too fast, wrong feeds, speeds or bits, cuts into the part, wood left standing, and lost tabs.

`carvings.ts` does the same for 3D carving: made-up models written as STL files, some damaged, brought in and carved. It works out the finished surface from the triangles with its own maths, and `checker.ts` also watches the shank and collet nut. For a long run: `CARVE_JOBS=200 SAFETY_SEED=5000 npx vitest run src/safety/carving`.

`rest.ts` puts rest machining behind the pockets of those jobs, then changes, moves or turns off what it relied on.

`practice.test.ts` opens the practice jobs of the user guide (`guide/practice`), checks every stock, sheet and side the same way, and measures the wood where the guide says what to find. A job added to the guide needs its spots there. When a section or a label changes, change `guide/README.md` too.

A normal test run does a couple of dozen jobs. For a long one: `SAFETY_JOBS=2000 SAFETY_SEED=5000 npx vitest run src/safety`. A failure names its seed; `makeJob(seed)` builds the same job again.

What it can't see: slivers thinner than its grid (0.25 mm or more), including tall splinters one grid cell wide that a bit clips on its way past, clamps, the shank and collet nut of a bit without its sizes, and anything about the machine itself.

### Two-sided parts

A cut or carve step can be made from the bottom (`BuildStep.side`), and `doc.stock.twoSided` says how the board is turned over, which face is cut first and what lines it up again. `src/cam/turn.ts` holds the geometry:

- The second face is worked out with the board as it lies then: the model turned half a turn about the stock's middle. The turned stock fills the same space, so pockets, profiles, checks and the G-code writer don't know about sides. Views turn the moves back, because everything on screen is drawn as seen from the top.
- Without pins, X/Y zero goes back on the same corner of the board, so the board's exact size doesn't matter. With pins, the machine's zero stays put; the pins stand on the line the board turns about, so their holes land on themselves.
- Holes and outlines wait for the second face. If the first face is cut down all over, the second one is planned on the thinner board.
- Each face gets its own G-code files. Bottom features have keys starting `under/`.
- `src/safety/twoSided.ts` cuts made-up jobs on both faces and puts them back together, with its own turning maths.

### Tiles

A job longer than the machine (`doc.stock.tiling`) is cut one length at a time, with the board slid along in between. `src/cam/tiles.ts` splits the finished toolpaths, not the shapes, so the bit goes everywhere it would have gone in one go.

- `layoutTiles` works out how many tiles, how far the board slides and where the seams go. The machine's zero stays put on the table; each tile's G-code is written from a zero one slide further along the board. Everything the bit does in a tile, the zero and the end position included, has to fit in the travel typed.
- Seams go where they cross the fewest cuts. A toolpath that crosses an earlier one, or a finish pass (`Move.stage`), stops short of the earlier one's seam by both radii, because up to that seam the wood it relies on being gone is still there on the far side.
- A path cut at a seam goes on in the next tile where the wood is already gone. Going back into the wood at a seam ramps, as it would anywhere else.
- Pins stand in the table. The first tile drills two pairs of holes one slide apart, right through and into the table; every tile but the last drills the pair for the next slide.
- `src/safety/tiles.ts` cuts made-up jobs in tiles, sliding the block, and also checks the travel used, that the pins' holes meet, and that V-carves come out as they do in one go.
- Not for two-sided boards or 3D carving.

## Nesting

`src/nest` fits parts onto sheets. It has three layers:

- `parts.ts` reads the sketch: every closed shape that isn't inside another is a part, with everything drawn on it. It also turns a finished layout into one `applyNest` command.
- `engine.ts` is pure geometry. It works on true outlines (cut into convex pieces by `convex.ts`), places parts one by one as close to the corner as they fit, then tries other orders and turns. `checkLayout` checks a layout from scratch with the original outlines; no layout reaches the job without passing it.
- `worker.ts` runs the search off the page's thread. The app shows the best layout so far.

`applyNest` (`src/core/nestCommand.ts`) moves the drawn parts and adds copies as ordinary curves. Copies join the steps and picked-shape toolpaths of the part they came from, so the model and toolpaths follow.

`doc.sheets` holds how many sheets there are and which one is active. The parts of all sheets are in the one model, side by side; `src/cam/sheets.ts` picks out the active sheet's parts, and stock, zero, toolpaths and simulation are worked out for that sheet. `exportSheets` writes them all. On a nested job, holes made by the same step are one feature, wherever the parts ended up.

## Boards

A job can hold several stock setups, laid out on the canvas like artboards, all in one `.billd` file. A job with one stock has no `doc.boards`, and its file is as it always was. The app calls each one stock (the word on every label); the code says board, because `doc.stock` is already the open one's setup.

- The open board's setup **is** `doc.stock`, `doc.sheets` and `doc.toolpaths`; the other boards keep theirs in `doc.boards` (`setup: null` marks the open one). So everything written for "the stock" works on the open board without knowing about boards. `src/core/boardCommands.ts` has the commands; opening a board is view state, not an undo step.
- The sketch and the model are shared. A part belongs to the board it covers most of (`src/cam/boards.ts`), and `planCam` only sees the open board's parts, so each board gets its own thickness and heights. Boards may not overlap: making one bigger, or nesting more sheets on it, pushes the others to the right with everything on them.
- G-code is always one board per file. `exportBoards` writes them all, or none if one can't be cut.
- Sheets from one nest stay on one board and share its toolpaths, until Split makes each a board of its own.

### Side setups

A board can hold a part stood on edge, to cut its side. Its `stock.size` is a `'side'`: the user gives a straight sketch line on the outside of a part (`edge`), which way it lies (`turned`) and a `margin`; the rest (`w`, `l`, `h`, `curves`) is worked out.

- `followSides` (`src/core/followSides.ts`) works it out again after every command, so the side follows the part. `w === 0` means the side is gone: the stock shows an error and nothing can be cut.
- `src/core/sideView.ts` has the geometry, `src/core/sides.ts` finds the side nearest a click. The view's lines are real sketch curves, so drawing can snap to them and areas can be picked, but they can't be edited. They keep their ids where they can.
- `buildModel` builds the parts as drawn, stands the picked one up on its side stock, then runs the steps drawn there. A step can't be on two setups.
- CAM uses `camModel`, where a curved or slanted side counts as full wood; the 3D view slices it for looks. So the bit may cut air there, never the reverse.
- Not covered: curved edges can't be picked, sloped and V cuts aren't seen from the side, and a cut made on a side doesn't show on the part as drawn or on its other sides. Side stock can't be nested or two-sided.
- `src/safety/sides.ts` makes random side jobs for the safety check.

## Saving and autosave

- The page can't open or write a file by its path alone. The native side shows the open and save dialogs (`src-tauri/src/dialogs.rs`) and keeps a list of what the user picked (`files.rs`); every other path is refused. An opened job may be saved back, any other opened file is read only, and a picked folder takes G-code files only. A new command that takes a path must check it there first.
- Only Save writes the user's `.billd` file. It is written to a temporary file next to it and then swapped in, so a crash part way leaves the old file whole.
- `src/ui/autosave.ts` keeps one copy of unsaved work per running window, a second after the last edit (every five seconds while editing never pauses). Saving, New and Open remove it.
- `src-tauri/src/autosave.rs` keeps those copies in BilldCAM's own data folder (`%LOCALAPPDATA%\com.billdcam.app\autosave`) and a lock per window. The system drops the lock however the program ends, so a copy with a free lock was left behind and is offered at the next start.
- A recovered job opens as a new unsaved job called "name (recovered)", so Save asks where to put it. The left-behind copy is deleted only once the new window has written its own.
- Anything new in the job is covered as long as it is part of the `BilldDocument` and `src/core/file.ts` reads and writes it.

## Inlays

An inlay is stored once in `doc.inlays`: its shapes, how deep the pocket is and the gaps. Everything else follows from it, so there is no copy of the drawing to keep up to date.

- `core/inlayCommands.ts` adds, changes and deletes one. Adding gives the plug a board of its own (`Board.inlay`) and both halves their toolpaths (`Toolpath.inlay`). What the inlay decides can't be changed on those toolpaths; bits, feeds and order can. A V-bit changed on one half changes on the other, because the walls only meet at the same angle.
- `cam/plugStock.ts` works out where the plug's stock lies and how big it is: the art, plus what the bits need around it, plus a margin, in a row to the right of the other boards. `cam/inlayPlan.ts` works out what each toolpath cuts. A V-carved plug is the mirror image; a straight insert goes in the way up it was cut, so it isn't.
- The V-bit's tip leaves ridges on a flat floor. Where the other half lands, `floorStep` keeps them under half the gap left there.
- `src/safety/inlays.ts` makes random inlays, checks both halves' saved G-code, then presses one into the other and measures.

## Tracing pictures

`src/trace` turns a picture into sketch shapes. It is our own code (no tracing library: the usual one, Potrace, is GPL) and works on plain arrays, in a worker (`worker.ts`), so the app stays smooth and nothing leaves the computer.

1. `image.ts` gets the picture ready: light and shade out of photos, ink from paper, colours into a palette. The result is a field: how much ink is in each pixel. Many pictures from the web have been sharpened, which leaves a bright or dark fringe along every edge; when it finds that, fringe pixels count as the colour they sit on. Colours share their boundaries, so neighbours meet along one line.
2. `contour.ts` finds outlines between pixels, using soft edges to place them to a small part of a pixel. `centreline.ts` finds the middle of each stroke instead.
3. `fit.ts` turns those points into the fewest lines, arcs, circles and curves, with sharp corners put back and arcs tangent to the lines beside them. Each piece is then measured against the outline and fitted again if it strays.
4. `toSketch.ts` makes the command that adds them (`importLayers`), as one undo step.

Clear parts of a picture (saved without a background, or cleaned up as below) are laid over a colour the art doesn't use, so white art isn't taken for paper, and Silhouette traces the edge of everything that isn't clear. The settings and preview are view state (`src/ui/useTrace.ts`); the picture isn't saved in the job.

The tests draw shapes of known size and check what comes back.

## Cleaning up pictures

`src/clean` holds two steps that come before tracing. Each takes a `Picture` and gives one back. Both are neural networks run by ONNX Runtime on the user's own processor, in a worker that is ended after each job to give its memory back (`worker.ts`, started by `src/ui/useCleaner.ts`). Nothing is sent anywhere, and nothing here touches toolpaths or G-code.

- `cutout.ts`: background removal. BiRefNet lite says how much of each pixel is the subject. The user's brush strokes are applied to that mask, then the rest is made clear, and edge pixels take the subject's colour so the old background leaves no fringe.
- `upscale.ts`: makes small pictures up to 4 times bigger with Real-ESRGAN's small drawing model, in overlapping tiles, up to the size the tracer takes. `forEnlarged` in `src/trace` then keeps the settings meaning the same on the art. On test art of known shape (drawn small, then blurred, compressed or grainy), it brought the trace several times closer to the truth; on photos it can make up detail, so it is never applied by itself.
- The upscaler's model ships with the app. The background remover's weights are 224 MB, so they are an optional download, the only thing the app ever fetches. `src-tauri/src/model.rs` has the one fixed address and keeps the file only if its SHA-256 is right. A user without internet on that computer can pick the file instead.
- `models/cutout.onnx.z` is BiRefNet's graph without its weights: it points into the published file by position. As published the model needs about 7 GB of memory; the rearranged graph needs 2 GB and gives the same answer. `tools/clean-models` makes both model files.
- ONNX Runtime uses several cores only when the page is isolated from other sites, which is what the two `Cross-Origin` headers in `tauri.conf.json` and `vite.config.ts` do. Without them it works on one core. The runtime's script is handed over from memory (`setUp` in `worker.ts`), because WebView2 can't start a worker from inside a worker at the installed app's address.
- `e2e-app/clean.mjs` runs both steps in the installed Windows app, in CI. `e2e-app/cut.mjs` does the same for toolpaths and the simulator, which have workers of their own.

## AI control

An AI app on the user's own computer can read the open job, draw in it and build in 3D, over [MCP](https://modelcontextprotocol.io). BilldCAM has no AI of its own and sends nothing anywhere: the user brings one, such as Claude Desktop. It is off until the user turns it on (File > AI control), off again at the next start, and the menu bar shows a sign while it is on.

`AI app <-> BilldCAM.exe --mcp <-> the open window <-> src/ai <-> DocumentStore`

- `src/ai/tools.json` is the list of tools, with what they take and what the AI is told about them. The page and the native side both read this one file.
- `src/ai/tools.ts` turns each tool into the commands the screen uses, so the same rules refuse the same things. A call is tried on the side first and then sent as one batch: it either all happens, as one undo step, or nothing does. `src/ai/describe.ts` is what the AI reads.
- **There is no tool for stock, toolpaths, bits, files or G-code, and none that runs a command given by name.** What gets cut, and saved, is the user's to decide. A new tool keeps to that.
- Stock and toolpath boxes can use variables and features, so a change to the drawing can reach them. `src/ai/cutting.ts` compares the numbers behind every stock and toolpath before and after each call. If safe Z, the end position, a feed, a speed, a pass or anything else about how the bit moves would change, the call is refused. Stock size, zero and cut depths may follow the drawing, and are named in the answer, the message on screen and the list of what was done. A new stock or toolpath box goes in there too.
- Sizes and amounts have limits, so a wrong number can't freeze the page. An AI can undo only its own last changes, is told when the user has changed something, and has to read the design again after another job is opened.
- `src-tauri/src/ai.rs` has both halves of the connection. The window listens on this computer only, on a port and with a secret that are new each time, kept in a file in the user's own data folder. `--mcp` speaks MCP to the AI app and passes the calls on. One window at a time can have AI control on.
- `src/ui/useAi.ts` runs the calls one after another, waits for the user to finish a drag, and shows what was done.

## Settings and sections

The Settings window (`src/ui/SettingsScreen.tsx`) has a tree on the left and one page on the right. What is set there (`settings.ts`) is kept on the computer, never in a job. Its phase checklist is `src/ui/phases.ts`: every part by the phase it is tried in, with what it does and a test project. A new section goes in there too; a part still being worked on goes under Being built until it has one.

`src/ui/sectionList.ts` lists the parts that can be switched on one at a time
while they are tested, with what each needs; `sections.ts` works out what is
available. Three rules:

- A switch shows or hides the way in to a part and sets what *new* toolpaths
  start with (straight down while Ramps is off). It never edits a job.
- What a job already uses stays available in it, whatever the switches say
  (`sectionsUsed`), so nothing in a job is ever hidden or left out.
- The machine is not part of a job. With the other machines off, G-code is for
  Mach3. Curves always go out as G2 and G3.

With everything off, the coaster's G-code is held to the byte by golden files (`coaster-*-plain.tap`,
`src/ui/sections.test.ts`, `e2e/sections.spec.ts`). The switches are kept
on the computer. Browser tests run with every section on.

## Units

The model stores every length in millimetres. Units (`in` / `mm`, default inches) only change how numbers are shown and typed (`src/core/units.ts`).

## Screen layout

The toolbar's groups, what each drop-down holds and which tools stand on the bar are one list, `GROUPS` in `src/ui/Toolbar.tsx`; keys and the Sketch menu read the same list. A tool whose section is switched off drops out, and a group with nothing left goes too.

Stock setup is a screen of its own: while `stockDraft` in `App.tsx` is set, `StockBar` takes the toolbar's place, `StockPanel` the CAM panel's, and drawing and building wait. It uses the same 2D and 3D views as everything else. The 3D view gets zero's axes and the nine spots it can be set on from `zeroMarks` in `src/views/camOverlay.ts`. Nothing goes in the job before OK, or a click on another stock's tab. A side setup being made (`sideDraft`) is worked out as a draft job, so both views show the part standing up before OK.

## Bugs and feedback

Help > Bugs and feedback (`src/ui/ReportDialog.tsx`) sits outside `App`, so it also works from the crash screen and over the simulator. It makes one .zip: `report.txt`, the pictures with their marks burnt in, and the job only if ticked. It goes out only when the user presses Send, to the one address in `src-tauri/src/send.rs` (the BilldCAM Reports plugin on ibilldthis.com, kept outside this repository). Or the user saves it and attaches it to GitHub's new issue page, which the app opens in their browser with the text filled in. The picture is of BilldCAM's own window, never the rest of the screen (`src-tauri/src/report.rs`). What it can be about is `ABOUT` in `src/core/bugReport.ts`. The two choices about money open the address in `support-link.txt`, and are left out while that file is empty. Folder paths lose the user's name, and pictures lose anything but their pixels. Anything new that goes in a report must also show under "Details in the report".

## Folders

| Folder | What it holds | Rules |
|---|---|---|
| `src/core` | Model, commands, store, file format, units | No React, no DOM, no three.js. Fully unit-tested. |
| `src/cam` | Smart CAM, toolpaths, G-code, simulator | No React, no DOM, no three.js. Fully unit-tested, with golden G-code. |
| `src/safety` | Second, separate check of the G-code, with made-up jobs | Test-only. `interpreter.ts` and `checker.ts` import nothing from `src/cam`. |
| `src/nest` | Nesting: finding parts, the search, its worker | No React, no DOM (the worker only posts messages). Fully unit-tested. |
| `src/trace` | Pictures to shapes | No React, no DOM. Fully unit-tested. |
| `src/clean` | Background removal and upscaling of pictures, before tracing | No React, no DOM; only `worker.ts` talks to ONNX Runtime. Unit-tested. |
| `src/ai` | The tools an AI app can use, and the design as text | No React, no DOM: pictures and fonts come from `src/ui/useAi.ts`. Fully unit-tested. |
| `src/views` | 2D and 3D views and their camera maths | Read the model, send commands. |
| `src/ui` | Panels, menus, toolbar, theme | Read the model, send commands. |
| `src/cam/purecut` | G-code parser copied from PureCutCNC (see NOTICE) | Checked by `tsconfig.import.json` with the original code's settings. |
| `src/import` | SVG and DXF readers (copied from PureCutCNC, see NOTICE) and `toSketch.ts`, which turns their shapes into sketch curves | Checked by `tsconfig.import.json` with the original code's settings. Doesn't import from the rest of the app. |
| `src/text` | Text to outlines. `font.ts` is the only file that talks to HarfBuzz (kerning, ligatures, script fonts); `outline.ts` joins overlapping letters into clean curves; `text.ts` lays out lines and hands the result to the sketch | Works from font file bytes, offline. No React, no DOM. `src/ui/fonts.ts` finds the files: installed ones through `src-tauri/src/fonts.rs`, opened ones from the app's storage. |
| `src/fusion` | Turns what the Fusion add-in sends into flat parts, and lays them out in the job | Reads a `.billdparts` file. No React. |
| `fusion-addin` | The add-in that runs inside Autodesk Fusion (Python), and its tests | Only reads the design and writes the file; everything worked out from it happens in `src/fusion`. The app carries a copy and installs it. |
| `e2e` | Browser smoke tests of the whole app | |
| `e2e-app` | Checks that need the real Windows app | Run in CI against the installed program. |
| `tools` | Scripts that made files kept in the repository | Not part of the app or its build. |
| `src-tauri` | The native Windows window and installer | Kept thin; logic stays in TypeScript. |

## Quality rules

- Every change comes as a small pull request that runs the unit tests, the browser smoke tests and the Windows installer build.
- New behaviour in `src/core` comes with unit tests. Anything that makes toolpaths is checked by golden G-code and by simulating the G-code against the model.
- UI is light theme, terse labels, no tips text (see the approved screens).
