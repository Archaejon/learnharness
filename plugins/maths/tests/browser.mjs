// Headless-Chrome check of the built plugin: answer box, answered card, plot block.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL("../", import.meta.url)), built = path.join(root, "dist");
const katexDir = path.resolve(root, "../../node_modules/katex/dist");
const chrome = process.env.CHROME_PATH ?? ["/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(f => fs.existsSync(f));
if (!chrome) throw new Error("Set CHROME_PATH to a local Chrome/Chromium executable.");
const shots = process.env.SHOTS;
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/katex/katex.min.css">
<style>body{background:#171717;color:#d8dee9;font:16px system-ui;margin:24px;max-width:760px}section{margin-bottom:24px}</style>
<section id="editor"></section><section id="answered"></section><section id="plot"></section>
<script type="module">
import katex from '/katex/katex.mjs';
import { activate } from '/main.js';
const host = window.host = { changes: [], blocks: new Map() };
const md = (el, props) => { const draw = p => { el.innerHTML = ''; const m = p.text.match(/^\\$\\$([\\s\\S]*)\\$\\$$/); if (m) katex.render(m[1], el, { displayMode: true, throwOnError: true }); else el.textContent = p.text; }; draw(props); return { update: draw, dispose() { el.innerHTML = ''; } }; };
activate({
  ui: { mountMarkdown: md, mountBadge(el, props) { el.textContent = props.text; return { update(p) { el.textContent = p.text; }, dispose() { el.textContent = ''; } }; } },
  registerQuestionRenderer(r) { host.question = r; return () => {}; },
  registerProblemRenderer(r) { host.problem = r; return () => {}; },
  registerCodeBlock(r) { host.blocks.set(r.language, r); return () => {}; },
});
window.ready = true;
</script>`;
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (pathname === "/") { res.setHeader("content-type", "text/html"); res.end(html); return; }
  const file = pathname.startsWith("/katex/") ? path.resolve(katexDir, "." + pathname.slice(6)) : path.resolve(built, "." + pathname);
  if (!fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
  res.setHeader("content-type", file.endsWith(".css") ? "text/css" : /\.m?js$/.test(file) ? "text/javascript" : "application/octet-stream");
  res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.setViewport({ width: 860, height: 1300 });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction("window.ready === true");

  // Answer box: typing gives a rendered preview and a ready answer; broken input is held back.
  await page.evaluate(() => {
    const h = window.host;
    h.editor = h.question.mountAnswerEditor(document.getElementById("editor"), { input: { question: "Differentiate", payload: { kind: "expression", answer: "2x", hint: "Simplify fully." } }, answer: { status: "empty" }, active: true, signal: new AbortController().signal, onChange: s => h.changes.push(s) });
  });
  assert.equal(await page.$eval(".lh-maths-note", n => n.textContent), "Simplify fully.");
  await page.type(".lh-maths-input", "(x+1)/(2x");
  await page.waitForFunction(() => document.querySelector(".lh-maths-note")?.dataset.state === "error");
  assert.equal(await page.evaluate(() => window.host.changes.at(-1).status), "unready");
  await page.type(".lh-maths-input", ")");
  await page.waitForFunction(() => document.querySelector(".lh-maths-preview .katex .mfrac") && window.host.changes.at(-1).status === "ready");
  assert.deepEqual(await page.evaluate(() => window.host.changes.at(-1)), { status: "ready", value: "(x+1)/(2x)" });
  // A key wraps the selection.
  await page.evaluate(() => { const i = document.querySelector(".lh-maths-input"); i.focus(); i.setSelectionRange(0, i.value.length); [...document.querySelectorAll(".lh-maths-key")].find(b => b.textContent === "√").click(); });
  await page.waitForFunction(() => document.querySelector(".lh-maths-preview .katex .sqrt") && window.host.changes.at(-1).value === "sqrt((x+1)/(2x))");
  await page.evaluate(() => window.host.editor.update({ answer: window.host.changes.at(-1), active: false }));
  assert.equal(await page.$eval(".lh-maths-input", i => i.disabled), true);
  assert.equal(await page.$eval(".lh-maths-keys", k => k.hidden), true);

  // Answered card: typed text, rendered maths, verdict and worked solution.
  await page.evaluate(() => { const h = window.host; h.question.mountAnswered(document.getElementById("answered"), { input: { question: "Differentiate x^2", payload: { kind: "expression", answer: "2x", modelSolution: "Power rule." } }, answer: "x + x", grading: { result: { status: "correct" } }, signal: new AbortController().signal }); });
  await page.waitForFunction(() => document.querySelector("#answered .katex"));
  const answered = await page.$eval("#answered", n => n.textContent);
  assert.match(answered, /Differentiate x\^2/); assert.match(answered, /Matches/); assert.match(answered, /Worked solution/);

  // Plot: curves, legend, sliders that redraw, hover readout.
  await page.evaluate(async () => { const h = window.host; h.unplot = await h.blocks.get("plot").mount(document.getElementById("plot"), { language: "plot", meta: "", incomplete: false, signal: new AbortController().signal, source: "title: Damped oscillation\nf(x) = A*exp(-k*x)*sin(w*x)\ng(x) = A*exp(-k*x)\nA = 1 [0, 3]\nk = 0.3 [0, 2]\nw = 5 [1, 20]\nx: 0..10" }); });
  const first = await page.$eval("#plot", n => ({ lines: n.querySelectorAll(".lh-plot-line").length, sliders: n.querySelectorAll("input[type=range]").length, keys: [...n.querySelectorAll(".lh-plot-key")].map(k => k.textContent), d: n.querySelector(".lh-plot-line").getAttribute("d"), problems: n.querySelectorAll(".lh-plot-problem").length }));
  assert.deepEqual([first.lines, first.sliders, first.problems], [2, 3, 0]);
  assert.deepEqual(first.keys, ["f(x) = A*exp(-k*x)*sin(w*x)", "g(x) = A*exp(-k*x)"]);
  if (shots) await page.screenshot({ path: path.join(shots, "maths-1.png") });
  const moved = await page.evaluate(() => { const i = document.querySelectorAll("#plot input[type=range]")[2]; i.value = "12"; i.dispatchEvent(new Event("input", { bubbles: true })); return { d: document.querySelector("#plot .lh-plot-line").getAttribute("d"), out: document.querySelectorAll("#plot output")[2].textContent }; });
  assert.notEqual(moved.d, first.d); assert.equal(moved.out, "12");
  const box = await (await page.$("#plot .lh-plot-canvas")).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  assert.match(await page.$eval("#plot .lh-plot-readout", n => n.textContent), /^x = [\d.]+ {3}f = -?[\d.e-]+ {3}g = [\d.e-]+$/);
  // A half-streamed block shows its source, not a broken graph.
  const raw = await page.evaluate(async () => { const el = document.createElement("div"); document.body.append(el); await window.host.blocks.get("plot").mount(el, { language: "plot", meta: "", incomplete: true, signal: new AbortController().signal, source: "y = sin(" }); return el.querySelector("pre")?.textContent; });
  assert.equal(raw, "y = sin(");
  if (shots) await page.screenshot({ path: path.join(shots, "maths-2.png") });
  assert.deepEqual(errors, []);
  console.log("Browser checks passed.");
} finally { await browser.close(); server.close(); }
