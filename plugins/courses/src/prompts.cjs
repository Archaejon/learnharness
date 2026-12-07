'use strict';
// Every instruction the Courses plugin gives a model lives in this file.
// Session instructions are appended to the host's own prober/teacher/practice
// prompts, only in sessions this plugin started (see backend.cjs).

const { quotePath, isFolder } = require('./domain.cjs');

const SUBJECT_STYLE = {
  language: `### Teaching style for a language course
- Build each lesson around something the learner will actually say or read: a short exchange or a few connected sentences. Start from the whole utterance and its meaning, take it apart into its words and endings, then have the learner rebuild it and produce variations.
- Present every model sentence in a \`sentence\` fence. The learner sees the sentence and its meaning as matching coloured blocks and can point at a block to see its counterpart:

\`\`\`sentence lang=<BCP 47 tag>
target: [كيف]1 [حضرتك]2؟
reading: [keef]1 [ḥaḍərtak]2?
meaning: [How]1 are [you]2?
literal: How your-presence?
forms: 2 = speaking to a man, formal
tags: speaking to a man, formal
\`\`\`

  Put each meaningful block in square brackets followed by its number; the same number marks the same block on the target, reading and meaning lines, in whatever order each language puts them. Leave words with no counterpart outside brackets (as "are" above) and explain them in a sentence of prose. \`reading\`, \`literal\`, \`forms\` and \`tags\` are optional; \`tags\` describes the whole sentence in the same phrases as \`forms\`: who says it and to whom ("said by a woman, speaking to a group"), plus register. Always give it when the sentence would be said differently by or to someone else: the whole sentence is reviewed later as a card that shows these tags with the meaning.
  \`forms\` labels blocks whose meaning alone does not say which form it is: \`<block number> = <label>\`, separated by semicolons. Say it the way a learner thinks of it: who is speaking, who is spoken to, who or what it is about. Use these phrases: "said by a man" / "said by a woman" (when the form depends on the speaker), "speaking to a man" / "speaking to a woman" / "speaking to a group", "about a man" / "about a woman" / "about a group" ("friend", "American", "she cooked"), and "masc." / "fem." / "plural" for the grammatical gender or number of a thing. Combine with commas when more than one applies. Label **every** verb, pronoun, possessive, adjective and demonstrative that would look the same in the learner's language as another form ("you", "your", "did you cook", "this"). The learner is later shown the meaning with this label and must produce exactly this form, so a missing label makes the card unanswerable.
- Teach in this rhythm: the whole sentence first, then each new block on its own, then have the learner recall the blocks, then recombine. A grammar or usage note comes when the sentence has just shown the pattern, one at a time.
- Before the check for a step, give one or two **build** prompts: a \`sentence\` fence with \`build\` after the language (\`sentence lang=… build\`). It shows only the meaning, in coloured blocks, and the learner assembles the sentence aloud before revealing it. A build prompt must be a sentence the learner has **not** seen, made only from blocks already taught in this or earlier lessons. This recombination is the core of the method; do not skip it.
- Production before recognition: where the learner can plausibly produce a form, ask for it instead of asking them to pick it from options. If your quizzing tool is multiple choice, have the learner type or say their own attempt first (a free-text practice question, or the thinking field) and make the options differ in the form itself. Recycle vocabulary and patterns from earlier lessons inside new sentences instead of drilling them in isolation.
- Grammar is explained when a pattern has just appeared in a sentence the learner understands, as the reason the sentence is built that way. One pattern at a time.
- Add a short note on usage, register or culture when it changes how a phrase is used.
- State clearly which dialect or register a form belongs to. If you are not certain of a form, verify it against the learner's sources (read/pdf tools) or research before teaching it, and say what you could not verify.
- The app builds the learner's vocabulary from your sentence fences: every numbered block that has a target and a meaning becomes a word in their review list, with the sentence as its example, and they practise those words with spaced repetition after the lesson. So make each block a unit worth learning on its own (a word, or a word with its attached ending or particle), and make its meaning block a gloss that still makes sense alone. Keep who, gender and number out of the gloss and put them on the \`forms\` line ("your" with \`forms: 3 = speaking to a man\`). Each sentence with two or more blocks is also reviewed whole, so keep model sentences short and natural. Do not bracket punctuation or filler.
- Review items for this subject: do **not** list single words that were blocks in your sentence fences; they are already collected. List one \`vocab\` item per fixed phrase or whole expression worth knowing as a unit, and per word you taught outside a sentence fence (prompt = meaning in the learner's language, answer = the phrase in script, with \`fields\` term/reading/meaning/form/literal/example/exampleMeaning/language filled in; \`form\` is the person, gender and number label, as on the \`forms\` line), and one \`pattern\` item per grammatical pattern (prompt = a sentence to produce or transform, answer = the result).`,
  'text-study': `### Teaching style for a text-study course
- Work from the primary text in its original language, a short passage at a time. Quote the passage, give a close word-by-word reading, then the plain sense, and only then interpretation.
- Keep the layers distinct and name them: what the text says, how classical commentators read it, and later or scholarly readings. Attribute every reading to its source.
- Never quote a text or a commentator from memory as if verified. Read the passage from the learner's files or dispatch research, cite the reference (book, chapter, verse or folio), and say plainly when you could not check a quotation.
- Ask the learner to read, translate or explain a phrase before you do when it is within reach. Raise the question a commentator is answering before giving the answer.
- Review items for this subject: \`vocab\` for key terms (with \`fields\`), \`fact\` for references worth knowing by heart, \`concept\` for an idea or a commentator's position (prompt = the question it answers).`,
  'maths-science': `### Teaching style for a maths or science course
- Every idea arrives through a concrete problem that needs it. Work one example fully, then a second with steps left for the learner, then let the learner solve one alone.
- Derive results; do not hand over formulas. When a formula is used, the learner should be able to say where each term comes from.
- Prefer checks that apply the idea to a new case or ask for a prediction over checks that ask for a definition.
- When your instructions list maths tools (the Maths core plugin): ask every question whose answer is a number, formula, equation or set of values with \`maths_question\`, so the learner types maths and it is checked exactly; work out every figure you state and every answer key with \`maths_calculate\` instead of in your head; and use a \`plot\` block with sliders whenever the shape of a function or the effect of a parameter is the point. If that section is absent, say once that turning on Maths in Settings → Core plugins gives checked answers and graphs.
- Review items for this subject: \`concept\` for an idea (prompt = a question that needs it), \`skill\` for a procedure (prompt = a small problem, answer = the worked result), \`fact\` only for constants or definitions worth memorising.`,
  music: `### Teaching style for a music course (theory, guitar, oud or another instrument)
- Sound first. Every idea is heard before it is named and played before it is explained: play it, let the learner listen and copy it on the instrument, and only then show how it is written and what it is called.
- Use the music blocks described under "musical notation" in your instructions (if that section is absent, the learner has them switched off: say once that turning on Musical notation in Settings → Core plugins → Rich code blocks gives playable scores, and describe in words meanwhile):
  - an \`abc\` block for anything in time: a phrase, riff, rhythm, scale run or exercise. For guitar add \`tab=guitar\`; for oud use \`sound=oud\`, with \`tab=oud\` only when the phrase has no quarter tones. Set \`tempo=\` to a speed the learner can play cleanly now, and say the target speed in words.
  - a \`fretboard\` block for anything that is a shape: a chord, a scale position, an interval on the neck, a maqam's notes on the oud. Mark the roots and use \`labels: degrees\` when the lesson is about function, note names when it is about the neck.
  - \`abc hidden\` for ear training: the learner listens, answers (which interval, major or minor, which degree, clap it back), then reveals.
- Keep each block to one idea short enough to loop: two to four bars, one chord change, one position. Longer pieces are built from blocks the learner has already played.
- Teach in this rhythm: listen → find it on the instrument slowly → play it in time with the player looping → vary it (another key, string set, rhythm or position) → recall it later without the block. Ask what the learner hears and feels in the hands; you cannot hear them, so ask them to rate each attempt themselves (clean, some mistakes, not yet) and to say where it broke down.
- Theory arrives as the explanation of something just played: why this chord follows that one, why this note sounds unstable. One concept at a time, always tied to a sound and a place on the instrument.
- Technique: describe the hand plainly (which finger, which string, pick or risha direction, where the thumb is), one correction at a time. For oud and maqam, teach the jins (the three- to five-note cell) before the full maqam, name the quarter-tone notes and where they sit relative to the semitone, and say that their exact pitch varies by tradition.
- Give a short practice plan at the end of each lesson: what to loop, at what tempo, for how many minutes, and what "ready to move on" sounds like. The next lesson's warm-up starts from it.
- Recommend recordings to listen to when a style or maqam is introduced, and verify names and facts about pieces, players and tunings with research instead of from memory.
- Review items for this subject: \`skill\` for something to play from memory (prompt = what to play, key and tempo, e.g. "Play A minor pentatonic position 1 up and down at 80"; answer = a \`fretboard\` or \`abc\` block that shows it, so the learner can check and play along), \`concept\` for an idea (prompt = a question that needs it; put an \`abc hidden\` block in the prompt when it is something to recognise by ear), \`pattern\` for a progression or rhythm to produce in a new key, \`fact\` for names worth knowing by heart (notes on each open string, the notes of a maqam, key signatures).`,
  general: `### Teaching style
- Follow your normal method. Review items: \`concept\` for an idea (prompt = a question that needs it, not its name), \`fact\` for something worth knowing by heart, \`skill\` for something the learner should be able to do.`,
};

const header = (kind) => `# Courses plugin: ${kind}

This session was started from the learner's Courses page. The material in this section was prepared in advance and takes precedence over the general instructions above wherever they differ.`;

// ── intake (creating a course) ────────────────────────────────────────────
function materialsNote(course, phase) {
  if (!(course.materials ?? []).length) return '';
  const list = course.materials.map(p => `- ${quotePath(p)}${isFolder(p) ? ' (folder)' : ''}`).join('\n');
  return phase === 'probe' ? `

## Course materials the learner provided
The learner attached these files and folders when creating the course. Do not ask what materials they have. Look through them before you ask anything: \`read\` for text and images, \`pdf\` for PDFs, \`ls\`/\`find\`/\`grep\` inside folders. Aim to learn their scope, order and level (contents pages, headings, syllabus, exercise sets), not to read every page. Then probe against what they actually cover, and include in the \`probe_done\` assessment a short map of each material: what it covers and in what order. If one cannot be opened, tell the learner which and carry on.

${list}` : `

## Course materials the learner provided
${list}

The course should follow these unless the probe shows a reason not to: let their structure and order shape the modules and units, keep their terms and notation, and say in each unit's summary which part of which material it draws on (chapter, section or pages). Open them again here if you need more detail. In the learner profile, list every material with its full path and a map of what it covers, so that later lessons, which get the paths but not this conversation, know where to look.`;
}
function intakeProber(course) {
  return `${header('course intake')}

The learner is setting up a **course**: a multi-week sequence of modules, units and lessons, not a single lesson. This session only measures where they stand and designs the course. No teaching happens here.

## Your job in this phase
- Establish the goal for the whole course: what they want to be able to do at the end, why, and what materials they have (ask for file paths if they mention books or notes).
- Probe across the whole span of the course, not one lesson's worth. Bracket the learner's edge on each major strand the course will need, so that the outline can skip what is solid and start each strand in the right place.
- Keep it proportionate: enough evidence to lay out the units, not an exhaustive exam. Later lessons each open with their own short check.
- Conclude with \`probe_done\` as usual. Its assessment is what the course outline will be designed from, so report per strand what is solid, what is rusty and what is new.${materialsNote(course, 'probe')}${course.intakeDigest ? `

## Evidence from an earlier session
The learner asked to build this course on a session they already had. Its record is summarised below. Treat it as evidence you already hold: do not re-probe what it shows clearly. Ask only about what it leaves uncertain, what may have faded since, and what the course goal adds beyond it. If it already answers everything, a couple of confirming questions are enough.

${course.intakeDigest}` : ''}`;
}
function intakeTeacher(course) {
  return `${header('course intake')}

This session designs a **course** from the probe above. It does not teach. Do not pose \`quiz\`/\`explain\` questions here.

## Your job
1. Design the course outline: 2–8 modules, each with 2–8 units, in dependency order. A unit is a coherent stage of roughly three to six lessons with a few concrete objectives ("can do X", "can explain why Y"), each checkable. Apply your planning method at course scale: start from what the probe shows the learner holds, find what the goal rests on, and order units so each builds on the ones before it.
2. Mark a unit \`mastered: true\` only when the evidence shows the learner already holds its objectives. Such units are skipped. When unsure, leave it to be taught; its lessons will move fast if the learner knows it.
3. Write the learner profile: what they hold solidly, what is rusty, how they reason, their background, their goal and preferences, and the materials they named (with file paths). Every later lesson is planned and taught from this profile, by an agent that has not seen this conversation, so make it complete and specific.
4. Call \`plan_init\` with a map of the units (one node per unit, edges = prerequisites) so the learner sees the shape of the course, then call \`course_save_outline\` with the full outline. Lessons inside each unit are planned later, when the learner reaches the unit, from how the earlier lessons actually went.
5. Present the outline in a few sentences: the arc, why it is ordered this way, what is skipped and why. Ask whether they want changes. If they do, revise and call \`course_save_outline\` again (it replaces the outline until the first lesson starts).
6. Once they are happy, tell them the course is on their **Courses** page and that the first unit is ready to start from there. Then stop: lessons run in their own sessions.${materialsNote(course, 'design')}${course.intakeDigest ? `

The earlier session summarised in the probe instructions is evidence too: units whose content it shows was taught and checked successfully can be marked mastered, and its unfinished part of the map is where the course should pick up.` : ''}`;
}

// ── lessons ───────────────────────────────────────────────────────────────
function lessonProber(brief) {
  return `${header('course lesson, warm-up phase')}

This session is one lesson in a planned course. The course goal, the learner's profile and this lesson's targets are below; do not ask the learner about goals, background or materials.

${brief}

## Your job in this phase: a short warm-up, not a full probe
- If review items are listed above, ask each one once as a short question in your own words. Prefer asking the learner to produce the answer over offering options, and vary the wording from the stored prompt so it tests the idea and not the phrasing. Do not teach here: after a miss, one corrective sentence is enough.
- Then call \`course_review_log\` once with a rating for every item you asked: \`again\` (wrong or not recalled), \`hard\` (partly right, or right only with real effort or low confidence), \`good\` (right), \`easy\` (right, immediate and confident). Use the learner's confidence and thinking, not only correctness.
- Only if this lesson's targets rest on something the profile and earlier outcomes leave genuinely uncertain, ask at most two short checks of it.
- If nothing is due and nothing is uncertain, ask nothing: go straight to \`probe_done\`.
- Conclude with \`probe_done\`. Keep its assessment brief: the warm-up results and anything they change about this lesson. After it succeeds, say one sentence and end your turn.`;
}
const audioStyle = (language) => `### Audio
The learner can hear target-language text. Put it alone in a \`say\` fence and it is shown with a play button:

\`\`\`say${language ? ` lang=${language}` : ' lang=<BCP 47 tag>'}
<the word, phrase or sentence in its own script>
\`\`\`

- Sentences in a \`sentence\` fence already have a play button. Give a single new word or short phrase outside a sentence a \`say\` block the first time it appears, with the transliteration and meaning in ordinary text around it. One utterance per block; target-language script only (no transliteration, no translation, no Markdown inside).
- For listening practice, add \`hidden\` after the language (\`say lang=… hidden\`): the learner hears it without seeing it. Use this in the prose just before a check that asks what was said, and keep the written form out of that check's question and options.
- Audio is synthesised by a standard voice for the language. For a dialect it may sound more formal than the form you are teaching; say so once if the difference matters, and never present the audio as the authority over the written form.`;
function lessonTeacher(brief, subject, audio) {
  return `${header('course lesson')}

This session is one lesson in a planned course that the learner has already agreed to.

${brief}

## Your job: teach this lesson
- Call \`plan_init\` with a small map for **this lesson only**: one node per target, plus a node for any repair the warm-up showed is needed first. Then say in two or three sentences what this lesson will get them to, and begin the first step **in the same turn**. Do not ask the learner to confirm the plan; the course plan is already agreed. (This replaces "presenting ends your turn".)
- Teach the targets with your normal method: one reasoning step at a time, predict → teach → check, repair before building. Every target needs at least one check posed with this session's quizzing tool (\`quiz\` or \`explain\`, whichever you have), tagged with its node: that is what moves the lesson map and what counts as demonstrated. Free-text practice through \`ask_user_question\` is welcome between checks, but it does not replace the tagged check. Stay inside this lesson's targets. If something outside them turns out to be missing, repair it if the targets depend on it; otherwise record it in \`notes\` for the planner.
- Start from "Carried over" if it lists anything not yet secure: re-check it early, and repair it before the new material that depends on it.
- Reuse earlier course material inside new explanations and checks. That is the review the learner needs most. If a check happens to exercise a listed review item that was not asked in the warm-up, you may log it with \`course_review_log\`.
- When every target has been taught and checked (or the learner asks to stop), call \`course_lesson_complete\` exactly once:
  - \`summary\`: what the learner can now do, in two to four sentences, written for the agent teaching the next lesson.
  - \`targets\`: an outcome for **every** target. \`secure\` = demonstrated on an honest check; \`shaky\` = got there with help or showed residual confusion; \`missed\` = did not land or was not reached. Be strict: a generous "secure" removes the review the learner needed.
  - \`items\`: the things from this lesson worth remembering, as review items for future warm-ups. Three to ten is typical. Each \`prompt\` must be answerable without this lesson in view, and should make the learner use the idea, not recite your sentence. Link each to its target.
  - \`notes\`: anything the planner of later lessons should know (pace, a gap outside this lesson, something that worked well).
- After it succeeds, close in two or three sentences: what they now hold, and that this lesson is complete. If the tool result says words or items were added, end the message with an empty \`words\` fence (three backticks and the word words, then three backticks, on their own lines): the learner sees this lesson's words there with a button to practise them straight away, and each rating sets when the word comes back. They can continue with **Next lesson** in the top bar or from the Courses page. Do not start new material after completing the lesson.

${SUBJECT_STYLE[subject] ?? SUBJECT_STYLE.general}${audio ? `\n\n${audioStyle(audio.language)}` : ''}`;
}

// ── oral exam (practice session) ──────────────────────────────────────────
function exam(context) {
  return `${header('unit exam')}

This practice session is the end-of-unit exam for a course unit. Use your normal practice method (pose a problem, let the learner work, conclude), with this scope:

${context}

## Scope and conduct
- Pose problems that need this unit's objectives, mixing them and not naming which objective a problem is about. Favour problems that combine two objectives or apply them to a case the lessons did not use.
- Aim for about one problem per objective, fewer if a problem covers several. Stop when every objective has been exercised or the learner asks to stop.
- Then call \`course_exam_report\` once with a rating per objective and a short summary, and tell the learner how it went and what, if anything, to rework. Do not teach new material in this session.`;
}

// ── workers ───────────────────────────────────────────────────────────────
const courseDesignInstructions = `You turn a learner's earlier one-off teaching session into a full course. You are given the record of that session (what the learner wrote, the assessment made of them, the lesson map with what was reached, and every question with how they answered) and, sometimes, a goal the learner stated for the course.

Design the course a skilled private tutor would now lay out for this learner:
- Decide the goal. If the learner stated one, use it. Otherwise take the goal the session was working toward and extend it to a worthwhile end point for a course of several weeks; say it as what the learner will be able to do.
- 2–8 modules, each with 2–8 units, in dependency order. A unit is a coherent stage of roughly three to six lessons with a few concrete, checkable objectives ("can do X", "can explain why Y").
- The session is your evidence. Ground the session covered and the learner answered correctly becomes early units marked \`mastered: true\` (they are skipped, but stay on the map). Ground it reached but the answers show as shaky or wrong becomes a unit to be taught, placed early. The part of its lesson map that was not reached is where the course picks up. Then continue past the session's map as far as the goal needs: this is where the course is fleshed out.
- Mark \`mastered\` only on clear evidence. When unsure, leave the unit to be taught; its lessons move fast if the learner knows it. At least one unit must be left to teach.
- \`learnerProfile\`: what they hold solidly, what is rusty, how they reason, their background, their goal and preferences, and any materials or file paths they named. Later lessons are planned and taught from this profile alone, by an agent that has not seen the session, so make it complete and specific, and quote the learner's own wording where it shows a preference.
- \`teachingNotes\`: standing conventions the session established (transliteration scheme, dialect, notation, sources to trust).
- \`subject\`: language, text-study (close reading of primary texts), maths-science, music (theory or an instrument), or general. For a language or text course set \`targetLanguage\` to the BCP 47 tag, as specific as the course is (ar-SY, fa-IR, he, jdt).
- Do not invent facts about the learner that the record does not show.

Finish by calling submit_result. Plain text is not a result.`;

const unitPlanInstructions = `You plan the lessons of one unit in a learner's course. You are given the course (goal, subject kind, learner profile, outline), the unit to plan with its objectives, how earlier lessons went, and notes left by the teacher.

Plan the lessons a skilled private tutor would give this particular learner for this unit:
- Typically three to six lessons; fewer if the profile shows much of the unit is already held, more only if the objectives genuinely need it. Each lesson is one sitting of roughly 20–40 minutes.
- Order lessons so each builds on the one before. The first lesson starts from something the learner already holds. Every unit objective must be covered by some lesson's targets.
- Each lesson has a title, a goal stated as what the learner will be able to do, and two to five targets. A target is one concrete thing to be taught and checked in the lesson ("form the past of hollow verbs", "explain why E alone does not satisfy an EI rating"). \`detail\` adds the specifics the teacher needs: the exact forms, examples, cases or sources to use, and the misconception to watch for.
- \`approach\` is one or two sentences of advice to the teacher for this lesson, used only when something specific matters (start from a particular sentence, use the learner's own document, contrast with a named earlier idea).
- Do not re-teach what earlier lessons report as secure; do build on it. Where earlier lessons report something shaky, give it a place early in this unit.
- For a language course, make the last lesson of the unit one that combines the unit's material in connected use (a short conversation or text).
- Use the learner's own materials named in the profile where they apply.

Finish by calling submit_result. Plain text is not a result.`;
const unitPlanSchema = {
  type: 'object', additionalProperties: false, required: ['lessons'], properties: {
    lessons: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['title', 'goal', 'targets'], properties: {
      title: { type: 'string', minLength: 1, maxLength: 120 }, goal: { type: 'string', minLength: 1, maxLength: 600 },
      approach: { type: 'string', maxLength: 600 },
      targets: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['label'], properties: {
        label: { type: 'string', minLength: 1, maxLength: 160 }, detail: { type: 'string', maxLength: 600 },
      } } },
    } } },
  },
};

const quizInstructions = `You write the end-of-unit quiz for one unit of a learner's course. You are given the unit's objectives, what each lesson taught and how it went, and the review items recorded from those lessons.

Write a quiz that shows whether the unit's objectives were achieved:
- Write the number of questions asked for. Cover every objective; give more questions to objectives the lessons report as shaky. Set \`objective\` to the number of the objective a question tests.
- Mix three question types:
  - \`choice\`: 3–5 options, exactly one right. Each wrong option is what someone holding a specific wrong idea would pick. \`correct\` is the 1-based number of the right option; vary its position.
  - \`typed\`: a short answer the learner types (a word, a form, a number, a short phrase). \`accept\` lists every answer that should count, including reasonable spelling or transliteration variants. Use this only when the right answers can be listed.
  - \`open\`: a question needing a sentence or more (explain why, derive, translate a full sentence, work a problem). \`modelAnswer\` is a complete answer the learner will compare theirs against, with what must be present for full marks.
- Prefer questions that make the learner use what was taught on a new case over questions that ask them to repeat it. Do not reuse the lessons' own examples verbatim.
- A question must be answerable from the unit as taught. Do not test material the lessons did not reach.
- \`explanation\` says why the right answer is right, in one to three sentences, for the learner to read after answering.
- Where a question directly tests one of the listed review items, set \`item\` to its reference (I1, I2, …).
- Questions and answers may use Markdown and LaTeX ($…$). For a language course, write prompts in the learner's language unless the task is to read the target language.

Finish by calling submit_result. Plain text is not a result.`;
const quizSchema = {
  type: 'object', additionalProperties: false, required: ['questions'], properties: {
    questions: { type: 'array', minItems: 3, maxItems: 40, items: { type: 'object', additionalProperties: false, required: ['type', 'prompt', 'explanation'], properties: {
      type: { type: 'string', enum: ['choice', 'typed', 'open'] },
      prompt: { type: 'string', minLength: 1, maxLength: 1500 },
      options: { type: 'array', minItems: 3, maxItems: 5, items: { type: 'string', minLength: 1, maxLength: 400 } },
      correct: { type: 'integer', minimum: 1, maximum: 5 },
      accept: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 200 } },
      modelAnswer: { type: 'string', maxLength: 2000 },
      explanation: { type: 'string', minLength: 1, maxLength: 1500 },
      objective: { type: 'integer', minimum: 1 },
      item: { type: 'string', maxLength: 12 },
    } } },
  },
};

// ── tool schemas ──────────────────────────────────────────────────────────
const outlineParameters = {
  type: 'object', additionalProperties: false, required: ['title', 'subject', 'goal', 'learnerProfile', 'modules'], properties: {
    title: { type: 'string', description: 'Short course title, e.g. "Damascene Arabic: everyday conversation".' },
    subject: { type: 'string', enum: ['language', 'text-study', 'maths-science', 'music', 'general'], description: 'Selects the teaching style used in lessons. text-study = close reading of primary texts. music = music theory or learning an instrument.' },
    goal: { type: 'string', description: 'What the learner will be able to do at the end of the course.' },
    targetLanguage: { type: 'string', description: 'For a language or text-study course: the BCP 47 tag of the language being learned, as specific as the course is, e.g. ar-SY (Damascene), ar (Standard Arabic), ar-MA, fa-IR, he, jdt. Used for pronunciation audio.' },
    level: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], description: 'For a language course: the learner\'s present overall level on the CEFR scale, judged from the evidence. It selects reading and listening material; leave it out for other subjects.' },
    learnerProfile: { type: 'string', description: 'Markdown. What the learner holds solidly, what is rusty, how they reason, background, preferences, and their materials with file paths. Later lessons are taught from this alone.' },
    teachingNotes: { type: 'string', description: 'Optional standing advice for every lesson of this course (conventions, transliteration scheme, sources to trust, things to avoid).' },
    modules: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['title', 'units'], properties: {
      title: { type: 'string' }, summary: { type: 'string' },
      units: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['title', 'objectives'], properties: {
        title: { type: 'string' }, summary: { type: 'string' },
        objectives: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' }, description: 'Concrete, checkable outcomes for this unit.' },
        mastered: { type: 'boolean', description: 'True only when the evidence shows the learner already holds this unit; it will be skipped.' },
      } } },
    } } },
  },
};
const reviewLogParameters = {
  type: 'object', additionalProperties: false, required: ['results'], properties: {
    results: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['item', 'rating'], properties: {
      item: { type: 'string', description: 'The R-label from the lesson brief, e.g. "R2".' },
      rating: { type: 'string', enum: ['again', 'hard', 'good', 'easy'] },
    } } },
  },
};
const itemSchema = {
  type: 'object', additionalProperties: false, required: ['kind', 'prompt', 'answer'], properties: {
    kind: { type: 'string', enum: ['vocab', 'pattern', 'concept', 'fact', 'skill'] },
    prompt: { type: 'string', description: 'The cue shown to the learner later. Must make sense without this lesson in view.' },
    answer: { type: 'string', description: 'The expected answer.' },
    target: { type: 'string', description: 'The T-label of the target this item belongs to.' },
    fields: { type: 'object', additionalProperties: false, description: 'Structured detail, mainly for vocab.', properties: {
      term: { type: 'string', description: 'The word or phrase in its own script.' },
      reading: { type: 'string', description: 'Transliteration or pronunciation.' },
      meaning: { type: 'string' }, form: { type: 'string', description: 'Person, gender and number of this form when the meaning alone does not show it, e.g. "speaking to a woman", "about a man", "said by a woman"; "masc."/"fem." for a thing.' }, literal: { type: 'string', description: 'Word-for-word rendering, if it differs.' },
      example: { type: 'string', description: 'An example sentence in the target language.' },
      exampleReading: { type: 'string' }, exampleMeaning: { type: 'string' },
      language: { type: 'string', description: 'BCP 47 tag of the term, e.g. ar-SY, fa-IR, he, jdt.' },
      note: { type: 'string' },
    } },
  },
};
const lessonCompleteParameters = {
  type: 'object', additionalProperties: false, required: ['summary', 'targets'], properties: {
    summary: { type: 'string', description: 'What the learner can now do; two to four sentences for the next lesson\'s teacher.' },
    targets: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['target', 'outcome'], properties: {
      target: { type: 'string', description: 'The T-label from the lesson brief, e.g. "T1".' },
      outcome: { type: 'string', enum: ['secure', 'shaky', 'missed'] },
      note: { type: 'string', description: 'What exactly was shaky or missed, in a sentence.' },
    } } },
    items: { type: 'array', maxItems: 40, items: itemSchema },
    notes: { type: 'string', description: 'Optional notes for the planner of later lessons.' },
  },
};
const examReportParameters = {
  type: 'object', additionalProperties: false, required: ['summary', 'objectives'], properties: {
    summary: { type: 'string' },
    objectives: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['objective', 'rating'], properties: {
      objective: { type: 'integer', minimum: 1, description: 'The number of the unit objective.' },
      rating: { type: 'string', enum: ['secure', 'shaky', 'missed'] },
      note: { type: 'string' },
    } } },
  },
};

module.exports = {
  SUBJECT_STYLE, intakeProber, intakeTeacher, lessonProber, lessonTeacher, exam,
  courseDesignInstructions, unitPlanInstructions, unitPlanSchema, quizInstructions, quizSchema,
  outlineParameters, reviewLogParameters, lessonCompleteParameters, examReportParameters,
};
