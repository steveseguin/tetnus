// Random well-typed programs, for comparing backends. Same seed, same program.
"use strict";
function generate(seed) {
  let state = seed * 2654435761 % 2147483647 || 1, names = 0, depth = 0;
  const rnd = n => (state = state * 48271 % 2147483647) % n, pick = list => list[rnd(list.length)], chance = n => rnd(100) < n;
  const TYPES = ["int", "long", "double", "bool", "string"], LISTS = ["List<int>", "List<string>", "List<Box>"], lines = [];
  let vars = [], pad = "";
  const say = s => lines.push(pad + s);
  const of = (type, writable) => vars.filter(v => v.type === type && !v.dead && (!writable || !v.fixed));
  const text = () => pick(["", "a", "é", "nail", "💉", "b,c", "{x}", "\\\"q\\\"", "Z z"]);
  function lit(type) {
    if (type === "int") return String(pick([0, 1, 2, 3, 7, 10, 100, -1, -5, 46341, 2147483647]));
    if (type === "long") return pick([0, 1, 5, -3, 4000000000, "9223372036854775807"]) + "L";
    if (type === "double") return pick(["0.0", "1.5", "-2.25", "1e21", "1e-7", "0.1", "3.0"]);
    if (type === "bool") return pick(["true", "false"]);
    return '"' + text() + '"';
  }
  // Expressions. `safe` index arithmetic keeps most programs alive long enough to be interesting.
  function ex(type, d = 3) {
    const known = of(type);
    if (d <= 0 || chance(25)) return known.length && chance(80) ? pick(known).name : lit(type);
    const go = t => ex(t, d - 1), boxes = of("List<Box>"), box = of("Box");
    const common = [() => "(" + go("bool") + " ? " + go(type) + " : " + go(type) + ")"];
    if (box.length && ["int", "string"].includes(type)) common.push(() => pick(box).name + (type === "int" ? ".n" : ".s"));
    if (boxes.length && type === "int") common.push(() => { const b = pick(boxes).name; return "(" + b + ".Count > 0 ? " + b + "[" + b + ".Count - 1].n : " + go("int") + ")"; });
    const own = {
      int: [() => "(" + go("int") + " " + pick(["+", "-", "*"]) + " " + go("int") + ")", () => "(" + go("int") + " / " + pick(["3", "-2", "7"]) + ")", () => "(" + go("int") + " % " + pick(["5", "-3"]) + ")",
        () => go("string") + ".Length", () => "Math." + pick(["Max", "Min"]) + "(" + go("int") + ", " + go("int") + ")", () => "-(" + go("int") + ")",
        () => of("List<int>").length ? pick(of("List<int>")).name + ".Count" : go("int"), () => "Half(" + go("int") + ")", () => "Sum(in " + (of("List<int>").length ? pick(of("List<int>")).name : "new List<int> { 1, 2 }") + ")"],
      long: [() => "(" + go("long") + " " + pick(["+", "-"]) + " " + go("int") + ")", () => "(long)" + go("int"), () => "(" + go("long") + " / 7L)", () => "Math.Max(" + go("long") + ", " + go("int") + ")"],
      double: [() => "(" + go("double") + " " + pick(["+", "-", "*", "/"]) + " " + go("double") + ")", () => "(double)" + go("int"), () => "Math.Floor(" + go("double") + ")", () => "Math.Abs(" + go("double") + ")"],
      bool: [() => "(" + go("int") + " " + pick(["<", ">", "<=", ">=", "==", "!="]) + " " + go("int") + ")", () => "(" + go("string") + " " + pick(["==", "!="]) + " " + go("string") + ")",
        () => "(" + go("bool") + " " + pick(["&&", "||", "==", "!="]) + " " + go("bool") + ")", () => "!" + go("bool"), () => "(" + go("double") + " < " + go("double") + ")", () => go("string") + ".Contains(" + go("string") + ")"],
      string: [() => "(" + go("string") + " + " + go(pick(TYPES)) + ")", () => '$"' + pick(["", "<", "é "]) + "{" + ex(pick(["int", "double", "bool"]), 0) + '}|"', () => go("string") + pick([".ToUpper()", ".ToLower()", ".Trim()"]),
        () => go("string") + ".Replace(\"a\", " + go("string") + ")", () => "Echo(" + go("string") + ")"]
    }[type];
    return pick(own.concat(common))();
  }
  const fresh = p => p + names++;
  function scoped(work) {
    const before = vars.slice(), outer = pad;
    pad += "    ";
    depth++;
    work();
    depth--;
    pad = outer;
    vars = before;
  }
  // Moved variables stay dead only on the path that moved them, so the generator just clones.
  const make = type => type === "Box" ? "new Box { n = " + ex("int", 1) + ", s = " + ex("string", 1) + " }" : type === "List<Box>" ? "new List<Box> { " + make("Box") + " }" :
    type.startsWith("List") ? "new " + type + " { " + ex(type.slice(5, -1), 1) + ", " + ex(type.slice(5, -1), 1) + " }" : ex(type);
  function st(loop) {
    const roll = rnd(100);
    if (roll < 28) {
      const type = pick([...TYPES, ...TYPES, ...LISTS, "Box"]), same = of(type), name = fresh("v");
      const value = !TYPES.includes(type) && same.length && chance(50) ? "clone(" + pick(same).name + ")" : make(type);
      say((chance(30) ? "var" : type) + " " + name + " = " + value + ";");
      vars.push({name, type});
    } else if (roll < 45) {
      const type = pick(TYPES), to = of(type, true);
      if (!to.length) return;
      const v = pick(to).name;
      say(type === "string" && chance(60) ? v + " += " + ex(pick(TYPES), 2) + ";" : type === "int" && chance(50) ? v + " " + pick(["+=", "-=", "*="]) + " " + ex("int", 2) + ";" : v + " = " + ex(type) + ";");
    } else if (roll < 58) {
      const type = pick(LISTS), to = of(type, true);
      if (!to.length) return;
      const v = pick(to).name, item = type.slice(5, -1);
      say(pick([
        () => v + ".Add(" + make(item) + ");",
        () => "if (" + v + ".Count > 2) { " + v + ".RemoveAt(" + v + ".Count - 2); }",
        () => item === "Box" ? "if (" + v + ".Count > 0) { " + v + "[" + v + ".Count - 1].n += " + ex("int", 1).replaceAll(v, "0 + 0 + " + v) + "; }" : "if (" + v + ".Count > 0) { " + v + "[0] = " + ex(item, 2) + "; }",
        () => item === "Box" ? "if (" + v + ".Count > 0) { Grow(ref " + v + "[0], " + ex("int", 0).replaceAll(v, "0") + "); }" : v + ".Sort();",
        () => v + ".Reverse();"
      ])());
    } else if (roll < 68) {
      const box = of("Box", true);
      if (!box.length) return;
      const b = pick(box).name;
      say(pick([() => "Grow(ref " + b + ", " + pick(["1", "2", "-9"]) + ");", () => b + ".s += " + ex(pick(TYPES), 1) + ";", () => b + ".n = " + ex("int") + ";", () => "Console.WriteLine(Eat(clone(" + b + ")));"])());
    } else if (roll < 80) say("Console.WriteLine(" + ex(pick(TYPES)) + ");");
    else if (depth > 2) return;
    else if (roll < 88) {
      say("if (" + ex("bool", 2) + ") {");
      scoped(() => { for (let i = 1 + rnd(3); i--;) st(loop); if (loop && chance(25)) say(pick(["break;", "continue;"])); });
      if (chance(50)) { say("} else {"); scoped(() => { for (let i = 1 + rnd(2); i--;) st(loop); }); }
      say("}");
    } else if (roll < 95) {
      const i = fresh("i"), by = pick(["++", " += 2"]);
      say("for (int " + i + " = 0; " + i + " < " + (1 + rnd(5)) + "; " + i + by + ") {");
      scoped(() => { vars.push({name: i, type: "int", fixed: true}); for (let n = 1 + rnd(3); n--;) st(true); });
      say("}");
    } else {
      const type = pick(LISTS), lists = of(type);
      if (!lists.length) return;
      const list = pick(lists), x = fresh("x"), was = list.fixed;
      say("foreach (" + type.slice(5, -1) + " " + x + " in " + list.name + ") {");
      list.fixed = true;
      scoped(() => { vars.push({name: x, type: type.slice(5, -1), fixed: true}); for (let n = 1 + rnd(3); n--;) st(true); });
      list.fixed = was;
      say("}");
    }
  }
  for (let i = 0; i < 16; i++) st(false);
  for (const v of vars) say(TYPES.includes(v.type) ? "Console.WriteLine(" + v.name + ");" : v.type === "Box" ? "Console.WriteLine(Eat(" + v.name + "));" : "Console.WriteLine(" + v.name + ".Count);");
  return `struct Box { int n; string s; }
int Half(int n) { return n / 2; }
int Sum(in List<int> xs) { int t = 0; foreach (int x in xs) { t = (t + x % 1000) % 1000; } return t; }
string Echo(string s) { s += "~"; return s; }
void Grow(ref Box b, int by) { b.n = b.n % 1000 + by % 1000; b.s += by; }
int Eat(Box b) { Grow(ref b, 1); return b.n + b.s.Length; }
` + lines.join("\n") + "\n";
}
module.exports = {generate};
