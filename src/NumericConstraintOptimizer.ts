import { ParseTree } from "antlr4ts/tree/ParseTree";
import { TerminalNode } from "antlr4ts/tree/TerminalNode";
import { ExprContext, Expr5Context, Expr6Context, ForgeParser } from "./forge-antlr/ForgeParser";
import { cartesianProduct } from "./cartesianProduct";
import type { Tuple, SingleValue } from "./ForgeExprEvaluator";

/**
 * Analyzes set comprehension constraints to detect simple numeric comparison patterns
 * that can be optimized by generating only valid combinations instead of filtering.
 */

export interface NumericConstraintPattern {
  type: 'equal' | 'less_than' | 'greater_than' | 'less_equal' | 'greater_equal' | 'not_equal' | 'none';
  leftVar: string;
  rightVar: string;
}

// Follow only pass-through rules. Any operator, parentheses, call or binder
// has multiple children, so it remains visible to the matcher.
function firstBranchOrToken(node: ParseTree): ParseTree {
  while (node.childCount === 1) node = node.getChild(0);
  return node;
}

function boundNumericName(operand: ParseTree, varNames: string[]): string | undefined {
  const token = firstBranchOrToken(operand);
  if (!(token instanceof TerminalNode) || token.symbol.type !== ForgeParser.IDENTIFIER_TOK) return;
  const name = token.text;
  // visitName resolves these literals before consulting the environment.
  if (name !== "true" && name !== "false" && varNames.includes(name)) return name;
}

/** Match the entire predicate before authorizing the evaluator to skip its body. */
export function detectNumericComparisonPattern(
  constraintExpr: ExprContext,
  varNames: string[]
): NumericConstraintPattern | null {
  const body = firstBranchOrToken(constraintExpr);
  const prefixNot = body instanceof Expr5Context && body.NEG_TOK()?.text === "not";
  const comparison = prefixNot ? firstBranchOrToken(body.expr5()!) : body;
  if (!(comparison instanceof Expr6Context)) return null;
  const op = comparison.compareOp();
  if (!op) return null;
  const leftVar = boundNumericName(comparison.expr6()!, varNames);
  const rightVar = boundNumericName(comparison.expr7()!, varNames);
  if (leftVar === undefined || rightVar === undefined || leftVar === rightVar) return null;

  const infixNegation = comparison.NEG_TOK();
  if (prefixNot || infixNegation) {
    // Preserve the existing fast paths for `not x = y` and `x != y`.
    if (op.EQ_TOK() && (prefixNot ? !infixNegation : infixNegation?.text === "!")) {
      return { type: "not_equal", leftVar, rightVar };
    }
    return null;
  }

  switch (op.text) {
    case "=":
      // Equality is symmetric. Enumerate the two domains in declaration order
      // even for y = x. Extra columns use the ordinary interpreter.
      return varNames.length === 2
        ? { type: "equal", leftVar: varNames[0], rightVar: varNames[1] }
        : null;
    case "<": return { type: "less_than", leftVar, rightVar };
    case ">": return { type: "greater_than", leftVar, rightVar };
    case "<=": return { type: "less_equal", leftVar, rightVar };
    case ">=": return { type: "greater_equal", leftVar, rightVar };
    default: return null;
  }
}

/**
 * Checks if all values in the sets are numbers (or tuples containing single numbers).
 * This is required for numeric comparison optimization to be applicable.
 */
export function areAllNumericSets(sets: Tuple[][]): boolean {
  for (const set of sets) {
    for (const tuple of set) {
      if (tuple.length !== 1) return false;
      if (typeof tuple[0] !== 'number') return false;
    }
  }
  return true;
}

/**
 * Extracts numbers from tuples that contain single numbers.
 * Precondition: This should only be called after areAllNumericSets validation.
 */
function extractNumbers(tuples: Tuple[]): number[] {
  return tuples.map(t => t[0] as number);
}

/**
 * Generates optimized combinations for numeric comparison constraints.
 * Instead of generating all combinations and filtering, generates only valid ones.
 * 
 * @param varNames Variable names in order
 * @param quantifiedSets The sets each variable ranges over
 * @param pattern The detected numeric comparison pattern
 * @returns Only the tuples that satisfy the constraint
 */
export function* generateOptimizedNumericCombinations(
  varNames: string[],
  quantifiedSets: Tuple[][],
  pattern: NumericConstraintPattern
): Generator<Tuple> {
  // Map variable names to their indices and value sets
  const varIndexMap = new Map<string, number>();
  varNames.forEach((name, idx) => {
    varIndexMap.set(name, idx);
  });
  
  const leftIdx = varIndexMap.get(pattern.leftVar);
  const rightIdx = varIndexMap.get(pattern.rightVar);
  
  if (leftIdx === undefined || rightIdx === undefined) {
    // Pattern variables don't match our variable set - this shouldn't happen
    // if detectNumericComparisonPattern is working correctly, but throw an error
    // to prevent incorrect results (caller should have validated pattern matches variables)
    throw new Error(
      `Internal error: Pattern variables ${pattern.leftVar}, ${pattern.rightVar} not found in variable list`
    );
  }
  
  // Extract numeric values
  const leftNumbers = extractNumbers(quantifiedSets[leftIdx]);
  const rightNumbers = extractNumbers(quantifiedSets[rightIdx]);
  
  // For other variables, we still need all combinations
  const otherVars: number[] = [];
  const otherSets: number[][] = [];
  for (let i = 0; i < varNames.length; i++) {
    if (i !== leftIdx && i !== rightIdx) {
      otherVars.push(i);
      otherSets.push(extractNumbers(quantifiedSets[i]));
    }
  }
  
  if (otherSets.some(domain => domain.length === 0) || pattern.type === 'none') return;
  const compare = numericComparisons[pattern.type];

  for (const left of leftNumbers) {
    for (const right of rightNumbers) {
      if (!compare(left, right)) continue;
      const pair: SingleValue[] = new Array(varNames.length);
      pair[leftIdx] = left;
      pair[rightIdx] = right;
      if (otherVars.length === 0) {
        yield pair;
      } else {
        for (const extra of cartesianProduct(otherSets)) {
          const tuple = pair.slice();
          for (let i = 0; i < otherVars.length; i++) {
            tuple[otherVars[i]] = extra[i];
          }
          yield tuple;
        }
      }
    }
  }
}

const numericComparisons = {
  equal: (a: number, b: number) => a === b,
  less_than: (a: number, b: number) => a < b,
  greater_than: (a: number, b: number) => a > b,
  less_equal: (a: number, b: number) => a <= b,
  greater_equal: (a: number, b: number) => a >= b,
  not_equal: (a: number, b: number) => a !== b,
};
