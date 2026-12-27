// Compatibility entry point. New integrations use the same CLI for all exercises.
process.argv.splice(2, 0, "demo", "monitor");
await import("./ph.mjs");
