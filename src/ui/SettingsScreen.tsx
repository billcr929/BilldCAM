// The Settings window: a tree on the left, the picked page on the right.
// General settings first, then every part of the app by the phase it is tested
// in. Everything takes effect at once; there is nothing to save.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Units } from '../core/units';
import { Seg } from './fields';
import { PHASES, currentPhase, readyIn, switchesOf, tick, type Phase, type Piece, type Tested } from './phases';
import { ALL_SECTIONS, SECTIONS, labelsOf, toggleSection, withNeeds, type SectionId, type Sections } from './sections';
import { loadTested, saveTested, type Settings } from './settings';

interface Props {
  settings: Settings;
  onSettings(s: Settings): void;
  /** The open job's units. */
  units: Units;
  onUnits(u: Units): void;
  switched: Sections;
  /** Sections the open job uses: they stay available in it. */
  used: Sections;
  /** Switch to `next`; `asked` is what was clicked. Answers with what else it did. */
  onSwitch(next: Sections, asked: readonly SectionId[]): string;
  onClose(): void;
}

type Page = 'units' | 'view' | 'phases' | Phase | Piece;

const ON_OFF = [
  ['off', 'Off'],
  ['on', 'On'],
] as const;
const UNITS = [
  ['in', 'in'],
  ['mm', 'mm'],
] as const;

const phaseOf = (piece: Piece): Phase => PHASES.find((p) => p.pieces.includes(piece))!;
/** "3 V-carving": phases have numbers, except the list of what is still being built. */
const phaseName = (p: Phase): string => (readyIn(p).length ? `${PHASES.indexOf(p) + 1} ${p.label}` : p.label);

export function SettingsScreen(props: Props) {
  const { settings, onSettings, switched, used } = props;
  const [tested, setTested] = useState<Tested>(loadTested);
  const [page, setPage] = useState<Page>('phases');
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([currentPhase(tested).id]));
  /** What the last switch did besides. Shown here: this window covers the app's own messages. */
  const [note, setNote] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const detail = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const d = dialog.current!;
    if (!d.open) d.showModal();
  }, []);

  const go = (to: Page) => {
    setPage(to);
    setNote('');
    detail.current?.scrollTo(0, 0);
    if (typeof to === 'object' && 'pieces' in to) setOpen((o) => new Set([...o, to.id]));
    else if (typeof to === 'object') setOpen((o) => new Set([...o, phaseOf(to).id]));
  };
  const fold = (id: string) => setOpen((o) => (o.has(id) ? new Set([...o].filter((x) => x !== id)) : new Set([...o, id])));
  const mark = (id: string) => {
    const next = tick(tested, id, new Date());
    setTested(next);
    saveTested(next);
  };
  const flip = (id: SectionId) => setNote(props.onSwitch(toggleSection(switched, id), [id]));
  const all = (ids: readonly SectionId[], on: boolean) => {
    const next = on ? withNeeds([...switched, ...ids]) : ids.reduce<Sections>((s, id) => (s.has(id) ? toggleSection(s, id) : s), switched);
    setNote(props.onSwitch(next, ids));
  };

  const allButtons = (ids: readonly SectionId[]) => (
    <div className="set-all">
      <button className="btn small" disabled={ids.every((id) => switched.has(id))} onClick={() => all(ids, true)}>
        All on
      </button>
      <button className="btn small" disabled={!ids.some((id) => switched.has(id))} onClick={() => all(ids, false)}>
        All off
      </button>
    </div>
  );
  const switchFor = (p: Piece) =>
    p.section ? <Seg label={p.label} value={switched.has(p.section) ? 'on' : 'off'} options={ON_OFF} onChange={(v) => (v === 'on') !== switched.has(p.section!) && flip(p.section!)} /> : <span className="muted">{p.building ? 'Being built' : 'Always on'}</span>;
  const inJob = (p: Piece) => p.section !== undefined && used.has(p.section) && !switched.has(p.section);
  const rows = (phase: Phase) => (
    <ul className="set-rows" aria-label={phaseName(phase)}>
      {phase.pieces.map((p) => (
        <li key={p.id}>
          <button className="btn link" onClick={() => go(p)}>
            {p.label}
          </button>
          {inJob(p) && <span className="muted">In this job</span>}
          <span className="grow" />
          {switchFor(p)}
          <span className="set-tick">
            {!p.building && <input type="checkbox" aria-label={`Tested: ${p.label}`} checked={!!tested[p.id]} onChange={() => mark(p.id)} />}
          </span>
        </li>
      ))}
    </ul>
  );
  const columns = (
    <div className="set-cols lbl">
      <span className="grow">Part</span>
      <span>Switch</span>
      <span className="set-tick">Tested</span>
    </div>
  );
  const count = (phase: Phase) => (readyIn(phase).length ? `${readyIn(phase).filter((p) => tested[p.id]).length}/${readyIn(phase).length}` : '');
  const leaf = (to: Page, label: string, mark = '') => (
    <button className={'set-node' + (page === to ? ' on' : '')} aria-current={page === to ? 'page' : undefined} onClick={() => go(to)}>
      <span className="grow">{label}</span>
      <span className="muted">{mark}</span>
    </button>
  );

  return (
    <dialog
      ref={dialog}
      className="lib settings"
      aria-label="Settings"
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
    >
      <div className="lib-main">
        <nav className="set-tree" aria-label="Settings pages">
          <div className="lbl">General</div>
          {leaf('units', 'Units')}
          {leaf('view', '2D view')}
          <div className="lbl">Parts</div>
          {leaf('phases', 'Phase checklist')}
          <ul>
            {PHASES.map((phase) => (
              <li key={phase.id}>
                <div className="set-branch">
                  <button className="set-fold" aria-label={phase.label} aria-expanded={open.has(phase.id)} onClick={() => fold(phase.id)}>
                    {open.has(phase.id) ? '▾' : '▸'}
                  </button>
                  {leaf(phase, phaseName(phase), count(phase))}
                </div>
                {open.has(phase.id) && (
                  <ul>
                    {phase.pieces.map((p) => (
                      <li key={p.id}>{leaf(p, p.label, tested[p.id] ? '✓' : p.section && !switched.has(p.section) ? 'Off' : '')}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </nav>
        <div className="set-page" ref={detail} data-testid="settings-page">
          {page === 'units' && (
            <>
              <h2>Units</h2>
              <Fact name="This job">
                <Seg label="This job" value={props.units} options={UNITS} onChange={props.onUnits} />
              </Fact>
              <Fact name="New jobs">
                <Seg label="New jobs" value={settings.units} options={UNITS} onChange={(units) => onSettings({ ...settings, units })} />
              </Fact>
            </>
          )}
          {page === 'view' && (
            <>
              <h2>2D view</h2>
              <Fact name="Depth map">
                <Seg
                  label="Depth map"
                  value={settings.depth}
                  options={[
                    ['off', 'Off'],
                    ['grey', 'Greyscale'],
                    ['heat', 'Heat map'],
                  ]}
                  onChange={(depth) => onSettings({ ...settings, depth })}
                />
              </Fact>
            </>
          )}
          {page === 'phases' && (
            <>
              <div className="set-head">
                <h2>Phase checklist</h2>
                {allButtons([...ALL_SECTIONS])}
              </div>
              {columns}
              {PHASES.map((phase) => (
                <section key={phase.id}>
                  <h3>
                    <button className="btn link" onClick={() => go(phase)}>
                      {phaseName(phase)}
                    </button>
                    <span className="muted">{phase.test}</span>
                  </h3>
                  {rows(phase)}
                </section>
              ))}
            </>
          )}
          {typeof page === 'object' && 'pieces' in page && (
            <>
              <div className="set-head">
                <h2>{phaseName(page)}</h2>
                {switchesOf(page).length > 0 && allButtons(switchesOf(page))}
              </div>
              {page.test && <Fact name="Test project">{page.test}</Fact>}
              {columns}
              {rows(page)}
            </>
          )}
          {typeof page === 'object' && 'does' in page && (
            <>
              <h2>{page.label}</h2>
              <p>{page.does}</p>
              <Fact name="Phase">
                <button className="btn link" onClick={() => go(phaseOf(page))}>
                  {phaseName(phaseOf(page))}
                </button>
              </Fact>
              <Fact name="Status">{page.building ? 'Being built' : tested[page.id] ? `Tested ${new Date(tested[page.id]!).toLocaleDateString()}` : 'Ready to test'}</Fact>
              {!page.building && (
                <Fact name="Switch">
                  {switchFor(page)}
                  {inJob(page) && <span className="muted">In this job</span>}
                </Fact>
              )}
              {page.section && needsOf(page.section) && <Fact name="Needs">{needsOf(page.section)}</Fact>}
              {page.test && <Fact name="Test project">{page.test}</Fact>}
              {!page.building && (
                <Fact name="Tested">
                  <input type="checkbox" aria-label={`Tested: ${page.label}`} checked={!!tested[page.id]} onChange={() => mark(page.id)} />
                </Fact>
              )}
            </>
          )}
        </div>
      </div>
      <div className="set-foot">
        <span className="grow" role="status">
          {note}
        </span>
        <button className="btn pri" autoFocus onClick={props.onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}

const needsOf = (id: SectionId): string => labelsOf(SECTIONS.find((s) => s.id === id)!.needs ?? []);

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="set-fact">
      <span className="muted">{name}</span>
      {children}
    </div>
  );
}
