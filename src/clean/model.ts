// Which file the background remover needs. src-tauri/src/model.rs has the
// address and checks the same size and hash in the installed app.

export const CUTOUT_FILE = {
  /** What it is called where it is published. */
  name: 'BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx',
  bytes: 224_005_088,
  sha256: '5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333',
} as const;
