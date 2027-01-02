# Models for the picture clean-up

These scripts made the two files in `src/clean/models`. They are not part of the build; run them again only to change a model.

```
pip install onnx==1.24.0 onnxruntime==1.32.0 numpy
python upscale.py realesr-animevideov3.pth ../../src/clean/models/upscale.onnx
python cutout.py BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx ../../src/clean/models/cutout.onnx.z
```

The inputs are published at:

- https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-animevideov3.pth (BSD 3-Clause)
- https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx (MIT)

`cutout.py` ends by running the published model and ours on the same input and stops if they differ. The published one needs about 7 GB of memory for that.
