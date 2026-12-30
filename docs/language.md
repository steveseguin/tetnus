# Tetnus language guide

If something isn't mentioned here, assume it works the way C# does or doesn't exist.

## Programs

Statements at the top level run in order. You can write `void Main()` instead, but not both. Functions, structs and top-level values can appear anywhere in the file.

## Types

| Type | Notes |
|---|---|
| `int`, `long` | 32 and 64 bits, always checked for overflow. Write `5L` for a long |
| `double` | Prints the shortest digits that read back as the same number, never with an exponent |
| `bool`, `string` | `Length` and `Substring` count whole characters (code points), not UTF-16 units |
| `List<T>` | `Add`, `RemoveAt`, `Clear`, `Sort`, `Reverse`, `Contains`, `Count`, `[i]` |
| `Dictionary<K, V>` | Keys are `int`, `long` or `string`. `ContainsKey`, `Remove`, `Clear`, `Count`, `Keys`, `[k]`. `Keys` is a new, sorted list |
| `struct` | Named fields. `new` has to set all of them |
| `Dose` | An `int` you can use once |

`int` widens to `long` and `double`, and `long` widens to `double`. Everything else needs a cast, and a cast that doesn't fit stops the program. There's no `null`, and every variable needs a starting value. `var` works.

Strings have `Length`, `Substring`, `Contains`, `StartsWith`, `EndsWith`, `Replace`, `Split`, `Trim`, `ToUpper` and `ToLower`. The last two change ASCII letters only.

Also available: `Console.WriteLine`, `Console.Write`, `Console.In.ReadToEnd`, `int.Parse`, `long.Parse`, `Math.Max`, `Math.Min`, `Math.Abs`, `Math.Sqrt`, `Math.Floor`.

## Ownership

Numbers, bools and strings copy when you use them. Lists, dictionaries, structs and Doses **move**: after `var b = a;` or `F(a)`, `a` is gone until you give it a new value.

| You write | It means | In Rust |
|---|---|---|
| `F(a)` | Give it away | `f(a)` |
| `F(in a)` | Lend it, read only | `f(&a)` |
| `F(ref a)` | Lend it for changes | `f(&mut a)` |
| `F(clone(a))` | Give away a copy | `f(a.clone())` |

- You can't move something out of a list, a field or a borrow. Clone it.
- If an expression gives something away or lends it with `ref`, nothing else in that expression can use it. Split it into two statements.
- Nothing can change or move a list while `foreach` is reading it.
- Borrows only exist for the length of a call, so there are no lifetimes to write.

## Threads

```csharp
shared int total = 0;
void Add(int i) { lock (total) { total += i; } }
Parallel.For(0, 1000, Add);
Parallel.Invoke(First, Second);
```

A `shared` value belongs to its lock. Inside `lock (total) { }` you can use `total` like a variable you've been lent with `ref`. Outside, you can't touch it. `Parallel.Invoke` and `Parallel.For` take functions by name and wait for all of them to finish.

Lockjaw refuses the program when a lock could be taken while it's already held, or when two locks could be taken in both orders. It follows calls, including calls made through `Parallel`. It doesn't check whether two paths can really run at once, so it sometimes refuses a program that would have been fine. Taking locks in one fixed order always satisfies it.

## Values, injection and packages

`const` values and `inject` slots hold numbers, bools or strings. `inject int limit = 5;` has a default. `inject int limit;` has to be filled.

`using dosage;` brings in a package. Use its contents by name: `dosage.Cap(9)`, `dosage.Plan`, `dosage.Limit`. A package can hold functions, structs and values, but no loose statements.

## Tests

`shot(condition);` stops the program if the condition is false. With `==` it also shows both sides. `tetnus shot` runs each `[Shot]` function with fresh `shared` values. In generated Rust they become `#[test]` functions, in Blood they become `test` blocks, and in C# you run them with `--shots`. Generated tests share one copy of the `shared` values.

## Building

- Rust: compile with `-C overflow-checks=on`. `tetnus build FILE native` does this for you. Without it, optimized builds let integers wrap.
- C#: needs .NET 8 or newer.
- Blood: tested with 0.0.28. It's a pre-alpha language and may change.
