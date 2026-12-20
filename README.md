# BilldCAM

BilldCAM is free, open-source design and toolpath software for hobby and
small-shop CNC routers. You draw or import a part, choose how to cut it
(pockets, profiles with tabs, V-carving, drilling and more), watch a
simulation of the cut, and save G-code for your machine.

It is made by [I Billd This](https://github.com/billcr929) as a free
alternative to paid sign-making and woodworking CAM programs.

## What BilldCAM stands for

- **Fully open.** Every line of code is public under the Apache License 2.0.
  Anyone can use it, for free, for any purpose, including commercial work.
  There is no paid version and no locked features.
- **Offline.** BilldCAM is a desktop app for Windows, Mac and Linux. It does not
  need an internet connection, an account or a subscription, and it collects no
  usage data. Your projects stay on your computer.
- **Tested before it cuts.** The cutting code is checked by thousands of
  automated tests, including tests that measure the material each toolpath
  actually removes and tests that feed the G-code to real controller software.

## Built on PureCutCNC

BilldCAM is a fork of [PureCutCNC](https://github.com/PureCutCNC/purecutcnc),
created by Franja (Frank) Povazanj. Its toolpath engine, simulation and
post-processors (the parts that decide how your machine moves) come from
PureCutCNC, and BilldCAM keeps them. Thank you, Frank.

PureCutCNC's copyright notices are kept in every file, and the
[NOTICE](NOTICE) file records what BilldCAM took from it. If PureCutCNC helps
you, consider supporting it too.

## What it can do today

BilldCAM currently works the way PureCutCNC does:

- Draw shapes, add text, or import SVG, DXF, PDF, STEP, STL and Vectric files.
- Toolpaths: pocketing (with islands, rest machining and finish passes),
  inside/outside profiles with tabs and lead-ins, V-carving (including
  flat-bottom), drilling (plain, peck and chip-break), 3D roughing and
  finishing of imported models, rotary 4th-axis, and experimental plasma.
- Preview toolpaths in 2D and 3D, and run a material-removal simulation.
- Export G-code for GRBL, grblHAL, LinuxCNC, Mach3, UCCNC, ShopBot and others,
  or convert an existing Vectric, Fusion 360, Mastercam or SheetCAM post.

## What's coming

BilldCAM's own work starts with the drawing side:

- Sketch-style dimensions and constraints you can edit later, plus reference
  dimensions.
- Fillets and chamfers applied to many corners at once that stay editable.
- One-click inlays.
- A bridge from Fusion 360 for sheet-goods projects.

Ideas and bug reports are welcome in
[GitHub Issues](https://github.com/billcr929/BilldCAM/issues).

## Safety

Preview and simulation help you catch mistakes, but they do not guarantee a
job is safe to run. You are responsible for your machine, stock, workholding,
tools, feeds and speeds. Always check a new job with an air cut or in scrap
first. See [PROJECT.md](PROJECT.md) for the engineering safety rules the code
follows.

## For developers

You need Node.js 20 or newer and npm.

```bash
npm install          # install dependencies
npm run dev          # run in a browser at the printed local URL
npm test             # run the automated tests
npm run build        # lint, type-check, test and build
npm run tauri:dev    # run as a desktop app (needs Rust and Tauri's prerequisites)
```

Contributors and AI agents should start at [INDEX.md](INDEX.md). Many of the
developer documents still describe PureCutCNC's own process and will be
updated for BilldCAM over time.

## License

BilldCAM is licensed under the [Apache License 2.0](LICENSE). See
[NOTICE](NOTICE) for attribution, including third-party components.
