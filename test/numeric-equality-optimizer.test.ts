import { SimpleGraphQueryEvaluator } from "../src";
import * as optimizer from "../src/NumericConstraintOptimizer";
import { TTTDataInstance } from "./testdatainstances";
import { errorMessage } from "./helpers";

const datum = new TTTDataInstance();

function evaluate(evaluator: SimpleGraphQueryEvaluator, query: string) {
  const { value, diagnostics } = evaluator.evaluateExpressionWithDiagnostics(query);
  // Stack traces reflect the call site. The message and diagnostics are public.
  return { value: errorMessage(value) ?? value, diagnostics };
}

describe("numeric equality fast path", () => {
  it("uses the shortcut for the whole numeric predicate in either operand order", () => {
    const ev = new SimpleGraphQueryEvaluator(datum);
    const generate = jest.spyOn(optimizer, "generateOptimizedNumericCombinations");
    try {
      for (const body of ["x = y", "y /* same pair */ = x"]) {
        const result = ev.evaluateExpression(`{x: (2+1), y: (1+2) | ${body}}`);
        expect(result).toEqual([[2, 2], [1, 1]]);
      }
      expect(generate.mock.calls.map(([, , p]) => p)).toEqual([
        { type: "equal", leftVar: "x", rightVar: "y" },
        { type: "equal", leftVar: "x", rightVar: "y" },
      ]);
    } finally {
      generate.mockRestore();
    }
  });

  it("counts every binding even when distinct Int IDs coerce to the same number", () => {
    const atoms = ["1", "01", "2"].map(id => ({ id, label: id, type: "Int" }));
    const type = { id: "Int", types: ["Int"], isBuiltin: true, atoms };
    const ev = new SimpleGraphQueryEvaluator({
      getTypes: () => [type], getAtoms: () => atoms, getRelations: () => [], getAtomType: () => type,
    });
    expect(ev.evaluateExpression("one x: Int, y: 1 | x=y")).toBe(false);
    expect(ev.evaluateExpression("two x: Int, y: 1 | x=y")).toBe(true);
    expect(ev.evaluateExpression("{x,y: Int | x=y}")).toEqual([[1,1], [2,2]]);
  });

  it.each([
    "x=y and x=2", "x=y or y=2", "x=y implies x=2 else y=2",
    "x+1=y", "x=add[y,0]", "x=(@num:y)", "x=y.id", "x=(y or false)",
    "(x=y)=true", "some z: x | z=y", "x=y and Missing", "notx=y", "x=x",
  ])("refuses to replace the predicate %s", body => {
    const ev = new SimpleGraphQueryEvaluator(datum);
    const predicate = ev.getExpressionParseTree(body).expr();
    expect(optimizer.detectNumericComparisonPattern(predicate, ["x", "y"])).toBeNull();
  });

  // Each of the 64 domain pairs has a JS oracle independent of the visitor.
  // Include an empty domain in either position, distinct orders, partial
  // overlap and disjoint sets. Compare ordered tuples, not just cardinality.
  it.each(["comprehension", "all", "no", "some", "lone", "one", "two"])(
    "agrees with enumeration for %s on every pair of small domains", kind => {
      const subsets = (values: number[]) => Array.from({ length: 8 },
        (_, mask) => values.filter((_, i) => (mask & (1 << i)) !== 0));
      const domain = (xs: number[]) => xs.length ? "(" + xs.join(" + ") + ")" : "none";
      for (const left of subsets([2, -1, 0])) {
        for (const right of subsets([-1, 0, 2])) {
          const pairs = left.flatMap(x => right.map(y => [x, y]));
          const matches = pairs.filter(([x, y]) => x === y);
          const answers: Record<string, number[][] | boolean> = {
            comprehension: matches, all: matches.length === pairs.length,
            no: !matches.length, some: matches.length > 0,
            lone: matches.length <= 1, one: matches.length === 1, two: matches.length === 2,
          };
          const body = `x: ${domain(left)}, y: ${domain(right)} | y = x`;
          const query = kind === "comprehension" ? `{${body}}` : `${kind} ${body}`;
          expect(evaluate(new SimpleGraphQueryEvaluator(datum), query))
            .toEqual({ value: answers[kind], diagnostics: [] });
        }
      }
    }
  );

  it.each([
    // Only a complete comparison between two distinct, locally bound numbers
    // qualifies. Match both the value (including errors) and replayed warnings.
    "{x,y: (1+2) | x=y and x=2}",
    "{x,y: (1+2) | x=y or y=2}",
    "{x,y: (1+2) | x=y implies x=2 else y=2}",
    "{x,y: (1+2) | (x=y) and no Missing}",
    "{x,y: (1+2) | x=y and max[none]=0}",
    "{x,y: (1+2) | x+1=y}",
    "{x,y: (1+2) | add[x,1]=y}",
    "{x,y: (1+2) | @num:x=y}",
    "{x,y: (1+2) | x.id=y}",
    "{x,y: (1+2) | (x=y)=true}",
    "{x,y: (1+2) | x=x}",
    "{x,y: (1+2) | not x!=y}",
    "{x,y: (1+2) | notx=y}",
    "{notx,y: (1+2) | notx=y}",
    "{`x+z`,y: (1+2) | x+z=y}",
    "{`x=y`,x: (1+2) | `x=y`=x}",
    "{true,y: (1+2) | true=y}",
    "{x: (1+2), y: (\"1\"+2) | x=y}",
    "{x: (1->2), y: (1+2) | x=y}",
    "{x: (1+2), y: 2, z: (2+1) | z=x}",
    "{x,y: (1+2) | some x: 2 | x=y}",
    "{z: (1+2) | some x: 1, y: 2 | x=z}",
    "{x: Missing, y: (1+2) | x=y}",
    "all x,y: (1+2) | x=y",
    "some disj x,y: (1+2) | x=y",
    "sum x,y: (1+2) | x=y",
  ])("agrees with the unoptimized interpreter for %s", query => {
    const ev = new SimpleGraphQueryEvaluator(datum);
    const cold = evaluate(ev, query);
    const warm = evaluate(ev, query);
    const disable = jest.spyOn(optimizer, "detectNumericComparisonPattern").mockReturnValue(null);
    try {
      const reference = evaluate(new SimpleGraphQueryEvaluator(datum), query);
      expect(cold).toEqual(reference);
      expect(warm).toEqual(reference);
    } finally {
      disable.mockRestore();
    }
  });

  it("distinguishes a name beginning with 'not' from negation, including its warning", () => {
    const ev = new SimpleGraphQueryEvaluator(datum);
    const query = "{x,y: (1+2) | notx=y}";
    for (let i = 0; i < 2; i++) {
      const result = ev.evaluateExpressionWithDiagnostics(query);
      expect(result.value).toEqual([]);
      expect(result.diagnostics.map(d => d.name)).toEqual(["notx"]);
    }
    expect(ev.evaluateExpression("{x,y: (1+2) | not x=y}")).toEqual([[1,2],[2,1]]);
  });
});
