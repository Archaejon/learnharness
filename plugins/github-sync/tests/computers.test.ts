/** Moving between two real computers: keys stay home, a machine with no git
 *  identity can commit, and layout differences never ask the learner. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { createGitSync } from "../src/git-sync.ts";
import { activate, automatic, CHECK_EVERY_MS } from "../src/backend.ts";
import { createLocalState } from "../src/local-state.ts";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "github-sync-two-"));
fs.writeFileSync(path.join(base, "gitconfig"), "[user]\n\tuseConfigOnly = true\n");
for (const key of Object.keys(process.env)) if (/^GIT_(AUTHOR|COMMITTER)_|^EMAIL$/.test(key)) delete process.env[key];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });
after(() => fs.rmSync(base, { recursive: true, force: true }));

let root: string, remote: string, n = 0;
beforeEach(() => { root = path.join(base, `c${++n}`); remote = path.join(root, "remote.git"); fs.mkdirSync(root); git(root, "init", "-q", "--bare", "-b", "main", remote); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const write = (dir: string, file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");
const onGitHub = () => git(root, "--git-dir", remote, "ls-tree", "-r", "--name-only", "main").split("\n");
const COURSES = "core-plugin-data/courses";
function computer(name: string) {
	const directory = path.join(root, name), dataDirectory = path.join(directory, "core-plugin-data", "github-sync");
	fs.mkdirSync(dataDirectory, { recursive: true });
	const state = createLocalState(dataDirectory);
	return { directory, dataDirectory, state, sync: createGitSync({ directory, host: name, ignore: ["core-plugin-data/github-sync/local.json"] }) };
}
async function pair(files: Record<string, string>) {
	const a = computer("a"), b = computer("b");
	for (const [file, text] of Object.entries(files)) write(a.directory, file, text);
	await a.sync.initialize(remote);
	await b.sync.initializeFromRemote(remote, "use-remote", "main");
	return { a, b };
}

test("saved keys and the audio cache never reach GitHub; courses and reviews do", async () => {
	const { a, b } = await pair({
		[`${COURSES}/secrets.json`]: '{"azure":"k"}', [`${COURSES}/video-secrets.json`]: '{"youtube":"k"}', [`${COURSES}/tts-cache/x.mp3`]: "mp3",
		[`${COURSES}/courses.json`]: "{}", [`${COURSES}/course-data/c1.json`]: "{}", "auth.json": "{}",
	});
	a.state.update({ autoSync: true });
	await a.sync.sync();
	const files = onGitHub();
	assert.deepEqual(files.filter(f => /secret|auth|tts-cache|local\.json/.test(f)), []);
	assert.ok(files.includes(`${COURSES}/course-data/c1.json`));
	assert.equal(read(b.directory, `${COURSES}/courses.json`), "{}");
});

test("a key already saved on the second computer survives setup and syncing", async () => {
	const a = computer("a"), b = computer("b");
	write(a.directory, "settings.json", "{}"); await a.sync.initialize(remote);
	write(b.directory, `${COURSES}/secrets.json`, "mine");
	await b.sync.initializeFromRemote(remote, "use-remote", "main"); await b.sync.sync();
	assert.equal(read(b.directory, `${COURSES}/secrets.json`), "mine");
	assert.ok(!onGitHub().some(f => f.includes("secrets")));
});

test("a computer without a git name or email can still save", async () => {
	const { b } = await pair({ "settings.json": "{}" });
	write(b.directory, "chats/new.json", "b");
	assert.equal((await b.sync.sync()).status, "done");
	assert.match(git(b.directory, "log", "-1", "--format=%an <%ae>"), /^LearnHarness </);
});

test("different layouts merge to GitHub's copy; different lessons still ask", async () => {
	const { a, b } = await pair({ "graph/positions.json": "{0}", "graph/layers/courses.json": "0", "chats/one.json": "0" });
	write(a.directory, "graph/positions.json", "{a}"); write(a.directory, "graph/layers/courses.json", "a"); await a.sync.sync();
	write(b.directory, "graph/positions.json", "{b}"); write(b.directory, "graph/layers/courses.json", "b"); write(b.directory, "chats/two.json", "b");
	assert.equal((await b.sync.sync()).status, "done");
	assert.equal(read(b.directory, "graph/positions.json"), "{a}");
	assert.equal(read(b.directory, "chats/two.json"), "b");
	write(b.directory, "chats/one.json", "b"); await b.sync.sync();
	write(a.directory, "chats/one.json", "a");
	assert.equal((await a.sync.sync()).status, "conflict");
	assert.equal(read(a.directory, "chats/one.json"), "a");
});

test("a file too large for GitHub stays here and does not block the rest", async () => {
	const { a } = await pair({ "settings.json": "{}" });
	fs.writeFileSync(path.join(a.directory, "huge [1].bin"), ""); fs.truncateSync(path.join(a.directory, "huge [1].bin"), 96 * 1024 * 1024);
	write(a.directory, "chats/new.json", "a");
	await a.sync.sync(); await a.sync.sync();
	assert.ok(onGitHub().includes("chats/new.json")); assert.ok(!onGitHub().some(f => f.includes("huge")));
	assert.equal(git(a.directory, "status", "--porcelain"), "");
});

test("a quit that meets the running app's own commit waits and tries again", async () => {
	const { a } = await pair({ "settings.json": "{}" });
	write(a.directory, "chats/late.json", "late");
	const lock = path.join(a.directory, ".git", "index.lock"); fs.writeFileSync(lock, "");
	setTimeout(() => fs.rmSync(lock), 500);
	await automatic({ dataDirectory: a.dataDirectory, learningDirectory: a.directory, signal: AbortSignal.timeout(10_000) } as never, "sync");
	assert.equal(a.state.read().lastAuto?.status, "done"); assert.ok(onGitHub().includes("chats/late.json"));
});

test("while the app is open, reviews are saved and newer data is announced without a hold", async () => {
	const { a, b } = await pair({ "settings.json": "{}" });
	mock.timers.enable({ apis: ["setInterval"] });
	const stop = new AbortController(); let holds = 0;
	try {
		activate({ signal: stop.signal, dataDirectory: a.dataDirectory, learning: { directory: a.directory }, events: { emit() {} }, handle() {},
			host: { acquireHold() { holds++; return null; }, onIdle() { return () => {}; }, requestRestart: async () => ({ restarted: false }) } } as unknown as PluginBackendContext);
		const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise(r => setTimeout(r, 25)); assert.ok(done()); };
		write(a.directory, `${COURSES}/course-data/c1.json`, "reviewed");
		mock.timers.tick(CHECK_EVERY_MS);
		await until(() => a.state.read().lastAuto?.status === "pushed");
		assert.ok(onGitHub().includes(`${COURSES}/course-data/c1.json`));
		write(b.directory, "chats/b.json", "b"); await b.sync.sync();
		mock.timers.tick(CHECK_EVERY_MS);
		await until(() => a.state.read().newer === true);
		assert.equal(fs.existsSync(path.join(a.directory, "chats/b.json")), false, "never changes data under a running app");
		assert.equal(holds, 0);
		await a.sync.sync();
	} finally { stop.abort(); mock.timers.reset(); }
});
