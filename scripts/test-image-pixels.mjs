import assert from 'node:assert/strict';
import { processPixels } from '../public/js/image-editor/core/pixels.js';

function image(width, height, pixels) {
  return { width, height, data: new Uint8ClampedArray(pixels) };
}

const neutral = image(2, 1, [40, 90, 180, 0, 220, 120, 15, 137]);
assert.deepEqual([...processPixels(neutral)], [...neutral.data], 'neutral controls preserve all channels');

const exposure = processPixels(image(1, 1, [64, 80, 100, 91]), { exposure: 1 });
assert.deepEqual([...exposure], [128, 160, 200, 91], 'one stop doubles RGB and preserves alpha');

const flat = image(3, 3, Array.from({ length: 9 }, () => [100, 100, 100, 255]).flat());
const sharpenedFlat = processPixels(flat, { sharpen: 100 });
assert.deepEqual([...sharpenedFlat], [...flat.data], 'sharpening leaves a uniform image unchanged');

const edge = image(3, 1, [0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
const sharpenedEdge = processPixels(edge, { sharpen: 100 });
assert.ok(sharpenedEdge[0] < edge.data[0] + 1, 'dark edge does not brighten');
assert.ok(sharpenedEdge[4] > edge.data[4], 'edge contrast increases around a gradient');
assert.deepEqual([sharpenedEdge[3], sharpenedEdge[7], sharpenedEdge[11]], [255, 255, 255], 'sharpening preserves alpha');

console.log('Image pixel processing tests passed.');
