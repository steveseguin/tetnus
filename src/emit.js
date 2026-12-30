// Backends. Each takes a checked program and returns source text.
(function (T) {
  "use strict";
  const {types: {INT, LONG, DOUBLE, BOOL, STRING, VOID, copies}, isPlace} = T;
  const indent = text => text.replace(/^(?=.)/gm, "    ");
  const simple = e => e.k === "lit" || e.k === "global" || (e.k === "var" && !e.dose) || (e.k === "field" && simple(e.obj));
  const pathOf = e => e.obj ? [...pathOf(e.obj), e] : [e];
  const indexes = e => pathOf(e).filter(p => p.k === "index");
  const root = e => pathOf(e)[0];
  const mentions = (e, b) => e && typeof e === "object" && (e.k === "var" ? e.b === b :
    [e.obj, e.i, e.l, e.r, e.e, e.c, e.a, e.k === "cond" && e.b, ...(e.args || []).map(a => a.e && a.how ? a.e : a), ...(e.parts || []), ...(e.items || []), ...(e.fields || []).map(f => f[1])].some(x => x?.k && mentions(x, b)));
  const calls = e => e && typeof e === "object" && (e.k === "call" || [e.obj, e.i, e.l, e.r, e.e, e.c, e.a, e.k === "cond" && e.b, ...(e.args || []).map(a => a.how ? a.e : a),
    ...(e.parts || []), ...(e.items || []), ...(e.fields || []).map(f => f[1])].some(x => x?.k && calls(x)));
  const quote = s => '"' + s.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  const LEVEL = {"||": 1, "&&": 2, "==": 3, "!=": 3, "<": 3, ">": 3, "<=": 3, ">=": 3, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6};
  const point = v => (Object.is(v, -0) ? "-0" : String(v)).replace(/^(-?\d+)$/, "$1.0").replace(/^(-?\d+)e/, "$1.0e").replace("e+", "e");
  // Walks a loop body for something that targets this loop, such as continue.
  const finds = (body, test) => body.some(s => test(s) || finds([...(s.body || []), ...(s.then || []), ...(s.other || [])], test));
  const writtenIn = (b, loop) => b.writes.some(w => w.includes(loop));

  // ---- Rust ----
  function rust(program) {
    const RESERVED = new Set(("as async await box break const continue crate dyn else enum extern false final fn for gen if impl in let loop macro match mod move mut override priv pub ref return self Self static struct super trait true try type typeof union unsafe unsized use virtual where while yield abstract become do main " +
      "String Vec BTreeMap Mutex LazyLock Option Some None Result Ok Err Box Clone Debug std i32 i64 f64 bool usize str vec println print format assert assert_eq").split(" "));
    const nm = n => RESERVED.has(n) ? "tet_" + n : n;
    const helpers = new Set(), use = h => { helpers.add(h); return "tet_" + h; };
    const ty = t => t === INT ? "i32" : t === LONG ? "i64" : t === DOUBLE ? "f64" : t === BOOL ? "bool" : t === STRING ? "String" :
      t.t === "list" ? "Vec<" + ty(t.item) + ">" : t.t === "dict" ? (helpers.add("map"), "BTreeMap<" + ty(t.k) + ", " + ty(t.v) + ">") : t.t === "struct" ? nm(t.struct.out) : "i32";
    const str = s => quote(s).replace(/[\0-\x1f\x7f]/g, c => "\\u{" + c.charCodeAt(0).toString(16) + "}") + '"';
    const byRef = b => b.owned ? false : ["ref", "in", "lock"].includes(b.mode) || (b.mode === "each" && b.type === STRING);
    const local = b => b.mode === "lock" ? "tet_lock_" + b.name : nm(b.name);
    let labels = new Map();

    // Each expression is [code, precedence]; 0 always needs brackets inside anything else.
    const wrap = ([code, p], min) => p < min ? "(" + code + ")" : code;
    const own = (e, min = 0) => wrap(value(e), min);
    const index = i => i.k === "lit" && i.v >= 0 ? String(i.v) : own(i, 7) + " as usize";
    const key = i => i.type === STRING ? text(i) : "&" + own(i, 8);
    // A path that can take a . or [ after it.
    function path(e, change) {
      if (e.k === "var") return local(e.b);
      if (e.k === "global" && e.type === STRING) return nm(e.g.out);
      if (e.k === "lit" && e.type === STRING) return str(e.v);
      if (e.k === "field") return path(e.obj, change) + "." + nm(e.name);
      if (e.k === "index") {
        if (e.obj.type.t === "list") return path(e.obj, change) + "[" + (e.hoisted || index(e.i)) + "]";
        return change ? path(e.obj, true) + ".get_mut(" + (e.hoisted || key(e.i)) + ").unwrap()" : path(e.obj) + "[" + key(e.i) + "]";
      }
      return own(e, 9);
    }
    // As &str.
    function text(e) {
      if (e.k === "lit") return str(e.v);
      if (e.k === "global") return nm(e.g.out);
      return path(e) + ".as_str()";
    }
    function hole(e) {
      return e.type === STRING ? (isPlace(e) ? path(e) : own(e)) : e.type === DOUBLE ? use("double") + "(" + own(e) + ")" : e.type === BOOL ? use("bool") + "(" + own(e) + ")" : own(e);
    }
    function formatted(e) {
      if (e.k === "lit" && e.type === STRING) return str(e.v).replace(/\\u\{\w+\}|[{}]/g, m => m.length > 1 ? m : m + m);
      if (e.k !== "text") return '"{}", ' + hole(e);
      const pattern = e.parts.map((p, i) => i % 2 ? "\u0001" : p).join("");
      return str(pattern).replace(/\\u\{1\}/g, "\u0001").replace(/\\u\{\w+\}|[{}]/g, m => m.length > 1 ? m : m + m).replace(/\u0001/g, "{}") +
        e.parts.filter((_, i) => i % 2).map(p => ", " + hole(p)).join("");
    }
    function value(e) {
      switch (e.k) {
        case "lit":
          if (e.type === STRING) return [str(e.v) + ".to_string()", 9];
          if (e.type === BOOL) return [String(e.v), 9];
          return [e.type === DOUBLE ? point(e.v) : e.v + (e.type === LONG ? "i64" : ""), e.v < 0 || Object.is(e.v, -0) ? 8 : 9];
        case "global": return [nm(e.g.out) + (e.type === STRING ? ".to_string()" : ""), 9];
        case "var":
          if (e.type === STRING && !(e.b.mode === "val" && false)) return [local(e.b) + ".clone()", 9];
          return byRef(e.b) ? ["*" + local(e.b), 8] : [local(e.b), 9];
        case "field": case "index": return [path(e) + (e.type === STRING && isPlace(e) ? ".clone()" : ""), 9];
        case "clone": return e.e.dose || copies(e.e.type) ? value({...e.e, dose: false}) : [path(e.e) + ".clone()", 9];
        case "text": return ["format!(" + formatted(e) + ")", 9];
        case "cond": return ["if " + own(e.c) + " { " + own(e.a) + " } else { " + own(e.b) + " }", 0];
        case "un": return [e.op + own(e.e, 8), 8];
        case "cast": {
          const from = e.e.type;
          if (from === INT) return [(e.type === LONG ? "i64" : "f64") + "::from(" + own(e.e) + ")", 9];
          if (from === LONG) return e.type === DOUBLE ? [own(e.e, 8) + " as f64", 0] : ["i32::try_from(" + own(e.e) + ').expect("This number doesn\'t fit in int")', 9];
          return [use(e.type === INT ? "to_i32" : "to_i64") + "(" + own(e.e) + ")", 9];
        }
        case "bin": {
          const p = LEVEL[e.op];
          if (e.l.type === STRING) return [text(e.l) + " " + e.op + " " + text(e.r), p];
          return [own(e.l, p === 3 ? 4 : p) + " " + e.op + " " + own(e.r, p + 1), p];
        }
        case "shot":
          if (e.e.k === "bin" && e.e.op === "==") {
            const side = x => x.type === STRING ? text(x) : own(x);
            return ["assert_eq!(" + side(e.e.l) + ", " + side(e.e.r) + ")", 9];
          }
          return ["assert!(" + own(e.e) + ")", 9];
        case "new":
          if (e.fields) return [nm(e.type.struct.out) + " { " + e.fields.map(([n, x]) => nm(n) + ": " + own(x)).join(", ") + " }", 0];
          return [e.type.t === "dict" ? "BTreeMap::new()" : e.items.length ? "vec![" + e.items.map(x => own(x)).join(", ") + "]" : "Vec::new()", 9];
        case "call": return [nm(e.fn.out) + "(" + e.args.map(argument).join(", ") + ")", 9];
        case "builtin": return builtin(e);
      }
      throw Error("Unhandled " + e.k);
    }
    function argument({how, e}) {
      if (how === "value") return own(e);
      const m = how === "ref" ? "&mut " : "&";
      if (e.k !== "var") return m + (isPlace(e) ? path(e, how === "ref") : own(e, 8));
      if (!byRef(e.b)) return m + local(e.b);
      return e.b.mode === "lock" || (how === "in" && e.b.mode === "ref") ? m + "*" + local(e.b) : local(e.b);
    }
    function builtin(e) {
      const [a, b] = e.args, o = e.obj && (() => path(e.obj, e.mutates));
      const cast = code => [code + " as i32", 0];
      switch (e.op) {
        case "Console.WriteLine": return ["println!(" + (a.k === "lit" && a.v === "" ? "" : formatted(a)) + ")", 9];
        case "Console.Write": return ["print!(" + formatted(a) + ")", 9];
        case "Console.ReadToEnd": return [use("read") + "()", 9];
        case "Math.Max": case "Math.Min": return ["std::cmp::" + e.op.slice(5).toLowerCase() + "(" + own(a) + ", " + own(b) + ")", 9];
        case "Math.Abs": case "Math.Sqrt": case "Math.Floor": return [ty(e.type) + "::" + e.op.slice(5).toLowerCase() + "(" + own(a) + ")", 9];
        case "int.Parse": case "long.Parse": return [text(a) + ".parse::<" + ty(e.type) + '>().expect("This isn\'t a whole number that fits")', 9];
        case "Parallel.Invoke": return [use("invoke") + "(&[" + e.fns.map(f => nm(f.out)).join(", ") + "])", 9];
        case "Parallel.For": return [use("each") + "(" + own(a) + ", " + own(b) + ", " + nm(e.fns[0].out) + ")", 9];
        case "list.Count": case "dict.Count": return cast(o() + ".len()");
        case "list.Add": return [o() + ".push(" + (a.hoisted || own(a)) + ")", 9];
        case "list.RemoveAt": return [o() + ".remove(" + (a.hoisted ? a.hoisted + " as usize" : index(a)) + ")", 9];
        case "list.Clear": case "dict.Clear": return [o() + ".clear()", 9];
        case "list.Sort": return [o() + ".sort()", 9];
        case "list.Reverse": return [o() + ".reverse()", 9];
        case "list.Contains": return a.type === STRING ? [o() + ".iter().any(|x| x.as_str() == " + text(a) + ")", 9] : [o() + ".contains(&" + own(a, 8) + ")", 9];
        case "dict.Keys": return [o() + ".keys().cloned().collect::<Vec<_>>()", 9];
        case "dict.ContainsKey": return [o() + ".contains_key(" + key(a) + ")", 9];
        case "dict.Remove": return [o() + ".remove(" + (a.hoisted ? "&" + a.hoisted : key(a)) + ")", 9];
        case "string.Length": return cast(o() + ".chars().count()");
        case "string.Substring": return [use("substring") + "(" + text(e.obj) + ", " + own(a) + ", " + own(b) + ")", 9];
        case "string.Contains": return [o() + ".contains(" + text(a) + ")", 9];
        case "string.StartsWith": return [o() + ".starts_with(" + text(a) + ")", 9];
        case "string.EndsWith": return [o() + ".ends_with(" + text(a) + ")", 9];
        case "string.Replace": return [use("replace") + "(" + text(e.obj) + ", " + text(a) + ", " + text(b) + ")", 9];
        case "string.Split": return [use("split") + "(" + text(e.obj) + ", " + text(a) + ")", 9];
        case "string.Trim": return [o() + ".trim_matches([' ', '\\t', '\\r', '\\n']).to_string()", 9];
        case "string.ToUpper": return [o() + ".to_ascii_uppercase()", 9];
        case "string.ToLower": return [o() + ".to_ascii_lowercase()", 9];
      }
      throw Error("Unhandled " + e.op);
    }
    // Borrow rules need some subexpressions worked out before a write starts.
    function hoist(target, args) {
      const ix = indexes(target), b = root(target).b, tight = b.mode === "lock" || ix.length > 1 || (ix.length && target.k !== "index") || ix.some(x => x.obj.type.t === "dict"), lets = [];
      const put = (e, code) => { e.hoisted = "tet_" + lets.length; lets.push("let " + e.hoisted + " = " + code + ";"); };
      for (const a of args) if (!simple(a) && (tight || ix.length)) put(a, own(a));
      if (tight) for (const x of ix) if (!simple(x.i)) {
        put(x, x.obj.type.t === "list" ? index(x.i) : own(x.i));
        if (x.obj.type.t === "dict") x.hoisted = "&" + x.hoisted;
      }
      return lets;
    }
    const braces = (lets, line) => lets.length ? "{\n" + indent([...lets, line].join("\n")) + "\n}" : line;
    function set(s) {
      const {to, e, op} = s, last = to.k === "index" && to.obj.type.t === "dict", stringy = op && to.type === STRING;
      const v = stringy ? (e.type === STRING && !mentions(e, root(to).b) && !indexes(to).length ? {code: text(e)} : {lift: e.type === STRING ? own(e) : 'format!("{}", ' + hole(e) + ")"}) : {code: own(e)};
      const lets = [];
      if (last && !op && !(simple(e) || simple(to.i))) lets.push("let tet_v = " + own(e) + ";"), v.code = "tet_v";
      if (v.lift) lets.push("let tet_v = " + v.lift + ";"), v.code = "&tet_v";
      const more = hoist(to, []);
      if (more.length && !lets.length) lets.push("let tet_v = " + v.code + ";"), v.code = "tet_v";
      lets.push(...more);
      let line;
      if (stringy) line = path(to, true) + ".push_str(" + v.code + ");";
      else if (last && !op) line = path(to.obj, true) + ".insert(" + (to.hoisted ? to.hoisted.slice(1) : own(to.i)) + ", " + v.code + ");";
      else line = (to.k === "var" ? byRef(to.b) : last) ? "*" + path(to, true) + " " + op + "= " + v.code + ";" : path(to, true) + " " + op + "= " + v.code + ";";
      return braces(lets, line);
    }
    const block = body => "{\n" + indent(body.map(statement).join("\n")) + "\n}";
    const declare = b => (b.writes.length ? "mut " : "") + local(b);
    function counted(s) {
      // for (int i = a; i < b; i++) becomes a range when neither i nor b changes inside.
      const {init, c, step} = s;
      if (init?.k !== "let" || init.b.type !== INT || c.k !== "bin" || c.op !== "<" || c.l.k !== "var" || c.l.b !== init.b) return null;
      if (step?.k !== "set" || step.op !== "+" || step.to.k !== "var" || step.to.b !== init.b || step.e.k !== "lit" || step.e.v !== 1 || init.b.writes.length !== 1) return null;
      const limit = c.r, fixed = e => e.k === "lit" || e.k === "global" || (e.k === "var" && e.b.mode !== "lock" && !writtenIn(e.b, s)) ||
        (e.k === "field" && fixed(e.obj)) || (e.k === "builtin" && ["list.Count", "dict.Count", "string.Length"].includes(e.op) && isPlace(e.obj) && fixed(e.obj));
      return fixed(limit) && !finds(s.body, x => x.k === "set" && x.to.k === "var" && x.to.b === init.b) ? limit : null;
    }
    function loop(s, head, tail) {
      const skips = tail && finds(s.body, x => x.k === "continue" && T.sameLoop(x.loop, s));
      if (!skips) return head + " {\n" + indent([...s.body.map(statement), ...(tail ? [tail] : [])].join("\n")) + "\n}";
      const n = labels.size;
      labels.set(s, n);
      return "'loop" + n + ": " + head + " {\n" + indent("'pass" + n + ": " + block(s.body) + "\n" + tail) + "\n}";
    }
    const labelled = l => [...labels].find(([s]) => T.sameLoop(l, s))?.[1];
    function statement(s) {
      switch (s.k) {
        case "let": return "let " + declare(s.b) + ": " + ty(s.b.type) + " = " + own(s.e) + ";";
        case "set": return set(s);
        case "do": {
          const lets = s.e.k === "builtin" && s.e.mutates ? hoist(s.e.obj, s.e.args) : [];
          return braces(lets, own(s.e) + ";");
        }
        case "block": return block(s.body);
        case "if": return "if " + own(s.c) + " " + block(s.then) + (!s.other ? "" : " else " + (s.other.length === 1 && s.other[0].k === "if" ? statement(s.other[0]) : block(s.other)));
        case "while": return loop(s, s.c.k === "lit" && s.c.v ? "loop" : "while " + own(s.c));
        case "for": {
          const limit = counted(s);
          if (limit) return loop(s, "for " + nm(s.init.b.name) + " in " + own(s.init.e, 7) + ".." + own(limit, 7));
          const body = loop(s, s.c.k === "lit" && s.c.v ? "loop" : "while " + own(s.c), s.step && statement(s.step));
          return s.init ? "{\n" + indent(statement(s.init) + "\n" + body) + "\n}" : body;
        }
        case "foreach": {
          s.b.owned = !s.place;
          const plain = copies(s.b.type) && s.b.type !== STRING;
          return loop(s, "for " + (s.place && plain ? "&" : "") + nm(s.b.name) + " in " + (s.place ? path(s.e) + ".iter()" : own(s.e, 1)));
        }
        case "lock": return "{\n" + indent("let mut " + local(s.b) + " = " + nm(s.g.out) + ".lock().unwrap();\n" + s.body.map(statement).join("\n")) + "\n}";
        case "return": return s.e ? "return " + own(s.e) + ";" : "return;";
        case "break": case "continue": {
          const n = labelled(s.loop);
          return n === undefined ? s.k + ";" : "break 'loop".replace("loop", s.k === "break" ? "loop" : "pass") + n + ";";
        }
      }
      throw Error("Unhandled " + s.k);
    }
    const fn = f => {
      labels = new Map();
      const params = f.params.map((p, i) => p.how === "value" ? declare(f.bindings[i]) + ": " + ty(p.type) : nm(p.name) + ": &" + (p.how === "ref" ? "mut " : "") + ty(p.type));
      return (f.shot ? "#[test]\n" : "") + "fn " + nm(f.out) + "(" + params.join(", ") + ")" + (f.returns === VOID ? "" : " -> " + ty(f.returns)) + " " + block(f.body);
    };
    const parts = [];
    for (const s of program.structs) parts.push("#[derive(Clone, Debug)]\nstruct " + nm(s.out) + " {\n" + indent([...s.fields].map(([n, t]) => nm(n) + ": " + ty(t) + ",").join("\n")) + "\n}");
    const globals = program.globals.map(g => {
      if (g.kind !== "shared") return "const " + nm(g.out) + ": " + (g.type === STRING ? "&str = " + str(g.value.v) : ty(g.type) + " = " + own(g.value)) + ";";
      helpers.add("mutex");
      const flat = copies(g.type) && g.type !== STRING, made = "Mutex::new(" + own(g.value) + ")";
      if (!flat) helpers.add("lazy");
      return "static " + nm(g.out) + ": " + (flat ? "Mutex<" + ty(g.type) + "> = " + made : "LazyLock<Mutex<" + ty(g.type) + ">> = LazyLock::new(|| " + made + ")") + ";";
    });
    if (globals.length) parts.push(globals.join("\n"));
    for (const f of program.functions) parts.push(fn(f));
    parts.push(program.main ? (labels = new Map(), "fn main() " + block(program.main.body)) : "fn main() {" + (program.entry ? "\n    " + nm(program.entry.out) + "();\n" : "") + "}");
    for (const h of Object.keys(RUST)) if (helpers.has(h)) parts.push(RUST[h]);
    const uses = [helpers.has("map") && "use std::collections::BTreeMap;", (helpers.has("mutex")) && "use std::sync::" + (helpers.has("lazy") ? "{LazyLock, Mutex}" : "Mutex") + ";"].filter(Boolean);
    return "// Made by Tetnus. Compile with -C overflow-checks=on, or optimized builds will let integers wrap.\n" +
      "#![allow(unused, non_snake_case, non_camel_case_types, non_upper_case_globals, arithmetic_overflow, unconditional_panic)]\n" + uses.map(u => u + "\n").join("") + "\n" + parts.join("\n\n") + "\n";
  }
  const RUST = {
    bool: `fn tet_bool(b: bool) -> &'static str {
    if b { "True" } else { "False" }
}`,
    double: `fn tet_double(n: f64) -> String {
    if n.is_infinite() { if n > 0.0 { "Infinity" } else { "-Infinity" }.to_string() } else { n.to_string() }
}`,
    to_i32: `fn tet_to_i32(n: f64) -> i32 {
    let n = n.trunc();
    assert!(n >= -2147483648.0 && n < 2147483648.0, "This number doesn't fit in int");
    n as i32
}`,
    to_i64: `fn tet_to_i64(n: f64) -> i64 {
    let n = n.trunc();
    assert!(n >= -9223372036854775808.0 && n < 9223372036854775808.0, "This number doesn't fit in long");
    n as i64
}`,
    read: `fn tet_read() -> String {
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut std::io::stdin(), &mut bytes).expect("Can't read input");
    String::from_utf8_lossy(&bytes).into_owned()
}`,
    substring: `fn tet_substring(s: &str, from: i32, count: i32) -> String {
    let total = s.chars().count() as i64;
    assert!(from >= 0 && count >= 0 && from as i64 + count as i64 <= total, "Substring is outside the text");
    s.chars().skip(from as usize).take(count as usize).collect()
}`,
    replace: `fn tet_replace(s: &str, from: &str, to: &str) -> String {
    assert!(!from.is_empty(), "Replace needs something to look for");
    s.replace(from, to)
}`,
    split: `fn tet_split(s: &str, by: &str) -> Vec<String> {
    assert!(!by.is_empty(), "Split needs a separator");
    s.split(by).map(str::to_string).collect()
}`,
    invoke: `fn tet_invoke(jobs: &[fn()]) {
    if cfg!(target_family = "wasm") {
        return jobs.iter().for_each(|job| job());
    }
    std::thread::scope(|s| jobs.iter().for_each(|job| { s.spawn(job); }));
}`,
    each: `fn tet_each(from: i32, to: i32, job: fn(i32)) {
    if cfg!(target_family = "wasm") {
        return (from..to).for_each(job);
    }
    let next = std::sync::atomic::AtomicI64::new(from as i64);
    let width = std::thread::available_parallelism().map_or(1, |n| n.get());
    std::thread::scope(|s| {
        for _ in 0..width {
            s.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if i >= to as i64 { break; }
                job(i as i32);
            });
        }
    });
}`
  };

  // ---- C# ----
  function csharp(program) {
    const RESERVED = new Set(("abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while " +
      "Main tet Program Clone Console Math Parallel List SortedDictionary CollectionsMarshal Equals GetHashCode GetType ToString Finalize MemberwiseClone ReferenceEquals").split(" "));
    const nm = n => RESERVED.has(n) ? "tet_" + n : n;
    const helpers = new Set(), use = h => { helpers.add(h); return "tet." + h; };
    const ty = t => t.t === "list" ? "List<" + ty(t.item) + ">" : t.t === "dict" ? "SortedDictionary<" + ty(t.k) + ", " + ty(t.v) + ">" : t.t === "struct" ? nm(t.struct.out) : t.key === "Dose" ? "int" : t.key;
    const str = s => quote(s).replace(/[\0-\x1f\x7f]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + '"';
    const wrap = ([code, p], min) => p < min ? "(" + code + ")" : code;
    const own = (e, min = 0) => wrap(value(e), min);
    const target = e => e.k === "global" ? nm(e.g.out) : own(e, 9);
    const order = () => use("Order");
    function copy(code, t, depth = 0) {
      if (copies(t)) return code;
      if (t.t === "struct") return code + ".Clone()";
      const x = "x" + depth;
      if (t.t === "list") return copies(t.item) ? "new " + ty(t) + "(" + code + ")" : code + ".ConvertAll(" + x + " => " + copy(x, t.item, depth + 1) + ")";
      return use("Copy") + "(" + code + ", " + x + " => " + copy(x, t.v, depth + 1) + ")";
    }
    function value(e) {
      switch (e.k) {
        case "lit": return [e.type === STRING ? str(e.v) : e.type === DOUBLE ? point(e.v) : e.v + (e.type === LONG ? "L" : ""), e.v < 0 || Object.is(e.v, -0) ? 8 : 9];
        case "global": return [nm(e.g.out), 9];
        case "var": return [e.b.mode === "lock" ? nm(e.b.g.out) : nm(e.b.name), 9];
        case "field": return [target(e.obj) + "." + nm(e.name), 9];
        case "index": return [target(e.obj) + "[" + own(e.i) + "]", 9];
        case "clone": return copies(e.e.type) ? value(e.e) : [copy(target(e.e), e.e.type), 9];
        case "text": {
          const parts = e.parts.map((p, i) => i % 2 ? (p.type === DOUBLE ? use("Show") + "(" + own(p) + ")" : own(p, 1)) : p);
          if (parts.every((p, i) => !(i % 2) || /^[\w.()[\] +*-]+$/.test(p)))
            return ['$"' + parts.map((p, i) => i % 2 ? "{" + p + "}" : str(p).slice(1, -1).replace(/[{}]/g, "$&$&")).join("") + '"', 9];
          return ["string.Concat(" + parts.map((p, i) => i % 2 ? p : p && str(p)).filter(Boolean).map((p, _, all) => all.length === 1 ? p + ', ""' : p).join(", ") + ")", 9];
        }
        case "cond": return [own(e.c, 1) + " ? " + own(e.a, 1) + " : " + own(e.b, 1), 0];
        case "un": return [e.op + own(e.e, e.op === "-" ? 9 : 8), 8];
        case "cast": return ["(" + ty(e.type) + ")" + own(e.e, 9), 8];
        case "bin": { const p = LEVEL[e.op]; return [own(e.l, p === 3 ? 4 : p) + " " + e.op + " " + own(e.r, p + 1), p]; }
        case "shot":
          if (e.e.k === "bin" && e.e.op === "==") return [use("Shot") + "(" + own(e.e.l) + ", " + own(e.e.r) + ")", 9];
          return [use("Shot") + "(" + own(e.e) + ", true)", 9];
        case "new":
          if (e.fields) return ["new " + ty(e.type) + (e.fields.length ? " { " + e.fields.map(([n, x]) => nm(n) + " = " + own(x)).join(", ") + " }" : "()"), 9];
          if (e.type.t === "dict") return ["new " + ty(e.type) + "(" + (e.type.k === STRING ? order() : "") + ")", 9];
          return ["new " + ty(e.type) + (e.items.length ? " { " + e.items.map(x => own(x)).join(", ") + " }" : "()"), 9];
        case "call": return [nm(e.fn.out) + "(" + e.args.map(a => a.how === "ref" ? "ref " + lend(a.e) : own(a.e)).join(", ") + ")", 9];
        case "builtin": return builtin(e);
      }
      throw Error("Unhandled " + e.k);
    }
    const lend = e => e.k === "index" ? "System.Runtime.InteropServices.CollectionsMarshal.AsSpan(" + own(e.obj) + ")[" + own(e.i) + "]" : own(e);
    function builtin(e) {
      const [a, b] = e.args, o = e.obj && target(e.obj), on = (name, ...args) => [o + "." + name + "(" + args.map(x => own(x)).join(", ") + ")", 9];
      switch (e.op) {
        case "Console.WriteLine": case "Console.Write": return [e.op + "(" + (a.type === DOUBLE ? use("Show") + "(" + own(a) + ")" : own(a)) + ")", 9];
        case "Console.ReadToEnd": return ["Console.In.ReadToEnd()", 9];
        case "Math.Max": case "Math.Min": case "Math.Abs": case "Math.Sqrt": case "Math.Floor": return [e.op + "(" + e.args.map(x => own(x)).join(", ") + ")", 9];
        case "int.Parse": return ["(int)" + use("Parse") + "(" + own(a) + ", int.MinValue, int.MaxValue)", 8];
        case "long.Parse": return [use("Parse") + "(" + own(a) + ", long.MinValue, long.MaxValue)", 9];
        case "Parallel.Invoke": return ["Parallel.Invoke(" + e.fns.map(f => nm(f.out)).join(", ") + ")", 9];
        case "Parallel.For": return ["Parallel.For(" + own(a) + ", " + own(b) + ", " + nm(e.fns[0].out) + ")", 9];
        case "list.Count": case "dict.Count": return [o + ".Count", 9];
        case "list.Sort": return [o + ".Sort(" + (e.obj.type.item === STRING ? order() : "") + ")", 9];
        case "list.Add": return on("Add", a);
        case "list.RemoveAt": return on("RemoveAt", a);
        case "list.Clear": case "dict.Clear": return on("Clear");
        case "list.Reverse": return on("Reverse");
        case "list.Contains": case "string.Contains": return on("Contains", a);
        case "dict.Keys": return ["new " + ty(e.type) + "(" + o + ".Keys)", 9];
        case "dict.ContainsKey": return on("ContainsKey", a);
        case "dict.Remove": return on("Remove", a);
        case "string.Length": return [use("Length") + "(" + own(e.obj) + ")", 9];
        case "string.Substring": return [use("Substring") + "(" + own(e.obj) + ", " + own(a) + ", " + own(b) + ")", 9];
        case "string.StartsWith": case "string.EndsWith": return [o + e.op.slice(6) + "(" + own(a) + ", StringComparison.Ordinal)", 9];
        case "string.Replace": return on("Replace", a, b);
        case "string.Split": return [use("Split") + "(" + own(e.obj) + ", " + own(a) + ")", 9];
        case "string.Trim": return [o + ".Trim(' ', '\\t', '\\r', '\\n')", 9];
        case "string.ToUpper": return [use("Upper") + "(" + own(e.obj) + ")", 9];
        case "string.ToLower": return [use("Lower") + "(" + own(e.obj) + ")", 9];
      }
      throw Error("Unhandled " + e.op);
    }
    const block = body => "{\n" + indent(body.map(statement).join("\n")) + "\n}";
    const assign = s => own(s.to) + " " + s.op + "= " + (s.op && s.to.type === STRING && s.e.type === DOUBLE ? use("Show") + "(" + own(s.e) + ")" : own(s.e));
    function statement(s) {
      switch (s.k) {
        case "let": return ty(s.b.type) + " " + nm(s.b.name) + " = " + own(s.e) + ";";
        case "set":
          // Work the value out first, as the other backends do.
          if (indexes(s.to).length && calls(s.e) || (s.to.k === "index" && !simple(s.to.i) && !simple(s.e)))
            return "{\n" + indent("var tet_v = " + own(s.e) + ";\n" + own(s.to) + " " + s.op + "= " + (s.op && s.to.type === STRING && s.e.type === DOUBLE ? use("Show") + "(tet_v)" : "tet_v") + ";") + "\n}";
          return assign(s) + ";";
        case "do": return own(s.e) + ";";
        case "block": return block(s.body);
        case "if": return "if (" + own(s.c) + ")\n" + block(s.then) + (!s.other ? "" : "\nelse " + (s.other.length === 1 && s.other[0].k === "if" ? statement(s.other[0]) : "\n" + block(s.other)));
        case "while": return "while (" + own(s.c) + ")\n" + block(s.body);
        case "for": {
          const head = x => !x ? "" : x.k === "set" ? assign(x) : statement(x).slice(0, -1);
          return "for (" + head(s.init) + "; " + own(s.c) + "; " + head(s.step) + ")\n" + block(s.body);
        }
        case "foreach": return "foreach (" + ty(s.b.type) + " " + nm(s.b.name) + " in " + own(s.e) + ")\n" + block(s.body);
        case "lock": return "lock (tet_lock_" + s.g.out + ")\n" + block(s.body);
        case "return": return s.e ? "return " + own(s.e) + ";" : "return;";
        case "break": case "continue": return s.k + ";";
      }
      throw Error("Unhandled " + s.k);
    }
    // Every body is checked, so integer overflow throws.
    const body = list => "{\n" + indent("checked\n" + block(list)) + "\n}";
    const members = [];
    const globals = program.globals.flatMap(g => g.kind !== "shared" ? ["const " + ty(g.type) + " " + nm(g.out) + " = " + own(g.value) + ";"] :
      ["static " + ty(g.type) + " " + nm(g.out) + " = " + own(g.value) + ";", "static readonly object tet_lock_" + g.out + " = new object();"]);
    if (globals.length) members.push(globals.join("\n"));
    for (const f of program.functions) members.push("static " + (f.returns === VOID ? "void" : ty(f.returns)) + " " + nm(f.out) + "(" +
      f.params.map(p => (p.how === "ref" ? "ref " : "") + ty(p.type) + " " + nm(p.name)).join(", ") + ")\n" + body(f.body));
    const shots = program.functions.filter(f => f.shot);
    members.push("static void Main(string[] tet_args)\n{\n" + indent("System.Globalization.CultureInfo.DefaultThreadCurrentCulture = System.Globalization.CultureInfo.CurrentCulture = System.Globalization.CultureInfo.InvariantCulture;\n" +
      (shots.length ? 'if (tet_args.Length == 1 && tet_args[0] == "--shots")\n{\n' + indent(shots.map(f => nm(f.out) + "();").join("\n") + '\nConsole.WriteLine("' + shots.length + ' shot(s) passed");\nreturn;') + "\n}\n" : "") +
      (program.main ? "tet_Main();" : program.entry ? nm(program.entry.out) + "();" : "")) + "\n}");
    if (program.main) members.push("static void tet_Main()\n" + body(program.main.body));
    const structs = program.structs.map(s => {
      const name = nm(s.out), fields = [...s.fields];
      return "sealed class " + name + "\n{\n" + indent(fields.map(([n, t]) => "public " + ty(t) + " " + nm(n) + ";").join("\n") + "\npublic " + name + " Clone() => new " + name + "()" +
        (fields.length ? " { " + fields.map(([n, t]) => nm(n) + " = " + copy("this." + nm(n), t)).join(", ") + " }" : "") + ";") + "\n}";
    });
    const extra = Object.keys(CSHARP).filter(h => helpers.has(h)).map(h => CSHARP[h]);
    return "// Made by Tetnus. Needs .NET 8 or newer.\n#nullable disable\nusing System;\nusing System.Collections.Generic;\nusing System.Linq;\nusing System.Threading.Tasks;\n\n" +
      [...structs, "static class Program\n{\n" + indent(members.join("\n\n")) + "\n}", ...(extra.length ? ["static class tet\n{\n" + indent(extra.join("\n\n")) + "\n}"] : [])].join("\n\n") + "\n";
  }
  const CSHARP = {
    Shot: `public static void Shot<T>(T got, T expected)
{
    if (!EqualityComparer<T>.Default.Equals(got, expected)) throw new Exception($"Shot failed: got {got}, expected {expected}");
}`,
    Show: `public static string Show(double n)
{
    string s = n.ToString("R", System.Globalization.CultureInfo.InvariantCulture);
    int e = s.IndexOf('E');
    if (e < 0) return s;
    string sign = s[0] == '-' ? "-" : "", head = s.Substring(sign.Length, e - sign.Length);
    int power = int.Parse(s.Substring(e + 1)), tail = Math.Max(head.Length - 2, 0);
    string digits = head.Replace(".", "");
    return sign + (power < 0 ? "0." + new string('0', -power - 1) + digits : digits + new string('0', power - tail));
}`,
    Order: `public static readonly Comparer<string> Order = Comparer<string>.Create((a, b) =>
{
    var x = a.EnumerateRunes().ToArray();
    var y = b.EnumerateRunes().ToArray();
    for (int i = 0; i < x.Length && i < y.Length; i++) if (x[i] != y[i]) return x[i].CompareTo(y[i]);
    return x.Length.CompareTo(y.Length);
});`,
    Copy: `public static SortedDictionary<K, V> Copy<K, V>(SortedDictionary<K, V> from, Func<V, V> copy)
{
    var to = new SortedDictionary<K, V>(from.Comparer);
    foreach (var pair in from) to[pair.Key] = copy(pair.Value);
    return to;
}`,
    Parse: `public static long Parse(string s, long low, long high)
{
    string digits = s.StartsWith('+') || s.StartsWith('-') ? s.Substring(1) : s;
    if (digits == "" || !digits.All(char.IsAsciiDigit) || !long.TryParse(s, out long n) || n < low || n > high) throw new FormatException($"\\"{s}\\" isn't a whole number that fits");
    return n;
}`,
    Length: "public static int Length(string s) => s.EnumerateRunes().Count();",
    Substring: `public static string Substring(string s, int from, int count)
{
    var runes = s.EnumerateRunes().ToArray();
    if (from < 0 || count < 0 || (long)from + count > runes.Length) throw new ArgumentOutOfRangeException(nameof(from), "Substring is outside the text");
    return string.Concat(runes.Skip(from).Take(count));
}`,
    Split: `public static List<string> Split(string s, string by)
{
    if (by == "") throw new ArgumentException("Split needs a separator");
    return new List<string>(s.Split(by));
}`,
    Upper: "public static string Upper(string s) => string.Concat(s.Select(c => char.IsAsciiLetterLower(c) ? (char)(c - 32) : c));",
    Lower: "public static string Lower(string s) => string.Concat(s.Select(c => char.IsAsciiLetterUpper(c) ? (char)(c + 32) : c));"
  };

  T.sameLoop = (a, b) => a === b;
  T.emit = (program, target) => {
    if (target === "rust") return rust(program);
    if (target === "cs") return csharp(program);
    if (target === "blood" && T.blood) return T.blood(program);
    throw Error("Unknown target " + target);
  };
})(globalThis.Tetnus);
