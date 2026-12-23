# BilldCAM add-in for Autodesk Fusion

Adds one button to Fusion, **Send to BilldCAM**. It opens your flat parts and sketches in BilldCAM, with their names and thicknesses. It works on Fusion's free personal license, changes nothing in your design and uses no network.

## Install

1. In BilldCAM: **File > Install Fusion add-in…**
2. Restart Fusion. The button is under **Utilities > Add-Ins**.

If it isn't there, press Shift+S in Fusion, find BilldCAM in the list, and turn on Run.

To remove it, close Fusion and delete the `BilldCAM` folder that the install message names.

## What comes across

- Each body becomes a part: its outline, the holes through it, and the pockets, dados and rabbets in one side.
- Parts of one thickness and material are grouped, and can be put on stock of that thickness.
- Rounded, chamfered and sloped edges come across square. If a part has cuts in both sides, only one side comes across. The import screen says so for each part.
- Picked sketches come across as drawings, without construction lines.
- A part whose volume doesn't match Fusion's is refused.

Changing the design later doesn't update the job; send it again.

## How it is made

`BilldCAM/BilldCAM.py` reads the faces and edges through Fusion's API and writes a `.billdparts` file (JSON) in the temp folder, then starts BilldCAM with it. `src/fusion` does the rest.

The tests run the add-in without Fusion, on solids from Open CASCADE behind a stand-in for Fusion's API:

    pip install -r fusion-addin/tests/requirements.txt
    python fusion-addin/tests/test_addin.py

They can't show that Fusion itself behaves as its reference says. That needs a try in Fusion.
