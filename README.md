# Tetnus

[![Tetnus: a rusty nail through layers labelled C#, Rust and Blood](site/cover.png)](https://steveseguin.github.io/tetnus/)

[![Build status](https://github.com/steveseguin/tetnus/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/steveseguin/tetnus/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-c0183a)](LICENSE)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-a9481f)
![Booster: up to date](https://img.shields.io/badge/booster-up_to_date-2f8f77)
![Paradigm: shifted](https://img.shields.io/badge/paradigm-shifted-2b0714)
[![Stars](https://img.shields.io/github/stars/steveseguin/tetnus?style=social)](https://github.com/steveseguin/tetnus/stargazers)
[![Forks](https://img.shields.io/github/forks/steveseguin/tetnus?style=social)](https://github.com/steveseguin/tetnus/fork)
[![Issues](https://img.shields.io/github/issues/steveseguin/tetnus?label=symptoms)](https://github.com/steveseguin/tetnus/issues)

**Memory safe. Medically questionable. A paradigm shift for the industry.**

What happens when something C# cuts you, exposes you to Rust, and gets into your [Blood](https://github.com/anomalyco/blood)?

You get a small programming language: C# syntax, Rust's ownership rules, and backends that produce native code and WebAssembly. The name is a joke. The compiler isn't.

**[Try it in your browser](https://steveseguin.github.io/tetnus/)**. Your code never leaves the page.

```csharp
struct Patient { string name; List<int> doses; }

int Total(in Patient p) {                                     // in: borrowed, read only
    int total = 0;
    foreach (int dose in p.doses) { total += dose; }
    return total;
}
void Treat(ref Patient p, int dose) { p.doses.Add(dose); }    // ref: borrowed for changes
string Discharge(Patient p) { return $"{p.name} went home"; } // plain: given away

var ada = new Patient { name = "Ada", doses = new List<int>() };
Treat(ref ada, 42);
Console.WriteLine(Discharge(ada));
Console.WriteLine(Total(in ada));
```

```
TET 14:28  Lockjaw: ada already moved on line 13. Use clone(ada) at the earlier use.
Console.WriteLine(Total(in ada));
                           ^
```

## Use it

You need Node.js 18 or newer. There are no dependencies.

```sh
npx github:steveseguin/tetnus run app.tet
```

Or clone the repo and run `node tetnus`. The examples below call it `tetnus`.

| Command | What it does |
|---|---|
| `tetnus run FILE` | Runs a program |
| `tetnus check FILE` | Checks ownership, types and locks without running |
| `tetnus shot FILE` | Runs its `[Shot]` tests |
| `tetnus build FILE native` | Makes an executable with `rustc`, or with Blood if you add `--with blood` |
| `tetnus build FILE wasm` | Makes a WebAssembly (WASI) module with `rustc` |
| `tetnus build FILE rust\|cs\|blood` | Prints the generated source |
| `tetnus syringe FILE name=value` | Injects values or replacement functions, then runs |
| `tetnus vaccine add NAME SOURCE` | Installs a package |
| `tetnus lockjaw PATH` | Scans ordinary **C#** files for deadlocks |

## Lockjaw for real C#

This part is useful even if you never write a line of Tetnus. Point it at a C# project:

```sh
npx github:steveseguin/tetnus lockjaw src
```

```
src/Bank.cs:7  Possible deadlock: these locks are taken in conflicting orders.
  src/Bank.cs:7  Ledger.Post holds Ledger._gate and takes Audit.Sync through Audit.Record
  src/Bank.cs:14  Audit.Report holds Audit.Sync and takes Ledger._gate through Ledger.Total
```

It follows `lock` statements through method calls and across classes, and warns when a method locks two of its own parameters in the order the caller chose. It exits with an error when it finds something, so it can run in CI.

It reads tokens, not a full C# syntax tree. It doesn't follow `Monitor.Enter`, `SemaphoreSlim`, interfaces, inheritance or delegates, so a clean result isn't proof. A report means two code paths disagree about order. Check whether they can really run at the same time.

## What the compiler promises

- **No use after move.** Lists, dictionaries and structs have one owner. Use one after giving it away and the program doesn't compile, including across branches and loop passes.
- **No aliasing surprises.** A value lent with `ref` can't be used anywhere else in the same expression. You can't change a list while `foreach` is reading it.
- **No data races.** Threads can only reach `shared` values, and only inside `lock`.
- **No lock deadlocks.** If any two locks can be taken in both orders, directly or through calls, the program doesn't compile.
- **No null, and no silent overflow.** Integer arithmetic is checked. Bad indexes, missing keys and failed casts stop the program with a line number.

These hold for what the checker accepts. It's a young compiler, so if you find a hole, [report the symptom](https://github.com/steveseguin/tetnus/issues).

## The medicine cabinet

**Syringe** is dependency injection at compile time. Declare a slot with `inject int limit = 5;` and fill it with `tetnus syringe app.tet limit=2`. It can also swap one function for another with the same signature: `tetnus syringe app.tet Today=Tuesday`. Calls inside the replacement still reach the original, so it works for wrappers too.

**Vaccine** is the package manager. A package is one `.tet` file from a path, an `https` URL or `github:owner/repo/file.tet@ref`. It's copied into `vaccines/`, its SHA-256 goes into `vaccines.json`, and every run checks it again. Nothing in a package runs at install time.

**Shot** is the test runner. `[Shot] void Works() { shot(1 + 1 == 2); }`

## How it's tested

A small interpreter defines what every program means. CI runs a set of programs, plus randomly generated ones, through the interpreter and through real toolchains (`rustc`, `rustc` for WebAssembly, `dotnet` and `blood`), and the output has to match exactly. Programs that should stop with an error have to stop there too.

```sh
node --test test.js
node tests/conformance.js rust --fuzz 300     # or cs, wasm, blood
```

## What it can't do

There are no classes, generics, closures, exceptions, `async`, files or network. Input is `Console.In.ReadToEnd()`. The Blood backend doesn't support `shared` values or `Parallel` yet, and in WebAssembly parallel work runs one piece at a time. Strings copy when you use them, which is simple but not fast.

The [language guide](docs/language.md) has the rest.

## Star history

[![Star history](https://api.star-history.com/svg?repos=steveseguin/tetnus&type=Date)](https://star-history.com/#steveseguin/tetnus&Date)

## License

[MIT](LICENSE). Not a substitute for an actual tetanus shot.
