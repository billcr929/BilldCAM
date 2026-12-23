// Resizing arrays of numbers: a triangle filter that averages when it shrinks,
// so nothing is skipped, and blends smoothly when it grows.

/** Resize `channels` interleaved numbers per pixel from w × h to W × H. */
export function resize(src: ArrayLike<number>, w: number, h: number, W: number, H: number, channels = 1): Float32Array {
  const across = weights(w, W);
  const mid = new Float32Array(W * h * channels);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < W; x++) {
      const { from, w: k } = across[x]!;
      for (let c = 0; c < channels; c++) {
        let v = 0;
        for (let i = 0; i < k.length; i++) v += k[i]! * src[(y * w + from + i) * channels + c]!;
        mid[(y * W + x) * channels + c] = v;
      }
    }
  const down = weights(h, H);
  const out = new Float32Array(W * H * channels);
  const row = W * channels;
  for (let y = 0; y < H; y++) {
    const { from, w: k } = down[y]!;
    for (let i = 0; i < k.length; i++) {
      const kv = k[i]!;
      const at = (from + i) * row;
      for (let x = 0; x < row; x++) out[y * row + x]! += kv * mid[at + x]!;
    }
  }
  return out;
}

/** For each new pixel: the first old pixel it takes from, and how much of each from there on. */
function weights(n: number, N: number): { from: number; w: Float32Array }[] {
  const scale = n / N;
  const reach = Math.max(1, scale);
  return Array.from({ length: N }, (_, i) => {
    const centre = (i + 0.5) * scale;
    const from = Math.max(0, Math.floor(centre - reach + 0.5));
    const to = Math.min(n, Math.max(from + 1, Math.floor(centre + reach + 0.5)));
    const w = Float32Array.from({ length: to - from }, (_, k) => Math.max(0, 1 - Math.abs((from + k + 0.5 - centre) / reach)));
    const sum = w.reduce((a, b) => a + b, 0);
    for (let k = 0; k < w.length; k++) w[k] = sum > 0 ? w[k]! / sum : 1 / w.length;
    return { from, w };
  });
}
