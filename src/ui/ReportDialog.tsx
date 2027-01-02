// Help > Bugs and feedback: a picture of the app to mark up, what went wrong, and
// the job if the user ticks it, put in one file. It leaves the computer only
// when the user presses Send, or attaches the saved file on GitHub themselves.

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent } from 'react';
import supportLink from '../../support-link.txt?raw';
import { ABOUT, issueUrl, reportText, type About, type ReportFacts } from '../core/bugReport';
import { serializeDocument } from '../core/file';
import { zip, type ZipEntry } from '../core/zip';
import { Seg } from './fields';
import { drawPicture, pictureFile, readPicture, type Mark, type MarkKind, type Picture } from './markup';
import { captureWindow, openBytes, openIssue, openSupport, saveBytes, sendReport } from './platform';
import { notedErrors, onOpenReport, reportContext, type ReportContext } from './report';
import { useStore } from './useStore';

declare const __APP_VERSION__: string;

/** Where the two choices about money lead. Empty until there is a page, and then they aren't offered. */
const SUPPORT = supportLink.trim();
const OFFERED = ABOUT.filter((a) => !('support' in a) || SUPPORT);

const PICTURES = { name: 'Picture', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] };
/** What GitHub takes as one file. */
const MAX_FILE = 25_000_000;
/** What the website takes: BCR_MAX_BYTES in its BilldCAM Reports plugin. */
const MAX_SEND = 20 * 1024 * 1024;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The next time the screen has been drawn, so a menu that just closed isn't in the picture. */
const drawn = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

function graphics(): string {
  const gl = document.createElement('canvas').getContext('webgl');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const name = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}

interface Opened {
  readonly context: ReportContext | null;
  readonly errors: readonly string[];
  readonly facts: ReportFacts['facts'];
}

export function ReportDialog() {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [first, setFirst] = useState<ImageBitmap | null>(null);
  const busy = useRef(false);
  const isOpen = opened !== null;

  useEffect(() => {
    const open = async () => {
      if (busy.current || isOpen) return;
      busy.current = true;
      try {
        await drawn();
        // Without a picture of the app the user can still add their own.
        const shot = await captureWindow().catch(() => null);
        setFirst(shot && (await readPicture(shot).catch(() => null)));
        const context = reportContext();
        setOpened({
          context,
          errors: notedErrors(),
          facts: [
            ['System', navigator.userAgent],
            ['Graphics', graphics()],
            ['Screen', `${window.innerWidth} x ${window.innerHeight} at ${Math.round(window.devicePixelRatio * 100)}%`],
            ['View', context?.view ?? 'unknown'],
            ['Sections on', context?.sections.join(', ') || 'none'],
          ],
        });
      } finally {
        busy.current = false;
      }
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.key.toLowerCase() !== 'b') return;
      e.preventDefault();
      e.stopPropagation();
      void open();
    };
    // Before the app's own keys, so it works over any window of the app.
    window.addEventListener('keydown', key, true);
    const stop = onOpenReport(() => void open());
    return () => {
      window.removeEventListener('keydown', key, true);
      stop();
    };
  }, [isOpen]);

  return opened && <Report opened={opened} first={first} onClose={() => setOpened(null)} />;
}

function Report({ opened, first, onClose }: { opened: Opened; first: ImageBitmap | null; onClose(): void }) {
  const store = useStore();
  const { context } = opened;
  const [aboutId, setAbout] = useState<About>('bug');
  const about = ABOUT.find((a) => a.id === aboutId)!;
  const [what, setWhat] = useState('');
  const [pictures, setPictures] = useState<readonly Picture[]>(first ? [{ id: 0, name: 'BilldCAM', image: first, marks: [] }] : []);
  const [shown, setShown] = useState(0);
  const [tool, setTool] = useState<MarkKind>('arrow');
  const [withJob, setWithJob] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const lastId = useRef(0);
  const box = useRef<HTMLDivElement>(null);

  const units = store.getDocument().units;
  const report: ReportFacts = {
    about: about.label,
    what,
    version: [__APP_VERSION__, context?.build].filter(Boolean).join(' '),
    facts: [...opened.facts, ['Units', units], ['Job file', withJob ? 'included' : 'not included']],
    errors: opened.errors,
  };
  // As the website takes it: no folders, and always a job's ending.
  const jobName = `${(context?.job ?? 'job').replace(/\.billd$/i, '').slice(0, 150)}.billd`;
  const picture = pictures.find((p) => p.id === shown);

  const add = useCallback(async (file: Blob, name: string) => {
    try {
      const image = await readPicture(file);
      const id = ++lastId.current;
      setPictures((all) => [...all, { id, name, image, marks: [] }]);
      setShown(id);
      setNote(null);
    } catch {
      setNote({ text: `Could not read ${name}`, bad: true });
    }
  }, []);

  const addFromDisk = async () => {
    try {
      const file = await openBytes(PICTURES);
      if (file) await add(new Blob([file.data]), file.path.split(/[\\/]/).pop()!);
    } catch (e) {
      setNote({ text: message(e), bad: true });
    }
  };

  const paste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    e.preventDefault();
    void (async () => {
      for (const f of files) await add(f, 'Pasted');
    })();
  };

  const mark = (change: (marks: readonly Mark[]) => readonly Mark[]) => setPictures((all) => all.map((p) => (p.id === shown ? { ...p, marks: change(p.marks) } : p)));

  const remove = (id: number) => {
    const left = pictures.filter((p) => p.id !== id);
    setPictures(left);
    if (id === shown) setShown(left[left.length - 1]?.id ?? 0);
  };

  /** All of it in one file. */
  const pack = async (): Promise<Blob> => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    const entries: ZipEntry[] = [{ name: 'report.txt', data: bytes(reportText(report)) }];
    for (const [i, p] of pictures.entries()) entries.push({ name: `picture ${i + 1}.png`, data: await pictureFile(p) });
    if (withJob) entries.push({ name: jobName, data: bytes(serializeDocument(store.getDocument())) });
    return zip(entries);
  };

  /** Returns the file's name, or null if the user cancelled. */
  const save = async (): Promise<string | null> => {
    const file = await pack();
    const now = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    const name = `BilldCAM report ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}.zip`;
    const saved = await saveBytes(name, file, { name: 'Bug report', extensions: ['zip'] });
    if (saved) setNote(file.size > MAX_FILE ? { text: `Saved ${saved}. It is too big for GitHub: take out a picture or the job.`, bad: true } : { text: `Saved ${saved}`, bad: false });
    return saved;
  };

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await job();
    } catch (e) {
      setNote({ text: message(e), bad: true });
    } finally {
      setBusy(false);
    }
  };
  const saveOnly = () => run(async () => void (await save()));
  const github = () =>
    run(async () => {
      const saved = await save();
      if (saved) await openIssue(issueUrl(report, saved));
    });
  const send = () =>
    run(async () => {
      const file = await pack();
      if (file.size > MAX_SEND) throw new Error('Too big to send: take out a picture or the job');
      await sendReport(file, email.trim());
      setSent(true);
    });

  const keys = (e: KeyboardEvent) => {
    // The app behind must not act on what is typed here.
    e.stopPropagation();
    if (e.key === 'Escape') onClose();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLTextAreaElement)) {
      e.preventDefault();
      mark((m) => m.slice(0, -1));
    } else if (e.key === 'Tab') {
      const stops = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled), select, textarea, input, summary')];
      const from = e.shiftKey ? stops[0] : stops[stops.length - 1];
      if (document.activeElement === from || document.activeElement === box.current) {
        e.preventDefault();
        (e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
      }
    }
  };

  const pickAbout = (
    <label className="report-about lbl">
      About
      <select className="fld" value={aboutId} onChange={(e) => setAbout(e.target.value as About)}>
        {OFFERED.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
    </label>
  );

  if ('support' in about) {
    return (
      <div className="modal-back report-back" ref={box} tabIndex={-1} onKeyDown={keys}>
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="report-title">
          <div id="report-title" className="strong">
            Bugs and feedback
          </div>
          {pickAbout}
          {note && (
            <p role="alert" className="report-bad">
              {note.text}
            </p>
          )}
          <div className="modal-foot gap">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn pri" disabled={busy} onClick={() => void run(() => openSupport(SUPPORT))}>
              Open support page
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (sent) {
    return (
      <div className="modal-back report-back" ref={box} tabIndex={-1} onKeyDown={keys}>
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="report-title">
          <div id="report-title" className="strong">
            Sent
          </div>
          <div className="modal-foot">
            <button className="btn pri" autoFocus onClick={onClose}>
              OK
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    // It can be focused, so a click beside a box still keeps the keys here.
    <div className="modal-back report-back" ref={box} tabIndex={-1} onKeyDown={keys} onPaste={paste}>
      <div className="modal report" role="dialog" aria-modal="true" aria-labelledby="report-title">
        <div id="report-title" className="strong">
          Bugs and feedback
        </div>
        {pickAbout}
        <div className="report-body">
          <label className="lbl" htmlFor="report-what">
            {about.ask}
          </label>
          <textarea id="report-what" className="fld report-what" autoFocus rows={3} value={what} onChange={(e) => setWhat(e.target.value)} />
          <div className="report-tools">
            <span className="lbl">Pictures</span>
            {picture && (
              <>
                <Seg<MarkKind>
                  label="Mark"
                  value={tool}
                  options={[
                    ['arrow', 'Arrow'],
                    ['pen', 'Pen'],
                    ['cover', 'Cover up'],
                  ]}
                  onChange={setTool}
                />
                <button className="btn small" disabled={picture.marks.length === 0} onClick={() => mark((m) => m.slice(0, -1))}>
                  Undo
                </button>
                <button className="btn small" onClick={() => remove(picture.id)}>
                  Remove
                </button>
              </>
            )}
            <span className="grow" />
            <button className="btn small" title="Or paste with Ctrl+V" onClick={() => void addFromDisk()}>
              Add picture…
            </button>
          </div>
          {picture ? <Marker key={picture.id} picture={picture} tool={tool} onMark={(m) => mark((all) => [...all, m])} /> : <div className="report-none muted">None</div>}
          {pictures.length > 1 && (
            <div className="report-strip" role="group" aria-label="Pictures">
              {pictures.map((p, i) => (
                <button key={p.id} className={'btn small' + (p.id === shown ? ' on' : '')} aria-pressed={p.id === shown} title={p.name} onClick={() => setShown(p.id)}>
                  {i + 1}
                </button>
              ))}
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={withJob} onChange={(e) => setWithJob(e.target.checked)} />
            Include this job ({jobName})
          </label>
          <label className="report-email lbl">
            Email for a reply (optional)
            <input className="fld" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <details>
            <summary>Details in the report</summary>
            <pre>{reportText(report)}</pre>
          </details>
        </div>
        <p className="muted">Send is private, to the maker of BilldCAM. GitHub is public.</p>
        {note && (
          <p role={note.bad ? 'alert' : 'status'} className={note.bad ? 'report-bad' : undefined}>
            {note.text}
          </p>
        )}
        <div className="modal-foot gap">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <span className="grow" />
          <button className="btn" disabled={busy} onClick={() => void saveOnly()}>
            Save file…
          </button>
          <button className="btn" disabled={busy || !what.trim()} onClick={() => void github()}>
            Save and open GitHub…
          </button>
          <button className="btn pri" disabled={busy || !what.trim()} onClick={() => void send()}>
            {busy ? 'Working…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One picture, drawn on with the mouse. */
function Marker({ picture, tool, onMark }: { picture: Picture; tool: MarkKind; onMark(mark: Mark): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawing, setDrawing] = useState<Mark | null>(null);

  useEffect(() => {
    drawPicture(canvas.current!, picture.image, drawing ? [...picture.marks, drawing] : picture.marks);
  }, [picture, drawing]);

  const at = (e: PointerEvent): [number, number] => {
    const r = canvas.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * picture.image.width, ((e.clientY - r.top) / r.height) * picture.image.height];
  };
  return (
    <canvas
      ref={canvas}
      className="report-picture"
      aria-label={`Picture: ${picture.name}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrawing({ kind: tool, points: [at(e)] });
      }}
      onPointerMove={(e) => {
        const p = at(e);
        setDrawing((d) => d && { ...d, points: d.kind === 'pen' ? [...d.points, p] : [d.points[0]!, p] });
      }}
      onPointerUp={() => {
        if (drawing && drawing.points.length > 1) onMark(drawing);
        setDrawing(null);
      }}
      onPointerCancel={() => setDrawing(null)}
    />
  );
}
