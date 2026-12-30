// The live editor. The files in src/ do the work; nothing leaves the page.
const samples = {
  "ward.tet": "// in lends, ref lends for changes, and a plain argument gives it away.\nstruct Patient {\n    string name;\n    List<int> doses;\n}\n\nint Total(in Patient p) {\n    int total = 0;\n    foreach (int dose in p.doses) { total += dose; }\n    return total;\n}\n\nvoid Treat(ref Patient p, int dose) { p.doses.Add(dose); }\n\nstring Discharge(Patient p) { return $\"{p.name} went home after {Total(in p)} mg\"; }\n\nvar ada = new Patient { name = \"Ada\", doses = new List<int>() };\nTreat(ref ada, 40);\nTreat(ref ada, 2);\nConsole.WriteLine($\"{ada.name} has had {Total(in ada)} mg\");\nConsole.WriteLine(Discharge(ada));\n// Try using ada again here. She's gone.\n",
  "bank.tet": "// Shared values can only be touched inside lock, so there are no data races.\nshared int checking = 1000;\nshared int savings = 0;\n\nvoid Save(int amount) {\n    lock (checking) {\n        lock (savings) {\n            checking -= amount;\n            savings += amount;\n        }\n    }\n}\n\nvoid Payday(int day) { Save(1); }\n\nParallel.For(0, 500, Payday);\nlock (checking) {\n    lock (savings) {\n        Console.WriteLine($\"{checking} + {savings} = {checking + savings}\");\n        shot(checking + savings == 1000);\n    }\n}\n",
  "deadlock.tet": "// Intentionally broken. Two locks, taken in both orders.\nshared int checking = 1000;\nshared int savings = 0;\n\nvoid Save() {\n    lock (checking) {\n        lock (savings) { checking -= 1; savings += 1; }\n    }\n}\n\nvoid Report() {\n    lock (savings) { Audit(); }\n}\n\nvoid Audit() {\n    lock (checking) { Console.WriteLine(checking); }\n}\n\nParallel.Invoke(Save, Report);\n",
  "lockjaw.tet": "// Intentionally broken. Try clone(vial) on line 3.\nDose vial = 42;\nConsole.WriteLine(vial);\nConsole.WriteLine(vial);\n",
  "booster.tet": "// A Dose moves once. Clone before sharing.\nDose vial = 6 * 7;\nint first = clone(vial);\nint booster = vial;\n\nConsole.WriteLine(first + booster);\nshot(first == 42);\nshot(booster == first);\n"
};
const [sample,code,target,out,statusBox,save,cure,lab] =
  ["sample","code","target","out","status","save","cure","lab"].map(id=>document.getElementById(id));
let remedy = null;
function update() {
  let message = "", output = "", shots = 0;
  out.textContent = "";
  try {
    const program = Tetnus.compile(code.value);
    try {
      out.textContent = Tetnus.emit(program,target.value);
    } catch (error) {
      out.textContent = error.message;
    }
    // Enough steps for a demo, few enough that a runaway loop can't freeze the page.
    ({shots} = Tetnus.run(program,{fuel:2e6,write(text) {
      output += text;
      if (output.length>20000) throw Error("Stopped: that's a lot of output");
    }}));
  } catch (error) {
    message = error.message;
  }
  statusBox.textContent = output.slice(0,20000)+(message || (shots ? "\u2713 "+shots+" shot(s) passed" : output ? "" : "\u2713 No signs of Lockjaw"));
  const jam = /Lockjaw: (?:(\w+) already moved on line (\d+))?/.exec(message);
  lab.classList.toggle("locked",Boolean(jam));
  lab.classList.toggle("sick",Boolean(message) && !jam);
  remedy = jam && jam[1] ? {name:jam[1],line:jam[2]-1} : null;
  cure.hidden = !remedy;
}
let waiting;
sample.onchange = () => {code.value = samples[sample.value]; update()};
target.onchange = update;
code.oninput = () => {clearTimeout(waiting); waiting = setTimeout(update,120)};
// Wrap the earlier use in clone(...), which is what the error message asks for.
cure.onclick = () => {
  if (!remedy) return;
  const lines = code.value.split("\n");
  const use = new RegExp("(\\b(?:Dose|int|long|double|string|var)\\s+|>\\s*|clone\\(\\s*)?\\b"+remedy.name+"\\b","g");
  let done = false;
  lines[remedy.line] = lines[remedy.line].replace(use,(all,skip)=>
    done || skip ? all : (done = true, "clone("+all+")"));
  code.value = lines.join("\n");
  update();
  if (!remedy) code.focus();
};
save.onclick = () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([code.value],{type:"text/plain"}));
  link.download = sample.value;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
sample.onchange();
