// Lockjaw for C#. Reads ordinary .cs files and reports locks taken in conflicting orders.
// It works on tokens, not a full C# parse, so it only claims what it can see: lock statements,
// calls inside one class, and calls on fields, parameters and locals whose class is in the same scan.
(function (T) {
  "use strict";
  const SKIP = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<=^|\n)[ \t]*#[^\n]*/y;
  const TEXT = /\$*"""+[\s\S]*?"""+|(?:\$@|@\$|@)"(?:[^"]|"")*"|\$?"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)+'/y;
  const WORD = /@?[\p{L}_][\p{L}\p{N}_]*|\d[\w.]*|=>|::|\?\.|[^\s]/yu;
  const NOT_CALLS = new Set("if while for foreach switch using lock catch return new nameof typeof sizeof default when fixed checked unchecked base this await throw and or not is as in out ref".split(" "));

  function tokens(text) {
    const list = [];
    let pos = 0, line = 1;
    const take = re => {
      re.lastIndex = pos;
      const m = re.exec(text);
      if (!m || !m[0]) return null;
      const at = line;
      for (const c of m[0]) if (c === "\n") line++;
      pos += m[0].length;
      return {v: m[0], line: at};
    };
    while (pos < text.length) {
      if (take(SKIP)) continue;
      const s = take(TEXT);
      if (s) { list.push({v: '""', line: s.line}); continue; }
      const t = take(WORD);
      if (!t) { pos++; continue; }
      list.push(t);
    }
    return list;
  }
  const isName = v => v !== undefined && /^@?[\p{L}_]/u.test(v);

  function scan(files) {
    const classes = new Map(), methods = [];
    const parsed = files.map(f => ({...f, t: tokens(f.text)}));
    // Every class name first, so receivers can be matched to them.
    for (const {t} of parsed) t.forEach((x, i) => {
      if (["class", "struct", "record"].includes(x.v) && isName(t[i + 1]?.v)) {
        const n = ["class", "struct"].includes(t[i + 1].v) ? t[i + 2].v : t[i + 1].v;
        if (!classes.has(n)) classes.set(n, {name: n, methods: new Map(), typed: new Map()});
      }
    });
    for (const {name: file, t} of parsed) {
      const v = i => t[i]?.v;
      const past = (i, open, close) => {
        let depth = 0;
        do { if (v(i) === open) depth++; else if (v(i) === close) depth--; i++; } while (depth && i < t.length);
        return i;
      };
      function body(cls, name, params, i, end) {
        const m = {cls, name, file, params, locks: [], calls: []};
        methods.push(m);
        if (!cls.methods.has(name)) cls.methods.set(name, []);
        cls.methods.get(name).push(m);
        // One statement or block; returns the index after it.
        function run(i, stop, held) {
          while (i < stop) {
            const x = v(i);
            if (x === "lock" && v(i + 1) === "(") {
              const close = past(i + 1, "(", ")"), words = t.slice(i + 2, close - 1).map(y => y.v).filter((y, k, a) => !(y === "this" && a[k + 1] === ".") && !(k === 1 && a[0] === "." )), raw = words.join("").replace(/^\./, "");
              const lock = {key: /^[A-Z][\w]*\./.test(raw) && classes.has(raw.split(".")[0]) ? raw : cls.name + "." + raw, raw, line: t[i].line, param: params.includes(raw), held};
              m.locks.push(lock);
              const next = one(close, stop, [...held, lock]);
              i = next;
              continue;
            }
            if (x === "=>" && v(i + 1) === "{") {
              // A lambda usually runs later, without these locks.
              const close = past(i + 1, "{", "}");
              run(i + 2, close - 1, []);
              i = close;
              continue;
            }
            if (isName(x) && !NOT_CALLS.has(x)) {
              let k = i + 1;
              if (v(k) === "<") {
                let j = k, depth = 0;
                for (; j < stop && /^[\p{L}\p{N}_.,<>?\[\]]+$/u.test(v(j)); j++) { if (v(j) === "<") depth++; if (v(j) === ">" && !--depth) { j++; break; } }
                if (!depth && v(j) === "(") k = j;
              }
              if (v(k) === "(" && v(i - 1) !== "new") {
                const dotted = v(i - 1) === "." || v(i - 1) === "?.", on = dotted ? v(i - 2) : null, plain = v(i - 3) !== "." || v(i - 4) === "this";
                const target = !dotted || on === "this" ? cls : classes.has(on) ? classes.get(on) : plain && cls.typed.has(on) ? classes.get(cls.typed.get(on)) : null;
                if (target) m.calls.push({target, name: x, line: t[i].line, held});
              }
            }
            i++;
          }
          return i;
        }
        function one(i, stop, held) {
          if (v(i) === "{") {
            const close = past(i, "{", "}");
            run(i + 1, close - 1, held);
            return close;
          }
          if (v(i) === "lock") {
            const close = past(i + 1, "(", ")"), after = v(close) === "{" ? past(close, "{", "}") : null;
            if (after) { run(i, after, held); return after; }
          }
          let j = i;
          while (j < stop && v(j) !== ";") j = v(j) === "(" ? past(j, "(", ")") : v(j) === "{" ? past(j, "{", "}") : j + 1;
          run(i, j, held);
          return j + 1;
        }
        run(i, end, []);
      }
      function members(cls, i, end) {
        // Remember what class each field, parameter and local is, when it's one we know.
        for (let k = i; k < end - 1; k++) if (classes.has(v(k)) && isName(v(k + 1)) && v(k - 1) !== "class" && v(k - 1) !== "new") cls.typed.set(v(k + 1), v(k));
        let last = null;
        while (i < end) {
          const x = v(i);
          if (["class", "struct", "record", "interface", "enum"].includes(x) && isName(v(i + 1))) { i = type(i); last = null; continue; }
          if (x === "(" && last) {
            const close = past(i, "(", ")"), params = [];
            for (let k = i + 1, depth = 0; k < close; k++) {
              if ("(<[".includes(v(k))) depth++;
              if ((v(k) === "," || k === close - 1 || v(k) === "=") && !depth && isName(v(k - 1))) params.push(v(k - 1));
              if (")>]".includes(v(k))) depth--;
            }
            let k = close;
            while (k < end && !["{", "=>", ";", "="].includes(v(k))) k = v(k) === "(" ? past(k, "(", ")") : k + 1;
            if (v(k) === "{") { const e = past(k, "{", "}"); body(cls, last, params, k + 1, e - 1); i = e; }
            else if (v(k) === "=>") { let e = k; while (e < end && v(e) !== ";") e = v(e) === "(" ? past(e, "(", ")") : v(e) === "{" ? past(e, "{", "}") : e + 1; body(cls, last, params, k + 1, e); i = e + 1; }
            else i = k;
            last = null;
            continue;
          }
          if (x === "{") {
            const e = past(i, "{", "}");
            if (last) body(cls, last, [], i + 1, e - 1);
            i = e;
            continue;
          }
          if (x === "=" ) { while (i < end && v(i) !== ";") i = v(i) === "(" ? past(i, "(", ")") : v(i) === "{" ? past(i, "{", "}") : i + 1; last = null; continue; }
          if (x === "[") { i = past(i, "[", "]"); continue; }
          if (x === "<") { let k = i, depth = 0; do { if (v(k) === "<") depth++; if (v(k) === ">") depth--; k++; } while (depth && k < end); i = k; continue; }
          if (isName(x)) last = x;
          if (x === ";") last = null;
          i++;
        }
      }
      function type(i) {
        const kind = v(i);
        let n = i + 1;
        if (["class", "struct"].includes(v(n))) n++;
        let k = n + 1;
        while (k < t.length && v(k) !== "{" && v(k) !== ";") k = v(k) === "(" ? past(k, "(", ")") : k + 1;
        if (v(k) !== "{") return k + 1;
        const e = past(k, "{", "}");
        if (kind !== "enum" && kind !== "interface") members(classes.get(v(n)), k + 1, e - 1);
        return e;
      }
      // Top-level statements come before any type in a file.
      let first = 0;
      while (first < t.length && !(["class", "struct", "record", "interface", "enum", "namespace"].includes(v(first)) && isName(v(first + 1)))) first++;
      if (t.slice(0, first).some(x => x.v === "lock")) body({name: "Program", methods: new Map(), typed: new Map()}, "top level", [], 0, first);
      for (let i = 0; i < t.length;) i = ["class", "struct", "record", "interface", "enum"].includes(v(i)) && isName(v(i + 1)) ? type(i) : i + 1;
    }

    // The same argument the Tetnus checker makes: collect who holds what while taking what, then look for a ring.
    const label = m => m.cls.name + "." + m.name;
    for (const m of methods) m.takes = new Map(m.locks.map(l => [l.key, []]));
    for (let changed = true; changed;) {
      changed = false;
      for (const m of methods) for (const c of m.calls) for (const callee of c.target.methods.get(c.name) || [])
        for (const [key, via] of callee.takes) if (!m.takes.has(key)) { m.takes.set(key, [callee, ...via]); changed = true; }
    }
    const edges = new Map(), reports = [];
    const edge = (a, b, m, line, via) => {
      if (a === b) return; // C# locks can be taken again by the same thread.
      if (!edges.has(a)) edges.set(a, new Map());
      if (!edges.get(a).has(b)) edges.get(a).set(b, {m, line, via});
    };
    for (const m of methods) {
      for (const l of m.locks) for (const h of l.held) {
        if (h.param && l.param && h.raw !== l.raw) reports.push({file: m.file, line: l.line, message: label(m) + " locks its parameter " + h.raw + " and then " + l.raw +
          ". Two callers passing them the other way round will deadlock. Pick the order by something fixed, such as an id."});
        else edge(h.key, l.key, m, l.line, []);
      }
      for (const c of m.calls) for (const callee of c.target.methods.get(c.name) || []) for (const [key, via] of callee.takes) for (const h of c.held) edge(h.key, key, m, c.line, [callee, ...via]);
    }
    const trail = [], done = new Set();
    function visit(key) {
      if (done.has(key)) return;
      const start = trail.indexOf(key);
      if (start >= 0) {
        const ring = trail.slice(start), steps = ring.map((a, i) => {
          const b = ring[(i + 1) % ring.length], e = edges.get(a).get(b);
          return "  " + e.m.file + ":" + e.line + "  " + label(e.m) + " holds " + a + " and takes " + b + (e.via.length ? " through " + e.via.map(label).join(", ") : "");
        });
        const first = edges.get(ring[0]).get(ring[1 % ring.length]);
        reports.push({file: first.m.file, line: first.line, message: "Possible deadlock: these locks are taken in conflicting orders.\n" + steps.join("\n")});
        return;
      }
      trail.push(key);
      for (const next of edges.get(key)?.keys() || []) visit(next);
      trail.pop();
      done.add(key);
    }
    [...edges.keys()].forEach(visit);
    return {reports, locks: methods.reduce((n, m) => n + m.locks.length, 0), methods: methods.length};
  }
  T.lockjaw = scan;
})(globalThis.Tetnus);
