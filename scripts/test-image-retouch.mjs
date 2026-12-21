import assert from "node:assert/strict";
import {
  applyRetouch,
  sourcePoint,
} from "../public/js/image-editor/core/retouch.js";

const image = (w, h, color) => ({
  width: w,
  height: h,
  data: new Uint8ClampedArray(
    Array.from({ length: w * h }, () => color).flat(),
  ),
});
const pixel = (im, x, y) => [
  ...im.data.slice((y * im.width + x) * 4, (y * im.width + x) * 4 + 4),
];
const put = (im, x, y, color) => im.data.set(color, (y * im.width + x) * 4);

// Healing keeps the target illumination even when the sampled patch is darker.
const healing = image(64, 32, [120, 140, 160, 255]);
for (let y = 0; y < 32; y++)
  for (let x = 0; x < 22; x++) put(healing, x, y, [50, 70, 90, 255]);
put(healing, 44, 16, [0, 0, 0, 255]);
applyRetouch(healing, {
  kind: "brush",
  radius: 5,
  offset: { x: -32 / 64, y: 0 },
  points: [{ x: 44 / 64, y: 16 / 32 }],
});
assert.deepEqual(pixel(healing, 44, 16), [120, 140, 160, 255]);
assert.deepEqual(
  pixel(healing, 44, 22),
  [120, 140, 160, 255],
  "pixels beyond the brush stay unchanged",
);

const continuous = image(64, 32, [100, 100, 100, 255]);
for (let x = 32; x <= 54; x++) put(continuous, x, 20, [0, 0, 0, 255]);
applyRetouch(continuous, {
  kind: "brush",
  radius: 3,
  offset: { x: 0, y: -12 / 32 },
  points: [
    { x: 32 / 64, y: 20 / 32 },
    { x: 54 / 64, y: 20 / 32 },
  ],
});
assert.ok(
  pixel(continuous, 43, 20)[0] > 85,
  "fast strokes fill the gap between pointer events",
);

const fill = image(8, 4, [0, 0, 0, 255]);
for (let y = 0; y < 4; y++)
  for (let x = 0; x < 8; x++) put(fill, x, y, [x * 25, y * 30, 80, 255]);
const before = new Uint8ClampedArray(fill.data);
applyRetouch(fill, {
  kind: "fill",
  sample: { x: 2 / 8, y: 2 / 4 },
  box: { x: 2 / 8, y: 1 / 4, w: 4 / 8, h: 2 / 4 },
});
assert.deepEqual(
  pixel(fill, 5, 1),
  [...before.slice((1 * 8 + 3) * 4, (1 * 8 + 3) * 4 + 4)],
  "overlapping samples read pre-operation pixels",
);
applyRetouch(fill, {
  kind: "fill",
  sample: { x: 0, y: 0 },
  box: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
});
assert.deepEqual(
  pixel(fill, 4, 2),
  [...before.slice(0, 4)],
  "sample patches at the edge stay inside the image",
);

const transparent = image(20, 20, [10, 20, 30, 255]);
for (let y = 0; y < 20; y++)
  for (let x = 0; x < 10; x++) put(transparent, x, y, [0, 0, 0, 0]);
applyRetouch(transparent, {
  kind: "brush",
  radius: 2,
  offset: { x: -0.5, y: 0 },
  points: [{ x: 0.75, y: 0.5 }],
});
assert.deepEqual(
  pixel(transparent, 15, 10),
  [10, 20, 30, 255],
  "transparent samples do not paint black",
);

for (const rotate of [0, 90, 180, 270])
  for (const flipX of [false, true])
    for (const flipY of [false, true]) {
      const expected = { x: 0.32, y: 0.58 };
      let x = expected.x,
        y = expected.y;
      if (rotate === 90) [x, y] = [1 - y, x];
      if (rotate === 180) [x, y] = [1 - x, 1 - y];
      if (rotate === 270) [x, y] = [y, 1 - x];
      if (flipX) x = 1 - x;
      if (flipY) y = 1 - y;
      const state = {
        rotate,
        flipX,
        flipY,
        width: 200,
        height: 100,
        canvasWidth: 240,
        canvasHeight: 140,
        crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
      };
      const displayed = {
        x: (20 + ((x - 0.1) / 0.8) * 200) / 240,
        y: (20 + ((y - 0.1) / 0.8) * 100) / 140,
      };
      const actual = sourcePoint(displayed, state, 640, 480);
      assert.ok(
        Math.abs(actual.x - expected.x) < 1e-8 &&
          Math.abs(actual.y - expected.y) < 1e-8,
        "coordinate mapping survives rotation, flips, resizing, crop and canvas padding",
      );
      assert.equal(
        sourcePoint({ x: 0, y: 0 }, state, 640, 480),
        null,
        "canvas padding is excluded",
      );
    }

if (process.argv.includes("--fixture")) {
  const { default: sharp } = await import("sharp");
  const fixture = image(256, 192, [36, 75, 112, 255]);
  for (let y = 24; y < 168; y++)
    for (let x = 22; x < 92; x++) put(fixture, x, y, [217, 194, 123, 255]);
  for (let y = 35; y < 160; y++)
    for (let x = 180; x < 240; x++) put(fixture, x, y, [165, 66, 54, 255]);
  for (let y = 90; y < 102; y++)
    for (let x = 135; x < 147; x++) put(fixture, x, y, [0, 0, 0, 255]);
  await sharp(Buffer.from(fixture.data), {
    raw: { width: 256, height: 192, channels: 4 },
  })
    .png()
    .toFile("build/image-editor-retouch-test.png");
}
console.log(
  "PASS: healing color matching, brush continuity, overlapping fill, edges, alpha, and 16 coordinate transforms",
);
