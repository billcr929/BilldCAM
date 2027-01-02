# BilldCAM add-in for Autodesk Fusion. Copyright BilldCAM contributors, Apache License 2.0.
#
# Adds one button, "Send to BilldCAM". It reads the picked bodies and sketches,
# writes their shape to a .billdparts file on this computer and opens it in
# BilldCAM. It changes nothing in the design and uses no network.
#
# This file only reads. Working out thickness, pockets and holes is BilldCAM's
# job (src/fusion), where it can be tested without Fusion.

import json
import os
import re
import subprocess
import tempfile
import traceback

import adsk.core
import adsk.fusion

VERSION = '1.0.0'
COMMAND_ID = 'billdcamSend'
PANEL_ID = 'SolidScriptsAddinsPanel'
MM = 10.0  # Fusion's API always measures in centimetres
FLAT = 1e-6  # how far a unit vector may be off and still count as square to another
SAME = 1e-4  # cm: two points this close are the same point
STROKE = 1e-4  # cm: how closely a curve with no exact form is followed

_handlers = []  # Fusion drops event handlers Python doesn't hold on to


class Unreadable(Exception):
    """A body that can't be sent, with the reason shown to the user."""


# --- Vectors ----------------------------------------------------------------

def _xyz(p):
    return (p.x, p.y, p.z)


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _unit(a):
    n = _dot(a, a) ** 0.5
    return (a[0] / n, a[1] / n, a[2] / n)


class Frame:
    """A part's own axes: x along its longest straight edge, z out of its biggest flat face."""

    def __init__(self, origin, x, z):
        self.origin, self.x, self.z = origin, x, z
        self.y = _cross(z, x)

    def at(self, p):
        """A Fusion point in this frame, in mm."""
        d = _sub(_xyz(p), self.origin)
        return (_dot(d, self.x) * MM, _dot(d, self.y) * MM, _dot(d, self.z) * MM)


FLAT_FRAME = Frame((0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 0.0, 1.0))


# --- Curves -----------------------------------------------------------------

def _is(obj, name):
    return obj.objectType.endswith('::' + name)


def _near(a, b):
    d = _sub(_xyz(a), _xyz(b))
    return _dot(d, d) <= SAME * SAME


def _xy(frame, p):
    return [round(v, 7) for v in frame.at(p)[:2]]


def _strokes(frame, evaluator):
    ok, first, last = evaluator.getParameterExtents()
    if ok:
        ok, points = evaluator.getStrokes(first, last, STROKE)
    if not ok:
        raise Unreadable('It has a curve that can’t be read')
    return {'t': 'poly', 'p': [_xy(frame, p) for p in points]}


def _nurbs(frame, curve, evaluator, start, end):
    """A spline as it is, or followed closely when it isn't in the plain form."""
    ok, points, degree, knots, rational, weights, periodic = curve.getData()
    plain = ok and not periodic and len(knots) == len(points) + degree + 1
    # An edge can use only part of its curve.
    if plain and start is not None:
        plain = (_near(points[0], start) and _near(points[-1], end)) or (_near(points[0], end) and _near(points[-1], start))
    if not plain:
        return _strokes(frame, evaluator)
    out = {'t': 'nurbs', 'd': degree, 'k': list(knots), 'p': [_xy(frame, p) for p in points]}
    if rational:
        out['w'] = list(weights)
    return out


def curve_out(frame, curve, evaluator, start=None, end=None, middle=None):
    """
    One curve seen from above. `start`, `end` and `middle` are points on an
    edge, which say what part of the curve it uses; a sketch curve has none.
    """
    if _is(curve, 'Line3D'):
        return {'t': 'line', 'a': _xy(frame, start or curve.startPoint), 'b': _xy(frame, end or curve.endPoint)}
    round_one = _is(curve, 'Circle3D') or _is(curve, 'Arc3D')
    if round_one and abs(abs(_dot(_xyz(curve.normal), frame.z)) - 1) < FLAT:
        c, r = _xy(frame, curve.center), curve.radius * MM
        if start is None and _is(curve, 'Arc3D'):
            ok, first, last = evaluator.getParameterExtents()
            if ok:
                ok, middle = evaluator.getPointAtParameter((first + last) / 2)
            if not ok:
                raise Unreadable('It has a curve that can’t be read')
            start, end = curve.startPoint, curve.endPoint
        if start is None or _near(start, end):
            return {'t': 'circle', 'c': c, 'r': r}
        return {'t': 'arc', 'c': c, 'r': r, 'a': _xy(frame, start), 'b': _xy(frame, end), 'm': _xy(frame, middle)}
    if _is(curve, 'NurbsCurve3D'):
        return _nurbs(frame, curve, evaluator, start, end)
    # Ellipses, and circles seen at an angle.
    exact = getattr(curve, 'asNurbsCurve', None)
    if exact is None:
        return _strokes(frame, evaluator)
    return _nurbs(frame, exact, evaluator, start, end)


def _ends(edge):
    """An edge's two ends; none for a ring that has no vertex."""
    a, b = edge.startVertex, edge.endVertex
    return (a.geometry, b.geometry) if a and b else (None, None)


def edge_out(frame, edge):
    return curve_out(frame, edge.geometry, edge.evaluator, *_ends(edge), edge.pointOnEdge)


# --- Bodies -----------------------------------------------------------------

def _normal_at(body, face, point):
    """Which way is out of the body at a point on a face."""
    ok, n = face.evaluator.getNormalAtPoint(point)
    if not ok:
        raise Unreadable('It has a face that can’t be read')
    n = _unit(_xyz(n))
    # Asked of the body itself, rather than trusting how the surface is turned.
    p = _xyz(point)
    step = 1e-3
    ahead = adsk.core.Point3D.create(p[0] + n[0] * step, p[1] + n[1] * step, p[2] + n[2] * step)
    inside = body.pointContainment(ahead) == adsk.fusion.PointContainment.PointInsidePointContainment
    return (-n[0], -n[1], -n[2]) if inside else n


def _frame_of(body):
    flat = [f for f in body.faces if _is(f.geometry, 'Plane')]
    if not flat:
        raise Unreadable('It has no flat face')
    main = max(flat, key=lambda f: f.area)
    z = _normal_at(body, main, main.pointOnFace)
    straight = [e for e in main.edges if _is(e.geometry, 'Line3D')]
    if straight:
        e = max(straight, key=lambda e: e.length)
        x = _sub(_xyz(e.endVertex.geometry), _xyz(e.startVertex.geometry))
    else:
        x = _xyz(main.geometry.uDirection)
    # Exactly square to z.
    k = _dot(x, z)
    x = _unit((x[0] - k * z[0], x[1] - k * z[1], x[2] - k * z[2]))
    return Frame((0.0, 0.0, 0.0), x, z)


def _size_up(body, frame):
    """Move the frame to the corner of the box around the body; returns the box's size in mm."""
    vec = adsk.core.Vector3D.create
    box = adsk.core.Application.get().measureManager.getOrientedBoundingBox(body, vec(*frame.x), vec(*frame.y))
    c = _xyz(box.centerPoint)
    half = (box.length / 2, box.width / 2, box.height / 2)
    frame.origin = tuple(c[i] - half[0] * frame.x[i] - half[1] * frame.y[i] - half[2] * frame.z[i] for i in range(3))
    return [round(v * 2 * MM, 7) for v in half]


def _is_wall(body, face, frame):
    """Is the face straight up and down?"""
    g = face.geometry
    if _is(g, 'Plane'):
        return abs(_dot(_unit(_xyz(g.normal)), frame.z)) < FLAT
    if _is(g, 'Cylinder'):
        return abs(abs(_dot(_unit(_xyz(g.axis)), frame.z)) - 1) < FLAT
    points = [face.pointOnFace] + [e.pointOnEdge for e in face.edges]
    return all(abs(_dot(_normal_at(body, face, p), frame.z)) < 1e-4 for p in points)


def _face_out(body, face, frame):
    """A face that can be seen from above or below, or None for a wall."""
    if _is_wall(body, face, frame):
        return None
    up = _dot(_normal_at(body, face, face.pointOnFace), frame.z)
    flat = _is(face.geometry, 'Plane') and abs(abs(up) - 1) < FLAT
    heights = [frame.at(face.pointOnFace)[2]] + [frame.at(p)[2] for e in face.edges for p in (*_ends(e), e.pointOnEdge) if p]
    return {
        'flat': flat,
        'up': up > 0,
        'z': [round(min(heights), 7), round(max(heights), 7)],
        'edges': [edge_out(frame, e) for e in face.edges if not e.isDegenerate],
    }


def body_out(body, component, root):
    if not body.isSolid:
        raise Unreadable('It isn’t a solid body')
    frame = _frame_of(body)
    size = _size_up(body, frame)
    faces = [_face_out(body, f, frame) for f in body.faces]
    return {
        'name': body.name,
        'component': '' if root else component.name,
        'only': component.bRepBodies.count == 1,
        'material': body.material.name if body.material else '',
        'size': size,
        # body.volume can be 1% off, too loose to check the part against.
        'volume': body.getPhysicalProperties(adsk.fusion.CalculationAccuracy.HighCalculationAccuracy).volume * MM ** 3,
        'faces': [f for f in faces if f],
    }


# --- Sketches ---------------------------------------------------------------

def sketch_out(sketch):
    curves = []
    for c in sketch.sketchCurves:
        if c.isConstruction:
            continue
        g = c.geometry
        curves.append(curve_out(FLAT_FRAME, g, g.evaluator))
    for t in sketch.sketchTexts:
        # Text comes as outlines. Its box is in the sketch's own space; the outlines should be too.
        box = t.boundingBox
        for g in t.asCurves():
            ok, first, _ = g.evaluator.getEndPoints()
            inside = ok and box.minPoint.x - 1 <= first.x <= box.maxPoint.x + 1 and box.minPoint.y - 1 <= first.y <= box.maxPoint.y + 1
            if not inside:
                raise Unreadable('Its text can’t be read. Explode the text and send it again')
            curves.append(curve_out(FLAT_FRAME, g, g.evaluator))
    if not curves:
        raise Unreadable('Nothing is drawn in it')
    return {'name': sketch.name, 'curves': curves}


# --- What to send -----------------------------------------------------------

def _under(occurrence):
    """Every visible body in a component and the components inside it."""
    for b in occurrence.bRepBodies:
        if b.isVisible:
            yield b
    for child in occurrence.childOccurrences:
        yield from _under(child)


def _everything(design):
    root = design.rootComponent
    for b in root.bRepBodies:
        if b.isVisible:
            yield b
    for o in root.occurrences:
        yield from _under(o)


def collect(design, picked, doc_name):
    """The picked bodies, components and sketches (every visible body when nothing is) as one plain dict."""
    bodies, sketches = [], []
    for e in picked:
        if _is(e, 'BRepBody'):
            bodies.append(e)
        elif _is(e, 'Occurrence'):
            bodies.extend(_under(e))
        elif _is(e, 'Sketch'):
            sketches.append(e)
    if not picked:
        bodies = list(_everything(design))
        if not bodies:
            sketches = [s for s in design.rootComponent.sketches if s.isVisible]
    out = {
        'format': 'billdcam-fusion',
        'version': 1,
        'addin': VERSION,
        'name': re.sub(r' v\d+$', '', doc_name),
        'bodies': [],
        'sketches': [],
        'skipped': [],
    }
    done = set()
    root = design.rootComponent
    for b in bodies:
        # A component can be picked along with a body in it.
        where = (b.assemblyContext.fullPathName if b.assemblyContext else '', b.name, b.tempId)
        if where in done:
            continue
        done.add(where)
        part = b.parentComponent
        try:
            out['bodies'].append(body_out(b, part, part.name == root.name and not b.assemblyContext))
        except Unreadable as e:
            out['skipped'].append({'name': b.name if part.name == root.name else part.name, 'reason': str(e)})
    for s in sketches:
        try:
            out['sketches'].append(sketch_out(s))
        except Unreadable as e:
            out['skipped'].append({'name': s.name, 'reason': str(e)})
    return out


# --- Handing it over --------------------------------------------------------

def save(data):
    folder = os.path.join(tempfile.gettempdir(), 'BilldCAM')
    os.makedirs(folder, exist_ok=True)
    name = re.sub(r'[^\w .-]+', '_', data['name']).strip(' .') or 'Fusion'
    path = os.path.join(folder, name + '.billdparts')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    return path


def app_path():
    """Where BilldCAM is. BilldCAM writes this file when it installs the add-in."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'app.json'), encoding='utf-8') as f:
            path = json.load(f)['app']
    except (OSError, ValueError, KeyError):
        return None
    return path if os.path.isfile(path) else None


def hand_over(path):
    """Open the file in BilldCAM. False when BilldCAM can't be found."""
    app = app_path()
    if not app:
        return False
    subprocess.Popen([app, path], cwd=os.path.dirname(app), close_fds=True)
    return True


# --- The button -------------------------------------------------------------

def _ui():
    return adsk.core.Application.get().userInterface


def _failed():
    _ui().messageBox('BilldCAM add-in error:\n\n' + traceback.format_exc(), 'BilldCAM')


class _Send(adsk.core.CommandEventHandler):
    def notify(self, args):
        try:
            app = adsk.core.Application.get()
            doc = app.activeDocument
            design = adsk.fusion.Design.cast(doc.products.itemByProductType('DesignProductType'))
            box = args.command.commandInputs.itemById('parts')
            picked = [box.selection(i).entity for i in range(box.selectionCount)]
            data = collect(design, picked, doc.name)
            if not data['bodies'] and not data['sketches']:
                why = '\n'.join(s['name'] + ': ' + s['reason'] for s in data['skipped'])
                _ui().messageBox(why or 'There is nothing visible to send.', 'BilldCAM')
                return
            path = save(data)
            if not hand_over(path):
                _ui().messageBox('BilldCAM wasn’t found. In BilldCAM, use File > Install Fusion add-in again, or File > Import from Fusion and open:\n\n' + path, 'BilldCAM')
        except Exception:
            _failed()


class _Created(adsk.core.CommandCreatedEventHandler):
    def notify(self, args):
        try:
            box = args.command.commandInputs.addSelectionInput('parts', 'Parts', 'Pick bodies, components or sketches. Leave empty for every visible body.')
            for kind in ('SolidBodies', 'Occurrences', 'Sketches'):
                box.addSelectionFilter(kind)
            box.setSelectionLimits(0, 0)
            args.command.okButtonText = 'Send'
            send = _Send()
            args.command.execute.add(send)
            _handlers.append(send)
        except Exception:
            _failed()


def run(context):
    try:
        ui = _ui()
        _remove(ui)
        button = ui.commandDefinitions.addButtonDefinition(
            COMMAND_ID, 'Send to BilldCAM', 'Open flat parts and sketches in BilldCAM, ready for toolpaths.', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'resources'))
        created = _Created()
        button.commandCreated.add(created)
        _handlers.append(created)
        control = ui.allToolbarPanels.itemById(PANEL_ID).controls.addCommand(button)
        control.isPromoted = True
    except Exception:
        _failed()


def _remove(ui):
    panel = ui.allToolbarPanels.itemById(PANEL_ID)
    control = panel.controls.itemById(COMMAND_ID) if panel else None
    if control:
        control.deleteMe()
    button = ui.commandDefinitions.itemById(COMMAND_ID)
    if button:
        button.deleteMe()


def stop(context):
    try:
        _remove(_ui())
        _handlers.clear()
    except Exception:
        _failed()
