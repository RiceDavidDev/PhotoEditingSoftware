# Photo Editing Software

Two desktop programs that share one project:

| Program | Open it with | What it does |
| --- | --- | --- |
| Lightroom side | `Start Lightroom side.bat` | Photo library, RAW, TIFF and HEIC files, HDR and panorama merging, light and color, curves, noise reduction, subject and sky masks, healing, lens correction, crop, presets, batch export |
| Photoshop side | `Start Photoshop side.bat` | Layers, masks, brushes, selections, blend modes |

**Edit in layers** on the Lightroom side opens a finished copy of the photo in the Photoshop side.

## First run

1. Install the LTS version of [Node.js](https://nodejs.org/en/download). It runs the tools that build the programs.
2. Double-click either `.bat` file. The first run downloads the project's packages, which can take a few minutes.

To run from a terminal instead: `npm install`, `npm run build`, then `npm run start:lightroom` or `npm run start:photoshop`.
While changing the code, `npm run dev:lightroom` or `npm run dev:photoshop` reloads the window as you save.

`npm test` runs the tests and `npm run typecheck` checks the types.

## Where things are

| Folder | Job |
| --- | --- |
| `src/main/` | Starts each program and does everything that touches the disk |
| `src/preload/` | The short list of things a window may ask the main process to do |
| `src/windows/` | The page each program opens |
| `src/lightroom/` | The Lightroom side: [how it works](docs/lightroom/README.md) |
| `src/photoshop/` | The Photoshop side: [how it works](docs/photoshop/README.md) |
| `src/shared/` | Types and settings used by more than one of the above |
