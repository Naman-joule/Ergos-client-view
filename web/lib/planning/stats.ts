// The few statistics the planning calculations use, with the same rules as numpy, pandas and scipy, so a plan worked out
// here equals one worked out by the Python tool it replaces. Pure.

export const sum = (a: readonly number[]): number => { let s = 0; for (const x of a) s += x; return s; };
export const mean = (a: readonly number[]): number => (a.length ? sum(a) / a.length : NaN);

/** Linear-interpolated quantile, missing values left out. */
export function quantile(a: readonly number[], q: number): number {
  const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const i = (s.length - 1) * q;
  const lo = Math.floor(i), f = i - lo;
  return f === 0 ? s[lo]! : s[lo]! + (s[lo + 1]! - s[lo]!) * f;
}

export function median(a: readonly number[]): number {
  const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Centred rolling median over rows; NaN where fewer than `min` values are in the window. */
export function rollingMedian(a: readonly number[], window: number, min: number): number[] {
  const h = window >> 1;
  return a.map((_, i) => {
    const w = a.slice(Math.max(0, i - h), i + h + 1).filter((x) => !Number.isNaN(x));
    return w.length >= min ? median(w) : NaN;
  });
}

/** Round half to even, as Python's round() to whole numbers does. */
export function roundEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** Least squares by Householder QR: the x that minimises |Ax - b|. A has full column rank and at least as many rows. */
export function leastSquares(A: readonly (readonly number[])[], b: readonly number[]): number[] {
  const m = A.length, n = A[0]?.length ?? 0;
  const R = A.map((r) => [...r]), y = [...b];
  for (let k = 0; k < n; k++) {
    let norm = 0;
    for (let i = k; i < m; i++) norm = Math.hypot(norm, R[i]![k]!);
    if (norm === 0) throw new Error('least squares: the inputs do not vary');
    const alpha = R[k]![k]! > 0 ? -norm : norm;
    const v = new Array<number>(m).fill(0);
    for (let i = k; i < m; i++) v[i] = R[i]![k]!;
    v[k]! -= alpha;
    let vv = 0;
    for (let i = k; i < m; i++) vv += v[i]! * v[i]!;
    if (vv === 0) continue;
    for (let j = k; j < n; j++) {
      let d = 0;
      for (let i = k; i < m; i++) d += v[i]! * R[i]![j]!;
      for (let i = k; i < m; i++) R[i]![j]! -= (2 * d / vv) * v[i]!;
    }
    let d = 0;
    for (let i = k; i < m; i++) d += v[i]! * y[i]!;
    for (let i = k; i < m; i++) y[i]! -= (2 * d / vv) * v[i]!;
  }
  const x = new Array<number>(n).fill(0);
  for (let k = n - 1; k >= 0; k--) {
    let s = y[k]!;
    for (let j = k + 1; j < n; j++) s -= R[k]![j]! * x[j]!;
    x[k] = s / R[k]![k]!;
  }
  return x;
}

/** Non-negative least squares (Lawson and Hanson): no input can lower the load. */
export function nnls(A: readonly (readonly number[])[], b: readonly number[]): number[] {
  const n = A[0]?.length ?? 0;
  const x = new Array<number>(n).fill(0);
  const active = new Set<number>();
  const cols = Array.from({ length: n }, (_, j) => A.map((r) => r[j]!));
  const scale = Math.max(...cols.map((c) => Math.sqrt(sum(c.map((v) => v * v)))), 1) * Math.max(Math.sqrt(sum(b.map((v) => v * v))), 1);
  const tol = 1e-12 * scale;
  const gradient = () => {
    const r = b.map((v, i) => { let s = v; for (const j of active) s -= A[i]![j]! * x[j]!; return s; });
    return cols.map((c) => { let s = 0; for (let i = 0; i < c.length; i++) s += c[i]! * r[i]!; return s; });
  };
  for (let guard = 0; guard < 30 * (n + 1); guard++) {
    const w = gradient();
    let best = -1;
    for (let j = 0; j < n; j++) if (!active.has(j) && w[j]! > tol && (best < 0 || w[j]! > w[best]!)) best = j;
    if (best < 0) return x;
    active.add(best);
    for (;;) {
      const js = [...active].sort((p, q) => p - q);
      const s = leastSquares(A.map((r) => js.map((j) => r[j]!)), b);
      if (s.every((v) => v > 0)) { x.fill(0); js.forEach((j, i) => { x[j] = s[i]!; }); break; }
      let t = Infinity;
      js.forEach((j, i) => { if (s[i]! <= 0) t = Math.min(t, x[j]! / (x[j]! - s[i]!)); });
      if (!Number.isFinite(t)) t = 0;
      js.forEach((j, i) => { x[j] = x[j]! + t * (s[i]! - x[j]!); if (s[i]! <= 0 && x[j]! <= 1e-12) { x[j] = 0; active.delete(j); } });
      if (!active.size) break;
    }
  }
  throw new Error('the load model did not settle');
}

/** Rows grouped by a key, in the order the keys first appear. */
export function groupBy<T, K>(rows: readonly T[], key: (r: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const r of rows) { const k = key(r), g = m.get(k); if (g) g.push(r); else m.set(k, [r]); }
  return m;
}
