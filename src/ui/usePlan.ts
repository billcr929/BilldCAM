import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { Planner, planningWorker, type PlannerState } from '../cam/background/planner';
import type { BilldDocument } from '../core/model';
import type { DocumentStore } from '../core/store';

/** The job's toolpaths, worked out in the background and kept up with every edit. */
export function usePlan(store: DocumentStore, doc: BilldDocument): { planner: Planner; state: PlannerState } {
  const [planner] = useState(() => new Planner(planningWorker));
  // Before the edit is drawn, so a new toolpath is in the list with it.
  useLayoutEffect(() => planner.want(doc, store.opened), [planner, store, doc]);
  useEffect(() => planner.close, [planner]);
  return { planner, state: useSyncExternalStore(planner.subscribe, planner.state) };
}
