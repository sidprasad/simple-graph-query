/** Enumerate in nested-loop order. Each yielded binding can be retained by its caller. */
export function* cartesianProduct<T>(domains: T[][]): Generator<T[]> {
  if (domains.some(domain => domain.length === 0)) return;

  const indices = domains.map(() => 0);
  const binding = domains.map(domain => domain[0]);
  while (true) {
    yield binding.slice();

    // Advance the last column first, carrying into earlier columns on overflow.
    let column = domains.length - 1;
    while (column >= 0 && indices[column] + 1 === domains[column].length) {
      indices[column] = 0;
      binding[column] = domains[column][0];
      column--;
    }
    if (column < 0) return;
    indices[column]++;
    binding[column] = domains[column][indices[column]];
  }
}
