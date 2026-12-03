import { SimpleGraphQueryEvaluator } from "../src";
import { IAtom, IDataInstance } from "../src/types";
import { errorMessage } from "./helpers";

function graph(atoms: IAtom[]): IDataInstance {
  const type = { id: "Node", types: ["Node"], atoms, isBuiltin: false };
  return { getTypes: () => [type], getRelations: () => [], getAtoms: () => atoms, getAtomType: () => type };
}

function nodes(count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: `N${i}`, type: "Node", label: `label ${i}` }));
}

describe("per-query atom label lookups", () => {
  it.each([200, 500, 1000])("scans the atom array a bounded number of times for %i labels", n => {
    const atoms = nodes(n);
    const datum = graph(atoms);
    const getAtoms = jest.spyOn(datum, "getAtoms");
    const ev = new SimpleGraphQueryEvaluator(datum);
    expect(ev.evaluateExpression("@:Node")).toEqual(atoms.map(a => [a.label]));
    expect(getAtoms.mock.calls.length).toBeLessThan(16);
    // A different expression on the same evaluator starts with an ordinary scalar lookup.
    getAtoms.mockClear();
    expect(ev.evaluateExpression('@:"N0"')).toBe("label 0");
    expect(getAtoms).toHaveBeenCalledTimes(1);
  });

  it("does not build an index for a single label", () => {
    const atoms = nodes(1000);
    const lateLabel = jest.fn(() => "last");
    Object.defineProperty(atoms[999], "label", { get: lateLabel });
    const ev = new SimpleGraphQueryEvaluator(graph(atoms));
    expect(ev.evaluateExpression('@:"N0"')).toBe("label 0");
    expect(lateLabel).not.toHaveBeenCalled();
  });

  it("keeps the first record for duplicate IDs and handles missing, identity and empty labels", () => {
    const atoms = nodes(20);
    atoms[12].label = atoms[12].id;
    atoms[13].label = "";
    atoms.push({ ...atoms[12], label: "later" }, { ...atoms[13], label: "later" },
      { ...atoms[14], label: atoms[14].id });
    const ev = new SimpleGraphQueryEvaluator(graph(atoms));
    // String literals may name an atom or may be ordinary strings.
    const ids = [...atoms.slice(0, 20).map(a => a.id), "absent"];
    const query = "@:(" + ids.map(id => JSON.stringify(id)).join(" + ") + ")";
    expect(ev.evaluateExpression(query)).toEqual(ids.map(id => [atoms.find(a => a.id === id)?.label ?? id]));
  });

  it("shares the index across scalar lookups in a comprehension and honors data invalidation", () => {
    const atoms = nodes(200);
    const datum = graph(atoms);
    const ev = new SimpleGraphQueryEvaluator(datum);
    const query = '{x: Node | @str:x = "label 199"}';
    expect(ev.evaluateExpression(query)).toEqual([["N199"]]);
    atoms[2].label = "label 199";
    ev.invalidate();
    expect(ev.evaluateExpression(query)).toEqual([["N2"], ["N199"]]);
    ev.datum = graph(nodes(25));
    expect(ev.evaluateExpression(query)).toEqual([]);
  });

  it("keeps label conversions and error recovery intact", () => {
    const atoms = nodes(20);
    atoms.forEach((a, i) => { a.label = String(i); });
    const ev = new SimpleGraphQueryEvaluator(graph(atoms));
    expect(ev.evaluateExpression("@num:Node")).toEqual(atoms.map((_, i) => [i]));
    expect(ev.evaluateExpression("@bool:Node")).toEqual(atoms.map((_, i) => [i !== 0]));
    atoms[19].label = "bad";
    ev.invalidate();
    expect(errorMessage(ev.evaluateExpression("@num:Node"))).toContain('Cannot convert label "bad" to number');
    expect(ev.evaluateExpression('@:"N19"')).toBe("bad");
  });
});
