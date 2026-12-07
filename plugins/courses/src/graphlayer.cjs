'use strict';
// The learner layer Courses gives the host's knowledge graph: what you know,
// what you have yet to learn, and (when asked for) what lies outside your courses.
// The graph itself only records what lessons explained. This overlay is what
// Courses knows about YOU, and the graph view draws it only when you switch it on.
const domain = require('./domain.cjs');

const LAYER_ID = 'courses';
const HOME = '/plugins/courses/home';
const secure = lesson => (lesson.outcome?.targets ?? []).every(t => t.outcome === 'secure');
const clip = (text, max) => domain.clip(text, max);

/** Pure: the layer for a Courses state. `busy` is a line shown while a model is working. */
function buildLayer(state, { busy = '' } = {}) {
  const sessions = {}, nodes = [];
  let active = 0;
  for (const c of state.courses) {
    if (c.archived || c.status === 'list' || !(c.modules ?? []).length) continue;
    active++;
    const region = { id: `course:${c.id}`, label: clip(c.title, 120) };
    const next = domain.nextAction(c);
    let previous = null;
    for (const { module: m, unit: u } of domain.units(c)) {
      const status = domain.unitStatus(u);
      const pos = domain.position(c, u.id, null);
      const state_ = status === 'mastered' ? 'before' : status === 'complete' ? 'known' : next.unitId === u.id ? 'next' : 'ahead';
      nodes.push({
        id: u.id, label: clip(u.title, 120), state: state_, region, href: HOME, hrefLabel: 'Open in Courses',
        detail: [`${c.title} · Unit ${pos.moduleIndex}.${pos.unitIndex} (${m.title})`, u.summary || null, ...(u.objectives ?? []).map(o => `- ${o}`)].filter(Boolean).join('\n\n').slice(0, 1900),
        ...(previous ? { after: [previous] } : {}),
      });
      previous = u.id;
      if (status === 'mastered') continue;
      let before = u.id;
      for (const l of u.lessons ?? []) {
        if (l.status === 'skipped') continue;
        const done = l.status === 'done';
        const lessonState = done ? (secure(l) ? 'known' : 'shaky') : next.lessonId === l.id ? 'next' : 'ahead';
        const chatId = l.session?.chatId;
        if (done && typeof chatId === 'string' && /^[A-Za-z0-9_-]+$/.test(chatId)) sessions[chatId] = lessonState;
        const weak = done ? (l.outcome?.targets ?? []).filter(t => t.outcome !== 'secure').map(t => l.targets.find(x => x.id === t.targetId)?.label).filter(Boolean) : [];
        nodes.push({
          id: l.id, label: clip(l.title, 120), state: lessonState, region, href: HOME, hrefLabel: 'Open in Courses', after: [before],
          detail: [`${c.title} · ${u.title}`, l.goal || null, ...(l.targets ?? []).map(t => `- ${t.label}`), weak.length ? `Not secure yet: ${weak.join('; ')}` : null].filter(Boolean).join('\n\n').slice(0, 1900),
        });
        before = l.id;
      }
    }
    const known = new Set(nodes.map(n => n.id));
    for (const topic of c.beyond?.topics ?? []) {
      if (known.has(topic.id)) continue;
      nodes.push({
        id: topic.id, label: clip(topic.title, 120), state: 'beyond', region, href: HOME, hrefLabel: 'Open in Courses',
        detail: [`Outside “${c.title}”`, topic.why, 'To add it, open the course and choose “Change this course…”.'].filter(Boolean).join('\n\n').slice(0, 1900),
        ...(topic.near && known.has(topic.near) ? { after: [topic.near] } : {}),
      });
    }
  }
  return {
    sessions, nodes: nodes.slice(0, 4000),
    actions: active ? [{ plugin: 'courses', operation: 'suggest-beyond', label: 'Look beyond my courses', hint: 'Ask a model for topics that adjoin what you are learning but are in none of your courses. Uses your planning model once.' }] : [],
    ...(busy ? { status: busy } : {}),
  };
}

const beyondInstructions = `You help a learner see what they do not know they do not know.

You are given the learner's courses: each with its goal and its full outline of units. For EACH course, name 4 to 6 topics that lie OUTSIDE its outline (and outside the other courses listed) but adjoin it: things a person who finishes this course would soon run into, would be expected to know by practitioners of the field, or that would change how they understand what the course teaches. Prefer topics the learner is unlikely to have thought to ask for. Do not repeat or rephrase units that are already in any outline. Do not pad: fewer good topics beat six weak ones.

For each topic give:
- "title": a short name, at most 8 words.
- "why": one or two plain sentences on what it is and why it matters to this learner's goal.
- "near": the number of the unit in that course's outline it sits closest to.

Answer with JSON only, no prose and no code fence:
{"courses":[{"course":1,"topics":[{"title":"…","why":"…","near":3}]}]}`;

function beyondPrompt(courses) {
  return courses.map((c, i) => {
    const lines = [`## Course ${i + 1}: ${c.title}`, `Goal: ${clip(c.goal, 600)}`, `Subject kind: ${c.subject}${c.language ? ` · language: ${c.language}` : ''}`, 'Outline:'];
    [...domain.units(c)].forEach(({ unit }, n) => lines.push(`${n + 1}. ${unit.title}${unit.mastered ? ' (already known)' : ''}`));
    return lines.join('\n');
  }).join('\n\n');
}
/** Read the model's JSON leniently; returns course index → cleaned topics. */
function parseBeyond(text, courses) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model did not return a list of topics. Try again.');
  let parsed; try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { throw new Error('The model returned a list that could not be read. Try again.'); }
  const out = new Map();
  for (const entry of Array.isArray(parsed?.courses) ? parsed.courses : []) {
    const c = courses[Number(entry?.course) - 1];
    if (!c || out.has(c.id)) continue;
    const units = [...domain.units(c)].map(x => x.unit), titles = new Set(units.map(u => u.title.trim().toLowerCase())), topics = [];
    for (const t of Array.isArray(entry.topics) ? entry.topics : []) {
      const title = typeof t?.title === 'string' ? clip(t.title, 100) : '';
      if (!title || titles.has(title.toLowerCase())) continue;
      titles.add(title.toLowerCase());
      topics.push({ id: domain.newId('b'), title, why: typeof t.why === 'string' ? clip(t.why, 500) : '', near: units[Number(t.near) - 1]?.id ?? null });
      if (topics.length === 6) break;
    }
    if (topics.length) out.set(c.id, topics);
  }
  if (!out.size) throw new Error('The model suggested nothing usable. Try again.');
  return out;
}

/** Keeps the host's layer in step with the Courses state, and answers "look beyond". */
function createGraphLayer({ ctx, store, change, register, resolveModel, isDisposed }) {
  const available = () => typeof ctx.learning?.setGraphLayer === 'function';
  let busy = '', last = null;
  function sync() {
    if (isDisposed() || ctx.signal.aborted || !available()) return;
    try {
      const layer = buildLayer(store.get(), { busy }), text = JSON.stringify(layer);
      if (text === last) return;
      ctx.learning.setGraphLayer(LAYER_ID, layer); last = text;
    } catch (error) { console.error('[courses] could not update the knowledge-graph layer:', error); }
  }
  register('suggest-beyond', async () => {
    if (!available()) throw new Error('This version of the app has no learner layers.');
    if (busy) throw new Error('Already looking. This takes a minute or two.');
    if (typeof ctx.inference?.complete !== 'function') throw new Error('Looking beyond your courses needs a model, which this version of the app does not offer to plugins.');
    const courses = store.get().courses.filter(c => !c.archived && c.status !== 'list' && (c.modules ?? []).length).slice(0, 12);
    if (!courses.length) throw new Error('There is no course with an outline yet.');
    const model = await resolveModel(store.get().settings);
    busy = 'Looking beyond your courses…'; sync();
    try {
      const reply = await ctx.inference.complete({ model, context: { systemPrompt: beyondInstructions, messages: [{ role: 'user', content: beyondPrompt(courses), timestamp: Date.now() }] }, purpose: 'user', options: { maxTokens: 6000, timeoutMs: 240000 }, signal: ctx.signal });
      if (reply?.stopReason === 'error' || reply?.stopReason === 'aborted') throw new Error(`The model did not answer${reply.errorMessage ? `: ${reply.errorMessage}` : '.'}`);
      const text = (reply?.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('');
      const found = parseBeyond(text, courses), now = Date.now();
      busy = '';
      for (const [courseId, topics] of found) change(s => { try { domain.course(s, courseId).beyond = { at: now, topics }; } catch { /* deleted meanwhile */ } }, courseId);
      return { courses: found.size, topics: [...found.values()].reduce((n, t) => n + t.length, 0) };
    } finally { busy = ''; sync(); }
  });
  return { sync };
}

module.exports = { createGraphLayer, buildLayer, parseBeyond, beyondPrompt, LAYER_ID };
