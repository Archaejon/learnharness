// ```sentence``` fences in language lessons: a sentence and its meaning shown as
// matching coloured blocks, and a "build it" variant where the learner assembles
// the sentence in their head before revealing it.
//
//   ```sentence lang=ar-SY
//   target: [كيف]1 [حضرتك]2؟
//   reading: [keef]1 [ḥaḍərtak]2?
//   meaning: [How]1 are [you]2?
//   literal: How your-presence?
//   forms: 2 = you, masc. sing.
//   tags: formal, to a man
//   ```
//
// A bracketed block and its number pair up across the lines; text outside
// brackets has no counterpart. `sentence … build` hides target and reading.
import { el } from './ui.js';

const PALETTE = ['#38bdf8', '#f472b6', '#facc15', '#4ade80', '#c084fc', '#fb923c', '#2dd4bf', '#f87171'];
const KEYS = ['target', 'reading', 'meaning', 'literal', 'tags', 'note', 'forms'];

/** "[How]1 are [you]2?" → [{text:'How', block:1}, {text:' are '}, {text:'you', block:2}, {text:'?'}] */
export function parseBlocks(line) {
  const parts = [], pattern = /\[([^\]]+)\](\d{1,2})/g;
  let last = 0, match;
  while ((match = pattern.exec(line))) {
    if (match.index > last) parts.push({ text: line.slice(last, match.index) });
    parts.push({ text: match[1], block: Number(match[2]) });
    last = pattern.lastIndex;
  }
  if (last < line.length) parts.push({ text: line.slice(last) });
  return parts;
}
export function parseSentence(source) {
  const out = {};
  for (const raw of source.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z]+)\s*:\s*(.*\S)\s*$/.exec(raw);
    if (match && KEYS.includes(match[1].toLowerCase())) out[match[1].toLowerCase()] = match[2];
  }
  return out;
}
const plain = parts => parts.map(part => part.text).join('');

export function registerSentenceBlock(ctx, kit, speech) {
  if (typeof ctx.registerCodeBlock !== 'function') return () => {};
  return ctx.registerCodeBlock({ language: 'sentence', mount: (container, block) => mountSentence(kit, speech, container, block) });
}
/** Draw one sentence. `block.only` shows a single side, for the front of a review card: 'target' or 'meaning'. */
export function mountSentence(kit, speech, container, block) {
    const only = block.only ?? null;
    const meta = block.meta || '';
    const language = /(?:^|\s)lang(?:uage)?=["']?([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/.exec(meta)?.[1] ?? '';
    const build = /(?:^|\s)build(?:\s|$)/.test(meta);
    const root = el('div', `cr-root cr-sentence${build ? ' cr-sentence-build' : ''}`);
    container.append(root);
    const data = parseSentence(block.source);
    // While the block is still streaming, or if it is not in the expected shape, show its text plainly.
    if (block.incomplete || !data.target || !data.meaning) { root.append(el('pre', 'cr-sentence-raw', block.source)); return () => root.remove(); }
    const target = parseBlocks(data.target), meaning = parseBlocks(data.meaning), reading = data.reading ? parseBlocks(data.reading) : null;
    const spoken = plain(target);
    // forms: 2 = you, masc. sing.; 4 = plural — which form a block is, shown under its meaning.
    const forms = new Map();
    for (const part of (data.forms ?? '').split(';')) { const m = /^\s*(\d{1,2})\s*[=:]\s*(.*\S)\s*$/.exec(part); if (m) forms.set(Number(m[1]), m[2]); }
    let scope = null;
    const draw = () => {
      scope?.abort(); scope = new AbortController(); root.replaceChildren();
      const signal = AbortSignal.any([block.signal, scope.signal]);
      const chips = [];
      const line = (parts, className, dir) => {
        const row = el('div', `cr-sentence-line ${className}`); if (dir) row.dir = dir;
        for (const part of parts) {
          const span = el('span', part.block ? 'cr-block' : 'cr-block-plain', part.text);
          if (part.block) {
            span.style.color = PALETTE[(part.block - 1) % PALETTE.length]; span.dataset.block = String(part.block);
            const partner = reading?.find(r => r.block === part.block)?.text;
            const form = forms.get(part.block);
            if (className !== 'cr-sentence-reading' && (partner || form)) span.title = [partner, form].filter(Boolean).join(' · ');
            if (form && className === 'cr-sentence-meaning') { span.classList.add('cr-block-tagged'); span.append(el('small', 'cr-block-form', form)); }
            chips.push(span);
          }
          row.append(span);
        }
        return row;
      };
      if (data.tags) { const tags = el('div', 'cr-sentence-tags'); for (const tag of data.tags.split(',').map(t => t.trim()).filter(Boolean)) tags.append(el('span', 'cr-sentence-tag', tag)); root.append(tags); }
      if (only === 'target') { root.replaceChildren(); const front = line(target, 'cr-sentence-target', 'auto'); if (language) front.lang = language; root.append(front); return; }
      root.append(line(meaning, 'cr-sentence-meaning'));
      if (only === 'meaning') return;
      const answer = el('div', 'cr-sentence-answer');
      const targetLine = line(target, 'cr-sentence-target', 'auto'); if (language) targetLine.lang = language;
      answer.append(targetLine);
      if (reading) answer.append(line(reading, 'cr-sentence-reading'));
      if (data.literal) answer.append(el('div', 'cr-muted cr-sentence-literal', `Literally: ${data.literal}`));
      if (data.note) answer.append(el('div', 'cr-muted cr-sentence-literal', data.note));
      const controls = el('div', 'cr-sentence-controls');
      if (speech.enabled()) speech.playButton(controls, kit, () => ({ text: spoken, language }), signal, { label: 'Play', showLabel: true });
      if (build) {
        // Think first: the blocks are known, the sentence is new.
        answer.hidden = true;
        const prompt = el('div', 'cr-muted cr-sentence-prompt', 'Put it together and say it aloud, then check.');
        root.append(prompt);
        const reveal = kit.button(root, 'Show answer', () => { answer.hidden = false; reveal.slot.hidden = true; prompt.hidden = true; }, signal);
        if (controls.children.length) answer.append(controls);
        root.append(answer);
      } else {
        root.append(answer);
        if (controls.children.length) root.append(controls);
      }
      // Pointing at a block lights up its counterparts on the other lines.
      const light = number => { for (const chip of chips) chip.classList.toggle('cr-block-lit', number !== null && chip.dataset.block === number); };
      for (const chip of chips) {
        chip.addEventListener('pointerenter', () => light(chip.dataset.block), { signal });
        chip.addEventListener('pointerleave', () => light(null), { signal });
      }
    };
    draw();
    const off = speech.subscribe(draw);
    return () => { off(); scope?.abort(); root.remove(); };
}
