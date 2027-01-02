// AI control for this window: off until the user turns it on, and off again
// the next time BilldCAM starts. What the AI may do is in src/ai.

import { useCallback, useEffect, useRef, useState } from 'react';
import { shapeGroups } from '../ai/describe';
import { AiTools, TOOLS, type Answer, type Host } from '../ai/tools';
import type { Vec } from '../core/geometry';
import { boundsOf, resolveCurve, sketchBounds } from '../core/sketchQuery';
import { buildModel } from '../core/solid';
import type { DocumentStore } from '../core/store';
import { pictureOfModel } from '../views/ModelView3D';
import { pictureOfSketch, type ViewHandle } from '../views/SketchView2D';
import { families, firstFont, listFonts, openFont } from './fonts';
import { startAi } from './platform';
import { newText, textCommand } from './textDraft';

export interface AiAction {
  readonly n: number;
  readonly at: Date;
  readonly text: string;
  /** What it changed about how the job is cut. */
  readonly cutting: readonly string[];
  readonly refused: boolean;
}

export interface AiControl {
  readonly on: boolean;
  /** Turning on or off. */
  readonly busy: boolean;
  /** This program's path, while on. */
  readonly program: string | null;
  /** What the AI did since it was turned on, newest first. */
  readonly log: readonly AiAction[];
  turn(on: boolean): void;
}

const LOG_LENGTH = 100;
const PICTURE = { width: 1200, height: 900 };
/** Shapes named in a picture; more would hide the drawing. */
const MAX_NAMES = 80;
/** ms the AI waits for the user to finish a drag. */
const DRAG_WAIT = 20_000;

/** Tools that only look are left out of the messages, though not out of the log. */
const LOOKS = new Set(['read_design', 'look']);

function picture(store: DocumentStore, view: 'top' | '3d'): string {
  const doc = store.getDocument();
  const url = (() => {
    if (view === '3d') return pictureOfModel(doc, buildModel(doc), PICTURE.width, PICTURE.height);
    const names = shapeGroups(doc).slice(0, MAX_NAMES).flatMap((g) => {
      const b = boundsOf(g.ids.map((id) => resolveCurve(doc.sketch, doc.sketch.curves[id]!)));
      return b ? [{ id: g.ids[0]!, at: [b.minX, b.maxY] as Vec }] : [];
    });
    return pictureOfSketch(doc, PICTURE, names);
  })();
  return url.slice(url.indexOf(',') + 1);
}

const writeText: Host['text'] = async (spec, id) => {
  const fonts = await listFonts();
  if (fonts.length === 0) return 'There are no fonts to write with. The user can open one in the Text panel';
  const name = spec.font.family ? spec.font : firstFont(fonts);
  const got = await openFont(fonts, name);
  if (!got) {
    const own = fonts.filter((f) => f.family.toLowerCase() === name.family.toLowerCase());
    if (own.length) return `${name.family} comes in ${[...new Set(own.map((f) => f.style))].join(', ')}`;
    return `${name.family} is not on this computer. Fonts that are: ${families(fonts).slice(0, 150).map((f) => f.family).join(', ')}`;
  }
  return textCommand({ id, spec: { ...spec, font: name } }, got.font);
};

/** Resolves once no mouse button is held, so the job never changes under a drag. */
function dragOver(held: { current: boolean }): Promise<void> {
  if (!held.current) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener('pointerup', done);
      clearTimeout(timer);
      // After whatever the release itself does.
      setTimeout(resolve, 0);
    };
    const timer = setTimeout(done, DRAG_WAIT);
    window.addEventListener('pointerup', done);
  });
}

interface Options {
  readonly store: DocumentStore;
  /** Counts jobs opened. */
  readonly jobCount: number;
  /** Why nothing may change right now, or null. */
  blocked(): string | null;
  view(): ViewHandle | null;
  onMessage(text: string): void;
}

export function useAi(options: Options): AiControl {
  const latest = useRef(options);
  latest.current = options;
  const { store, jobCount } = options;
  const tools = useRef<AiTools | null>(null);
  const [link, setLink] = useState<Awaited<ReturnType<typeof startAi>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<readonly AiAction[]>([]);
  const count = useRef(0);
  const live = useRef(false);
  /** What the call now running did, for the user. */
  const did = useRef<{ what: string; cutting: readonly string[] } | null>(null);

  const held = useRef(false);
  useEffect(() => {
    const down = () => (held.current = true);
    const up = () => (held.current = false);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);

  useEffect(() => tools.current?.jobReplaced(), [jobCount]);

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const handle = useCallback(
    (tool: string, args: unknown): Promise<Answer> => {
      const run = async (): Promise<Answer> => {
        await dragOver(held);
        const off: Answer = { content: [{ type: 'text', text: 'The user turned AI control off.' }], isError: true };
        if (!live.current) return off;
        const before = store.getDocument();
        did.current = null;
        const answer = await tools.current!.call(tool, args);
        const first = answer.content[0];
        const title = TOOLS.find((t) => t.name === tool)?.title ?? tool;
        const refused = answer.isError === true;
        // The names in a job can be long; one line is enough here.
        const { what, cutting } = did.current ?? { what: '', cutting: [] };
        const detail = refused && first?.type === 'text' ? first.text.split('\n')[0]!.slice(0, 300) : what;
        const entry: AiAction = { n: ++count.current, at: new Date(), text: detail ? `${title}: ${detail}` : title, cutting, refused };
        setLog((l) => [entry, ...l].slice(0, LOG_LENGTH));
        const now = store.getDocument();
        if (now !== before) {
          const b = now.sketch !== before.sketch ? sketchBounds(now) : null;
          if (b) latest.current.view()?.reveal(b);
          if (!LOOKS.has(tool)) latest.current.onMessage(cutting.length ? `AI: ${title}. ${cutting[0]}${cutting.length > 1 ? `, and ${cutting.length - 1} more` : ''}` : `AI: ${title}`);
        }
        return answer;
      };
      // One at a time, in the order they came.
      const next = queue.current.then(run);
      queue.current = next.catch(() => undefined);
      return next;
    },
    [store],
  );

  const turn = (on: boolean) => {
    if (busy || on === (link !== null)) return;
    setBusy(true);
    const work = async () => {
      if (on) {
        tools.current = new AiTools(store, {
          blocked: () => latest.current.blocked(),
          picture: (view) => picture(store, view),
          text: writeText,
          changed: (what, cutting) => (did.current = { what, cutting }),
          newText: () => newText(store.getDocument().units).spec,
        });
        setLog([]);
        live.current = true;
        try {
          setLink(await startAi(handle));
        } catch (e) {
          live.current = false;
          throw e;
        }
      } else {
        // First, so nothing still on its way is done.
        live.current = false;
        setLink(null);
        await link!.stop();
      }
    };
    void work()
      .catch((e: unknown) => latest.current.onMessage(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  return { on: link !== null, busy, program: link?.program ?? null, log, turn };
}
