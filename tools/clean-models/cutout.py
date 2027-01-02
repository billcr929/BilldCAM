"""BiRefNet lite's graph, rearranged to need far less memory, without its weights.

See README.md. Three things happen to the published ONNX file:

1. Its 20 deformable convolutions were exported as gathers that hold every
   sample of every kernel position at once, several times over. Each becomes
   one GridSample and 1 x 1 convolution per kernel row, added up.
2. Everything that doesn't depend on the picture or the weights is worked out.
3. The weights are left in the published file: each tensor here says where in
   that file its numbers are.
"""

import gzip
import os
import shutil
import sys
import tempfile

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper


def rearrange(m):
    g = m.graph
    dims = {i.name: list(i.dims) for i in g.initializer}
    values = {n.output[0]: numpy_helper.to_array(n.attribute[0].t) for n in g.node if n.op_type == "Constant"}
    added, instead, drop = [], {}, set()

    for last in [n for n in g.node if n.name.endswith("atrous_conv/Add_3")]:
        prefix = last.name[: -len("Add_3")]
        own = {n.name[len(prefix) :]: n for n in g.node if n.name.startswith(prefix)}
        conv = lambda part: next(n for n in own.values() if n.op_type == "Conv" and part in n.input[1])
        offsets, strength, weight = conv("offset_conv"), conv("modulator_conv"), conv("regular_conv").input[1]
        x, mask = offsets.input[0], own["Mul"].output[0]
        # Where each kernel position looks before the offsets move it: 1, 1, k * k, 2, height, width.
        _, _, kk, _, hh, ww = values[prefix + "Constant_2_output_0"].shape
        k = round(kk**0.5)
        pad = k // 2
        out_channels, channels = dims[weight][:2]
        keep = {offsets.name, strength.name, own["Sigmoid"].name, own["Mul"].name, own["Constant"].name}
        drop |= {n.name for n in own.values()} - keep

        nodes, tag = [], prefix.strip("/").replace("/", ".")

        def const(a, kind="i8"):
            name = f"{tag}c{len(added)}"
            added.append(numpy_helper.from_array(np.array(a, kind), name))
            return name

        def node(op, *inputs, **attributes):
            name = f"{tag}n{len(nodes)}"
            nodes.append(helper.make_node(op, list(inputs), [name], name=name, **attributes))
            return name

        def cut(what, start, end, axis):
            return node("Slice", what, const([start]), const([end]), const([axis]))

        # GridSample counts from -1 to 1 across the picture.
        across = ((np.arange(ww)[None] + np.arange(k)[:, None] - pad) * 2 / (ww - 1) - 1).reshape(k, 1, 1, ww)
        total = None
        for r in range(k):
            down = ((np.arange(hh) + r - pad) * 2 / (hh - 1) - 1).reshape(1, 1, hh, 1)
            row = node("Reshape", cut(offsets.output[0], 2 * r * k, 2 * (r + 1) * k, 1), const([k, 2, hh, ww]))
            gy = node("Add", node("Mul", cut(row, 0, 1, 1), const(2 / (hh - 1), "f4")), const(down, "f4"))
            gx = node("Add", node("Mul", cut(row, 1, 2, 1), const(2 / (ww - 1), "f4")), const(across, "f4"))
            grid = node("Transpose", node("Concat", gx, gy, axis=1), perm=[0, 2, 3, 1])
            grid = node("Reshape", grid, const([1, k * hh, ww, 2]))
            s = node("GridSample", x, grid, mode="bilinear", padding_mode="zeros", align_corners=1)
            s = node("Mul", s, node("Reshape", cut(mask, r * k, (r + 1) * k, 1), const([1, 1, k * hh, ww])))
            s = node("Reshape", s, const([1, channels * k, hh, ww]))
            w = node("Reshape", cut(weight, r, r + 1, 2), const([out_channels, channels * k, 1, 1]))
            y = node("Conv", s, w, kernel_shape=[1, 1])
            total = y if total is None else node("Add", total, y)
        nodes[-1].output[0] = last.output[0]
        instead[last.name] = nodes

    old = list(g.node)
    del g.node[:]
    for n in old:
        g.node.extend(instead.get(n.name, [] if n.name in drop else [n]))
    g.initializer.extend(added)


def work_out(m, weights, folder):
    """Fold constants with the weights held back as inputs, so nothing made from them ends up in our file."""
    g = m.graph
    held = [i for i in g.initializer if i.name in weights]
    rest = [i for i in g.initializer if i.name not in weights]
    del g.initializer[:]
    g.initializer.extend(rest)
    g.input.extend(helper.make_tensor_value_info(i.name, i.data_type, list(i.dims)) for i in held)
    path = os.path.join(folder, "held.onnx")
    onnx.save(m, path)
    o = ort.SessionOptions()
    o.log_severity_level = 3
    o.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    o.optimized_model_filepath = os.path.join(folder, "folded.onnx")
    ort.InferenceSession(path, o, providers=["CPUExecutionProvider"])
    return onnx.load(o.optimized_model_filepath)


def point_at(m, weights, published):
    """Make each weight a reference into the published file, by position."""
    g = m.graph
    used = {i for n in g.node for i in n.input}
    picture = [i for i in g.input if i.name not in weights]
    del g.input[:]
    g.input.extend(picture)
    for name, w in weights.items():
        if name not in used:
            continue
        t = TensorProto(name=name, data_type=w.data_type, dims=w.dims)
        data = w.raw_data
        if len(data) < 256:
            t.raw_data = numpy_helper.to_array(w).tobytes()
        else:
            at = published.find(data)
            assert at > 0, name
            t.data_location = TensorProto.EXTERNAL
            for key, value in (("location", "weights"), ("offset", at), ("length", len(data))):
                t.external_data.add(key=key, value=str(value))
        g.initializer.append(t)


def tidy(m):
    g = m.graph
    del g.value_info[:]
    keep = [o for o in m.opset_import if o.domain == ""]
    del m.opset_import[:]
    m.opset_import.extend(keep)
    ends = {i.name for i in g.input} | {""}
    names = {}
    short = lambda n: n if n in ends else names.setdefault(n, f"t{len(names):x}")
    for n in g.node:
        n.name = n.doc_string = ""
        n.input[:] = [short(i) for i in n.input]
        n.output[:] = [short(o) for o in n.output]
    for i in g.initializer:
        i.name = short(i.name)
    g.output[0].name = short(g.output[0].name)


def answer(path, x):
    o = ort.SessionOptions()
    o.enable_cpu_mem_arena = False
    s = ort.InferenceSession(path, o, providers=["CPUExecutionProvider"])
    return 1 / (1 + np.exp(-s.run(None, {s.get_inputs()[0].name: x})[0]))


if __name__ == "__main__":
    source, target = sys.argv[1:]
    published = open(source, "rb").read()
    model = onnx.load_from_string(published)
    weights = {i.name: i for i in onnx.load_from_string(published).graph.initializer}
    rearrange(model)
    with tempfile.TemporaryDirectory() as folder:
        model = work_out(model, weights, folder)
        point_at(model, weights, published)
        tidy(model)
        ours = os.path.join(folder, "cutout.onnx")
        onnx.save(model, ours)
        shutil.copy(source, os.path.join(folder, "weights"))
        yy, xx = np.mgrid[-1:1:1024j, -1:1:1024j]
        disc = np.where(xx**2 + yy**2 < 0.3, 1.5, -1) + 0.2 * np.sin(9 * xx)
        x = np.stack([disc, -0.5 * disc, yy])[None].astype("f4")
        off = np.abs(answer(source, x) - answer(ours, x)).max()
        print("largest difference", off)
        assert off < 1e-3
        with open(ours, "rb") as f, open(target, "wb") as raw, gzip.GzipFile("", "wb", 9, raw, mtime=0) as z:
            shutil.copyfileobj(f, z)
