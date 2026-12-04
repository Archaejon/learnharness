'use strict';
// A question about the card on screen in the review trainer: one direct model call, answered in place.
const fail = (message) => { throw new Error(message); };

const instructions = `You are a tutor answering a learner's question about one flashcard during spaced review. You see the card (word or sentence, transliteration, meaning, grammatical form, example, the lesson it came from) and the question.
- Answer the question that was asked, briefly: usually two to six sentences. Plain language, no preamble, no praise.
- When it helps, break the word or sentence into its parts (root, pattern, prefixes, suffixes, word order) and say what each part does. Write words of the target language in their own script followed by a transliteration.
- If the card itself looks wrong or misleading (a mistranslation, a wrong form label, an unnatural sentence, a transliteration that does not match), say so plainly and give the correction, so the learner can edit the item.
- If you are not sure, say what you are unsure of instead of guessing.
- Answer in the language of the question. Markdown is allowed; no headings.`;

function cardText(state, domain, item) {
  const course = state.courses.find(c => c.id === item.courseId), f = item.fields ?? {};
  let lesson = null; try { lesson = item.lessonId ? domain.locateLesson(state, item.lessonId) : null; } catch { lesson = null; }
  const lines = [
    `Course: ${course?.title ?? 'unknown'}${course?.language ? ` (language tag ${course.language})` : ''}`,
    lesson ? `Taught in: ${lesson.unit.title} · ${lesson.lesson.title}${lesson.lesson.goal ? ` (goal: ${lesson.lesson.goal})` : ''}` : null,
    `Kind of card: ${item.sentence ? 'whole sentence' : item.kind}`,
    f.term ? `${item.sentence ? 'Sentence' : 'Word'}: ${f.term}` : `Question on the card: ${item.prompt}`,
    f.reading ? `Transliteration: ${f.reading}` : null,
    f.term ? `Meaning: ${f.meaning ?? item.prompt}` : `Answer on the card: ${item.answer}`,
    f.form ? `Form: ${f.form}` : null, f.literal ? `Literal: ${f.literal}` : null,
    f.example ? `Example: ${f.example}${f.exampleMeaning ? ` = ${f.exampleMeaning}` : ''}` : null,
    item.sentence ? `Sentence blocks:\n${Object.entries(item.sentence).map(([key, value]) => `  ${key}: ${value}`).join('\n')}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}
const textOf = message => (Array.isArray(message?.content) ? message.content.filter(part => part.type === 'text').map(part => part.text).join('') : String(message?.content ?? '')).trim();

function createAsk({ ctx, store, register, domain, resolveModel }) {
  register('ask-item', async input => {
    const s = store.get(), item = typeof input.itemId === 'string' && Object.hasOwn(s.items, input.itemId) ? s.items[input.itemId] : fail('That review item no longer exists.');
    const question = String(input.question ?? '').trim().slice(0, 800);
    if (!question) fail('Type a question first.');
    if (typeof ctx.inference?.complete !== 'function') fail('Asking questions needs a model, which this version of the app does not offer to plugins.');
    const model = await resolveModel(s.settings);
    const earlier = (Array.isArray(input.thread) ? input.thread : []).slice(-4).filter(turn => turn && typeof turn.question === 'string' && typeof turn.answer === 'string');
    const before = earlier.map(turn => `Earlier question: ${turn.question.slice(0, 800)}\nYour earlier answer: ${turn.answer.slice(0, 2000)}`).join('\n\n');
    const messages = [{ role: 'user', content: `The card:\n${cardText(s, domain, item)}\n\n${before ? `${before}\n\n` : ''}Question: ${question}`, timestamp: Date.now() }];
    const reply = await ctx.inference.complete({ model, context: { systemPrompt: instructions, messages }, purpose: 'user', options: { maxTokens: 1200, timeoutMs: 120000 }, signal: ctx.signal });
    if (reply?.stopReason === 'error' || reply?.stopReason === 'aborted') fail(`The model did not answer${reply.errorMessage ? `: ${reply.errorMessage}` : '.'}`);
    const answer = textOf(reply);
    if (!answer) fail('The model returned an empty answer. Try again.');
    return { answer };
  });
}
module.exports = { createAsk, cardText };
