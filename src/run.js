// The reference interpreter. Turns the checked tree into closures. No eval, and an optional step limit.
(function (T) {
  "use strict";
  const {fail, compile, types: {INT, LONG, DOUBLE, BOOL, STRING, VOID}} = T;
  const BREAK = 1, CONTINUE = 2, RETURN = 3;

  // Shortest digits that round-trip, never in exponent form. All backends print doubles this way.
  function double(n) {
    if (Object.is(n, -0)) return "-0";
    const s = String(n), m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
    if (!m) return s;
    const [, sign, head, tail = "", power] = m, digits = head + tail, p = Number(power);
    return sign + (p < 0 ? "0." + "0".repeat(-p - 1) + digits : digits + "0".repeat(p - tail.length));
  }
  const show = type => type === DOUBLE ? double : type === BOOL ? b => b ? "True" : "False" : String;
  // Order strings by code point, as Rust does.
  function compare(a, b) {
    if (typeof a !== "string") return a < b ? -1 : a > b ? 1 : 0;
    const x = [...a], y = [...b];
    for (let i = 0; i < x.length && i < y.length; i++) if (x[i] !== y[i]) return x[i].codePointAt(0) - y[i].codePointAt(0);
    return x.length - y.length;
  }
  function copy(v) {
    if (Array.isArray(v)) return v.map(copy);
    if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, copy(x)]));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
    return v;
  }

  function run(program, {write = () => {}, input = () => "", fuel = Infinity, only} = {}) {
    let steps = fuel, shots = 0;
    const trap = (message, at) => {
      try {
        fail(message, at);
      } catch (e) {
        e.trap = true;
        throw e;
      }
    };
    const tick = at => { if (--steps < 0) trap("Stopped: this ran for too long", at); };
    const int = (n, at) => n > 2147483647 || n < -2147483648 ? trap("Integer overflow", at) : n + 0;
    const long = (n, at) => n === BigInt.asIntN(64, n) ? n : trap("Integer overflow", at);
    const shared = new Map(), bodies = new Map();
    const at = (list, i, e) => i >= 0 && i < list.length ? i : trap("Index " + i + " is outside the list, which has " + list.length + " item(s)", e.at);

    // Reading. Each compiler returns a function of the frame.
    function ex(e) {
      switch (e.k) {
        case "lit": { const v = e.v; return () => v; }
        case "global": { const v = e.g.value.v; return () => v; }
        case "var": {
          const {slot, mode} = e.b;
          if (mode === "lock") { const g = e.b.g; return () => shared.get(g).v; }
          return mode === "ref" ? f => f[slot].get() : f => f[slot];
        }
        case "text": {
          const parts = e.parts.map((p, i) => i % 2 ? [ex(p), show(p.type)] : p);
          return f => { let s = ""; for (const p of parts) s += typeof p === "string" ? p : p[1](p[0](f)); return s; };
        }
        case "cond": { const c = ex(e.c), a = ex(e.a), b = ex(e.b); return f => c(f) ? a(f) : b(f); }
        case "un": {
          const x = ex(e.e);
          if (e.op === "!") return f => !x(f);
          return e.type === INT ? f => int(-x(f), e.at) : e.type === LONG ? f => long(-x(f), e.at) : f => -x(f);
        }
        case "cast": return cast(ex(e.e), e.e.type, e.type, e.at);
        case "bin": return e.type === BOOL ? logic(e) : math(e.op, e.type, ex(e.l), ex(e.r), e.at);
        case "clone": { const x = ex(e.e); return f => copy(x(f)); }
        case "shot": return shot(e);
        case "field": { const o = ex(e.obj), n = e.name; return f => o(f)[n]; }
        case "index": {
          const o = ex(e.obj), i = ex(e.i);
          if (e.obj.type.t === "list") return f => { const list = o(f); return list[at(list, i(f), e)]; };
          return f => { const d = o(f), k = i(f); return d.has(k) ? d.get(k) : trap("No entry for " + k, e.at); };
        }
        case "new": {
          if (e.fields) {
            const parts = e.fields.map(([n, x]) => [n, ex(x)]);
            return f => { const o = {}; for (const [n, x] of parts) o[n] = x(f); return o; };
          }
          if (e.type.t === "dict") return () => new Map();
          const items = e.items.map(ex);
          return f => items.map(x => x(f));
        }
        case "call": {
          const args = e.args.map(a => a.how === "ref" ? place(a.e) : ex(a.e)), fn = e.fn;
          return f => invoke(fn, args.map(a => a(f)), e.at);
        }
        case "builtin": return builtin(e);
      }
      throw Error("Unhandled " + e.k);
    }
    function math(op, type, l, r, where) {
      if (type === DOUBLE) return {"+": f => l(f) + r(f), "-": f => l(f) - r(f), "*": f => l(f) * r(f), "/": f => l(f) / r(f), "%": f => l(f) % r(f)}[op];
      const zero = d => d == 0 ? trap("Division by zero", where) : d;
      if (type === INT) return {
        "+": f => int(l(f) + r(f), where), "-": f => int(l(f) - r(f), where), "*": f => int(l(f) * r(f), where),
        "/": f => { const a = l(f); return int(Math.trunc(a / zero(r(f))), where); },
        "%": f => { const a = l(f), b = zero(r(f)); return a === -2147483648 && b === -1 ? trap("Integer overflow", where) : a % b + 0; }
      }[op];
      return {
        "+": f => long(l(f) + r(f), where), "-": f => long(l(f) - r(f), where), "*": f => long(l(f) * r(f), where),
        "/": f => { const a = l(f); return long(a / zero(r(f)), where); },
        "%": f => { const a = l(f), b = zero(r(f)); return a === -(2n ** 63n) && b === -1n ? trap("Integer overflow", where) : a % b; }
      }[op];
    }
    function logic(e) {
      const l = ex(e.l), r = ex(e.r);
      return {"&&": f => l(f) && r(f), "||": f => l(f) || r(f), "==": f => l(f) === r(f), "!=": f => l(f) !== r(f),
        "<": f => l(f) < r(f), ">": f => l(f) > r(f), "<=": f => l(f) <= r(f), ">=": f => l(f) >= r(f)}[e.op];
    }
    function cast(x, from, to, where) {
      if (to === DOUBLE) return from === DOUBLE ? x : f => Number(x(f));
      if (from === DOUBLE) return f => {
        const n = Math.trunc(x(f)), limit = to === INT ? 2147483648 : 9223372036854775808;
        if (!(n >= -limit && n < limit)) trap("This number doesn't fit in " + to.key, where);
        return to === INT ? n + 0 : BigInt(n);
      };
      return to === LONG ? f => BigInt(x(f)) : f => {
        const n = x(f);
        return n === BigInt.asIntN(32, n) ? Number(n) : trap("This number doesn't fit in int", where);
      };
    }
    function shot(e) {
      const c = e.e;
      if (c.k === "bin" && c.op === "==") {
        const l = ex(c.l), r = ex(c.r), s = show(c.l.type);
        return f => {
          const a = l(f), b = r(f);
          shots++;
          if (a !== b) trap("Shot failed: got " + s(a) + ", expected " + s(b), e.at);
        };
      }
      const x = ex(c);
      return f => { shots++; if (!x(f)) trap("Shot failed", e.at); };
    }

    // Writing. A place gives {get, set} for one variable, field or element.
    function place(e) {
      if (e.k === "var") {
        const {slot, mode, g} = e.b;
        if (mode === "lock") return () => ({get: () => shared.get(g).v, set: v => { shared.get(g).v = v; }});
        if (mode === "ref") return f => f[slot];
        return f => ({get: () => f[slot], set: v => { f[slot] = v; }});
      }
      const o = ex(e.obj);
      if (e.k === "field") { const n = e.name; return f => { const s = o(f); return {get: () => s[n], set: v => { s[n] = v; }}; }; }
      const i = ex(e.i);
      if (e.obj.type.t === "list") return f => { const list = o(f), n = at(list, i(f), e); return {get: () => list[n], set: v => { list[n] = v; }}; };
      return f => { const d = o(f), k = i(f); return {get: () => d.has(k) ? d.get(k) : trap("No entry for " + k, e.at), set: v => d.set(k, v)}; };
    }

    function builtin(e) {
      const o = e.obj && ex(e.obj), [a, b] = e.args.map(ex), s = e.args[0] && show(e.args[0].type), where = e.at;
      const parse = (pattern, bits, make) => f => {
        const raw = a(f), n = pattern.test(raw) ? BigInt(raw.replace("+", "")) : null;
        return n === null || n !== BigInt.asIntN(bits, n) ? trap('"' + raw + '" isn\'t a whole number that fits', where) : make(n);
      };
      const chars = /^\s*$/;
      switch (e.op) {
        case "Console.WriteLine": return f => write(s(a(f)) + "\n");
        case "Console.Write": return f => write(s(a(f)));
        case "Console.ReadToEnd": return () => input();
        case "Math.Max": return f => { const x = a(f), y = b(f); return x > y ? x : y; };
        case "Math.Min": return f => { const x = a(f), y = b(f); return x < y ? x : y; };
        case "Math.Abs": return e.type === DOUBLE ? f => Math.abs(a(f)) : f => { const x = a(f); return x < 0 ? (e.type === INT ? int : long)(-x, where) : x; };
        case "Math.Sqrt": return f => Math.sqrt(a(f));
        case "Math.Floor": return f => Math.floor(a(f));
        case "int.Parse": return parse(/^[+-]?[0-9]+$/, 32, Number);
        case "long.Parse": return parse(/^[+-]?[0-9]+$/, 64, n => n);
        case "Parallel.Invoke": return () => { for (const fn of e.fns) invoke(fn, [], where); };
        case "Parallel.For": return f => { const from = a(f), to = b(f); for (let i = from; i < to; i++) invoke(e.fns[0], [i], where); };
        case "list.Count": return f => o(f).length;
        case "list.Add": return f => { const list = o(f); list.push(a(f)); };
        case "list.RemoveAt": return f => { const list = o(f); list.splice(at(list, a(f), e), 1); };
        case "list.Clear": return f => { o(f).length = 0; };
        case "list.Sort": return f => { o(f).sort(compare); };
        case "list.Reverse": return f => { o(f).reverse(); };
        case "list.Contains": return f => { const list = o(f), x = a(f); return list.some(y => y === x); };
        case "dict.Count": return f => o(f).size;
        case "dict.Keys": return f => [...o(f).keys()].sort(compare);
        case "dict.ContainsKey": return f => o(f).has(a(f));
        case "dict.Remove": return f => { o(f).delete(a(f)); };
        case "dict.Clear": return f => { o(f).clear(); };
        case "string.Length": return f => { let n = 0; for (const _ of o(f)) n++; return n; };
        case "string.Substring": return f => {
          const c = [...o(f)], from = a(f), n = b(f);
          return from < 0 || n < 0 || from + n > c.length ? trap("Substring(" + from + ", " + n + ") is outside the text, which has " + c.length + " character(s)", where) : c.slice(from, from + n).join("");
        };
        case "string.Contains": return f => o(f).includes(a(f));
        case "string.StartsWith": return f => o(f).startsWith(a(f));
        case "string.EndsWith": return f => o(f).endsWith(a(f));
        case "string.Replace": return f => { const x = o(f), y = a(f), z = b(f); return y ? x.split(y).join(z) : trap("Replace needs something to look for", where); };
        case "string.Split": return f => { const x = o(f), y = a(f); return y ? x.split(y) : trap("Split needs a separator", where); };
        case "string.Trim": return f => o(f).replace(/^[ \t\r\n]+/, "").replace(/[ \t\r\n]+$/, "");
        case "string.ToUpper": return f => o(f).replace(/[a-z]+/g, x => x.toUpperCase());
        case "string.ToLower": return f => o(f).replace(/[A-Z]+/g, x => x.toLowerCase());
      }
      throw Error("Unhandled " + e.op);
    }

    function block(body) {
      const list = body.map(st), n = list.length;
      return f => {
        for (let i = 0; i < n; i++) {
          const signal = list[i](f);
          if (signal) return signal;
        }
      };
    }
    function st(s) {
      switch (s.k) {
        case "let": { const x = ex(s.e), {slot} = s.b; return f => { f[slot] = x(f); }; }
        case "do": { const x = ex(s.e); return f => { x(f); }; }
        case "set": {
          // The value first, then the place, as Rust does.
          const x = ex(s.e), p = place(s.to);
          if (!s.op) return f => { const v = x(f); p(f).set(v); };
          const type = s.to.type;
          if (type === STRING) { const text = show(s.e.type); return f => { const v = x(f), t = p(f); t.set(t.get() + text(v)); }; }
          let left, right;
          const go = math(s.op, type, () => left, () => right, s.at);
          return f => { const v = x(f), t = p(f); left = t.get(); right = v; t.set(go()); };
        }
        case "block": case "lock": return block(s.body);
        case "if": { const c = ex(s.c), a = block(s.then), b = s.other ? block(s.other) : () => {}; return f => c(f) ? a(f) : b(f); }
        case "while": case "for": {
          const first = s.init && st(s.init), c = ex(s.c), body = block(s.body), step = s.step && st(s.step);
          return f => {
            if (first) first(f);
            for (; c(f); step && step(f)) {
              tick(s.at);
              const signal = body(f);
              if (signal === BREAK) break;
              if (signal === RETURN) return RETURN;
            }
          };
        }
        case "foreach": {
          const list = ex(s.e), {slot} = s.b, body = block(s.body);
          return f => {
            for (const x of list(f)) {
              tick(s.at);
              f[slot] = x;
              const signal = body(f);
              if (signal === BREAK) break;
              if (signal === RETURN) return RETURN;
            }
          };
        }
        case "return": { const x = s.e && ex(s.e); return f => { if (x) f.result = x(f); return RETURN; }; }
        case "break": return () => BREAK;
        case "continue": return () => CONTINUE;
      }
      throw Error("Unhandled " + s.k);
    }
    function invoke(fn, args, where) {
      tick(where);
      if (!bodies.has(fn)) bodies.set(fn, block(fn.body));
      args.length = fn.slots;
      try {
        bodies.get(fn)(args);
      } catch (e) {
        // There may be no stack left here, so only note where it happened.
        if (e instanceof RangeError && !e.fn) { e.fn = fn; e.where = where; }
        throw e;
      }
      return args.result;
    }
    function reset() {
      const nothing = [];
      for (const g of program.globals) if (g.kind === "shared") shared.set(g, {v: ex(g.value)(nothing)});
    }

    reset();
    const start = only || program.main || program.entry;
    try {
      if (start) invoke(start, [], start.at);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      trap(/call stack/i.test(e.message) ? "Stack overflow in " + (e.fn.main ? "the main program" : e.fn.name) : "Out of memory", e.where);
    }
    return {shots, steps: fuel - steps};
  }

  // Convenience for tests and the playground: compile, run, collect the output.
  function evaluate(text, options = {}) {
    const program = compile(text, options);
    let output = "";
    const {shots} = run(program, {...options, write: s => { output += s; }});
    return {program, output, shots};
  }
  Object.assign(T, {run, evaluate, formatDouble: double});
})(globalThis.Tetnus);
