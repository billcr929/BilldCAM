// The constraint buttons: name, icon, and which constraints each stands for.

import type { GeometricKind } from '../core/model';
import type { IconName } from './icons';

export interface ConstraintButton {
  readonly id: GeometricKind;
  readonly label: string;
  readonly icon: IconName;
  /** Tried in order: Coincident joins two points, or puts a point on a curve. */
  readonly kinds: readonly GeometricKind[];
}

const button = (id: GeometricKind, label: string, icon: IconName, kinds: readonly GeometricKind[] = [id]): ConstraintButton => ({ id, label, icon, kinds });

export const CONSTRAINT_BUTTONS: readonly ConstraintButton[] = [
  button('horizontal', 'Horizontal', 'cHorizontal'),
  button('vertical', 'Vertical', 'cVertical'),
  button('coincident', 'Coincident', 'cCoincident', ['coincident', 'pointOn']),
  button('parallel', 'Parallel', 'cParallel'),
  button('perpendicular', 'Perpendicular', 'cPerpendicular'),
  button('collinear', 'Collinear', 'cCollinear'),
  button('equal', 'Equal', 'cEqual'),
  button('tangent', 'Tangent', 'cTangent'),
  button('concentric', 'Concentric', 'cConcentric'),
  button('midpoint', 'Midpoint', 'cMidpoint'),
  button('symmetric', 'Symmetric', 'cSymmetric'),
  button('fix', 'Fix', 'lock'),
];

export const buttonFor = (kind: GeometricKind): ConstraintButton => CONSTRAINT_BUTTONS.find((b) => b.kinds.includes(kind))!;
