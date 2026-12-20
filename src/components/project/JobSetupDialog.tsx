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

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useProjectStore } from '../../store/projectStore'
import { getStockBounds, rectProfile } from '../../types/project'
import type { Project } from '../../types/project'
import {
  ORIGIN_COLUMNS,
  ORIGIN_ROWS,
  originAnchorPoint,
  originXYAnchor,
  originZAnchor,
  originZAnchorHeight,
} from '../../store/helpers/originAnchor'
import type { OriginXYAnchor, OriginZAnchor } from '../../store/helpers/originAnchor'
import { useRestoreCanvasFocus } from '../../utils/useRestoreCanvasFocus'
import { useI18n } from '../../i18n/i18nContext'
import type { MessageKey } from '../../i18n/locales/en'
import { JobSetupPreview } from './JobSetupPreview'
import { canvasColors } from '../canvas/canvasPalette'
import type { CSSProperties } from 'react'
import { useJobSetupStore } from './jobSetupStore'

type Units = Project['meta']['units']

const MM_PER_INCH = 25.4

function formatDraft(value: number, units: Units): string {
  return String(Number(value.toFixed(units === 'mm' ? 3 : 4)))
}

function parseDraft(text: string): number | null {
  const value = Number(text.trim())
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : null
}

function convertDraft(text: string, from: Units, to: Units): string {
  const value = parseDraft(text)
  if (value === null || from === to) return text
  return formatDraft(to === 'mm' ? value * MM_PER_INCH : value / MM_PER_INCH, to)
}

function anchorKey(anchor: OriginXYAnchor): MessageKey {
  return `dialogs.jobSetup.anchor.${anchor.row}.${anchor.column}` as MessageKey
}

function sameAnchor(a: OriginXYAnchor | null, b: OriginXYAnchor): boolean {
  return a !== null && a.row === b.row && a.column === b.column
}

interface JobSetupDialogProps {
  onClose: () => void
}

/**
 * Stock size and the machine zero on one screen (BilldCAM #2). Every field is
 * a draft until OK, which applies the units, the stock and the origin as one
 * change; the preview redraws from the drafts as they change.
 */
export function JobSetupDialog({ onClose }: JobSetupDialogProps) {
  useRestoreCanvasFocus()
  const { t } = useI18n()
  const project = useProjectStore((s) => s.project)
  const bounds = getStockBounds(project.stock)
  const fromFeature = Boolean(project.stock.sourceFeatureId)
  const layered = Boolean(project.bands)
  const highestSplit = project.bands?.splits.at(-1)

  const [units, setUnits] = useState<Units>(project.meta.units)
  const [width, setWidth] = useState(() => formatDraft(bounds.maxX - bounds.minX, project.meta.units))
  const [height, setHeight] = useState(() => formatDraft(bounds.maxY - bounds.minY, project.meta.units))
  const [thickness, setThickness] = useState(() => formatDraft(project.stock.thickness, project.meta.units))
  const [xy, setXY] = useState<OriginXYAnchor | null>(() => originXYAnchor(project.origin, project.stock))
  const [z, setZ] = useState<OriginZAnchor | null>(() => originZAnchor(project.origin, project.stock))

  const widthValue = parseDraft(width)
  const heightValue = parseDraft(height)
  const rawThickness = parseDraft(thickness)
  const unitFactor = units === project.meta.units ? 1 : (units === 'mm' ? MM_PER_INCH : 1 / MM_PER_INCH)
  const thicknessValue = rawThickness !== null && (highestSplit === undefined || rawThickness > highestSplit * unitFactor)
    ? rawThickness
    : null
  const valid = widthValue !== null && heightValue !== null && thicknessValue !== null

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  function changeUnits(next: Units) {
    if (next === units) return
    setWidth((value) => convertDraft(value, units, next))
    setHeight((value) => convertDraft(value, units, next))
    setThickness((value) => convertDraft(value, units, next))
    setUnits(next)
  }

  /** Apply the drafts; returns false when a field is not a usable length. */
  function apply(): boolean {
    if (!valid) return false
    const store = useProjectStore.getState()
    store.beginHistoryTransaction()
    if (units !== store.project.meta.units) {
      store.setUnits(units, 'convert')
    }
    const current = useProjectStore.getState().project
    const currentBounds = getStockBounds(current.stock)
    const stock = {
      ...current.stock,
      profile: fromFeature
        ? current.stock.profile
        : rectProfile(currentBounds.minX, currentBounds.minY, widthValue, heightValue),
      thickness: thicknessValue,
    }
    const point = xy ? originAnchorPoint(stock, xy) : { x: current.origin.x, y: current.origin.y }
    const originZ = layered || !z ? current.origin.z : originZAnchorHeight(stock, z)
    store.setStockAndOrigin(stock, { ...current.origin, x: point.x, y: point.y, z: originZ })
    useProjectStore.getState().commitHistoryTransaction()
    return true
  }

  function handleOk() {
    if (apply()) onClose()
  }

  function handlePickPoint() {
    if (!apply()) return
    onClose()
    useProjectStore.getState().startPlaceOrigin()
  }

  // A picked zero is drawn where it sits on the current stock.
  const pickedFraction = xy ? null : {
    u: (project.origin.x - bounds.minX) / Math.max(bounds.maxX - bounds.minX, 1e-9),
    v: (bounds.maxY - project.origin.y) / Math.max(bounds.maxY - bounds.minY, 1e-9),
  }
  const unitLabel = units === 'mm' ? 'mm' : 'in'
  // The stock's own colour and the sketch's origin-axis colours, so the
  // preview matches the drawing in every theme.
  const palette = canvasColors()
  const colours = {
    '--job-stock': project.stock.color,
    '--job-axis-x': palette.originAxisX,
    '--job-axis-y': palette.originAxisY,
  } as CSSProperties

  const sizeField = (id: string, label: MessageKey, value: string, onChange: (next: string) => void, ok: boolean, disabled = false) => (
    <div className="job-setup-field">
      <label htmlFor={id}>{t(label)}</label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        spellCheck={false}
        data-numeric-entry="true"
        aria-invalid={!ok}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') handleOk() }}
      />
      <span className="job-setup-field__unit">{unitLabel}</span>
    </div>
  )

  return createPortal(
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog dialog--job-setup"
        style={colours}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="job-setup-title"
        data-testid="job-setup-dialog"
      >
        <div className="dialog-header">
          <h2 className="dialog-title" id="job-setup-title">{t('dialogs.jobSetup.title')}</h2>
          <button className="dialog-close" onClick={onClose} aria-label={t('dialogs.common.close')} type="button">✕</button>
        </div>

        <div className="dialog-body dialog-body--job-setup">
          <div className="job-setup-controls">
            <section className="job-setup-section" aria-labelledby="job-setup-stock">
              <h3 id="job-setup-stock">{t('dialogs.jobSetup.stockSize')}</h3>
              <div className="job-setup-field">
                <span>{t('dialogs.jobSetup.units')}</span>
                <div className="job-setup-segmented" role="radiogroup" aria-label={t('dialogs.jobSetup.units')}>
                  {(['inch', 'mm'] as const).map((option) => (
                    <button key={option} type="button" role="radio" aria-checked={units === option}
                      className={units === option ? 'is-active' : undefined}
                      data-testid={`job-setup-units-${option}`}
                      onClick={() => changeUnits(option)}>
                      {t(option === 'inch' ? 'dialogs.jobSetup.inches' : 'dialogs.jobSetup.millimeters')}
                    </button>
                  ))}
                </div>
              </div>
              {sizeField('job-setup-width', 'dialogs.jobSetup.width', width, setWidth, widthValue !== null, fromFeature)}
              {sizeField('job-setup-height', 'dialogs.jobSetup.height', height, setHeight, heightValue !== null, fromFeature)}
              {sizeField('job-setup-thickness', 'dialogs.jobSetup.thickness', thickness, setThickness, thicknessValue !== null)}
            </section>

            {!layered && (
              <section className="job-setup-section" aria-labelledby="job-setup-z">
                <h3 id="job-setup-z">{t('dialogs.jobSetup.zZero')}</h3>
                <div className="job-setup-z-options" role="radiogroup" aria-labelledby="job-setup-z">
                  {(['top', 'bottom'] as const).map((option) => (
                    <button key={option} type="button" role="radio" aria-checked={z === option}
                      className={`job-setup-z-option${z === option ? ' is-active' : ''}`}
                      data-testid={`job-setup-z-${option}`}
                      onClick={() => setZ(option)}>
                      <svg viewBox="0 0 110 58" aria-hidden="true">
                        <rect className="job-setup-z-option__bed" x="0" y="44" width="110" height="8" />
                        <rect className="job-setup-z-option__stock" x="10" y="22" width="90" height="22" />
                        <rect className="job-setup-z-option__bit" x="51" y={option === 'top' ? 0 : 4} width="8" height={option === 'top' ? 20 : 12} />
                        <circle className="job-setup-z-option__zero" cx={option === 'top' ? 55 : 104} cy={option === 'top' ? 22 : 44} r="5" />
                      </svg>
                      <span>{t(option === 'top' ? 'dialogs.jobSetup.zTop' : 'dialogs.jobSetup.zBed')}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="job-setup-section" aria-labelledby="job-setup-xy">
              <h3 id="job-setup-xy">{t('dialogs.jobSetup.xyZero')}</h3>
              <div className="job-setup-xy">
                <div className="job-setup-xy-grid" role="radiogroup" aria-labelledby="job-setup-xy">
                  {ORIGIN_ROWS.map((row) => ORIGIN_COLUMNS.map((column) => {
                    const anchor = { row, column }
                    const active = sameAnchor(xy, anchor)
                    return (
                      <button key={`${row}-${column}`} type="button" role="radio" aria-checked={active}
                        aria-label={t(anchorKey(anchor))}
                        title={t(anchorKey(anchor))}
                        className={`job-setup-xy-dot job-setup-xy-dot--${row}-${column}${active ? ' is-active' : ''}`}
                        data-testid={`job-setup-xy-${row}-${column}`}
                        onClick={() => setXY(anchor)} />
                    )
                  }))}
                </div>
                <div className="job-setup-xy-summary">
                  <strong data-testid="job-setup-xy-label">{xy ? t(anchorKey(xy)) : t('dialogs.jobSetup.pickedPoint')}</strong>
                  <button type="button" className="btn-secondary job-setup-pick" disabled={!valid} onClick={handlePickPoint}>
                    {t('dialogs.jobSetup.pickPoint')}
                  </button>
                </div>
              </div>
            </section>
          </div>

          <div className="job-setup-preview-frame">
            <JobSetupPreview
              width={widthValue ?? 0}
              height={heightValue ?? 0}
              thickness={thicknessValue ?? rawThickness ?? 0}
              unitLabel={unitLabel}
              xy={xy}
              z={layered ? 'top' : z}
              pickedFraction={pickedFraction}
            />
          </div>
        </div>

        <div className="dialog-footer">
          <button className="btn-secondary" type="button" onClick={onClose}>{t('dialogs.common.cancel')}</button>
          <button className="btn-primary" type="button" onClick={handleOk} disabled={!valid} data-testid="job-setup-ok">
            {t('dialogs.jobSetup.ok')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Renders the dialog while the Job Setup store says it is open. */
export function JobSetupDialogHost() {
  const open = useJobSetupStore((s) => s.open)
  const close = useJobSetupStore((s) => s.closeJobSetup)
  return open ? <JobSetupDialog onClose={close} /> : null
}
