import { createContext, useContext, useSyncExternalStore } from 'react';
import type { BilldDocument } from '../core/model';
import type { DocumentStore } from '../core/store';

export const StoreContext = createContext<DocumentStore | null>(null);

export function useStore(): DocumentStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('StoreContext missing');
  return store;
}

/** The current document. Components re-render when it changes. */
export function useDocument(): BilldDocument {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, store.getDocument);
}
