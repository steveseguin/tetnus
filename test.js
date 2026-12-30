const test = require("node:test");
const assert = require("node:assert/strict");
const {compile} = require("./compiler");
const fs = require("node:fs");
const example = name => fs.readFileSync("examples/"+name+".tet","utf8");
test("booster",()=>{
  const p = compile(example("booster"));
  assert.deepEqual(p.output,[84]);
  assert.equal(p.shots,2);
});
test("RGB bandwidth",()=>assert.deepEqual(compile(example("video")).output,[373248000]));
test("Lockjaw points to both moves",()=>assert.throws(()=>compile(example("lockjaw")),/4:19.*line 3/));
test("precedence and grouping",()=>compile("shot(3+4*5 == 23); shot((3+4)*5 == 35);"));
test("clone borrows before a move",()=>compile("Dose x=4; shot(clone(x)+x==8);"));
for (const [code,error] of [
  ["Dose x=1; int y=x+x;",/Lockjaw/],
  ["Dose x=1; int y=x; int z=clone(x);",/Lockjaw/],
  ["int x=1; Dose x=2;",/already declared/],
  ["int x=0-2147483647-2;",/overflow/],
  ["int x=50000*50000;",/overflow/],
  ["shot(6*7==41);",/got 42, expected 41/],
  ["Console.WriteLine(missing);",/declared variable/],
  ["Console.WriteLine(1)",/Expected ';'/],
  ["int x=1; process.exit();",/Expected int/],
  ["",/Empty program/]
]) test("reject "+code,()=>assert.throws(()=>compile(code),error));
for (const [target,line] of [["rust",'println!("{}", v0);'],["cs","System.Console.WriteLine(v0);"],["blood","assert v0 == 42"]])
  test(target,()=>assert.ok(compile("int class=42; Console.WriteLine(class);").emit(target).includes(line)));
test("playground examples and live edits",()=>{
  const vm = require("node:vm");
  const html = fs.readFileSync("index.html","utf8");
  const nodes = {};
  const context = vm.createContext({document:{
    getElementById(id){return nodes[id] = {style:{},value:id==="sample"?"booster.tet":"rust"};}
  }});
  vm.runInContext(fs.readFileSync("compiler.js","utf8"),context);
  vm.runInContext(html.split("<script>")[1].split("</script>")[0],context);
  for (const name of ["booster","lockjaw","video"]) {
    nodes.sample.value = name+".tet";
    nodes.sample.onchange();
    assert.equal(nodes.code.value,example(name));
    if (name==="lockjaw") assert.match(nodes.status.textContent,/Lockjaw/);
    else for (const target of ["cs","blood","rust"]) {
      nodes.target.value=target;
      nodes.target.onchange();
      assert.equal(nodes.out.textContent,compile(example(name)).emit(target));
    }
  }
  nodes.code.value="Console.WriteLine(42);";
  nodes.code.oninput();
  assert.match(nodes.status.textContent,/^42/);
});
const {spawnSync} = require("node:child_process");
const cli = (...args) => spawnSync(process.execPath,["tetnus",...args],{encoding:"utf8"});
test("vaccine installs nothing",()=>{
  assert.match(cli("vaccine").stdout,/^0 packages installed/);
  assert.match(cli("vaccine","left-pad").stdout,/^left-pad: injection refused/);
});
test("syringe injects a single-use Dose",()=>{
  assert.equal(cli("syringe","examples/syringe.tet","serum=21").stdout,"42\n");
  assert.match(cli("run","examples/syringe.tet").stderr,/declared variable/);
  assert.match(cli("syringe","examples/booster.tet","vial=1").stderr,/already declared/);
  for (const bad of [[],["serum"],["serum=1;int x=2"],["serum=1","extra"]]) {
    const r = cli("syringe","examples/syringe.tet",...bad);
    assert.equal(r.status,1);
    assert.match(r.stderr,/^Usage/);
  }
});
