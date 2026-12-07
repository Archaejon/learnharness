'use strict';
// Pure course logic: no IO, no host services. State shapes are documented in README.md.
const { randomUUID } = require('node:crypto');
const scheduler = require('./scheduler.cjs');
const { normalizeAnswer } = require('./answers.cjs');

const SUBJECTS = ['language', 'text-study', 'maths-science', 'music', 'general'];
const ITEM_KINDS = ['vocab', 'pattern', 'concept', 'fact', 'skill'];
const OUTCOMES = ['secure', 'shaky', 'missed'];
const RATINGS = { again: 1, hard: 2, good: 3, easy: 4 };
const FIELD_KEYS = ['term', 'reading', 'meaning', 'literal', 'example', 'exampleReading', 'exampleMeaning', 'language', 'note', 'form'];

const fail = (message) => { throw new Error(message); };
const newId = (prefix) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
function text(value, label, max, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') { if (optional) return ''; fail(`${label} is required.`); }
  if (typeof value !== 'string') fail(`${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) { if (optional) return ''; fail(`${label} must not be blank.`); }
  if (trimmed.length > max) fail(`${label} is too long (${trimmed.length} characters; the limit is ${max}).`);
  return trimmed;
}
function list(value, label, min, max) {
  if (!Array.isArray(value)) fail(`${label} must be a list.`);
  if (value.length < min || value.length > max) fail(`${label} must have ${min === max ? min : `${min}–${max}`} entries (got ${value.length}).`);
  return value;
}

/** Optional BCP 47 tag such as ar-SY, fa, he-IL; '' when absent. */
function languageTag(value, label) {
  const tag = text(value, label, 35, { optional: true });
  if (tag && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag)) fail(`${label} must be a language tag such as ar-SY, fa or he-IL.`);
  return tag;
}

// ── lookup ────────────────────────────────────────────────────────────────
const course = (state, id) => state.courses.find(c => c.id === id) ?? fail('Course not found.');
function* units(c) { for (const m of c.modules) for (const u of m.units) yield { module: m, unit: u }; }
function locateUnit(state, unitId) {
  for (const c of state.courses) for (const { module, unit } of units(c)) if (unit.id === unitId) return { course: c, module, unit };
  fail('Unit not found.');
}
function locateLesson(state, lessonId) {
  for (const c of state.courses) for (const { module, unit } of units(c)) {
    const lesson = unit.lessons.find(l => l.id === lessonId);
    if (lesson) return { course: c, module, unit, lesson };
  }
  fail('Lesson not found.');
}
function position(c, unitId, lessonId) {
  let moduleIndex = 0, unitIndex = 0;
  for (const [mi, m] of c.modules.entries()) for (const [ui, u] of m.units.entries()) if (u.id === unitId) {
    moduleIndex = mi + 1; unitIndex = ui + 1;
    const li = u.lessons.findIndex(l => l.id === lessonId);
    return { moduleIndex, unitIndex, lessonIndex: li + 1, lessonCount: u.lessons.length };
  }
  return { moduleIndex, unitIndex, lessonIndex: 0, lessonCount: 0 };
}

// ── status ────────────────────────────────────────────────────────────────
const lessonSettled = (l) => l.status === 'done' || l.status === 'skipped';
const quizPassed = (u) => u.quiz.attempts.some(a => a.passed);
function unitStatus(u) {
  if (u.mastered) return 'mastered';
  if (u.plan.status === 'planning') return 'planning';
  if (u.plan.status !== 'ready') return 'unplanned';
  if (!u.lessons.every(lessonSettled)) return u.lessons.some(l => l.status !== 'todo') ? 'in-progress' : 'ready';
  return quizPassed(u) || u.quiz.waived ? 'complete' : 'quiz';
}
/** The single recommended next step for a course; nothing is locked by it. */
function nextAction(c) {
  if (c.status === 'intake') return { type: 'intake', chatId: c.intakeChatId };
  if (c.status === 'list') return { type: 'list' }; // a vocabulary list has items but no lessons
  for (const { unit } of units(c)) {
    const status = unitStatus(unit);
    if (status === 'mastered' || status === 'complete') continue;
    if (status === 'unplanned') return { type: 'plan', unitId: unit.id, failed: unit.plan.status === 'failed' };
    if (status === 'planning') return { type: 'planning', unitId: unit.id };
    if (status === 'quiz') return { type: 'quiz', unitId: unit.id };
    const lesson = unit.lessons.find(l => !lessonSettled(l));
    return { type: 'lesson', unitId: unit.id, lessonId: lesson.id, resume: lesson.status === 'active' };
  }
  return { type: 'complete' };
}
function progress(c) {
  let unitsTotal = 0, unitsDone = 0, lessonsTotal = 0, lessonsDone = 0;
  for (const { unit } of units(c)) {
    unitsTotal++;
    const status = unitStatus(unit);
    if (status === 'mastered' || status === 'complete') unitsDone++;
    lessonsTotal += unit.lessons.length; lessonsDone += unit.lessons.filter(lessonSettled).length;
  }
  return { unitsTotal, unitsDone, lessonsTotal, lessonsDone };
}

// ── spaced review ─────────────────────────────────────────────────────────
// Reviews embedded in lessons are day-granular: no minute-scale learning steps.
const lessonReviewSettings = (settings) => ({ retention: settings.retention, dayStart: settings.dayStart, learningSteps: [], relearningSteps: [] });
function courseItems(state, courseId) { return Object.values(state.items).filter(i => i.courseId === courseId && !i.suspended); }
function dueItems(state, courseId, now, { excludeLessonId } = {}) {
  return courseItems(state, courseId)
    .filter(i => i.lessonId !== excludeLessonId && scheduler.isDue(i.schedule, now, state.settings.dayStart))
    .sort((a, b) => a.schedule.due - b.schedule.due || a.createdAt - b.createdAt);
}
function rateItem(state, itemId, rating, now, source, extra = {}, settings = lessonReviewSettings(state.settings)) {
  const item = state.items[itemId] ?? fail('Review item not found.');
  item.schedule = scheduler.rate(item.schedule, rating, now, settings);
  item.latestRating = rating;
  state.reviews.push({ at: now, itemId, rating, source, ...extra });
  return item;
}
function cleanFields(fields, label) {
  if (fields === undefined || fields === null) return undefined;
  if (typeof fields !== 'object' || Array.isArray(fields)) fail(`${label} fields must be an object.`);
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!FIELD_KEYS.includes(key)) fail(`${label} has an unknown field "${key}". Allowed: ${FIELD_KEYS.join(', ')}.`);
    const cleaned = text(value, `${label} ${key}`, 600, { optional: true });
    if (cleaned) out[key] = cleaned;
  }
  return Object.keys(out).length ? out : undefined;
}
function itemContent(raw, label, language) {
  if (!raw || typeof raw !== 'object') fail(`${label} must be an object.`);
  if (!ITEM_KINDS.includes(raw.kind)) fail(`${label} kind must be one of: ${ITEM_KINDS.join(', ')}.`);
  let fields = cleanFields(raw.fields, label);
  if (fields?.language) languageTag(fields.language, `${label} language`);
  // A vocabulary item inherits the course's target language unless it names its own.
  if (raw.kind === 'vocab' && language && fields?.term && !fields.language) fields = { ...fields, language };
  return { kind: raw.kind, prompt: text(raw.prompt, `${label} prompt`, 600), answer: text(raw.answer, `${label} answer`, 1200), fields };
}
function newItem({ courseId, unitId, lessonId, targetId, language }, raw, label, now) {
  const content = itemContent(raw, label, language);
  return {
    id: newId('it'), courseId, unitId: unitId ?? null, lessonId: lessonId ?? null, ...(targetId ? { targetId } : {}), kind: content.kind,
    prompt: content.prompt, answer: content.answer,
    ...(content.fields ? { fields: content.fields } : {}), createdAt: now, schedule: scheduler.createSchedule(now), latestRating: null, suspended: false,
  };
}

// ── outline ───────────────────────────────────────────────────────────────
const emptyQuiz = () => ({ status: 'none', questions: [], attempts: [], waived: false });
function newUnit(raw, label) {
  if (!raw || typeof raw !== 'object') fail(`${label} must be an object.`);
  return {
    id: newId('u'), title: text(raw.title, `${label} title`, 120), summary: text(raw.summary, `${label} summary`, 600, { optional: true }),
    objectives: list(raw.objectives, `${label} objectives`, 1, 8).map((o, i) => text(o, `${label} objective ${i + 1}`, 300)),
    mastered: raw.mastered === true, plan: { status: 'none' }, lessons: [], quiz: emptyQuiz(), examChatIds: [],
  };
}
/** A lesson that was ever opened: "Repeat lesson" puts it back to todo, but its history stays. */
const lessonTaken = (l) => l.status !== 'todo' || !!l.session || (l.pastChatIds?.length ?? 0) > 0;
function started(c) { for (const { unit } of units(c)) if (unit.lessons.some(lessonTaken) || unit.quiz.attempts.length) return true; return false; }
/** Replace a course's outline. Allowed until the first lesson starts. */
function applyOutline(c, raw, now) {
  if (started(c)) fail('This course has already started, so its outline is fixed. Record changes as notes in the next lesson instead.');
  if (!raw || typeof raw !== 'object') fail('The outline must be an object.');
  if (!SUBJECTS.includes(raw.subject)) fail(`subject must be one of: ${SUBJECTS.join(', ')}.`);
  const modules = list(raw.modules, 'modules', 1, 12).map((m, mi) => {
    const label = `Module ${mi + 1}`;
    if (!m || typeof m !== 'object') fail(`${label} must be an object.`);
    return {
      id: newId('m'), title: text(m.title, `${label} title`, 120), summary: text(m.summary, `${label} summary`, 600, { optional: true }),
      units: list(m.units, `${label} units`, 1, 12).map((u, ui) => newUnit(u, `${label}, unit ${ui + 1}`)),
    };
  });
  if (modules.every(m => m.units.every(u => u.mastered))) fail('Every unit is marked mastered, which leaves nothing to teach. Mark only units the evidence shows the learner already holds.');
  c.title = text(raw.title, 'title', 120);
  c.goal = text(raw.goal, 'goal', 1200);
  c.subject = raw.subject;
  c.profile = text(raw.learnerProfile, 'learnerProfile', 6000);
  c.teachingNotes = text(raw.teachingNotes, 'teachingNotes', 3000, { optional: true });
  c.language = languageTag(raw.targetLanguage, 'targetLanguage');
  // CEFR-style level for a language course, used to pick reading and listening material.
  if (raw.level !== undefined && raw.level !== null && raw.level !== '') { if (!['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(raw.level)) fail('level must be one of A1, A2, B1, B2, C1, C2.'); c.level = raw.level; }
  c.modules = modules; c.status = 'active'; c.updatedAt = now;
  return c;
}

/** A designed outline is usable if it would apply to a fresh course. */
function validateOutline(result) { applyOutline({ modules: [] }, result, 0); }

// ── lesson plans (worker result) ──────────────────────────────────────────
function newLesson(raw, label, kind = 'lesson') {
  if (!raw || typeof raw !== 'object') fail(`${label} must be an object.`);
  return {
    id: newId('l'), kind, title: text(raw.title, `${label} title`, 120), goal: text(raw.goal, `${label} goal`, 600),
    approach: text(raw.approach, `${label} approach`, 600, { optional: true }),
    targets: list(raw.targets, `${label} targets`, 1, 8).map((t, i) => {
      if (!t || typeof t !== 'object') fail(`${label} target ${i + 1} must be an object.`);
      return { id: newId('t'), label: text(t.label, `${label} target ${i + 1} label`, 160), detail: text(t.detail, `${label} target ${i + 1} detail`, 600, { optional: true }) };
    }),
    status: 'todo', session: null, pastChatIds: [], outcome: null,
  };
}
function validateUnitPlan(result) {
  if (!result || typeof result !== 'object') fail('Return an object with a lessons array.');
  list(result.lessons, 'lessons', 1, 10).forEach((l, i) => newLesson(l, `Lesson ${i + 1}`));
}
function applyUnitPlan(unit, result, now) {
  unit.lessons = result.lessons.map((l, i) => newLesson(l, `Lesson ${i + 1}`));
  unit.plan = { status: 'ready', plannedAt: now };
}

// ── lesson brief ──────────────────────────────────────────────────────────
function outlineText(c, currentUnitId) {
  const lines = [];
  for (const [mi, m] of c.modules.entries()) {
    lines.push(`- Module ${mi + 1}: ${m.title}`);
    for (const [ui, u] of m.units.entries()) {
      const status = unitStatus(u);
      const mark = u.id === currentUnitId ? '→' : status === 'mastered' ? '✓ (already held)' : status === 'complete' ? '✓' : status === 'quiz' ? '✓ (quiz pending)' : ' ';
      lines.push(`  - ${mark} Unit ${mi + 1}.${ui + 1}: ${u.title}`);
    }
  }
  return lines.join('\n');
}
/** Completed lessons before `lessonId` in course order, most recent last. */
function completedBefore(c, lessonId) {
  const done = [];
  for (const { unit } of units(c)) for (const l of unit.lessons) {
    if (l.id === lessonId) return done;
    if (l.status === 'done' && l.outcome) done.push({ unit, lesson: l });
  }
  return done;
}
function carryOver(c, lessonId) {
  const previous = completedBefore(c, lessonId).at(-1);
  if (!previous) return null;
  const { lesson } = previous;
  const weak = lesson.outcome.targets.filter(t => t.outcome !== 'secure').map(t => {
    const target = lesson.targets.find(x => x.id === t.targetId);
    return `- ${target?.label ?? 'target'} — ${t.outcome}${t.note ? `: ${t.note}` : ''}`;
  });
  return { title: lesson.title, summary: lesson.outcome.summary, weak, notes: lesson.outcome.notes };
}
function itemLine(ref, item, now) {
  const days = item.schedule.last_review ? Math.max(0, Math.round((now - item.schedule.last_review) / 86400000)) : null;
  const seen = days === null ? 'not yet reviewed' : days === 0 ? 'last seen today' : `last seen ${days} day${days === 1 ? '' : 's'} ago`;
  const fields = item.fields ? ` {${Object.entries(item.fields).map(([k, v]) => `${k}: ${v}`).join('; ')}}` : '';
  return `- ${ref} [${item.kind}] ${item.prompt} ⇒ ${item.answer}${fields} (${seen})`;
}
/** Frozen once per lesson session so the system prompt stays stable across turns. */
function buildLessonBrief(state, lessonId, now) {
  const { course: c, module: m, unit, lesson } = locateLesson(state, lessonId);
  const pos = position(c, unit.id, lesson.id);
  const due = dueItems(state, c.id, now, { excludeLessonId: lesson.id }).slice(0, Math.max(0, state.settings.warmupItems));
  const reviews = Object.fromEntries(due.map((item, i) => [`R${i + 1}`, item.id]));
  const targets = Object.fromEntries(lesson.targets.map((t, i) => [`T${i + 1}`, t.id]));
  const carried = carryOver(c, lesson.id);
  const recentNotes = (c.notes ?? []).slice(-5).map(n => `- ${n.text}`);
  // Vocabulary the review schedule shows is not sticking: the teacher works it back into this lesson's sentences.
  const asked = new Set(due.map(i => i.id));
  const slipping = courseItems(state, c.id)
    .filter(i => i.kind === 'vocab' && i.fields?.term && !i.sentence && !asked.has(i.id) && i.lessonId !== lesson.id && i.schedule.state !== 0 && (i.schedule.lapses > 0 || (i.latestRating !== null && i.latestRating <= 2)))
    .sort((a, b) => (a.latestRating ?? 3) - (b.latestRating ?? 3) || b.schedule.lapses - a.schedule.lapses || a.schedule.due - b.schedule.due).slice(0, 8);
  const parts = [
    `## Course: ${c.title}`,
    `Goal: ${c.goal}`,
    `Subject kind: ${c.subject}${c.language ? ` · target language: ${c.language}` : ''}`,
    `Position: Module ${pos.moduleIndex} “${m.title}” · Unit ${pos.moduleIndex}.${pos.unitIndex} “${unit.title}” · Lesson ${pos.lessonIndex} of ${pos.lessonCount}${lesson.kind === 'repair' ? ' (repair lesson)' : ''}.`,
    `### Learner profile (from the course intake)\n${c.profile}`,
    ...(c.teachingNotes ? [`### Teaching notes for this course\n${c.teachingNotes}`] : []),
    ...((c.materials ?? []).length ? [`### Course materials (the learner's own files)\nThe learner gave these for the course to follow. Before teaching, open the part that covers this lesson's targets (\`read\` for text and images, \`pdf\` for PDFs, \`ls\`/\`find\`/\`grep\` inside folders) and teach from it: keep its terms, notation and order, use its examples and exercises where they fit, and tell the learner where in the material the lesson sits (chapter, section or page). Read only what this lesson needs. If a file cannot be opened, say so once and carry on without it.\n${materialLines(c)}`] : []),
    `### Course outline (✓ done, → this unit)\n${outlineText(c, unit.id)}`,
    `### This unit's objectives\n${unit.objectives.map(o => `- ${o}`).join('\n')}`,
    `## This lesson: ${lesson.title}`,
    `Goal: ${lesson.goal}`,
    ...(lesson.approach ? [`Suggested approach: ${lesson.approach}`] : []),
    `### Targets\n${lesson.targets.map((t, i) => `- T${i + 1}: ${t.label}${t.detail ? ` — ${t.detail}` : ''}`).join('\n')}`,
    ...(carried ? [`### Carried over from the previous lesson (“${carried.title}”)\n${carried.summary}${carried.weak.length ? `\nNot yet secure:\n${carried.weak.join('\n')}` : ''}${carried.notes ? `\nNotes: ${carried.notes}` : ''}`] : []),
    ...(recentNotes.length ? [`### Planner notes from earlier lessons\n${recentNotes.join('\n')}`] : []),
    due.length
      ? `### Review items due now (prompt ⇒ expected answer)\n${due.map((item, i) => itemLine(`R${i + 1}`, item, now)).join('\n')}`
      : '### Review items due now\nNone.',
    ...(slipping.length ? [`### Words that are not sticking yet\nThe learner's own review ratings show these keep slipping. Do not quiz them separately: use them again inside this lesson's model sentences, build prompts and checks where they fit naturally.\n${slipping.map(i => `- ${i.fields.term}${i.fields.reading ? ` (${i.fields.reading})` : ''} — ${i.fields.meaning ?? i.prompt}${i.fields.form ? ` [${i.fields.form}]` : ''}`).join('\n')}`] : []),
  ];
  return { text: parts.join('\n\n'), reviews, targets };
}
function lessonOpening(c, m, unit, lesson, pos) {
  return {
    // Short on purpose: a long title crowds the session's top-bar buttons into a menu.
    title: `${pos.moduleIndex}.${pos.unitIndex}.${pos.lessonIndex} ${lesson.title}`,
    // Plain text: the learner's own messages are shown as typed, not as Markdown.
    prompt: `Start my next course lesson.\n\n${c.title} — Unit ${pos.moduleIndex}.${pos.unitIndex} “${unit.title}”, lesson ${pos.lessonIndex} of ${pos.lessonCount}: ${lesson.title}`,
  };
}

// ── lesson tools ──────────────────────────────────────────────────────────
function applyReviewLog(state, binding, raw, now, chatId) {
  const { lesson } = locateLesson(state, binding.lessonId);
  if (!lesson.session || lesson.session.chatId !== chatId) fail('This session is no longer the active session for its lesson.');
  const refs = lesson.session.reviews ?? {};
  const results = list(raw?.results, 'results', 1, 30);
  const seen = new Set();
  const applied = [];
  for (const [i, r] of results.entries()) {
    const label = `results[${i}]`;
    if (!r || typeof r !== 'object') fail(`${label} must be an object.`);
    const itemId = Object.hasOwn(refs, r.item) ? refs[r.item] : fail(`${label}: unknown review item "${r.item}". Use the R-labels from the lesson brief: ${Object.keys(refs).join(', ') || '(none are due)'}.`);
    if (seen.has(itemId)) fail(`${label}: ${r.item} is listed twice.`);
    if (!Object.hasOwn(RATINGS, r.rating)) fail(`${label}: rating must be again, hard, good or easy.`);
    seen.add(itemId);
    if (!state.items[itemId]) continue; // deleted since the brief was frozen
    lesson.session.logged ??= [];
    if (lesson.session.logged.includes(itemId)) fail(`${label}: ${r.item} was already logged in this lesson.`);
    applied.push({ itemId, rating: RATINGS[r.rating], ref: r.item });
  }
  for (const a of applied) { rateItem(state, a.itemId, a.rating, now, 'lesson', { chatId }); lesson.session.logged.push(a.itemId); }
  return applied;
}
function applyLessonComplete(state, binding, raw, now, chatId) {
  const { course: c, unit, lesson } = locateLesson(state, binding.lessonId);
  if (lesson.status === 'done') fail('This lesson is already recorded as complete. Do not call course_lesson_complete again.');
  if (!lesson.session || lesson.session.chatId !== chatId) fail('This session is no longer the active session for its lesson.');
  if (!raw || typeof raw !== 'object') fail('Provide the lesson report as an object.');
  const refs = lesson.session.targets;
  const reported = list(raw.targets, 'targets', 1, 16);
  const outcomes = new Map();
  for (const [i, t] of reported.entries()) {
    const label = `targets[${i}]`;
    if (!t || typeof t !== 'object') fail(`${label} must be an object.`);
    const targetId = Object.hasOwn(refs, t.target) ? refs[t.target] : fail(`${label}: unknown target "${t.target}". Use the T-labels from the lesson brief: ${Object.keys(refs).join(', ')}.`);
    if (outcomes.has(targetId)) fail(`${label}: ${t.target} is listed twice.`);
    if (!OUTCOMES.includes(t.outcome)) fail(`${label}: outcome must be secure, shaky or missed.`);
    outcomes.set(targetId, { targetId, outcome: t.outcome, note: text(t.note, `${label} note`, 400, { optional: true }) });
  }
  const missing = Object.entries(refs).filter(([, id]) => !outcomes.has(id)).map(([ref]) => ref);
  if (missing.length) fail(`Report an outcome for every target. Missing: ${missing.join(', ')}. Use "missed" for a target the lesson did not reach.`);
  const rawItems = raw.items === undefined ? [] : list(raw.items, 'items', 0, 40);
  const items = rawItems.map((item, i) => {
    const label = `items[${i}]`;
    const targetId = item?.target === undefined || item?.target === null || item?.target === ''
      ? undefined : Object.hasOwn(refs, item.target) ? refs[item.target] : fail(`${label}: unknown target "${item.target}".`);
    return newItem({ courseId: c.id, unitId: unit.id, lessonId: lesson.id, targetId, language: c.language }, item, label, now);
  });
  const summary = text(raw.summary, 'summary', 1500);
  const notes = text(raw.notes, 'notes', 1500, { optional: true });
  // Everything validated: commit.
  const settings = lessonReviewSettings(state.settings);
  for (const item of items) {
    // Being taught and checked in the lesson counts as the first review.
    const outcome = item.targetId ? outcomes.get(item.targetId)?.outcome : 'secure';
    const rating = outcome === 'missed' ? 1 : outcome === 'shaky' ? 2 : 3;
    item.schedule = scheduler.rate(item.schedule, rating, now, settings);
    item.latestRating = rating;
    state.items[item.id] = item;
    state.reviews.push({ at: now, itemId: item.id, rating, source: 'taught', chatId });
  }
  lesson.status = 'done';
  lesson.outcome = { completedAt: now, summary, targets: [...outcomes.values()], ...(notes ? { notes } : {}), itemIds: items.map(i => i.id) };
  if (notes) { c.notes ??= []; c.notes.push({ at: now, lessonId: lesson.id, text: notes }); }
  c.updatedAt = now;
  // A missed target gets one repair lesson, placed next. Repairs do not chain.
  const missed = lesson.targets.filter(t => outcomes.get(t.id).outcome === 'missed');
  let repair = null;
  if (missed.length && lesson.kind !== 'repair') {
    repair = newLesson({
      title: `Repair: ${missed.length === 1 ? missed[0].label : lesson.title}`.slice(0, 120),
      goal: `Rebuild what did not land in “${lesson.title}” before the course moves on.`.slice(0, 600),
      targets: missed.map(t => ({ label: t.label, detail: [t.detail, outcomes.get(t.id).note].filter(Boolean).join(' — Last time: ').slice(0, 600) })),
    }, 'Repair lesson', 'repair');
    unit.lessons.splice(unit.lessons.indexOf(lesson) + 1, 0, repair);
  }
  return { course: c, unit, lesson, items, repair, unitLessonsDone: unit.lessons.every(lessonSettled) };
}

// ── quizzes ───────────────────────────────────────────────────────────────
const QUESTION_TYPES = ['choice', 'typed', 'open'];
function validateQuiz(result, context) {
  const input = context?.input ?? {};
  if (!result || typeof result !== 'object') fail('Return an object with a questions array.');
  const wanted = input.length ?? 10;
  const questions = list(result.questions, 'questions', Math.max(3, Math.floor(wanted * 0.7)), Math.ceil(wanted * 1.3));
  const objectives = input.unit?.objectives?.length ?? 0;
  const itemRefs = new Set((input.items ?? []).map(i => i.ref));
  const prompts = new Set();
  for (const [i, q] of questions.entries()) {
    const label = `questions[${i}]`;
    if (!q || typeof q !== 'object') fail(`${label} must be an object.`);
    if (!QUESTION_TYPES.includes(q.type)) fail(`${label}: type must be choice, typed or open.`);
    const prompt = text(q.prompt, `${label} prompt`, 1500);
    if (prompts.has(prompt)) fail(`${label}: duplicate question.`);
    prompts.add(prompt);
    text(q.explanation, `${label} explanation`, 1500);
    if (q.objective !== undefined && (!Number.isInteger(q.objective) || q.objective < 1 || q.objective > objectives)) fail(`${label}: objective must be a number from 1 to ${objectives}.`);
    if (q.item !== undefined && !itemRefs.has(q.item)) fail(`${label}: unknown item "${q.item}".`);
    if (q.type === 'choice') {
      const options = list(q.options, `${label} options`, 3, 5).map((o, j) => text(o, `${label} option ${j + 1}`, 400));
      if (new Set(options).size !== options.length) fail(`${label}: options must be distinct.`);
      if (!Number.isInteger(q.correct) || q.correct < 1 || q.correct > options.length) fail(`${label}: correct must be the 1-based number of the right option.`);
    } else if (q.type === 'typed') {
      const accept = list(q.accept, `${label} accept`, 1, 12).map((a, j) => text(a, `${label} accept ${j + 1}`, 200));
      if (accept.some(a => !normalizeAnswer(a))) fail(`${label}: every accepted answer needs letters or digits.`);
    } else text(q.modelAnswer, `${label} modelAnswer`, 2000);
  }
  if (objectives && new Set(questions.map(q => q.objective).filter(Boolean)).size < Math.min(objectives, questions.length, 3) && objectives >= 3) fail('Spread the questions over more of the unit objectives.');
}
function applyQuiz(unit, result, input, now) {
  const refs = Object.fromEntries((input.items ?? []).map(i => [i.ref, i.id]));
  unit.quiz.questions = result.questions.map(q => ({
    id: newId('q'), type: q.type, prompt: q.prompt.trim(), explanation: q.explanation.trim(),
    ...(q.objective ? { objective: q.objective } : {}), ...(q.item && refs[q.item] ? { itemId: refs[q.item] } : {}),
    ...(q.type === 'choice' ? { options: q.options.map(o => o.trim()), correct: q.correct - 1 }
      : q.type === 'typed' ? { accept: q.accept.map(a => a.trim()) }
        : { modelAnswer: q.modelAnswer.trim() }),
  }));
  unit.quiz.status = 'ready'; unit.quiz.generatedAt = now; delete unit.quiz.error;
}
/** answers: {[questionId]: {choice?: number, text?: string, self?: 'missed'|'partial'|'correct', override?: boolean}} */
function gradeQuiz(state, unit, answers, now) {
  if (unit.quiz.status !== 'ready' || !unit.quiz.questions.length) fail('This quiz is not ready.');
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) fail('Answers must be an object keyed by question.');
  const results = unit.quiz.questions.map(q => {
    const a = Object.hasOwn(answers, q.id) ? answers[q.id] : fail('Answer every question before finishing the quiz.');
    if (!a || typeof a !== 'object') fail('Invalid answer.');
    let score, given;
    if (q.type === 'choice') {
      if (!Number.isInteger(a.choice) || a.choice < 0 || a.choice >= q.options.length) fail('Invalid choice.');
      given = { choice: a.choice }; score = a.choice === q.correct ? 1 : 0;
    } else if (q.type === 'typed') {
      if (typeof a.text !== 'string' || a.text.length > 2000) fail('Invalid typed answer.');
      const matched = q.accept.some(x => normalizeAnswer(x) === normalizeAnswer(a.text));
      // The learner may overrule the matcher for an equivalent answer it did not list.
      given = { text: a.text, ...(a.override === true && !matched ? { override: true } : {}) };
      score = matched || a.override === true ? 1 : 0;
    } else {
      if (!['missed', 'partial', 'correct'].includes(a.self)) fail('Mark each open question as missed, partly right or right.');
      given = { ...(typeof a.text === 'string' ? { text: a.text.slice(0, 4000) } : {}), self: a.self };
      score = a.self === 'correct' ? 1 : a.self === 'partial' ? 0.5 : 0;
    }
    return { questionId: q.id, ...given, score };
  });
  const total = results.reduce((sum, r) => sum + r.score, 0);
  const score = total / results.length;
  const attempt = { at: now, results, score, passed: score >= state.settings.passMark, passMark: state.settings.passMark };
  unit.quiz.attempts.push(attempt);
  // Quiz evidence moves the schedule of any item a question was written for.
  const rated = new Set();
  for (const r of results) {
    const q = unit.quiz.questions.find(x => x.id === r.questionId);
    if (!q.itemId || rated.has(q.itemId) || !state.items[q.itemId]) continue;
    rated.add(q.itemId);
    rateItem(state, q.itemId, r.score >= 1 ? 3 : r.score > 0 ? 2 : 1, now, 'quiz');
  }
  // A failed quiz adds one review lesson on the objectives that lost marks.
  let review = null;
  if (!attempt.passed && !unit.lessons.some(l => l.kind === 'review' && !lessonSettled(l))) {
    const weak = [...new Set(results.filter(r => r.score < 1).map(r => unit.quiz.questions.find(q => q.id === r.questionId).objective).filter(Boolean))];
    const objectives = (weak.length ? weak : unit.objectives.map((_, i) => i + 1)).map(n => unit.objectives[n - 1]).filter(Boolean).slice(0, 8);
    review = newLesson({
      title: `Review before retaking the quiz: ${unit.title}`.slice(0, 120),
      goal: 'Rework the parts of this unit that lost marks in the quiz, then retake it.',
      targets: objectives.map(o => ({ label: o.slice(0, 160), detail: 'Lost marks in the unit quiz.' })),
    }, 'Review lesson', 'review');
    unit.lessons.push(review);
  }
  return { attempt, review };
}

// ── earlier-session digest (course intake built on an existing session) ───
// ── course materials: the learner's own files and folders, kept as paths ──
// Same rule as the host's file chips: a single-line rooted path. A folder ends in a separator.
const MAX_MATERIALS = 30;
function isRootedPath(path) {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(path)) return false;
  return path.startsWith('/') || path.startsWith('~/') || /^[a-z]:[\\/]/i.test(path) || /^\\\\[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/u.test(path);
}
function materials(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('Course materials must be a list of file paths.');
  const seen = new Set(), list = [];
  for (const entry of value) {
    if (typeof entry !== 'string') fail('Each course material must be a file path.');
    const path = entry.trim();
    if (!path) continue;
    if (path.length > 1000) fail('A course material path is too long.');
    if (!isRootedPath(path)) fail(`“${clip(path, 80)}” is not a full path. Give the whole path, starting from / or ~/ (or a drive letter on Windows).`);
    if (!seen.has(path)) { seen.add(path); list.push(path); }
  }
  if (list.length > MAX_MATERIALS) fail(`A course can have at most ${MAX_MATERIALS} materials. Add a folder instead of its files.`);
  return list;
}
/** Wrapped as the host wraps paths in learner text, so they show as file chips. */
function quotePath(path) {
  let width = 1;
  for (const run of path.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1);
  const mark = '`'.repeat(width), pad = path.startsWith('`') || path.endsWith('`') ? ' ' : '';
  return `${mark}${pad}${path}${pad}${mark}`;
}
const isFolder = path => /[\\/]$/.test(path);
const materialLines = c => (c.materials ?? []).map(p => `- ${quotePath(p)}${isFolder(p) ? ' (folder)' : ''}`).join('\n');
function clip(value, max) { const s = String(value ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; }
function sessionDigest(record, maxChars = 24000) {
  if (!record || !Array.isArray(record.messages)) return '';
  const lines = [`Earlier session: “${record.title}” (${record.createdAt?.slice(0, 10) ?? 'undated'})`];
  const calls = new Map();
  let assessment = null;
  const learner = [], questions = [];
  for (const m of record.messages) {
    if (m.role === 'user' && typeof m.content === 'string') learner.push(clip(m.content, 1200));
    else if (m.role === 'user' && Array.isArray(m.content)) { const t = m.content.filter(b => b.type === 'text').map(b => b.text).join(' '); if (t.trim()) learner.push(clip(t, 1200)); }
    else if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const b of m.content) if (b.type === 'toolCall') {
        calls.set(b.id, b);
        if (b.name === 'probe_done' && b.arguments?.assessment) assessment = b.arguments.assessment;
      }
    } else if (m.role === 'toolResult' && !m.isError && ['probe', 'recall', 'quiz', 'explain'].includes(m.toolName)) {
      const call = calls.get(m.toolCallId), d = m.details && typeof m.details === 'object' ? m.details : {};
      const verdict = d.dontKnow ? "didn't know" : d.correct === true ? 'correct' : d.correct === false ? 'incorrect' : 'answered';
      const node = call?.arguments?.nodeId ? ` [${call.arguments.nodeId}]` : '';
      const confidence = typeof d.confidence === 'number' ? `, confidence ${d.confidence}%` : '';
      const thinking = typeof d.thinking === 'string' && d.thinking.trim() ? ` — learner's thinking: ${clip(d.thinking, 200)}` : '';
      questions.push(`- (${m.toolName}${node}) ${clip(d.questionText ?? call?.arguments?.question, 220)} → ${verdict}${confidence}${thinking}`);
    }
  }
  if (learner.length) lines.push('', '### What the learner wrote', ...learner.slice(0, 12).map(t => `- ${t}`));
  if (assessment) lines.push('', '### Assessment recorded at the end of that session\'s probe', clip(typeof assessment === 'string' ? assessment : JSON.stringify(assessment), 5000));
  const nodes = record.tree?.nodes;
  if (Array.isArray(nodes) && nodes.length) {
    const asked = new Set([...calls.values()].map(c => c.arguments?.nodeId).filter(Boolean));
    lines.push('', '### That session\'s lesson map (● = teaching reached it)', ...nodes.map(n => `- ${asked.has(n.id) ? '●' : '○'} ${n.title} [${n.id}]`));
  }
  if (questions.length) lines.push('', '### Questions asked and how the learner answered', ...questions);
  let out = lines.join('\n');
  if (out.length > maxChars) out = `${out.slice(0, maxChars - 60)}\n… (digest truncated; the earliest evidence is kept)`;
  return out;
}

module.exports = {
  materials, materialLines, quotePath, isFolder, MAX_MATERIALS,
  SUBJECTS, ITEM_KINDS, OUTCOMES, RATINGS, FIELD_KEYS, QUESTION_TYPES,
  newId, text, list, newUnit, course, units, locateUnit, locateLesson, position,
  lessonSettled, quizPassed, unitStatus, nextAction, progress, started, lessonTaken,
  lessonReviewSettings, courseItems, dueItems, rateItem, newItem, itemContent, languageTag,
  emptyQuiz, applyOutline, validateOutline, newLesson, validateUnitPlan, applyUnitPlan,
  buildLessonBrief, lessonOpening, completedBefore, applyReviewLog, applyLessonComplete,
  normalizeAnswer, validateQuiz, applyQuiz, gradeQuiz, sessionDigest, clip,
};
