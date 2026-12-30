// Names, types, ownership and lock order. Annotates the tree that the interpreter and backends use.
(function (T) {
  "use strict";
  const {fail, lineOf, parse} = T;

  // Types are interned, so === compares them.
  const interned = new Map();
  function intern(key, make) {
    if (!interned.has(key)) interned.set(key, Object.freeze({key, ...make}));
    return interned.get(key);
  }
  const [INT, LONG, DOUBLE, BOOL, STRING, VOID, DOSE] =
    ["int", "long", "double", "bool", "string", "void", "Dose"].map(t => intern(t, {t}));
  const listOf = item => intern("List<" + item.key + ">", {t: "list", item});
  const dictOf = (k, v) => intern("Dictionary<" + k.key + ", " + v.key + ">", {t: "dict", k, v});
  const numeric = t => t === INT || t === LONG || t === DOUBLE;
  // These copy when used. Everything else moves.
  const copies = t => numeric(t) || t === BOOL || t === STRING;
  const PRIMITIVES = {int: INT, long: LONG, double: DOUBLE, bool: BOOL, string: STRING};

  // Built-in members: [argument types, result, mutates?]. "item", "key" and "value" come from the receiver.
  const MEMBERS = {
    list: {Add: [["item"], VOID, true], RemoveAt: [[INT], VOID, true], Clear: [[], VOID, true], Sort: [[], VOID, true],
      Reverse: [[], VOID, true], Contains: [["item"], BOOL]},
    dict: {ContainsKey: [["key"], BOOL], Remove: [["key"], VOID, true], Clear: [[], VOID, true]},
    string: {Substring: [[INT, INT], STRING], Contains: [[STRING], BOOL], StartsWith: [[STRING], BOOL], EndsWith: [[STRING], BOOL],
      Replace: [[STRING, STRING], STRING], Split: [[STRING], listOf(STRING)], Trim: [[], STRING], ToUpper: [[], STRING], ToLower: [[], STRING]}
  };

  function compile(text, options = {}) {
    const modules = new Map(), symbols = [], emitted = new Map();
    const program = {structs: [], globals: [], functions: [], main: null};

    function load(src, prefix, trail) {
      const tree = parse(src), mod = {src, prefix, names: new Map(), uses: new Map(), tree};
      modules.set(prefix, mod);
      for (const use of tree.uses) {
        if (trail.includes(use.name)) fail("Packages can't use each other in a circle: " + [...trail, use.name].join(", "), use.at);
        if (!modules.has(use.name)) {
          const found = options.load?.(use.name);
          if (found == null) fail("No package called " + use.name + ". Add it with: tetnus vaccine add " + use.name + " SOURCE", use.at);
          load({name: use.name + ".tet", text: found}, use.name, [...trail, use.name]);
        }
        mod.uses.set(use.name, modules.get(use.name));
      }
      if (prefix && tree.body.length) fail("A package can only hold functions, structs and values", tree.body[0].at);
      const declare = (kind, node, extra) => {
        const known = emitted.get((prefix && prefix + "_") + node.name);
        if (mod.names.has(node.name) || known) fail(node.name + " already declared", node.nameAt || node.at);
        if (mod.uses.has(node.name)) fail(node.name + " is the name of a package here", node.nameAt || node.at);
        const s = {kind, name: node.name, out: (prefix && prefix + "_") + node.name, mod, node, at: node.nameAt || node.at, ...extra};
        emitted.set(s.out, s);
        mod.names.set(node.name, s);
        symbols.push(s);
        return s;
      };
      for (const s of tree.structs) program.structs.push(declare("struct", s, {fields: new Map()}));
      for (const g of tree.globals) program.globals.push(declare(g.k, g));
      for (const f of tree.functions) program.functions.push(declare("function", f, {shot: f.shot, locks: [], calls: [], slots: 0}));
      return mod;
    }
    const root = load({name: "", text}, "", []);

    function resolve(mod, t, {dose, nothing} = {}) {
      if (t.list) {
        const item = resolve(mod, t.list);
        return listOf(item);
      }
      if (t.key) {
        const k = resolve(mod, t.key);
        if (![INT, LONG, STRING].includes(k)) fail("Dictionary keys must be int, long or string", t.key.at);
        return dictOf(k, resolve(mod, t.value));
      }
      if (Object.hasOwn(PRIMITIVES, t.name)) return PRIMITIVES[t.name];
      if (t.name === "void" && nothing) return VOID;
      if (t.name === "Dose") return dose ? DOSE : fail("A Dose can only be a variable or a parameter", t.at);
      const [a, b] = t.name.split("."), home = b ? mod.uses.get(a) : mod, s = home?.names.get(b || a);
      if (s?.kind !== "struct") fail("Unknown type " + t.name, t.at);
      return s.type;
    }
    for (const s of program.structs) s.type = intern("struct " + s.out + " " + symbols.indexOf(s) + " " + (compile.count = (compile.count || 0) + 1), {t: "struct", struct: s});
    for (const s of program.structs) for (const f of s.node.fields) {
      if (s.fields.has(f.name)) fail(f.name + " already declared", f.at);
      s.fields.set(f.name, resolve(s.mod, f.declared));
    }
    // A struct can hold itself in a list, but not directly.
    for (const s of program.structs) {
      const seen = new Set();
      (function visit(x) {
        for (const t of x.fields.values()) if (t.t === "struct") {
          if (t.struct === s) fail(s.name + " contains itself. Put it in a List", s.at);
          if (!seen.has(t.struct)) { seen.add(t.struct); visit(t.struct); }
        }
      })(s);
    }
    for (const f of program.functions) {
      f.returns = resolve(f.mod, f.node.returns, {nothing: true});
      f.params = f.node.params.map(p => {
        const type = resolve(f.mod, p.declared, {dose: true});
        if (type === DOSE && p.how !== "value") fail("A Dose can't be borrowed. Pass it by value", p.at);
        return {how: p.how, type, name: p.name, at: p.at};
      });
      if (f.shot && (f.params.length || f.returns !== VOID)) fail("A [Shot] takes no parameters and returns void", f.at);
    }

    // ---- Expressions ----
    let ctx;
    const describe = t => t.t === "struct" ? t.struct.name : t.t === "list" ? "List<" + describe(t.item) + ">" :
      t.t === "dict" ? "Dictionary<" + describe(t.k) + ", " + describe(t.v) + ">" : t.key;
    function lookup(name) {
      for (let i = ctx.scopes.length; i--;) if (ctx.scopes[i].has(name)) return ctx.scopes[i].get(name);
      return ctx.mod.names.get(name);
    }
    const isPlace = e => e.k === "var" || ((e.k === "field" || e.k === "index") && isPlace(e.obj));
    const rootOf = e => e.k === "var" ? e.b : e.obj && rootOf(e.obj);

    function coerce(e, type) {
      if (e.type === type || (type === DOSE && e.type === INT)) return e;
      if ((type === LONG || type === DOUBLE) && (e.type === INT || (e.type === LONG && type === DOUBLE))) {
        if (e.k === "lit" && e.type === INT) return {...e, type, v: type === LONG ? BigInt(e.v) : e.v};
        return {k: "cast", to: type.key, e, type, at: e.at};
      }
      fail("Expected " + describe(type) + ", found " + describe(e.type) +
        (type === INT && numeric(e.type) ? ". Cast it with (int)" : type === STRING && copies(e.type) ? '. Use $"{...}" to make text' : ""), e.at);
    }
    function printable(e) {
      if (!copies(e.type)) fail("Can't turn " + describe(e.type) + " into text", e.at);
      return e;
    }
    function mutable(e, what) {
      if (!isPlace(e)) fail(what + " needs a variable, field or element", e.at);
      for (let p = e; p; p = p.obj) if (p.k === "var") {
        const b = p.b;
        if (!b) fail(p.name + " can't change", p.at);
        if (b.mode === "in") fail(b.name + (b.each ? " can't change inside its foreach" : " is borrowed with in, so it can't change. Use ref"), p.at);
        if (b.mode === "each") fail(b.name + " can't change inside its foreach", p.at);
        b.writes.push([...ctx.loops]);
      }
    }
    const text2 = (l, r, at) => {
      const parts = e => e.k === "text" ? e.parts : ["", e, ""];
      const a = parts(l), b = parts(r);
      return {k: "text", parts: [...a.slice(0, -1), a.at(-1) + b[0], ...b.slice(1)], type: STRING, at};
    };
    function inlineLiterals(e) {
      const parts = [e.parts[0]];
      for (let i = 1; i < e.parts.length; i += 2) {
        const hole = e.parts[i];
        if (hole.k === "lit" && hole.type === STRING) parts[parts.length - 1] += hole.v + e.parts[i + 1];
        else parts.push(hole, e.parts[i + 1]);
      }
      return {...e, parts};
    }

    const knownOf = e => e.k === "lit" ? BigInt(e.v) : e.k === "global" && e.g.kind === "const" && e.g.value ? BigInt(e.g.value.v) : e.k === "cast" && e.type === LONG && e.e.type === INT ? knownOf(e.e) : e.known;
    function constant({op, l, r, type, at}) {
      const a = knownOf(l), b = knownOf(r);
      if (b === 0n && (op === "/" || op === "%")) fail("Division by zero", at);
      if (a === undefined || b === undefined) return undefined;
      const n = op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b;
      return n === BigInt.asIntN(type === INT ? 32 : 64, n) ? n : fail("Integer overflow", at);
    }
    function expr(e) {
      const made = expression(e);
      if (made.type === VOID) fail("This has no value", made.at);
      return made;
    }
    function call(s, e) {
      const swapped = s.swap && ctx.fn !== s.swap ? s.swap : s;
      if (e.args.length !== s.params.length) fail(s.name + " takes " + s.params.length + " argument(s), found " + e.args.length, e.at);
      const args = e.args.map((a, i) => {
        const p = s.params[i], arg = expr(a.e);
        if (a.how !== p.how) fail(p.how === "value" ? p.name + " is passed by value. Remove " + a.how : "Pass " + p.name + " with " + p.how, a.at);
        if (p.how === "ref") {
          mutable(arg, "ref");
          if (arg.type !== p.type) fail("Expected " + describe(p.type) + ", found " + describe(arg.type), a.at);
          for (let x = arg; x; x = x.obj) if (x.k === "index" && x.obj.type.t === "dict") fail("Can't lend out a dictionary entry with ref. Copy it out, change it, then put it back", a.at);
          if (arg.dose) fail("A Dose can't be borrowed", a.at);
        }
        if (p.how === "in" && arg.dose) fail("A Dose can't be borrowed", a.at);
        return {how: p.how, e: coerce(arg, p.type)};
      });
      ctx.fn.calls.push({fn: swapped, at: e.at, held: [...ctx.held]});
      return {k: "call", fn: swapped, args, type: s.returns, at: e.at};
    }
    const values = (e, types, name) => {
      if (e.args.length !== types.length) fail(name + " takes " + types.length + " argument(s), found " + e.args.length, e.at);
      return e.args.map((a, i) => {
        if (a.how !== "value") fail("Remove " + a.how + " here", a.at);
        const x = expr(a.e);
        return types[i] ? coerce(x, types[i]) : x;
      });
    };
    function functionNamed(a, params) {
      const s = a.e.k === "var" ? ctx.mod.names.get(a.e.name) : a.e.k === "field" && a.e.obj.k === "var" ? ctx.mod.uses.get(a.e.obj.name)?.names.get(a.e.name) : null;
      if (s?.kind !== "function") fail("Expected the name of a function", a.at);
      const f = s.swap && ctx.fn !== s.swap ? s.swap : s;
      if (f.returns !== VOID || f.params.length !== params.length || f.params.some((p, i) => p.type !== params[i] || p.how !== "value"))
        fail(s.name + " must return void and take " + (params.length ? "one int" : "no parameters"), a.at);
      ctx.fn.calls.push({fn: f, at: a.at, held: [...ctx.held]});
      return f;
    }
    // Console.X, Math.X, Parallel.X, int.Parse
    function library(e, home) {
      const name = home + "." + e.name, made = (op, args, type, more) => ({k: "builtin", op, args, type, at: e.at, ...more});
      const count = n => { if (e.args.length !== n) fail(name + " takes " + n + " argument(s), found " + e.args.length, e.at); };
      switch (name) {
        case "Console.WriteLine": case "Console.Write": {
          if (!e.args.length && e.name === "WriteLine") return made(name, [{k: "lit", type: STRING, v: "", at: e.at}], VOID);
          return made(name, [printable(values(e, [null], name)[0])], VOID);
        }
        case "Math.Max": case "Math.Min": {
          const [a, b] = values(e, [null, null], name);
          for (const x of [a, b]) if (x.type !== INT && x.type !== LONG) fail(name + " needs int or long", x.at);
          const type = a.type === LONG || b.type === LONG ? LONG : INT;
          return made(name, [coerce(a, type), coerce(b, type)], type);
        }
        case "Math.Abs": {
          const [a] = values(e, [null], name);
          if (!numeric(a.type)) fail("Math.Abs needs a number", a.at);
          return made(name, [a], a.type);
        }
        case "Math.Sqrt": case "Math.Floor": return made(name, values(e, [DOUBLE], name), DOUBLE);
        case "int.Parse": return made(name, values(e, [STRING], name), INT);
        case "long.Parse": return made(name, values(e, [STRING], name), LONG);
        case "Parallel.Invoke":
          if (!e.args.length) fail("Parallel.Invoke needs at least one function", e.at);
          program.threads = true;
          return made(name, [], VOID, {fns: e.args.map(a => functionNamed(a, []))});
        case "Parallel.For": {
          count(3);
          const [from, to] = e.args.slice(0, 2).map(a => coerce(expr(a.e), INT));
          program.threads = true;
          return made(name, [from, to], VOID, {fns: [functionNamed(e.args[2], [INT])]});
        }
      }
      fail("Tetnus doesn't have " + name, e.at);
    }
    // Is this a bare name that isn't a variable, such as a package or Console?
    const bare = (e, test) => e.k === "var" && !ctx.scopes.some(s => s.has(e.name)) && test(e.name);

    function expression(e) {
      switch (e.k) {
        case "lit": return {...e, type: typeof e.type === "string" ? PRIMITIVES[e.type] : e.type};
        case "text": return inlineLiterals({...e, parts: e.parts.map((p, i) => i % 2 ? printable(expr(p)) : p), type: STRING});
        case "var": {
          const s = lookup(e.name);
          if (!s) fail("Expected a number or declared variable, found '" + e.name + "'", e.at);
          if (s.mode) return {...e, b: s, type: s.type === DOSE ? INT : s.type, dose: s.type === DOSE};
          if (s.kind === "shared") fail(e.name + " is shared between threads. Use it inside lock (" + e.name + ") { ... }", e.at);
          if (s.kind === "const" || s.kind === "inject") return {k: "global", g: s, type: s.type, at: e.at};
          fail(s.kind === "function" ? "Call " + e.name + " with ()" : e.name + " is a type, not a value", e.at);
        }
        case "cond": {
          const c = coerce(expr(e.c), BOOL);
          let a = expr(e.a), b = expr(e.b);
          if (a.type !== b.type) numeric(a.type) && numeric(b.type) && [DOUBLE, LONG].includes(b.type) && a.type !== DOUBLE ? a = coerce(a, b.type) : b = coerce(b, a.type);
          return {...e, c, a, b, type: a.type};
        }
        case "un": {
          const x = expr(e.e);
          if (e.op === "!") return {...e, e: coerce(x, BOOL), type: BOOL};
          if (!numeric(x.type)) fail("Can't negate " + describe(x.type), e.at);
          const known = x.type === DOUBLE ? undefined : knownOf(x);
          if (known !== undefined && -known !== BigInt.asIntN(x.type === INT ? 32 : 64, -known)) fail("Integer overflow", e.at);
          return {...e, e: x, type: x.type, known: known === undefined ? known : -known};
        }
        case "cast": {
          const x = expr(e.e), type = PRIMITIVES[e.to];
          if (!numeric(x.type)) fail("Can't cast " + describe(x.type) + " to " + e.to, e.at);
          return x.type === type ? x : {...e, e: x, type};
        }
        case "bin": {
          let l = expr(e.l), r = expr(e.r);
          if (e.op === "&&" || e.op === "||") return {...e, l: coerce(l, BOOL), r: coerce(r, BOOL), type: BOOL};
          if (e.op === "+" && (l.type === STRING || r.type === STRING)) return inlineLiterals(text2(printable(l), printable(r), e.at));
          const equality = e.op === "==" || e.op === "!=";
          if (equality && l.type === r.type && (l.type === STRING || l.type === BOOL)) return {...e, l, r, type: BOOL};
          if (!numeric(l.type) || !numeric(r.type)) fail("Can't use " + e.op + " on " + describe(l.type) + " and " + describe(r.type), e.at);
          const type = [DOUBLE, LONG, INT].find(t => l.type === t || r.type === t);
          l = coerce(l, type);
          r = coerce(r, type);
          const made = {...e, l, r, type: "+-*/%".includes(e.op) ? type : BOOL};
          if (made.type === INT || made.type === LONG) made.known = constant(made);
          return made;
        }
        case "clone": {
          const x = expr(e.e);
          if (!isPlace(x)) fail("clone needs a variable, field or element", e.at);
          return {...e, e: x, type: x.type};
        }
        case "shot": {
          ctx.fn.hasShots = true;
          const x = coerce(expr(e.e), BOOL);
          return {...e, e: x, type: VOID};
        }
        case "new": {
          const type = resolve(ctx.mod, e.made);
          if (type.t === "struct") {
            const given = new Map();
            for (const f of e.fields) {
              if (!type.struct.fields.has(f.name)) fail(type.struct.name + " has no field " + f.name, f.at);
              if (given.has(f.name)) fail(f.name + " is set twice", f.at);
              given.set(f.name, coerce(expr(f.e), type.struct.fields.get(f.name)));
            }
            const missing = [...type.struct.fields.keys()].filter(f => !given.has(f));
            if (missing.length) fail("Give every field a value. Missing: " + missing.join(", "), e.at);
            return {k: "new", type, fields: [...given], at: e.at};
          }
          if (type.t === "list") return {k: "new", type, items: e.items.map(i => coerce(expr(i), type.item)), at: e.at};
          if (type.t === "dict" && !e.items.length) return {k: "new", type, items: [], at: e.at};
          fail(type.t === "dict" ? "Fill a Dictionary with d[key] = value" : "new is for structs, lists and dictionaries", e.at);
        }
        case "field": {
          if (bare(e.obj, n => ctx.mod.uses.has(n))) {
            const s = ctx.mod.uses.get(e.obj.name).names.get(e.name);
            if (s?.kind === "const" || s?.kind === "inject") return {k: "global", g: s, type: s.type, at: e.at};
            fail(e.obj.name + " has no value called " + e.name, e.at);
          }
          const obj = expr(e.obj), t = obj.type;
          if (t.t === "struct" && t.struct.fields.has(e.name)) return {...e, obj, type: t.struct.fields.get(e.name)};
          const op = t.t === "list" && e.name === "Count" || t.t === "dict" && e.name === "Count" || t === STRING && e.name === "Length";
          if (op) return {k: "builtin", op: t.t + "." + e.name, obj, args: [], type: INT, at: e.at};
          if (t.t === "dict" && e.name === "Keys") return {k: "builtin", op: "dict.Keys", obj, args: [], type: listOf(t.k), at: e.at};
          fail(describe(t) + " has no " + e.name, e.at);
        }
        case "index": {
          const obj = expr(e.obj), t = obj.type;
          if (t.t === "list") return {...e, obj, i: coerce(expr(e.i), INT), type: t.item};
          if (t.t === "dict") return {...e, obj, i: coerce(expr(e.i), t.k), type: t.v};
          fail(t === STRING ? "Use Substring(start, length) to read part of a string" : "Can't index " + describe(t), e.at);
        }
        case "call": {
          const s = lookup(e.name);
          if (s?.kind !== "function") fail(s ? e.name + " isn't a function" : "Unknown function " + e.name, e.at);
          return call(s, e);
        }
        case "method": {
          if (bare(e.obj, n => ["Console", "Math", "Parallel", "int", "long"].includes(n))) return library(e, e.obj.name);
          if (e.name === "ReadToEnd" && e.obj.k === "field" && e.obj.name === "In" && bare(e.obj.obj, n => n === "Console")) {
            values(e, [], "ReadToEnd");
            return {k: "builtin", op: "Console.ReadToEnd", args: [], type: STRING, at: e.at};
          }
          if (bare(e.obj, n => ctx.mod.uses.has(n))) {
            const s = ctx.mod.uses.get(e.obj.name).names.get(e.name);
            if (s?.kind !== "function") fail(e.obj.name + " has no function called " + e.name, e.at);
            return call(s, e);
          }
          const obj = expr(e.obj), t = obj.type;
          if (e.name === "ToString" && copies(t)) {
            values(e, [], "ToString");
            return {k: "text", parts: ["", obj, ""], type: STRING, at: e.at};
          }
          const spec = Object.hasOwn(MEMBERS, t.t) && Object.hasOwn(MEMBERS[t.t], e.name) && MEMBERS[t.t][e.name];
          if (!spec) fail(describe(t) + " has no " + e.name, e.at);
          const args = values(e, spec[0].map(a => a === "item" ? t.item : a === "key" ? t.k : a), e.name);
          if (spec[2]) mutable(obj, e.name);
          if (e.name === "Sort" && ![INT, LONG, STRING].includes(t.item)) fail("Sort works on lists of int, long or string", e.at);
          if (t.t === "list" && e.name === "Contains" && !copies(t.item)) fail("Contains works on lists of numbers, bools or strings", e.at);
          return {k: "builtin", op: t.t + "." + e.name, obj, args, type: spec[1], mutates: Boolean(spec[2]), at: e.at};
        }
      }
      throw Error("Unhandled " + e.k);
    }

    // ---- Statements ----
    function bind(name, type, mode, at, more) {
      if (ctx.scopes.some(s => s.has(name)) || ctx.scopes.at(-1).inner?.has(name)) fail(name + " already declared", at);
      if (ctx.mod.names.has(name) || ctx.mod.uses.has(name)) fail(name + " already declared at the top level", at);
      const b = {name, type, mode, at, slot: ctx.fn.slots++, writes: [], ...more};
      ctx.scopes.at(-1).set(name, b);
      return b;
    }
    function inScope(work) {
      ctx.scopes.push(new Map());
      const result = work(), closed = ctx.scopes.pop(), around = ctx.scopes.at(-1);
      if (around) around.inner = new Set([...around.inner || [], ...closed.inner || [], ...closed.keys()]);
      return result;
    }
    const block = body => inScope(() => body.map(statement));
    function looped(s, work) {
      ctx.loops.push(s);
      const result = work();
      ctx.loops.pop();
      return result;
    }
    function statement(s) {
      switch (s.k) {
        case "let": {
          const e = expr(s.e), type = s.declared.name === "var" ? e.type : resolve(ctx.mod, s.declared, {dose: true});
          const value = coerce(e, type);
          return {...s, e: value, b: bind(s.name, type, "val", s.nameAt)};
        }
        case "set": {
          const to = expr(s.to);
          mutable(to, s.op ? "This" : "=");
          if (to.dose && s.op) fail("A Dose can't be changed in place. Give it a new value", s.at);
          let e = expr(s.e);
          if (!s.op) e = coerce(e, to.type);
          else if (to.type === STRING && s.op === "+") printable(e);
          else {
            if (!numeric(to.type)) fail("Can't use " + s.op + "= on " + describe(to.type), s.at);
            e = coerce(e, to.type);
          }
          return {...s, to, e};
        }
        case "do": {
          const e = expression(s.e);
          return {...s, e};
        }
        case "block": return {...s, body: block(s.body)};
        case "if": return {...s, c: coerce(expr(s.c), BOOL), then: block(s.then), other: s.other && block(s.other)};
        case "while": {
          const n = {...s};
          return looped(n, () => Object.assign(n, {c: coerce(expr(s.c), BOOL), body: block(s.body)}));
        }
        case "for": return inScope(() => {
          const n = {...s, init: s.init && statement(s.init)};
          return looped(n, () => Object.assign(n, {c: coerce(expr(s.c), BOOL), body: block(s.body), step: s.step && statement(s.step)}));
        });
        case "foreach": {
          const e = expr(s.e);
          if (e.type.t !== "list") fail("foreach needs a List" + (e.type.t === "dict" ? ". Try .Keys" : ""), e.at);
          const type = s.declared.name === "var" ? e.type.item : resolve(ctx.mod, s.declared);
          if (type !== e.type.item) fail("This list holds " + describe(e.type.item), s.declared.at);
          const n = {...s, e, place: isPlace(e)};
          return looped(n, () => inScope(() => {
            n.b = bind(s.name, type, copies(type) ? "each" : "in", s.nameAt, {each: true});
            n.body = block(s.body);
            return n;
          }));
        }
        case "lock": {
          const g = ctx.mod.names.get(s.name);
          if (g?.kind !== "shared") fail(s.name + " isn't shared. Declare it with: shared TYPE " + s.name + " = ...;", s.nameAt);
          const already = ctx.held.find(h => h.g === g);
          if (already) fail("Lockjaw: " + s.name + " is already locked on line " + lineOf(already.at) + ". Locking it again would wait forever.", s.nameAt);
          ctx.fn.locks.push({g, at: s.nameAt, held: [...ctx.held]});
          ctx.held.push({g, at: s.nameAt});
          ctx.scopes.push(new Map([[s.name, {name: s.name, type: g.type, mode: "lock", g, at: s.nameAt, slot: ctx.fn.slots++, writes: []}]]));
          const b = ctx.scopes.at(-1).get(s.name), body = block(s.body);
          ctx.scopes.pop();
          ctx.held.pop();
          return {...s, g, b, body};
        }
        case "return": {
          const want = ctx.fn.returns;
          if (!s.e) {
            if (want !== VOID) fail("Return a value of type " + describe(want), s.at);
            return s;
          }
          if (want === VOID) fail(ctx.fn.main ? "The program itself can't return a value" : ctx.fn.name + " returns void", s.at);
          return {...s, e: coerce(expr(s.e), want)};
        }
        case "break": case "continue":
          if (!ctx.loops.length) fail(s.k + " only works inside a loop", s.at);
          return {...s, loop: ctx.loops.at(-1)};
      }
      throw Error("Unhandled " + s.k);
    }

    // ---- Ownership ----
    // One forward pass over each function. `gone` maps a variable to the place that used it up; null means unreachable.
    function ownership(fn) {
      let gone = new Map();
      const reading = new Map(), loops = [];
      const join = (a, b) => !a ? b && new Map(b) : !b ? new Map(a) : new Map([...a, ...b]);

      function live(b, at) {
        const used = gone.get(b);
        if (!used) return;
        const line = lineOf(used);
        fail("Lockjaw: " + b.name + " already moved " + (used.pos === at.pos ? "on line " + line + ", in an earlier pass of the loop" : "on line " + line) +
          ". Use clone(" + b.name + ") at the earlier use.", at);
      }
      function settled(b, at, doing) {
        if (reading.get(b)) fail("Can't " + doing + " " + b.name + " while foreach is reading it", at);
      }
      // Something given away or lent with ref can't also be read elsewhere in the same expression.
      function exclusive(...parts) {
        const seen = new Map(), strong = new Map();
        const count = b => seen.set(b, (seen.get(b) || 0) + 1);
        function visit(e, how) {
          if (!e) return;
          if (e.k === "var") {
            count(e.b);
            if (how === "own" && !copies(e.type)) strong.set(e.b, e.at);
            return;
          }
          if (e.k === "call") return e.args.forEach(a => {
            if (a.how === "ref") strong.set(rootOf(a.e), a.e.at);
            visit(a.e, a.how === "value" ? "own" : "peek");
          });
          if (e.k === "field" || e.k === "clone") return visit(e.obj || e.e, "peek");
          if (e.k === "index") { visit(e.obj, "peek"); return visit(e.i, "own"); }
          if (e.k === "builtin") { visit(e.obj, "peek"); return e.args.forEach(a => visit(a, "own")); }
          if (e.k === "text") return e.parts.forEach((p, i) => i % 2 && visit(p, "peek"));
          if (e.k === "new") return (e.fields ? e.fields.map(f => f[1]) : e.items).forEach(x => visit(x, "own"));
          if (e.k === "cond") {
            // Only one side of ?: runs, so count the busier one.
            visit(e.c, "own");
            const before = new Map(seen);
            visit(e.a, "own");
            const first = new Map(seen);
            seen.clear();
            for (const [b, n] of before) seen.set(b, n);
            visit(e.b, "own");
            for (const [b, n] of first) seen.set(b, Math.max(n, seen.get(b) || 0));
            return;
          }
          for (const x of [e.l, e.r, e.e]) if (x?.k) visit(x, "own");
        }
        parts.forEach(p => visit(p, "own"));
        for (const [b, at] of strong) if (seen.get(b) > 1)
          fail(b.name + " is moved or lent with ref here, so nothing else in this expression can use it. Split it into two statements", at);
        return strong;
      }
      function walk(e, how = "own") {
        switch (e.k) {
          case "lit": case "global": return;
          case "var":
            live(e.b, e.at);
            if (how === "own" && (e.dose || !copies(e.type))) {
              if (e.b.mode !== "val") fail("Can't give away " + e.b.name + ": it's " + (e.b.mode === "lock" ? "locked, not owned" : e.b.each ? "only borrowed from the list" : "only borrowed") + ". Use clone(" + e.b.name + ")", e.at);
              settled(e.b, e.at, "move");
              gone.set(e.b, e.at);
            }
            return;
          case "field": case "index":
            walk(e.obj, "peek");
            if (e.i) walk(e.i);
            if (how === "own" && !copies(e.type)) fail("Can't move this out of " + (rootOf(e)?.name || "its owner") + ". Use clone(...)", e.at);
            return;
          case "text": return e.parts.forEach((p, i) => i % 2 && walk(p));
          case "cond": {
            walk(e.c);
            const before = join(gone, null);
            walk(e.a);
            const after = gone;
            gone = before;
            walk(e.b);
            gone = join(gone, after);
            return;
          }
          case "bin":
            walk(e.l);
            if (e.op === "&&" || e.op === "||") {
              const before = join(gone, null);
              walk(e.r);
              gone = join(gone, before);
            } else walk(e.r);
            return;
          case "un": case "cast": case "shot": return walk(e.e);
          case "clone": return walk(e.e, "peek");
          case "new": return (e.fields ? e.fields.map(f => f[1]) : e.items).forEach(x => walk(x));
          case "call":
            for (const a of e.args) {
              walk(a.e, a.how === "value" ? "own" : "peek");
              if (a.how === "ref") settled(rootOf(a.e), a.e.at, "change");
            }
            return;
          case "builtin":
            if (e.obj) walk(e.obj, "peek");
            e.args.forEach(a => walk(a));
            if (e.mutates) settled(rootOf(e.obj), e.at, "change");
            return;
        }
        throw Error("Unhandled " + e.k);
      }
      const full = e => { exclusive(e); walk(e); };

      function loop(s, before, after) {
        const pass = start => {
          const frame = {s, breaks: null, continues: null};
          gone = join(start, null);
          if (before) full(before);
          const forever = before?.k === "lit" && before.v === true, out = forever ? null : join(gone, null);
          loops.push(frame);
          run(s.body);
          loops.pop();
          gone = join(gone, frame.continues);
          if (gone && after) one(after);
          return {back: gone, out: join(out, frame.breaks)};
        };
        const start = gone;
        let {back, out} = pass(start);
        // Go round again if the first pass used something up that was alive before the loop.
        if (back && [...back.keys()].some(b => !start.has(b))) ({out} = pass(join(start, back)));
        gone = out;
      }
      const run = body => body.forEach(one);
      function one(s) {
        if (!gone) fail("This line can never run", s.at);
        switch (s.k) {
          case "let":
            full(s.e);
            gone.delete(s.b);
            return;
          case "set": {
            const strong = exclusive(s.e), b = rootOf(s.to);
            walk(s.e);
            const plain = s.to.k === "var" && !s.op;
            if (!plain) {
              (function visit(e) {
                if (e.k === "var" && strong.has(e.b)) fail(e.b.name + " is moved or lent with ref on the other side of this assignment. Split it into two statements", strong.get(e.b));
                for (const x of [e.obj, e.i, e.l, e.r, e.e]) if (x?.k) visit(x);
              })(s.to);
              exclusive(s.to.i ? s.to.i : {k: "lit"});
              if (s.to.k === "var") live(b, s.to.at);
              else walk(s.to, "peek");
            }
            settled(b, s.to.at, "change");
            if (plain) gone.delete(b);
            return;
          }
          case "do": return full(s.e);
          case "block": return run(s.body);
          case "lock": return run(s.body);
          case "if": {
            full(s.c);
            const before = join(gone, null);
            run(s.then);
            const after = gone;
            gone = before;
            if (s.other) run(s.other);
            gone = join(gone, after);
            return;
          }
          case "while": return loop(s, s.c);
          case "for":
            if (s.init) one(s.init);
            return loop(s, s.c, s.step);
          case "foreach": {
            exclusive(s.e);
            walk(s.e, s.place ? "peek" : "own");
            const b = s.place && rootOf(s.e);
            if (b) reading.set(b, (reading.get(b) || 0) + 1);
            loop(s);
            if (b) reading.set(b, reading.get(b) - 1);
            return;
          }
          case "return":
            if (s.e) full(s.e);
            gone = null;
            return;
          case "break": case "continue": {
            const frame = loops.at(-1), key = s.k + "s";
            frame[key] = join(frame[key], gone);
            gone = null;
          }
        }
      }
      run(fn.body);
      if (gone && fn.returns !== VOID) fail(fn.name + " can finish without returning a value", fn.at);
    }

    // ---- Lockjaw ----
    // Which locks can each function take, directly or through calls? Then: does any pair get taken in both orders?
    function lockjaw() {
      const all = program.functions.concat(program.main || []);
      for (const f of all) f.takes = new Map(f.locks.map(l => [l.g, {at: l.at, via: []}]));
      for (let changed = true; changed;) {
        changed = false;
        for (const f of all) for (const c of f.calls) for (const [g, how] of c.fn.takes)
          if (!f.takes.has(g)) { f.takes.set(g, {at: c.at, via: [c.fn, ...how.via]}); changed = true; }
      }
      const edges = new Map();
      const edge = (a, b, fn, at, via) => {
        if (!edges.has(a)) edges.set(a, new Map());
        if (!edges.get(a).has(b)) edges.get(a).set(b, {fn, at, via});
      };
      for (const f of all) {
        for (const l of f.locks) for (const h of l.held) edge(h.g, l.g, f, l.at, []);
        for (const c of f.calls) for (const h of c.held) for (const [g, how] of c.fn.takes) {
          if (g === h.g) fail("Lockjaw: " + g.name + " is already locked on line " + lineOf(h.at) + ", and " + [c.fn, ...how.via].map(x => x.name).join(" calls ") + " locks it again. That would wait forever.", c.at);
          edge(h.g, g, f, c.at, [c.fn, ...how.via]);
        }
      }
      const trail = [], done = new Set();
      function visit(g) {
        if (done.has(g)) return;
        const start = trail.indexOf(g);
        if (start >= 0) {
          const ring = trail.slice(start), order = (a, i) => edges.get(a).get(ring[(i + 1) % ring.length]);
          const steps = ring.map((a, i) => (order(a, i).fn.main ? "the main program" : order(a, i).fn.name) +
            " locks " + a.name + " then " + ring[(i + 1) % ring.length].name + " (line " + lineOf(order(a, i).at) + ")");
          fail("Lockjaw: possible deadlock. " + steps.join(", but ") + ". Always lock them in the same order.", order(ring.at(-1), ring.length - 1).at);
        }
        trail.push(g);
        for (const next of edges.get(g)?.keys() || []) visit(next);
        trail.pop();
        done.add(g);
      }
      [...edges.keys()].forEach(visit);
    }

    // ---- Injection ----
    const settings = {...options.set};
    function find(name) {
      const [a, b] = name.split("."), mod = b ? modules.get(a) : root;
      return mod?.names.get(b || a);
    }
    for (const [name, raw] of Object.entries(settings)) {
      const s = find(name), at = {src: root.src, pos: 0};
      if (s?.kind === "function") {
        const other = find(raw);
        if (other?.kind !== "function") fail("Syringe: " + raw + " isn't a function in this program", s.at);
        const shape = f => f.returns.key + "(" + f.params.map(p => p.how + " " + p.type.key).join() + ")";
        if (shape(s) !== shape(other)) fail("Syringe: " + raw + " needs the same parameters and return type as " + name, other.at);
        if (other !== s) s.swap = other;
      } else if (s?.kind !== "inject") fail("Syringe: nothing called " + name + " accepts an injection. Declare it with: inject TYPE " + name + ";", at);
    }

    // ---- Go ----
    const blank = (mod, name) => ({mod, fn: {name, main: name === "main", locks: [], calls: [], slots: 0, returns: VOID, params: [], at: {src: mod.src, pos: 0}}, scopes: [new Map()], held: [], loops: []});
    for (const g of program.globals) {
      ctx = blank(g.mod, g.name);
      g.type = resolve(g.mod, g.node.declared);
      if (g.kind !== "shared" && !copies(g.type)) fail(g.kind + " values must be numbers, bools or strings", g.at);
      const raw = g.kind === "inject" && Object.hasOwn(settings, (g.mod.prefix && g.mod.prefix + ".") + g.name) ? String(settings[(g.mod.prefix && g.mod.prefix + ".") + g.name]) : null;
      if (raw !== null) g.value = injected(g, raw);
      else if (!g.node.e) fail("Syringe: " + g.name + " needs a value. Try: tetnus syringe FILE " + (g.mod.prefix && g.mod.prefix + ".") + g.name + "=...", g.at);
      else {
        g.value = coerce(expr(g.node.e), g.type);
        (function plain(e) {
          if (e.k === "new") return (e.fields ? e.fields.map(f => f[1]) : e.items).forEach(plain);
          if (e.k !== "lit") fail(g.name + " must start as a plain value", e.at);
        })(g.value);
      }
    }
    function injected(g, raw) {
      const wrong = () => fail("Syringe: " + g.name + " needs " + (g.type === INT ? "an int" : "a " + g.type.key) + ", found '" + raw + "'", g.at);
      let v = raw;
      if (g.type === BOOL) v = raw === "true" ? true : raw === "false" ? false : wrong();
      else if (g.type !== STRING) {
        if (!(g.type === DOUBLE ? /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/ : /^-?\d+$/).test(raw)) wrong();
        if (g.type === DOUBLE) v = Number(raw);
        else {
          v = BigInt(raw);
          if (v !== BigInt.asIntN(g.type === INT ? 32 : 64, v)) wrong();
          if (g.type === INT) v = Number(v);
        }
        if (g.type === DOUBLE && !Number.isFinite(v)) wrong();
      }
      return {k: "lit", type: g.type, v, at: g.at};
    }
    for (const f of program.functions) {
      ctx = {mod: f.mod, fn: f, scopes: [new Map()], held: [], loops: []};
      f.bindings = f.params.map(p => bind(p.name, p.type, p.how === "value" ? "val" : p.how, p.at, {param: true}));
      f.body = block(f.node.body);
      ownership(f);
    }
    const start = root.names.get("Main");
    if (root.tree.body.length) {
      if (start) fail("Use either Main or statements at the top level, not both", start.at);
      ctx = blank(root, "main");
      ctx.fn.body = root.tree.body.map(statement);
      ownership(ctx.fn);
      program.main = ctx.fn;
    } else if (start?.kind === "function") {
      if (start.params.length || start.returns !== VOID) fail("Main takes no parameters and returns void", start.at);
      program.entry = start;
    } else if (!program.functions.length && !options.package) fail("Empty program", {src: root.src, pos: root.src.text.length});
    lockjaw();
    // A package's own tests stay with the package.
    program.functions = program.functions.filter(f => !f.shot || f.mod === root);
    program.shots = program.functions.filter(f => f.shot);
    program.modules = modules;
    return program;
  }

  Object.assign(T, {compile, types: {INT, LONG, DOUBLE, BOOL, STRING, VOID, DOSE, copies, numeric}, isPlace(e) {
    return e.k === "var" || ((e.k === "field" || e.k === "index") && T.isPlace(e.obj));
  }});
})(globalThis.Tetnus);
