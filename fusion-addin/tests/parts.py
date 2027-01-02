"""Parts like the ones people make from sheet goods, built as real solids. Inches in, centimetres out."""

import math

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
from OCP.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.GeomAPI import GeomAPI_PointsToBSpline
from OCP.TColgp import TColgp_Array1OfPnt
from OCP.TopAbs import TopAbs_EDGE
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Elips, gp_Pnt, gp_Trsf, gp_Vec

import fake_adsk as fake

IN = 2.54


def box(x, y, z, w, l, h):
    return BRepPrimAPI_MakeBox(gp_Pnt(x * IN, y * IN, z * IN), w * IN, l * IN, h * IN).Shape()


def rod(x, y, z, d, h):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x * IN, y * IN, z * IN), gp_Dir(0, 0, 1)), d / 2 * IN, h * IN).Shape()


def cut(shape, *tools):
    for t in tools:
        shape = BRepAlgoAPI_Cut(shape, t).Shape()
    return shape


def edges_where(shape, test):
    for e in fake.each(shape, TopAbs_EDGE):
        w = fake.Edge(e)
        if test(w):
            yield e


def fillet(shape, r, test):
    m = BRepFilletAPI_MakeFillet(shape)
    for e in edges_where(shape, test):
        m.Add(r * IN, e)
    return m.Shape()


def chamfer(shape, d, test):
    m = BRepFilletAPI_MakeChamfer(shape)
    for e in edges_where(shape, test):
        m.Add(d * IN, e)
    return m.Shape()


def upright(e):
    a, b = e.startVertex.geometry, e.endVertex.geometry
    return abs(a.x - b.x) + abs(a.y - b.y) < 1e-6 and abs(a.z - b.z) > 1e-6


def at_height(z):
    return lambda e: all(abs(p.z - z * IN) < 1e-6 for p in (e.startVertex.geometry, e.endVertex.geometry, e.pointOnEdge))


def prism(edges, h):
    w = BRepBuilderAPI_MakeWire()
    for e in edges:
        w.Add(e)
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(w.Wire()).Face(), gp_Vec(0, 0, h * IN)).Shape()


def side():
    """Cabinet side: a dado across, a rabbet along the back edge and shelf pin holes."""
    pins = [rod(x, y, 0.35, 0.25, 1) for x in (2, 10) for y in (6, 8, 10, 12)]
    return cut(box(0, 0, 0, 12, 30, 0.75), box(-1, 20, 0.5, 14, 0.75, 1), box(11.5, -1, 0.375, 1, 32, 1), *pins)


def shelf():
    """Rounded corners and a cable hole through it."""
    return cut(fillet(box(0, 0, 0, 24, 11, 0.75), 1, upright), rod(12, 9, -1, 2, 3))


def hinge_plate():
    """Pockets inside pockets, holes with a wider step at the top, and a slot out of one end."""
    b = cut(box(0, 0, 0, 8, 6, 0.5), box(1, 1, 0.3, 4, 4, 1), rod(3, 3, 0.1, 1.5, 1), rod(3, 3, -1, 0.5, 3))
    return cut(b, rod(6.5, 1.5, 0.25, 0.75, 1), rod(6.5, 1.5, -1, 0.25, 3), box(6, 5, -1, 0.5, 2, 3))


def guitar_ish():
    """A spline outline with an elliptical pocket."""
    pts = [(0, 0), (3, -1.2), (6, 0.4), (9, -0.8), (11, 2.5), (8, 5), (5, 3.9), (2, 5.4), (-1, 3), (0, 0)]
    arr = TColgp_Array1OfPnt(1, len(pts))
    for i, (x, y) in enumerate(pts):
        arr.SetValue(i + 1, gp_Pnt(x * IN, y * IN, 0))
    outline = prism([BRepBuilderAPI_MakeEdge(GeomAPI_PointsToBSpline(arr).Curve()).Edge()], 1)
    e = gp_Elips(gp_Ax2(gp_Pnt(5 * IN, 2 * IN, 0.6 * IN), gp_Dir(0, 0, 1), gp_Dir(1, 0.4, 0)), 1.5 * IN, 0.8 * IN)
    return cut(outline, prism([BRepBuilderAPI_MakeEdge(e).Edge()], 1))


def eased_top():
    """Edges rounded over all round the top, and a countersunk hole."""
    b = fillet(box(0, 0, 0, 10, 5, 0.75), 0.125, at_height(0.75))
    cone = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(2 * IN, 2 * IN, 0.55 * IN), gp_Dir(0, 0, 1)), 0.1 * IN, 0.3 * IN, 0.2 * IN).Shape()
    return cut(b, rod(2, 2, -1, 0.2, 3), cone)


def chamfered():
    """Both faces chamfered, so neither flat face is as big as the part."""
    b = box(0, 0, 0, 6, 4, 0.75)
    return chamfer(b, 0.1, lambda e: not upright(e))


def both_sides():
    """A pocket in each face."""
    return cut(box(0, 0, 0, 7, 5, 0.75), box(1, 1, 0.5, 2, 2, 1), box(4, 1, -1, 2, 2, 1.25))


def dado_through_hole():
    """A groove running through a round hole, and two grooves of different depth that cross."""
    b = cut(box(0, 0, 0, 9, 6, 0.75), rod(3, 3, -1, 1.5, 3), box(-1, 2.75, 0.5, 11, 0.5, 1))
    return cut(b, box(6, -1, 0.25, 0.5, 8, 1))


def ball():
    from OCP.BRepPrimAPI import BRepPrimAPI_MakeSphere
    return BRepPrimAPI_MakeSphere(2 * IN).Shape()




def tilted(i):
    """Somewhere awkward in space, different for each part."""
    a, b = gp_Trsf(), gp_Trsf()
    a.SetRotation(gp_Ax1(gp_Pnt(1, 2, 3), gp_Dir(0.3 + i, 1, 0.7 * i - 1)), math.radians(37 + 41 * i))
    b.SetTranslation(gp_Vec(13.7 * i, -5.1, 40 - 9 * i))
    return b.Multiplied(a)
