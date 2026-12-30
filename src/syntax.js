// Source text to syntax tree. Loaded as a plain script in the browser and by require() in Node.
(function (T) {
  "use strict";

  // Every error points at a place: {src: {name, text}, pos}.
  function lineOf(at) {
    return at.src.text.slice(0, at.pos).split("\n").length;
  }
  function fail(message, at) {
    const line = lineOf(at), text = at.src.text.split("\n")[line - 1].replace(/\r$/, "");
    const col = at.pos - (at.src.text.lastIndexOf("\n", at.pos - 1) + 1);
    const error = new SyntaxError("TET " + (at.src.name ? at.src.name + " " : "") + line + ":" + (col + 1) +
      "  " + message + "\n" + text + "\n" + text.slice(0, col).replace(/[^\t]/g, " ") + "^");
    Object.assign(error, {line, col: col + 1, plain: message});
    throw error;
  }

  const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_]\w*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?L?|\$?"|\|\||&&|[=!<>+\-*\/%]=|\+\+|--|=>|[-+*\/%=<>!?:;,.(){}\[\]]/y;
  const ESCAPES = {n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"', 0: "\0"};

  function lex(src, from = 0, to = src.text.length) {
    const text = src.text, tokens = [];
    let pos = from;
    const at = p => ({src, pos: p});
    function string(start, holes) {
      const parts = [];
      let chunk = "";
      for (;;) {
        if (pos >= to || text[pos] === "\n") fail("This string never ends", at(start));
        const c = text[pos++];
        if (c === '"') break;
        if (c === "\\") {
          const e = text[pos++];
          if (e === "u") {
            const hex = /^[0-9a-fA-F]{4}/.exec(text.slice(pos, pos + 4)), code = hex && parseInt(hex[0], 16);
            if (!hex || (code >= 0xd800 && code <= 0xdfff)) fail("Expected four hex digits for one character after \\u", at(pos - 2));
            chunk += String.fromCharCode(code);
            pos += 4;
          } else if (Object.hasOwn(ESCAPES, e)) chunk += ESCAPES[e];
          else fail("Unknown escape \\" + e, at(pos - 2));
        } else if (holes && (c === "{" || c === "}")) {
          if (text[pos] === c) { chunk += c; pos++; continue; }
          if (c === "}") fail("Write }} for a plain brace", at(pos - 1));
          const open = pos;
          for (let depth = 1; ; pos++) {
            if (pos >= to || text[pos] === "\n") fail("This { never closes", at(open - 1));
            if (text[pos] === '"') {
              for (pos++; text[pos] !== '"'; pos++) {
                if (pos >= to || text[pos] === "\n") fail("This { never closes", at(open - 1));
                if (text[pos] === "\\") pos++;
              }
            } else if (text[pos] === "{") depth++;
            else if (text[pos] === "}" && !--depth) break;
          }
          parts.push(chunk, lex(src, open, pos));
          chunk = "";
          pos++;
        } else chunk += c;
      }
      parts.push(chunk);
      return parts;
    }
    while (pos < to) {
      TOKEN.lastIndex = pos;
      const m = TOKEN.exec(text);
      if (!m || pos + m[0].length > to)
        fail("Unexpected character '" + String.fromCodePoint(text.codePointAt(pos)) + "'", at(pos));
      const v = m[0], start = pos;
      pos += v.length;
      if (/^\s|^\/[\/*]/.test(v)) continue;
      if (text.startsWith("/*", start)) fail("This comment never ends", at(start));
      if (v === '"' || v === '$"') tokens.push({k: "str", v, parts: string(start, v[0] === "$"), at: at(start)});
      else tokens.push({k: /^[A-Za-z_]/.test(v) ? "id" : /^\d/.test(v) ? "num" : "op", v, at: at(start)});
    }
    tokens.push({k: "end", v: "end of " + (to < text.length ? "expression" : "file"), at: at(to)});
    return tokens;
  }

  const KEYWORDS = new Set(("if else while for foreach in ref return break continue new true false struct const using lock " +
    "int long double bool string void var List Dictionary Dose clone shot inject shared Console Math Parallel null class").split(" "));
  const LEVELS = [["||"], ["&&"], ["==", "!="], ["<", ">", "<=", ">="], ["+", "-"], ["*", "/", "%"]];

  function parse(src) {
    let tokens = lex(src), pos = 0, depth = 0;
    const tok = () => tokens[pos], is = v => tok().v === v && tok().k !== "str";
    const next = (n = 1) => tokens[Math.min(pos + n, tokens.length - 1)];
    const eat = v => is(v) && Boolean(++pos);
    function need(v) {
      if (!eat(v)) fail("Expected '" + v + "', found '" + tok().v + "'", tok().at);
    }
    function name(what) {
      const t = tok();
      if (t.k !== "id" || KEYWORDS.has(t.v)) fail("Expected " + what + ", found '" + t.v + "'", t.at);
      if (/^tet_|^_+$/.test(t.v)) fail("Names can't start with tet_ or be only underscores", t.at);
      pos++;
      return t.v;
    }
    // Nesting guard: a clean error beats a blown stack.
    function deeper(work) {
      if (++depth > 200) fail("This is nested too deeply", tok().at);
      const result = work();
      depth--;
      return result;
    }

    function type() {
      const t = tok(), at = t.at;
      if (t.k !== "id") fail("Expected a type, found '" + t.v + "'", at);
      pos++;
      if (t.v === "List") {
        need("<");
        const item = type();
        need(">");
        return {list: item, at};
      }
      if (t.v === "Dictionary") {
        need("<");
        const key = type();
        need(",");
        const value = type();
        need(">");
        return {key, value, at};
      }
      if (is(".") && next().k === "id") {
        pos++;
        return {name: t.v + "." + tokens[pos++].v, at};
      }
      return {name: t.v, at};
    }
    // Is there a type followed by a name here? Looks ahead without committing.
    function declares() {
      if (tok().k !== "id") return false;
      const start = pos;
      try {
        type();
        return tok().k === "id" && !KEYWORDS.has(tok().v);
      } catch {
        return false;
      } finally {
        pos = start;
      }
    }

    const expression = () => deeper(() => {
      const c = binary(0);
      if (!is("?")) return c;
      const at = tok().at;
      pos++;
      const a = expression();
      need(":");
      return {k: "cond", c, a, b: expression(), at};
    });
    function binary(level) {
      if (level === LEVELS.length) return unary();
      let l = binary(level + 1);
      while (tok().k === "op" && LEVELS[level].includes(tok().v)) {
        const {v: op, at} = tok();
        pos++;
        l = {k: "bin", op, l, r: binary(level + 1), at};
      }
      return l;
    }
    function unary() {
      const {at} = tok();
      if (is("-") && next().k === "num") {
        pos++;
        return postfix(number(true, at));
      }
      if (is("-") || is("!")) {
        const op = tok().v;
        pos++;
        return {k: "un", op, e: deeper(unary), at};
      }
      if (is("(") && ["int", "long", "double"].includes(next().v) && next(2).v === ")") {
        const to = next().v;
        pos += 3;
        return {k: "cast", to, e: deeper(unary), at};
      }
      return postfix(primary());
    }
    function number(negative, at) {
      const raw = tok().v, sign = negative ? "-" : "";
      pos++;
      if (/[.eE]/.test(raw)) {
        if (raw.endsWith("L")) fail("L is for whole numbers", at);
        if (!Number.isFinite(Number(raw))) fail("This number is too big for double", at);
        return {k: "lit", type: "double", v: Number(sign + raw), at};
      }
      const v = BigInt(sign + raw.replace("L", ""));
      if (raw.endsWith("L")) {
        if (v !== BigInt.asIntN(64, v)) fail("Integer literal exceeds long range", at);
        return {k: "lit", type: "long", v, at};
      }
      if (v !== BigInt.asIntN(32, v)) fail("Integer literal exceeds int range. Add an L to make it a long", at);
      return {k: "lit", type: "int", v: Number(v), at};
    }
    function args() {
      const list = [];
      need("(");
      while (!is(")")) {
        const at = tok().at, how = eat("in") ? "in" : eat("ref") ? "ref" : "value";
        list.push({how, e: expression(), at});
        if (!eat(",")) break;
      }
      need(")");
      return list;
    }
    function primary() {
      const t = tok(), at = t.at;
      if (t.k === "num") return number(false, at);
      if (t.k === "str") {
        pos++;
        if (t.v === '"') return {k: "lit", type: "string", v: t.parts[0], at};
        return {k: "text", parts: t.parts.map((p, i) => {
          if (!(i % 2)) return p;
          const outer = [tokens, pos];
          [tokens, pos] = [p, 0];
          const e = expression();
          if (is(":")) fail("Format specifiers aren't supported", tok().at);
          if (tok().k !== "end") fail("Expected '}', found '" + tok().v + "'", tok().at);
          [tokens, pos] = outer;
          return e;
        }), at};
      }
      if (eat("(")) {
        const e = expression();
        need(")");
        return e;
      }
      if (is("true") || is("false")) {
        pos++;
        return {k: "lit", type: "bool", v: t.v === "true", at};
      }
      if (is("null")) fail("There is no null in Tetnus", at);
      if (is("clone") || is("shot")) {
        pos++;
        need("(");
        const e = expression();
        need(")");
        return {k: t.v, e, at};
      }
      if (eat("new")) {
        const made = type(), fields = [], items = [];
        if (eat("(")) need(")");
        else if (!is("{")) fail("Expected '(' or '{', found '" + tok().v + "'", tok().at);
        if (eat("{")) {
          while (!is("}")) {
            if (made.name) {
              const f = tok(), field = name("a field name");
              need("=");
              fields.push({name: field, e: expression(), at: f.at});
            } else items.push(expression());
            if (!eat(",")) break;
          }
          need("}");
        }
        return {k: "new", made, fields, items, at};
      }
      if (t.k !== "id" || (KEYWORDS.has(t.v) && !["Console", "Math", "Parallel", "int", "long"].includes(t.v)))
        fail("Expected a value, found '" + t.v + "'", at);
      pos++;
      if (is("(")) return {k: "call", name: t.v, args: args(), at};
      return {k: "var", name: t.v, at};
    }
    function postfix(e) {
      for (let steps = 0; ; steps++) {
        if (steps > 200) fail("This is nested too deeply", tok().at);
        if (is(".")) {
          pos++;
          const t = tok();
          if (t.k !== "id") fail("Expected a member name, found '" + t.v + "'", t.at);
          pos++;
          e = is("(") ? {k: "method", obj: e, name: t.v, args: args(), at: t.at} : {k: "field", obj: e, name: t.v, at: t.at};
        } else if (is("[")) {
          const at = tok().at;
          pos++;
          e = {k: "index", obj: e, i: expression(), at};
          need("]");
        } else return e;
      }
    }

    function block() {
      need("{");
      const body = [];
      while (!is("}")) {
        if (tok().k === "end") need("}");
        body.push(statement());
      }
      pos++;
      return body;
    }
    const body = () => is("{") ? block() : [statement()];
    function declaration() {
      const at = tok().at, declared = type(), nameAt = tok().at, id = name("a variable name");
      if (is(";")) fail(id + " needs a starting value", nameAt);
      need("=");
      return {k: "let", declared, name: id, e: expression(), at, nameAt};
    }
    // Declaration, assignment, ++, -- or a call. Shared by statements and for headers.
    function simple() {
      if (declares()) return declaration();
      const at = tok().at;
      if (["int", "long", "double", "bool", "string", "var", "Dose", "List", "Dictionary"].includes(tok().v) && !(next().v === ".")) return declaration();
      if (is("++") || is("--")) fail("Write " + next().v + tok().v + " instead", at);
      const e = expression(), op = tok();
      if (["=", "+=", "-=", "*=", "/=", "%="].includes(op.v) && op.k === "op") {
        pos++;
        return {k: "set", to: e, op: op.v.slice(0, -1), e: expression(), at: op.at};
      }
      if (is("++") || is("--")) {
        pos++;
        return {k: "set", to: e, op: op.v[0], e: {k: "lit", type: "int", v: 1, at: op.at}, at: op.at};
      }
      if (!["call", "method", "shot"].includes(e.k)) fail("This does nothing on its own. Expected a call or an assignment", e.at);
      return {k: "do", e, at};
    }
    const statement = () => deeper(() => {
      const at = tok().at;
      if (is("{")) return {k: "block", body: block(), at};
      if (eat("if")) {
        need("(");
        const c = expression();
        need(")");
        const then = body();
        return {k: "if", c, then, other: eat("else") ? body() : null, at};
      }
      if (eat("while")) {
        need("(");
        const c = expression();
        need(")");
        return {k: "while", c, body: body(), at};
      }
      if (eat("for")) {
        need("(");
        const init = is(";") ? null : simple();
        need(";");
        const c = is(";") ? {k: "lit", type: "bool", v: true, at} : expression();
        need(";");
        const step = is(")") ? null : simple();
        if (step?.k === "let") fail("The last part of a for can't declare a variable", step.at);
        need(")");
        return {k: "for", init, c, step, body: body(), at};
      }
      if (eat("foreach")) {
        need("(");
        const declared = type(), nameAt = tok().at, id = name("a variable name");
        need("in");
        const e = expression();
        need(")");
        return {k: "foreach", declared, name: id, e, body: body(), at, nameAt};
      }
      if (eat("lock")) {
        need("(");
        const nameAt = tok().at, id = name("the name of a shared value");
        need(")");
        return {k: "lock", name: id, body: body(), at, nameAt};
      }
      if (eat("return")) {
        const e = is(";") ? null : expression();
        need(";");
        return {k: "return", e, at};
      }
      if (is("break") || is("continue")) {
        const k = tok().v;
        pos++;
        need(";");
        return {k, at};
      }
      const s = simple();
      need(";");
      return s;
    });

    const tree = {src, uses: [], structs: [], globals: [], functions: [], body: []};
    function fn(shot) {
      const at = tok().at, returns = type(), nameAt = tok().at, id = name("a function name"), params = [];
      need("(");
      while (!is(")")) {
        const how = eat("in") ? "in" : eat("ref") ? "ref" : "value", declared = type(), pAt = tok().at;
        params.push({how, declared, name: name("a parameter name"), at: pAt});
        if (!eat(",")) break;
      }
      need(")");
      tree.functions.push({name: id, returns, params, body: block(), shot, at, nameAt});
    }
    while (tok().k !== "end") {
      const at = tok().at;
      if (eat("using")) {
        const nameAt = tok().at;
        tree.uses.push({name: name("a package name"), at: nameAt});
        need(";");
      } else if (eat("struct")) {
        const nameAt = tok().at, id = name("a struct name"), fields = [];
        need("{");
        while (!eat("}")) {
          eat("public");
          const declared = type(), fAt = tok().at;
          fields.push({declared, name: name("a field name"), at: fAt});
          need(";");
        }
        tree.structs.push({name: id, fields, at: nameAt});
      } else if (is("const") || is("inject") || is("shared")) {
        const k = tok().v;
        pos++;
        const declared = type(), nameAt = tok().at, id = name("a name");
        let e = null;
        if (k !== "inject" || is("=")) {
          need("=");
          e = expression();
        }
        need(";");
        tree.globals.push({k, declared, name: id, e, at: nameAt});
      } else if (is("[")) {
        pos++;
        if (!is("Shot")) fail("The only attribute is [Shot]", tok().at);
        pos++;
        need("]");
        fn(true);
      } else if (is("void") || (() => {
        const start = pos, yes = declares() && (type(), next().v === "(");
        pos = start;
        return yes;
      })()) fn(false);
      else if (is("class") || is("public") || is("static")) fail("No classes here. Write functions and structs at the top level", at);
      else tree.body.push(statement());
    }
    return tree;
  }

  Object.assign(T, {fail, lineOf, parse});
})(globalThis.Tetnus ??= {});
