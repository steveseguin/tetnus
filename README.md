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

What happens when something C# cuts you, exposes you to Rust, and gets into your Blood?

A tiny experimental language with C#-style syntax, Rust-inspired moves and a test backend for [Blood](https://github.com/anomalyco/blood).

**[Try it in your browser](https://steveseguin.github.io/tetnus/)**, or open **index.html** locally. Your code never leaves the page. Pick **lockjaw.tet** and watch what happens to the output.

```csharp
Dose vial = 6 * 7;
int first = clone(vial);
int booster = vial;

Console.WriteLine(first + booster);
shot(first == 42);
shot(booster == first);
```

The program prints **84** and passes two shots.

## CLI

Use Node.js 18 or newer. No packages or install step.

```sh
node tetnus run examples/booster.tet
node tetnus shot examples/booster.tet
node tetnus check examples/lockjaw.tet   # intentionally fails
node tetnus vaccine left-pad             # package manager
node tetnus syringe examples/syringe.tet serum=21   # dependency injection
node --test test.js
```

- **Vaccine** is the package manager. There are no packages. It installs nothing and touches nothing, so it has a perfect safety record.
- **Syringe** is the dependency injector. It declares one `Dose` ahead of your program, then runs it. One needle, one use: read it twice and you get Lockjaw.

## How it works

- An immutable `int` can be read repeatedly. Reading a `Dose` consumes it. Use `clone(name)` before the move if you need a copy.
- Lockjaw catches a second move, even inside the same expression. It reports the line of the first move and points at the second.
- Arithmetic uses checked signed 32-bit integers. Use decimal literals, parentheses, multiplication, addition and subtraction. Evaluation is left to right within each precedence level.
- `Console.WriteLine(expression);` prints a number. `shot(actual == expected);` checks an assertion. All commands check all shots before producing output.
- Statements end in semicolons. Comments start with `//`. No loops, functions, external inputs or heap objects in v0.1. The safety slogan is a joke. This is a small move checker, not a general borrow checker.

## Generate code

```sh
node tetnus build examples/booster.tet rust > main.rs
rustc main.rs && ./main

dotnet new console -o Booster
node tetnus build examples/booster.tet cs > Booster/Program.cs
dotnet run --project Booster

blood new booster_test
node tetnus build examples/booster.tet blood > booster_test/main.blood
(cd booster_test && blood test)
```

The JavaScript front end resolves names, checks moves and evaluates this straight-line program before emitting source. Rust and C# get executable programs. Blood gets a test that checks each print against the reference result and preserves explicit shots. The generated code uses plain integers because the front end already enforced moves.

The included tests exercise the CLI jokes, the reference evaluator, diagnostics, generated source and playground logic. Native toolchains are separate. The Blood backend is experimental.

## Star history

[![Star history](https://api.star-history.com/svg?repos=steveseguin/tetnus&type=Date)](https://star-history.com/#steveseguin/tetnus&Date)

## License

[MIT](LICENSE). Not a substitute for an actual tetanus shot.
