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
thousands at a time. There are two of them in `gpu/shaders.ts`, run in turn:

1. `RESOLVE_SHADER` fetches each pixel from the photo and removes noise.
2. `DEVELOP_SHADER` applies the rest of the recipe, in numbered steps.

Splitting them keeps sliders quick. Noise reduction is the slow part, and its
result is reused until you change it, zoom or crop. Two things to notice:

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

### Noise reduction

Noise is random, so averaging pixels cancels it out, but averaging everything
would blur the photo. Each pixel is averaged only with neighbors that look like
the same surface. How different two pixels may be and still count as "the same"
depends on how noisy the photo is, which `measureNoise()` works out when the
photo opens. That is why the same slider value suits a clean photo and a grainy
one. Color noise is handled separately and more strongly, because eyes barely
notice when color is softened.

### Masks

A mask is a shape plus its own small set of sliders. For each pixel the shader
works out how strongly the shape covers it, from 0 to 1, and adds that share of
the mask's sliders to the main ones. Mask positions are stored relative to the
original file, so they stay on their subject when you crop or turn the photo.
The code is in `maskAt()` in `gpu/shaders.ts` and `develop/MaskOverlay.tsx`.

**Painted masks.** The recipe stores each brush stroke as a list of points plus a
size, a softness, and whether it erases. The graphics card draws the strokes, in
order, into a black and white picture of the photo: white is inside the mask.
Each new stroke keeps the brighter of itself and what was there, so crossing
your own stroke doesn't build up a ridge. An erasing stroke multiplies what is
there toward black. Finished strokes are kept in a cached picture, so while you
paint only the newest stroke is redrawn. The code is in `develop/PaintLayer.tsx`
and `paint()` in `gpu/renderer.ts`.

### Healing

Each healed spot stores the path you painted, its size, and how far away its
replacement comes from. Healing happens in three steps:

1. **Choose a clean area.** `findSource()` in `gpu/paths.ts` tries 80 places
   around the mark. The best one has an edge that looks like the mark's own
   surroundings, and nothing odd inside. You can drag it elsewhere.
2. **Copy it over the mark.** On its own this would show as a patch, because the
   light is never quite the same in two places.
3. **Blend it in.** The shader measures the color difference all around the edge,
   spreads it smoothly across the inside, and adds it to the copy. The copy then
   matches exactly at the edge, so no seam shows.

This runs on the photo in memory, before any other setting, so masks, noise
reduction, and curves all work on the healed photo. Your file is never changed.

### Auto and the white balance picker

Both are in `develop/auto.ts`. **Auto** draws a tiny copy of the photo, looks at
how its brightness is spread, and sets the Light sliders in three rounds. The
**picker** tries many temperature and tint pairs and keeps the one that turns
the spot you clicked gray.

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

Presets, undo, copy and export pick it up without any more code. Photos you
already edited get the default from step 1.

## Shortcuts

| Key | Action |
| --- | --- |
| G, D | Library, Develop |
| Left, Right | Previous, next photo |
| 0 to 5 | Rating |
| P, X, U | Pick, reject, clear flag |
| R, M, H | Crop, masks, heal |
| [ and ] | Smaller or bigger brush |
| Alt while painting a mask | Erase instead |
| Space while painting | Move the photo |
| Delete, while healing | Remove the selected spot |
| J | Show clipping: red has lost highlight detail, blue has lost shadow detail |
| O | Show the area a mask covers |
| \ | Show the photo before edits |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Ctrl+Shift+C, Ctrl+Shift+V | Copy, paste settings |
| Ctrl+E | Export |

Drag the histogram at the top right to adjust tones. Each part is labeled with
the slider it moves: Blacks on the left,
then Shadows, Exposure, Highlights and Whites. Double-click a part to reset it.

Drop photos or folders anywhere on the window to add them.

Scroll to zoom, drag to move around, and double-click the photo to switch
between fitted and close up. Double-click a slider's name to reset it.

## What it doesn't do yet

- Masks found by subject, such as "select sky" or "select person".
- Automatic lens corrections. The Lens and perspective sliders are set by hand.
- TIFF and HEIC files.
- Exports don't keep camera details such as shutter speed.
