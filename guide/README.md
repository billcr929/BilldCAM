# BilldCAM user guide

One small practice project for each section that has a switch in Settings. Each can be made in a few minutes, and each builds on what came before.

## Before you cut

- **Nothing in this guide has been cut in wood yet.** The practice jobs pass BilldCAM's software safety check: a second program reads the G-code, cuts a virtual board and looks for crashes, gouges and wrong depths. That is not proof on a real machine. This page will say so when a job has been cut.
- The first one to cut is the coaster in section 1, with every other section off.
- **Check every number against your own bit, wood and machine.** The bits come with "Starting values": one general, cautious set for each bit. They don't know your material, and this guide gives no numbers for any material.
- Simulate first. Then run the job in the air, above the stock, before you run it in wood. Hold the stock down well, wear eye and ear protection, and stay by the stop button.
- Set X, Y and Z zero on the machine where Stock setup shows them. All jobs here use the top of the stock and its front left corner.

## How to use it

1. Click **Settings** and switch on the sections named under each project. **Simulator** stays on. A section switches on the others it needs.
2. Make the project from the steps, or open the finished job from [practice](practice) and compare.
3. Click **Simulate** and compare with the picture and with "Look for". Drag the time slider to see any moment.

Pick a shape tool and the bar over the drawing has the ways to draw it: a rectangle from a corner, its center or 3 points; a circle from its center, 2 points or 3 points; an arc from 3 points or its center; a polygon to a corner, to a side, or along one edge. The steps here use the first one of each.

Clicking a shape means clicking its line. "Click empty canvas" clears what is picked. Sizes are in inches. Places are X, Y from the zero corner; turn on **View > Snap to grid** or type sizes in the bar.

To download a job from GitHub, open it and click the download button. To get them all, use **Code > Download ZIP** on the front page of the repository.

| | Section | Project | Job |
|---|---|---|---|
| 1 | [Simulator playback](#1-simulator-playback) | Coaster | [coaster](practice/coaster.billd) |
| 2 | [Extrude from a shape](#2-extrude-from-a-shape) | Round stand | [round-stand](practice/round-stand.billd) |
| 3 | [Toolpaths from shapes](#3-toolpaths-from-shapes) | Coaster, no 3D | [coaster-from-shapes](practice/coaster-from-shapes.billd) |
| 4 | [Material to leave](#4-material-to-leave) | Fit test | [fit-test](practice/fit-test.billd) |
| 5 | [Ramps](#5-ramps) | Coaster with ramps | [coaster-with-ramps](practice/coaster-with-ramps.billd) |
| 6 | [Arc moves (G2, G3)](#6-arc-moves-g2-g3) | Compare two files | uses section 3's |
| 7 | [Nodes and close shapes](#7-nodes-and-close-shapes) | Leaf | [leaf](practice/leaf.billd), [leaf.svg](practice/leaf.svg) |
| 8 | [V-carve](#8-v-carve) | Ring | [v-carved-ring](practice/v-carved-ring.billd) |
| 9 | [V-carve clearing](#9-v-carve-clearing) | Sunk panel | [v-carved-panel](practice/v-carved-panel.billd) |
| 10 | [Variables and parameter table](#10-variables-and-parameter-table) | Tray | [tray-with-variables](practice/tray-with-variables.billd) |
| 11 | [Patterns](#11-patterns) | Bit holder | [bit-holder](practice/bit-holder.billd) |
| 12 | [Nesting](#12-nesting) | Tags | [nested-tags](practice/nested-tags.billd) |
| 13 | [Several stocks](#13-several-stocks) | Base and lid | [base-and-lid](practice/base-and-lid.billd) |
| 14 | [Trim](#14-trim) | Trivet | [trimmed-trivet](practice/trimmed-trivet.billd) |
| 15 | [Dimensions, constraints, fillets](#15-dimensions-constraints-fillets) | Shelf bracket | [shelf-bracket](practice/shelf-bracket.billd) |
| 16 | [Text](#16-text) | Shop sign | [shop-sign](practice/shop-sign.billd) |
| 17 | [Inlays](#17-inlays) | Pocket and plug | [inlay](practice/inlay.billd) |
| 18 | [Trace picture](#18-trace-picture) | Star | [traced-star](practice/traced-star.billd), [star.png](practice/star.png) |
| 19 | [Fusion import](#19-fusion-import) | Hinge plate | [hinge-plate](practice/hinge-plate.billd), [parts.billdparts](practice/parts.billdparts) |
| 20 | [GRBL, Mach4, LinuxCNC](#20-grbl-mach4-linuxcnc) | Compare files | uses section 3's |
| 21 | [Autosave](#21-autosave) | Recover a job | none |
| 22 | [More bit types, import, export](#22-more-bit-types-import-export) | Move a bit | none |
| 23 | [Two-sided parts](#23-two-sided-parts) | Block | [two-sided-block](practice/two-sided-block.billd) |
| 24 | [3D carving](#24-3d-carving) | Dome | [dome](practice/dome.billd), [dome.stl](practice/dome.stl) |
| 25 | [End position](#25-end-position) | Park the bit | [coaster-end-position](practice/coaster-end-position.billd) |
| 26 | [Rest machining](#26-rest-machining) | Tight-cornered tray | [rest-tray](practice/rest-tray.billd) |
| 27 | [Tiling](#27-tiling) | Coat rack | [coat-rack](practice/coat-rack.billd) |

## 1. Simulator playback

**A 4" coaster with a 0.2" recess.** Switch everything off except Simulator playback.

1. **Circle**: click at 2.5, 2.5, type 4 for the diameter, Enter. Draw a second circle on the same centre, 3.25 across.
2. Click the outer circle, then **Extrude**. Distance 0.5, **OK**.
3. Click inside the inner circle, then **Cut**. Distance 0.2, **OK**.
4. In the CAM panel, click **Set up** under Stock. Leave it sized from the shape with a 0.5 margin, and the thickness from the model. **OK**.
5. Click **Suggest**, then **OK**. You get a pocket and an outline with tabs.
6. Click **Simulate**. The simulator opens on its own screen. Play it, then **Close**.
7. Click **Save G-code**. Click **Simulate** again, then **Open G-code…** and pick the saved file.

![Stock setup](images/stock-setup.webp)

**Look for:** a flat recess 0.2" deep, a rim 3/8" wide, and tabs holding the coaster in the board. No message about a rapid move through wood. The saved file plays the same as the job.

![Simulator](images/simulator.webp)

## 2. Extrude from a shape

**A round stand, built from the arrow beside a shape.** Switch on Extrude from a shape.

1. Draw a circle at 2.5, 2.5, 3 across, and click it. An arrow appears beside it.
2. Click the arrow, type 0.75, Enter.
3. Draw a 2" circle on the same centre and click it. Click the arrow twice so it points down, type 0.25, Enter.
4. **Set up** the stock and click **OK**, then **Suggest** and **OK**. Simulate.

![The arrow pointing down](images/shape-arrow.webp)

**Look for:** one click on the arrow goes up, two go down. The recess starts at the top of the stand, not at the sketch.

![Finished stand](images/round-stand.webp)

## 3. Toolpaths from shapes

**The coaster again, straight from its circles.** Switch on Toolpaths from shapes.

1. **Set up** the stock first: Width (X) 5, Depth (Y) 5, Thickness 0.5, **OK**.
2. Draw circles of 4 and 3.25 at 2.5, 2.5.
3. Click the inner circle, then **Pocket**. Cut depth 0.2.
4. Click the outer circle, then **Profile**. Cut depth `Stock.thickness`. Tick **Tabs**.
5. Simulate. Save the job, as sections 5, 6, 20 and 25 use it.

**Look for:** the same coaster as in section 1, with nothing under Features.

![Coaster from shapes](images/coaster-from-shapes.webp)

## 4. Material to leave

**A disc that fits a hole.** Switch on Toolpaths from shapes and Material to leave.

1. Stock 5 × 3 × 0.5. Draw two circles, both 1.5 across, at 1.25, 1.5 and 3.5, 1.5.
2. Click the left circle, then **Pocket**. Cut depth 0.25.
3. Click the right circle, then **Profile**. Cut depth `Stock.thickness`, tick **Tabs**, and set **Leave on sides** to -0.005.

A number above 0 leaves wood for a later cut. A number below 0 cuts past the line, so this disc comes out 0.01" smaller than its hole.

**Look for:** "past the line" beside the box. In the cut parts, the disc should drop into the hole. If it is tight or loose, change only this number and cut the disc again.

![Fit test](images/fit-test.webp)

## 5. Ramps

**The coaster, with the bit easing into the wood.** Switch on Toolpaths from shapes and Ramps.

1. Open the job from section 3.
2. Open each toolpath with its arrow and tick **Ramp in**.
3. Simulate and play the start of each toolpath slowly.

**Look for:** the bit slopes down along the cut and does not plunge straight in. The finished coaster is the same.

![Coaster with ramps](images/coaster-with-ramps.webp)

## 6. Arc moves (G2, G3)

**The same cut as arcs in place of short lines.** Switch on Toolpaths from shapes.

1. Open the job from section 3 and click **Save G-code**.
2. Switch on Arc moves and save it again under another name.
3. Open both files in a text editor.

**Look for:** the first file has no G2 or G3 and is about 12,500 lines. The second has them and is about 300 lines. Both look the same in the simulator. Load the arc file in your machine's control program and check that its picture shows round circles before you run it.

## 7. Nodes and close shapes

**Repair a drawing and change its shape.** Switch on Toolpaths from shapes and Nodes and close shapes.

1. Stock 6 × 4 × 0.5.
2. **File > Import SVG or DXF…**, pick `leaf.svg`. The message says 1 shape is open.
3. In the bar, Move X 1 and Y 1, Enter.
4. **Close shapes…**, Largest gap 0.1, then **Close 1 gap**.
5. **Nodes**, click the right tip, and set X to 5.
6. Press Esc twice, then Ctrl+A. Click **Profile**, cut depth `Stock.thickness`, tick **Tabs**.

**Look for:** the leaf gets longer and stays smooth, and the profile accepts it now that it is closed.

![Leaf](images/leaf.webp)

## 8. V-carve

**A ring that tapers to a point.** Switch on Toolpaths from shapes and V-carve.

1. Stock 4 × 4 × 0.5. Draw circles of 3 and 2.5 at 2, 2.
2. Click between the two circles, then **V-carve**.

**Look for:** a V groove about 0.21" deep in the middle, meeting both circles at the surface. The angle of your V-bit must match the one in the library, or the groove comes out too wide or too narrow.

![V-carved ring](images/v-carved-ring.webp)

## 9. V-carve clearing

**A flat panel with sloped walls and sharp corners.** Switch on Toolpaths from shapes and V-carve clearing.

1. Stock 4 × 3 × 0.5. Draw a rectangle from 1, 1 to 3, 2.
2. Click it, then **V-carve**. Flat depth 0.15, tick **Clear with end mill**.

**Look for:** two toolpaths, the end mill's clearing first and the V-bit's second. In wood, the two floors should meet without a step. A step means Z zero moved at the bit change.

![V-carved panel](images/v-carved-panel.webp)

## 10. Variables and parameter table

**A tray that follows two numbers.** Switch on Toolpaths from shapes and Variables and parameter table.

1. Under Variables, add `thick` = 0.75 and `deep` = 0.25.
2. Stock 6 × 5, thickness `thick`.
3. Draw rectangles from 1, 1 to 5, 4 and from 1.5, 1.5 to 4.5, 3.5.
4. Click the inner one, then **Pocket**, cut depth `deep`.
5. Click the outer one, then **Profile**, cut depth `thick`, tick **Tabs**.
6. Change `deep` to `thick / 2`.

**Look for:** the pocket goes to 0.375" by itself. Change `thick` and the stock, the pocket and the profile all follow.

![Tray](images/tray-with-variables.webp)

## 11. Patterns

**A holder with eight holes from one circle.** Switch on Toolpaths from shapes and Patterns.

1. Stock 6 × 4 × 0.75. Draw a circle 0.5 across at 1, 1, and click it.
2. **Edit ▾ > Pattern**. Columns 4, Rows 2, column spacing 1.25, row spacing 2, **OK**.
3. Click the first circle, then **Pocket**, cut depth 0.5.

**Look for:** all eight holes are cut. Click Pattern1 on the left and change the columns: the holes follow. Measure your bits' shanks before you use the size for real.

![Bit holder](images/bit-holder.webp)

## 12. Nesting

**Six tags and six discs, packed onto sheets.** Switch on Toolpaths from shapes and Nesting.

1. Stock 8 × 6 × 0.25. Draw a rectangle from 1, 1 to 3, 2, and a circle 1.5 across at 5, 2.
2. Give each a **Profile**, cut depth `Stock.thickness`, with **Tabs**.
3. Click empty canvas, then **Toolpath ▾ > Nest**. Set both quantities to 6, **OK**.

![Nest](images/nest.webp)

**Look for:** 12 parts on 2 sheets. The arrows beside "Sheet 1 of 2" change sheets. Simulate both; each sheet gets its own G-code.

![Sheet of tags](images/nested-tags.webp)

## 13. Several stocks

**Two boards of different thickness in one job.** Switch on Toolpaths from shapes and Several stocks.

1. Stock 4 × 4 × 0.75.
2. **Add stock**. Name it Lid, 4 × 4 × 0.25, **OK**. It appears to the right.
3. Draw a rectangle from 1, 1 to 3, 3 on the first, then **Pocket**, cut depth 0.5.
4. Draw a rectangle from 7, 1 to 9, 3 on the Lid, then **Profile**, cut depth `Stock.thickness`, with **Tabs**.

**Look for:** clicking a stock in the CAM panel shows only its toolpaths. Each has its own zero and G-code, so set zero again for the second board.

![Lid](images/base-and-lid.webp)

## 14. Trim

**A trivet from two circles.** Switch on Toolpaths from shapes and Trim.

1. Stock 6 × 4 × 0.5. Draw circles 2.5 across at 2.25, 2 and 3.75, 2.
2. **Trim**, then click the two pieces inside the overlap. Esc.
3. Click the outline, then **Profile**, cut depth `Stock.thickness`, with **Tabs**.

**Look for:** one closed outline, cut in one go around both circles.

![Trivet](images/trimmed-trivet.webp)

## 15. Dimensions, constraints, fillets

**A rounded plate with a pocket for a square part.** Switch on Toolpaths from shapes and Dimensions, constraints, fillets.

1. Stock 6 × 5 × 0.5. Draw one rectangle from about 1, 1 to 4.7, 3.8, and one inside it from about 2, 2 to 3.2, 3.
2. **Dimension**: click the bottom edge, click below it, type 4, Enter. Do the same with the left edge and 3. Press Esc twice.
3. **Fillet**: click the bottom and top edges, Radius 0.5, Enter.
4. **Fillet** again, choose **Dog bone**, click inside the small rectangle, Bit diameter 0.25, Enter. Press Esc twice.
5. Click the small rectangle, then **Pocket**, cut depth 0.25.
6. Click the outline, then **Profile**, cut depth `Stock.thickness`, with **Tabs**.

**Look for:** the outline becomes exactly 4 × 3. The dog bones let a square part go all the way into the pocket's corners.

![Bracket](images/shelf-bracket.webp)

## 16. Text

**A V-carved sign.** Switch on Toolpaths from shapes, V-carve and Text.

1. Stock 8 × 3 × 0.5.
2. **Draw ▾ > Text**. Type SHOP, letter height 1.25, and click at 4, 1.5. Pick a font, **OK**.
3. **V-carve**.

The practice job uses Roboto Slab Bold. Another font gives other depths.

**Look for:** sharp corners in the letters, and the middle of the O and the P left standing.

![Sign](images/shop-sign.webp)

## 17. Inlays

**A pocket and the plug that fills it.** Switch on Toolpaths from shapes and Inlays.

1. Stock 6 × 5 × 0.75. Draw a rectangle from 2, 2 to 4, 3 and click it.
2. In the CAM panel, **New toolpath… > Inlay…**.
3. Pocket depth 0.2, glue gap 0.02, saw gap 0.1, plug thickness 0.75. **OK**.

![Inlay panel](images/inlay-panel.webp)

**Look for:** a second stock named "Inlay 1 plug". Simulate both. The plug is a mirror image; try it with a shape that isn't the same both ways to see it. Cut the pocket, cut the plug, glue it in upside down, then saw or plane the rest off.

![Inlay pocket](images/inlay.webp)

## 18. Trace picture

**A star from a picture.** Switch on Toolpaths from shapes and Trace picture.

1. Stock 6 × 6 × 0.5.
2. **File > Trace picture…**, pick `star.png`. Width 6, then **Trace**.
3. Click the hole, then **Pocket**, cut depth `Stock.thickness`.
4. Click empty canvas and press Ctrl+A. **Profile**, cut depth `Stock.thickness`, with **Tabs**.

![Trace](images/trace.webp)

**Look for:** "2 shapes", straight sides and sharp points. The profile goes around the outside only.

![Star](images/traced-star.webp)

## 19. Fusion import

**A plate with pockets and a hole, from an exported Fusion design.** Switch on Toolpaths from shapes and Fusion import. This has been tried with a made-up export file, not yet with Fusion itself.

1. **File > Import from Fusion…**, pick `parts.billdparts`.
2. Untick 1.000" Maple and 0.750" Plywood. Set the 0.500" MDF stock to 10 × 8. **Import**.
3. **Suggest**, **OK**.
4. Hole (1) says the bit is too big to fit. Open it and choose the 1/8" end mill.

![Fusion import](images/fusion-import.webp)

**Look for:** three pockets, a hole and the outline, with no message left. To bring in your own design, use **File > Install Fusion add-in…**, then run the add-in in Fusion.

![Hinge plate](images/hinge-plate.webp)

## 20. GRBL, Mach4, LinuxCNC

**The same job for another machine.** Switch on Toolpaths from shapes and GRBL, Mach4, LinuxCNC. Tried in software only, never on these machines. With a Mach3 machine, only check that Mach3 is still chosen.

1. Open the job from section 3.
2. Choose each **Machine** at the bottom of the CAM panel and save the G-code.

**Look for:** Mach3 and Mach4 save `.tap`, GRBL `.nc` and LinuxCNC `.ngc`. Load the file in that machine's own simulator before the first cut in the air.

## 21. Autosave

**Get a job back after a crash.** Switch on Autosave.

1. Draw something and wait a minute.
2. End BilldCAM from Task Manager.
3. Start it again.

**Look for:** a list called "Unsaved work" with your job in it. **Open** brings it back, and your last saved file is unchanged.

## 22. More bit types, import, export

**Add a bit and move it to another computer.** Switch on More bit types, import, export. Nothing to cut.

1. Set up any stock, then open the **Library** in the CAM panel.
2. **New… > Round-over**. Enter the sizes of a bit you own, measured or from its maker.
3. **Export…** and save the file.
4. Delete the bit, then **Import…** that file.

**Look for:** the bit comes back with the same sizes and numbers.

## 23. Two-sided parts

**A block with a pocket in each face.** Switch on Toolpaths from shapes and Two-sided parts.

1. Draw rectangles from 1, 1 to 5, 4, from 1.5, 1.5 to 2.75, 3.5, and from 3.25, 1.5 to 4.5, 3.5.
2. Double-click the outline, then **Extrude** 0.75.
3. Click inside the left pocket, then **Cut** 0.25.
4. Click inside the right pocket, then **Cut**, **From bottom**, 0.25.
5. **Set up** the stock: margin 1, Sides **Two**. **OK**.
6. **Suggest**, **OK**.

![Two sides](images/two-sides.webp)

**Look for:** Top and Bottom in the CAM panel, and in the simulator also Finished. Each side saves its own file. In wood, turn the stock the way Stock setup says and set zero again; the outline then shows how well the two sides line up.

![Block](images/two-sided-block.webp)

## 24. 3D carving

**A shallow dome from an STL file.** Switch on Toolpaths from shapes and 3D carving.

1. Stock 3 × 3 × 0.75.
2. **File > Import STL…**, pick `dome.stl`, **Import**.
3. In the bit **Library**, give the 1/4" end mill and the 1/8" ball nose a cutting length, shank diameter, stick-out and collet nut diameter. Measure your own. The practice job has made-up ones, so change them before you cut it.
4. **New toolpath… > 3D rough**, then **New toolpath… > 3D finish**.

**Look for:** the rough cut leaves steps and the finish smooths them. The simulator shows only the finished wood here, without playback. A message appears if the shank or the collet nut would hit the wood.

![Dome](images/dome.webp)

## 25. End position

**Move the bit out of the way when the job ends.** Switch on Toolpaths from shapes and End position.

1. Open the job from section 3 and click **Edit** under Stock.
2. End position **Go to**: X 0, Y 12, height 2. **OK**.

Pick a spot your machine can reach. X and Y are measured from your zero, and the height from Z zero.

**Look for:** the simulation ends at X 0, Y 12, Z 2, and the bit goes up before it goes across.

![Coaster, bit parked](images/coaster-end-position.webp)

## 26. Rest machining

**A tray with tighter corners.** Switch on Toolpaths from shapes and Rest machining.

1. Stock 5 × 4 × 0.5. Draw a rectangle from 1, 1 to 4, 3.
2. Click it, then **Pocket**. Cut depth 0.25, bit 1/4" end mill.
3. Tick **Rest machining** and choose the 1/8" end mill.
4. Simulate and play the second file.

The 1/8" bit takes its shape and depth from the pocket. Change the pocket or its bit and the small bit's path is worked out again. Cut the files in order: the 1/4" bit first.

**Look for:** a second toolpath, "Pocket 1 rest", that only visits the four corners. Untick the pocket and it says that it clears the whole pocket; tick it again.

![Tray](images/rest-tray.webp)

## 27. Tiling

**A 56" coat rack on a machine that moves 32".** The job is cut in lengths, called tiles, and you slide the board along between them. Switch on Toolpaths from shapes and Tiling.

1. **Set up** the stock: Width (X) 60, Depth (Y) 9, Thickness 0.75. Tiling **Along X**, Machine travel 32, Align by **Pins**. **OK**.
2. Draw five circles, 1.5 across, at Y 4.5 and X 8, 19, 30, 41 and 52.
3. Draw rectangles from 5, 6.1 to 55, 6.7 and from 2, 1.5 to 58, 7.5.
4. Click each circle, then **Pocket**. Cut depth 0.4. Pocket the long thin rectangle 0.2 deep.
5. Click the outline, then **Profile**. Cut depth `Stock.thickness`. Tick **Tabs**.
6. **Simulate**, then **Save G-code**. You get a file for each tile.

For your own machine, type the distance it can really move. In wood:

1. Set zero and run the files of tile 1. They also drill the pin holes, through the board and into the table under it. How deep is **Into table**.
2. Slide the board by the distance in the CAM panel, until its second pair of holes sits over the first pair in the table. Put pins in. They must be no longer than the CAM panel says.
3. Leave X, Y and Z zero alone and run the files of tile 2.

With **Measure** there are no pin holes: slide the board by the distance shown, along a straight fence. Or set X zero again at a mark that far along the board.

**Look for:** "2 tiles" and the distance to slide under Stock, and a dashed line between the tiles that misses the peg holes. The simulator plays both tiles on the one board, and the groove and outline carry on without a step.

![Second tile](images/coat-rack.webp)

## When something is wrong

Save the job, note the section and the step, and [open an issue](https://github.com/billcr929/BilldCAM/issues) with the `.billd` file. If it could move the machine in a way it shouldn't, don't cut it.
