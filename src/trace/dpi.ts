// The dots per inch written in a PNG or JPEG, so scans come in at their real size.

/** Null when the file doesn't say, or isn't one of these. */
export function dotsPerInch(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (view.getUint32(0) === 0x89504e47) {
      // PNG: a pHYs block gives dots per metre.
      for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
        const kind = view.getUint32(at + 4);
        if (kind === 0x49444154) return null; // the picture itself: too late for pHYs
        if (kind === 0x70485973) return bytes[at + 16] === 1 ? view.getUint32(at + 8) * 0.0254 : null;
      }
    } else if (view.getUint16(0) === 0xffd8) {
      // JPEG: the JFIF header gives dots per inch or per centimetre.
      for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
        if (bytes[at + 1] === 0xda) return null;
        if (bytes[at + 1] !== 0xe0 || view.getUint32(at + 4) !== 0x4a464946) continue;
        const dots = view.getUint16(at + 12);
        const per = bytes[at + 11];
        return per === 1 ? dots : per === 2 ? dots * 2.54 : null;
      }
    }
  } catch (e) {
    if (e instanceof RangeError) return null; // cut-off file
    throw e;
  }
  return null;
}
