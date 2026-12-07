'use strict';
const { randomUUID } = require('node:crypto');
const { openStore, defaults } = require('./store.cjs');
const domain = require('./domain.cjs');
const prompts = require('./prompts.cjs');
const scheduler = require('./scheduler.cjs');
const trainer = require('./trainer.cjs');
const { batch } = require('./batch.cjs');
const cloze = require('./cloze.cjs');
const anki = require('./anki.cjs');
const speech = require('./tts.cjs');
const { createInput } = require('./input.cjs');
const { createVideos } = require('./videos.cjs');
const { createWords } = require('./words.cjs');
const { createAsk } = require('./ask.cjs');
const { createAdvisor } = require('./advisor.cjs');
const { createVariants } = require('./variants.cjs');
const { createGraphLayer } = require('./graphlayer.cjs');

const fail = (message) => { throw new Error(message); };
const TERMINAL = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const toolText = (text, details) => ({ content: [{ type: 'text', text }], details: details ?? text });

function validateSettings(patch, old) {
  const allowed = new Set(Object.keys(defaults()));
  for (const key of Object.keys(patch)) if (!allowed.has(key)) fail(`Unsupported setting: ${key}`);
  const s = { ...old, ...patch };
  // Speech settings are patched field by field, so one row can be saved alone.
  if (patch.tts !== undefined) { if (!patch.tts || typeof patch.tts !== 'object' || Array.isArray(patch.tts)) fail('Invalid speech settings.'); s.tts = speech.validate(patch.tts, old.tts); }
  if (!Number.isInteger(s.newPerDay) || s.newPerDay < 0 || s.newPerDay > 200) fail('New items per day must be a whole number from 0 to 200.');
  if (!Number.isFinite(s.retention) || s.retention < 0.7 || s.retention > 0.99) fail('Desired retention must be between 70% and 99%.');
  for (const key of ['learningSteps', 'relearningSteps']) {
    if (!Array.isArray(s[key]) || !s[key].length || s[key].some((v, i, a) => !Number.isSafeInteger(v) || v < 1 || v >= 1440 || (i > 0 && v <= a[i - 1]))) fail('Use nonempty, increasing whole-minute steps shorter than one day.');
  }
  if (!Number.isInteger(s.dayStart) || s.dayStart < 0 || s.dayStart > 23) fail('Study-day start must be a whole hour from 0 to 23.');
  if (!Number.isInteger(s.warmupItems) || s.warmupItems < 0 || s.warmupItems > 12) fail('Warm-up review items must be a whole number from 0 to 12.');
  if (typeof s.autoPlan !== 'boolean') fail('Automatic planning must be on or off.');
  if (!['strong', 'cheap'].includes(s.plannerSlot)) fail('The planning model must be the strong or cheap slot.');
  if (!Number.isInteger(s.quizLength) || s.quizLength < 4 || s.quizLength > 30) fail('Quiz length must be a whole number from 4 to 30.');
  if (!Number.isFinite(s.passMark) || s.passMark < 0.5 || s.passMark > 1) fail('The pass mark must be between 50% and 100%.');
  return s;
}

// ── worker inputs ─────────────────────────────────────────────────────────
function outlineLines(c, currentUnitId) {
  const lines = [];
  for (const [mi, m] of c.modules.entries()) {
    lines.push(`- Module ${mi + 1}: ${m.title}${m.summary ? ` — ${m.summary}` : ''}`);
    for (const [ui, u] of m.units.entries()) {
      const status = domain.unitStatus(u);
      lines.push(`  - Unit ${mi + 1}.${ui + 1}: ${u.title}${u.id === currentUnitId ? '  ← plan this unit' : status === 'mastered' ? '  (already held; skipped)' : status === 'complete' || status === 'quiz' ? '  (taught)' : ''}`);
    }
  }
  return lines.join('\n');
}
function lessonReport(unit, lesson) {
  if (!lesson.outcome) return null;
  const weak = lesson.outcome.targets.filter(t => t.outcome !== 'secure').map(t => `${lesson.targets.find(x => x.id === t.targetId)?.label ?? 'target'} (${t.outcome}${t.note ? `: ${t.note}` : ''})`);
  return `- [${unit.title} · ${lesson.title}] ${lesson.outcome.summary}${weak.length ? ` Not secure: ${weak.join('; ')}.` : ''}${lesson.outcome.notes ? ` Notes: ${lesson.outcome.notes}` : ''}`;
}
function planPrompt(state, unitId) {
  const { course: c, module: m, unit } = domain.locateUnit(state, unitId);
  const pos = domain.position(c, unit.id, null);
  const earlier = [];
  for (const { unit: u } of domain.units(c)) {
    if (u.id === unit.id) break;
    for (const l of u.lessons) { const r = lessonReport(u, l); if (r) earlier.push(r); }
    const attempt = u.quiz.attempts.at(-1);
    if (attempt) {
      const lost = [...new Set(attempt.results.filter(r => r.score < 1).map(r => u.quiz.questions.find(q => q.id === r.questionId)?.objective).filter(Boolean))].map(n => u.objectives[n - 1]).filter(Boolean);
      earlier.push(`- [${u.title} · unit quiz] ${Math.round(attempt.score * 100)}% (${attempt.passed ? 'passed' : 'not passed'}).${lost.length ? ` Lost marks on: ${lost.join('; ')}.` : ''}`);
    }
  }
  const weakItems = domain.courseItems(state, c.id).filter(i => i.latestRating !== null && i.latestRating <= 2).slice(-15).map(i => `- [${i.kind}] ${i.prompt} ⇒ ${i.answer}`);
  return [
    `# Course: ${c.title}`, `Goal: ${c.goal}`, `Subject kind: ${c.subject}`,
    `## Learner profile\n${c.profile}`,
    ...(c.teachingNotes ? [`## Teaching notes\n${c.teachingNotes}`] : []),
    ...((c.materials ?? []).length ? [`## Course materials the learner provided\nYou cannot open these files here; each lesson's teacher can, and will teach from the part that fits. Where the learner profile or a unit summary says which chapter, section or pages a unit draws on, plan the lessons to follow that part in its order and name it in each lesson's approach.\n${domain.materialLines(c)}`] : []),
    `## Outline\n${outlineLines(c, unit.id)}`,
    `# Unit to plan: ${pos.moduleIndex}.${pos.unitIndex} ${unit.title} (module “${m.title}”)`,
    ...(unit.summary ? [unit.summary] : []),
    `Objectives:\n${unit.objectives.map((o, i) => `${i + 1}. ${o}`).join('\n')}`,
    earlier.length ? `# How earlier lessons went (oldest first)\n${earlier.slice(-10).join('\n')}` : '# How earlier lessons went\nNo lessons have been taught yet; this is the first unit to be taught.',
    ...((c.notes ?? []).length ? [`# Notes left by the teacher\n${c.notes.slice(-8).map(n => `- ${n.text}`).join('\n')}`] : []),
    ...(weakItems.length ? [`# Review items the learner is currently weak on\n${weakItems.join('\n')}`] : []),
    'Plan the lessons for this unit and submit them.',
  ].join('\n\n');
}
function quizInput(state, unitId) {
  const { course: c, unit } = domain.locateUnit(state, unitId);
  const items = Object.values(state.items).filter(i => i.unitId === unit.id && !i.suspended).slice(0, 60).map((item, i) => ({ ref: `I${i + 1}`, id: item.id }));
  return { unitId, courseId: c.id, length: state.settings.quizLength, unit: { objectives: unit.objectives }, items };
}
function quizPrompt(state, input) {
  const { course: c, module: m, unit } = domain.locateUnit(state, input.unitId);
  const lessons = unit.lessons.filter(l => l.status === 'done').map(l => {
    const outcomes = new Map((l.outcome?.targets ?? []).map(t => [t.targetId, t]));
    return `### ${l.title}\nGoal: ${l.goal}\n${l.targets.map(t => `- ${t.label}${t.detail ? ` — ${t.detail}` : ''}${outcomes.get(t.id) ? ` [${outcomes.get(t.id).outcome}]` : ''}`).join('\n')}${l.outcome?.summary ? `\nOutcome: ${l.outcome.summary}` : ''}`;
  });
  const items = input.items.map(({ ref, id }) => { const i = state.items[id]; return `- ${ref} [${i.kind}] ${i.prompt} ⇒ ${i.answer}`; });
  return [
    `# Course: ${c.title}`, `Subject kind: ${c.subject}`, `Goal: ${c.goal}`,
    `## Learner profile\n${c.profile}`,
    ...(c.teachingNotes ? [`## Teaching notes\n${c.teachingNotes}`] : []),
    `# Unit: ${unit.title} (module “${m.title}”)`,
    `Objectives:\n${unit.objectives.map((o, i) => `${i + 1}. ${o}`).join('\n')}`,
    `# Lessons taught\n${lessons.join('\n\n') || 'No lesson reports are available; write the quiz from the objectives.'}`,
    ...(items.length ? [`# Review items recorded in this unit\n${items.join('\n')}`] : []),
    `Write a quiz of ${input.length} questions and submit it.`,
  ].join('\n\n');
}
function examContext(state, unitId) {
  const { course: c, module: m, unit } = domain.locateUnit(state, unitId);
  const lessons = unit.lessons.filter(l => l.outcome).map(l => `- ${l.title}: ${l.outcome.summary}`);
  return [
    `Course: ${c.title} (${c.subject}). Goal: ${c.goal}`,
    `Unit: ${unit.title} (module “${m.title}”)`,
    `### Learner profile\n${c.profile}`,
    ...(c.teachingNotes ? [`### Teaching notes\n${c.teachingNotes}`] : []),
    `### Unit objectives\n${unit.objectives.map((o, i) => `${i + 1}. ${o}`).join('\n')}`,
    ...(lessons.length ? [`### What the lessons covered\n${lessons.join('\n')}`] : []),
  ].join('\n\n');
}

function activate(ctx) {
  if (!ctx.workers?.register || !ctx.learning?.listSessions || !ctx.inference?.catalog) fail('This app build does not provide the plugin capabilities required by Courses.');
  const store = openStore(ctx.dataDirectory);
  const tts = speech.createTts({ directory: ctx.dataDirectory, signal: ctx.signal, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) });
  const observers = new Map();
  let disposed = false;
  const alive = () => { if (disposed || ctx.signal.aborted) fail('Courses is disabled.'); };
  const notify = () => { if (!disposed && !ctx.signal.aborted) { try { ctx.events.emit('changed'); } catch { /* notification only */ } } };
  // `courseId` promises the change stays inside that course (see store.cjs); only its file is rewritten.
  function change(update, courseId) { alive(); const result = store.change(update, courseId); notify(); scheduleRegions(); return result; }
  // The knowledge graph draws one region per session. A course's sessions (the one it grew from,
  // its setup, lessons and examiner sessions) share one region named after the course instead.
  let regionTimer = null, graphLayer = null; // the learner layer; created once the handlers it needs exist
  function syncRegions() {
    regionTimer = null;
    if (disposed || ctx.signal.aborted) return;
    graphLayer?.sync();
    if (typeof ctx.learning.setSessionRegion !== 'function') return;
    try {
      const s = store.get(), titles = new Map(s.courses.map(c => [c.id, c.title])), wanted = new Map();
      for (const c of s.courses) if (c.sourceChatId) wanted.set(c.sourceChatId, c.id);
      for (const [chatId, binding] of Object.entries(s.bindings)) if (titles.has(binding.courseId)) wanted.set(chatId, binding.courseId);
      for (const session of ctx.learning.listSessions()) {
        const courseId = wanted.get(session.id), current = session.region;
        if (courseId) {
          const region = { id: `course:${courseId}`, label: String(titles.get(courseId)).slice(0, 120) };
          if (current?.id !== region.id || current?.label !== region.label) ctx.learning.setSessionRegion(session.id, region);
        } else if (current?.id?.startsWith('course:')) ctx.learning.setSessionRegion(session.id, null);
      }
    } catch (error) { console.error('[courses] could not group sessions in the knowledge graph:', error); }
  }
  function scheduleRegions() { if (regionTimer === null && !disposed) { regionTimer = setTimeout(syncRegions, 400); regionTimer.unref?.(); } }
  ctx.cleanup(() => { if (regionTimer !== null) clearTimeout(regionTimer); });
  ctx.cleanup(() => { disposed = true; for (const off of observers.values()) off(); observers.clear(); });

  // ── background work: unit plans and quizzes ──────────────────────────────
  async function resolveModel(settings) {
    const catalog = await ctx.inference.catalog(); alive();
    const pin = catalog.slots?.[settings.plannerSlot];
    if (!pin?.model) fail(`Configure the ${settings.plannerSlot} model slot in Settings → Agent → Models first.`);
    if (!catalog.models.some(m => m.provider === pin.model.provider && m.id === pin.model.id)) fail('The selected planning model is unavailable. Choose a configured model.');
    return { ...pin.model, ...(pin.thinkingLevel ? { thinkingLevel: pin.thinkingLevel } : {}) };
  }
  const job = (unit, kind) => kind === 'plan' ? unit.plan : unit.quiz;
  const busyStatus = { plan: 'planning', quiz: 'generating' };
  function settle(kind, unitId, requestId, task) {
    if (disposed || ctx.signal.aborted) return;
    try {
      change(s => {
        let located; try { located = domain.locateUnit(s, unitId); } catch { return; } // course deleted meanwhile
        const { unit } = located, j = job(unit, kind);
        if (j.status !== busyStatus[kind] || j.requestId !== requestId) return; // superseded or already applied
        if (task.status !== 'succeeded') {
          const reason = task.status === 'cancelled' ? 'was cancelled' : task.status === 'interrupted' ? 'was interrupted (the app closed or the plugin was disabled)' : `failed (${task.error?.message || task.error?.code || task.status})`;
          j.status = 'failed'; j.error = `${kind === 'plan' ? 'Lesson planning' : 'Quiz generation'} ${reason}.`; delete j.requestId; delete j.taskId;
          return;
        }
        try {
          if (kind === 'plan') domain.applyUnitPlan(unit, task.result, Date.now());
          else { domain.applyQuiz(unit, task.result, task.input, Date.now()); delete unit.quiz.requestId; delete unit.quiz.taskId; }
        } catch (error) { j.status = 'failed'; j.error = `The result could not be used: ${error.message}`; delete j.requestId; delete j.taskId; }
      });
    } catch (error) { console.error('[courses] could not save a worker result:', error); }
  }
  function watch(kind, unitId, requestId, taskId) {
    if (observers.has(taskId)) return;
    let last = '';
    observers.set(taskId, ctx.workers.subscribe(taskId, task => {
      const current = `${task.status}:${task.turns}:${task.activity}`;
      if (current !== last) { last = current; notify(); }
    }));
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (disposed || ctx.signal.aborted) return;
      settle(kind, unitId, requestId, ctx.workers.get(taskId));
      observers.get(taskId)?.(); observers.delete(taskId);
    }).catch(error => { if (!disposed && !ctx.signal.aborted) console.error('[courses] worker wait failed:', error); });
  }
  async function startJob(kind, unitId, purpose) {
    alive();
    const before = domain.locateUnit(store.get(), unitId);
    if (job(before.unit, kind).status === busyStatus[kind]) return;
    if (kind === 'plan' && before.unit.lessons.some(domain.lessonTaken)) fail('Lessons in this unit have already started, so it cannot be planned again.');
    if (kind === 'plan' && before.unit.mastered) fail('This unit is marked as already held. Include it in the course first.');
    if (kind === 'quiz' && !before.unit.lessons.some(l => l.status === 'done')) fail('Finish at least one lesson in this unit before generating its quiz.');
    const model = await resolveModel(store.get().settings);
    const state = store.get();
    const { unit } = domain.locateUnit(state, unitId);
    if (job(unit, kind).status === busyStatus[kind]) return;
    const requestId = randomUUID();
    const input = kind === 'plan' ? { unitId } : quizInput(state, unitId);
    const prompt = kind === 'plan' ? planPrompt(state, unitId) : quizPrompt(state, input);
    // Durable intent first, so a restart can tell an interrupted job from none.
    change(s => {
      const u = domain.locateUnit(s, unitId).unit;
      if (kind === 'plan') u.plan = { status: 'planning', requestId, startedAt: Date.now() };
      else { u.quiz.status = 'generating'; u.quiz.requestId = requestId; delete u.quiz.error; }
    });
    try {
      const task = ctx.workers.start(kind === 'plan' ? 'plan-unit-v1' : 'unit-quiz-v1', {
        requestId, input, prompt, model, purpose, maxTurns: 6, timeoutMs: 900000, options: { timeoutMs: 420000 },
      });
      change(s => { job(domain.locateUnit(s, unitId).unit, kind).taskId = task.id; });
      watch(kind, unitId, requestId, task.id);
    } catch (error) {
      change(s => { const j = job(domain.locateUnit(s, unitId).unit, kind); j.status = 'failed'; j.error = `Could not start: ${error.message}`; delete j.requestId; });
      throw error;
    }
  }
  /** Automatic follow-on work. Failures are recorded on the unit, never thrown at a model tool. */
  function autoStart(kind, unitId) {
    if (!store.get().settings.autoPlan) return;
    startJob(kind, unitId, 'background').catch(error => {
      try { change(s => { const j = job(domain.locateUnit(s, unitId).unit, kind); if (j.status !== busyStatus[kind]) { j.status = 'failed'; j.error = error.message; } }); } catch { /* unit gone */ }
    });
  }
  function autoPlanNext(courseId) {
    const c = store.get().courses.find(x => x.id === courseId); if (!c) return;
    // Plan ahead while the learner takes the previous unit's quiz: the first
    // unplanned unit after the units whose lessons are finished.
    for (const { unit } of domain.units(c)) {
      const status = domain.unitStatus(unit);
      if (status === 'mastered' || status === 'complete' || status === 'quiz') continue;
      if (status === 'unplanned' && unit.plan.status !== 'failed') autoStart('plan', unit.id);
      return;
    }
  }
  function reconcile() {
    const tasks = ctx.workers.list();
    for (const c of store.get().courses) for (const { unit } of domain.units(c)) for (const kind of ['plan', 'quiz']) {
      const j = job(unit, kind);
      if (j.status !== busyStatus[kind]) continue;
      const task = tasks.find(t => t.requestId === j.requestId);
      if (!task) change(s => { const x = job(domain.locateUnit(s, unit.id).unit, kind); x.status = 'failed'; x.error = `${kind === 'plan' ? 'Lesson planning' : 'Quiz generation'} was interrupted before it started.`; delete x.requestId; delete x.taskId; });
      else if (TERMINAL.includes(task.status)) settle(kind, unit.id, j.requestId, task);
      else watch(kind, unit.id, j.requestId, task.id);
    }
  }
  // ── designing a course straight from an earlier session (no assessment session) ──
  function settleDesign(courseId, requestId, task) {
    if (disposed || ctx.signal.aborted) return;
    let applied = false;
    try {
      change(s => {
        const c = s.courses.find(x => x.id === courseId); if (!c) return; // deleted meanwhile
        const d = c.design; if (!d || d.status !== 'designing' || d.requestId !== requestId) return;
        if (task.status !== 'succeeded') {
          const reason = task.status === 'cancelled' ? 'was cancelled' : task.status === 'interrupted' ? 'was interrupted (the app closed or the plugin was disabled)' : `failed (${task.error?.message || task.error?.code || task.status})`;
          c.design = { status: 'failed', error: `Designing the course ${reason}.` }; return;
        }
        try { domain.applyOutline(c, task.result, Date.now()); delete c.design; applied = true; }
        catch (error) { c.design = { status: 'failed', error: `The result could not be used: ${error.message}` }; }
      });
    } catch (error) { console.error('[courses] could not save a course design:', error); }
    if (applied) autoPlanNext(courseId);
  }
  function watchDesign(courseId, requestId, taskId) {
    if (observers.has(taskId)) return;
    let last = '';
    observers.set(taskId, ctx.workers.subscribe(taskId, task => { const current = `${task.status}:${task.turns}:${task.activity}`; if (current !== last) { last = current; notify(); } }));
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (disposed || ctx.signal.aborted) return;
      settleDesign(courseId, requestId, ctx.workers.get(taskId));
      observers.get(taskId)?.(); observers.delete(taskId);
    }).catch(error => { if (!disposed && !ctx.signal.aborted) console.error('[courses] worker wait failed:', error); });
  }
  // Background workers cannot open files; they are told the materials exist and what the profile says of them.
  function materialsForWorker(c) {
    return (c.materials ?? []).length ? `\n\n## Course materials the learner provided\nYou cannot open these files here. The lessons can: each lesson's teacher is given the paths and reads the part it needs. Use the names as a hint to scope and order, and do not invent their contents.\n${domain.materialLines(c)}` : '';
  }
  async function startDesign(courseId) {
    alive();
    const model = await resolveModel(store.get().settings);
    const c = domain.course(store.get(), courseId);
    if (c.status !== 'intake') fail('This course already has its outline.');
    if (c.intakeChatId) fail('This course is being set up in its setup session. Finish it there.');
    if (!c.intakeDigest) fail('This course was not started from an earlier session.');
    if (c.design?.status === 'designing') return;
    const requestId = randomUUID();
    const prompt = `${c.statedGoal ? `## The learner's stated goal for the course\n${c.statedGoal}\n\n` : ''}## The earlier session\n${c.intakeDigest}${materialsForWorker(c)}`;
    change(s => { domain.course(s, courseId).design = { status: 'designing', requestId, startedAt: Date.now() }; });
    try {
      const task = ctx.workers.start('design-course-v1', { requestId, input: { courseId }, prompt, model, purpose: 'background', maxTurns: 6, timeoutMs: 900000, options: { timeoutMs: 420000 } });
      change(s => { domain.course(s, courseId).design.taskId = task.id; });
      watchDesign(courseId, requestId, task.id);
    } catch (error) {
      change(s => { domain.course(s, courseId).design = { status: 'failed', error: `Could not start: ${error.message}` }; });
      throw error;
    }
  }
  function reconcileDesigns() {
    const tasks = ctx.workers.list();
    for (const c of store.get().courses) {
      const d = c.design; if (d?.status !== 'designing') continue;
      const task = tasks.find(t => t.requestId === d.requestId);
      if (!task) change(s => { domain.course(s, c.id).design = { status: 'failed', error: 'Designing the course was interrupted before it started.' }; });
      else if (TERMINAL.includes(task.status)) settleDesign(c.id, d.requestId, task);
      else watchDesign(c.id, d.requestId, task.id);
    }
  }
  ctx.cleanup(ctx.workers.register({ id: 'design-course-v1', instructions: prompts.courseDesignInstructions, resultSchema: prompts.outlineParameters, validateResult: domain.validateOutline }));
  ctx.cleanup(ctx.workers.register({ id: 'plan-unit-v1', instructions: prompts.unitPlanInstructions, resultSchema: prompts.unitPlanSchema, validateResult: domain.validateUnitPlan }));
  ctx.cleanup(ctx.workers.register({ id: 'unit-quiz-v1', instructions: prompts.quizInstructions, resultSchema: prompts.quizSchema, validateResult: domain.validateQuiz }));
  reconcile();
  reconcileDesigns();
  scheduleRegions();

  // ── session instructions and tools (only in sessions this plugin started) ──
  // Lessons mention audio only when a voice can actually speak the course's language.
  function audioFor(state, c) {
    if (c.subject !== 'language' && c.subject !== 'text-study') return null;
    return trainer.canSpeak(state.settings.tts, c.language) ? { language: c.language } : null;
  }
  let advisor = null; // the course chat; created once the handlers it needs exist
  function bound(chatId) {
    const state = store.get(), binding = Object.hasOwn(state.bindings, chatId) ? state.bindings[chatId] : null;
    if (!binding) return null;
    const c = state.courses.find(x => x.id === binding.courseId);
    return c ? { state, binding, course: c } : null;
  }
  ctx.cleanup(ctx.registerInstructions({
    agents: ['prober', 'teacher', 'practice'],
    text(context) {
      const b = bound(context.chatId);
      if (!b) return undefined;
      if (b.binding.type === 'advisor') return advisor?.instructions(b, context.agent);
      if (b.binding.type === 'intake') return context.agent === 'prober' ? prompts.intakeProber(b.course) : context.agent === 'teacher' ? prompts.intakeTeacher(b.course) : undefined;
      if (b.binding.type === 'lesson') {
        let lesson; try { lesson = domain.locateLesson(b.state, b.binding.lessonId).lesson; } catch { return undefined; }
        if (lesson.session?.chatId !== context.chatId) return undefined;
        return context.agent === 'prober' ? prompts.lessonProber(lesson.session.brief) : context.agent === 'teacher' ? prompts.lessonTeacher(lesson.session.brief, b.course.subject, audioFor(b.state, b.course)) : undefined;
      }
      if (b.binding.type === 'exam' && context.agent === 'practice') {
        let unit; try { unit = domain.locateUnit(b.state, b.binding.unitId).unit; } catch { return undefined; }
        const exam = unit.exams?.[context.chatId];
        return exam ? prompts.exam(exam.context) : undefined;
      }
      return undefined;
    },
  }));
  const linked = (s, chatId) => Object.hasOwn(s.bindings, chatId) ? s.bindings[chatId] : fail('This session is no longer linked to a course.');
  const tool = (name, label, description, parameters, run) => ({
    name, label, description, parameters,
    execute: async (_toolCallId, input, signal) => {
      if (signal?.aborted || ctx.signal.aborted || disposed) throw new Error('Courses tool cancelled');
      return run(input ?? {});
    },
  });
  ctx.cleanup(ctx.registerTools({
    agents: ['prober', 'teacher', 'practice'],
    create(context) {
      const b = bound(context.chatId);
      if (!b) return [];
      const { chatId, agent } = context;
      if (b.binding.type === 'advisor') return agent === 'teacher' && advisor ? advisor.tools(b) : [];
      if (b.binding.type === 'intake' && agent === 'teacher') return [tool('course_save_outline', 'Save course outline',
        'Save (or replace) the outline of the course being designed in this intake session: modules, units with objectives, and the learner profile. Call it after presenting the map with plan_init. It can be called again to revise until the first lesson starts.',
        prompts.outlineParameters, input => {
          const c = change(s => domain.applyOutline(domain.course(s, b.binding.courseId), input, Date.now()));
          autoPlanNext(c.id);
          const total = c.modules.reduce((n, m) => n + m.units.length, 0), skipped = c.modules.reduce((n, m) => n + m.units.filter(u => u.mastered).length, 0);
          return toolText(`Course outline saved: “${c.title}”, ${c.modules.length} modules, ${total} units${skipped ? ` (${skipped} marked as already held and skipped)` : ''}. It is now on the learner's Courses page${store.get().settings.autoPlan ? ', and the lessons of the first unit are being planned in the background' : ''}. Present the outline to the learner and ask whether they want changes. Do not teach in this session.`, { ok: true, courseId: c.id, modules: c.modules.length, units: total });
        })];
      if (b.binding.type === 'lesson') {
        const reviewLog = tool('course_review_log', 'Log review results',
          'Record how the learner did on this lesson\'s due review items (the R-labels in the lesson brief). Each item can be logged once per lesson. This updates the spaced-repetition schedule.',
          prompts.reviewLogParameters, input => {
            const applied = change(s => domain.applyReviewLog(s, linked(s, chatId), input, Date.now(), chatId), store.get().bindings[chatId]?.courseId);
            return toolText(`Logged ${applied.length} review result${applied.length === 1 ? '' : 's'}: ${applied.map(a => `${a.ref}=${Object.keys(domain.RATINGS).find(k => domain.RATINGS[k] === a.rating)}`).join(', ')}.`, { ok: true, logged: applied.length });
          });
        if (agent === 'prober') return [reviewLog];
        if (agent === 'teacher') return [reviewLog, tool('course_lesson_complete', 'Complete lesson',
          'Record that this course lesson is complete: the outcome for every target, the review items to remember, and notes for later lessons. Call it exactly once, when all targets have been taught and checked or the learner asks to stop.',
          prompts.lessonCompleteParameters, input => {
            const result = change(s => {
              const r = domain.applyLessonComplete(s, linked(s, chatId), input, Date.now(), chatId);
              // Words the lesson's sentences taught join its review items without being listed by the teacher.
              if (wordBook) { wordBook.absorb(s, r.items); wordBook.collect(s, r.lesson.id, Date.now()); r.lesson.outcome.words = Object.values(s.items).filter(i => !i.sentence && i.lessonId === r.lesson.id && i.source === 'lesson').length; }
              return { courseId: r.course.id, unitId: r.unit.id, items: r.items.length, words: r.lesson.outcome.words ?? 0, repair: r.repair?.title ?? null, unitLessonsDone: r.unitLessonsDone, quizStatus: r.unit.quiz.status };
            });
            if (result.items) void questionBook?.auto(result.courseId).catch(() => {}); // ready by the time the concepts come up for review
            if (result.unitLessonsDone) { if (result.quizStatus === 'none' || result.quizStatus === 'failed') autoStart('quiz', result.unitId); autoPlanNext(result.courseId); }
            return toolText([
              `Lesson recorded as complete. ${result.items} review item${result.items === 1 ? '' : 's'} scheduled for future warm-ups.`,
              result.words ? `${result.words} word${result.words === 1 ? '' : 's'} from this lesson's sentence blocks ${result.words === 1 ? 'is' : 'are'} in the learner's review list, waiting for a first practice round.` : '',
              result.items + result.words ? 'End your closing message with an empty ```words fence on its own lines: it shows the learner these words with a button to practise them now.' : '',
              result.repair ? `Because a target was missed, a repair lesson (“${result.repair}”) has been placed next.` : '',
              result.unitLessonsDone ? 'That was the last lesson of this unit; the unit quiz is available from the Courses page.' : '',
              'Close the lesson for the learner now. Do not start new material.',
            ].filter(Boolean).join(' '), { ok: true, ...result });
          })];
        return [];
      }
      if (b.binding.type === 'exam' && agent === 'practice') return [tool('course_exam_report', 'Report exam result',
        'Record the result of this end-of-unit exam: a rating for each unit objective that was exercised, and a short summary. Call it once, at the end.',
        prompts.examReportParameters, input => {
          const saved = change(s => {
            const { unit } = domain.locateUnit(s, linked(s, chatId).unitId), exam = unit.exams?.[chatId] ?? fail('This exam session is no longer linked to its unit.');
            if (exam.report) fail('This exam has already been reported.');
            if (!Array.isArray(input.objectives) || !input.objectives.length) fail('Rate at least one objective.');
            const seen = new Set();
            const objectives = input.objectives.map((o, i) => {
              if (!Number.isInteger(o?.objective) || o.objective < 1 || o.objective > unit.objectives.length) fail(`objectives[${i}]: objective must be a number from 1 to ${unit.objectives.length}.`);
              if (seen.has(o.objective)) fail(`objectives[${i}]: objective ${o.objective} is listed twice.`);
              seen.add(o.objective);
              if (!domain.OUTCOMES.includes(o.rating)) fail(`objectives[${i}]: rating must be secure, shaky or missed.`);
              return { objective: o.objective, rating: o.rating, note: domain.text(o.note, 'note', 400, { optional: true }) };
            });
            exam.report = { at: Date.now(), summary: domain.text(input.summary, 'summary', 1500), objectives };
            return objectives.length;
          });
          return toolText(`Exam recorded (${saved} objective${saved === 1 ? '' : 's'} rated). Tell the learner how it went.`, { ok: true });
        })];
      return [];
    },
  }));

  // ── view model ────────────────────────────────────────────────────────────
  function sessionIds() { try { return new Set(ctx.learning.listSessions().map(s => s.id)); } catch { return null; } }
  // `input` is created after the first handlers are declared; the view only runs later.
  let readingLibrary = null, videoLibrary = null, wordBook = null, questionBook = null;
  const inputTotals = (s, courseId) => ({ ...(readingLibrary ? readingLibrary.totals(s, courseId) : { readings: 0, finished: 0, seconds: 0, working: false }), ...(videoLibrary ? videoLibrary.totals(s, courseId) : { videos: 0, watched: 0, videoSeconds: 0 }) });
  function activity(taskId) { if (!taskId) return undefined; try { const t = ctx.workers.get(taskId); return t.activity || t.status; } catch { return undefined; } }
  /** One half of the review (vocabulary or concepts): how many items, and how many wait now. */
  const split = (state, scope, now) => { const q = trainer.queue(state, scope, now); return { total: trainer.scopeItems(state, scope).length, due: q.ready.length + q.review.length, fresh: q.fresh.length }; };
  function view() {
    alive();
    const s = store.get(), now = Date.now(), live = sessionIds();
    const exists = id => !!id && (live === null || live.has(id));
    const sessions = {};
    const courses = s.courses.map(c => {
      const items = domain.courseItems(s, c.id);
      const next = domain.nextAction(c);
      const modules = c.modules.map(m => ({
        id: m.id, title: m.title, summary: m.summary,
        units: m.units.map(u => ({
          id: u.id, title: u.title, summary: u.summary, objectives: u.objectives, mastered: u.mastered, status: domain.unitStatus(u),
          plan: { status: u.plan.status, error: u.plan.error, activity: u.plan.status === 'planning' ? activity(u.plan.taskId) : undefined },
          quiz: {
            status: u.quiz.status, error: u.quiz.error, waived: !!u.quiz.waived, questions: u.quiz.questions.length, passed: domain.quizPassed(u),
            activity: u.quiz.status === 'generating' ? activity(u.quiz.taskId) : undefined,
            attempts: u.quiz.attempts.map(a => ({ at: a.at, score: a.score, passed: a.passed })),
          },
          items: (() => { const own = items.filter(i => i.unitId === u.id); return { total: own.length, vocab: own.filter(i => !i.suspended && i.kind === 'vocab' && !trainer.sentenceCard(i)).length, cloze: own.filter(i => !i.suspended && cloze.clozeable(i)).length, concepts: own.filter(i => !i.suspended && i.kind !== 'vocab').length, vocabDue: own.filter(i => !i.suspended && i.kind === 'vocab' && i.schedule.state !== 0 && scheduler.isDue(i.schedule, now, s.settings.dayStart)).length, conceptsDue: own.filter(i => !i.suspended && i.kind !== 'vocab' && i.schedule.state !== 0 && scheduler.isDue(i.schedule, now, s.settings.dayStart)).length, due: own.filter(i => i.schedule.state !== 0 && scheduler.isDue(i.schedule, now, s.settings.dayStart)).length }; })(),
          exams: Object.entries(u.exams ?? {}).filter(([chatId]) => exists(chatId)).map(([chatId, e]) => ({ chatId, startedAt: e.startedAt, report: e.report ?? null })),
          lessons: u.lessons.map(l => {
            const chatId = l.session?.chatId ?? null, missing = !!chatId && !exists(chatId);
            if (chatId && !missing) sessions[chatId] = { type: 'lesson', courseId: c.id, unitId: u.id, lessonId: l.id, done: l.status === 'done' };
            return { id: l.id, kind: l.kind, title: l.title, goal: l.goal, approach: l.approach, targets: l.targets, status: l.status, chatId: missing ? null : chatId, chatMissing: missing, outcome: l.outcome, words: items.filter(i => i.lessonId === l.id && i.kind === 'vocab').length, concepts: items.filter(i => i.lessonId === l.id && i.kind !== 'vocab').length, reviewsPlanned: l.session ? Object.keys(l.session.reviews).length : 0 };
          }),
        })),
      }));
      const intakeMissing = !!c.intakeChatId && !exists(c.intakeChatId);
      if (c.intakeChatId && !intakeMissing) sessions[c.intakeChatId] = { type: 'intake', courseId: c.id };
      const chatMissing = !!c.advisorChatId && !exists(c.advisorChatId);
      if (c.advisorChatId && !chatMissing) sessions[c.advisorChatId] = { type: 'advisor', courseId: c.id };
      return {
        id: c.id, title: c.title, goal: c.goal, subject: c.subject, status: c.status, archived: !!c.archived, createdAt: c.createdAt, updatedAt: c.updatedAt,
        intakeChatId: intakeMissing ? null : c.intakeChatId, courseChatId: chatMissing ? null : c.advisorChatId ?? null, sourceTitle: c.sourceTitle ?? null, materials: c.materials ?? [],
        design: c.design ? { status: c.design.status, error: c.design.error ?? null, activity: activity(c.design.taskId) ?? null } : null, profile: c.profile, teachingNotes: c.teachingNotes,
        progress: domain.progress(c), next, modules,
        language: c.language || null, level: c.level ?? null, input: inputTotals(s, c.id),
        review: (() => { const q = trainer.queue(s, { courseId: c.id }, now); const stages = { new: 0, learning: 0, familiar: 0, known: 0 }; for (const i of items) if (!i.suspended) stages[trainer.stageOf(i)]++; return { stages, total: items.length, due: q.ready.length + q.review.length, fresh: q.fresh.length, vocab: split(s, { courseId: c.id, kinds: 'vocab' }, now), cloze: split(s, { courseId: c.id, kinds: 'vocab', cloze: true }, now), concepts: split(s, { courseId: c.id, kinds: 'concepts' }, now), lessonDue: items.filter(i => i.schedule.state === 2 && scheduler.isDue(i.schedule, now, s.settings.dayStart)).length }; })(),
      };
    });
    // What a session's top-bar "Next lesson" button should do.
    for (const info of Object.values(sessions)) {
      const c = s.courses.find(x => x.id === info.courseId);
      info.next = c ? domain.nextAction(c) : { type: 'complete' };
    }
    const all = trainer.queue(s, null, now);
    return { revision: s.revision, settings: s.settings, speechKeys: tts.keyFlags(), courses, sessions, review: { due: all.ready.length + all.review.length, fresh: all.fresh.length, vocab: split(s, { kinds: 'vocab' }, now), cloze: split(s, { kinds: 'vocab', cloze: true }, now), concepts: split(s, { kinds: 'concepts' }, now) } };
  }

  // ── operations ────────────────────────────────────────────────────────────
  function register(name, handler) { ctx.handle(name, (input = {}) => { alive(); if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid operation input.'); return handler(input); }); }
  const chatId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) ? value : fail('Invalid session ID.');
  const session = (id) => ctx.learning.getSession(chatId(id)) ?? fail('That session no longer exists.');

  // Reading practice: its own operations and workers (input.cjs).
  readingLibrary = createInput({ ctx, store, change, register, notify, alive, resolveModel, domain, isDisposed: () => disposed || ctx.signal.aborted, observers });
  // Video for listening practice (videos.cjs).
  videoLibrary = createVideos({ ctx, store, change, register, domain });
  // Words collected from lessons, and how well each is known (words.cjs).
  wordBook = createWords({ ctx, store, change, register, domain, notify, resolveModel, observers, isDisposed: () => disposed || ctx.signal.aborted });
  // Practice questions for concepts, written once in the background (variants.cjs).
  questionBook = createVariants({ ctx, store, change, register, domain, resolveModel, observers, isDisposed: () => disposed || ctx.signal.aborted });
  createAsk({ ctx, store, register, domain, resolveModel });
  advisor = createAdvisor({ ctx, store, change, register, bound, tool, toolText, sessionIds, chatId, view, autoPlanNext });

  graphLayer = createGraphLayer({ ctx, store, change, register, resolveModel, isDisposed: () => disposed });
  register('get-state', view);
  register('save-settings', patch => { change(s => { s.settings = validateSettings(patch, s.settings); }); return view(); });
  register('list-sessions', () => {
    const s = store.get();
    return ctx.learning.listSessions().filter(x => x.kind !== 'practice' && !Object.hasOwn(s.bindings, x.id) && x.messageCount > 0)
      .map(x => ({ id: x.id, title: x.title, updatedAt: x.updatedAt, phase: x.phase }));
  });

  // Creating a course: the record first, then a native intake session bound to it.
  register('create-course', input => {
    const goal = domain.text(input.goal, 'What you want to learn', 4000);
    const materials = domain.materials(input.materials);
    let digest = null, sourceTitle = null;
    if (input.sourceChatId !== undefined && input.sourceChatId !== null && input.sourceChatId !== '') {
      const record = session(input.sourceChatId);
      digest = domain.sessionDigest(record) || null; sourceTitle = record.title;
    }
    const now = Date.now();
    const created = change(s => {
      const c = {
        id: domain.newId('c'), title: domain.clip(goal, 60), goal, subject: 'general', status: 'intake', createdAt: now, updatedAt: now,
        intakeChatId: null, intakeDigest: digest, sourceChatId: digest ? input.sourceChatId : null, sourceTitle, materials, profile: '', teachingNotes: '', notes: [], modules: [],
      };
      s.courses.push(c);
      return c;
    });
    return { courseId: created.id, ...intakeOpening(created) };
  });
  // Converting a session: the outline is designed in the background from the
  // session's record, with no assessment session. If it fails, the course is an
  // ordinary one awaiting setup, so the learner can still take the assessment route.
  register('convert-session', async input => {
    const record = session(input.sourceChatId);
    const digest = domain.sessionDigest(record);
    if (!digest) fail('That session has nothing in it to build a course from.');
    const materials = domain.materials(input.materials);
    const stated = input.goal === undefined || input.goal === null || String(input.goal).trim() === '' ? null : domain.text(input.goal, 'Goal', 4000);
    const now = Date.now();
    const created = change(s => {
      const c = {
        id: domain.newId('c'), title: domain.clip(record.title, 60), goal: stated ?? `Continue “${domain.clip(record.title, 80)}” as a course.`, statedGoal: stated, subject: 'general', status: 'intake', createdAt: now, updatedAt: now,
        intakeChatId: null, intakeDigest: digest, sourceChatId: input.sourceChatId, sourceTitle: record.title, materials, profile: '', teachingNotes: '', notes: [], modules: [],
      };
      s.courses.push(c);
      return c;
    });
    await startDesign(created.id);
    return { courseId: created.id, state: view() };
  });
  register('design-course', async input => { await startDesign(domain.course(store.get(), input?.courseId).id); return view(); });
  function intakeOpening(c) {
    return {
      title: `Course setup: ${domain.clip(c.goal, 36)}`,
      prompt: `I want to set up a course.\n\n${c.goal}${c.sourceTitle ? `\n\nBuild it on my earlier session “${c.sourceTitle}”.` : ''}${(c.materials ?? []).length ? `\n\nThese are my course materials. Please build the course on them:\n${domain.materialLines(c)}` : ''}`,
    };
  }
  register('open-intake', input => {
    const c = domain.course(store.get(), input.courseId), live = sessionIds();
    if (c.intakeChatId && (live === null || live.has(c.intakeChatId))) return { chatId: c.intakeChatId };
    if (c.status !== 'intake') fail('The intake session for this course was deleted. The course itself is unaffected.');
    return { start: intakeOpening(c) };
  });
  register('bind-intake', input => {
    const id = chatId(input.chatId);
    change(s => {
      const c = domain.course(s, input.courseId);
      if (Object.hasOwn(s.bindings, id)) fail('That session is already linked to a course.');
      if (c.design?.status === 'designing') fail('This course is being designed. Wait for it to finish.');
      delete c.design;
      c.intakeChatId = id; s.bindings[id] = { type: 'intake', courseId: c.id };
    });
    return view();
  });

  // Lessons.
  register('open-lesson', input => {
    const state = store.get(), { course: c, module: m, unit, lesson } = domain.locateLesson(state, input.lessonId), live = sessionIds();
    const existing = lesson.session?.chatId;
    if (existing && (live === null || live.has(existing))) return { chatId: existing };
    if (lesson.status === 'done') fail('The session for this lesson was deleted. Its outcome and review items are kept; use “Repeat lesson” to take it again.');
    return { start: domain.lessonOpening(c, m, unit, lesson, domain.position(c, unit.id, lesson.id)) };
  });
  register('bind-lesson', input => {
    const id = chatId(input.chatId), now = Date.now();
    change(s => {
      const { course: c, lesson } = domain.locateLesson(s, input.lessonId);
      if (Object.hasOwn(s.bindings, id)) fail('That session is already linked to a course.');
      if (lesson.status === 'done') fail('This lesson is already complete.');
      if (lesson.session?.chatId) lesson.pastChatIds.push(lesson.session.chatId);
      const brief = domain.buildLessonBrief(s, lesson.id, now);
      lesson.session = { chatId: id, brief: brief.text, reviews: brief.reviews, targets: brief.targets, startedAt: now, logged: [] };
      lesson.status = 'active'; c.updatedAt = now; delete lesson.words;
      s.bindings[id] = { type: 'lesson', courseId: c.id, lessonId: lesson.id };
    });
    return view();
  });
  register('set-lesson-status', input => {
    if (!['todo', 'skipped', 'done'].includes(input.status)) fail('Unsupported lesson status.');
    const now = Date.now();
    const outcome = change(s => {
      const { course: c, unit, lesson } = domain.locateLesson(s, input.lessonId);
      if (input.status === 'todo') {
        // Repeat: a fresh session next time. Earlier review items and history stay.
        if (lesson.session?.chatId) lesson.pastChatIds.push(lesson.session.chatId);
        lesson.session = null; lesson.outcome = null; lesson.status = 'todo';
      } else if (input.status === 'skipped') { if (lesson.status === 'done') fail('A completed lesson cannot be skipped. Use “Repeat lesson” instead.'); lesson.status = 'skipped'; }
      else if (lesson.status !== 'done') { lesson.status = 'done'; lesson.outcome = { completedAt: now, summary: 'Marked complete by the learner without a lesson report.', targets: [], itemIds: [] }; }
      c.updatedAt = now;
      return { courseId: c.id, unitId: unit.id, done: unit.lessons.every(domain.lessonSettled), quiz: unit.quiz.status, anyDone: unit.lessons.some(l => l.status === 'done') };
    });
    if (outcome.done) { if (outcome.anyDone && (outcome.quiz === 'none' || outcome.quiz === 'failed')) autoStart('quiz', outcome.unitId); autoPlanNext(outcome.courseId); }
    return view();
  });

  // Units: planning, quiz, exam.
  register('plan-unit', async input => { await startJob('plan', input.unitId, 'user'); return view(); });
  register('set-unit-mastered', input => {
    change(s => {
      const { unit } = domain.locateUnit(s, input.unitId);
      if (unit.lessons.some(domain.lessonTaken)) fail('Lessons in this unit have already started.');
      unit.mastered = input.mastered === true;
    });
    return view();
  });
  register('generate-quiz', async input => { await startJob('quiz', input.unitId, 'user'); return view(); });
  register('cancel-job', input => {
    const { unit } = domain.locateUnit(store.get(), input.unitId), j = job(unit, input.kind === 'quiz' ? 'quiz' : 'plan');
    if (j.taskId) ctx.workers.cancel(j.taskId);
    return view();
  });
  register('get-quiz', input => {
    const s = store.get(), { course: c, unit } = domain.locateUnit(s, input.unitId);
    return { courseTitle: c.title, unitId: unit.id, unitTitle: unit.title, objectives: unit.objectives, status: unit.quiz.status, passMark: s.settings.passMark, questions: unit.quiz.questions, attempts: unit.quiz.attempts };
  });
  const quizReceipts = new Map(); // retry of a lost response must not record a second attempt
  register('submit-quiz', input => {
    if (typeof input.requestId !== 'string' || !input.requestId) fail('Missing request ID.');
    if (quizReceipts.has(input.requestId)) return quizReceipts.get(input.requestId);
    const result = change(s => {
      const { unit } = domain.locateUnit(s, input.unitId);
      const { attempt, review } = domain.gradeQuiz(s, unit, input.answers, Date.now());
      return { attempt, reviewLesson: review ? { id: review.id, title: review.title } : null };
    });
    quizReceipts.set(input.requestId, result);
    if (quizReceipts.size > 50) quizReceipts.delete(quizReceipts.keys().next().value);
    const c = store.get().courses.find(x => x.modules.some(m => m.units.some(u => u.id === input.unitId)));
    if (c && result.attempt.passed) autoPlanNext(c.id);
    return result;
  });
  register('waive-quiz', input => {
    const courseId = change(s => { const { course: c, unit } = domain.locateUnit(s, input.unitId); unit.quiz.waived = input.waived === true; return c.id; });
    autoPlanNext(courseId);
    return view();
  });
  register('open-exam', input => {
    const { course: c, unit } = domain.locateUnit(store.get(), input.unitId);
    if (!unit.lessons.some(l => l.status === 'done')) fail('Finish at least one lesson in this unit first.');
    return { start: { kind: 'practice', title: `Exam: ${domain.clip(unit.title, 40)}`, prompt: `Examine me on unit “${unit.title}” of my course “${c.title}”.` } };
  });
  register('bind-exam', input => {
    const id = chatId(input.chatId);
    change(s => {
      const { course: c, unit } = domain.locateUnit(s, input.unitId);
      if (Object.hasOwn(s.bindings, id)) fail('That session is already linked to a course.');
      unit.exams ??= {}; unit.exams[id] = { startedAt: Date.now(), context: examContext(s, unit.id), report: null };
      s.bindings[id] = { type: 'exam', courseId: c.id, unitId: unit.id };
    });
    return view();
  });

  // Course management. Native sessions and the knowledge graph are never touched.
  register('update-course', input => {
    change(s => {
      const c = domain.course(s, input.courseId);
      if (input.title !== undefined) c.title = domain.text(input.title, 'Title', 120);
      if (input.archived !== undefined) c.archived = input.archived === true;
      if (input.materials !== undefined) c.materials = domain.materials(input.materials);
      c.updatedAt = Date.now();
    });
    return view();
  });
  register('delete-course', input => {
    const c = domain.course(store.get(), input.courseId);
    if (c.design?.status === 'designing' && c.design.taskId) { try { ctx.workers.cancel(c.design.taskId); } catch { /* already finished */ } }
    for (const { unit } of domain.units(c)) for (const j of [unit.plan, unit.quiz]) if (j.taskId && ['planning', 'generating'].includes(j.status)) { try { ctx.workers.cancel(j.taskId); } catch { /* already finished */ } }
    questionBook?.cancel(c); if (c.tagging?.status === 'working' && c.tagging.taskId) { try { ctx.workers.cancel(c.tagging.taskId); } catch { /* already finished */ } }
    const readings = readingLibrary.removeCourse(c.id), videos = videoLibrary.removeCourse(c.id);
    change(s => {
      readings.apply(s); videos.apply(s);
      s.courses = s.courses.filter(x => x.id !== c.id);
      const itemIds = new Set(Object.values(s.items).filter(i => i.courseId === c.id).map(i => i.id));
      for (const id of itemIds) delete s.items[id];
      s.reviews = s.reviews.filter(r => !itemIds.has(r.itemId));
      for (const [id, b] of Object.entries(s.bindings)) if (b.courseId === c.id) delete s.bindings[id];
    });
    readings.cleanup();
    return view();
  });
  // Vocabulary lists: items without lessons, for words gathered elsewhere.
  register('create-list', input => {
    const now = Date.now();
    change(s => {
      s.courses.push({
        id: domain.newId('c'), title: domain.text(input.title, 'Title', 120), goal: 'Vocabulary list', subject: 'language', status: 'list', createdAt: now, updatedAt: now,
        language: domain.languageTag(input.language, 'Language'), intakeChatId: null, intakeDigest: null, sourceChatId: null, sourceTitle: null, profile: '', teachingNotes: '', notes: [], modules: [],
      });
    });
    return view();
  });

  // ── review trainer ────────────────────────────────────────────────────────
  const scopeOf = input => {
    // A cloze sitting is vocabulary only: sentences, and words that have an example sentence.
    const kinds = input.cloze === true ? { kinds: 'vocab', cloze: true } : trainer.KINDS.includes(input.kinds) ? { kinds: input.kinds } : null;
    if (input.lessonId) { const { course: c, lesson } = domain.locateLesson(store.get(), input.lessonId); return { courseId: c.id, lessonId: lesson.id, ...kinds }; }
    if (input.unitId) { const { course: c, unit } = domain.locateUnit(store.get(), input.unitId); return { courseId: c.id, unitId: unit.id, ...kinds }; }
    return input.courseId ? { courseId: domain.course(store.get(), input.courseId).id, ...kinds } : kinds;
  };
  // Extra practice on one unit: every item of the unit once, in lesson order, with no effect on the schedule.
  register('unit-practice', input => {
    const s = store.get(), { course: c, unit } = domain.locateUnit(s, input.unitId), now = Date.now();
    const order = new Map(unit.lessons.map((l, i) => [l.id, i]));
    const items = Object.values(s.items).filter(i => i.unitId === unit.id && !i.suspended && trainer.inKinds(i, input.cloze === true ? 'vocab' : input.kinds) && trainer.inSitting(i, input.cloze === true ? { cloze: true } : { kinds: input.kinds })).sort((a, b) => (order.get(a.lessonId) ?? 99) - (order.get(b.lessonId) ?? 99) || a.createdAt - b.createdAt);
    return { courseTitle: c.title, unitTitle: unit.title, cards: batch(s, () => items.map(item => trainer.buildCard(s, item, now, undefined, { cloze: input.cloze === true }))) };
  });
  register('next-card', async input => {
    const scope = scopeOf(input), concepts = scope?.kinds === 'concepts';
    const tagging = concepts ? false : !!(await wordBook?.autoTag(scope?.courseId ?? null));
    // Concepts are asked as questions the app can mark; the questions are written here the first time they are needed.
    const questions = concepts && questionBook ? await questionBook.auto(scope?.courseId ?? null) : null;
    const now = Date.now(), s = store.get();
    return { ...trainer.nextCard(s, scope, now), statistics: trainer.statistics(s, scope, now), tagging, ...(questions ? { questions } : {}) };
  });
  const rateReceipts = new Map(); // a retried rating must not be applied twice
  register('rate-card', input => {
    if (typeof input.requestId !== 'string' || !input.requestId) fail('Missing request ID.');
    if (!rateReceipts.has(input.requestId)) {
      const rated = change(s => { const now = Date.now(), r = trainer.rateCard(s, input, now); return { itemId: r.item.id, before: r.before, after: r.after, due: r.due, rating: input.rating }; }, typeof input.itemId === 'string' && Object.hasOwn(store.get().items, input.itemId) ? store.get().items[input.itemId].courseId : undefined);
      rateReceipts.set(input.requestId, rated);
      if (rateReceipts.size > 200) rateReceipts.delete(rateReceipts.keys().next().value);
    }
    const now = Date.now(), s = store.get(), scope = scopeOf(input);
    return { ...trainer.nextCard(s, scope, now), statistics: trainer.statistics(s, scope, now), rated: rateReceipts.get(input.requestId) };
  });

  // ── review items ──────────────────────────────────────────────────────────
  register('add-item', input => {
    const now = Date.now();
    change(s => { const c = domain.course(s, input.courseId); const item = domain.newItem({ courseId: c.id, language: c.language }, input.item, 'Item', now); s.items[item.id] = item; c.updatedAt = now; });
    return view();
  });
  register('update-item', input => {
    change(s => {
      const item = Object.hasOwn(s.items, input.itemId) ? s.items[input.itemId] : fail('That review item no longer exists.');
      if (input.item !== undefined) {
        // Editing the text never resets the schedule or history.
        const content = domain.itemContent(input.item, 'Item', s.courses.find(c => c.id === item.courseId)?.language);
        item.kind = content.kind; item.prompt = content.prompt; item.answer = content.answer;
        if (content.fields) item.fields = content.fields; else delete item.fields;
        // A lesson sentence keeps its numbered blocks only while the text still matches them.
        if (item.sentence) {
          const flat = (line) => domain.normalizeAnswer(String(line ?? '').replace(/\[([^\]]+)\]\d{1,2}/g, '$1'));
          if (flat(item.sentence.target) !== domain.normalizeAnswer(item.fields?.term) || flat(item.sentence.meaning) !== domain.normalizeAnswer(item.fields?.meaning)) delete item.sentence;
        }
      }
      if (input.suspended !== undefined) item.suspended = input.suspended === true;
    });
    return view();
  });
  register('delete-items', input => {
    if (!Array.isArray(input.itemIds) || !input.itemIds.length || input.itemIds.some(id => typeof id !== 'string')) fail('Choose at least one item.');
    change(s => {
      const ids = new Set(input.itemIds);
      for (const id of ids) delete s.items[id];
      s.reviews = s.reviews.filter(r => !ids.has(r.itemId));
    });
    return view();
  });
  /** Add imported rows to a course, leaving out words it already has (same spelling and nothing that sets them apart). */
  function addRows(s, c, language, rows, label, now) {
    const existing = new Map();
    const hold = (item) => { const key = trainer.duplicateKey(item); if (!existing.has(key)) existing.set(key, []); existing.get(key).push(item); };
    for (const item of Object.values(s.items)) if (item.courseId === c.id) hold(item);
    let added = 0, skipped = 0;
    for (const [index, row] of rows.entries()) {
      const item = domain.newItem({ courseId: c.id, language }, row, `${label} ${index + 1}`, now + index);
      if ((existing.get(trainer.duplicateKey(item)) ?? []).some(other => trainer.sameWord(other, item))) { skipped++; continue; }
      hold(item); s.items[item.id] = item; added++;
    }
    c.updatedAt = now;
    return { added, skipped };
  }
  register('import-items', input => {
    const now = Date.now();
    return change(s => {
      const c = domain.course(s, input.courseId);
      const language = domain.languageTag(input.language, 'Language') || c.language;
      const { rows, problems } = trainer.parseImport(input.text, language);
      return { ...addRows(s, c, language, rows, 'Entry', now), problems };
    });
  });
  // An Anki package is previewed first (its notes are kept briefly under a token), then imported by that token.
  const ankiPreviews = anki.createPreviews(3);
  register('anki-preview', input => ankiPreviews.preview(input.base64));
  register('anki-import', input => {
    const now = Date.now();
    return change(s => {
      const c = domain.course(s, input.courseId);
      const language = domain.languageTag(input.language, 'Language') || c.language;
      const { rows, problems } = ankiPreviews.rows(input, language);
      return { ...addRows(s, c, language, rows, 'Note', now), problems };
    });
  });

  // ── speech ────────────────────────────────────────────────────────────────
  register('tts-speak', input => tts.speak(store.get().settings.tts, input));
  register('tts-save-key', input => { tts.saveKey(input.provider, input.key ?? ''); notify(); return view(); });
  register('tts-voices', () => tts.azureVoices(store.get().settings.tts));
  register('tts-clear-cache', () => { tts.clearCache(); return { ok: true }; });

  // Lets the frontend show review items for a course.
  register('list-items', input => {
    const s = store.get(), now = Date.now();
    domain.course(s, input.courseId);
    return Object.values(s.items).filter(i => i.courseId === input.courseId && (!input.unitId || i.unitId === input.unitId)).map(i => ({ ...i, due: !i.suspended && i.schedule.state !== 0 && scheduler.isDue(i.schedule, now, s.settings.dayStart) }));
  });
}

module.exports = { activate, validateSettings, planPrompt, quizPrompt, quizInput, examContext };
