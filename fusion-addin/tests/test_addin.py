"""
Runs the add-in on real solids, without Fusion. See fake_adsk.py.

    pip install -r fusion-addin/tests/requirements.txt
    python fusion-addin/tests/test_addin.py            check
    python fusion-addin/tests/test_addin.py --update   rewrite the sample file

The sample it checks against, src/fusion/samples/parts.billdparts, is what
BilldCAM's own tests read, so both halves are tested on the same parts.
"""

import json
import os
import sys
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path[:0] = [HERE, os.path.join(HERE, '..', 'BilldCAM')]

import fake_adsk as fake

fake.install()

import BilldCAM as addin
import parts

SAMPLE = os.path.join(HERE, '..', '..', 'src', 'fusion', 'samples', 'parts.billdparts')


def build():
    def comp(i, name, shape, material='Plywood'):
        return fake.Component(name, [fake.Body('Body1', shape, material, parts.tilted(i))])

    parts_of = [
        comp(1, 'Side', parts.side()),
        comp(2, 'Shelf', parts.shelf()),
        comp(3, 'Hinge plate', parts.hinge_plate(), 'MDF'),
        comp(4, 'Body blank', parts.guitar_ish(), 'Maple'),
        comp(5, 'Eased top', parts.eased_top()),
        comp(6, 'Chamfered', parts.chamfered()),
        comp(7, 'Both sides', parts.both_sides()),
        comp(8, 'Grooves', parts.dado_through_hole()),
        comp(9, 'Ball', parts.ball()),
    ]
    root = fake.Component('Cabinet v3', [fake.Body('Top', parts.box(0, 0, 0, 20, 12, 0.75), 'Plywood')])
    root.occurrences = [fake.Occurrence(c) for c in parts_of] + [fake.Occurrence(comp(2, 'Shelf', parts.shelf()), 2)]
    hidden = fake.Occurrence(comp(1, 'Hidden', parts.shelf()))
    hidden.bRepBodies[0].isVisible = False
    root.occurrences.append(hidden)
    return fake.design(root)


def close(a, b):
    if isinstance(a, float) or isinstance(b, float):
        return abs(a - b) <= 1e-5 * max(1, abs(a), abs(b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(close(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(map(close, a, b))
    return a == b


class Sending(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.design = build()
        cls.data = addin.collect(cls.design, [], 'Cabinet v3')

    def test_same_as_the_sample(self):
        with open(SAMPLE, encoding='utf-8') as f:
            self.assertTrue(close(json.load(f), json.loads(json.dumps(self.data))), 'run with --update if the change is meant')

    def test_sends_what_is_visible(self):
        self.assertEqual(self.data['name'], 'Cabinet')
        names = [b['component'] or b['name'] for b in self.data['bodies']]
        self.assertEqual(names.count('Shelf'), 2)
        self.assertNotIn('Hidden', names)
        self.assertEqual(self.data['skipped'], [{'name': 'Ball', 'reason': 'It has no flat face'}])

    def test_thickness_wherever_the_part_stands(self):
        size = {b['component'] or b['name']: b['size'] for b in self.data['bodies']}
        for name, want in {'Side': (30, 12, 0.75), 'Shelf': (24, 11, 0.75), 'Hinge plate': (8, 6, 0.5), 'Top': (20, 12, 0.75)}.items():
            for got, inches in zip(size[name], want):
                self.assertAlmostEqual(got, inches * 25.4, 4, name)

    def test_picking(self):
        root = self.design.rootComponent
        side = root.occurrences[0]
        one = addin.collect(self.design, [side, side.bRepBodies[0]], 'x')
        self.assertEqual(len(one['bodies']), 1)

    def test_file_and_missing_app(self):
        path = addin.save({'name': 'A/B: "C" ½'})
        self.assertTrue(path.endswith('.billdparts') and os.path.isfile(path))
        os.remove(path)
        self.assertFalse(addin.hand_over(path))

    def test_sketch(self):
        line = fake.Obj('core::Line3D', startPoint=fake.V(0, 0, 0), endPoint=fake.V(2.54, 0, 0), evaluator=None)
        ring = fake.Obj('core::Circle3D', center=fake.V(1, 1, 0), normal=fake.V(0, 0, 1), radius=0.5, evaluator=None)
        curve = lambda g, construction=False: types.SimpleNamespace(geometry=g, isConstruction=construction)
        sketch = fake.Obj('fusion::Sketch', name='Logo', sketchCurves=[curve(line), curve(ring), curve(line, True)], sketchTexts=[])
        empty = fake.Obj('fusion::Sketch', name='Empty', sketchCurves=[], sketchTexts=[])
        out = addin.collect(self.design, [sketch, empty], 'x')
        self.assertEqual(out['bodies'], [])
        self.assertEqual(out['sketches'], [{'name': 'Logo', 'curves': [{'t': 'line', 'a': [0, 0], 'b': [25.4, 0]}, {'t': 'circle', 'c': [10, 10], 'r': 5}]}])
        self.assertEqual(out['skipped'][0]['name'], 'Empty')

    def test_button(self):
        """Start the add-in, press the button, press Send, and stop it, against a stand-in screen."""
        shown, started, buttons, controls = [], [], {}, {}

        class Event(list):
            add = list.append

        def add_button(id, name, tip, folder):
            self.assertTrue(os.path.isfile(os.path.join(folder, '16x16.svg')))
            buttons[id] = types.SimpleNamespace(commandCreated=Event(), deleteMe=lambda: buttons.pop(id))
            return buttons[id]

        def add_control(button):
            controls[addin.COMMAND_ID] = types.SimpleNamespace(deleteMe=lambda: controls.pop(addin.COMMAND_ID))
            return controls[addin.COMMAND_ID]

        panel = types.SimpleNamespace(controls=types.SimpleNamespace(itemById=controls.get, addCommand=add_control))
        app = fake.sys.modules['adsk.core'].Application.get()
        app.userInterface = types.SimpleNamespace(
            messageBox=lambda *a: shown.append(a[0]),
            commandDefinitions=types.SimpleNamespace(itemById=buttons.get, addButtonDefinition=add_button),
            allToolbarPanels=types.SimpleNamespace(itemById=lambda id: panel),
        )
        app.activeDocument = types.SimpleNamespace(name='Cabinet v3', products=types.SimpleNamespace(itemByProductType=lambda kind: self.design))
        fake.sys.modules['adsk.fusion'].Design = types.SimpleNamespace(cast=lambda x: x)
        side = self.design.rootComponent.occurrences[0]
        box = types.SimpleNamespace(selectionCount=1, selection=lambda i: types.SimpleNamespace(entity=[side][i]), addSelectionFilter=lambda f: None, setSelectionLimits=lambda a, b: None)
        command = types.SimpleNamespace(commandInputs=types.SimpleNamespace(addSelectionInput=lambda *a: box, itemById=lambda id: box), execute=Event())
        args = types.SimpleNamespace(command=command)

        addin.run(None)
        buttons[addin.COMMAND_ID].commandCreated[0].notify(args)
        with mock.patch.object(addin.subprocess, 'Popen', lambda a, **k: started.append(a)):
            command.execute[0].notify(args)
            self.assertIn('wasn’t found', shown.pop())
            with mock.patch.object(addin, 'app_path', lambda: '/opt/BilldCAM/billdcam.exe'):
                command.execute[0].notify(args)
        self.assertEqual((shown, len(started)), ([], 1))
        with open(started[0][1], encoding='utf-8') as f:
            self.assertEqual([b['component'] for b in json.load(f)['bodies']], ['Side'])
        addin.stop(None)
        self.assertEqual((buttons, controls, shown), ({}, {}, []))


if __name__ == '__main__':
    if '--update' in sys.argv:
        os.makedirs(os.path.dirname(SAMPLE), exist_ok=True)
        with open(SAMPLE, 'w', encoding='utf-8') as f:
            json.dump(addin.collect(build(), [], 'Cabinet v3'), f, separators=(',', ':'))
            f.write('\n')
        sys.argv.remove('--update')
    unittest.main()
