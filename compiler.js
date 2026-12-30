// Node entry point. The browser loads the same files with script tags.
for (const part of ["syntax", "check", "run", "emit", "blood", "lockjaw"]) require("./src/" + part + ".js");
module.exports = globalThis.Tetnus;
