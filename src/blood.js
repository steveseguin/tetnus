// The Blood backend. Tetnus's in, ref and by-value map straight onto Blood's read, mut and move parameters.
(function (T) {
  "use strict";
  const {fail, types: {INT, LONG, DOUBLE, BOOL, STRING, VOID, copies}, isPlace, formatDouble} = T;
  const indent = text => text.replace(/^(?=.)/gm, "    ");
  const LEVEL = {"||": 1, "&&": 2, "==": 3, "!=": 3, "<": 3, ">": 3, "<=": 3, ">=": 3, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6};
  const RESERVED = new Set(("as async await break catch const continue copy clone defer derive dyn else ensures enum errdefer extern fail fails false fn for fork from if impl in is layer let linear loop match move mut namespace needs priv provide pub race race_ok all recur ref region requires return scope sealed self Self service shared static struct test trait true try type unsafe use view where while with_timeout main cancel intrinsic assert dbg " +
    "u8 u16 u32 u64 i8 i16 i32 i64 f32 f64 bool str buf simd std cli ws abi bind Vec Box Option Result Map Set Ordering Shared Mutex Atomic Eq Copy Show Ord Hash Discard NotFound Clone Default Storable Some None Ok Err").split(" "));

  function blood(program) {
    if (program.threads || program.globals.some(g => g.kind === "shared")) {
      const g = program.globals.find(x => x.kind === "shared");
      const where = g ? g.at : {src: [...program.modules.values()][0].src, pos: 0};
      fail("The Blood backend can't do shared state or Parallel yet. Build for rust or cs instead", where);
    }
    const nm = n => RESERVED.has(n) ? "tet_" + n : n;
    const helpers = new Set(), use = h => { (NEEDS[h] || []).forEach(use); helpers.add(h); return "tet_" + h; };
    const ty = t => t === INT ? "i32" : t === LONG ? "i64" : t === DOUBLE ? "f64" : t === BOOL ? "bool" : t === STRING ? "str" : t.t === "list" ? "Vec<" + ty(t.item) + ">" :
      t.t === "dict" ? "std.BTreeMap<" + ty(t.k) + ", " + ty(t.v) + ">" : t.t === "struct" ? nm(t.struct.out) : "i32";
    const str = s => '"' + s.replace(/[\\"]/g, "\\$&").replace(/\$/g, "$$$$").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[\0-\x1f\x7f]/g, c => "\\u{" + c.charCodeAt(0).toString(16) + "}") + '"';

    // Functions that touch the console say so in their signature, and so do their callers.
    const all = program.functions.concat(program.main || []), io = new Set();
    const touches = x => Array.isArray(x) ? x.some(touches) : Boolean(x && typeof x === "object") && ((x.k === "builtin" && x.op.startsWith("Console.")) ||
      ["body", "then", "other", "init", "step", "to", "e", "c", "a", "obj", "i", "l", "r", "args", "parts", "items"].some(k => touches(x[k])) || (x.k === "cond" && touches(x.b)) || (x.fields || []).some(f => touches(f[1])));
    for (const f of all) if (touches(f.body)) io.add(f);
    for (let more = true; more;) { more = false; for (const f of all) if (!io.has(f) && f.calls.some(c => io.has(c.fn))) { io.add(f); more = true; } }

    let names, taken, temps;
    const begin = () => { names = new Map(); taken = new Map(); temps = 0; };
    // Names are unique within a function, so blocks never shadow each other.
    function local(b) {
      if (!names.has(b)) {
        const n = nm(b.name), seen = taken.get(n) || 0;
        taken.set(n, seen + 1);
        names.set(b, seen ? n + "_tet" + seen : n);
      }
      return names.get(b);
    }
    const temp = () => "tet_t" + temps++;

    const wrap = ([code, p], min) => p < min ? "(" + code + ")" : code;
    // `typed` means the surroundings fix the type, so a bare literal is enough.
    const own = (e, min = 0, typed = false) => wrap(value(e, typed), min);
    const at = i => i.k === "lit" && i.v >= 0 ? String(i.v) : own(i, 9) + ".to_u64()";
    function path(e) {
      if (e.alias) return e.alias;
      if (e.k === "var") return local(e.b);
      if (e.k === "global") return nm(e.g.out);
      if (e.k === "field") return path(e.obj) + "." + nm(e.name);
      if (e.k === "index") return e.obj.type.t === "list" ? path(e.obj) + "[" + (e.hoisted || at(e.i)) + "]" : use("at") + "(" + path(e.obj) + ", " + read(e.i) + ")";
      return own(e, 9);
    }
    // For places that only look: no copy.
    const read = e => e.type === STRING && (isPlace(e) || e.k === "global") ? path(e) : e.type === STRING && e.k === "lit" ? str(e.v) : own(e);
    function value(e, typed) {
      switch (e.k) {
        case "lit":
          if (e.type === STRING) return [str(e.v) + ".clone()", 9];
          if (e.type === BOOL) return [String(e.v), 9];
          return [(e.type === DOUBLE ? formatDouble(e.v).replace(/^(-?\d+)$/, "$1.0") : String(e.v)) + (typed ? "" : ty(e.type)), e.v < 0 || Object.is(e.v, -0) ? 8 : 9];
        case "global": return [nm(e.g.out) + (e.type === STRING ? ".clone()" : ""), 9];
        case "var": return copies(e.type) ? [local(e.b) + (e.type === STRING ? ".clone()" : ""), 9] : ["move " + local(e.b), 9];
        case "field": case "index": return [path(e) + (e.type === STRING ? ".clone()" : ""), 9];
        case "clone": return copies(e.e.type) ? value({...e.e, dose: false}, typed) : [path(e.e) + ".clone()", 9];
        case "text": return ['"' + e.parts.map((p, i) => i % 2 ? "${" + hole(p) + "}" : str(p).slice(1, -1)).join("") + '"', 9];
        case "cond": return ["if " + own(e.c) + " { " + own(e.a, 0, typed) + " } else { " + own(e.b, 0, typed) + " }", 0];
        case "un": return [e.op + own(e.e, 9, typed), 8];
        case "cast": {
          const from = e.e.type;
          if (e.type === LONG && from === INT) return [own(e.e, 9) + ".to_i64()", 9];
          if (e.type === DOUBLE) return [own(e.e, 9) + ".to_f64()", 9];
          return [use((from === LONG ? "i64" : "f64") + "_to_" + ty(e.type)) + "(" + own(e.e, 0, true) + ")", 9];
        }
        case "bin": {
          const p = LEVEL[e.op];
          if (e.l.type === STRING) return [read(e.l) + " " + e.op + " " + read(e.r), p];
          const t = typed && p > 3;
          return [own(e.l, p === 3 ? 4 : p, t) + " " + e.op + " " + own(e.r, p + 1, t), p];
        }
        case "shot": return ["assert " + own(e.e, 2), 0];
        case "new":
          if (e.fields) return [nm(e.type.struct.out) + (e.fields.length ? " { " + e.fields.map(([n, x]) => nm(n) + ": " + own(x, 0, true)).join(", ") + " }" : " {}"), 0];
          return [e.type.t === "dict" ? "std.BTreeMap.new<" + ty(e.type.k) + ", " + ty(e.type.v) + ">()" : e.items.length ? "[" + e.items.map(x => own(x)).join(", ") + "]" : "Vec.new<" + ty(e.type.item) + ">()", 9];
        case "call": return [nm(e.fn.out) + "(" + e.args.map(a => a.how === "ref" ? "mut " + path(a.e) : a.how === "in" ? (isPlace(a.e) ? path(a.e) : own(a.e)) : a.e.type === STRING ? read(a.e) : own(a.e, 0, true)).join(", ") + ")", 9];
        case "builtin": return builtin(e);
      }
      throw Error("Unhandled " + e.k);
    }
    const hole = e => e.type === STRING ? read(e) : e.type === DOUBLE ? use("double") + "(" + own(e) + ")" : e.type === BOOL ? use("bool") + "(" + own(e) + ")" : own(e);
    const printed = (e, end) => e.k === "text" ? value({...e, parts: [...e.parts.slice(0, -1), e.parts.at(-1) + end]})[0] : e.k === "lit" && e.type === STRING ? str(e.v + end) : '"${' + hole(e) + "}" + (end ? "\\n" : "") + '"';
    function builtin(e) {
      const [a, b] = e.args, o = e.obj && (() => e.obj.type === STRING ? (e.obj.k === "lit" ? str(e.obj.v) : isPlace(e.obj) || e.obj.k === "global" ? path(e.obj) : own(e.obj, 9)) : path(e.obj));
      const help = (name, ...args) => [use(name) + "(" + args.map(read).join(", ") + ")", 9];
      switch (e.op) {
        case "Console.WriteLine": return [use("write") + "(" + printed(a, "\n") + ")", 9];
        case "Console.Write": return [use("write") + "(" + printed(a, "") + ")", 9];
        case "Console.ReadToEnd": return help("read");
        case "Math.Max": case "Math.Min": return ["std.num." + e.op.slice(5).toLowerCase() + "<" + ty(e.type) + ">(" + own(a, 0, true) + ", " + own(b, 0, true) + ")", 9];
        case "Math.Abs": return e.type === DOUBLE ? ["std.f64.abs(" + own(a, 0, true) + ")", 9] : [use("abs_" + ty(e.type)) + "(" + own(a, 0, true) + ")", 9];
        case "Math.Sqrt": case "Math.Floor": return ["std.f64." + e.op.slice(5).toLowerCase() + "(" + own(a, 0, true) + ")", 9];
        case "int.Parse": return help("parse_i32", a);
        case "long.Parse": return help("parse_i64", a);
        case "list.Count": case "dict.Count": return [o() + ".len().to_i32()", 9];
        case "list.Add": return [o() + ".push(" + (a.hoisted || own(a, 0, true)) + ")", 9];
        case "list.RemoveAt": return [use("remove") + "(mut " + o() + ", " + (a.hoisted || own(a, 0, true)) + ")", 9];
        case "list.Clear": case "dict.Clear": return [o() + ".clear()", 9];
        case "list.Sort": return [o() + ".sort()", 9];
        case "list.Reverse": return [o() + ".reverse()", 9];
        case "list.Contains": return [o() + ".contains(" + read(a) + ")", 9];
        case "dict.Keys": return [o() + ".keys_cloned()", 9];
        case "dict.ContainsKey": return [o() + ".contains(" + read(a) + ")", 9];
        case "dict.Remove": return ["let _ = " + o() + ".remove(" + (a.hoisted || read(a)) + ")", 0];
        case "string.Length": return help("length", e.obj);
        case "string.Substring": return help("substring", e.obj, a, b);
        case "string.Contains": return [o() + ".contains(" + read(a) + ")", 9];
        case "string.StartsWith": return [o() + ".starts_with(" + read(a) + ")", 9];
        case "string.EndsWith": return [o() + ".ends_with(" + read(a) + ")", 9];
        case "string.Replace": return help("replace", e.obj, a, b);
        case "string.Split": return help("split", e.obj, a);
        case "string.Trim": return help("trim", e.obj);
        case "string.ToUpper": return ["std.text.ascii_upper_str(" + read(e.obj) + ")", 9];
        case "string.ToLower": return ["std.text.ascii_lower_str(" + read(e.obj) + ")", 9];
      }
      throw Error("Unhandled " + e.op);
    }

    const simple = e => e.k === "lit" || e.k === "global" || e.k === "var";
    // Runs `act` with a writable path to `target`. Dictionary entries are taken out, changed and put back.
    function writing(target, act) {
      const lines = [], after = [], nodes = [];
      for (let e = target; e; e = e.obj) nodes.unshift(e);
      const cleanup = [];
      for (const e of nodes) if (e.k === "index") {
        if (e.obj.type.t === "dict") {
          const k = temp(), v = temp(), home = path(e.obj);
          lines.push("let " + k + ": " + ty(e.i.type) + " = " + own(e.i, 0, true), "let " + v + ": " + ty(e.type) + " = " + use("take") + "(mut " + home + ", " + k + ")");
          after.unshift(home + ".insert(" + (e.i.type === STRING ? "move " : "") + k + ", " + (copies(e.type) && e.type !== STRING ? "" : "move ") + v + ")");
          e.alias = v;
          cleanup.push(() => delete e.alias);
        } else if (!simple(e.i)) {
          const n = temp();
          lines.push("let " + n + ": u64 = " + at(e.i));
          e.hoisted = n;
          cleanup.push(() => delete e.hoisted);
        }
      }
      lines.push(...act(), ...after);
      cleanup.forEach(f => f());
      return lines;
    }
    function set(s) {
      const {to, e, op} = s, lines = [];
      let v = op && to.type === STRING ? (e.type === STRING ? read(e) : '"${' + hole(e) + '}"') : own(e, op ? 1 : 0, true);
      if (to.k !== "var" || (op && to.type === STRING)) {
        if (!(e.k === "lit")) {
          const t = temp();
          lines.push("let " + t + ": " + ty(op && to.type === STRING ? STRING : to.type) + " = " + (op && to.type === STRING && e.type === STRING ? own(e) : v));
          v = copies(to.type) && to.type !== STRING ? t : op ? t : "move " + t;
        }
      }
      if (to.k === "index" && to.obj.type.t === "dict" && !op) {
        const k = temp();
        return [...lines, "let " + k + ": " + ty(to.i.type) + " = " + own(to.i, 0, true), ...writing(to.obj, () => [path(to.obj) + ".insert(" + (to.i.type === STRING ? "move " : "") + k + ", " + v + ")"])];
      }
      return [...lines, ...writing(to, () => [op && to.type === STRING ? path(to) + ".push(" + v + ")" : path(to) + " " + op + "= " + v])];
    }
    const block = body => "{\n" + indent(body.flatMap(statement).join("\n")) + "\n}";
    let steps = [];
    const head = c => c.k === "lit" && c.v ? "loop" : "while " + own(c, 1);
    function loop(head, s, tail = []) {
      steps.push(tail);
      const inner = [...s.body.flatMap(statement), ...(ends(s.body) ? [] : tail)];
      steps.pop();
      return head + " {\n" + indent(inner.join("\n")) + "\n}";
    }
    const ends = body => body.length > 0 && ["return", "break", "continue"].includes(body.at(-1).k);
    function statement(s) {
      switch (s.k) {
        case "let": return ["let " + local(s.b) + ": " + ty(s.b.type) + " = " + own(s.e, 0, true)];
        case "set": return set(s);
        case "do": {
          const e = s.e;
          if (e.k !== "builtin" || !e.mutates) return [own(e)];
          const lines = [];
          for (const a of e.args) if (!simple(a) || a.type === STRING) {
            const t = temp();
            lines.push("let " + t + ": " + ty(a.type) + " = " + own(a, 0, true));
            a.hoisted = e.op === "list.Add" && (!copies(a.type) || a.type === STRING) ? "move " + t : t;
          }
          return [...lines, ...writing(e.obj, () => [own(e)])];
        }
        case "block": return s.body.flatMap(statement);
        case "if": return ["if " + own(s.c, 1) + " " + block(s.then) + (!s.other ? "" : " else " + (s.other.length === 1 && s.other[0].k === "if" ? statement(s.other[0])[0] : block(s.other)))];
        case "while": return [loop(head(s.c), s)];
        case "for": return [...(s.init ? statement(s.init) : []), loop(head(s.c), s, s.step ? statement(s.step) : [])];
        case "foreach": {
          if (s.place) return [loop("for " + local(s.b) + " in " + path(s.e), s)];
          const list = temp();
          return ["let " + list + ": " + ty(s.e.type) + " = " + own(s.e), loop("for " + local(s.b) + " in " + list, s)];
        }
        case "return": return [s.e ? "return " + own(s.e, 1, true) : "return"];
        case "break": return ["break"];
        case "continue": return [...steps.at(-1), "continue"];
      }
      throw Error("Unhandled " + s.k);
    }
    const row = f => io.has(f) ? " needs { std.sys.Stdio }" : "";
    const out = ["// Made by Tetnus.\nnamespace tetnus_app"];
    for (const s of program.structs) out.push("struct " + nm(s.out) + " {\n" + indent([...s.fields].map(([n, t]) => nm(n) + ": " + ty(t)).join("\n")) + "\n}");
    const globals = program.globals.map(g => "const " + nm(g.out) + ": " + ty(g.type) + " = " + (g.type === STRING ? str(g.value.v) : own(g.value, 0, true)));
    if (globals.length) out.push(globals.join("\n"));
    for (const f of program.functions) {
      begin();
      if (f.shot) {
        const body = f.body.flatMap(statement).join("\n");
        out.push("test " + str(f.name) + " {\n" + indent(io.has(f) ? "provide { std.sys.Stdio.Null } {\n" + indent(body) + "\n}" : body) + "\n}");
        continue;
      }
      const first = [], params = f.params.map((p, i) => {
        const b = f.bindings[i], n = local(b);
        if (p.how === "ref") return "mut " + n + ": " + ty(p.type);
        if (p.how === "in" || (copies(p.type) && !b.writes.length) || (p.type.key === "Dose" && !b.writes.length)) return n + ": " + ty(p.type);
        const arg = "tet_p" + i;
        first.push("let " + n + ": " + ty(p.type) + " = " + (p.type === STRING ? arg + ".clone()" : copies(p.type) || p.type.key === "Dose" ? arg : "move " + arg));
        return (copies(p.type) || p.type.key === "Dose" ? "" : "move ") + arg + ": " + ty(p.type);
      });
      const body = f.body.flatMap(statement);
      out.push("fn " + nm(f.out) + "(" + params.join(", ") + ")" + (f.returns === VOID ? "" : " -> " + ty(f.returns)) + row(f) + " {\n" + indent([...first, ...body].join("\n")) + "\n}");
    }
    begin();
    if (program.main) out.push("pub fn main()" + row(program.main) + " " + block(program.main.body));
    else out.push("pub fn main()" + (program.entry ? row(program.entry) + " {\n    " + nm(program.entry.out) + "()\n}" : " {}"));
    for (const h of Object.keys(HELPERS)) if (helpers.has(h)) out.push(HELPERS[h]);
    return out.join("\n\n") + "\n";
  }
  const NEEDS = {substring: ["length", "need", "offset"], replace: ["need"], split: ["need"], parse_i32: ["parse_i64", "i64_to_i32", "need"], parse_i64: ["need"], i64_to_i32: ["need"], f64_to_i32: ["need"], f64_to_i64: ["need"], remove: ["need"], at: ["need"], take: ["need"]};
  const HELPERS = {
    need: "// Stops the program when `ok` is false.\nfn tet_need(ok: bool) requires ok {}",
    write: "fn tet_write(s: str) needs { std.sys.Stdio } {\n    let _ = try std.sys.Stdio.write_out(s)\n}",
    read: `fn tet_read() -> str needs { std.sys.Stdio } {
    try { std.sys.Stdio.read_all_bytes(std.u64.MAX)?.to_str()? } catch { _ => "" }
}`,
    bool: 'fn tet_bool(b: bool) -> str { if b { "True" } else { "False" } }',
    double: `// The shortest digits that read back as the same number, never with an exponent.
fn tet_double(n: f64) -> str {
    let s: str = "$n"
    if s == "inf" { return "Infinity" }
    if s == "-inf" { return "-Infinity" }
    if s.ends_with(".0") { return s[0..s.len() - 2].clone() }
    let e: u64 = s.find("e") ?? s.len()
    if e == s.len() { return s }
    let power: i64 = std.num.parse_i64(s[e + 1..s.len()].clone().replace("+", "")) ?? 0
    let sign: str = if s.starts_with("-") { "-" } else { "" }
    let head: str = s[sign.len()..e].clone()
    let dot: u64 = head.find(".") ?? head.len()
    let digits: str = head.replace(".", "")
    if dot < head.len() && head.ends_with(".0") { digits = head[0..dot].clone() }
    let out: str = sign.clone()
    let point: i64 = dot.to_i64() + power
    if point <= 0 {
        out.push("0.")
        for _ in point..0i64 { out.push("0") }
        out.push(digits)
    } else {
        out.push(digits)
        for _ in digits.len().to_i64()..point { out.push("0") }
    }
    out
}`,
    abs_i32: "fn tet_abs_i32(n: i32) -> i32 { if n < 0 { -n } else { n } }",
    abs_i64: "fn tet_abs_i64(n: i64) -> i64 { if n < 0 { -n } else { n } }",
    i64_to_i32: "fn tet_i64_to_i32(n: i64) -> i32 {\n    tet_need(n >= -2147483648 && n <= 2147483647)\n    n.to_i32()\n}",
    f64_to_i32: "fn tet_f64_to_i32(n: f64) -> i32 {\n    let whole: f64 = std.f64.trunc(n)\n    tet_need(whole >= -2147483648.0 && whole < 2147483648.0)\n    whole.to_i32()\n}",
    f64_to_i64: "fn tet_f64_to_i64(n: f64) -> i64 {\n    let whole: f64 = std.f64.trunc(n)\n    tet_need(whole >= -9223372036854775808.0 && whole < 9223372036854775808.0)\n    whole.to_i64()\n}",
    at: `fn tet_at<K: std.Ord, V>(d: std.BTreeMap<K, V>, k: K) -> view V {
    tet_need(d.contains(k))
    let .Some(v) = d.get_view(k) else { return tet_at(d, k) }
    v
}`,
    take: `fn tet_take<K: std.Ord, V>(mut d: std.BTreeMap<K, V>, k: K) -> V {
    tet_need(d.contains(k))
    let .Some(v) = d.remove(k) else { return tet_take(mut d, k) }
    move v
}`,
    remove: `fn tet_remove<T>(mut xs: Vec<T>, i: i32) {
    tet_need(i >= 0 && i.to_u64() < xs.len())
    let _ = try xs.remove(i.to_u64())
}`,
    length: "fn tet_length(s: str) -> i32 {\n    let n: i32 = 0\n    for _ in s.chars() { n += 1 }\n    n\n}",
    offset: `// The byte where character number \`n\` starts.
fn tet_offset(s: str, n: i32) -> u64 {
    let at: u64 = 0
    let left: i32 = n
    while left > 0 && at < s.len() {
        at += std.text.decode_char(s, at).len
        left -= 1
    }
    at
}`,
    substring: `fn tet_substring(s: str, from: i32, count: i32) -> str {
    tet_need(from >= 0 && count >= 0 && from.to_i64() + count.to_i64() <= tet_length(s).to_i64())
    s[tet_offset(s, from)..tet_offset(s, from + count)].clone()
}`,
    replace: "fn tet_replace(s: str, from: str, to: str) -> str {\n    tet_need(!from.is_empty())\n    s.replace(from, to)\n}",
    split: "fn tet_split(s: str, by: str) -> Vec<str> {\n    tet_need(!by.is_empty())\n    s.split(by)\n}",
    trim: `fn tet_trim(s: str) -> str {
    let a: u64 = 0
    let b: u64 = s.len()
    while a < b && tet_blank(s.byte(a)) { a += 1 }
    while b > a && tet_blank(s.byte(b - 1)) { b -= 1 }
    s[a..b].clone()
}
fn tet_blank(c: u8) -> bool { c == ' ' || c == '\\t' || c == '\\r' || c == '\\n' }`,
    parse_i64: `fn tet_parse_i64(s: str) -> i64 {
    let from: u64 = if s.starts_with("-") || s.starts_with("+") { 1 } else { 0 }
    tet_need(s.len() > from)
    let n: i64 = 0
    for i in from..s.len() {
        let c: u8 = s.byte(i)
        tet_need(c >= '0' && c <= '9')
        n = n * 10 - (c - '0').to_i64()
    }
    if s.starts_with("-") { n } else { -n }
}`,
    parse_i32: "fn tet_parse_i32(s: str) -> i32 { tet_i64_to_i32(tet_parse_i64(s)) }"
  };
  T.blood = blood;
})(globalThis.Tetnus);
