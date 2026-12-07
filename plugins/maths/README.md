# Maths

Core plugin for LearnHarness.

- **Checked maths answers.** `maths_question` (lessons, assessments) and `maths_problem` (practice) ask for a typed answer with a live rendered preview. Answers are compared as a number (with tolerance, units, complex numbers, vectors, matrices), an expression (any equivalent form; optionally up to a constant), an equation (any rearrangement by a constant multiple) or a list of values.
- **Calculator for the agents.** `maths_calculate`: evaluate, simplify, expand, differentiate, numeric integrals and roots, compare, tabulate.
- **Plots.** A fenced `plot` block draws functions with parameter sliders.

Expression equivalence is tested numerically at fixed sample points; it is very reliable but not a proof. The check does not judge method or whether a form is simplified. Maths is evaluated by mathjs (Apache-2.0) with its code-loading and definition functions disabled.
