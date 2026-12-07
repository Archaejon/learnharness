# Courses

**Status:** fork feature (branch `george/curriculum`). A Core plugin (`plugins/courses/`, ID `courses`) plus three small additive host API changes. Design decisions were made with the owner on 2026-12-02; this document records them and how the feature uses the host.

## What it adds

A layer above the single teaching session:

> **Course → Module → Unit → Lesson**, with a quiz per unit and review items scheduled across lessons.

- **A course is assessed once.** Creating a course starts an ordinary teaching session (the *intake*). Its probe measures the learner across the whole span of the goal; its teacher then designs the outline (modules, units with checkable objectives, a learner profile) instead of teaching, and saves it with a plugin tool. The intake can be built on an earlier session, whose record is summarised into the probe's instructions so known ground is not re-tested.
- **A session can be converted directly.** In the New course dialog, choosing an earlier session offers *Convert without assessment*: a background worker (`design-course-v1`) designs the outline and learner profile from that session's record, marks what it shows as held, and continues past the session's own map toward the goal. No setup session is created. If the design fails, the course is left awaiting setup, so it can be retried or set up with the assessment instead.
- **The outline is fixed; lessons are planned late.** Modules and units are set at intake. The lessons of a unit are planned by a background worker when the learner reaches that unit, from the profile, the outline, the outcomes of earlier lessons and the teacher's notes. This is the "semi-procedural" structure: a stable frame, with detail generated from how learning actually went.
- **Each lesson is a native teaching session** started by the plugin. Its probe phase is a *warm-up*: a few review items that are due, plus at most two prerequisite checks. Its teach phase teaches the lesson's targets with the host's normal method, then reports an outcome per target and the items worth remembering.
- **Review is part of the lesson plan.** Items recorded by lessons are scheduled with FSRS-6 (the Flashcards plugin's scheduler). Due items are frozen into the next lesson's brief and asked in its warm-up; the result moves their schedule. A target reported as `missed` inserts one repair lesson; `shaky` targets are carried into the next lesson's brief.
- **Each unit ends with a quiz**, in two forms: a fixed, scored quiz written in advance by a worker (multiple choice, typed answers, open questions self-marked against a model answer) and taken on a plugin screen with no model calls; and an optional *AI examiner* session, which is a native practice session scoped to the unit's objectives. A failed quiz adds one review lesson on the objectives that lost marks.

- **A review trainer** runs outside lessons: one item at a time, reveal, self-rate Again/Hard/Good/Easy, with FSRS intervals shown on the buttons. Vocabulary items are shown three ways (read the word, produce it from its meaning with an optional typed answer, or hear it), and the weaker route is favoured. No model calls.
- **Lessons build the word list themselves.** In a language or text-study course every numbered block of a `sentence` fence (target + meaning, with its reading) becomes a vocabulary item of that lesson, with the sentence as its example. The teacher no longer has to list single words; it lists fixed phrases and patterns. See *Words* below.
- **Vocabulary lists** hold items without lessons, for words gathered elsewhere: add them by hand or paste tab-separated lines exported from a spreadsheet or another flashcard app.
- **Speech**: words and phrases can be played aloud in reviews, in the item browser, and inside lessons through a `say` code fence the teacher writes around new phrases (`hidden` makes a listening item).

- **The course page is a map.** Modules run down a path; each unit is a tile that opens to show its lessons as numbered nodes, with the unit's own tools beside them: **Practice** (every review item of the unit once, without touching the schedule), **Review** (objectives, each lesson's targets, outcomes, summary and items on one page), **Quiz** and **Examiner**. A rail on the left holds the next step, the items due for review and a module index.
- **Progress inside a lesson.** A lesson shows a bar under its top bar with one segment per topic on its map, the share done and how many are left; the course map draws the same share as a ring on a lesson in progress. It is derived from the transcript (`src/core/lesson-progress.ts`), not stored: a topic is done once a tagged check on it is answered or the teacher moves on, and `course_lesson_complete` finishes the lesson.
- **A reload keeps your place.** The half-filled answer to the waiting question, unsent composer text and the page being read are kept per session in the browser's local storage (`components/session-drafts.ts`) and restored after a refresh or restart. They are never part of the session record.
- **Courses are the sidebar's main list.** Each course is a row (units done, items to review); selecting one opens its map, and the row of the course you are in is highlighted, including inside its lessons. The host's own session list folds beneath as "Other sessions". A launch that lands on the host home page goes to the course map when a course exists.
- **Course sessions are contained.** Lessons, setup and examiner sessions are started with `listed: false`, so they do not appear in the sidebar's session list; they are opened from the course map, and each carries a *Course* button back.
- **Sentence blocks** (language courses): the teacher writes model sentences in a `sentence` fence, marking blocks as `[text]n` on the target, reading and meaning lines. The lesson shows them in matching colours; pointing at a block lights its counterparts. With `build`, only the meaning is shown and the learner assembles the sentence before revealing it. The format and the rhythm (whole sentence, blocks, recall, recombine) are in `prompts.cjs`; the renderer is `sentence.js`.

## Reading practice (comprehensible input)

Each unit of a language or text course has a **Read** tile, and the course rail a **Reading** entry: a library of texts the learner can mostly understand already (`plugins/courses/src/input.cjs`, `sources.cjs`, `reader.js`).

- **Level is measured, not only labelled.** For any text the plugin computes the share of its words the learner holds: every word of the review items they have seen, plus every word of the texts they have marked as read. Roughly 88% and up is shown as "Right level". A course also carries a CEFR level (A1–C2), set by the outline or by hand, which the passage writer uses and which later sources can filter by. The matching is by written form: case, pointing and diacritics are ignored, and one attached Arabic or Hebrew particle and the Arabic article are stripped, but it does not know inflection, so it undercounts for heavily inflected text.
- **Sources.**
  - *Written for you*: a worker (`graded-passage-v1`) writes a short story or dialogue from the taught words and patterns with a set number of new words, plus comprehension questions. Its declared new words are the only ones counted as unknown. It is model output and is labelled as such.
  - *Sefaria* (`/api/v3/texts/{ref}?version=primary&version=translation`): Hebrew and Aramaic texts with an English translation, verse-aligned, licences of both versions kept in the credit line, footnotes and paragraph marks removed, vowel points kept, cantillation optional. *Next* continues to the following section.
  - *Quran* (api.alquran.cloud): Uthmani text (Tanzil), Saheeh International translation and a transliteration, by surah and verse range.
  - *Tatoeba* (`api.tatoeba.org/v1/sentences`): translated sentences in the course's language, in its own script, most-known first. Coverage differs enormously by language (Persian and Hebrew are large; Levantine and Moroccan Arabic are a few hundred; Juhuri a handful).
  - *Paste or import*: any text, or the text of a web page fetched once at the learner's request (for example a story on stmegi.com). The learner's own line-for-line translation is used if given; otherwise a worker (`gloss-text-v1`) translates and transliterates it, marked as unchecked.
- **The reader** shows the text line by line with translations hidden until asked for, an optional pronunciation line, audio through the course's speech provider, and unknown words underlined. Tapping a word keeps it as a review item with the sentence as its example. Time on the page is counted while the window is visible and shown per course.
- **Storage.** One file per text under `core-plugin-data/courses/readings/`; the main snapshot holds an index (`readings`) and background jobs (`inputJobs`). Deleting a course removes its texts.
- **Not built yet:** video. The plan is in [input-video-plan.md](input-video-plan.md).

## Video for listening practice

The Reading page has a second tab, **Videos**, and the course rail a **Videos** entry. It is step 1 of [input-video-plan.md](input-video-plan.md): a library the learner curates, with a level per video. No transcript or caption is fetched and no media is downloaded.

- **Adding.** Paste a YouTube video, playlist or channel address; pick from **Starter channels** (per language, from the Comprehensible Input Wiki, with the level each channel states); or, with a key, **Search YouTube**. Any other address is kept as a link that opens in the browser.
- **What is called.** Without a key: YouTube's oEmbed endpoint for one video's title and channel, and its public Atom feeds for a channel or playlist (15 entries). With the learner's own YouTube Data API key: channel @names, up to 50 uploads, lengths and search. The key is stored owner-only in `video-secrets.json`, sent as a header, and never returned to the frontend.
- **Level.** A1–C2 per video. It is seeded from a level the title states ("A2", "for absolute beginners"), else from the starter channel's stated level. After watching, **Too easy / Right level / Too hard** places the video one below, at, or one above the learner's own level for the course; a direct choice overrides. The list shows videos at the learner's level first, then easier, unlabelled and harder ones.
- **Playing.** YouTube's embedded player (`youtube-nocookie.com`), driven over its message channel: playing state and position in, speed and "back 10 s" out. Time counts only while the player reports playing, is saved each minute and on close, and the position is remembered. A video that ends is marked watched. Links, and a player that never reports back, take minutes entered by hand.
- **Beside the player.** Notes per video, and **Keep a word** to add something heard to review.
- **Code.** `plugins/courses/src/videos.cjs` (operations `video-*`, records in `state.videos`), `watch.js` (tab and player), tests in `tests/videos.test.cjs`.

Not built: transcripts, word marking for video, teacher-assigned videos (steps 2 and 3 of the plan). In the desktop app the player's full-screen button is expected not to work, because the window grants permissions to the app's own origin only; this was not tried in the installed build.

## Deliberate differences from the teaching theory

[The teaching theory](teaching-methodology.md) says the plan tree's resolution must not leak into the lesson and that planning searches for the minimal tree from current understanding to the goal. Courses keeps both inside a lesson and adds a coarser, durable frame around lessons:

- Inside a lesson nothing changes: one reasoning step at a time, predict → teach → check, a plan map for that lesson only.
- The course outline is a second, coarser map. It is where "nothing already held is re-taught" is applied across sessions (mastered units are skipped; lesson plans read earlier outcomes).
- The presenting-ends-your-turn rule is waived for course lessons: the course plan is already agreed, so the teacher draws the lesson map and starts teaching in the same turn.
- Recall is scheduled explicitly. The theory treats understanding as self-preserving; the owner also wants spaced review, especially for languages. Items are recall cues, kept in plugin storage, never written to the graph.

## How it uses the host

Everything is done through the plugin API. Six additions were needed (all additive, documented in the [authoring guide](plugin-authoring.md) and generated reference):

| Addition | Why Courses needs it |
| --- | --- |
| `ctx.app.startSession({prompt, title?, kind?})` (frontend) | A plugin could open a session but not create one. Creates the record, stages the opening learner message through the existing same-window stash, resolves the ID without navigating, so the plugin can bind the session to a lesson before the first turn runs. |
| `registerInstructions({agents, text(context)})` (backend) | Instructions were static text for every session. A function of the frozen `{chatId, agent}` lets Courses give doctrine only to sessions it started, and different doctrine to the prober and the teacher. Ordinary sessions are unchanged. |
| `PluginAction.hidden` (frontend) | Session top-bar buttons (*Course*, *Next lesson*) should exist only in sessions the plugin started, not appear disabled everywhere. |
| `ctx.registerSidebarList(list)` (frontend) | A plugin could place single buttons in the sidebar but not a list of its own destinations. `primary: true` makes it the main navigation and folds Sessions beneath it. |
| `ctx.app.sessionProgress(id)` (frontend) | Lets the course map show how far a lesson in progress has got without reading session records itself. |
| `startSession({listed: false})` / `ChatRecord.unlisted` | Keeps course sessions out of the sidebar list; the course map is where they are opened. |

Per session, the plugin contributes:

| Session | Agent | Instructions | Tools |
| --- | --- | --- | --- |
| Intake | prober | Probe the span of a course; evidence from an earlier session if chosen | none |
| Intake | teacher | Design the outline; do not teach | `course_save_outline` |
| Lesson | prober | Frozen lesson brief + warm-up protocol | `course_review_log` |
| Lesson | teacher | Frozen lesson brief + teaching protocol + subject style | `course_review_log`, `course_lesson_complete` |
| Exam | practice | Unit scope | `course_exam_report` |

The **lesson brief** (course goal, learner profile, outline with position, this lesson's targets, what was carried over, due review items) is built once when the session is bound and stored with the lesson, so the system prompt is identical on every turn of that session. Targets and review items are referred to by short labels (`T1`, `R2`) that map to stored IDs.

Subject style is one of `language`, `text-study`, `maths-science` or `general`, chosen at intake. It only selects a paragraph of teaching advice and the kinds of review item to record; see `plugins/courses/src/prompts.cjs`, which holds every instruction and tool schema.

## Course materials: your own files

The New course dialog has a **Course materials** section. Add files (textbook chapters, notes, slides, a syllabus, past papers) or whole folders: with the buttons, by dragging them in, or by pasting a full path. Up to 30 entries; add a folder in place of many files.

- Nothing is copied or uploaded. The course keeps the paths (`course.materials`), and sessions open the files where they are, with the host's own `read`, `pdf`, `ls`, `find` and `grep` tools. The host's File access settings apply. A file that is moved or renamed can no longer be opened; the lesson says so and carries on.
- **Setup session.** The paths are in the opening message, so they show as file chips. The assessment looks through the materials before asking anything and does not ask what materials you have. The outline follows their structure, and the learner profile records each material with a map of what it covers.
- **Lessons.** Each lesson's brief lists the materials. The teacher opens the part that covers the lesson's targets and teaches from it, keeping its terms, notation and order.
- **Background work** (unit planning, and the outline of "Convert without assessment") cannot open files. It is told the materials exist and relies on the map in the learner profile. With materials, Start gives a better outline than Convert.
- **Changing the list later:** course menu → Course materials. Lessons started afterwards get the new list. The outline is not reworked; ask for that in the course chat.

## Music courses

`music` is a course subject with its own teaching style (`SUBJECT_STYLE.music` in `prompts.cjs`): sound first, one loopable idea per block, listen → find → play in time → vary → recall, theory as the explanation of something just played, a practice plan at the end of each lesson, and self-rated attempts because the teacher cannot hear the learner. It relies on the Rich code blocks plugin's music blocks (`abc` with tab, tempo and a player, `abc hidden` for ear training, `fretboard` for chords and positions), which the learner switches on under Settings → Core plugins → Rich code blocks → Musical notation. Review items are `skill` (play from memory, with a block as the answer), `concept`, `pattern` and `fact`.

## Maths courses

The Maths core plugin (`plugins/maths`, switched on under Settings → Core plugins) gives the agents three things, and the `maths-science` teaching style tells the lesson teacher to use them:

- **Checked answers.** `maths_question` (lessons, assessments) and `maths_problem` (practice) show an answer box for typed maths (`3x^2 + sqrt(x)`, `5 kN`, `3 + 4i`, `[[1, 2], [3, 4]]`) with a live rendered preview and a row of symbol keys. The answer is compared as a number (relative tolerance 0.1% unless set; units convert, so 5000 N matches 5 kN), an expression (any equivalent form; optionally up to a constant for antiderivatives), an equation (any rearrangement) or a list of values. A wrong answer key is refused when the question is set.
- **A calculator for the agents.** `maths_calculate`: evaluate, simplify, expand, differentiate, numeric integrals and roots, compare two expressions, tabulate. No symbolic integration.
- **Plots.** A fenced `plot` block: functions (`f(x) = A*sin(w*x)`), sliders (`A = 1 [0, 3]`), ranges (`x: 0..10`), points. Moving a slider redraws the curves; hovering reads off values.

Equivalence of expressions is tested numerically at fixed sample points. The check sees the final answer only: method and "is it simplified" are left to the teacher, who is told so with every result.

## Course chat: changing a course by talking to it

Every active course has a **Change this course** button (later **Course chat**) in its rail and in Course options. It opens one teaching session per course, bound as `advisor`, in which the learner says what they want different and the agent edits the course (`plugins/courses/src/advisor.cjs`). The prober is told to step aside; the teacher gets a designer's brief and three tools:

- `course_overview`: goal, profile, teaching notes, every module, unit and lesson with status and id, quiz scores and review counts.
- `course_edit_outline`: a list of changes applied together or not at all: add, update, remove or move modules and units; skip or include a unit; plan a unit again; add, update or remove lessons. A `reason` is kept as a note for the planner.
- `course_update_settings`: goal, learner profile, standing teaching notes, level, or a one-off note for the next lesson and unit plan.

The record is protected: lessons that were taken, their outcomes, review items and quiz results cannot be edited; a unit whose lessons have started cannot be skipped or planned again, though its remaining lessons can change. Nothing is taught in this session.

## Review trainer and items

`plugins/courses/src/trainer.cjs` decides what comes next: learning steps that are ready, then due reviews, then new items up to the daily allowance, then learning steps due within twenty minutes. Items the teacher records at the end of a lesson enter as reviews (being taught and checked counts as the first review). Words collected from sentence blocks, and hand-added or imported items, start as "new"; only the last two count against the daily allowance. The schedule belongs to the item; the route used to test it (read, produce, listen, or plain recall) is chosen per presentation, weighted toward the route last rated lowest, in the same way Flashcards chooses a cue.

Review comes in three sittings that are never mixed, because each asks something different:

| Sitting | Holds | The learner | It shows |
|---|---|---|---|
| **Words** | single words | recalls the word, its meaning, or hears it; rates Again/Hard/Good/Easy | the word is remembered |
| **Sentences** | lesson sentences, and the example sentence of any word already met | fills in the one missing word (choices or typing); the app marks it | the word can be used in context |
| **Concepts** | patterns, concepts, facts and skills that lessons record | answers a question that uses the idea (choices, or a typed number or word); the app marks it | the idea can be applied |

In Sentences and Concepts a right answer counts as Good and a wrong or shown one as Again; "That was a guess" (Hard) and "I knew it: a slip" (Good) let the learner correct the mark. A lesson sentence is one item with its own schedule and no longer appears among the words. A word's example sentence runs on a second schedule on the same item (`item.context`), so rating the word never moves its sentence and the other way round; it joins the Sentences sitting once the word has been met.

**Concept questions.** A concept's questions (`item.variants`, three to five per concept, `choice` or `typed`) are written by the planning model in the background: when a lesson that recorded items completes, and when a Concepts sitting opens and some concept has none (`src/variants.cjs`, worker `write-variants-v1`, eight concepts per call). Review itself uses no model. Questions the app could not mark for certain (a key outside the options, repeated options, no accepted answer) are dropped; a concept left with none is shown as the old plain card. A typed number matches the key written another way (`1/4`, `0,25`, `25%`; within 0.5%); formulas are asked as choices, since Courses has no formula checker. Each review asks a different question from the last one, and "Write new ones" on a card replaces a concept's set. A failed run is retried after an hour.

Every entry point names its half: the course rail has a Vocabulary line and a Concepts line, each with its own count, Review button and list page; a lesson row and a unit have separate Words and Concepts practice; with several courses the header has Vocabulary and Concepts buttons that review that half across all of them. In the backend this is `kinds: 'vocab' | 'concepts'` on the review scope (`next-card`, `rate-card`, `practice-cards`, `unit-practice`, `words`); without it the scope covers both, which only the lesson warm-up uses.

Every card has **Ask a question** under it, for a word or sentence that does not make sense. The question goes to the planning model in one direct call (`ask-item`, `ctx.inference.complete`, purpose `user`) together with the card: word or sentence, transliteration, meaning, form, example and the lesson it came from. The answer is shown under the card and follow-ups carry the earlier exchange. Asking does not rate the card or move the schedule, and nothing is stored.

Lesson warm-ups and the trainer share one schedule. Warm-up and quiz results use day-granular settings (no minute-scale learning steps); the trainer uses the configured learning and relearning steps.

Typed answers (trainer and quiz) are compared without case, punctuation, Latin diacritics or Arabic/Hebrew pointing. That is deliberately lenient about transliteration marks; the learner can overrule the matcher in a quiz and always chooses the rating in the trainer.

The item browser's **Import vocabulary…** dialog takes pasted lines or an Anki deck package (`.apkg`). For a package the learner picks the deck and note type, then says which field holds the word, the meaning and (optionally) the transliteration, example and example meaning; each note becomes one vocabulary item, and words already in the list are skipped. `plugins/courses/src/anki.cjs` reads the package (a ZIP holding a SQLite collection, opened with `node:sqlite`) in the plugin backend. Limits: the file may be at most 20 MB; audio and images are not imported; Anki's scheduling history is not carried over, so every imported item starts as new; card templates are ignored, so a note with several cards is still one item; formatting is reduced to plain text and cloze deletions to their answers; at most 5,000 notes are imported at a time.

## The reader: words coloured by how well you know them

Reading practice (the Read tile of a unit, the Reading button of a course, and now the Read button of a vocabulary list) follows the LingQ and Sluka idea: read a lot, look up only what blocks you, and let the next text be the review.

- **Colours.** Every word of a text is new (blue: not in your list and not met in a finished text), learning (strong yellow: in your review list, new or being learned), familiar (pale yellow: in review, not yet stable) or known (plain). Arabic and Hebrew words with an attached particle or article are matched to the word underneath. "Hide colours" turns the marking off.
- **Tap a word.** A panel opens under the line. A word from your list shows its meaning, pronunciation and form. Any other word offers: **Look up** (one call to the planning model for the meaning in this text, a transliteration and the dictionary form), **Keep for review** (adds it to the review list with the line as its example, which also makes it a cloze card) and **I know this** (stops marking it as new in every text of the course; no card is made, and it can be undone).
- **Look up all new words.** One model call glosses up to 60 new words of the text; the meanings are stored with the text and appear when a word is tapped or hovered.
- **Listen to all.** With a voice configured, the whole text is played line by line, for hearing the same short text many times. Each complete play is counted ("heard 7 times").
- **Counters.** The reading page shows texts read, minutes of reading, words read (the words of every finished text), words held and minutes listened.

Marking a text as read still makes all its words count as met, as before. Words ticked off as known live in `wordMarks` in the plugin state; glosses live in the reading's own file.

## Cloze: sentences with one word missing

Whole sentences are practised with one word missing; single words keep the card review above.

- **The card.** The sentence is shown with one word blanked, its reading with the same gap, and the translation. The learner picks from up to four choices (keys 1–4) or types the word ("Type it instead" switches, and the choice is remembered). Hint shows what the missing word means; Listen plays the whole sentence. After answering, the gap is filled and coloured, the full sentence is shown and played, and the usual Again/Hard/Good/Easy buttons appear with Good or Again suggested from the answer.
- **Which word is blanked.** For a lesson sentence, any of its numbered blocks: words that are new or still being learned in the course's word list are favoured, and the block used last time is avoided. For a single word with an example sentence, the word is cut out of its example.
- **Choices.** Other words of the same course and language, closest in length first. With no other words, the sentence's own other words are used; with none at all, the card is typed.
- **Where.** Only in the **Sentences** sitting (course header, course rail, the all-courses header) and the unit's Sentences practice tile.
- **Schedule.** A sentence item has its own schedule; a word's example uses `item.context`, apart from the word's own (`src/cloze.cjs`, `src/trainer.cjs` `scheduleOf`).

## Words: collected from lessons, practised with feedback

`plugins/courses/src/words.cjs` reads a lesson's session record (assistant prose and tool arguments alike), finds the `sentence` fences and adds one `vocab` item per block that is not already in the course (compared without pointing, case or punctuation). Collected items carry `source: 'lesson'`. Collection runs when the lesson completes, and whenever the lesson's, unit's or course's **Words** page is opened, so it also works part-way through a lesson and on lessons taught before this existed. If the teacher lists the same word in `course_lesson_complete`, its fuller entry replaces the collected one.

- **Where the learner meets them.** A lesson's closing message ends with a `words` fence (the tool result asks for it): a card listing the lesson's words with **Practise now**. The lesson's top bar has **Words**; the course map shows **Words** and **Practise** on a lesson and **Words** in the rail under a bar of the four stages.
- **Practice.** *Practise now* is the review trainer limited to that lesson, unit or course; ratings move the schedule. Collected words start as *New* and are not held back by the daily limit on new items, because they have been taught. *Go through all once* shows everything without touching the schedule.
- **Feedback.** After each rating the trainer says when the card comes back and whether it changed stage; a sitting ends with a count of cards, answers, items marked Again, stage moves and when things return. The Words page shows per item a stage (*New*, *Learning*, *Familiar*, *Known* = stable for three weeks or more), a five-step memory strength (FSRS retrievability now), when it is due and how often it was forgotten, with a seven-day forecast above the list.
- **Back into teaching.** Due items are still asked in the next lesson's warm-up. In addition the lesson brief lists up to eight words whose ratings show they are slipping (last rated Again or Hard, or lapsed) and tells the teacher to reuse them in that lesson's sentences rather than quiz them.

Limits: a block's meaning is the teacher's gloss for that sentence, so two forms can share a gloss (the instructions ask for glosses that stand alone); a session whose record was deleted cannot be read; at most 60 words are collected per lesson.

### Which form a word is

Several words can share one meaning in the learner's language ("you", "did you cook", "your"), differing by person, gender or number. A card that shows only the meaning then has more than one right answer. Each vocabulary item can carry `fields.form`, a short label such as "you, fem. sing.":

- The teacher writes it on a `forms:` line of the `sentence` fence (`forms: 2 = you, masc. sing.; 4 = plural`), and in `fields.form` of its own items. The sentence shows the label under the meaning block.
- A produce card shows the label with the meaning before the learner answers. Read and listen cards show it with the answer.
- If two words share a meaning and no label tells them apart, the produce card names the one that is not asked for.
- A typed answer that is another word with the same meaning is reported as "right meaning, other form", and Hard is suggested instead of Again.
- Words without a label get one automatically: opening a vocabulary review or the Words page starts one call to the planning model (`tag-words-v1`) that labels up to 120 words and marks each as checked, and carries on with the next batch. The trainer says so while it runs and picks the label up for the card on screen. A failed run is not retried on its own; the Words page shows the error and an **Add grammar tags** button. The label can also be edited by hand under Edit items.
- The labels follow Mango Languages' Levantine Arabic cards, which tag a card "Speaker: male", "Speaking to: group" or "About a female": plain phrases ("said by a woman", "speaking to a man", "about a group"), with "masc." / "fem." / "plural" kept for the grammar of things. Several labels are separated by commas and shown as separate chips.
- Whole sentences are reviewed too. Every `sentence` fence with two or more blocks, build prompts included, becomes an item (`item.sentence` holds its lines; up to 30 per lesson). Its card shows the meaning with the sentence's `tags` and asks for the sentence, or shows the sentence and asks for the meaning; the answer is drawn as the coloured blocks. Lessons collected before this are read again once (`lesson.words.v`).
- Unpointed scripts write some forms alike (inta / inti). Two entries with the same spelling are separate words when their readings differ and their pointing, meaning or form differs too.

## Speech

Settings → Courses → Speech selects a provider: Azure Speech, OpenAI, ElevenLabs, or the computer's built-in voices. Provider audio is requested by the plugin backend with the learner's own key, cached under `core-plugin-data/courses/tts-cache/` keyed by provider, voice, rate and text, and played in the window. Keys live in `core-plugin-data/courses/secrets.json` (owner-only), never in the main snapshot and never sent to the window.

- Azure voices are chosen per language tag: the learner's own `language=voice` pairs first, then a built-in table of standard voices (including `ar-SY`, `ar-MA`, `fa-IR`, `he-IL`). **List voices for this language** asks Azure for its current list, so nothing depends on the table being up to date.
- A course's `targetLanguage` (set at intake) is the default tag for its vocabulary and for `say` fences. The teacher is told about `say` fences only when a voice can speak that language.
- Synthetic voices read the written form in a standard accent. For a dialect (Damascene, Darija) they can sound more formal than the taught form, and there is no voice for Juhuri. The teaching instructions say so; recorded native audio is not supported yet.
- Provider calls are covered by tests against a stand-in HTTP layer only. They have not been exercised against the real services in this checkout.

## Data

Under `core-plugin-data/courses/` (plus the speech cache and key file described above), each file replaced atomically:

- `courses.json`: settings, session bindings, the order of the courses, the reading and video lists, and review items that belong to no course.
- `course-data/<course id>.json`: one course — its outline (lesson records with their frozen briefs and outcomes, quizzes and attempts), its review items with FSRS state, and its review log for the last 90 days.
- `course-data/<course id>.history.jsonl`: that course's review log older than 90 days, one entry per line. Entries move here when the plugin starts; nothing reads them back, and deleting the course deletes the file.

In memory the plugin still works on one state object (`store.cjs`). A change that names its course (`change(update, courseId)`: rating a card, a lesson's review log, reader progress) copies and rewrites only that course's file; any other change compares every course and rewrites those that differ, with `courses.json` written last. Test runs refuse a change that names one course and touches another. A single-file snapshot from before this layout is split on first start and kept as `courses.v1.backup.json`. The plugin never writes native sessions or the graph; deleting a course leaves its sessions in the sidebar, and a session deleted from the sidebar is detected and shown as missing.

## Background work and cost

Lesson planning and quiz writing are `ctx.workers` tasks on the strong slot by default (Settings → Courses). With **Plan ahead automatically** on (the default), saving an outline plans the first unit, and finishing a unit's last lesson writes its quiz and plans the next unit; these run as `purpose: "background"`. Turn it off to start each yourself. A job interrupted by a restart is reported as failed with a retry button; nothing is replayed automatically.

## Limits

- The staged opening message is same-window: start a lesson and open it in the window you clicked in.
- Lesson completion depends on the teacher calling `course_lesson_complete`. If a session ends without it, use **Mark as done** or **Repeat lesson** on the Courses page.
- A unit can be planned again only before its first lesson starts.
- The fixed quiz does not use a model to grade open answers; they are self-marked against the model answer. Use the examiner session for model-judged practice.
- Imported vocabulary needs a term and a meaning per entry.
- Paged lessons (Settings → Appearance) are a separate host change; see [architecture](architecture.md).

## What I know, on the knowledge graph

The graph records what lessons explained, not what you know. Courses adds a **learner layer** over it that you switch on in the graph's settings (the gear, **Learner layers**). All three switches are off by default, and with all off the graph is the base app's.

| Switch | Shows |
|---|---|
| What I know | Lit dots: lessons that ended with every target secure, and what they taught. Dimmer ringed dots: units marked as known at course setup. |
| What I don't know yet | Hollow dots: every unit and planned lesson not yet done; the bright ring is the next one. Amber: taught, but a target was not secure. |
| What I don't know I don't know | Faint dashed dots: topics outside every course. A **Look beyond my courses** button appears; it asks your planning model once for 4–6 adjoining topics per course. |

- Every course with an outline appears, including ones with no lessons done. A course's dots share its region.
- A dot's card says where you stand and links to Courses. Propositions the graph already holds are tinted by the lesson that taught them: per lesson, not per statement.
- **How the dots join the web.** A lesson that has been taught is tied to the statements where its reasoning starts (up to six), so it sits among what it taught. A unit points to its lessons. Units point to each other by what they build on.
- **Connect my courses** (shown with "What I don't know yet") asks your planning model once which units each unit directly builds on, within and across courses: a shared script or roots between languages, the mathematics behind an engineering unit. Until you run it, each unit simply follows the one before it, which draws a line. Run it again after changing an outline; new units fall back to "follows the one before" until you do.
- These arrows are course structure, not reasoning chains. They are not in the chain table and do not affect depth.
- Dots are placed by the graph's own layout engine, with taught statements held exactly where they are. You can drag them; a later graph settle may put them back.
- Host: `ctx.learning.setGraphLayer(id, layer)`, `GET /api/graph/layers`, `src/core/graph-layer.ts`. The layer is stored beside the render settings, never in the graph ledgers.

## One knowledge-graph region per course

The knowledge graph draws a region per session that produced propositions, labelled with the session title. A course is many sessions (the one it grew from, its setup, every lesson, examiner sessions), so each lesson showed up as its own overlapping region titled "1.2.1 …".

- Host: a session record can carry `region: { id, label }`. Sessions with the same region id cluster as one region under that label, in the snapshot and in the layout settle (`src/core/session-clusters.ts`, `sessionGrouping`). `ctx.learning.setSessionRegion(chatId, region | null)` sets it.
- Courses: after any change and at start-up it gives every session bound to a course, and the session the course was converted from, the region `course:<id>` labelled with the course title, and clears regions of sessions whose course is gone.
- Positions already saved are not recomputed at once; dots drift together as the graph next settles.
