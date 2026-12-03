// npm run bench -- [nodes] [query-name]
import { createRequire } from "node:module";
import { runBenchmarks } from "./benchmarks.mjs";

const require = createRequire(import.meta.url);
const { SimpleGraphQueryEvaluator } = require("../dist/index.js");

console.log(`Node ${process.version}`);
runBenchmarks(SimpleGraphQueryEvaluator, Number(process.argv[2] ?? 300), process.argv[3], console.log);
