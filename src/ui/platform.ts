// Files on the user's PC. In the installed app (Tauri) this uses the system's
// open and save dialogs; in a plain browser (development and the browser
// tests) it falls back to downloads and a file picker.

export interface TextFile {
  readonly name: string;
  readonly text: string;
}

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function tauri() {
  const [{ invoke }, dialog] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/plugin-dialog')]);
  return { invoke, dialog };
}

function download(f: TextFile) {
  const url = URL.createObjectURL(new Blob([f.text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = f.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const join = (dir: string, name: string) => (/[\\/]$/.test(dir) ? dir + name : `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`);
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Save text files. One file: a save dialog. Several: pick a folder and they all
 * go into it. Returns where they went, or null if the user cancelled.
 */
export async function saveFiles(files: readonly TextFile[], filter: { name: string; extensions: string[] }, folderTitle: string): Promise<string | null> {
  if (!isTauri()) {
    files.forEach(download);
    return files.map((f) => f.name).join(', ');
  }
  const { invoke, dialog } = await tauri();
  if (files.length === 1) {
    const path = await dialog.save({ defaultPath: files[0]!.name, filters: [filter] });
    if (!path) return null;
    await invoke('write_text_file', { path, contents: files[0]!.text });
    return baseName(path);
  }
  const dir = await dialog.open({ directory: true, title: folderTitle });
  if (!dir || Array.isArray(dir)) return null;
  for (const f of files) await invoke('write_text_file', { path: join(dir, f.name), contents: f.text });
  return dir;
}

/** Save one file to a known path (Save after the first Save as). */
export async function saveTo(path: string, text: string): Promise<void> {
  if (!isTauri()) return download({ name: baseName(path), text });
  const { invoke } = await tauri();
  await invoke('write_text_file', { path, contents: text });
}

/** Ask where to save a job; returns the path, or null if cancelled. In a browser, the file name. */
export async function askSavePath(defaultName: string, filter: { name: string; extensions: string[] }): Promise<string | null> {
  if (!isTauri()) return defaultName;
  const { dialog } = await tauri();
  return dialog.save({ defaultPath: defaultName, filters: [filter] });
}

/** Ask for a file to open; returns its path (or name) and text, or null if cancelled. */
export async function openFile(filter: { name: string; extensions: string[] }): Promise<{ path: string; text: string } | null> {
  if (!isTauri()) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = filter.extensions.map((e) => '.' + e).join(',');
      input.onchange = async () => {
        const f = input.files?.[0];
        resolve(f ? { path: f.name, text: await f.text() } : null);
      };
      input.click();
    });
  }
  const { invoke, dialog } = await tauri();
  const path = await dialog.open({ multiple: false, filters: [filter] });
  if (!path || Array.isArray(path)) return null;
  return { path, text: await invoke<string>('read_text_file', { path }) };
}

/** Ask for one or more G-code files, in name order; empty if cancelled. */
export async function openGcodeFiles(): Promise<TextFile[]> {
  const byName = (a: TextFile, b: TextFile) => a.name.localeCompare(b.name, undefined, { numeric: true });
  if (!isTauri()) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.onchange = async () => resolve((await Promise.all([...(input.files ?? [])].map(async (f) => ({ name: f.name, text: await f.text() })))).sort(byName));
      input.oncancel = () => resolve([]);
      input.click();
    });
  }
  const { invoke, dialog } = await tauri();
  const picked = await dialog.open({
    multiple: true,
    filters: [
      { name: 'G-code', extensions: ['tap', 'nc', 'cnc', 'ngc', 'gcode', 'gc', 'g', 'txt', 'mmg', 'eia'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (!picked) return [];
  const paths = Array.isArray(picked) ? picked : [picked];
  return (await Promise.all(paths.map(async (path) => ({ name: baseName(path), text: await invoke<string>('read_gcode_file', { path }) })))).sort(byName);
}

export { baseName };
