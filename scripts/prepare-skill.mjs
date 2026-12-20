// The repository has one copy of the runtime. Only ship the files named here.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PKG_ROOT as root } from "../src/util.mjs";

const skill = path.join(root, "skill", "pagehand");
const runtimeFiles = {
  ".": ["package.json", "package-lock.json"],
  bin: ["monitor.mjs", "ph.mjs"],
  src: [
    "activity", "args", "browser", "client", "daemon", "diag", "engine-edge",
    "engine-electron", "experience", "files", "guard", "jobs", "kb-page",
    "knowledge", "observe", "outcome", "proc", "progress", "replay", "run",
    "selector", "session", "sites", "snapshot", "tab-window", "util", "verify",
    "workbench"
  ].map(name => name + ".mjs"),
  host: [
    "demo-preload.cjs", "main.mjs", "monitor.css", "monitor.js", "shell-preload.cjs",
    "shell.css", "shell.html", "shell.js", "workbench.css", "workbench.js"
  ],
  tests: [
    "accept.test.mjs", "assist.test.mjs", "demo.html", "e2e.test.mjs", "fixture.html",
    "frame.test.mjs", "logic.test.mjs", "monitor.html", "shell-host.mjs", "shell.test.mjs",
    "smoke-server.mjs", "snapshot-browser.test.mjs", "snapshot-host.cjs", "snapshot.test.mjs",
    "team.html", "team.test.mjs", "ux.test.mjs"
  ],
  scripts: ["bench.mjs"]
};
const metadata = [
  "SKILL.md", "ph.cmd", "verify.cmd", "verify.example.json", "ACCEPTANCE.md",
  "demo.cmd", "monitor.cmd", "team.cmd", "member.cmd", "team-list.csv",
  "team-sample.json", "TEAM.md", "params.example.json", "README.txt"
];

function directory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Unexpected link: " + dir);
  return dir;
}

function copy(from, to, crlf = false) {
  if (!fs.lstatSync(from).isFile()) throw new Error("Expected regular file: " + from);
  const existing = fs.lstatSync(to, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) {
    throw new Error("Refusing to overwrite link or directory: " + to);
  }
  if (crlf) fs.writeFileSync(to, fs.readFileSync(from, "utf8").replace(/\r?\n/g, "\r\n"));
  else fs.copyFileSync(from, to);
}

// No dependency installation, browser launch or profile access.
export function prepareSkill(destination = skill, { crlf = false } = {}) {
  directory(path.join(root, "skill"));
  directory(skill);
  directory(destination);
  const scripts = directory(path.join(destination, "scripts"));
  for (const [dir, names] of Object.entries(runtimeFiles)) {
    const source = path.join(root, dir);
    if (!fs.lstatSync(source).isDirectory()) throw new Error("Unexpected link: " + source);
    const output = directory(path.join(scripts, dir));
    for (const name of names) copy(path.join(source, name), path.join(output, name));
  }
  if (destination !== skill) {
    copy(path.join(root, "LICENSE"), path.join(destination, "LICENSE"));
    for (const name of metadata) copy(path.join(skill, name), path.join(destination, name), crlf);
  }
  return scripts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log("Prepared PageHand CLI at " + prepareSkill());
}
