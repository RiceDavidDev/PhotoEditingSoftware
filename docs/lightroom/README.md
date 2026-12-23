# How the Lightroom side works

## 1. Edits are a recipe, not pixels

Moving a slider never changes your photo file. It changes a small object of
numbers, `DevelopSettings` in `src/shared/types.ts`: exposure 0.7, contrast 25
and so on. The graphics card replays that recipe each time the photo is drawn.

That one idea explains most of the program:

- **Undo** (`src/lightroom/store.ts`) is a list of earlier recipes.
- **Presets** and **Copy settings** hand one photo's recipe to another, minus the crop.
- **Export** replays the recipe at full size and saves the result as a new file.

Ratings, flags and recipes are saved in
`%APPDATA%\PhotoEditingSoftware\lightroom\catalog.json`. They are filed under
each photo's path, so moving or renaming a photo outside the program loses the
link to its edits.

## 2. Two halves: the main process and the window

Electron runs a program as two parts. The **main process** (`src/main/`) can use
the disk. The **window** (`src/lightroom/`) draws the interface but can't open
files. The window asks through the short list in `src/preload/lightroom.ts`,
and the main process only reads photos inside folders you added.

## 3. Opening a photo (`image/decode.ts`)

A **JPEG or PNG** is already a finished picture, so the browser engine decodes it.

A **RAW** file is what the sensor measured. Each sensor pixel saw only red,
green or blue, and LibRaw works out the two missing colors from the pixels
around it ("demosaicing"). We ask LibRaw for *linear* numbers, where twice the
light is twice the number, in 16 bits instead of a JPEG's 8. That extra room is
why RAW highlights and shadows can be pulled back.

RAW data looks dark at first. The program compares it with the preview the
camera stored in the same file and brightens it to match.

## 4. Drawing with the graphics card (`gpu/`)

A **shader** is a small program that the graphics card runs once per pixel,
thousands at a time. `DEVELOP_SHADER` in `gpu/shaders.ts` is the whole recipe,
in ten numbered steps. Two things to notice:

- **Order matters.** White balance and exposure happen in linear light, because
  that is how real light adds up. Contrast and curves happen in sRGB, which is
  spaced the way eyes see.
- **It works backwards.** For each pixel on screen it asks "where in the photo
  did I come from?" (`gpu/geometry.ts`). Crop, rotate and straighten are all
  answers to that question.

Other pieces worth reading:

| File | Idea |
| --- | --- |
| `gpu/curve.ts` | Joins tone curve points smoothly without overshooting, then bakes a 1024-entry lookup table |
| `gpu/color.ts` | White balance as a matrix, and the color grading wheels |
| `gpu/renderer.ts` | Loads the photo onto the card and passes it the recipe |

## 5. The interface

| Folder | Job |
| --- | --- |
| `library/` | Grid, folders, filters and thumbnails |
| `develop/` | The editing screen: sliders, curve, wheels, crop, histogram |
| `export/` | The export window |
| `ui/` | Parts used in several places |

`adjust()` in `store.ts` changes the recipe while you drag. `commit()` runs when
you let go, and makes the whole drag one undo step.

## 6. Try it: add a slider

A good first change is a "Fade" slider that lifts the blacks:

1. Add `fade: number` to `DevelopSettings` in `shared/types.ts`, and `fade: 0` in `shared/settings.ts`.
2. In `gpu/shaders.ts`, add `uniform float uFade;` and, after step 6, `c = mix(c, 0.15 + c * 0.85, uFade);`.
3. In `gpu/renderer.ts`, add `['uFade', settings.fade]` to `amounts`.
4. In `develop/Panels.tsx`, add `{basic('fade', 'Fade', { min: 0 })}` to a section.

Presets, undo, copy and export pick it up without any more code.

## Shortcuts

| Key | Action |
| --- | --- |
| G, D | Library, Develop |
| Left, Right | Previous, next photo |
| 0 to 5 | Rating |
| P, X, U | Pick, reject, clear flag |
| R | Crop |
| \ | Show the photo before edits |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Ctrl+Shift+C, Ctrl+Shift+V | Copy, paste settings |
| Ctrl+E | Export |

Drag the graph at the top right to adjust tones: its left edge moves Blacks,
then Shadows, Exposure, Highlights and Whites. Double-click a part to reset it.

Scroll to zoom, drag to move around, and double-click the photo to switch
between fitted and close up. Double-click a slider's name to reset it.

## What it doesn't do yet

- Noise reduction, healing, lens corrections and local adjustments.
- TIFF and HEIC files.
- Exports don't keep camera details such as shutter speed.
