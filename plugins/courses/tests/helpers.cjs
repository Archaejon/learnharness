'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** A minimal in-memory plugin host: enough of PluginBackendContext to run the backend. */
function fakeHost(t, { sessions = [], records = {}, slots = { strong: { model: { provider: 'faux', id: 'strong' }, thinkingLevel: 'high' }, cheap: { model: { provider: 'faux', id: 'cheap' } } } } = {}) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'courses-test-'));
  const controller = new AbortController();
  const cleanups = [], handlers = new Map(), definitions = new Map(), tasks = new Map(), emitted = [];
  const instructions = [], toolFactories = [], completions = [], answers = [];
  const waiters = new Map(), subscribers = new Map();
  let nextTask = 1;
  const snapshot = (task) => structuredClone(task);
  const workers = {
    register(definition) { definitions.set(definition.id, definition); return () => definitions.delete(definition.id); },
    start(definitionId, options) {
      if (!definitions.has(definitionId)) throw new Error(`Unknown worker ${definitionId}`);
      const existing = [...tasks.values()].find(x => x.requestId === options.requestId);
      if (existing) return snapshot(existing);
      const task = { id: `task_${nextTask++}`, definitionId, status: 'queued', turns: 0, messages: [], ...structuredClone(options) };
      tasks.set(task.id, task);
      return snapshot(task);
    },
    list: () => [...tasks.values()].map(snapshot),
    get(id) { if (!tasks.has(id)) throw new Error('Unknown task'); return snapshot(tasks.get(id)); },
    subscribe(id, listener) { listener(workers.get(id)); const set = subscribers.get(id) ?? new Set(); set.add(listener); subscribers.set(id, set); return () => set.delete(listener); },
    wait(id) { return new Promise(resolve => { const t = tasks.get(id); if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) resolve({ id, status: t.status }); else waiters.set(id, [...(waiters.get(id) ?? []), resolve]); }); },
    cancel(id) { finish(id, 'cancelled', undefined, { code: 'cancelled', message: 'cancelled' }); },
  };
  async function finish(id, status, result, error) {
    const task = tasks.get(id);
    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status)) return;
    if (status === 'succeeded') await definitions.get(task.definitionId).validateResult?.(result, { taskId: id, input: task.input, signal: controller.signal });
    task.status = status; if (status === 'succeeded') task.result = result; else task.error = error ?? { code: 'run_error', message: status };
    for (const listener of subscribers.get(id) ?? []) listener(snapshot(task));
    for (const resolve of waiters.get(id) ?? []) resolve({ id, status });
    waiters.delete(id);
    await new Promise(resolve => setImmediate(resolve));
  }
  const ctx = {
    manifest: { id: 'courses' }, directory: dataDirectory, dataDirectory, signal: controller.signal,
    cleanup(fn) { if (typeof fn === 'function') cleanups.push(fn); },
    learning: { directory: dataDirectory, listSessions: () => sessions.map(s => ({ messageCount: 3, phase: 'teach', ...s })), getSession: id => records[id] ?? (sessions.some(s => s.id === id) ? { id, title: sessions.find(s => s.id === id).title, messages: [] } : null) },
    inference: { catalog: async () => ({ slots, models: Object.values(slots).filter(Boolean).map(s => s.model) }), complete: async request => { completions.push(request); return answers.shift() ?? { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'An answer.' }] }; } },
    workers,
    events: { on: () => () => {}, emit: (topic) => emitted.push(topic) },
    handle(name, handler) { handlers.set(name, handler); return () => handlers.delete(name); },
    registerInstructions(contribution) { instructions.push(contribution); return () => {}; },
    registerTools(contribution) { toolFactories.push(contribution); return () => {}; },
  };
  t.after(() => { controller.abort(); for (const fn of cleanups.reverse()) fn(); fs.rmSync(dataDirectory, { recursive: true, force: true }); });
  return {
    ctx, dataDirectory, sessions, records, tasks, emitted, slots, completions, answers,
    call: async (name, input) => { if (!handlers.has(name)) throw new Error(`No handler ${name}`); return handlers.get(name)(input); },
    instructionsFor: (chatId, agent) => instructions.filter(i => i.agents.includes(agent)).map(i => typeof i.text === 'function' ? i.text({ chatId, agent }) : i.text).filter(Boolean),
    toolsFor: (chatId, agent) => toolFactories.filter(f => f.agents.includes(agent)).flatMap(f => f.create({ chatId, agent })),
    async tool(chatId, agent, name, input) {
      const found = this.toolsFor(chatId, agent).find(x => x.name === name);
      if (!found) throw new Error(`Tool ${name} is not available to ${agent} in ${chatId}`);
      return found.execute('call', input, new AbortController().signal);
    },
    pendingTask: (definitionId) => [...tasks.values()].find(x => x.definitionId === definitionId && x.status === 'queued'),
    finish,
  };
}

const outline = (overrides = {}) => ({
  title: 'Damascene Arabic', subject: 'language', goal: 'Hold everyday conversations in Damascus.',
  learnerProfile: 'Knows the b- present and simple past. Reads the script. Weak on pronoun suffixes.',
  modules: [
    { title: 'Suffixes', units: [
      { title: 'Suffixes on nouns', objectives: ['Attach every pronoun suffix to a noun', 'Explain why badd- takes noun suffixes'] },
      { title: 'Suffixes on prepositions', objectives: ['Use maʿ and ʿand with every suffix'] },
    ] },
    { title: 'Past narration', units: [{ title: 'The verb come', objectives: ['Conjugate ʾəža in the past'], mastered: true }] },
  ],
  ...overrides,
});
const unitPlan = () => ({ lessons: [
  { title: 'One suffix set', goal: 'Derive the suffix set from badd-.', targets: [{ label: 'my / your', detail: '-i, -ak, -ek' }, { label: 'his / her', detail: '-o, -ha' }] },
  { title: 'Plural suffixes', goal: 'Add the plural suffixes.', approach: 'Start from bēt.', targets: [{ label: 'our / your / their' }] },
] });

module.exports = { fakeHost, outline, unitPlan };
