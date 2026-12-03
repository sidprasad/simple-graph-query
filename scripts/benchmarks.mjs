function makeInstance(n, degree) {
  const nodes = [];
  const ints = [];
  const edge = [];
  const id = [];
  for (let i = 0; i < n; i++) {
    nodes.push({ _: "atom", id: `N${i}`, label: `node ${i}`, type: "Node" });
    ints.push({ _: "atom", id: String(i), label: String(i), type: "Int" });
    id.push({ atoms: [`N${i}`, String(i)], types: ["Node", "Int"] });
    for (let d = 1; d <= degree; d++) {
      edge.push({ atoms: [`N${i}`, `N${(i * 7 + d * 13) % n}`], types: ["Node", "Node"] });
    }
  }
  const types = [
    { _: "type", id: "Node", types: ["Node"], atoms: nodes, meta: { builtin: false } },
    { _: "type", id: "Int", types: ["Int"], atoms: ints, meta: { builtin: true } },
  ];
  const relations = [
    { _: "relation", id: "Node<:edge", name: "edge", types: ["Node", "Node"], tuples: edge },
    { _: "relation", id: "Node<:id", name: "id", types: ["Node", "Int"], tuples: id },
  ];
  const atoms = nodes.concat(ints);
  return {
    getTypes: () => types,
    getRelations: () => relations,
    getAtoms: () => atoms,
    getAtomType: (atomId) => types.find((t) => t.atoms.some((a) => a.id === atomId)),
  };
}

const QUERIES = {
  join: "Node.edge",
  labels: "@:Node",
  label_filter: '{x: Node | @:x = "node 0"}',
  numeric_equal: "{x,y: Int | x=y}",
  closure: "^edge",
  setops: "(edge + ~edge) - (edge & ~edge)",
  quant1: "all x: Node | some x.edge",
  quant1_name: "all x: Node | x.edge in Node",
  quant2_first: "some x, y: Node | x = y",
  quant2_numeric_first: "some x, y: Int | x < y",
  restrict: "(Node <: edge) :> Node",
  quant2_member: "{x, y: Node | x->y in edge}",
  quant2_numeric: "{x, y: Node | y.id = add[x.id, 1]}",
  reach: "{x: Node | some x.^edge}",
  reach_paren: "{x: Node | some x.(^edge)}",
};

// One untimed evaluation per query warms the JS engine. Timed samples still
// start on fresh evaluators. The repeat column measures a separate cache hit.
export function runBenchmarks(Evaluator, nodes, only, log) {
  if (!Number.isSafeInteger(nodes) || nodes < 1) throw new Error("Expected a positive integer node count");
  if (only && !Object.hasOwn(QUERIES, only)) {
    throw new Error(`Unknown query '${only}'. Choose from ${Object.keys(QUERIES).join(", ")}`);
  }
  const instance = makeInstance(nodes, 3);
  const evaluator = new Evaluator(instance);
  const start = performance.now();
  evaluator.getExpressionParseTree("all x: Node | some x.edge");
  const firstParse = performance.now() - start;
  const warmStart = performance.now();
  for (let i = 0; i < 200; i++) {
    evaluator.getExpressionParseTree(`{x, y: Node | x->y in edge${" and some y.edge".repeat(i % 5)}}`);
  }
  const warmParse = (performance.now() - warmStart) / 200;
  log(`Parse (ms): first ${firstParse.toFixed(1)}, then ${warmParse.toFixed(3)} per uncached parse`);
  log(`${nodes} nodes, ${3 * nodes} input edges. Median of 5 samples (ms)`);
  log("query                 fresh    repeat     result");

  for (const [name, query] of Object.entries(QUERIES)) {
    if (only && name !== only) continue;
    const fresh = [];
    const repeats = [];
    let summary;
    for (let i = 0; i <= 5; i++) {
      const evaluator = new Evaluator(instance);
      const start = performance.now();
      const result = evaluator.evaluateExpression(query);
      const elapsed = performance.now() - start;
      if (result?.error) throw result.error;
      if ((name === "quant2_first" && result !== true) ||
          (name === "quant2_numeric_first" && result !== (nodes > 1))) {
        throw new Error(`Unexpected result for ${name}: ${result}`);
      }
      summary = Array.isArray(result) ? `${result.length} tuples` : String(result);
      const repeatStart = performance.now();
      for (let j = 0; j < 100; j++) evaluator.evaluateExpression(query);
      const repeat = (performance.now() - repeatStart) / 100;
      if (i > 0) {
        fresh.push(elapsed);
        repeats.push(repeat);
      }
    }
    const median = samples => samples.sort((a, b) => a - b)[2];
    log(`${name.padEnd(19)} ${median(fresh).toFixed(1).padStart(7)} ${median(repeats).toFixed(4).padStart(9)}     ${summary}`);
  }
}
