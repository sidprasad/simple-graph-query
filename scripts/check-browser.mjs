// Run the shipped UMD in an offline srcdoc iframe with the sandbox used by
// spytial-py. The extra CSP exercises hosts that allow only plain inline JS.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function checkEvaluator() {
  try {
    const datum = {
      getTypes: () => [], getRelations: () => [], getAtoms: () => [],
      getAtomType: id => { throw new Error(`Unexpected atom ${id}`); },
    };
    const evaluator = new SimpleGraphQuery.SimpleGraphQueryEvaluator(datum);
    const query = "{x, y: (1+2+3) | x < y}";
    const expected = "[[1,2],[1,3],[2,3]]";
    if (JSON.stringify(evaluator.evaluateExpression(query)) !== expected) {
      throw new Error("Incorrect numeric comprehension");
    }
    const filtered = evaluator.evaluateExpression("{x,y: (1+2+3) | x=y and x=2}");
    if (JSON.stringify(filtered) !== "[[2,2]]") throw new Error("Lost an equality filter");
    for (let i = 0; i < 2; i++) {
      const { value, diagnostics } = evaluator.evaluateExpressionWithDiagnostics("Missing");
      if (!Array.isArray(value) || value.length || diagnostics[0]?.name !== "Missing") {
        throw new Error("Missing unresolved-name diagnostic");
      }
    }
    const atoms = Array.from({ length: 200_000 }, (_, i) => {
      const id = String(i);
      return { id, type: "Int", label: id };
    });
    const int = { id: "Int", types: ["Int"], atoms, isBuiltin: true };
    evaluator.datum = { ...datum, getAtoms: () => atoms, getTypes: () => [int], getAtomType: () => int };
    if (evaluator.evaluateExpression("min[Int] = 0 and max[Int] = 199999") !== true) {
      throw new Error("Incorrect extrema over a large integer domain");
    }
    parent.postMessage("passed", "*");
  } catch (error) {
    parent.postMessage(String(error), "*");
  }
}

const bundle = readFileSync(new URL("../dist/simple-graph-query.bundle.js", import.meta.url), "utf8");
const child = `<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; worker-src 'none'">
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${checkEvaluator})()</script>`;
const html = `<!doctype html><output>pending</output>
<iframe sandbox="allow-scripts allow-downloads allow-modals allow-popups"></iframe>
<script>
const frame = document.querySelector("iframe");
window.onmessage = event => {
  if (event.source === frame.contentWindow) document.querySelector("output").textContent = event.data;
};
frame.srcdoc = ${JSON.stringify(child).replace(/</g, "\\u003c")};
</script>`;

const dir = mkdtempSync(join(tmpdir(), "sgq-browser-"));
try {
  const page = join(dir, "index.html");
  writeFileSync(page, html);
  const dom = execFileSync(process.env.CHROME_BIN || "google-chrome", [
    "--headless", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`,
    "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
  ], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  const result = /<output>([^<]*)<\/output>/.exec(dom)?.[1];
  if (result !== "passed") throw new Error(`Browser embedding check: ${result ?? "no result"}`);
  console.log("Browser embedding check passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
