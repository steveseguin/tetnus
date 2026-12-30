// The live editor. compiler.js does the work; nothing leaves the page.
const samples = {"booster.tet": "// A Dose moves once. Clone before sharing.\nDose vial = 6 * 7;\nint first = clone(vial);\nint booster = vial;\n\nConsole.WriteLine(first + booster);\nshot(first == 42);\nshot(booster == first);\n", "lockjaw.tet": "// Intentionally broken. Try clone(vial) on line 3.\nDose vial = 42;\nConsole.WriteLine(vial);\nConsole.WriteLine(vial);\n", "video.tet": "// Raw 1080p60 RGB bandwidth in bytes per second.\nint pixels = 1920 * 1080;\nint bytes = pixels * 3 * 60;\nConsole.WriteLine(bytes);\nshot(pixels == 2073600);\n"};
const [sample,code,target,out,statusBox,save,cure,lab] =
  ["sample","code","target","out","status","save","cure","lab"].map(id=>document.getElementById(id));
let remedy = null;
function update() {
  let message = "";
  try {
    const program = Tetnus.compile(code.value);
    out.textContent = program.emit(target.value);
    statusBox.textContent = [...program.output, "✓ "+program.shots+" shot(s) passed"].join("\n");
  } catch (error) {
    out.textContent = "";
    statusBox.textContent = message = error.message;
  }
  const jam = /Lockjaw: (\w+) already moved on line (\d+)/.exec(message);
  lab.classList.toggle("locked",Boolean(jam));
  lab.classList.toggle("sick",Boolean(message) && !jam);
  remedy = jam && {name:jam[1],line:jam[2]-1};
  cure.hidden = !jam;
}
sample.onchange = () => {code.value = samples[sample.value]; update()};
code.oninput = target.onchange = update;
// Wrap the earlier use in clone(...), which is what the error message asks for.
cure.onclick = () => {
  if (!remedy) return;
  const lines = code.value.split("\n");
  const use = new RegExp("(\\b(?:Dose|int)\\s+|clone\\(\\s*)?\\b"+remedy.name+"\\b","g");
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
