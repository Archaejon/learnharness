'use strict';
// The real screens against the real backend, through a fake of the public plugin UI.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseHTML } = require('linkedom');
const { activate: activateBackend } = require('../src/backend.cjs');
const { fakeHost, outline, unitPlan } = require('./helpers.cjs');

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
async function fixture(t, options) {
  const host = fakeHost(t, options); activateBackend(host.ctx);
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  const store = new Map();
  const previous = {};
  const globals = { window, document, HTMLElement: window.HTMLElement, CustomEvent: window.CustomEvent, localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); } } };
  for (const [key, value] of Object.entries(globals)) { previous[key] = Object.getOwnPropertyDescriptor(globalThis, key); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); }
  const controller = new AbortController();
  const notifications = new Set(), menus = [], started = [], opened = [], views = {}, actions = {}, placements = [], codeBlocks = {};
  let refreshes = 0, settingsMount, sessionCounter = 0;
  const widget = (container, signal, render) => {
    let props, disposed = false;
    const handle = { update(next) { if (disposed) return; props = { ...props, ...next }; render(props); }, dispose() { if (disposed) return; disposed = true; container.replaceChildren(); } };
    signal?.addEventListener('abort', () => handle.dispose(), { once: true });
    return (initial) => { props = initial; render(props); return handle; };
  };
  const overlay = (props, { signal }) => {
    const container = document.createElement('section'); container.setAttribute('role', 'dialog'); container.setAttribute('aria-label', props.title); document.body.append(container);
    const scope = new AbortController(); let cleanup, disposed = false;
    const handle = { dispose() { if (disposed) return; disposed = true; scope.abort(); if (typeof cleanup === 'function') cleanup(); container.remove(); }, update() {} };
    cleanup = props.content(container, scope.signal);
    signal?.addEventListener('abort', () => handle.dispose(), { once: true });
    return handle;
  };
  const ctx = {
    signal: controller.signal, manifest: { id: 'courses' }, cleanup() {},
    registerView(view) { views[view.id] = view; return () => {}; },
    registerAction(action) { actions[action.id] = action; return () => {}; },
    placeAction(placement) { placements.push(placement); return () => {}; },
    refreshActions() { refreshes++; },
    registerSettings(mount) { settingsMount = mount; return () => {}; },
    registerCodeBlock(renderer) { codeBlocks[renderer.language] = renderer; return () => {}; },
    onNotification(listener) { notifications.add(listener); return () => notifications.delete(listener); },
    onResync() { return () => {}; }, onAppEvent() { return () => {}; },
    call: (operation, input) => host.call(operation, input === undefined ? undefined : structuredClone(input)).then(structuredClone),
    app: {
      pathname: () => '/plugins/courses/home', openView: id => opened.push(`view:${id}`), openSession: id => opened.push(id),
      async startSession(options) { const id = `chat_new_${++sessionCounter}`; started.push({ id, ...options }); host.sessions.push({ id, title: options.title ?? options.prompt, ...(options.kind === 'practice' ? { kind: 'practice' } : {}) }); return id; },
    },
    ui: {
      mountButton: (container, props, { signal }) => widget(container, signal, p => {
        container.replaceChildren(); const b = document.createElement('button'); b.textContent = p.label; b.disabled = !!p.disabled; b.dataset.variant = p.variant ?? ''; b.onclick = () => p.onClick(); container.append(b);
      })(props),
      mountBadge: (container, props, { signal }) => widget(container, signal, p => { container.textContent = p.text; })(props),
      mountMarkdown: (container, props, { signal }) => widget(container, signal, p => { container.textContent = p.text; })(props),
      mountSettingsRows: (container, props, { signal }) => widget(container, signal, p => { container.rows = p.rows; })(props),
      openDialog: overlay, openSurface: overlay,
      openMenu(anchor, props) { menus.push(props.items); return { dispose() {}, update() {} }; },
    },
  };
  const frontend = await import('../src/main.js');
  frontend.activate(ctx);
  const container = document.createElement('main'); document.body.append(container);
  const viewScope = new AbortController();
  const unmount = views.home.mount(container, viewScope.signal);
  t.after(() => { viewScope.abort(); unmount?.(); controller.abort(); for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
  const notify = async () => { for (const listener of notifications) listener({ topic: 'changed' }); await settle(); };
  const buttons = (root = document.body) => [...root.querySelectorAll('button')];
  const button = (label, root) => buttons(root).find(b => (typeof label === 'string' ? b.textContent === label : label.test(b.textContent))) ?? assert.fail(`No button ${label}; have: ${buttons(root).map(b => b.textContent).join(' | ')}`);
  const click = async (label, root) => { button(label, root).click(); await settle(); };
  const dialog = () => document.querySelector('[role=dialog]');
  await settle();
  return { host, document, container, ctx, notify, button, buttons, click, dialog, menus, started, opened, actions, placements, codeBlocks, settle, settings: () => { const c = document.createElement('div'); document.body.append(c); settingsMount(c, viewScope.signal); return c; }, refreshes: () => refreshes };
}
const sessionContext = sessionId => ({ placement: 'top-bar', surface: 'session', sessionId, kind: 'teaching' });

test('new course → intake session → outline → planned unit → lesson → next lesson', async t => {
  const f = await fixture(t);
  assert.match(f.container.textContent, /No courses yet\./);
  await f.click('New course');
  const goal = f.dialog().querySelector('textarea');
  await f.click('Start', f.dialog());
  assert.match(f.dialog().querySelector('[role=alert]').textContent, /Say what you want to learn first/);
  goal.value = 'Hold everyday conversations in Damascene Arabic';
  // Course materials: pasted paths are listed, a relative one is refused, one can be removed again.
  const pathBox = f.dialog().querySelector('.cr-materials-typed input');
  pathBox.value = 'notes.pdf'; await f.click('Add', f.dialog());
  assert.match(f.dialog().querySelector('.cr-materials-note').textContent, /not a full path/);
  pathBox.value = '/home/me/arabic/book.pdf\n~/arabic/audio/'; await f.click('Add', f.dialog());
  assert.deepEqual([...f.dialog().querySelectorAll('.cr-material-name')].map(x => x.textContent), ['book.pdf', 'audio (folder)']);
  pathBox.value = '/home/me/arabic/extra.txt'; await f.click('Add', f.dialog());
  f.dialog().querySelector('[aria-label="Remove extra.txt"]').click();
  pathBox.value = '/home/me/arabic/list.csv'; // still in the box when Start is pressed
  await f.click('Start', f.dialog());
  assert.equal(f.started.length, 1);
  assert.match(f.started[0].prompt, /These are my course materials[\s\S]*`\/home\/me\/arabic\/book\.pdf`\n- `~\/arabic\/audio\/` \(folder\)\n- `\/home\/me\/arabic\/list\.csv`$/);
  assert.match(f.started[0].prompt, /I want to set up a course\.\n\nHold everyday conversations/);
  assert.deepEqual(f.opened, [f.started[0].id]);
  assert.equal(f.host.instructionsFor(f.started[0].id, 'prober').length, 1, 'bound before the session is opened');
  assert.match(f.container.textContent, /Setting up: finish the short assessment/);
  assert.equal(f.button('Continue course setup').dataset.variant, 'default');

  await f.host.tool(f.started[0].id, 'teacher', 'course_save_outline', outline());
  await f.notify();
  assert.match(f.container.textContent, /Damascene Arabic/); assert.match(f.container.textContent, /Planning the lessons of “Suffixes on nouns”/);
  assert.match(f.container.textContent, /Module 1 · Suffixes[\s\S]*1\.1Suffixes on nouns[\s\S]*Module 2 · Past narration[\s\S]*The verb come/);
  assert.match(f.container.textContent, /Already known/);
  await f.host.finish(f.host.pendingTask('plan-unit-v1').id, 'succeeded', unitPlan());
  await f.notify();
  assert.match(f.container.textContent, /0 of 3 units|1 of 3 units/);
  await f.click('Start next lesson');
  assert.equal(f.started.length, 2); assert.equal(f.started[1].kind, undefined);
  assert.equal(f.started[1].title, '1.1.1 One suffix set');
  const lessonChat = f.started[1].id;
  assert.match(f.host.instructionsFor(lessonChat, 'teacher')[0], /T1: my \/ your/);
  assert.match(f.container.textContent, /Suffixes on nouns · One suffix set/);
  await f.click('Continue lesson'); // an in-progress lesson is resumed, not restarted
  assert.equal(f.started.length, 2); assert.equal(f.opened.at(-1), lessonChat);

  // Session top-bar buttons exist only in sessions the plugin started.
  assert.equal(f.actions.course.hidden(sessionContext('chat_unrelated')), true);
  assert.equal(f.actions.course.hidden(sessionContext(lessonChat)), false);
  assert.equal(f.actions['next-lesson'].hidden(sessionContext(lessonChat)), true, 'not until the lesson is complete');
  await f.host.tool(lessonChat, 'teacher', 'course_lesson_complete', { summary: 'Done.', targets: [{ target: 'T1', outcome: 'secure' }, { target: 'T2', outcome: 'shaky', note: 'slow' }], items: [{ kind: 'vocab', prompt: 'my house', answer: 'بيتي', target: 'T1' }] });
  await f.notify();
  assert.equal(f.actions['next-lesson'].hidden(sessionContext(lessonChat)), false);
  assert.ok(f.refreshes() > 0);
  await f.actions['next-lesson'].run(sessionContext(lessonChat));
  assert.equal(f.started.length, 3); assert.equal(f.started[2].title, '1.1.2 Plural suffixes');
  assert.match(f.host.instructionsFor(f.started[2].id, 'prober')[0], /Carried over[\s\S]*his \/ her — shaky: slow/);
  // Lesson details expand to show targets and outcomes.
  await f.notify();
  // The unit tile shows lessons as nodes; picking one shows its targets and outcomes.
  const nodes = [...f.container.querySelectorAll('.cr-lesson-node')];
  assert.deepEqual(nodes.map(n => n.textContent), ['✓', '2']);
  assert.ok(nodes[1].classList.contains('cr-node-next'));
  nodes[0].click(); await f.settle();
  assert.match(f.container.textContent, /Lesson 1: One suffix set/);
  assert.match(f.container.textContent, /his \/ hershaky/); assert.match(f.container.textContent, /1 word from this lesson/);
  // The lesson's closing ```words``` fence lists its words with a way to practise them, and the top bar has Words.
  assert.equal(f.actions['lesson-words'].hidden(sessionContext(lessonChat)), false);
  assert.equal(f.actions['lesson-words'].hidden(sessionContext('chat_unrelated')), true);
  f.ctx.app.pathname = () => `/chat/${lessonChat}`;
  const card = f.document.createElement('div'); f.document.body.append(card);
  f.codeBlocks.words.mount(card, { language: 'words', source: '', meta: '', incomplete: false, signal: new AbortController().signal });
  await f.settle();
  assert.match(card.textContent, /This lesson's words · 1my house/); assert.match(card.textContent, /Go through them again|Practise 1 now/); assert.match(card.textContent, /See all/);
  f.ctx.app.pathname = () => '/plugins/courses/home';
  // Course sessions are kept out of the sidebar's session list.
  assert.ok(f.started.every(session => session.listed === false));
  // Practice beside the lessons: every item of the unit, no ratings, no schedule change.
  const before = JSON.stringify((await f.host.call('list-items', { courseId: (await f.host.call('get-state')).courses[0].id })).map(i => i.schedule));
  f.container.querySelector('.cr-node-tile').click(); await f.settle();
  const practice = () => [...f.document.querySelectorAll('[role=dialog]')].find(d => d.getAttribute('aria-label') === 'Words practice');
  assert.match(practice().textContent, /Words practice: Suffixes on nouns/); assert.match(practice().textContent, /1 of 1 · practice does not change your review schedule/);
  await f.click('Show answer', practice());
  assert.equal(f.buttons(practice()).some(b => b.textContent === 'Good'), false, 'no ratings in practice');
  await f.click('Finish', practice());
  assert.match(practice().textContent, /That was all 1 item\./);
  await f.click('Close', practice());
  assert.equal(JSON.stringify((await f.host.call('list-items', { courseId: (await f.host.call('get-state')).courses[0].id })).map(i => i.schedule)), before);
  // The whole unit on one page.
  [...f.container.querySelectorAll('.cr-node-tile')].find(t => t.textContent.includes('Review')).click(); await f.settle();
  const review = () => [...f.document.querySelectorAll('[role=dialog]')].find(d => d.getAttribute('aria-label').startsWith('Unit review'));
  assert.match(review().textContent, /What this unit is for[\s\S]*Attach every pronoun suffix[\s\S]*1\. One suffix set[\s\S]*my \/ yoursecure[\s\S]*Done\.[\s\S]*بيتي[\s\S]*2\. Plural suffixes[\s\S]*Not taken yet\./);
});

test('the unit quiz screen: answer, feedback, score, review lesson after a fail', async t => {
  const f = await fixture(t);
  await f.host.call('save-settings', { quizLength: 4 });
  const created = await f.host.call('create-course', { goal: 'Arabic' });
  f.host.sessions.push({ id: 'chat_i', title: 'i' });
  await f.host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_i' });
  await f.host.tool('chat_i', 'teacher', 'course_save_outline', outline());
  await settle();
  await f.host.finish(f.host.pendingTask('plan-unit-v1').id, 'succeeded', unitPlan());
  let state = await f.host.call('get-state');
  for (const [i, lesson] of state.courses[0].modules[0].units[0].lessons.entries()) {
    f.host.sessions.push({ id: `chat_l${i}`, title: 'l' });
    await f.host.call('bind-lesson', { lessonId: lesson.id, chatId: `chat_l${i}` });
    await f.host.tool(`chat_l${i}`, 'teacher', 'course_lesson_complete', { summary: 'ok', targets: lesson.targets.map((_, j) => ({ target: `T${j + 1}`, outcome: 'secure' })) });
  }
  await settle();
  await f.notify();
  assert.match(f.container.textContent, /Preparing the unit quiz…/);
  await f.host.finish(f.host.pendingTask('unit-quiz-v1').id, 'succeeded', { questions: [
    { type: 'choice', prompt: 'Pick the right one', options: ['alpha', 'beta', 'gamma'], correct: 2, explanation: 'Beta is right.', objective: 1 },
    { type: 'typed', prompt: 'Type “my house”', accept: ['بيتي', 'bēti'], explanation: 'bēt + -i.', objective: 1 },
    { type: 'open', prompt: 'Why does badd- take noun suffixes?', modelAnswer: 'It began as a noun phrase.', explanation: 'History.', objective: 2 },
    { type: 'choice', prompt: 'Second choice question', options: ['one', 'two', 'three'], correct: 1, explanation: 'One.', objective: 2 },
  ] });
  await f.notify();
  await f.click('Take unit quiz');
  const quiz = () => f.document.querySelector('[role=dialog]');
  assert.match(quiz().textContent, /4 questions · pass mark 80%/);
  await f.click('Start quiz', quiz());
  // Q1: options are shuffled; pick a wrong one and see the right one marked.
  assert.match(quiz().textContent, /Question 1 of 4/);
  assert.equal(f.button('Next question', quiz()).disabled, true);
  const options = [...quiz().querySelectorAll('.cr-option')];
  options.find(o => o.textContent.includes('alpha')).click(); await settle();
  assert.ok(options.find(o => o.textContent.includes('alpha')).classList.contains('cr-wrong'));
  assert.ok(options.find(o => o.textContent.includes('beta')).classList.contains('cr-right'));
  assert.match(quiz().textContent, /✗ Not right[\s\S]*Beta is right\./);
  await f.click('Next question', quiz());
  // Q2: typed, matched without pointing or case.
  const input = quiz().querySelector('input.cr-typed'); input.value = 'Bēti';
  await f.click('Check', quiz());
  assert.match(quiz().textContent, /✓ Right[\s\S]*Accepted: بيتي  ·  bēti/);
  await f.click('Next question', quiz());
  // Q3: open, self-marked against the model answer.
  assert.equal(f.button('Next question', quiz()).disabled, true);
  await f.click('Show model answer', quiz());
  assert.match(quiz().textContent, /Model answer[\s\S]*It began as a noun phrase\./);
  await f.click('Partly right', quiz());
  await f.click('Next question', quiz());
  // Q4: wrong again → 1.5 / 4.
  [...quiz().querySelectorAll('.cr-option')].find(o => o.textContent.includes('three')).click(); await settle();
  await f.click('Finish quiz', quiz());
  assert.match(quiz().textContent, /38%[\s\S]*Not passed — the pass mark is 80%/);
  assert.match(quiz().textContent, /A review lesson has been added to this unit/);
  assert.match(quiz().textContent, /Your answers[\s\S]*Pick the right one[\s\S]*Your answer[\s\S]*alpha[\s\S]*Right answer[\s\S]*beta/);
  await f.click('Start review lesson', quiz());
  assert.equal(quiz(), null, 'the quiz closes when the review lesson starts');
  assert.match(f.started.at(-1).title, /Review before retaking the quiz/);
  await f.notify();
  assert.match(f.container.textContent, /Quiz 38%/);
});

test('settings rows save through the backend and report validation errors', async t => {
  const f = await fixture(t);
  const panel = f.settings(); await settle();
  const rows = [...panel.querySelectorAll('div')].find(d => d.rows).rows;
  assert.deepEqual(rows.map(r => r.key), ['autoPlan', 'plannerSlot', 'warmupItems', 'quizLength', 'passMark', 'retention', 'dayStart', 'newPerDay']);
  assert.equal(rows.find(r => r.key === 'passMark').value, 80);
  await rows.find(r => r.key === 'passMark').onChange(70);
  assert.equal((await f.host.call('get-state')).settings.passMark, 0.7);
  await assert.rejects(rows.find(r => r.key === 'warmupItems').onChange(99), /0 to 12/);
  assert.match(panel.querySelector('[role=alert]').textContent, /0 to 12/);
});

test('a vocabulary list: create, import through the item browser, then review in the trainer', async t => {
  const f = await fixture(t);
  await f.click('New vocabulary list');
  f.dialog().querySelectorAll('input')[0].value = 'Damascene words';
  f.dialog().querySelectorAll('input')[1].value = 'ar-SY';
  await f.click('Create', f.dialog());
  assert.equal(f.dialog(), null);
  assert.match(f.container.textContent, /Damascene words[\s\S]*No entries yet\./);
  await f.click('Add entries');
  const browser = () => [...f.document.querySelectorAll('[role=dialog]')].find(d => d.getAttribute('aria-label').startsWith('Review items'));
  assert.match(browser().textContent, /No review items yet/);
  await f.click('Import vocabulary…', browser());
  const importDialog = () => [...f.document.querySelectorAll('[role=dialog]')].find(d => d.getAttribute('aria-label') === 'Import vocabulary');
  assert.equal(importDialog().querySelector('input').value, 'ar-SY', 'the list language is offered for audio');
  importDialog().querySelector('textarea').value = 'بيت\thouse\tbēt\nشو | what | šū';
  await f.click('Import', importDialog());
  assert.equal(importDialog(), undefined, 'a clean import closes the dialog');
  assert.match(browser().textContent, /2 items · 0 due now · 2 not started/); assert.match(browser().textContent, /بيتbēt · house/);
  // Add a plain question by hand.
  await f.click('Add item', browser());
  const add = () => [...f.document.querySelectorAll('[role=dialog]')].find(d => d.getAttribute('aria-label') === 'Add review item');
  const kind = add().querySelector('select'); for (const option of kind.querySelectorAll('option')) option.toggleAttribute('selected', option.value === 'fact'); kind.dispatchEvent(new f.document.defaultView.Event('change'));
  const areas = add().querySelectorAll('textarea'); areas[0].value = 'Who wrote the Syrian Arabic reference grammar?'; areas[1].value = 'Cowell';
  await f.click('Save', add());
  assert.equal(add()?.querySelector('[role=alert]').textContent ?? '', '', 'saving reported an error');
  assert.match(browser().textContent, /3 items/);
  // Review from the browser: the surface closes and the trainer opens.
  await f.click('Review now', browser());
  // Words and concepts are reviewed apart: the two words first, the fact in a sitting of its own.
  let label = 'Words review';
  const trainer = () => [...f.document.querySelectorAll('[role=dialog]')].find(d => d.getAttribute('aria-label') === label);
  assert.equal(browser(), undefined); assert.match(trainer().textContent, /Words review: Damascene words/); assert.match(trainer().textContent, /0 learning · 0 due · 2 new/);
  let rated = 0;
  const sitting = async () => { for (let guard = 0; guard < 12 && !/Nothing more to review right now/.test(trainer().textContent); guard++) {
    const input = trainer().querySelector('input.cr-typed');
    if (input) { input.value = /house/.test(trainer().textContent) ? 'bet' : 'wrong'; }
    await f.click('Show answer', trainer());
    if (input) assert.match(trainer().textContent, input.value === 'bet' ? /✓ Matches/ : /✗ Does not match/);
    assert.match(trainer().textContent, /4 · \d/, 'rating buttons show the next interval');
    await f.click('Easy', trainer()); rated++;
  } };
  await sitting();
  assert.equal(rated, 2);
  assert.match(trainer().textContent, /2 items: 2 in review/);
  await f.click('Close', trainer());
  await f.notify();
  assert.doesNotMatch(f.container.textContent, /Words \(/);
  // A concept is asked as a question the app marks. The questions are written in the background the first time.
  const courseId = (await f.host.call('get-state')).courses[0].id;
  await f.host.call('next-card', { courseId, kinds: 'concepts' });
  await f.host.finish(f.host.pendingTask('write-variants-v1').id, 'succeeded', { items: [{ n: 1, variants: [{ type: 'choice', question: 'Which fits?', options: ['right one', 'wrong one', 'other one'], answer: 0, why: 'Because of the rule.' }] }] });
  await f.settle();
  label = 'Concepts review';
  await f.click('Concepts (1)');
  assert.match(trainer().textContent, /Concepts review/); assert.doesNotMatch(trainer().textContent, /house/);
  assert.match(trainer().textContent, /Use it/); assert.match(trainer().textContent, /Which fits\?/);
  assert.equal(f.buttons(trainer()).some(b => b.textContent === 'Good'), false, 'the app marks it: no self-rating');
  [...trainer().querySelectorAll('.cr-apply-option')].find(b => /wrong one/.test(b.textContent)).click(); await f.settle();
  assert.match(trainer().textContent, /✗ Not right/); assert.match(trainer().textContent, /Because of the rule/); assert.match(trainer().textContent, /The idea this question uses/);
  assert.ok(trainer().querySelector('.cr-apply-option.cr-right')); assert.ok(trainer().querySelector('.cr-apply-option.cr-wrong'));
  await f.click('Next', trainer());
  assert.match(trainer().textContent, /Not yet: this one comes back/);
  [...trainer().querySelectorAll('.cr-apply-option')].find(b => /right one/.test(b.textContent)).click(); await f.settle();
  assert.match(trainer().textContent, /✓ Correct/); assert.ok(f.buttons(trainer()).some(b => b.textContent === 'That was a guess'));
  await f.click('Next', trainer());
  for (let guard = 0; guard < 6 && !/Nothing more to review right now/.test(trainer().textContent); guard++) { [...trainer().querySelectorAll('.cr-apply-option')].find(b => /right one/.test(b.textContent)).click(); await f.settle(); await f.click('Next', trainer()); }
  assert.match(trainer().textContent, /Nothing more to review right now/);
  await f.click('Close', trainer());
  await f.notify();
  assert.match(f.container.textContent, /3 items · 0 due · 0 new today/);
});

test('say blocks in lessons: text always, a play button only while speech is on', async t => {
  const f = await fixture(t);
  const mount = (meta, source) => { const c = f.document.createElement('div'); f.document.body.append(c); const scope = new AbortController(); const cleanup = f.codeBlocks.say.mount(c, { language: 'say', source, meta, incomplete: false, signal: scope.signal }); return { c, cleanup }; };
  const shown = mount('lang=ar-SY', 'شو عملت مبارح؟\n'), hidden = mount('lang=ar-SY hidden', 'رحت عالسوق');
  assert.equal(shown.c.textContent, 'شو عملت مبارح؟'); assert.equal(shown.c.querySelector('.cr-say-text').lang, 'ar-SY');
  assert.equal(shown.c.querySelector('button'), null, 'no play button while speech is off');
  assert.match(hidden.c.textContent, /Audio is off/); assert.doesNotMatch(hidden.c.textContent, /رحت/);
  await f.host.call('save-settings', { tts: { provider: 'browser' } });
  await f.notify();
  assert.ok(shown.c.querySelector('button'), 'mounted blocks pick up the setting without a reload');
  assert.equal(hidden.c.querySelector('button').textContent, 'Listen'); assert.doesNotMatch(hidden.c.textContent, /رحت|Audio is off/);
  // No built-in voices in this window: the failure is shown beside the button, not thrown.
  hidden.c.querySelector('button').click(); await f.settle();
  assert.match(hidden.c.querySelector('.cr-speak-error').textContent, /no built-in voices/);
  // A half-streamed block shows its text as it arrives, with no button.
  const c = f.document.createElement('div');
  f.codeBlocks.say.mount(c, { language: 'say', source: 'شو', meta: 'lang=ar-SY', incomplete: true, signal: new AbortController().signal });
  assert.equal(c.querySelector('button'), null); assert.equal(c.textContent, 'شو');
  shown.cleanup(); hidden.cleanup();
  assert.equal(shown.c.children.length, 0);
});

test('sentence blocks: matching coloured blocks, and a build prompt that hides the answer until asked', async t => {
  const f = await fixture(t);
  const source = 'target: [كيف]1 [حضرتك]2؟\nreading: [keef]1 [ḥaḍərtak]2?\nmeaning: [How]1 are [you]2?\nliteral: How your-presence?\ntags: formal, to a man\n';
  const mount = meta => { const c = f.document.createElement('div'); f.document.body.append(c); f.codeBlocks.sentence.mount(c, { language: 'sentence', source, meta, incomplete: false, signal: new AbortController().signal }); return c; };
  const shown = mount('lang=ar-SY');
  const blocks = [...shown.querySelectorAll('.cr-block')];
  assert.deepEqual(blocks.map(b => [b.textContent, b.dataset.block]), [['How', '1'], ['you', '2'], ['كيف', '1'], ['حضرتك', '2'], ['keef', '1'], ['ḥaḍərtak', '2']]);
  assert.equal(blocks[0].style.color, blocks[2].style.color); assert.notEqual(blocks[0].style.color, blocks[1].style.color);
  assert.equal(shown.querySelector('.cr-sentence-meaning').textContent, 'How are you?', 'words without a counterpart stay, uncoloured');
  assert.equal(blocks[2].title, 'keef', 'pointing at a block shows how it is read');
  assert.match(shown.textContent, /formalto a man/); assert.match(shown.textContent, /Literally: How your-presence\?/);
  assert.equal(shown.querySelector('.cr-sentence-target').lang, 'ar-SY');
  const build = mount('lang=ar-SY build');
  assert.equal(build.querySelector('.cr-sentence-answer').hidden, true);
  assert.match(build.textContent, /Put it together and say it aloud/);
  [...build.querySelectorAll('button')].find(b => b.textContent === 'Show answer').click(); await f.settle();
  assert.equal(build.querySelector('.cr-sentence-answer').hidden, false);
  // Unfinished or malformed blocks fall back to their text.
  const raw = f.document.createElement('div');
  f.codeBlocks.sentence.mount(raw, { language: 'sentence', source: 'just words', meta: '', incomplete: false, signal: new AbortController().signal });
  assert.equal(raw.textContent, 'just words');
});

test('the course page opens a course chat, once, and reopens it afterwards', async t => {
  const f = await fixture(t);
  const created = await f.host.call('create-course', { goal: 'Arabic' });
  f.host.sessions.push({ id: 'chat_i', title: 'i' });
  await f.host.call('bind-intake', { courseId: created.courseId, chatId: 'chat_i' });
  await f.host.tool('chat_i', 'teacher', 'course_save_outline', outline());
  await f.notify();
  await f.click('Change this course'); await f.settle();
  const chat = f.started.at(-1);
  assert.match(chat.title, /^Course chat: Damascene Arabic/); assert.equal(chat.listed, false); assert.equal(f.opened.at(-1), chat.id);
  assert.equal((await f.host.call('get-state')).sessions[chat.id].type, 'advisor');
  await f.notify();
  const count = f.started.length;
  await f.click('Course chat'); await f.settle();
  assert.equal(f.started.length, count, 'no second session'); assert.equal(f.opened.at(-1), chat.id);
});
