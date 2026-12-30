// Runs every program through the reference interpreter and one real toolchain, and compares the output.
//   node tests/conformance.js rust|cs|wasm|blood [--fuzz COUNT] [--only TEXT]
"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), {spawnSync} = require("node:child_process");
const T = require("../compiler"), {generate} = require("./fuzz");
const [target, ...rest] = process.argv.slice(2), option = n => rest.includes(n) ? rest[rest.indexOf(n) + 1] : null;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "tetnus-")), cases = [];
const sh = (cmd, args, more) => spawnSync(cmd, args, {encoding: "utf8", maxBuffer: 1 << 28, ...more});

function add(name, text, input = "") {
  let out = "", trapped = false;
  const program = T.compile(text);
  try {
    T.run(program, {fuel: 2e7, input: () => input, write: s => { out += s; }});
  } catch (e) {
    if (!e.trap) throw e;
    trapped = true;
  }
  let source;
  try {
    source = T.emit(program, target === "wasm" ? "rust" : target);
  } catch (e) {
    if (target === "blood" && /Blood backend can't/.test(e.message)) return console.log("skip  " + name + " (not supported by this backend)");
    throw e;
  }
  cases.push({name, text, source, out, trapped, input});
}
const only = option("--only");
for (const dir of ["programs", "traps", "../examples"]) for (const f of fs.readdirSync(path.join(__dirname, dir)).filter(f => f.endsWith(".tet"))) {
  if (only && !f.includes(only)) continue;
  if (["lockjaw.tet", "deadlock.tet", "syringe.tet"].includes(f)) continue;
  add(dir.replace("../", "") + "/" + f, fs.readFileSync(path.join(__dirname, dir, f), "utf8"), "the rusty nail the\nthe blood 12\n");
}
let made = 0;
for (let seed = 1; made < Number(option("--fuzz") || 0); seed++) {
  try {
    add("fuzz " + seed, generate(seed));
    made++;
  } catch (e) {
    // The generator sometimes writes constant overflow, which the compiler rightly refuses.
    if (e.plain !== "Integer overflow") throw e;
  }
}

// Each target: prepare everything at once where that's faster, then say how to run one case.
const targets = {
  rust() {
    cases.forEach((c, i) => {
      const at = path.join(work, "p" + i);
      fs.writeFileSync(at + ".rs", c.source);
      const r = sh("rustc", ["--edition", "2024", "-C", "overflow-checks=on", "-C", "debuginfo=0", "-o", at, at + ".rs"]);
      if (r.status) c.broken = r.stderr;
    });
    return i => [path.join(work, "p" + i), []];
  },
  wasm() {
    cases.forEach((c, i) => {
      const at = path.join(work, "p" + i);
      fs.writeFileSync(at + ".rs", c.source);
      const r = sh("rustc", ["--edition", "2024", "--target", "wasm32-wasip1", "-C", "overflow-checks=on", "-C", "opt-level=1", "-o", at + ".wasm", at + ".rs"]);
      if (r.status) c.broken = r.stderr;
    });
    fs.writeFileSync(path.join(work, "wasi.mjs"), `import {WASI} from "node:wasi"; import fs from "node:fs";
const wasi = new WASI({version: "preview1", args: ["p"], returnOnExit: true});
const {instance} = await WebAssembly.instantiate(fs.readFileSync(process.argv[2]), wasi.getImportObject());
process.exitCode = wasi.start(instance);`);
    return i => ["node", ["--no-warnings", path.join(work, "wasi.mjs"), path.join(work, "p" + i + ".wasm")]];
  },
  cs() {
    // One project, one namespace per case.
    const bodies = cases.map((c, i) => "namespace P" + i + "\n{\n" + c.source.split("using System.Threading.Tasks;\n")[1].replace("static void Main(string[]", "public static void Main(string[]") + "}\n");
    fs.writeFileSync(path.join(work, "All.cs"), "#nullable disable\nusing System;\nusing System.Collections.Generic;\nusing System.Linq;\nusing System.Threading.Tasks;\n" + bodies.join("\n") +
      "\nstatic class Start { static void Main(string[] a) { switch (int.Parse(a[0])) { " + cases.map((_, i) => "case " + i + ": P" + i + ".Program.Main(new string[0]); break; ").join("") + "} } }\n");
    fs.writeFileSync(path.join(work, "all.csproj"), "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework><RollForward>Major</RollForward><StartupObject>Start</StartupObject><NoWarn>CS0162;CS0219;CS0168;CS8981;CS1717;CS1718;CS0649;CS0659</NoWarn></PropertyGroup></Project>");
    const r = sh("dotnet", ["build", "-c", "Release", "-o", "out", "--nologo", "-v", "q"], {cwd: work});
    if (r.status) {
      const source = fs.readFileSync(path.join(work, "All.cs"), "utf8").split("\n");
      console.log([...new Set(r.stdout.split("\n").filter(l => /error/.test(l)))].slice(0, 20).map(l => l.replace(work, "") + "\n    " + (source[(/\((\d+),/.exec(l) || [])[1] - 1] || "")).join("\n") + r.stderr);
      process.exit(1);
    }
    return i => ["dotnet", [path.join(work, "out", "all.dll"), String(i)]];
  },
  blood() {
    // One package, one file and namespace per case, one build each.
    fs.writeFileSync(path.join(work, "package.blood"), 'Package { name: "tetnus_app" }\n');
    cases.forEach((c, i) => fs.writeFileSync(path.join(work, "p" + i + ".blood"), c.source.replace("namespace tetnus_app", "namespace tetnus_app.p" + i)));
    cases.forEach((c, i) => {
      const r = sh("blood", ["--no-color", "build", "tetnus_app.p" + i + ".main", "--dev", "-o", path.join(work, "bin" + i)], {cwd: work});
      if (r.status || r.error) c.broken = (r.error?.message || "") + r.stdout + r.stderr;
    });
    return i => [path.join(work, "bin" + i), []];
  }
};
if (!Object.hasOwn(targets, target)) { console.error("Pick a target: " + Object.keys(targets).join(", ")); process.exit(2); }
const how = targets[target](), told = new Set();
let bad = 0;
cases.forEach((c, i) => {
  if (c.broken) {
    bad++;
    if (bad <= 12) console.log("FAIL  " + c.name + " doesn't compile" + (told.has(c.broken) ? ", same errors" : "\n" + c.broken.slice(0, 6000)));
    told.add(c.broken);
    return;
  }
  const [cmd, args] = how(i), r = sh(cmd, args, {input: c.input}), good = r.stdout === c.out && Boolean(r.status || r.signal) === c.trapped;
  if (good) return c.name.startsWith("fuzz") || console.log("ok    " + c.name);
  bad++;
  if (bad > 12) return;
  console.log("FAIL  " + c.name + (Boolean(r.status || r.signal) === c.trapped ? "" : " (exit " + (r.status ?? r.signal) + ", expected " + (c.trapped ? "a stop" : "0") + ")") + "\n" + r.stderr.slice(0, 600));
  const want = c.out.split("\n"), got = r.stdout.split("\n");
  want.map((l, n) => [l, got[n]]).filter(([a, b]) => a !== b).slice(0, 6).forEach(([a, b]) => console.log("    expected " + JSON.stringify(a) + "\n    got      " + JSON.stringify(b)));
  if (c.name.startsWith("fuzz")) console.log(c.text);
});
fs.rmSync(work, {recursive: true, force: true});
console.log(cases.length - bad + " of " + cases.length + " match on " + target);
process.exitCode = bad ? 1 : 0;
