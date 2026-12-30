"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const {spawnSync} = require("node:child_process");
const T = require("./compiler");
const example = name => fs.readFileSync(path.join(__dirname, "examples", name + ".tet"), "utf8");
const output = (text, options) => T.evaluate(text, options).output;
const cli = (args, options) => spawnSync(process.execPath, [path.join(__dirname, "tetnus"), ...args], {encoding: "utf8", cwd: __dirname, ...options});

test("examples run", () => {
  assert.equal(output(example("booster")), "84\n");
  assert.equal(T.evaluate(example("booster")).shots, 2);
  assert.equal(output(example("video")), "373248000\n");
  assert.equal(output(example("ward")), "Ada has had 42 mg\nAda went home after 42 mg\n");
  assert.equal(output(example("bank")), "500 + 500 = 1000\n");
  assert.equal(output(example("words"), {input: () => "Nail nail\n rust "}), "3 words, 2 different. Most common: nail (2)\n");
});

// Each of these must be refused before anything runs.
const refused = {
  "Dose x=1; int y=x+x;": /Lockjaw/,
  "Dose x=1; int y=x; int z=clone(x);": /Lockjaw: x already moved on line 1/,
  "int x=1; Dose x=2;": /already declared/,
  "{ int x=1; } int x=2;": /already declared/,
  "int x=0-2147483647-2;": /overflow/,
  "int x=50000*50000;": /overflow/,
  "int x=1/0;": /zero/,
  "Console.WriteLine(missing);": /declared variable/,
  "Console.WriteLine(1)": /Expected ';'/,
  "int x=1; process.exit();": /declared variable/,
  "": /Empty program/,
  "int x = \"a\";": /Expected int, found string/,
  "string s = 5;": /Expected string/,
  "int x = 5L;": /Cast it with \(int\)/,
  "string s = null;": /no null/,
  "int x;": /needs a starting value/,
  "/* open": /comment never ends/,
  "string s = \"open;": /string never ends/,
  "int F() { } Console.WriteLine(F());": /without returning/,
  "int F(int n) { while (n > 0) { return 1; } } Console.WriteLine(F(1));": /without returning/,
  "while (true) { } Console.WriteLine(1);": /never run/,
  "break;": /inside a loop/,
  "struct A { A a; } A x = new A();": /contains itself/,
  "struct A { int n; int m; } var a = new A { n = 1 };": /Missing: m/,
  "var a = new List<int>(); var b = a; a.Add(1);": /Lockjaw: a already moved/,
  "var a = new List<int>(); for (int i = 0; i < 2; i++) { var b = a; }": /earlier pass of the loop/,
  "var a = new List<int>(); if (1 < 2) { var b = a; } Console.WriteLine(a.Count);": /already moved/,
  "var a = new List<int> { 1 }; foreach (int x in a) { a.Add(x); }": /while foreach is reading it/,
  "var a = new List<int> { 1 }; foreach (int x in a) { var b = a; }": /while foreach is reading it/,
  "var a = new List<List<int>>(); var b = a[0];": /Use clone/,
  "void F(in List<int> a) { a.Add(1); } F(in new List<int>());": /borrowed with in/,
  "void F(in List<int> a) { var b = a; } F(in new List<int>());": /only borrowed/,
  "void F(ref int a) { a = 1; } int x = 1; F(x);": /Pass a with ref/,
  "void F(ref int a) { a = 1; } F(ref 5);": /needs a variable/,
  "int F(ref int a, int b) { return b; } int x = 1; int y = F(ref x, x);": /Split it into two/,
  "shared int n = 0; n += 1;": /inside lock/,
  "shared int n = 0; lock (n) { lock (n) { } }": /already locked/,
  "shared int n = 0; void F() { lock (n) { } } lock (n) { F(); }": /locks it again/,
  "shared int n = 0; void F() { lock (n) { } } lock (n) { Parallel.Invoke(F); }": /locks it again/,
  "shared List<int> n = new List<int>(); lock (n) { var mine = n; }": /locked, not owned/,
  "using nothing;": /No package called nothing/,
  "string s = $\"{1:F2}\";": /Format specifiers/,
};
for (const [text, message] of Object.entries(refused)) test("refuses " + (text || "nothing"), () => assert.throws(() => T.compile(text), e => e instanceof SyntaxError && !e.trap && message.test(e.message)));

test("errors point at the right place", () => {
  assert.throws(() => T.compile(example("lockjaw")), /4:19.*line 3[\s\S]*\n {18}\^$/);
  assert.throws(() => T.compile("int x = 1;\n\tx = y;"), /TET 2:6/);
});
test("moves are allowed where they're safe", () => {
  assert.equal(output("Dose x=4; shot(clone(x)+x==8);"), "");
  assert.equal(output("var a = new List<int>(); var b = a; a = new List<int> { 1 }; Console.WriteLine(a.Count + b.Count);"), "1\n");
  assert.equal(output("var a = new List<int>(); while (true) { var b = a; break; }"), "");
  assert.equal(output("int F(List<int> a) { return a.Count; } var a = new List<int>(); int n = 1 < 2 ? F(clone(a)) : F(a);"), "0\n".slice(2));
});
test("Lockjaw finds deadlocks, directly, through calls and around a ring", () => {
  assert.throws(() => T.compile(example("deadlock")), /possible deadlock\. Save locks checking then savings \(line 7\), but Report locks savings then checking \(line 12\)/);
  const ring = order => "shared int a = 0; shared int b = 0; shared int c = 0; void F() { lock (a) { lock (b) { } } } void G() { lock (b) { lock (c) { } } } void H() { lock (" + order[0] + ") { lock (" + order[1] + ") { } } }";
  assert.throws(() => T.compile(ring("ca")), /possible deadlock.*F locks a then b.*G locks b then c.*H locks c then a/);
  T.compile(ring("ac"));
});
test("stops at run time", () => {
  const stops = (text, message, options) => assert.throws(() => T.evaluate(text, options), e => e.trap && message.test(e.message));
  stops("int n = 41; shot(n + 1 == 41);", /got 42, expected 41/);
  stops("var a = new List<int>(); Console.WriteLine(a[0]);", /outside the list/);
  stops("int F(int n) { return F(n); } Console.WriteLine(F(1));", /Stack overflow/);
  stops("while (true) { }", /too long/, {fuel: 1000});
});
test("syringe injects values and swaps functions", () => {
  assert.equal(output(example("syringe"), {set: {serum: "21"}}), "42\n");
  assert.throws(() => T.compile(example("syringe")), /needs a value/);
  assert.throws(() => T.compile(example("syringe"), {set: {serum: "1;int x=2"}}), /needs an int/);
  assert.throws(() => T.compile(example("syringe"), {set: {other: "1"}}), /nothing called other/);
  assert.equal(output(example("shots")), "Closed\n");
  assert.equal(output(example("shots"), {set: {Today: "Tuesday"}}), "Open\n");
  assert.equal(output("int A() { return 1; } int B() { return A() + 1; } Console.WriteLine(A());", {set: {A: "B"}}), "2\n");
  assert.throws(() => T.compile("int A() { return 1; } string B() { return \"\"; } Console.WriteLine(A());", {set: {A: "B"}}), /same parameters/);
});
test("backends", () => {
  const p = T.compile("int class_ = 42; Console.WriteLine(class_);");
  assert.match(T.emit(p, "rust"), /println!\("\{\}", class_\);/);
  assert.match(T.emit(p, "cs"), /Console\.WriteLine\(class_\);/);
  assert.match(T.emit(p, "blood"), /tet_write\("\$\{class_\}\\n"\)/);
  assert.throws(() => T.emit(T.compile(example("bank")), "blood"), /can't do shared state/);
  assert.throws(() => T.emit(p, "cobol"), /Unknown target/);
});

test("command line", () => {
  assert.equal(cli(["run", "examples/booster.tet"]).stdout, "84\n");
  assert.equal(cli(["run", "examples/words.tet"], {input: "a b a"}).stdout, "3 words, 2 different. Most common: a (2)\n");
  assert.equal(cli(["shot", "examples/shots.tet"]).stdout, "ok    ClosedOnSunday\nok    LimitIsPositive\n2 shot(s) passed\n");
  assert.equal(cli(["shot", "examples/booster.tet"]).stdout, "2 shot(s) passed\n");
  assert.equal(cli(["check", "examples/lockjaw.tet"]).status, 1);
  for (const bad of [[], ["bogus"], ["run"], ["syringe", "examples/syringe.tet"], ["syringe", "examples/syringe.tet", "serum"], ["build", "examples/booster.tet", "cobol"]]) {
    const r = cli(bad);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^Usage/);
  }
});
test("vaccine installs, pins and refuses contaminated packages", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vaccine-"));
  const go = (...args) => cli(args, {cwd});
  try {
    assert.match(go("vaccine").stdout, /^0 packages installed/);
    assert.match(go("vaccine", "left-pad").stderr, /injection refused/);
    fs.writeFileSync(path.join(cwd, "src.tet"), "struct P { int n; } const int Limit = 3; P Make(int n) { return new P { n = n > Limit ? Limit : n }; } [Shot] void Own() { shot(1 == 2); }");
    assert.equal(go("vaccine", "add", "dosage", "src.tet").status, 0);
    assert.match(go("vaccine").stdout, /1 package\(s\), none contaminated/);
    fs.writeFileSync(path.join(cwd, "app.tet"), "using dosage; dosage.P p = dosage.Make(9); Console.WriteLine(p.n + dosage.Limit);");
    assert.equal(go("run", "app.tet").stdout, "6\n");
    for (const [name, source] of [["../evil", "src.tet"], ["bad", "http://example.com/x.tet"], ["bad", "github:nope"]]) assert.equal(go("vaccine", "add", name, source).status, 1);
    fs.writeFileSync(path.join(cwd, "loose.tet"), "Console.WriteLine(1);");
    assert.match(go("vaccine", "add", "loose", "loose.tet").stderr, /loose statements/);
    fs.appendFileSync(path.join(cwd, "vaccines", "dosage.tet"), " ");
    assert.match(go("run", "app.tet").stderr, /contaminated/);
    assert.match(go("vaccine").stderr, /contaminated/);
    assert.equal(go("vaccine", "remove", "dosage").status, 0);
    assert.match(go("run", "app.tet").stderr, /No package called dosage/);
  } finally {
    fs.rmSync(cwd, {recursive: true, force: true});
  }
});

test("lockjaw reads C#", () => {
  const scan = text => T.lockjaw([{name: "A.cs", text}]).reports.map(r => r.message);
  const found = {
    "both orders": "class A{object x,y;void F(){lock(x)lock(y){}}void G(){lock(y){lock(x){}}}}",
    "through a call": "class A{object x,y;void F(){lock(x){G();}}void G(){lock(this.y){}}int P{get{lock(y){return H();}}}int H()=>I();int I(){lock(x)return 1;}}",
    "across classes": "class A{B b;object x;public void F(){lock(x){b.G();}}public void H(){lock(x){}}}class B{A a;object y;public void G(){lock(y){}}void I(){lock(y){a.H();}}}",
    "parameters": "class A{static void Move(A from,A to,int n){lock(from)lock(to){}}}"
  };
  const fine = {
    "same order": "class A{object x,y;void F(){lock(x)lock(y){}}void G(){lock(x){lock(y){}}}}",
    "released first": "class A{object x,y;void F(){lock(x){}lock(y){}}void G(){lock(y){}lock(x){}}}",
    "taken again": "class A{object x;void F(){lock(x){G();}}void G(){lock(x){}}}",
    "in text and comments": "class A{object x,y;void F(){lock(x){var s=\"lock(y){\";/*lock(y){}*/}}void G(){lock(y){lock(x){}}}}",
    "in a lambda": "class A{object x,y;void F(){lock(x){Task.Run(()=>{lock(y){}});}}void G(){lock(y){lock(x){}}}}"
  };
  for (const [name, text] of Object.entries(found)) assert.equal(scan(text).length, 1, name);
  for (const [name, text] of Object.entries(fine)) assert.deepEqual(scan(text), [], name);
});

test("playground: every sample, every target, and the cure", () => {
  const vm = require("node:vm"), nodes = {};
  const context = vm.createContext({setTimeout: f => f(), clearTimeout() {}, document: {getElementById(id) {
    const on = new Set();
    return nodes[id] = {style: {}, on, classList: {toggle: (c, yes) => yes ? on.add(c) : on.delete(c)}, focus() {}, value: id === "sample" ? "ward.tet" : "rust"};
  }}});
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  for (const [, file] of html.matchAll(/<script src="([^"]+)"/g)) if (!file.endsWith("page.js")) vm.runInContext(fs.readFileSync(path.join(__dirname, file), "utf8"), context);
  for (const [, name] of html.matchAll(/<option>([^<]+)\.tet/g)) {
    nodes.sample.value = name + ".tet";
    nodes.sample.onchange();
    assert.equal(nodes.code.value, example(name));
    assert.equal(nodes.lab.on.has("locked"), ["lockjaw", "deadlock"].includes(name));
    assert.equal(nodes.cure.hidden, name !== "lockjaw");
    if (nodes.lab.on.has("locked")) continue;
    for (const target of ["cs", "blood", "rust"]) {
      nodes.target.value = target;
      nodes.target.onchange();
      if (name === "bank" && target === "blood") assert.match(nodes.out.textContent, /can't do shared state/);
      else assert.equal(nodes.out.textContent, T.emit(T.compile(example(name)), target));
    }
  }
  nodes.sample.value = "lockjaw.tet";
  nodes.sample.onchange();
  nodes.cure.onclick();
  assert.match(nodes.code.value, /WriteLine\(clone\(vial\)\);\nConsole/);
  assert.match(nodes.status.textContent, /^42\n42/);
  const type = text => { nodes.code.value = text; nodes.code.oninput(); };
  type("Dose x=1; int y=x+x;");
  nodes.cure.onclick();
  assert.equal(nodes.code.value, "Dose x=1; int y=clone(x)+x;");
  type("while (true) { }");
  assert.match(nodes.status.textContent, /too long/);
  type("while (true) { Console.WriteLine(1); }");
  assert.match(nodes.status.textContent, /lot of output$/);
});
test("page only points at files that exist", () => {
  const read = f => fs.readFileSync(path.join(__dirname, f), "utf8"), here = f => assert.ok(fs.existsSync(path.join(__dirname, f)), f);
  for (const [, f] of read("index.html").matchAll(/(?:src|href)="(?!#|https:)([^"]+)"/g)) here(f);
  for (const [, f] of read("index.html").matchAll(/content="https:\/\/steveseguin\.github\.io\/tetnus\/(site\/[^"]+)"/g)) here(f);
  for (const [, f] of read("site/style.css").matchAll(/url\((?!")([^)]+)\)/g)) here("site/" + f);
});
