# BilldCAM

BilldCAM is a free, open source CAD/CAM program for CNC routers that runs on your own computer, with no account and no internet needed. You sketch on a blank canvas, build the part in 3D, then let BilldCAM suggest the toolpaths and save G-code.

## Status

In testing, not released yet. Sections are switched on one at a time in Settings as they are tried. The toolpaths pass a software safety check, but have not been proven on wood.

The [user guide](guide/README.md) has a small practice project for each section.

## Try it on Windows

Every change is built into a Windows installer by GitHub Actions:

1. Open the [Actions tab](https://github.com/billcr929/BilldCAM/actions/workflows/ci.yml) and click the latest green run.
2. Under **Artifacts**, download **BilldCAM-windows-installer** and unzip it.
3. Run `BilldCAM_x.y.z_x64-setup.exe`. Windows may warn that the publisher is unknown, because the installer is not code-signed yet: click **More info**, then **Run anyway**.

### Mouse

| | 2D | 3D |
|---|---|---|
| Pan | Middle or right drag, or Space + left drag | Middle or right drag |
| Zoom | Wheel (zooms at the cursor) | Wheel |
| Orbit | | Left drag |
| Home view | Home key or the house button | Home key or the house button |

## Bugs, questions and requests

In BilldCAM, choose **Help > Bugs and feedback** (Ctrl+Shift+B). It takes a picture of the window, which you can draw on, and sends it privately with what you wrote. No account needed. You can also [open an issue](https://github.com/billcr929/BilldCAM/issues/new/choose) directly and drag pictures in. Issues are public.

## For developers

BilldCAM is TypeScript (React, three.js) in a [Tauri 2](https://tauri.app) window.

```sh
npm install
npm run dev          # web version at http://localhost:1420
npm test             # unit tests
npm run e2e          # browser smoke tests (after npm run build)
npx tauri dev        # desktop app (needs Rust)
npx tauri build      # installer
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the code is laid out and the rules every change follows.

BilldCAM borrows proven parts from other open source projects, such as the SVG and DXF import, the G-code reader and the Mach3 post-processor definition from [PureCutCNC](https://github.com/PureCutCNC/purecutcnc), and the sketch constraint solver from FreeCAD, and adapts them as needed. Each borrowed part keeps its license and credit in [NOTICE](NOTICE).

Made by Bill for the "I Billd This" channel.

## License

Apache License 2.0. See [LICENSE](LICENSE).
