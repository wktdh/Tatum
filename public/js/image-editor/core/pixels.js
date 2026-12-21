/** Apply non-destructive color and detail controls to ImageData pixels. */
export function processPixels(imageData, adjustments = {}) {
  const { width, height, data } = imageData;
  const output = new Uint8ClampedArray(data);
  const exposure = 2 ** Number(adjustments.exposure || 0);
  const brightness = Number(adjustments.brightness || 0) * 2.55;
  const contrastValue = Number(adjustments.contrast || 0);
  const contrast = (259 * (contrastValue + 255)) / (255 * (259 - contrastValue));
  const saturation = 1 + Number(adjustments.saturation || 0) / 100;
  const temperature = Number(adjustments.temperature || 0) * 0.55;
  const tint = Number(adjustments.tint || 0) * 0.45;
  const highlights = Number(adjustments.highlights || 0) / 100;
  const shadows = Number(adjustments.shadows || 0) / 100;

  for (let index = 0; index < data.length; index += 4) {
    const luminance = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
    const highlightWeight = Math.max(0, (luminance - 128) / 127);
    const shadowWeight = Math.max(0, (128 - luminance) / 128);
    const detail = highlights * highlightWeight * 100 + shadows * shadowWeight * 100;
    let red = (data[index] - 128) * contrast + 128 + brightness + detail;
    let green = (data[index + 1] - 128) * contrast + 128 + brightness + detail;
    let blue = (data[index + 2] - 128) * contrast + 128 + brightness + detail;
    const gray = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    red = (gray + (red - gray) * saturation) * exposure + temperature + tint;
    green = (gray + (green - gray) * saturation) * exposure - tint;
    blue = (gray + (blue - gray) * saturation) * exposure - temperature;
    output[index] = red;
    output[index + 1] = green;
    output[index + 2] = blue;
    output[index + 3] = data[index + 3];
  }

  const sharpen = Math.max(0, Math.min(1, Number(adjustments.sharpen || 0) / 100));
  if (sharpen === 0 || width === 0 || height === 0) return output;
  const source = output;
  const sharpened = new Uint8ClampedArray(output);
  const neighbors = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        let laplacian = 0;
        for (const [dx, dy] of neighbors) {
          const neighborX = Math.max(0, Math.min(width - 1, x + dx));
          const neighborY = Math.max(0, Math.min(height - 1, y + dy));
          const neighborIndex = (neighborY * width + neighborX) * 4 + channel;
          laplacian += source[index + channel] - source[neighborIndex];
        }
        sharpened[index + channel] = source[index + channel] + laplacian * sharpen;
      }
    }
  }
  return sharpened;
}
