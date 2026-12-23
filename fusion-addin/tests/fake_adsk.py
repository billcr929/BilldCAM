"""
Stands in for Fusion's `adsk` modules so the add-in can run without Fusion.

Only what the add-in uses is here, named as Autodesk's API reference names it.
The shapes are real solids from Open CASCADE (pip install cadquery-ocp), an
unrelated CAD kernel, so faces, edges and splines come out the way a CAD
program makes them. Lengths are centimetres, as in Fusion.

It can't show that Fusion itself behaves as its reference says.
"""

import sys
import types

from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepClass import BRepClass_FaceExplorer, BRepClass_FClassifier
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Bnd import Bnd_Box
from OCP.GCPnts import GCPnts_QuasiUniformDeflection
from OCP.GProp import GProp_GProps
from OCP.GeomAbs import GeomAbs_CurveType as CT, GeomAbs_SurfaceType as ST
from OCP.GeomAPI import GeomAPI_ProjectPointOnSurf
from OCP.GeomConvert import GeomConvert
from OCP.Geom import Geom_TrimmedCurve
from OCP.GeomLProp import GeomLProp_SLProps
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN
from OCP.TopExp import TopExp, TopExp_Explorer
from OCP.TopoDS import TopoDS
from OCP.TopTools import TopTools_IndexedMapOfShape
from OCP.gp import gp_Ax3, gp_Dir, gp_Pnt, gp_Pnt2d, gp_Trsf, gp_Vec


class V:
    def __init__(self, x, y, z):
        self.x, self.y, self.z = x, y, z

    @staticmethod
    def create(x, y, z):
        return V(x, y, z)


def v(p):
    return V(p.X(), p.Y(), p.Z())


class Obj:
    def __init__(self, kind, **kw):
        self.objectType = 'adsk::' + kind
        self.__dict__.update(kw)


class Evaluator:
    def __init__(self, c, first, last):
        self.c, self.first, self.last = c, first, last

    def getParameterExtents(self):
        return True, self.first, self.last

    def getPointAtParameter(self, t):
        return True, v(self.c.Value(t))

    def getEndPoints(self):
        return True, v(self.c.Value(self.first)), v(self.c.Value(self.last))

    def getStrokes(self, a, b, tol):
        q = GCPnts_QuasiUniformDeflection(self.c, tol, a, b)
        return True, [v(q.Value(i + 1)) for i in range(q.NbPoints())]


def nurbs(curve, first, last, evaluator):
    b = GeomConvert.CurveToBSplineCurve_s(Geom_TrimmedCurve(curve, first, last))
    pts = [v(b.Pole(i + 1)) for i in range(b.NbPoles())]
    knots = [b.Knot(i + 1) for i in range(b.NbKnots()) for _ in range(b.Multiplicity(i + 1))]
    weights = [b.Weight(i + 1) for i in range(b.NbPoles())]
    o = Obj('core::NurbsCurve3D', evaluator=evaluator)
    o.getData = lambda: (True, pts, b.Degree(), knots, b.IsRational(), weights, b.IsPeriodic())
    return o


class Edge:
    objectType = 'adsk::fusion::BRepEdge'

    def __init__(self, e):
        self.e = e
        a = BRepAdaptor_Curve(e)
        self.isDegenerate = BRep_Tool.Degenerated_s(e)
        f, l = a.FirstParameter(), a.LastParameter()
        self.evaluator = Evaluator(a, f, l)
        p = GProp_GProps()
        BRepGProp.LinearProperties_s(e, p)
        self.length = p.Mass()
        self.startVertex = types.SimpleNamespace(geometry=v(a.Value(f)))
        self.endVertex = types.SimpleNamespace(geometry=v(a.Value(l)))
        self.pointOnEdge = v(a.Value(f + (l - f) * 0.41))
        t = a.GetType()
        if t == CT.GeomAbs_Line:
            self.geometry = Obj('core::Line3D', startPoint=v(a.Value(f)), endPoint=v(a.Value(l)))
            return
        raw = None if self.isDegenerate else BRep_Tool.Curve_s(e, 0.0, 0.0)
        if raw is None:  # the tip of a cone or the pole of a ball
            self.geometry = None
            return
        n = nurbs(raw, f, l, self.evaluator)
        if t == CT.GeomAbs_Circle:
            c = a.Circle()
            whole = a.Value(f).Distance(a.Value(l)) < 1e-7
            self.geometry = Obj('core::Circle3D' if whole else 'core::Arc3D', center=v(c.Location()), normal=v(c.Axis().Direction()), radius=c.Radius(), asNurbsCurve=n, startPoint=v(a.Value(f)), endPoint=v(a.Value(l)))
        elif t == CT.GeomAbs_Ellipse:
            self.geometry = Obj('core::Ellipse3D', asNurbsCurve=n)
        else:
            self.geometry = n


class Face:
    objectType = 'adsk::fusion::BRepFace'

    def __init__(self, f):
        self.f = f
        s = BRepAdaptor_Surface(f)
        t = s.GetType()
        if t == ST.GeomAbs_Plane:
            pos = s.Plane().Position()
            self.geometry = Obj('core::Plane', normal=v(pos.Direction()), uDirection=v(pos.XDirection()))
        elif t == ST.GeomAbs_Cylinder:
            self.geometry = Obj('core::Cylinder', axis=v(s.Cylinder().Axis().Direction()))
        else:
            self.geometry = Obj('core::Cone' if t == ST.GeomAbs_Cone else 'core::NurbsSurface')
        p = GProp_GProps()
        BRepGProp.SurfaceProperties_s(f, p)
        self.area = p.Mass()
        self.edges = [Edge(e) for e in each(f, TopAbs_EDGE)]
        self.evaluator = self
        self.pointOnFace = self._inside()

    def _inside(self):
        # A point in the face's bounds that isn't in one of its holes.
        s = BRepAdaptor_Surface(self.f)
        u0, u1, w0, w1 = s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()
        for n in (3, 7, 19, 53, 151):
            for i in range(n):
                for j in range(n):
                    u, w = u0 + (u1 - u0) * (i + 0.47) / n, w0 + (w1 - w0) * (j + 0.53) / n
                    if BRepClass_FClassifier(BRepClass_FaceExplorer(self.f), gp_Pnt2d(u, w), 1e-6).State() == TopAbs_IN:
                        return v(s.Value(u, w))
        raise RuntimeError('no point on face')

    def getNormalAtPoint(self, p):
        # The surface's own normal, whichever way the face is turned: the add-in must not rely on more.
        surf = BRep_Tool.Surface_s(self.f)
        u, w = GeomAPI_ProjectPointOnSurf(gp_Pnt(p.x, p.y, p.z), surf).LowerDistanceParameters()
        return True, v(GeomLProp_SLProps(surf, u, w, 1, 1e-9).Normal())


def each(shape, kind):
    m = TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(shape, kind, m)
    cast = TopoDS.Edge_s if kind == TopAbs_EDGE else TopoDS.Face_s
    return [cast(m.FindKey(i + 1)) for i in range(m.Extent())]


INSIDE, HIGH = 0, 2
_ids = iter(range(1, 10**9))


class Body:
    objectType = 'adsk::fusion::BRepBody'

    def __init__(self, name, shape, material='Steel', move=None):
        if move is not None:
            shape = BRepBuilderAPI_Transform(shape, move, True).Shape()
        self.name, self.shape = name, shape
        self.isSolid = self.isVisible = True
        self.material = types.SimpleNamespace(name=material)
        self.assemblyContext = None
        self.tempId = next(_ids)
        self.faces = [Face(f) for f in each(shape, TopAbs_FACE)]

    def getPhysicalProperties(self, accuracy):
        # From a fine mesh: the kernel's own integral is up to 1% off on splines.
        assert accuracy == HIGH
        BRepMesh_IncrementalMesh(self.shape, 3e-3, False, 0.2)
        p = GProp_GProps()
        BRepGProp.VolumeProperties_s(self.shape, p, False, False, True)
        return types.SimpleNamespace(volume=p.Mass())

    def pointContainment(self, p):
        s = BRepClass3d_SolidClassifier(self.shape, gp_Pnt(p.x, p.y, p.z), 1e-7)
        return INSIDE if s.State() == TopAbs_IN else 2


def oriented_box(body, x, y):
    d = gp_Dir(x.x, x.y, x.z).Crossed(gp_Dir(y.x, y.y, y.z))
    t = gp_Trsf()
    t.SetTransformation(gp_Ax3(gp_Pnt(0, 0, 0), d, gp_Dir(x.x, x.y, x.z)))
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(BRepBuilderAPI_Transform(body.shape, t, True).Shape(), box, False, False)
    box.SetGap(0.0)
    a, b = box.CornerMin(), box.CornerMax()
    c = gp_Pnt((a.X() + b.X()) / 2, (a.Y() + b.Y()) / 2, (a.Z() + b.Z()) / 2).Transformed(t.Inverted())
    return types.SimpleNamespace(centerPoint=v(c), length=b.X() - a.X(), width=b.Y() - a.Y(), height=b.Z() - a.Z())


class Bodies(list):
    @property
    def count(self):
        return len(self)


class Component:
    def __init__(self, name, bodies=(), sketches=()):
        self.name, self.bRepBodies, self.sketches, self.occurrences = name, Bodies(bodies), list(sketches), []
        for b in self.bRepBodies:
            b.parentComponent = self


class Occurrence:
    objectType = 'adsk::fusion::Occurrence'

    def __init__(self, component, n=1, children=()):
        self.component, self.name = component, f'{component.name}:{n}'
        self.fullPathName, self.childOccurrences = self.name, list(children)
        self.bRepBodies = component.bRepBodies
        for b in self.bRepBodies:
            b.assemblyContext = self


def design(root):
    return types.SimpleNamespace(rootComponent=root)


def install():
    """Make `import adsk.core` give these stand-ins."""
    adsk, core, fusion = types.ModuleType('adsk'), types.ModuleType('adsk.core'), types.ModuleType('adsk.fusion')
    core.Point3D = core.Vector3D = V
    app = types.SimpleNamespace(measureManager=types.SimpleNamespace(getOrientedBoundingBox=oriented_box))
    core.Application = types.SimpleNamespace(get=lambda: app)
    for name in ('CommandEventHandler', 'CommandCreatedEventHandler'):
        setattr(core, name, type(name, (), {}))
    fusion.PointContainment = types.SimpleNamespace(PointInsidePointContainment=INSIDE)
    fusion.CalculationAccuracy = types.SimpleNamespace(HighCalculationAccuracy=HIGH)
    adsk.core, adsk.fusion = core, fusion
    sys.modules.update({'adsk': adsk, 'adsk.core': core, 'adsk.fusion': fusion})
