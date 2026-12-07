// The learner's own course materials: a list of files and folders, kept as full
// paths. Nothing is copied or uploaded; the course's sessions open them by path,
// the same way a path attached in an ordinary session is opened.
import { el } from './ui.js';

const rooted = path => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(path)
  && (path.startsWith('/') || path.startsWith('~/') || /^[a-z]:[\\/]/i.test(path) || /^\\\\[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/u.test(path));
const isFolder = path => /[\\/]$/.test(path);
const asFolder = path => (isFolder(path) ? path : path + (/^[a-z]:[\\/]|^\\\\/i.test(path) ? '\\' : '/'));
/** The last part of a path, for display. */
export const materialName = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path;
export const MAX_MATERIALS = 30;

/** Mounts the picker into `parent`; `get()` returns the chosen paths. */
export function materialsField(parent, { kit, signal, initial = [], label = 'Course materials (optional)', hint }) {
  const paths = [...initial];
  const box = el('div', 'cr-materials'), list = el('ul', 'cr-materials-list'), note = el('p', 'cr-materials-note'), row = el('div', 'cr-materials-actions');
  note.setAttribute('role', 'status');
  box.append(el('span', 'cr-label', label));
  box.append(el('p', 'cr-muted', hint ?? 'Textbooks, notes, slides, a syllabus, past papers: files or whole folders the course should follow. They stay where they are on this computer; the setup session and every lesson open them from there.'));
  box.append(list, row, note); parent.append(box);
  const bridge = typeof window !== 'undefined' ? window.lh : undefined;

  function draw() {
    list.replaceChildren();
    list.hidden = !paths.length;
    for (const path of paths) {
      const item = el('li', 'cr-material'), words = el('span', 'cr-material-text');
      words.append(el('span', 'cr-material-name', `${materialName(path)}${isFolder(path) ? ' (folder)' : ''}`), el('span', 'cr-material-path', path));
      words.title = path; item.append(words);
      const remove = el('button', 'cr-material-remove', '×');
      remove.type = 'button'; remove.setAttribute('aria-label', `Remove ${materialName(path)}`);
      remove.addEventListener('click', () => { paths.splice(paths.indexOf(path), 1); note.textContent = ''; draw(); }, { signal });
      item.append(remove); list.append(item);
    }
  }
  /** Adds what is valid and new; reports the rest without discarding the others. */
  function add(candidates) {
    let bad = 0, full = false;
    for (const raw of candidates) {
      const path = String(raw ?? '').trim().replace(/^`+\s?|\s?`+$/g, '').replace(/^"(.*)"$|^'(.*)'$/, (_, a, b) => a ?? b);
      if (!path) continue;
      if (!rooted(path)) { bad++; continue; }
      if (paths.includes(path)) continue;
      if (paths.length >= MAX_MATERIALS) { full = true; break; }
      paths.push(path);
    }
    note.textContent = full ? `A course can have at most ${MAX_MATERIALS} materials. Add a folder instead of its files.`
      : bad ? `${bad === 1 ? 'One entry was' : `${bad} entries were`} not a full path and ${bad === 1 ? 'was' : 'were'} left out. A full path starts from / or ~/ (or a drive letter on Windows).` : '';
    draw();
    return !bad && !full;
  }
  const fromFiles = files => {
    const resolve = bridge?.getPathForFile, found = [];
    if (!resolve) return found;
    for (const file of files) { try { const path = resolve(file); if (path) found.push(path); } catch { /* a file without a usable path is skipped */ } }
    return found;
  };

  if (bridge?.getPathForFile) {
    const picker = el('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true;
    picker.addEventListener('change', () => { add(fromFiles(Array.from(picker.files ?? []))); picker.value = ''; }, { signal });
    box.append(picker);
    kit.button(row, 'Add files…', () => picker.click(), signal);
    // Files dragged from the file manager onto the list.
    box.addEventListener('dragover', event => { if (event.dataTransfer?.types?.includes('Files')) { event.preventDefault(); box.classList.add('cr-materials-over'); } }, { signal });
    box.addEventListener('dragleave', () => box.classList.remove('cr-materials-over'), { signal });
    box.addEventListener('drop', event => {
      box.classList.remove('cr-materials-over');
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!files.length) return;
      event.preventDefault(); event.stopPropagation(); add(fromFiles(files));
    }, { signal });
  }
  if (bridge?.chooseAttachmentFolder) {
    kit.button(row, 'Add a folder…', async () => {
      try { const chosen = await bridge.chooseAttachmentFolder(); if (chosen) add([asFolder(chosen)]); }
      catch { note.textContent = 'The folder could not be chosen. Try again, or paste its path below.'; }
    }, signal);
  }
  const typed = el('div', 'cr-materials-typed'), input = el('input', 'cr-input');
  input.type = 'text'; input.placeholder = bridge?.getPathForFile ? 'Or paste a full path, e.g. ~/Documents/course/notes.pdf' : 'Paste a full path, e.g. ~/Documents/course/notes.pdf';
  input.setAttribute('aria-label', 'Path of a file or folder to add');
  const commit = () => { if (input.value.trim() && add(input.value.split(/\r?\n/))) input.value = ''; };
  input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); } }, { signal });
  typed.append(input); kit.button(typed, 'Add', commit, signal);
  box.append(typed);
  draw();
  // A path still sitting in the box when the dialog is confirmed counts too.
  return { get() { if (input.value.trim()) { if (!add(input.value.split(/\r?\n/))) throw new Error(note.textContent); input.value = ''; } return [...paths]; } };
}
