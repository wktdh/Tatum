const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Convert a displayed canvas point to the immutable source image coordinates. */
export function sourcePoint(point, state, sourceWidth, sourceHeight) {
  const left = (state.canvasWidth - state.width) / 2;
  const top = (state.canvasHeight - state.height) / 2;
  const localX = (point.x * state.canvasWidth - left) / state.width;
  const localY = (point.y * state.canvasHeight - top) / state.height;
  if (localX < 0 || localX > 1 || localY < 0 || localY > 1) return null;
  const crop = state.crop;
  let x = crop.x + localX * crop.w,
    y = crop.y + localY * crop.h;
  const rotation = (state.rotate + 360) % 360;
  // Undo the post-rotation flips first, then invert the 90° rotation.
  if (state.flipX) x = 1 - x;
  if (state.flipY) y = 1 - y;
  if (rotation === 90) [x, y] = [y, 1 - x];
  else if (rotation === 180) [x, y] = [1 - x, 1 - y];
  else if (rotation === 270) [x, y] = [1 - y, x];
  return {
    x: clamp(x, 0, (sourceWidth - 1) / sourceWidth),
    y: clamp(y, 0, (sourceHeight - 1) / sourceHeight),
  };
}

function pixelIndex(x, y, width, height) {
  return (
    (clamp(Math.round(y), 0, height - 1) * width +
      clamp(Math.round(x), 0, width - 1)) *
    4
  );
}

// Measure only the surrounding ring so the blemish at the center does not
// determine the color correction used by the healing brush.
function ringMean(data, width, height, x, y, radius) {
  const total = [0, 0, 0];
  let weight = 0;
  for (let step = 0; step < 48; step++) {
    const angle = (step * Math.PI) / 24;
    const index = pixelIndex(
      x + Math.cos(angle) * radius,
      y + Math.sin(angle) * radius,
      width,
      height,
    );
    const alpha = data[index + 3] / 255;
    weight += alpha;
    for (let c = 0; c < 3; c++) total[c] += data[index + c] * alpha;
  }
  return total.map((channel) => (weight ? channel / weight : 0));
}

function blend(
  data,
  source,
  targetIndex,
  sourceIndex,
  amount,
  offset = [0, 0, 0],
) {
  // Source-over in straight RGBA; transparent samples never create dark fringes.
  const alpha = (amount * source[sourceIndex + 3]) / 255;
  const targetAlpha = data[targetIndex + 3] / 255;
  const outAlpha = alpha + targetAlpha * (1 - alpha);
  if (!outAlpha) return;
  for (let c = 0; c < 3; c++) {
    const color = clamp(source[sourceIndex + c] + offset[c], 0, 255);
    data[targetIndex + c] =
      (color * alpha + data[targetIndex + c] * targetAlpha * (1 - alpha)) /
      outAlpha;
  }
  data[targetIndex + 3] = outAlpha * 255;
}

/** Replay one repair on source pixels. Samples are frozen before each operation. */
export function applyRetouch(image, operation) {
  const { data, width, height } = image;
  const source = new Uint8ClampedArray(data);
  if (operation.kind === "fill") {
    const box = operation.box;
    const x0 = clamp(Math.round(box.x * width), 0, width - 1);
    const y0 = clamp(Math.round(box.y * height), 0, height - 1);
    const w = Math.min(width - x0, Math.max(1, Math.round(box.w * width)));
    const h = Math.min(height - y0, Math.max(1, Math.round(box.h * height)));
    // Keep the entire sample patch inside the source, including edge selections.
    const sx = clamp(
      Math.round(operation.sample.x * width - w / 2),
      0,
      width - w,
    );
    const sy = clamp(
      Math.round(operation.sample.y * height - h / 2),
      0,
      height - h,
    );
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        blend(
          data,
          source,
          ((y0 + y) * width + x0 + x) * 4,
          ((sy + y) * width + sx + x) * 4,
          1,
        );
      }
    }
    return;
  }
  const radius = Math.max(1, operation.radius);
  const stamps = [];
  const points = operation.points || [];
  // Interpolation makes a fast pointer gesture a continuous stroke.
  for (let index = 0; index < points.length; index++) {
    const end = points[index],
      start = points[index - 1] || end;
    const count = Math.max(
      1,
      Math.ceil(
        Math.hypot((end.x - start.x) * width, (end.y - start.y) * height) /
          Math.max(1, radius * 0.3),
      ),
    );
    for (let step = 1; step <= count; step++) {
      stamps.push({
        x: (start.x + ((end.x - start.x) * step) / count) * width,
        y: (start.y + ((end.y - start.y) * step) / count) * height,
      });
    }
  }
  for (const point of stamps) {
    const sx = point.x + operation.offset.x * width,
      sy = point.y + operation.offset.y * height;
    const targetMean = ringMean(
      source,
      width,
      height,
      point.x,
      point.y,
      radius * 1.15,
    );
    const sampleMean = ringMean(source, width, height, sx, sy, radius * 1.15);
    const correction = targetMean.map(
      (value, channel) => value - sampleMean[channel],
    );
    for (
      let y = Math.max(0, Math.floor(point.y - radius));
      y <= Math.min(height - 1, Math.ceil(point.y + radius));
      y++
    ) {
      for (
        let x = Math.max(0, Math.floor(point.x - radius));
        x <= Math.min(width - 1, Math.ceil(point.x + radius));
        x++
      ) {
        const distance = Math.hypot(x - point.x, y - point.y) / radius;
        if (distance >= 1) continue;
        const sampleX = sx + x - point.x,
          sampleY = sy + y - point.y;
        if (sampleX < 0 || sampleY < 0 || sampleX >= width || sampleY >= height)
          continue;
        const amount = distance <= 0.65 ? 1 : (1 - distance) / 0.35;
        blend(
          data,
          source,
          (y * width + x) * 4,
          pixelIndex(sampleX, sampleY, width, height),
          amount,
          correction,
        );
      }
    }
  }
}
