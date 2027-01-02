"""Real-ESRGAN's realesr-animevideov3 as ONNX, weights unchanged. See README.md.

The network is a plain chain (convolution, PReLU, ..., pixel shuffle) added to
the picture enlarged by repeating pixels, so it is written out directly and
PyTorch isn't needed.
"""

import collections
import pickle
import sys
import zipfile

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def load(path):
    """The tensors in a .pth file. Only the few types it should hold are allowed."""
    z = zipfile.ZipFile(path)
    root = next(n for n in z.namelist() if n.endswith("data.pkl"))[: -len("data.pkl")]

    class Reader(pickle.Unpickler):
        def find_class(self, module, name):
            if (module, name) == ("collections", "OrderedDict"):
                return collections.OrderedDict
            if (module, name) == ("torch._utils", "_rebuild_tensor_v2"):
                return lambda data, at, size, *_: data[at : at + int(np.prod(size))].reshape(size)
            if module == "torch" and name in ("FloatStorage", "HalfStorage"):
                return name
            raise pickle.UnpicklingError(f"{module}.{name}")

        def persistent_load(self, pid):
            _, kind, key, _, _ = pid
            return np.frombuffer(z.read(f"{root}data/{key}"), "<f4" if kind == "FloatStorage" else "<f2").astype("f4")

    return Reader(z.open(root + "data.pkl")).load()["params"]


def convert(tensors):
    nodes, weights, x = [], [], "in"
    for i in sorted({int(k.split(".")[1]) for k in tensors}):
        w = tensors[f"body.{i}.weight"]
        if w.ndim == 4:
            weights += [numpy_helper.from_array(w, f"w{i}"), numpy_helper.from_array(tensors[f"body.{i}.bias"], f"b{i}")]
            nodes.append(helper.make_node("Conv", [x, f"w{i}", f"b{i}"], [f"x{i}"], kernel_shape=[3, 3], pads=[1] * 4))
        else:
            weights.append(numpy_helper.from_array(w.reshape(-1, 1, 1), f"w{i}"))
            nodes.append(helper.make_node("PRelu", [x, f"w{i}"], [f"x{i}"]))
        x = f"x{i}"
    weights.append(numpy_helper.from_array(np.array([1, 1, 4, 4], "f4"), "scales"))
    nodes += [
        helper.make_node("DepthToSpace", [x], ["detail"], blocksize=4, mode="CRD"),
        helper.make_node("Resize", ["in", "", "scales"], ["base"], mode="nearest", coordinate_transformation_mode="asymmetric", nearest_mode="floor"),
        helper.make_node("Add", ["detail", "base"], ["out"]),
    ]
    ends = [helper.make_tensor_value_info(n, TensorProto.FLOAT, [1, 3, h, w]) for n, h, w in (("in", "h", "w"), ("out", "H", "W"))]
    m = helper.make_model(helper.make_graph(nodes, "upscale", ends[:1], ends[1:], weights), opset_imports=[helper.make_opsetid("", 17)])
    m.ir_version = 8
    onnx.checker.check_model(m)
    return m


if __name__ == "__main__":
    onnx.save(convert(load(sys.argv[1])), sys.argv[2])
