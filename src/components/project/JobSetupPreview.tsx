/**
 * Copyright 2026 Franja (Frank) Povazanj
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { OriginXYAnchor, OriginZAnchor } from '../../store/helpers/originAnchor'
import { useI18n } from '../../i18n/i18nContext'

interface JobSetupPreviewProps {
  width: number
  height: number
  thickness: number
  unitLabel: string
  /** null while the zero is a point picked on the drawing. */
  xy: OriginXYAnchor | null
  /** null for a custom height, drawn on top. */
  z: OriginZAnchor | null
  /** Where a picked zero sits, as fractions of width and height from the front-left corner. */
  pickedFraction: { u: number; v: number } | null
}

const VIEW_W = 560
const VIEW_H = 380
const DEPTH_ANGLE = (35 * Math.PI) / 180
const DEPTH_SCALE = 0.55

function formatNumber(value: number): string {
  return String(Number(value.toFixed(4)))
}

/**
 * The stock drawn as a board in a light oblique view, with its size and the
 * X0 Y0 Z0 marker and axes where the dialog's choices put it. It redraws from
 * the draft values, so it follows every keystroke and click before OK.
 */
export function JobSetupPreview({ width, height, thickness, unitLabel, xy, z, pickedFraction }: JobSetupPreviewProps) {
  const { t } = useI18n()
  const safeW = width > 0 ? width : 1
  const safeH = height > 0 ? height : 1
  const safeT = thickness > 0 ? thickness : 0.01
  const depthX = Math.cos(DEPTH_ANGLE) * DEPTH_SCALE
  const depthY = Math.sin(DEPTH_ANGLE) * DEPTH_SCALE
  // Fit width + receding depth across, depth + thickness down, leaving room for labels.
  const scale = Math.min(
    (VIEW_W - 160) / (safeW + safeH * depthX),
    (VIEW_H - 140) / (safeH * depthY + safeT),
  )
  const w = safeW * scale
  const dx = safeH * depthX * scale
  const dy = safeH * depthY * scale
  // Thin sheet is drawn at least this thick so the top and bottom read apart.
  const tPx = Math.max(safeT * scale, 26)
  const left = (VIEW_W - (w + dx)) / 2
  const frontTop = (VIEW_H - (dy + tPx)) / 2 + dy
  const corner = (u: number, v: number) => ({ x: left + u * w + v * dx, y: frontTop - v * dy })

  const fl = corner(0, 0)
  const fr = corner(1, 0)
  const br = corner(1, 1)
  const bl = corner(0, 1)
  const u = xy ? (xy.column === 'left' ? 0 : xy.column === 'center' ? 0.5 : 1) : (pickedFraction?.u ?? 0)
  const v = xy ? (xy.row === 'bottom' ? 0 : xy.row === 'middle' ? 0.5 : 1) : (pickedFraction?.v ?? 0)
  const onTop = corner(u, v)
  const zero = z === 'bottom' ? { x: onTop.x, y: onTop.y + tPx } : onTop
  const axis = 54
  const toY = { x: zero.x + axis * Math.cos(DEPTH_ANGLE), y: zero.y - axis * Math.sin(DEPTH_ANGLE) }

  const pts = (...points: Array<{ x: number; y: number }>) => points.map((p) => `${p.x},${p.y}`).join(' ')

  return (
    <svg className={`job-setup-preview${z === 'bottom' ? ' job-setup-preview--bed' : ''}`} viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img"
      aria-label={t('dialogs.jobSetup.previewLabel')} data-testid="job-setup-preview">
      <polygon className="job-setup-preview__top" points={pts(fl, fr, br, bl)} />
      <polygon className="job-setup-preview__front" points={pts(fl, fr, { x: fr.x, y: fr.y + tPx }, { x: fl.x, y: fl.y + tPx })} />
      <polygon className="job-setup-preview__side" points={pts(fr, br, { x: br.x, y: br.y + tPx }, { x: fr.x, y: fr.y + tPx })} />
      {z === 'bottom' && (
        <polygon className="job-setup-preview__bed-outline"
          points={pts(...[fl, fr, br, bl].map((p) => ({ x: p.x, y: p.y + tPx })))} />
      )}
      {z === 'bottom' && (
        <line className="job-setup-preview__bed-outline" x1={onTop.x} y1={onTop.y} x2={zero.x} y2={zero.y} />
      )}

      <g className="job-setup-preview__dims">
        <line x1={fl.x} y1={fl.y + tPx + 22} x2={fr.x} y2={fr.y + tPx + 22} />
        <line x1={fl.x} y1={fl.y + tPx + 16} x2={fl.x} y2={fl.y + tPx + 28} />
        <line x1={fr.x} y1={fr.y + tPx + 16} x2={fr.x} y2={fr.y + tPx + 28} />
        <text x={(fl.x + fr.x) / 2} y={fl.y + tPx + 44} textAnchor="middle" data-testid="job-setup-preview-width">
          {`${formatNumber(width)} ${unitLabel}`}
        </text>
        <text x={(fr.x + br.x) / 2 + 14} y={(fr.y + br.y) / 2 + tPx / 2 + 4} textAnchor="start" data-testid="job-setup-preview-height">
          {`${formatNumber(height)} ${unitLabel}`}
        </text>
        <text x={fl.x - 12} y={fl.y + tPx / 2 + 5} textAnchor="end" data-testid="job-setup-preview-thickness">
          {`${formatNumber(thickness)} ${unitLabel}`}
        </text>
      </g>

      <g className="job-setup-preview__axes" data-testid="job-setup-preview-zero"
        data-column={xy?.column ?? 'picked'} data-row={xy?.row ?? 'picked'} data-z={z ?? 'custom'}>
        <line className="job-setup-preview__axis-x" x1={zero.x} y1={zero.y} x2={zero.x + axis} y2={zero.y} />
        <line className="job-setup-preview__axis-y" x1={zero.x} y1={zero.y} x2={toY.x} y2={toY.y} />
        <line className="job-setup-preview__axis-z" x1={zero.x} y1={zero.y} x2={zero.x} y2={zero.y - axis} />
        <text className="job-setup-preview__label-x" x={zero.x + axis + 4} y={zero.y + 4}>X</text>
        <text className="job-setup-preview__label-y" x={toY.x + 3} y={toY.y - 3}>Y</text>
        <text className="job-setup-preview__label-z" x={zero.x - 4} y={zero.y - axis - 6} textAnchor="middle">Z</text>
        <circle className="job-setup-preview__zero" cx={zero.x} cy={zero.y} r={7} />
      </g>
    </svg>
  )
}
