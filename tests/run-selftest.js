// Runs the seed and the full loophole suite in node, on the same sql.js build the browser uses.
const path = require("path");
global.SDRules = require("../assets/js/rules.js");
global.SDEngine = require("../assets/js/engine.js");
global.SDSeed = require("../assets/js/seed.js");
global.SDFixtures = require("../assets/js/fixtures.js");
const initSqlJs = require("../vendor/sql-wasm.js");
(async () => {
  const SQL = await initSqlJs({ locateFile: (f) => path.join(__dirname, "..", "vendor", f) });
  const { runAll } = require("../assets/js/selftest.js");
  const res = await runAll(SQL, { quick: process.argv.includes("--quick") });
  let fail = 0;
  for (const g of res) for (const t of g.tests) { if (!t.ok) fail++; console.log((t.ok ? "PASS " : "FAIL ") + g.name + " :: " + t.name + (t.ok ? "" : "  -> " + t.detail)); }
  const n = res.reduce((s, g) => s + g.tests.length, 0);
  console.log(`\n${n - fail}/${n} checks passed`);
  process.exit(fail ? 1 : 0);
})();
