// Runs the two models with ONNX Runtime, off the main thread and on this
// computer only. The worker does one job and is then thrown away, which gives
// the memory back.

import * as ort from 'onnxruntime-web/wasm';
import runtimeJs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import runtimeWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { Picture } from '../trace/image';
import { CUTOUT_SIZE, cutoutInput, cutoutMask, type Mask } from './cutout';
import cutoutGraph from './models/cutout.onnx.z?url';
import upscaleModel from './models/upscale.onnx?url';
import { upscale } from './upscale';

/** `weights` is the downloaded BiRefNet file, which holds the numbers for our graph. */
export type ToCleaner = { readonly kind: 'cutout'; readonly picture: Picture; readonly weights: ArrayBuffer } | { readonly kind: 'upscale'; readonly picture: Picture };
export type FromCleaner =
  | { readonly kind: 'progress'; readonly part: number }
  | { readonly kind: 'mask'; readonly mask: Mask }
  | { readonly kind: 'picture'; readonly picture: Picture }
  | { readonly kind: 'failed'; readonly error: string };

const reply = (m: FromCleaner, move: Transferable[] = []) => self.postMessage(m, { transfer: move });

async function bytes(url: string): Promise<Response> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r;
}

async function setUp() {
  // WebView2 can't load a worker's own workers, which are the runtime's threads, from the installed
  // app's pages. From a copy in memory it can.
  const code = new Blob([await (await bytes(runtimeJs)).arrayBuffer()], { type: 'text/javascript' });
  ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(code), wasm: new URL(runtimeWasm, self.location.href).href };
  // Threads need a page that is isolated from other sites (see the headers in tauri.conf.json); without that it still works, slower.
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
  // A thread that doesn't start would otherwise leave it waiting for ever.
  ort.env.wasm.initTimeout = 60_000;
}

async function cutOut(picture: Picture, weights: ArrayBuffer): Promise<Mask> {
  const graph = await new Response((await bytes(cutoutGraph)).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const session = await ort.InferenceSession.create(graph, {
    externalData: [{ path: 'weights', data: new Uint8Array(weights) }],
    // Holding on to memory between steps nearly doubles what this model needs.
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
  const size = CUTOUT_SIZE;
  const out = await session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', cutoutInput(picture), [1, 3, size, size]) });
  return cutoutMask(out[session.outputNames[0]!]!.data as Float32Array);
}

async function enlarge(picture: Picture): Promise<Picture> {
  const session = await ort.InferenceSession.create(await (await bytes(upscaleModel)).arrayBuffer());
  return upscale(
    picture,
    async (rgb, w, h) => (await session.run({ in: new ort.Tensor('float32', rgb, [1, 3, h, w]) })).out!.data as Float32Array,
    (part) => reply({ kind: 'progress', part }),
  );
}

self.onmessage = async (e: MessageEvent<ToCleaner>) => {
  try {
    await setUp();
    if (e.data.kind === 'cutout') {
      const mask = await cutOut(e.data.picture, e.data.weights);
      reply({ kind: 'mask', mask }, [mask.data.buffer as ArrayBuffer]);
    } else {
      const picture = await enlarge(e.data.picture);
      reply({ kind: 'picture', picture }, [picture.data.buffer as ArrayBuffer]);
    }
  } catch (err) {
    reply({ kind: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
};
