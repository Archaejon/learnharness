# Courses

Structured courses for LearnHarness: **Course → Module → Unit → Lesson**, planned
from a one-time assessment, with spaced review woven into each lesson's warm-up and a
quiz at the end of each unit. See [`../../docs/courses.md`](../../docs/courses.md) for
the design and how it uses the host.

Build with `npm run build` (writes `dist/`); test with `npm test`. Source route:

- [`src/backend.cjs`](src/backend.cjs): store, session instructions/tools, workers, operations.
- [`src/domain.cjs`](src/domain.cjs): pure course logic (outline, briefs, reviews, quiz grading).
- [`src/prompts.cjs`](src/prompts.cjs): every instruction given to a model, and tool schemas.
- [`src/main.js`](src/main.js), [`src/quiz.js`](src/quiz.js), [`src/ui.js`](src/ui.js): screens.
- [`src/scheduler.cjs`](src/scheduler.cjs): the FSRS-6 port shared with Flashcards (MIT; see `FSRS-LICENSE.txt`).

AGPL-3.0-only, matching LearnHarness.
