# Performance Improvements

## Browser measurements through spytial-core

A sparse graph with 300 nodes and 900 edges exposes two different costs. A
membership comprehension tests all 90,000 ordered pairs. A domain and range
restriction visits the existing edges and produces the same 900 pairs on this
graph. The wrapper caches complete results, so timing a repeated selector
alone hides both costs.

| Selector | Before | After | Result |
| --- | ---: | ---: | --- |
| `some x, y: Node \| x = y` | 5.0 ms | 1.6 ms | true on the first binding |
| `some x, y: Int \| x < y` | 1.8 ms | 0.9 ms | true on the second candidate |
| `{x, y: Node \| x->y in edge}` | 454 ms | 255 ms | 900 pairs |
| `(Node <: edge) :> Node` | 0.8 ms | 0.8 ms | same 900 pairs |
| `{x, y: Node \| y.id = add[x.id, 1]}` | 475 ms | 275 ms | 299 pairs |
| `^edge` | 13.1 ms | 12.9 ms | 90,000 pairs |

Measured on an Apple M1 in headless Chromium 159. Each cell is the median of
five first evaluations on fresh wrappers after one warm-up. Timing covers
`SGraphQueryEvaluator.evaluate`, with the data instance and wrapper already
initialized. The baseline is SGQ commit `530d72f`, which already includes
the quantifier caches. Both builds used the same `spytial-core` wrapper
(`d68af25`), JSONDataInstance and `spytial-py` iframe helper (`cd0f265`).
The data and selectors follow the [benchmark fixture](scripts/benchmarks.mjs).
These are synthetic selector timings. A layout pass also runs work outside
the evaluator.

Two evaluator changes account for the before/after comparison. Quantifiers
and comprehensions now request one binding at a time. An early exit stops
the generic product or the numeric comparison generator, and Boolean
quantifiers retain a match count. A Node CPU profile of the membership query
also showed ANTLR visitor dispatch and child lookup among the hottest
functions. The evaluator now remembers the end of each chain of single-child
precedence rules and dispatches directly to the operator or operand.

### Numeric equality, label lookups and extrema

The numeric fast path accepts an equality when the entire predicate compares
two distinct names from the current two-variable declaration and both domains
contain only unary numbers. It inspects the parse tree, since concatenating
token text makes `not x = y` and `notx = y` indistinguishable. With 300 Int
atoms, `{x,y: Int | y=x}` fell from 157 ms on 3.3.1 to 1.7 ms (median of
five fresh evaluations through the wrapper). Both versions consider the same
90,000 candidates and return the same 300 ordered tuples.

Label projections use scans for the first seven string lookups in a query.
Subsequent lookups share a temporary map from atom IDs to differing labels.
The evaluator drops the map when the query returns or throws. The measurements
below use the wrapper in Chromium's sandboxed notebook iframe on an Apple M1.
Each timing is the median of nine batches of five fresh evaluations after warm-up.

| Atoms with distinct labels | `@:Node` on 3.3.1 | `@:Node` with index | Temporary index per evaluator |
| ---: | ---: | ---: | ---: |
| 200 | 0.24 ms | 0.12 ms | 3.5 KiB |
| 500 | 0.36 ms | 0.14 ms | 7.0 KiB |
| 1,000 | 1.22 ms | 0.18 ms | 14.0 KiB |

For the heap measurement, a Chromium probe held the actual maps from 128
evaluators per size and measured the change in used JS heap after releasing
them and forcing GC. All map weak references cleared with their wrappers and
query results still live. The sizes describe the maps alone. The graph, label
strings and result tuples were already live in both measurements. Run the
`labels`, `label_filter` and `numeric_equal` cases in the browser benchmark
to time these paths on another device.

`min[Int]` and `max[Int]` now validate and reduce their input with one
accumulator. Both returned the correct extrema on 200,000 integers in the
notebook iframe. Spreading that many values into a single Math call exceeded
the engine's argument limit on 3.3.1.

### Where to spend the next performance effort

1. **Plan sparse comprehensions from their input relation.** Authors can already
   use the restriction expression above for a binary edge relation between two
   unary domains. An automatic rewrite would need to preserve tuple order where
   callers observe it, set semantics, shadowing and the diagnostics produced
   when a domain is empty. For the existing matrix workload, the analogous
   experiment is to group cells by row before comparing columns.
2. **Measure the cost of per-binding memoization.** After the membership query,
   the `visitExpr` cache held 90,000 distinct entries for its body. A repeat of
   the whole query hits the outer cache. Try skipping or bounding cache entries
   for bodies that use every loop variable, while keeping joins or expressions
   that depend on just one variable reusable. Compare retained heap, first
   evaluation time and nested queries that genuinely reuse bindings.
3. **Offer parallelism at a batch boundary.** In the same iframe, a prototype
   evaluated the membership and arithmetic selectors in 535 ms sequentially
   and 304 ms with two persistent dedicated workers (medians of five batches).
   The parallel timing includes sending a fresh plain graph snapshot to each
   worker, constructing its wrapper and returning both complete results.
   Starting both workers took a separate 87 ms in this run. A candidate core
   API is an optional asynchronous batch over independent selectors, with
   one snapshot per worker per graph revision. Keep synchronous `evaluate`
   available to existing layout callers. Measure batch latency, main-thread
   responsiveness and memory on real selector batches before choosing a pool size.
4. **Give Wasm a specific kernel to beat.** Closure over integer atom IDs and
   typed adjacency arrays is a candidate for a single-threaded prototype.
   Include ID encoding, module startup and conversion back to public tuples in
   the timing. Here JS produced 90,000 closure pairs in about 13 ms. The slower
   membership query spends most of its time evaluating candidates that a
   relational plan can avoid. The measurements above cover JS and workers.

### Notebook and webview compatibility

The library and wrapper continue to evaluate synchronously in JavaScript. In
the sandboxed `srcdoc` produced by `spytial-py`, Chromium ran a Blob worker and
compiled a minimal single-threaded Wasm module. The frame reported
`crossOriginIsolated === false` and had no `SharedArrayBuffer` constructor.
With a policy allowing inline scripts while blocking workers and Wasm
compilation, the wrapper still evaluated all six selectors, replayed a cached
diagnostic, returned an error result and accepted a replacement graph.
This exercised Chromium's iframe implementation. JupyterLab, VS Code and
Safari hosts can impose their own policies.

A worker backend needs a plain snapshot because `IDataInstance` exposes
methods. Return values and diagnostics together so cache hits can replay
warnings. Probe worker startup or Wasm compilation in the destination and
fall back to the JS evaluator if either fails. VS Code documents specific URL
and import constraints for webview workers, and CSP governs Wasm compilation.
[VS Code webview workers](https://code.visualstudio.com/api/extension-guides/webview#using-web-workers)
· [Content Security Policy](https://www.w3.org/TR/CSP3/#can-compile-wasm-bytes)

### Reproducing and guarding performance

- Run `npm run bench -- 300` for Node. Add a query name such as
  `quant2_member` or `restrict` to isolate one selector.
- Run `npm run build` and `npm run serve`, then open
  [the browser benchmark](http://localhost:8080/scripts/bench.html?nodes=300).
  Add `&query=quant2_member` to run one case. This page times the SGQ bundle
  directly. Both runners report uncached parsing, first evaluation on a fresh
  instance of the evaluator, and a separate repeated-query cache hit.
- CI evaluates first-witness queries with 2,000 nodes (four million possible
  ordered pairs) in a Node process with a 64 MiB old-space limit. It covers
  both the generic and numeric generators. Jest checks precedence dispatch
  counts, parse reuse, binding order, multiplicities and diagnostic behavior.
- After building, `node scripts/check-browser.mjs` loads the shipped bundle in
  an offline Chromium iframe with the restrictive policy above. Set
  `CHROME_BIN` to a local Chrome executable if it is not named `google-chrome`.
  This check also runs on the Node 20 CI job.

## Earlier evaluator optimizations

The sections below record previous implementations and measurements.

### 1. Tuple Comparison Operations (O(n²) → O(n))

**Problem**: Tuple comparisons were using nested loops, resulting in O(n²) complexity for operations like subset checking and equality testing.

**Solution**: Implemented `tupleToKey()` function that converts tuples to JSON strings, enabling O(1) lookups using JavaScript's native Set data structure.

```typescript
function tupleToKey(tuple: Tuple): string {
  return JSON.stringify(tuple);
}

function isTupleArraySubset(a: Tuple[], b: Tuple[]): boolean {
  const bSet = new Set(b.map(tupleToKey));
  return a.every((tupleA) => bSet.has(tupleToKey(tupleA)));
}
```

**Impact**: Reduces complexity from O(n²) to O(n+m) for subset operations.

### 2. Tuple Deduplication (O(n²) → O(n))

**Problem**: Deduplication was checking each tuple against all previously added tuples.

**Solution**: Use a Set to track seen tuples by their string keys.

```typescript
function deduplicateTuples(tuples: Tuple[]): Tuple[] {
  const seen = new Set<string>();
  const result: Tuple[] = [];
  for (const tuple of tuples) {
    const key = tupleToKey(tuple);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(tuple);
    }
  }
  return result;
}
```

**Impact**: Reduces complexity from O(n²) to O(n).

### 3. Set Intersection & Difference (O(n*m) → O(n+m))

**Problem**: Set operations were using nested loops with `some()` for membership testing.

**Solution**: Convert one operand to a Set for O(1) membership testing.

```typescript
// Set difference
const rightSet = new Set(rightChildValue.map(tupleToKey));
return leftChildValue.filter(tuple => !rightSet.has(tupleToKey(tuple)));

// Set intersection
const rightSet = new Set(rightChildValue.map(tupleToKey));
return leftChildValue.filter(tuple => rightSet.has(tupleToKey(tuple)));
```

**Impact**: Reduces complexity from O(n*m) to O(n+m).

### 4. Relational Join (dotJoin) Optimization (O(n*m) → O(n+m))

**Problem**: The dot join operation was iterating through all combinations of left and right tuples.

**Solution**: Index right tuples by their first element (the join key) using a Map.

```typescript
function dotJoin(left: EvalResult, right: EvalResult): EvalResult {
  const leftExpr = isSingleValue(left) ? [[left]] : left;
  const rightExpr = isSingleValue(right) ? [[right]] : right;
  
  // Index right tuples by their first element
  const rightIndex = new Map<SingleValue, Tuple[]>();
  for (const rightTuple of rightExpr) {
    const key = rightTuple[0];
    if (!rightIndex.has(key)) {
      rightIndex.set(key, []);
    }
    rightIndex.get(key)!.push(rightTuple);
  }

  // Lookup matching tuples efficiently
  const result: Tuple[] = [];
  for (const leftTuple of leftExpr) {
    const joinKey = leftTuple[leftTuple.length - 1];
    const matchingRightTuples = rightIndex.get(joinKey);
    if (matchingRightTuples) {
      for (const rightTuple of matchingRightTuples) {
        result.push([...leftTuple.slice(0, -1), ...rightTuple.slice(1)]);
      }
    }
  }
  return result;
}
```

**Impact**: Reduces complexity from O(n*m) to O(n+m), especially beneficial for large relations.

### 5. Cartesian Product Optimization

**Problem**: Recursive approach had overhead and no early exit optimization.

**Solution**: Iterative approach with early exit for empty sets.

```typescript
function getCombinations(arrays: Tuple[][]): Tuple[] {
  const valueSets: SingleValue[][] = arrays.map((tuple) => tuple.flat());
  
  if (valueSets.length === 0) return [[]];
  if (valueSets.some(arr => arr.length === 0)) return [];

  let result: Tuple[] = [[]];
  for (const valueSet of valueSets) {
    const newResult: Tuple[] = [];
    for (const existing of result) {
      for (const value of valueSet) {
        newResult.push([...existing, value]);
      }
    }
    result = newResult;
  }
  return result;
}
```

**Impact**: Better performance for quantifier evaluation with early exits.

### 6. Enhanced Cache Key Generation

**Problem**: Cache keys weren't properly serializing complex tuple array values.

**Solution**: Use JSON.stringify for array values in cache keys.

```typescript
private constructFreeVariableKey(freeVarValues: Record<string, EvalResult>): string {
  const keys = Object.keys(freeVarValues);
  keys.sort();
  return keys.map((key) => {
    const value = freeVarValues[key];
    const valueStr = Array.isArray(value) ? JSON.stringify(value) : String(value);
    return `${key}=${valueStr}`;
  }).join("|");
}
```

**Impact**: More reliable caching for complex expressions.

### 7. Transitive Closure (^) Optimization

**Problem**: The BFS implementation used `queue.shift()` which is O(n) in JavaScript arrays. Each shift operation requires moving all remaining elements, making each dequeue operation expensive during graph traversal.

**Solution**: Use index-based queue traversal instead of `shift()` for O(1) queue access.

```typescript
function transitiveClosure(pairs: Tuple[]): Tuple[] {
  // ... build adjacency list ...
  
  for (const start of graph.keys()) {
    const visited = new Set<SingleValue>();
    const queue: SingleValue[] = [...(graph.get(start) ?? [])];
    let queueIndex = 0; // Use index instead of shift() for O(1) access
    
    while (queueIndex < queue.length) {
      const current = queue[queueIndex++]; // O(1) instead of shift()'s O(n)
      if (visited.has(current)) continue;
      visited.add(current);
      
      transitiveClosureSet.add(JSON.stringify([start, current]));
      // ... process neighbors ...
    }
  }
}
```

**Impact**: Eliminates O(n) queue.shift() operations, improving BFS performance from O(V*E*n) to O(V*E) where V is vertices, E is edges, and n is queue size.

### 8. Reflexive Transitive Closure (*) Optimization

**Problem**: The operation combined transitive closure with identity using `deduplicateTuples()` which had O(n²) complexity.

**Solution**: Use Set-based deduplication for O(n) complexity when combining results.

```typescript
if (ctx.STAR_TOK()) {
  const transitiveClosureResult = transitiveClosure(childrenResults);
  const idenResult = this.getIden();
  // Optimize: Use Set for efficient deduplication
  const resultSet = new Set<string>();
  for (const tuple of idenResult) {
    resultSet.add(tupleToKey(tuple));
  }
  for (const tuple of transitiveClosureResult) {
    resultSet.add(tupleToKey(tuple));
  }
  return Array.from(resultSet).map(key => JSON.parse(key));
}
```

**Impact**: Reduces deduplication from O(n²) to O(n), significantly improving performance for reflexive transitive closure operations.

## Performance Test Results

New performance tests were added in `test/performance.test.ts` to validate the optimizations:

- **Set operations**: Complete in < 1 second for operations on Int (16 elements)
- **Set comprehensions**: Complete in < 500ms for cartesian products with filtering
- **Repeated evaluations**: Consistent performance < 100ms per evaluation
- **Complex joins**: Complete in < 100ms
- **Transitive closure**: Complete in < 100ms for typical graph structures
- **Reflexive transitive closure**: Complete in < 150ms including identity computation
- **Multiple set comprehensions**: Complete in < 500ms with optimized cartesian products

## Future Optimization Opportunities

### Smarter Caching
- Cache at more granular levels (individual operations)
- Implement LRU eviction for memory management
- Share caches across evaluator instances for the same data instance

### Query Optimization
Learn from relational database query optimizers:
- Push down filters (evaluate constraints early)
- Reorder joins based on cardinality
- Exploit algebraic equivalences to rewrite expensive operations

### Specialized Data Structures
- Use sparse representations for large domains with few populated values
- Implement specialized structures for binary relations (common case)

### 9. Numeric Operations Optimization

**Problem**: Queries involving numeric operations like `@num:` label conversions and arithmetic functions (add, multiply, etc.) were slow, especially in nested quantifiers and set comprehensions.

**Solution**: Implemented several optimizations:

1. **Fast-path for primitive type label conversions**: When converting labels to numbers/booleans/strings using `@num:`, `@bool:`, or `@str:`, check if the value is already of the target type and return immediately.

```typescript
private getLabelAsNumber(value: SingleValue): number {
  // Optimization: if value is already a number, return it directly
  if (typeof value === "number") {
    return value;
  }
  // ... rest of conversion logic
}
```

2. **Environment object reuse in loops**: In quantifier and set comprehension loops, reuse the same environment object instead of creating a new one each iteration, updating values in place.

```typescript
// Optimize: create environment once and reuse it
const quantDeclEnv: Environment = {
  env: {},
  type: "quantDecl",
};
this.environmentStack.push(quantDeclEnv);

for (let i = 0; i < product.length; i++) {
  // Update environment values in place
  for (let j = 0; j < varNames.length; j++) {
    quantDeclEnv.env[varNames[j]] = tuple[j];
  }
  // ... evaluate expression
}

this.environmentStack.pop();
```

3. **Parse tree caching**: Cache parsed expression trees to avoid re-parsing the same query string multiple times.

```typescript
private parseTreeCache: Map<string, ExprContext> = new Map();

// In evaluateExpression:
if (this.parseTreeCache.has(forgeExpr)) {
  tree = this.parseTreeCache.get(forgeExpr)!;
} else {
  tree = this.getExpressionParseTree(forgeExpr);
  this.parseTreeCache.set(forgeExpr, tree);
}
```

**Impact**: 
- Parse tree caching provides **12x speedup** on repeated evaluations of the same query
- Label conversion optimizations reduce overhead in numeric comparisons
- Environment reuse reduces memory allocation overhead in loops
- Deduplication ensures set comprehensions return proper sets without duplicates
- Combined with JIT warm-up, queries like `{ i, i2 : Int | @num:i2 = multiply[@num:i, 2] }` improve from ~200ms (cold start) to ~17ms (warm, cached)

### 10. Set Comprehension Deduplication

**Problem**: Set comprehensions should return sets (no duplicate tuples), but the implementation was not deduplicating results, leading to duplicate tuples in some scenarios and harming performance.

**Solution**: Add deduplication to set comprehension results to ensure proper set semantics.

```typescript
// In set comprehension evaluation:
for (let i = 0; i < product.length; i++) {
  const tuple = product[i];
  // ... update environment and evaluate condition
  if (barExprValue) {
    result.push(tuple);
  }
}

this.environmentStack.pop();

// Deduplicate results to ensure set semantics
return deduplicateTuples(result);
```

**Impact**: Ensures correctness and can improve performance by avoiding processing duplicate tuples in subsequent operations.

### 11. Relation Caching and Indexing

**Problem**: In nested quantifier expressions like `{c1, c2 : MatrixCell | c1 != c2 and c1.row = c2.row and c1.col < c2.col}`, the evaluator repeatedly performs:
- O(n) scans through all relations to find specific relations like "row" and "col"
- dotJoin operations that rebuild indexes on every call
- For a 16×16 matrix (256 cells), this results in ~25 seconds of evaluation time

**Solution**: Implement two-level caching for relations:

1. **Relation Cache**: Store all relations in a Map for O(1) lookup by name
```typescript
// Build cache once on first access
private relationCache: Map<string, Tuple[]> | null = null;

private buildRelationCache(): void {
  this.relationCache = new Map();
  for (const relation of this.instanceData.getRelations()) {
    // Convert and cache relation tuples
    this.relationCache.set(relation.name, processedTuples);
  }
}
```

2. **Relation Index Cache**: Pre-build indexes for each relation mapping first element to all tuples
```typescript
// Index: relationName -> (firstElement -> Tuple[])
private relationIndexCache: Map<string, Map<SingleValue, Tuple[]>> | null = null;

// In buildRelationCache:
for (const relation of relations) {
  const relationIndex = new Map<SingleValue, Tuple[]>();
  for (const tuple of relationAtoms) {
    const key = tuple[0];
    if (!relationIndex.has(key)) {
      relationIndex.set(key, []);
    }
    relationIndex.get(key)!.push(tuple);
  }
  this.relationIndexCache.set(relation.name, relationIndex);
}
```

3. **Optimized dotJoin**: Convert to class method that leverages pre-built indexes
```typescript
private dotJoin(left: EvalResult, right: EvalResult, rightRelationName?: string): EvalResult {
  // Try to use pre-built index if available
  let rightIndex: Map<SingleValue, Tuple[]> | undefined;
  if (rightRelationName && this.relationIndexCache) {
    rightIndex = this.relationIndexCache.get(rightRelationName);
  }
  
  // If no pre-built index, build on the fly
  if (!rightIndex) {
    rightIndex = buildIndexOnTheFly(rightExpr);
  }
  
  // Use index for O(1) lookups
  for (const leftTuple of leftExpr) {
    const matchingRightTuples = rightIndex.get(joinKey);
    // ... process matches
  }
}
```

**Impact**: 
- **~8x speedup** for nested quantifier queries on large datasets
- 16×16 matrix (256 cells): 25s → 3s
- Eliminates redundant relation lookups: O(n) → O(1)
- Avoids rebuilding indexes in tight loops
- All existing tests pass without modification

**Benchmark Results**:
```
Matrix Query: {c1, c2 : MatrixCell | c1 != c2 and c1.row = c2.row and c1.col < c2.col}
- 16×16 matrix (256 cells): ~3 seconds (down from ~25 seconds)
- 5×5 matrix (25 cells): ~45ms (down from ~73ms)
```

### 12. Numeric Comparison Optimization in Set Comprehensions

**Problem**: Queries with numeric comparisons like `{a, b: Int | a < b}` generate the full cartesian product (e.g., 16×16=256 for Int) then filter by evaluating the constraint on every combination. With a 4-bit integer domain (16 values), this results in evaluating 256 combinations but only keeping 120, wasting 53% of the work.

**Solution**: Detect simple numeric comparison patterns in set comprehension constraints and generate only the valid combinations directly, eliminating both unnecessary combination generation and constraint evaluation.

```typescript
// In set comprehension evaluation:
if (varNames.length >= 2 && areAllNumericSets(quantifiedSets)) {
  const pattern = detectNumericComparisonPattern(barExpr, varNames);
  if (pattern && pattern.type !== 'none') {
    // Generate only valid combinations
    product = generateOptimizedNumericCombinations(varNames, quantifiedSets, pattern);
    useOptimizedPath = true;
  }
}

// Pattern detection recognizes: a < b, a > b, a <= b, a >= b, a != b
function detectNumericComparisonPattern(
  constraintExpr: ExprContext,
  varNames: string[]
): NumericConstraintPattern | null {
  const exprText = constraintExpr.text;
  // Match patterns like "a<b" against variable names
  for (const leftVar of varNames) {
    for (const rightVar of varNames) {
      if (leftVar === rightVar) continue;
      if (exprText === `${leftVar}<${rightVar}`) {
        return { type: 'less_than', leftVar, rightVar };
      }
      // ... other operators
    }
  }
  return null;
}

// Optimized generation for a < b
function generateOptimizedNumericCombinations(...) {
  for (const leftVal of leftNumbers) {
    for (const rightVal of rightNumbers) {
      if (leftVal < rightVal) {  // Only generate valid pairs
        result.push([leftVal, rightVal]);
      }
    }
  }
  return result;
}
```

**Impact**:
- For `{a, b: Int | a < b}` with 16 integers:
  - Without optimization: Generates 256 combinations, evaluates 256 constraints, keeps 120
  - With optimization: Generates 120 combinations directly, evaluates 0 constraints
  - 53% fewer combinations generated, 100% constraint evaluations eliminated
- Applies to both set comprehensions (`{x: Int | ...}`) and quantifiers (`all x: Int | ...`)
- Handles multiple comparison operators: `<`, `>`, `<=`, `>=`, `!=`
- Falls back to standard approach for complex constraints or non-numeric domains
- All existing tests pass without modification

**Note**: For small Int domains (16 elements in 4-bit integers), the pattern detection overhead may offset the gains since simple comparisons are fast. The real benefit emerges with:
- Larger numeric domains (e.g., 32-bit integers would be prohibitive without optimization)
- More complex or expensive constraint expressions
- Nested quantifiers where the optimization compounds

**Comparison to Alloy**: Alloy's speed comes from SAT/SMT solvers that reason symbolically about constraints without enumerating values. This evaluator operates on concrete data instances (query engine vs. constraint solver), so it cannot avoid enumeration entirely. However, this optimization brings it closer to Alloy's behavior by recognizing patterns that allow smart enumeration rather than brute-force.

## Conclusion

These optimizations significantly improve performance without sacrificing code clarity or correctness. The key insights are organized by optimization category:

### Algorithmic Complexity Improvements (Optimizations 1-8)
- Many O(n²) operations can be reduced to O(n) or O(n+m) using appropriate data structures (Set and Map)
- Using index-based iteration instead of array.shift() improves queue operations from O(n) to O(1)
- Specialized data structures (Maps for joins, Sets for deduplication) provide significant speedups

### Overhead Reduction (Optimizations 9-11)
- Avoiding redundant work (parsing, type conversions, object allocations) provides significant benefits
- Caching at multiple levels (parsed trees, evaluated sub-expressions, relations, indexes) enables fast repeated evaluations
- Specialized fast paths for common cases (primitive type conversions) reduce overhead
- Environment object reuse in loops reduces memory allocation pressure
- Pre-built relation indexes eliminate redundant work in nested quantifiers

### Smart Enumeration (Optimization 12)
- Pattern recognition enables generating only valid combinations for numeric comparisons
- Bridges the gap between concrete evaluation and symbolic constraint solving
- Demonstrates that understanding query structure allows targeted optimizations

All changes are backwards compatible and all existing tests pass without modification.

## Quantifier Hot Paths

Queries with a quantifier or comprehension evaluate their body once per
binding, so any work in the body that does not depend on the bound variables
is multiplied by the size of the product. Four such costs are now paid once
per relation value or once per evaluator instead of once per binding:

1. **Membership Sets** (`ensureKeySet`). `x->y in edge` built a `Set` over all
   of `edge` for every binding; the keys were cached but the Set was not.
2. **Name resolution** (`globalNameCache`). Resolving a type, atom, relation,
   or builtin name scanned every type and atom. The result depends only on
   the instance, so it is memoized per evaluator.
3. **Closed subexpressions** (`closedResults`, in `visit`). Results were cached
   only for nodes of the `expr` grammar rule, so the `^edge` in
   `{x: Node | some x.^edge}` was recomputed for every `x`, while
   `x.(^edge)` was not. Any operator node with no free variables is now
   computed once.
4. **Join indexes** (`ensureFirstColumnIndex`). A join whose right operand was
   a computed relation re-indexed it on every evaluation.

The membership Sets and join indexes follow the same rules as `relationKeys`:
keyed on the identity of the relation's outer array, and registered only for
relations of at least `KEY_REGISTER_MIN` tuples. All of these rely on relation
values never being mutated after creation.

Run `npm run bench` to measure. On a 300-node, 900-edge graph (Node 16, one
machine, best of three, fresh evaluator per run):

| Query | Before | After |
|---|---|---|
| `{x, y: Node \| x->y in edge}` | 3091 ms | 621 ms |
| `{x, y: Node \| y.id = add[x.id, 1]}` | 1496 ms | 612 ms |
| `{x: Node \| some x.^edge}` | 6829 ms | 49 ms |
| `{x: Node \| some x.(^edge)}` | 460 ms | 50 ms |
| `all x: Node \| x.edge in Node` | 38 ms | 6 ms |

The browser measurements above revisit the per-binding costs that remained after
these cache changes.
