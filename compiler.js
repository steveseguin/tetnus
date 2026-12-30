// The same compiler runs in the playground and Node. No eval or host code.
(function (root) {
  "use strict";
  function compile(source) {
    const tokens = [...source.matchAll(/\/\/[^\n]*|\s+|[A-Za-z_]\w*|[0-9]+|==|./gu)]
      .filter(m => !/^\s|^\/\//.test(m[0]));
    tokens.push(Object.assign(["<end>"], {index:source.length}));
    let pos = 0;
    const peek = () => tokens[pos][0];
    function fail(message, token = tokens[pos]) {
      const lines = source.slice(0,token.index).split("\n");
      const col = lines.at(-1).length;
      throw new SyntaxError("TET " + lines.length + ":" + (col+1) + "  " + message +
        "\n" + source.split("\n")[lines.length-1] + "\n" + " ".repeat(col) + "^");
    }
    function take(expected) {
      if (peek() !== expected) fail("Expected '" + expected + "', found '" + peek() + "'");
      pos++;
    }
    const bindings = new Map();
    const statements = [];
    const prec = {"+":1, "-":1, "*":2};
    function expression(min = 1) {
      const token = tokens[pos], word = peek();
      let left;
      if (word === "(") {
        pos++;
        left = expression();
        take(")");
      } else if (/^[0-9]+$/.test(word)) {
        if (+word > 2147483647) fail("Integer literal exceeds int range");
        left = {literal:+word};
        pos++;
      } else if (word === "clone") {
        pos++;
        take("(");
        left = reference(true);
        take(")");
      } else {
        left = reference(false);
      }
      while (Object.hasOwn(prec,peek()) && prec[peek()] >= min) {
        const op = peek();
        pos++;
        left = {op,left,right:expression(prec[op]+1),token:tokens[pos-1]};
      }
      return left;
    }
    function reference(copy) {
      const name = peek(), binding = bindings.get(name);
      if (!binding) fail("Expected a number or declared variable, found '" + name + "'");
      if (binding.used) fail("Lockjaw: " + name + " already moved on line " + binding.used +
        ". Use clone(" + name + ") at the earlier use.");
      if (binding.dose && !copy)
        binding.used = source.slice(0,tokens[pos].index).split("\n").length;
      pos++;
      return {id:binding.id};
    }
    while (peek() !== "<end>") {
      const kind = peek();
      if (kind === "int" || kind === "Dose") {
        pos++;
        const name = peek();
        if (!/^[A-Za-z_]\w*$/.test(name) || ["clone","int","Dose","shot","Console"].includes(name))
          fail("Expected a variable name");
        if (bindings.has(name)) fail(name + " already declared");
        pos++;
        take("=");
        const expr = expression(), id = "v" + bindings.size;
        bindings.set(name,{id,dose:kind === "Dose"});
        statements.push({kind,id,expr});
      } else {
        if (kind === "Console") {
          take("Console"); take("."); take("WriteLine");
        } else if (kind === "shot") take("shot");
        else fail("Expected int, Dose, Console.WriteLine or shot");
        take("(");
        const expr = expression();
        if (kind === "shot") {
          take("==");
          statements.push({kind,expr,expected:expression(),token:tokens[pos-1]});
        } else statements.push({kind,expr});
        take(")");
      }
      take(";");
    }
    if (!statements.length) fail("Empty program");
    const values = new Map(), output = [];
    function value(e) {
      if (e.id) return values.get(e.id);
      if (!e.op) return e.literal;
      const a = value(e.left), b = value(e.right);
      const n = e.op === "+" ? a+b : e.op === "-" ? a-b : a*b;
      if (n < -2147483648 || n > 2147483647) fail("Integer overflow",e.token);
      return n;
    }
    // This straight-line language has no external inputs. Check every operation up front.
    for (const s of statements) {
      const n = value(s.expr);
      if (s.id) values.set(s.id,n);
      else if (s.expected) {
        const want = value(s.expected);
        if (n !== want) fail("Shot failed: got " + n + ", expected " + want,s.token);
      } else output.push(n);
    }
    function emit(target) {
      const rust = target === "rust", blood = target === "blood";
      if (!rust && !blood && target !== "cs") throw Error("Unknown target " + target);
      const render = e => e.id || (e.op ?
        "(" + render(e.left) + " " + e.op + " " + render(e.right) + ")" : String(e.literal));
      const lines = [];
      let printed = 0;
      for (const s of statements) {
        const x = render(s.expr);
        if (s.id) {
          const decl = rust ? "let "+s.id+": i32" : blood ? "let "+s.id+": i32" : "int "+s.id;
          lines.push(decl+" = "+x+(blood ? "" : ";"));
        } else if (blood) {
          // Blood's test runner checks each output against the reference machine.
          lines.push("assert "+x+" == "+(s.expected ? render(s.expected) : output[printed++]));
        } else if (s.expected) {
          const y = render(s.expected);
          lines.push(rust ? "assert_eq!("+x+", "+y+");" :
            "if ("+x+" != "+y+") throw new System.Exception(\"Shot failed\");");
        } else lines.push(rust ? 'println!("{}", '+x+');' : "System.Console.WriteLine("+x+");");
      }
      if (!rust && !blood) return lines.join("\n")+"\n";
      return (rust ? "fn main()" : 'test "Tetnus shots"')+" {\n    "+lines.join("\n    ")+"\n}\n";
    }
    return {output,shots:statements.filter(s=>s.expected).length,emit};
  }
  if (typeof module !== "undefined") module.exports = {compile};
  else root.Tetnus = {compile};
})(globalThis);
