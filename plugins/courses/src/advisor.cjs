'use strict';
// The course chat: a session tied to one course in which the learner talks about the course itself
// ("skip the script unit", "more listening", "add a unit on the dual") and the agent changes it with
// the tools below. It never teaches; lessons stay in their own sessions.
const domain = require('./domain.cjs');

const fail = (message) => { throw new Error(message); };
const untouched = (unit) => !unit.lessons.some(domain.lessonTaken) && !unit.quiz.attempts.length;

/** Everything the agent needs to reason about the course, with the ids its edits refer to. */
function overview(state, c, now) {
  const lines = [`# ${c.title}`, `Subject kind: ${c.subject}${c.language ? ` · language ${c.language}` : ''}${c.level ? ` · level ${c.level}` : ''}`, `Goal: ${c.goal}`, '', ...((c.materials ?? []).length ? ['## Course materials (the learner\'s own files; lessons read them by path)', domain.materialLines(c), ''] : []), '## Learner profile', c.profile || '(none)', '', '## Teaching notes (standing advice for every lesson)', c.teachingNotes || '(none)'];
  const notes = (c.notes ?? []).slice(-8);
  if (notes.length) lines.push('', '## Recent notes for the planner', ...notes.map(n => `- ${n.text}`));
  lines.push('', '## Outline');
  const next = domain.nextAction(c);
  for (const [mi, m] of c.modules.entries()) {
    lines.push(`### Module ${mi + 1}: ${m.title}  [id ${m.id}]`);
    for (const [ui, u] of m.units.entries()) {
      const status = domain.unitStatus(u), items = Object.values(state.items).filter(i => i.unitId === u.id).length;
      lines.push(`- Unit ${mi + 1}.${ui + 1}: ${u.title}  [id ${u.id}] · ${status}${next.unitId === u.id ? ' · NEXT' : ''}${items ? ` · ${items} review items` : ''}${untouched(u) ? '' : ' · started'}`);
      if (u.summary) lines.push(`  ${u.summary}`);
      lines.push(`  Objectives: ${u.objectives.map((o, i) => `(${i + 1}) ${o}`).join(' ')}`);
      const attempt = u.quiz.attempts.at(-1);
      if (attempt) lines.push(`  Unit quiz: ${Math.round(attempt.score * 100)}% (${attempt.passed ? 'passed' : 'not passed'})`);
      for (const [li, l] of u.lessons.entries()) {
        const weak = (l.outcome?.targets ?? []).filter(t => t.outcome !== 'secure').length;
        lines.push(`  - Lesson ${li + 1}: ${l.title}  [id ${l.id}] · ${l.status}${l.kind !== 'lesson' ? ` · ${l.kind}` : ''}${weak ? ` · ${weak} target${weak === 1 ? '' : 's'} not secure` : ''}`);
        if (l.status === 'todo') lines.push(`    Goal: ${l.goal} Targets: ${l.targets.map(t => t.label).join('; ')}`);
        else if (l.outcome?.summary) lines.push(`    Outcome: ${l.outcome.summary}`);
      }
    }
  }
  const all = domain.courseItems(state, c.id), due = domain.dueItems(state, c.id, now).length;
  lines.push('', `## Review`, `${all.length} review items, ${due} due now.`);
  return lines.join('\n');
}

const unitFields = {
  title: { type: 'string' }, summary: { type: 'string' },
  objectives: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' }, description: 'Concrete, checkable "can do X" statements.' },
};
const lessonFields = {
  title: { type: 'string' }, goal: { type: 'string' }, approach: { type: 'string', description: 'Optional: how to teach it.' },
  targets: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['label'], properties: { label: { type: 'string' }, detail: { type: 'string' } } } },
};
const editParameters = {
  type: 'object', additionalProperties: false, required: ['changes'], properties: {
    changes: { type: 'array', minItems: 1, maxItems: 20, description: 'Applied in order. If one fails, none is saved.', items: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['add_module', 'update_module', 'remove_module', 'add_unit', 'update_unit', 'remove_unit', 'move_unit', 'skip_unit', 'include_unit', 'replan_unit', 'add_lesson', 'update_lesson', 'remove_lesson'] },
      moduleId: { type: 'string', description: 'Module id (m_…): the module to change, or where a unit goes (add_unit, move_unit).' },
      unitId: { type: 'string', description: 'Unit id (u_…).' },
      lessonId: { type: 'string', description: 'Lesson id (l_…).' },
      position: { type: 'integer', minimum: 1, description: 'Where the new or moved module, unit or lesson goes, counting from 1. Omit to put it last.' },
      ...unitFields, goal: lessonFields.goal, approach: lessonFields.approach, targets: lessonFields.targets,
    } } },
    reason: { type: 'string', description: 'One sentence on why, in the learner\'s terms. Kept as a note for whoever plans the next lessons.' },
  },
};
const settingsParameters = {
  type: 'object', additionalProperties: false, properties: {
    title: { type: 'string' }, goal: { type: 'string', description: 'The goal of the whole course, replacing the current one.' },
    learnerProfile: { type: 'string', description: 'The full learner profile, replacing the current one. Start from the current text and change only what the learner told you.' },
    teachingNotes: { type: 'string', description: 'Standing advice for every lesson (pace, style, conventions, sources, what to avoid), replacing the current notes. Start from the current text.' },
    level: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], description: 'Language courses only.' },
    note: { type: 'string', description: 'A one-off note for the next lesson and the next unit plan (for example "the learner found lesson 3 too fast; revisit the dual").' },
  },
};

const place = (array, value, position) => { const at = Number.isInteger(position) ? Math.min(Math.max(position, 1), array.length + 1) - 1 : array.length; array.splice(at, 0, value); };
function findModule(c, id) { return c.modules.find(m => m.id === id) ?? fail(`No module with id ${id}. Call course_overview for the current ids.`); }
function findUnit(c, id) { for (const m of c.modules) { const unit = m.units.find(u => u.id === id); if (unit) return { module: m, unit }; } return fail(`No unit with id ${id}. Call course_overview for the current ids.`); }
function findLesson(c, id) { for (const m of c.modules) for (const unit of m.units) { const lesson = unit.lessons.find(l => l.id === id); if (lesson) return { unit, lesson }; } return fail(`No lesson with id ${id}. Call course_overview for the current ids.`); }

/** Apply the agent's edits to the course (inside a store change, so a failure saves nothing). */
function applyChanges(state, c, changes, now) {
  if (c.status !== 'active') fail('This course has no outline yet. Finish the course setup first.');
  if (!Array.isArray(changes) || !changes.length) fail('List at least one change.');
  const done = [];
  for (const [index, change] of changes.entries()) {
    const label = `changes[${index}] (${change?.action})`;
    try {
      switch (change?.action) {
        case 'add_module': {
          const m = { id: domain.newId('m'), title: domain.text(change.title, 'title', 120), summary: domain.text(change.summary, 'summary', 600, { optional: true }), units: [] };
          place(c.modules, m, change.position); done.push(`added module “${m.title}” [id ${m.id}] (empty: add units to it)`); break;
        }
        case 'update_module': {
          const m = findModule(c, change.moduleId);
          if (change.title !== undefined) m.title = domain.text(change.title, 'title', 120);
          if (change.summary !== undefined) m.summary = domain.text(change.summary, 'summary', 600, { optional: true });
          done.push(`updated module “${m.title}”`); break;
        }
        case 'remove_module': {
          const m = findModule(c, change.moduleId);
          if (m.units.length) fail('The module still has units. Remove or move them first.');
          c.modules.splice(c.modules.indexOf(m), 1); done.push(`removed module “${m.title}”`); break;
        }
        case 'add_unit': {
          const m = findModule(c, change.moduleId), unit = domain.newUnit({ title: change.title, summary: change.summary, objectives: change.objectives }, 'unit');
          place(m.units, unit, change.position); done.push(`added unit “${unit.title}” [id ${unit.id}] to “${m.title}”`); break;
        }
        case 'update_unit': {
          const { unit } = findUnit(c, change.unitId), status = domain.unitStatus(unit);
          if (change.title !== undefined) unit.title = domain.text(change.title, 'title', 120);
          if (change.summary !== undefined) unit.summary = domain.text(change.summary, 'summary', 600, { optional: true });
          if (change.objectives !== undefined) {
            if (unit.quiz.attempts.length || unit.quiz.questions.length) fail('This unit already has a quiz written against its objectives. Add a new unit for new objectives instead.');
            unit.objectives = domain.list(change.objectives, 'objectives', 1, 8).map((o, i) => domain.text(o, `objective ${i + 1}`, 300));
            // Lessons planned for the old objectives and not yet started are planned again.
            if (untouched(unit) && unit.lessons.length && status !== 'planning') { unit.lessons = []; unit.plan = { status: 'none' }; }
          }
          done.push(`updated unit “${unit.title}”`); break;
        }
        case 'remove_unit': {
          const { module: m, unit } = findUnit(c, change.unitId);
          if (!untouched(unit)) fail('Lessons of this unit have been taken, so it stays in the record. Remove its remaining lessons instead.');
          if (unit.plan.status === 'planning') fail('This unit is being planned right now. Try again in a minute.');
          if (c.modules.reduce((n, x) => n + x.units.length, 0) === 1) fail('A course needs at least one unit.');
          m.units.splice(m.units.indexOf(unit), 1); done.push(`removed unit “${unit.title}”`); break;
        }
        case 'move_unit': {
          const { module: from, unit } = findUnit(c, change.unitId), to = change.moduleId ? findModule(c, change.moduleId) : from;
          from.units.splice(from.units.indexOf(unit), 1); place(to.units, unit, change.position);
          done.push(`moved unit “${unit.title}” to position ${to.units.indexOf(unit) + 1} of “${to.title}”`); break;
        }
        case 'skip_unit': case 'include_unit': {
          const { unit } = findUnit(c, change.unitId);
          if (!untouched(unit)) fail('Lessons of this unit have already started. Remove its remaining lessons instead.');
          unit.mastered = change.action === 'skip_unit'; done.push(`${unit.mastered ? 'skipped' : 'included'} unit “${unit.title}”`); break;
        }
        case 'replan_unit': {
          const { unit } = findUnit(c, change.unitId);
          if (!untouched(unit)) fail('Lessons of this unit have already started, so it cannot be planned again from scratch. Add, change or remove its remaining lessons instead.');
          if (unit.plan.status === 'planning') fail('This unit is being planned right now.');
          unit.lessons = []; unit.plan = { status: 'none' }; done.push(`unit “${unit.title}” will be planned again`); break;
        }
        case 'add_lesson': {
          const { unit } = findUnit(c, change.unitId);
          if (unit.mastered) fail('This unit is skipped. Include it first.');
          if (unit.plan.status !== 'ready') fail('This unit has not been planned yet, so its lessons will be written when the learner reaches it. Put the request in a note instead (course_update_settings).');
          if (unit.quiz.attempts.some(a => a.passed)) fail('This unit is complete. Add the lesson to a later unit, or add a new unit.');
          const lesson = domain.newLesson({ title: change.title, goal: change.goal, approach: change.approach, targets: change.targets }, 'lesson');
          place(unit.lessons, lesson, change.position); done.push(`added lesson “${lesson.title}” [id ${lesson.id}] to “${unit.title}”`); break;
        }
        case 'update_lesson': {
          const { lesson } = findLesson(c, change.lessonId);
          if (lesson.status !== 'todo') fail('This lesson has started or is finished. Add a new lesson instead.');
          const next = domain.newLesson({ title: change.title ?? lesson.title, goal: change.goal ?? lesson.goal, approach: change.approach ?? lesson.approach, targets: change.targets ?? lesson.targets }, 'lesson', lesson.kind);
          Object.assign(lesson, { title: next.title, goal: next.goal, approach: next.approach, ...(change.targets ? { targets: next.targets } : {}) });
          done.push(`updated lesson “${lesson.title}”`); break;
        }
        case 'remove_lesson': {
          const { unit, lesson } = findLesson(c, change.lessonId);
          if (lesson.status !== 'todo') fail('This lesson has started or is finished, so it stays in the record.');
          if (unit.lessons.length === 1) fail('That is the unit\'s only lesson. Skip or remove the unit instead.');
          unit.lessons.splice(unit.lessons.indexOf(lesson), 1); done.push(`removed lesson “${lesson.title}”`); break;
        }
        default: fail('Unknown action.');
      }
    } catch (error) { fail(`${label}: ${error.message}`); }
  }
  if (!c.modules.some(m => m.units.some(u => !u.mastered))) fail('That would leave nothing to teach.');
  c.updatedAt = now;
  return done;
}

function applySettings(c, input, now) {
  const done = [];
  if (input.title !== undefined) { c.title = domain.text(input.title, 'title', 120); done.push('title'); }
  if (input.goal !== undefined) { c.goal = domain.text(input.goal, 'goal', 1200); done.push('goal'); }
  if (input.learnerProfile !== undefined) { c.profile = domain.text(input.learnerProfile, 'learnerProfile', 6000); done.push('learner profile'); }
  if (input.teachingNotes !== undefined) { c.teachingNotes = domain.text(input.teachingNotes, 'teachingNotes', 3000, { optional: true }); done.push('teaching notes'); }
  if (input.level !== undefined) { if (!['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(input.level)) fail('level must be one of A1, A2, B1, B2, C1, C2.'); c.level = input.level; done.push('level'); }
  if (input.note !== undefined) { addNote(c, input.note, now); done.push('note'); }
  if (!done.length) fail('Nothing to change: give at least one field.');
  c.updatedAt = now;
  return done;
}
function addNote(c, text, now) {
  c.notes = [...(c.notes ?? []), { at: now, text: `[course chat] ${domain.text(text, 'note', 600)}` }].slice(-40);
}

const header = `# Courses plugin: course chat

This session was started from the learner's Courses page. The material in this section was prepared in advance and takes precedence over the general instructions above wherever they differ.`;
const proberText = (c) => `${header}

This session is a conversation **about the course “${c.title}” itself**: the learner wants to discuss it or have it changed. Nothing is taught or tested here.
- Do not probe and do not ask what the learner knows. Call \`probe_done\` straight away with a one-line assessment ("Course chat: no probe needed"), say nothing else, and end your turn.`;
const teacherText = (c) => `${header}

This session is a conversation **about the course “${c.title}” itself**. You act as its course designer: the learner tells you what they want different, and you change the course with the tools below. Nothing is taught here: no \`plan_init\`, no lesson, no \`quiz\`/\`explain\` questions. If the learner asks a content question, answer it briefly and point them to the lesson where it belongs.

## How to work
1. Start by calling \`course_overview\`. It shows the goal, the learner profile, the teaching notes, every module, unit and lesson with its status and id, and how the lessons went. Call it again whenever you need the current state; ids change when things are added.
2. Understand the request before changing anything. Ask one short question only if the request is genuinely ambiguous. For anything that removes or reorders material, say what you are about to do in a sentence and do it; the learner can ask you to undo it.
3. Make the change with the tool that fits:
   - \`course_edit_outline\`: add, change, move, skip, include or remove modules, units and lessons; ask for a unit to be planned again.
   - \`course_update_settings\`: the goal, the learner profile, the standing teaching notes (pace, style, how much drilling, which sources, what to avoid), the level, or a one-off note for the next lesson.
4. Then tell the learner in two or three sentences what changed and what happens next. Do not repeat the whole outline.

## Choosing the right kind of change
- "Lessons are too fast / too slow / too much grammar / more speaking / use this book": that is how the course is taught. Put it in the **teaching notes** (rewrite the notes, keeping what still holds). Every later lesson and plan reads them.
- "I already know X" / "skip X": \`skip_unit\` for a whole unit that has not started; \`remove_lesson\` for single lessons that have not started; update the learner profile with what they hold.
- "I also want X" / "go deeper on X": add a unit (or a lesson in a unit that is already planned) in dependency order, with concrete, checkable objectives. For a unit that is not planned yet, lessons are written when the learner reaches it, from the objectives and the notes; add a note if there is something specific to cover.
- "X did not stick": add a lesson to the current unit, or leave a note so the next plan revisits it. Spaced review already brings back the items the learner misses.
- A change of goal or direction: update the goal and the profile, then reshape the units that have not started.

## What cannot change
Lessons that have been taken, their outcomes, review items and quiz results are the record of what happened; they are never edited or removed here. A unit whose lessons have started cannot be skipped or planned again from scratch, but its remaining lessons can be changed, added to or removed. If a tool refuses a change, it says why: tell the learner and offer the nearest thing that is possible.`;

function createAdvisor({ ctx, store, change, register, bound, tool, toolText, sessionIds, chatId, view, autoPlanNext }) {
  register('open-course-chat', input => {
    const c = domain.course(store.get(), input.courseId), live = sessionIds();
    if (c.status !== 'active') fail('Finish the course setup first: there is no course to change yet.');
    if (c.advisorChatId && (live === null || live.has(c.advisorChatId))) return { chatId: c.advisorChatId };
    return { start: { title: `Course chat: ${domain.clip(c.title, 40)}`, prompt: typeof input.request === 'string' && input.request.trim() ? input.request.trim().slice(0, 2000) : `I'd like to talk about my course “${c.title}” and possibly change it.` } };
  });
  register('bind-course-chat', input => {
    const id = chatId(input.chatId);
    change(s => {
      const c = domain.course(s, input.courseId);
      if (Object.hasOwn(s.bindings, id)) fail('That session is already linked to a course.');
      c.advisorChatId = id; s.bindings[id] = { type: 'advisor', courseId: c.id };
    });
    return view();
  });
  const instructions = (b, agent) => (agent === 'prober' ? proberText(b.course) : agent === 'teacher' ? teacherText(b.course) : undefined);
  function tools(b) {
    const courseId = b.binding.courseId;
    return [
      tool('course_overview', 'Read the course', 'The course this chat is about: goal, learner profile, teaching notes, every module, unit and lesson with status and id, and how the lessons went.',
        { type: 'object', additionalProperties: false, properties: {} }, () => { const s = store.get(); return toolText(overview(s, domain.course(s, courseId), Date.now()), { ok: true }); }),
      tool('course_edit_outline', 'Change the course outline', 'Add, change, move, skip, include or remove modules, units and lessons of this course, or have a unit planned again. Use the ids from course_overview. Lessons that were taken and their results are never changed.',
        editParameters, input => {
          const done = change(s => { const c = domain.course(s, courseId), now = Date.now(), list = applyChanges(s, c, input.changes, now); if (typeof input.reason === 'string' && input.reason.trim()) addNote(c, `Outline changed at the learner's request: ${input.reason.trim()}`, now); return list; });
          autoPlanNext(courseId);
          return toolText(`Saved: ${done.join('; ')}. The Courses page shows the change now${store.get().settings.autoPlan ? '; lessons for the next unplanned unit are written in the background' : ''}.`, { ok: true, changes: done.length });
        }),
      tool('course_update_settings', 'Change how the course is taught', 'Change the course goal, the learner profile, the standing teaching notes, the level, or leave a one-off note for the next lesson and unit plan.',
        settingsParameters, input => {
          const done = change(s => applySettings(domain.course(s, courseId), input, Date.now()));
          return toolText(`Saved: ${done.join(', ')}. Later lessons and unit plans read this; lessons already planned keep their targets unless you change them with course_edit_outline.`, { ok: true });
        }),
    ];
  }
  return { instructions, tools };
}
module.exports = { createAdvisor, overview, applyChanges, applySettings };
