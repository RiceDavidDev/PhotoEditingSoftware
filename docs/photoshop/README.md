# How the Photoshop side works

This program edits a picture as a stack of layers. All of its code is in
`src/photoshop/`. The best reading order is the order of the sections below.

| Folder | Job |
| --- | --- |
| `model/` | The document, the commands that change it, undo, and the `.layers` file |
| `pixels/` | The maths: blend modes, brush, selections, resizing, flattening |
| `gpu/` | Drawing the document on screen with the graphics card |
| `ui/` | Window, tools, layer list, opening and saving |

## 1. A document is a list of layers (`model/types.ts`)

Each layer has its own pixels, four bytes each: red, green, blue and alpha
(how solid the pixel is). It also has a position, an opacity, a blend mode and
maybe a mask. Layer 0 is at the bottom.

A **mask** is a grey picture on top of a layer: white shows, black hides.
Painting on a mask never changes the layer, so you can always bring pixels back.

A **selection** is the same idea for the whole canvas. It is grey rather than
yes/no so that edges can be soft.

## 2. Blend modes (`pixels/blend.ts`)

A blend mode is a small formula with two inputs: the colour below (`b`) and the
layer's colour (`s`), each from 0 to 1. Multiply is `b * s`, which can only get
darker. Screen is `b + s - b * s`, which can only get lighter. To add a mode,
add its name and formula here and the same formula in `gpu/shaders.ts`.

## 3. Brush strokes (`pixels/brush.ts`)

A stroke is a row of round dabs placed close together. Flow adds up where dabs
overlap. Opacity does not: at 50% opacity, scribbling over the same place never
goes past 50%. That works because the dabs collect in a separate buffer, and
each update starts again from the pixels as they were before the stroke.

## 4. Undo (`model/history.ts`)

A 24 megapixel layer is about 96 MB, so copying it for every step would fill
memory. Instead, a step saves the layer list, which is tiny, and only the 256
pixel tiles a stroke touched. Old steps are dropped after about 1 GB.

## 5. Drawing (`gpu/compositor.ts`)

Each layer is stored on the graphics card. For every frame, the card works out
the visible screen area from the bottom layer up. That is why speed depends on
the window size and not the photo size.

The same flattening also exists on the CPU, in `pixels/composite.ts`. It is
slower but exact, and is used for export, merging and the magic wand.

## 6. From a click to a pixel

1. `ui/viewport.ts` turns the mouse position into an image position.
2. `ui/tools.ts` decides what the current tool does with it.
3. `model/editor.ts` makes the change and records the undo step.
4. The editor announces the change, and the viewport redraws.

Only the editor changes the document. That keeps undo reliable.

## 7. Dragging files in (`ui/workspace.ts`)

Drag pictures from File Explorer onto the window. With a picture open, each file
becomes a new layer, shrunk to fit if it is larger than the canvas. A single one
opens with resize handles around it. Before
anything is open, the first file opens as the picture and the rest become layers.
A `.layers` file always opens as its own document. RAW files need to go through
the Lightroom side first.

To the browser engine, a drop is two events. `dragover` runs while the file
hovers, and must say the drop is allowed. `drop` then hands over the files.

## 8. Content-aware fill (`pixels/contentFill.ts`)

This removes something and fills the gap so it blends into the picture around it.

To use it, select the object with any selection tool, a little loosely, and
click **Content-aware fill**. Two options appear next to the selection tools:

- **Fill edge** also replaces a few pixels around the selection. Raise it if a
  thin outline of the object is left behind.
- **Fill on a new layer** uses all layers as the source and keeps your photo
  untouched underneath.

How it works: every 7 x 7 patch that touches the gap should look like a patch
somewhere else in the picture. The code repeats two steps. *Search* finds the
best lookalike for each patch. *Vote* sets each missing pixel to the average of
what its lookalikes suggest. It starts on a tiny copy of the picture, where the
big shapes are settled, then repeats on larger copies to add detail.

Comparing every patch with every other would take far too long. The search uses
a trick called PatchMatch: if my neighbour found a good match, the spot beside
that match is probably good for me too. A few random guesses do the rest.

The work runs on its own thread (`contentFill.worker.ts`) so the window doesn't
freeze. It can only copy what is already in the picture, so it does well with
grass, sky, walls and water, and poorly with faces or text. If a result looks
wrong, undo and try a different selection or fill it in smaller pieces.

## 9. Resize, rotate and distort (`pixels/transform.ts`, `ui/transformBox.ts`)

Press Ctrl+T, or click **Transform** in the layer list. Then:

| Drag | Result |
| --- | --- |
| A corner | Resize and keep the shape. Hold Shift to stretch freely |
| A side | Stretch in one direction |
| Outside the frame | Rotate. Hold Shift for steps of 15 degrees |
| Inside the frame | Move |
| Ctrl + a corner | Distort, for example to fit a picture onto a sign |
| Ctrl + a side | Skew |
| Alt + a corner or side | Resize from the centre |

Enter applies the change and Escape cancels it.

**One idea covers all of it.** Every one of these changes is described by where
the four corners of the layer end up. From those corners the code works out a
matrix, nine numbers that turn any canvas position back into a position in the
original picture. For each new pixel it asks "where did you come from?" and
reads the colour there.

**Sharp enlarging, clean shrinking.** The answer usually falls between pixels.
When enlarging, a smooth curve through the 16 nearest pixels gives the colour.
When shrinking, many old pixels end up in one new pixel, so they are averaged.
Skipping that is what makes fine detail shimmer.

**Shrinking doesn't lose detail.** A transformed layer remembers its `origin`,
the pixels it had before. The next transform starts from those, so you can
shrink a layer, apply, and enlarge it again. Painting on the layer clears the
origin, because the painted pixels are now the real ones. The origin is not
saved in `.layers` files.

**While you drag**, nothing is recalculated. The graphics card just draws the
layer on the new corners. Apply does the careful version once, also on the
graphics card (`gpu/resample.ts`).

## 10. Working with several layers (`model/editor.ts`)

- **Select more than one:** Ctrl+click layers in the list, or Shift+click for
  everything in between. Move, transform, duplicate, delete, reorder and merge
  then act on all of them. Blend mode and opacity only change the main one.
- **Reorder:** drag a layer up or down the list.
- **Align and space out:** in the options of the Move tool. One layer lines up
  with the canvas, several line up with each other. Spacing needs three or more.
- **Snap:** a moving layer catches on the edges and centres of the canvas and of
  other layers. Pink lines show what it caught on. `snapper` in `ui/tools.ts`
  compares three lines of the moving box with every line of the others.
- **Pick by clicking:** with the Move tool, Ctrl+click the picture to select the
  layer under the mouse.

Alignment uses the visible part of a layer (`contentBounds`) and ignores the
empty area around it.

## Shortcuts

| Key | Action |
| --- | --- |
| V M O L W B E G I H Z | Pick a tool (hover over a tool to see its key) |
| `[` `]` | Smaller or larger brush |
| X, D | Swap colours, reset colours |
| Space + drag | Move around the picture |
| Mouse wheel, Shift + wheel | Zoom, scroll sideways |
| Shift or Alt while selecting | Add to or subtract from the selection |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| Ctrl+J | Copy the layer or the selected part to a new layer |
| Ctrl+Shift+J | Cut the selected part to a new layer |
| Ctrl+T | Resize, rotate or distort |
| Arrow keys, Shift + arrows | Move the layer 1 or 10 pixels (Move tool) |
| Ctrl+E | Merge down, or merge the selected layers |
| Ctrl+] and Ctrl+[ | Move the layer up or down the list |
| Ctrl+A, Ctrl+D, Ctrl+Shift+I | Select all, deselect, invert |
| Alt+Backspace, Delete | Fill, clear |
| Shift+Backspace | Content-aware fill |

## Tests

`tests/photoshop/*.test.ts` check the maths, undo and file format, and run with
Node's built-in test runner: `node --test "tests/photoshop/*.test.ts"`.
`gpu-check.ts` runs in a browser window and compares the graphics card's result
with the CPU's for every blend mode and
for resizing and rotating.

## Not built yet

Layer groups, clipping masks, text, and healing and clone brushes. Colours are 8 bits per channel in sRGB. JPEG and PNG exports
don't carry over camera information such as date and lens.
