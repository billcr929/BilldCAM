// Drawing on a picture for a bug report. Marks are in the picture's own pixels.

export type MarkKind = 'arrow' | 'pen' | 'cover';
export interface Mark {
  readonly kind: MarkKind;
  /** Arrow and cover: where the drag began and ended. Pen: every point. */
  readonly points: readonly (readonly [number, number])[];
}

export interface Picture {
  readonly id: number;
  readonly name: string;
  readonly image: ImageBitmap;
  readonly marks: readonly Mark[];
}

/** Longest side kept: enough to read any screen, and phone photos stay small. */
const MAX_SIDE = 2560;
const RED = '#E5232E';

/** Read a picture file. Only its pixels are kept, so where a photo was taken is not. */
export async function readPicture(file: Blob): Promise<ImageBitmap> {
  const whole = await createImageBitmap(file);
  const scale = MAX_SIDE / Math.max(whole.width, whole.height);
  if (scale >= 1) return whole;
  const small = await createImageBitmap(whole, { resizeWidth: Math.round(whole.width * scale), resizeHeight: Math.round(whole.height * scale), resizeQuality: 'high' });
  whole.close();
  return small;
}

export function drawPicture(canvas: HTMLCanvasElement, image: ImageBitmap, marks: readonly Mark[]): void {
  canvas.width = image.width;
  canvas.height = image.height;
  const g = canvas.getContext('2d')!;
  g.drawImage(image, 0, 0);
  const thick = Math.max(3, Math.max(image.width, image.height) / 300);
  g.lineWidth = thick;
  g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = g.fillStyle = RED;
  for (const { kind, points } of marks) {
    const [x0, y0] = points[0]!;
    const [x1, y1] = points[points.length - 1]!;
    if (kind === 'cover') {
      g.fillStyle = '#000';
      g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      g.fillStyle = RED;
    } else if (kind === 'pen') {
      g.beginPath();
      points.forEach(([x, y]) => g.lineTo(x, y));
      g.stroke();
    } else {
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const head = Math.min(thick * 6, Math.hypot(x1 - x0, y1 - y0));
      const corner = (turn: number) => [x1 - head * Math.cos(angle + turn), y1 - head * Math.sin(angle + turn)] as const;
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x1 - head * 0.7 * Math.cos(angle), y1 - head * 0.7 * Math.sin(angle));
      g.stroke();
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(...corner(0.45));
      g.lineTo(...corner(-0.45));
      g.fill();
    }
  }
}

/** The picture with its marks burnt in: what is under a cover is gone. */
export async function pictureFile({ image, marks }: Picture): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = document.createElement('canvas');
  drawPicture(canvas, image, marks);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('Could not make the picture');
  return new Uint8Array(await blob.arrayBuffer());
}
