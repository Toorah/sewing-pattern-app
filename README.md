# Klothdraft

Draft and fit your sewing patterns in your browser.

Draw or trace the pieces of a pattern in 2D, sew them together, and see the garment hang on a mannequin with your measurements. Then print the pattern at full size.

**Open the app: https://toorah.github.io/klothdraft/**

![The pieces of a dress on the left, the same dress on a mannequin on the right](docs/klothdraft.webp)

Klothdraft is free and open source. There is nothing to install and no account. It is based on [Atelier 3D](https://github.com/AtelierForAll/Atelier3d) by AtelierForAll.

## What you need

- **A browser with WebGPU** for the 3D view: a current version of Chrome or Edge, or Safari 26 or later. In other browsers, drafting still works.
- **A computer or a tablet.** Tablets get larger buttons and are held sideways. A pen is supported.

> [!IMPORTANT]
> The 3D fit has not been compared with real garments yet. Sew a test garment before you cut good fabric.

## What it does

**Drafting**
- Pieces with straight and curved edges, drawn in centimetres, with the length of each edge shown
- Rotate and scale pieces, also by typing the length an edge should have
- Mirrored pieces that stay linked, and optional snapping
- Seam allowance, darts, knife pleats, notches and grainlines, each switched on when needed
- Stay tape on edges that should not stretch, such as a waist
- Lines inside a piece, to sew a pocket to, cut out as a hole, open as a slit or sew as a waist dart

**Tracing an existing pattern**
- Show a PDF, SVG or image behind the pieces and set its real size
- Join the pages of a tiled PDF pattern
- Turn the outlines in a PDF into pieces, or follow a curve by tapping points along it

**Fitting in 3D**
- Female and male mannequins, set by bust, waist, hips, height, shoulder width, back length, arm length, inside leg, neck, upper arm and thigh
- Eight built-in fabrics, and your own with weight, stretch, stiffness and a photo
- Layers of fabric that rest on each other
- Buttons, zippers and ties that open and close
- Pins that hold a piece in place in 3D
- Layers that decide which piece goes over which, with groups that can be hidden, locked or turned off
- A view of tight and loose areas, and a tool to pull the cloth
- Pressure inside closed shapes, such as a pillow

**Saving and sharing**
- Print at full size as a PDF, with a page overlap for gluing
- Project files, SVG export and pictures of the 3D view
- A library with presets and your own patterns
- A link that holds the whole pattern
- Edit on a tablet and see the garment on a computer in the same network

## First steps

1. Choose **File > New project** and open a preset.
2. Press **Simulate** (`Space`) to sew the garment on the mannequin. Press it again to pause.
3. Enter measurements under **Mannequin** in the side panel.
4. Select a piece and turn on **Edit points** (`Shift+V`) to change its shape. This resets the garment, so press **Simulate** again.
5. Choose **File > Print pattern at full size**.

To trace a pattern, choose **File > Import Reference**. With the **Reference** tool (`R`), draw a line over a known length and enter that length. Then draw over it, or use **Make pieces** if the PDF contains lines and not a scan.

To join two edges, choose **Sew** (`S`) and pick one after the other. They can belong to the same piece, such as the two sides of a sleeve. With **Several edges**, a row of connected edges is sewn as one, such as both halves of a split curve to a single edge. A piece sewn to itself starts as a tube; turn off **Start rolled up** in its details to let it start open.

For trousers, choose **Left leg** or **Right leg** under **Place on body**. The first piece goes in front of the leg and the second behind it; to put a piece behind it yourself, choose **Back** before the leg. A leg in one piece goes around it.

To cut a piece in two, draw a line across it with the **Inner line** tool (`B`), from edge to edge, and choose **Cut in two** or **Cut and sew**. Seams on the piece stay sewn. To open a slit instead, choose **Slit** for a line that lies inside the piece or starts at one edge.

## Controls

| | Mouse | Pen | Fingers |
| --- | --- | --- | --- |
| **2D** | Click and drag to draw and edit, wheel to zoom, middle-drag or Alt-drag to pan | Draws and edits | One moves the view, two move and zoom |
| **3D** | Drag to turn, wheel to zoom, middle-drag to pan, Alt-drag to pull cloth | Moves pieces, pulls cloth, turns the view elsewhere | One turns the view, two move and zoom |

On a tablet, **Pen editing** in the top bar switches to **Finger editing**, which lets one finger edit like the pen. On a computer, **Help > Keyboard shortcuts** lists every key.

## Privacy

No cookies, advertising or tracking. Patterns and measurements stay on your device unless you send them somewhere yourself. **Help > Privacy and cookies** in the app has the details.

Browsers can delete stored data, so keep a copy of important work with **File > Save project**.

## Development

Klothdraft is written in TypeScript and built with Vite, without a UI framework. CI uses Node 22.

```bash
npm install
npm run dev      # start the app locally
npm test         # run the tests
npm run build    # check types and build into dist/
```

| Folder | |
| --- | --- |
| `src/pattern` | Pieces, seams, marks, presets, SVG and PDF |
| `src/sim` | Cloth simulation, mannequin and 3D view |
| `src/ui` | 2D editor, panels and dialogs |
| `src/project` | Saving, share links and device linking |
| `src/fabric` | Built-in and own fabrics |
| `public/shaders` | WebGPU shaders |
| `server` | Small server that helps a tablet and a computer find each other, see [its readme](server/README.md) |

- **Settings:** the name, address, contact and pairing server of the app are in `.env`. Change them if you host your own copy.
- **Colours:** all colours, fonts and sizes are in `src/theme.css`, except the seam colours in `src/pattern/seamColors.ts`.
- **Presets:** add one to `PRESETS` in `src/pattern/presets.ts`, then run `scripts/preset_pictures.mjs` for its picture.
- **What's new:** changes that users notice get a line in `src/changes.ts`.
- **Publishing:** the "Deploy to GitHub Pages" workflow is started by hand.

## Credits

- **[Atelier 3D](https://github.com/AtelierForAll/Atelier3d)** by AtelierForAll (Apache License 2.0) is the app that Klothdraft started from. Files changed since then in `src`, `public` and `scripts` say so at the top, and this readme was rewritten for Klothdraft.
- **[Neural Deformable Optimizer (NeDO)](https://github.com/zhojyu/nedo)** by Jingyu Zhou, Chenyang Zhou, Junjie Cao, Miles Macklin and Anka He Chen (Apache License 2.0): the cloth simulation is a WebGPU port of it, and uses its trained weights (`public/weights.bin`) and cloth energy formulation.
- **[MakeHuman / MPFB2](https://github.com/makehumancommunity/mpfb2)** (CC0 1.0): the mannequins in `public/avatars` are made from its base mesh and targets.
- **[PDF.js](https://github.com/mozilla/pdf.js)** (Apache License 2.0) reads PDF pages. It includes image decoders (BSD, MIT, Apache 2.0), character maps (BSD) and the fonts Foxit (BSD) and Liberation Sans (GPL 2 with font exceptions).
- **[jsQR](https://github.com/cozmo/jsQR)** (Apache License 2.0) and **[uqr](https://github.com/unjs/uqr)** (MIT) read and draw the codes for linking devices.
- **[Archivo](https://github.com/Omnibus-Type/Archivo)**, **[Hanken Grotesk](https://github.com/marcologous/hanken-grotesk)** and **[IBM Plex Sans](https://github.com/IBM/plex)** (SIL Open Font License 1.1) are the interface fonts.

The build puts these licence texts in `licenses.txt` next to the app.

## License

[Apache License 2.0](LICENSE)
