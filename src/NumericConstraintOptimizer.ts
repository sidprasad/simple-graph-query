import { ExprContext } from "./forge-antlr/ForgeParser";
import { cartesianProduct } from "./cartesianProduct";
import type { Tuple, SingleValue } from "./ForgeExprEvaluator";

/**
 * Analyzes set comprehension constraints to detect simple numeric comparison patterns
 * that can be optimized by generating only valid combinations instead of filtering.
 */

export interface NumericConstraintPattern {
  type: 'less_than' | 'greater_than' | 'less_equal' | 'greater_equal' | 'not_equal' | 'none';
  leftVar: string;
  rightVar: string;
}

/**
 * Detects if a constraint expression is a simple numeric comparison between two variables.
 * Currently detects patterns like: a < b, a > b, a <= b, a >= b, a != b
 * 
 * Note: Uses string matching on expression text which is simple but may miss expressions
 * with extra whitespace or parentheses. This is intentionally conservative - we prefer
 * to fall back to the standard approach rather than risk incorrect optimization.
 * 
 * @param constraintExpr The constraint expression to analyze
 * @param varNames The variable names in scope
 * @returns Pattern info if detected, null otherwise
 */
export function detectNumericComparisonPattern(
  constraintExpr: ExprContext,
  varNames: string[]
): NumericConstraintPattern | null {
  // Parse the expression text to look for simple comparison patterns
  const exprText = constraintExpr.text;
  
  // Check if this is a simple binary comparison between two variables
  // Pattern: <varName1><compareOp><varName2> (no whitespace in text representation)
  // Note: The AST text property concatenates tokens without whitespace
  
  // Try to extract comparison operator and operands
  for (const leftVar of varNames) {
    for (const rightVar of varNames) {
      if (leftVar === rightVar) continue;
      
      // Check for different comparison operators (whitespace already removed in text)
      if (exprText === `${leftVar}<${rightVar}`) {
        return { type: 'less_than', leftVar, rightVar };
      }
      if (exprText === `${leftVar}>${rightVar}`) {
        return { type: 'greater_than', leftVar, rightVar };
      }
      if (exprText === `${leftVar}<=${rightVar}`) {
        return { type: 'less_equal', leftVar, rightVar };
      }
      if (exprText === `${leftVar}>=${rightVar}`) {
        return { type: 'greater_equal', leftVar, rightVar };
      }
      if (exprText === `${leftVar}!=${rightVar}`) {
        return { type: 'not_equal', leftVar, rightVar };
      }
      // Also check for negated equality: not a = b
      if (exprText === `not${leftVar}=${rightVar}`) {
        return { type: 'not_equal', leftVar, rightVar };
      }
    }
  }
  
  return null;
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
  less_than: (a: number, b: number) => a < b,
  greater_than: (a: number, b: number) => a > b,
  less_equal: (a: number, b: number) => a <= b,
  greater_equal: (a: number, b: number) => a >= b,
  not_equal: (a: number, b: number) => a !== b,
};
