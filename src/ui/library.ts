// Where the bit library is kept: on this computer, in the app's own storage.

import { fromMaterials, readLibrary, starterLibrary, type BitLibrary } from '../cam/bitLibrary';

const KEY = 'billdcam.library.v3';
/**
 * The library from before there were more bit types. Read once, never written:
 * a version that doesn't know the new types would take the list for damaged.
 */
const V2_KEY = 'billdcam.library.v2';
/** Bit lists per material, from before the library. Read once, never written. */
const OLD_KEY = 'billdcam.materials.v1';

function stored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export function loadLibrary(): BitLibrary {
  return readLibrary(stored(KEY)) ?? readLibrary(stored(V2_KEY)) ?? fromMaterials(stored(OLD_KEY)) ?? starterLibrary();
}

/** False when the computer wouldn't store it. */
export function saveLibrary(lib: BitLibrary): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(lib));
    return true;
  } catch {
    return false;
  }
}
