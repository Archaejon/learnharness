// The words of a lesson, a unit or a course: what was collected, how well each
// is known (stage, memory strength, when it comes back), and a way to practise
// them. Also the ```words``` fence a lesson ends with.
import { el, icons, lifetime, message, whenText, STAGE_LABEL, STAGE_HINT } from './ui.js';
import { formChips } from './trainer.js';

const STAGES = ['new', 'learning', 'familiar', 'known'];
const FILTERS = [['all', 'All'], ['words', 'Words'], ['sentences', 'Sentences'], ['now', 'To practise now'], ['new', 'New'], ['learning', 'Learning'], ['familiar', 'Familiar'], ['known', 'Known']];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dayName = (at, index) => (index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : new Date(at).toLocaleDateString(undefined, { weekday: 'short' }));

/** Stage counts as one stacked bar with a legend. */
export function stageBar(parent, stages) {
  const total = STAGES.reduce((sum, stage) => sum + (stages[stage] ?? 0), 0);
  const wrap = el('div', 'cr-stages'), bar = el('div', 'cr-stage-bar'), legend = el('div', 'cr-stage-legend');
  bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', STAGES.map(stage => `${STAGE_LABEL[stage]}: ${stages[stage] ?? 0}`).join(', '));
  for (const stage of STAGES) {
    const count = stages[stage] ?? 0;
    if (count) { const part = el('i', `cr-stage-${stage}`); part.style.flexGrow = String(count); bar.append(part); }
    const key = el('span', 'cr-stage-key'); key.title = STAGE_HINT[stage];
    key.append(el('i', `cr-stage-dot cr-stage-${stage}`), el('span', '', `${STAGE_LABEL[stage]} ${count}`)); legend.append(key);
  }
  if (!total) bar.append(el('i', 'cr-stage-empty'));
  wrap.append(bar, legend); parent.append(wrap);
  return wrap;
}
function strengthMeter(word) {
  const meter = el('span', 'cr-strength'), value = word.strength;
  const lit = value === null ? 0 : value >= 95 ? 5 : value >= 90 ? 4 : value >= 80 ? 3 : value >= 65 ? 2 : 1;
  meter.title = value === null ? 'Not practised yet' : `About ${value}% likely to be remembered right now`;
  meter.setAttribute('role', 'img'); meter.setAttribute('aria-label', meter.title);
  for (let i = 0; i < 5; i++) meter.append(el('i', i < lit ? 'cr-strength-on' : ''));
  return meter;
}
const returns = word => (word.suspended ? 'Suspended' : word.stage === 'new' ? 'Waiting for a first practice' : word.isDue ? 'Due now' : `Back ${whenText(word.due)}`);

/** `scope` is `{courseId}`, `{unitId}`, `{lessonId}` or `{chatId}` (a lesson's session). */
export function openWords({ ctx, kit, speech, scope, title, signal, onChanged, train, browse, kinds = 'vocab' }) {
  let handle;
  const concepts = kinds === 'concepts', Name = concepts ? 'Concepts' : 'Words';
  handle = ctx.ui.openSurface({ title: Name, background: 'opaque', onClose: () => { speech.stop(); onChanged?.(); }, content: (container, hostSignal) => {
    const life = lifetime(signal, hostSignal, ctx.signal), s = life.signal;
    const root = el('div', 'cr-root cr-vws'); container.append(root);
    const error = el('p', 'cr-error'); error.setAttribute('role', 'alert');
    const body = el('div', 'cr-vws-body'); root.append(error, body);
    body.append(el('p', 'cr-muted', 'Loading…'));
    let data = null, filter = 'all', page = lifetime(s);
    const showError = cause => { if (!s.aborted) error.textContent = cause ? message(cause) : ''; };
    const load = async () => { data = await ctx.call('words', { ...scope, kinds }); if (!s.aborted) draw(); };
    const go = (practice) => { const within = data.scope.lessonId ? { lessonId: data.scope.lessonId } : data.scope.unitId ? { unitId: data.scope.unitId } : { courseId: data.scope.courseId }; handle?.dispose(); train({ ...within, kinds }, heading(), practice); };
    const switchTo = other => { handle?.dispose(); openWords({ ctx, kit, speech, scope, title, signal, onChanged, train, browse, kinds: other }); };
    const heading = () => title ?? data?.lesson?.title ?? data?.courseTitle ?? '';

    function draw() {
      page.abort(); page = lifetime(s); body.replaceChildren();
      const ps = page.signal, sum = data.summary, words = data.words;
      body.append(el('p', 'cr-muted', data.lesson ? `${data.courseTitle} · lesson` : data.courseTitle), el('h2', 'cr-quiz-title', `${Name}: ${heading()}`));
      const other = data.other?.total ? data.other : null, otherLabel = other ? `${other.kinds === 'concepts' ? 'Concepts' : 'Words'} (${other.total})` : '';
      if (!words.length) {
        body.append(el('p', 'cr-muted', concepts
          ? 'No concepts yet. Lessons add the patterns, rules and facts they teach here, apart from the words.'
          : data.lesson
          ? 'No words have been collected from this lesson yet. They are picked up from the lesson\'s coloured sentence blocks as it goes, and from what the teacher records at the end.'
          : 'No words yet. Lessons add them as you learn: each coloured block of a model sentence becomes a word here.'));
        if (other) { const row = el('div', 'cr-actions'); body.append(row); kit.button(row, otherLabel, () => switchTo(other.kinds), ps); }
        return;
      }
      const waiting = sum.due + sum.fresh;
      body.append(el('p', waiting ? 'cr-due' : 'cr-muted', [
        plural(sum.total, 'item'), waiting ? `${waiting} to practise now` : 'nothing to practise right now',
        sum.reviewedToday ? `${plural(sum.reviewedToday, 'answer')} today${sum.forgottenToday ? ` (${sum.forgottenToday} forgotten)` : ''}` : '',
        !waiting && sum.nextDueAt ? `next one comes back ${whenText(sum.nextDueAt)}` : '',
      ].filter(Boolean).join(' · ')));
      stageBar(body, sum.stages);
      // What the schedule brings back over the coming week.
      const peak = Math.max(1, ...sum.forecast.map(f => f.count));
      const forecast = el('div', 'cr-forecast'); body.append(forecast);
      forecast.setAttribute('role', 'img'); forecast.setAttribute('aria-label', `Coming back: ${sum.forecast.map((f, i) => `${dayName(f.day, i)} ${f.count}`).join(', ')}`);
      sum.forecast.forEach((f, i) => {
        const col = el('div', 'cr-forecast-day'), bar = el('i'); bar.style.height = `${Math.round((f.count / peak) * 100)}%`;
        const track = el('div', 'cr-forecast-track'); track.append(bar);
        col.append(el('span', 'cr-forecast-count', f.count ? String(f.count) : ''), track, el('span', 'cr-muted', dayName(f.day, i))); forecast.append(col);
      });
      body.append(el('p', 'cr-muted cr-forecast-note', 'When your items come back. Each answer you rate moves its item: Again brings it back in minutes, Good and Easy push it further away each time.'));
      const actions = el('div', 'cr-actions'); body.append(actions);
      if (waiting) kit.button(actions, `Practise ${waiting} now`, () => go(false), ps, { variant: 'default' }).slot.setAttribute('data-plugin-initial-focus', '');
      kit.button(actions, 'Go through all once', () => go(true), ps, { title: 'Extra practice that does not change the review schedule' });
      if (other) kit.button(actions, otherLabel, () => switchTo(other.kinds), ps, { variant: 'ghost', title: other.kinds === 'concepts' ? 'The patterns, rules and facts taught in lessons, reviewed apart from the words' : 'The words and sentences, reviewed apart from the concepts' });
      if (browse && !data.scope.lessonId) kit.button(actions, 'Edit items…', () => { handle?.dispose(); browse(); }, ps, { variant: 'ghost' });
      // Words collected before forms were recorded: a model reads them once and labels who, gender and number.
      const forms = data.forms;
      if (!concepts && forms?.available && (forms.untagged || forms.status)) {
        const note = el('div', 'cr-vw-tagging'); body.append(note);
        if (forms.status === 'working') { note.append(el('p', 'cr-muted', 'Adding grammar tags (who, gender, number) to your words…')); setTimeout(() => { if (!ps.aborted) load().catch(showError); }, 3000); }
        else {
          if (forms.error) note.append(el('p', 'cr-error', forms.error));
          if (forms.untagged) {
            note.append(el('p', 'cr-muted', `${plural(forms.untagged, 'word')} ${forms.untagged === 1 ? 'has' : 'have'} no grammar tag yet. A tag says which form a word is (for example “speaking to a woman” or “about a man”) and is shown with the meaning when you are asked to produce it, so each prompt has one answer.`));
            const row = el('div', 'cr-actions'); note.append(row);
            kit.button(row, 'Add grammar tags', () => { ctx.call('tag-words', { courseId: data.scope.courseId }).then(load).catch(showError); }, ps, { title: 'Uses one call to your planning model' });
          }
        }
      }
      const chips = el('div', 'cr-tabs cr-vw-filters'); body.append(chips);
      const matches = (word, key) => key === 'all' || (key === 'words' ? !word.sentence : key === 'sentences' ? word.sentence : key === 'now' ? word.isDue || (word.stage === 'new' && !word.suspended) : word.stage === key);
      for (const [key, label] of FILTERS) {
        if (concepts && (key === 'words' || key === 'sentences')) continue;
        const count = words.filter(w => matches(w, key)).length;
        if (key !== 'all' && !count) continue;
        const chip = el('button', `cr-tab${filter === key ? ' cr-tab-on' : ''}`, `${label} ${count}`); chip.type = 'button';
        chip.setAttribute('aria-pressed', String(filter === key));
        chip.addEventListener('click', () => { filter = key; draw(); }, { signal: ps });
        chips.append(chip);
      }
      const list = el('div', 'cr-vw-list'); body.append(list);
      let lastLesson;
      for (const word of words.filter(w => matches(w, filter))) {
        if (!data.scope.lessonId && word.lessonId !== lastLesson) {
          lastLesson = word.lessonId;
          const from = word.lessonId ? data.lessons[word.lessonId] : null;
          list.append(el('h3', 'cr-vw-group', from ? `${from.unitTitle} · ${from.title}` : 'Added by hand or imported'));
        }
        const row = el('div', `cr-vw${word.suspended ? ' cr-vw-off' : ''}${word.sentence ? ' cr-vw-sentence' : ''}`); list.append(row);
        const play = el('span', 'cr-vw-play'); row.append(play);
        if (word.term && speech.enabled()) speech.playButton(play, kit, () => ({ text: word.term, language: word.language ?? data.language }), ps);
        const main = el('div', 'cr-vw-main'); row.append(main);
        if (word.term) {
          const term = el('span', 'cr-vw-term', word.term); term.dir = 'auto'; if (word.language) term.lang = word.language;
          const gloss = el('span', 'cr-muted', [word.reading, word.meaning ?? word.prompt].filter(Boolean).join(' · '));
          if (word.form && !(word.meaning ?? '').includes(`(${word.form})`)) { gloss.append(' '); formChips(gloss, word.form, 'cr-card-form-chip cr-vw-form'); }
          else if (word.ambiguous) { const warn = el('span', 'cr-vw-ambiguous', 'same meaning as another word'); warn.title = 'Another of your words has this meaning and nothing tells them apart. Add a form (who, gender, number) with “Add grammar tags”, or edit the item.'; gloss.append(' ', warn); }
          main.append(term, gloss);
          if (word.example) { const example = el('span', 'cr-muted cr-vw-example', word.example); example.dir = 'auto'; example.title = word.exampleMeaning ?? ''; main.append(example); }
        } else main.append(el('span', 'cr-vw-prompt', word.prompt), el('span', 'cr-muted', word.answer));
        const state = el('div', 'cr-vw-state'); row.append(state);
        const chip = el('span', `cr-stage-chip cr-stage-${word.stage}`, STAGE_LABEL[word.stage]); chip.title = STAGE_HINT[word.stage];
        state.append(chip, strengthMeter(word), el('span', `cr-muted cr-vw-when${word.isDue ? ' cr-due' : ''}`, returns(word)));
        if (word.lapses) state.append(el('span', 'cr-muted cr-vw-when', `forgotten ${word.lapses}×`));
        kit.button(row, 'Word options', anchor => {
          kit.menu(anchor, [
            { key: 'suspend', label: word.suspended ? 'Bring back into review' : 'Leave out of review', onSelect: () => { ctx.call('update-item', { itemId: word.id, suspended: !word.suspended }).then(load).catch(showError); } },
            { key: 'remove', label: 'Remove this item', onSelect: () => { ctx.call('delete-items', { itemIds: [word.id] }).then(load).catch(showError); } },
          ], ps);
        }, ps, { variant: 'ghost', iconOnly: true, size: 'icon-sm', icon: icons.more });;
      }
    }
    load().catch(showError);
    return () => { life.abort(); speech.stop(); root.remove(); };
  } }, { signal });
  if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
  return handle;
}

/** ```words``` at the end of a lesson: its words, and a button to practise them there and then. */
export function registerWordsBlock(ctx, kit, { train, show }) {
  if (typeof ctx.registerCodeBlock !== 'function') return () => {};
  return ctx.registerCodeBlock({ language: 'words', mount(container, block) {
    const root = el('div', 'cr-root cr-vws-card'); container.append(root);
    if (block.incomplete) return () => root.remove();
    const path = ctx.app.pathname(), chatId = path.startsWith('/chat/') ? decodeURIComponent(path.slice('/chat/'.length)) : null;
    if (!chatId) return () => root.remove();
    let page = null;
    const load = () => ctx.call('words', { chatId, kinds: 'vocab' }).then(data => {
      if (block.signal.aborted) return;
      page?.abort(); page = lifetime(block.signal); root.replaceChildren();
      const ps = page.signal, sum = data.summary, waiting = sum.due + sum.fresh;
      const concepts = data.other?.total ? data.other : null;
      const conceptsButton = parent => { if (concepts) kit.button(parent, `Concepts (${concepts.total})`, () => show({ lessonId: data.scope.lessonId }, data.lesson?.title, undefined, 'concepts'), ps, { variant: 'ghost', title: 'What this lesson taught besides words, reviewed on its own' }); };
      if (!data.words.length) { root.append(el('p', 'cr-muted', 'No words were collected from this lesson.')); if (concepts) { const row = el('div', 'cr-actions'); root.append(row); conceptsButton(row); } return; }
      root.append(el('p', 'cr-vws-card-title', `This lesson's words · ${data.words.length}`));
      const chips = el('div', 'cr-vws-card-chips'); root.append(chips);
      for (const word of data.words.slice(0, 14)) {
        const chip = el('span', `cr-vw-chip cr-stage-${word.stage}`, word.term ?? word.prompt); chip.dir = 'auto';
        chip.title = [word.reading, word.meaning ?? word.answer, STAGE_LABEL[word.stage]].filter(Boolean).join(' · '); chips.append(chip);
      }
      if (data.words.length > 14) chips.append(el('span', 'cr-muted', `+${data.words.length - 14} more`));
      root.append(el('p', 'cr-muted', waiting
        ? `${waiting} to practise now. Rate each answer and it comes back just before you would forget it.`
        : sum.nextDueAt ? `All practised. The next one comes back ${whenText(sum.nextDueAt)}.` : 'All practised.'));
      const actions = el('div', 'cr-actions'); root.append(actions);
      const within = { lessonId: data.scope.lessonId, kinds: 'vocab' };
      if (waiting) kit.button(actions, `Practise ${waiting} now`, () => train(within, data.lesson?.title, false, load), ps, { variant: 'default' });
      else kit.button(actions, 'Go through them again', () => train(within, data.lesson?.title, true, load), ps);
      kit.button(actions, 'See all', () => show({ lessonId: data.scope.lessonId }, data.lesson?.title), ps, { variant: 'ghost' });
      conceptsButton(actions);
    }).catch(() => { if (!block.signal.aborted) root.replaceChildren(); }); // not a course lesson: show nothing
    void load();
    return () => { page?.abort(); root.remove(); };
  } });
}
