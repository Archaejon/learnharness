'use strict';
// Practice questions for concepts. A concept (pattern, rule, fact, method) is reviewed by using it on a
// question the app can mark, not by reading a card and rating oneself. The planning model writes a handful
// of questions per concept once, in the background; review then needs no model at all.
const { randomUUID } = require('node:crypto');

const fail = (message) => { throw new Error(message); };
const TERMINAL = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const BATCH = 8, PER_ITEM = 5, RETRY_AFTER = 3600000;

const instructions = `You write short practice questions for a learner's review deck. Each numbered entry is one thing a lesson taught: a pattern, rule, concept, fact or method, with the prompt and answer the learner has seen.

For each entry write 3 to 5 questions that make the learner USE the idea on a case they have not seen. Never ask them to repeat the answer on the card, and never reuse the lesson's own example.
- Mathematics, physics, engineering: change the numbers or the function each time, so the method has to be carried out again.
- Language patterns and grammar: a new sentence to complete, transform or correct, using words a learner at this stage would know.
- Concepts and facts: a new situation where the idea decides the answer, or a claim to judge.

Two question types:
- "choice": \`options\` holds 4 short answers and \`answer\` is the position (0-3) of the only right one. The wrong ones are the mistakes a learner really makes (a dropped inner derivative, the wrong ending, the neighbouring concept), never jokes or throwaways. All four are alike in length and form.
- "typed": the learner types one short answer. \`accept\` lists every spelling that counts (1 to 5). Use it only when the answer is a number, a single word or a short fixed phrase, since the check is literal: a number written as digits ("0.25", not "1/4" unless both are listed), a word, a short phrase. Never for formulas or full sentences: use "choice" for those.

Rules:
- At least two of each entry's questions are "choice".
- \`question\` is self-contained Markdown, at most three sentences. Mathematics goes in $...$ (LaTeX), also inside options.
- \`why\` is one or two sentences shown after the answer: why the right answer is right, naming the idea.
- Check every answer before returning it. One wrong key teaches a mistake.
- Write questions and explanations in English; material in the language being learned stays in that language.
Return one result per entry, with its number as \`n\`.`;

const resultSchema = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: { items: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['n', 'variants'],
    properties: { n: { type: 'integer' }, variants: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['type', 'question', 'why'],
      properties: { type: { type: 'string', enum: ['choice', 'typed'] }, question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, answer: { type: 'integer' }, accept: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } },
    } } },
  } } },
};

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
/** Keep only questions the app can mark without doubt. */
function cleanVariants(raw) {
  const out = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const question = text(v?.question, 900), why = text(v?.why, 600);
    if (!question) continue;
    if (v.type === 'choice') {
      const options = (Array.isArray(v.options) ? v.options : []).map(o => text(o, 300));
      const distinct = new Set(options.map(o => o.toLowerCase().replace(/\s+/g, '')));
      if (options.length < 3 || options.length > 5 || options.some(o => !o) || distinct.size !== options.length || !Number.isInteger(v.answer) || v.answer < 0 || v.answer >= options.length) continue;
      out.push({ id: `v${out.length + 1}`, type: 'choice', question, options, answer: v.answer, why });
    } else if (v.type === 'typed') {
      const accept = [...new Set((Array.isArray(v.accept) ? v.accept : []).map(a => text(a, 80)).filter(Boolean))].slice(0, 5);
      if (!accept.length) continue;
      out.push({ id: `v${out.length + 1}`, type: 'typed', question, accept, why });
    }
    if (out.length >= PER_ITEM) break;
  }
  return out;
}
const waiting = (state, courseId) => Object.values(state.items).filter(i => i.courseId === courseId && i.kind !== 'vocab' && !i.suspended && !i.variants?.length && !i.variantsChecked);

function createVariants({ ctx, store, change, register, domain, resolveModel, observers, isDisposed }) {
  let start = null;
  function settle(courseId, requestId, task) {
    try {
      change(state => {
        const c = state.courses.find(x => x.id === courseId); if (!c) return;
        const job = c.variantsJob; if (!job || job.status !== 'working' || job.requestId !== requestId) return;
        if (task.status !== 'succeeded') { c.variantsJob = { status: 'failed', failedAt: Date.now(), error: `Writing practice questions ${task.status === 'cancelled' ? 'was cancelled' : `failed (${task.error?.message || task.error?.code || task.status})`}.` }; return; }
        for (const entry of task.result?.items ?? []) {
          const item = state.items[job.ids[entry.n - 1]]; if (!item || item.kind === 'vocab') continue;
          const variants = cleanVariants(entry.variants);
          if (variants.length) item.variants = variants;
        }
        // Every concept of the batch counts as looked at, with or without questions: a reply that skips one must not be asked again for ever.
        for (const id of job.ids) { const item = state.items[id]; if (item && item.kind !== 'vocab') item.variantsChecked = true; }
        delete c.variantsJob;
      }, courseId);
      if (task.status === 'succeeded') void auto(courseId); // more than one batch: carry on
    } catch (error) { console.error('[courses] could not save practice questions:', error); }
  }
  function watch(courseId, requestId, taskId) {
    if (observers.has(taskId)) return;
    observers.set(taskId, () => {});
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (isDisposed()) return;
      settle(courseId, requestId, ctx.workers.get(taskId));
      observers.delete(taskId);
    }).catch(error => { if (!isDisposed()) console.error('[courses] worker wait failed:', error); });
  }
  if (ctx.workers?.register && resolveModel) {
    ctx.cleanup?.(ctx.workers.register({ id: 'write-variants-v1', instructions, resultSchema, validateResult: result => { if (!result || !Array.isArray(result.items)) fail('Return questions for every entry.'); } }));
    const tasks = ctx.workers.list();
    for (const c of store.get().courses) {
      const job = c.variantsJob; if (job?.status !== 'working') continue;
      const task = tasks.find(t => t.requestId === job.requestId);
      if (!task) change(state => { domain.course(state, c.id).variantsJob = { status: 'failed', failedAt: Date.now(), error: 'Writing practice questions was interrupted before it started.' }; }, c.id);
      else if (TERMINAL.includes(task.status)) settle(c.id, job.requestId, task);
      else watch(c.id, job.requestId, task.id);
    }
    start = async courseId => {
      const model = await resolveModel(store.get().settings);
      const s = store.get(), c = domain.course(s, courseId);
      if (c.variantsJob?.status === 'working') return { started: false };
      const batch = waiting(s, courseId).sort((a, b) => a.createdAt - b.createdAt).slice(0, BATCH);
      if (!batch.length) return { started: false };
      const requestId = randomUUID();
      const lessons = new Map(); for (const m of c.modules ?? []) for (const u of m.units ?? []) for (const l of u.lessons ?? []) lessons.set(l.id, `${u.title}: ${l.title}`);
      const prompt = [
        `Course: ${c.title}`, `Subject kind: ${c.subject ?? 'general'}${c.language ? ` · language being learned: ${c.language}` : ''}`, c.level ? `Level: ${c.level}` : null, '',
        ...batch.map((item, index) => `${index + 1}. [${item.kind}]${lessons.has(item.lessonId) ? ` from “${lessons.get(item.lessonId)}”` : ''}\n   Prompt: ${String(item.prompt).slice(0, 600)}\n   Answer: ${String(item.answer).slice(0, 900)}`),
      ].filter(line => line !== null).join('\n');
      change(state => { domain.course(state, courseId).variantsJob = { status: 'working', requestId, ids: batch.map(i => i.id), startedAt: Date.now() }; }, courseId);
      try {
        const task = ctx.workers.start('write-variants-v1', { requestId, input: { courseId }, prompt, model, purpose: 'background', maxTurns: 4, timeoutMs: 900000, options: { timeoutMs: 600000 } });
        change(state => { domain.course(state, courseId).variantsJob.taskId = task.id; }, courseId);
        watch(courseId, requestId, task.id);
      } catch (error) {
        change(state => { domain.course(state, courseId).variantsJob = { status: 'failed', failedAt: Date.now(), error: `Could not start: ${error.message}` }; }, courseId);
        throw error;
      }
      return { started: true, count: batch.length };
    };
    // The learner asks for a fresh set (a wrong key, a dull question): the old ones go once the new ones are in.
    register?.('rewrite-variants', async input => {
      const item = Object.hasOwn(store.get().items, input?.itemId) ? store.get().items[input.itemId] : fail('That review item no longer exists.');
      if (item.kind === 'vocab') fail('Words have no practice questions.');
      change(state => { const i = state.items[item.id]; delete i.variants; delete i.variantsChecked; delete i.variant; const c = domain.course(state, item.courseId); if (c.variantsJob?.status === 'failed') delete c.variantsJob; }, item.courseId);
      const result = await start(item.courseId);
      return { started: result.started || store.get().courses.find(c => c.id === item.courseId)?.variantsJob?.status === 'working' };
    });
  }
  /** Write questions for concepts that have none, without being asked. One model call per batch of eight.
   * A failed run is tried again after an hour; until then those concepts are shown as plain cards. */
  async function auto(courseId) {
    if (!start || isDisposed?.()) return status(courseId);
    const ids = courseId ? [courseId] : store.get().courses.filter(c => !c.archived).map(c => c.id);
    for (const id of ids) {
      const s = store.get(), c = s.courses.find(x => x.id === id);
      if (!c || c.archived || !waiting(s, id).length) continue;
      if (c.variantsJob?.status === 'working' || (c.variantsJob?.status === 'failed' && Date.now() - (c.variantsJob.failedAt ?? 0) < RETRY_AFTER)) continue;
      await start(id).catch(() => {}); // no planning model yet, or it could not start: the job says why
    }
    return status(courseId);
  }
  function status(courseId) {
    const courses = store.get().courses.filter(c => !c.archived && (!courseId || c.id === courseId));
    return { writing: courses.some(c => c.variantsJob?.status === 'working'), error: courses.find(c => c.variantsJob?.status === 'failed')?.variantsJob.error ?? null };
  }
  /** Stop a course's run when the course goes away. */
  function cancel(course) { const job = course?.variantsJob; if (job?.status === 'working' && job.taskId) { try { ctx.workers.cancel(job.taskId); } catch { /* already finished */ } } }
  return { auto, status, cancel };
}

module.exports = { createVariants, cleanVariants, instructions };
