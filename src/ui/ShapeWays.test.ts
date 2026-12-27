import { expect, it } from 'vitest';
import { SHAPE_MODES, modeClicks } from '../views/shapeModes';
import type { DrawTool } from '../views/tools';
import { CLICKS } from './ShapeWays';

it('has a picture for every way to draw, with as many clicks as it takes', () => {
  for (const tool of Object.keys(SHAPE_MODES) as DrawTool[])
    for (const [mode] of SHAPE_MODES[tool]) expect(CLICKS[tool]?.[mode], `${tool} ${mode}`).toHaveLength(modeClicks(tool, { sides: 6, modes: { [tool]: mode } }));
});
