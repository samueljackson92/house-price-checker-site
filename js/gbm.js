// LightGBM model evaluation and TreeSHAP in the browser.
// Mirrors LightGBM's Tree::Decision / Tree::TreeSHAP (src/io/tree.cpp) on trees exported by hpt export-site.
// Feature values are numbers; categorical features are passed as their category index (NaN when unknown).

const K_ZERO = 1e-35;

export class Booster {
  constructor(json) {
    this.features = json.features;
    this.catSets = json.cat_sets.map((s) => new Set(s));
    this.trees = json.trees.map((t) => ({
      sf: Int32Array.from(t.sf),
      th: Float64Array.from(t.th),
      fl: Uint8Array.from(t.fl),
      l: Int32Array.from(t.l),
      r: Int32Array.from(t.r),
      lv: Float64Array.from(t.lv),
      ic: t.ic ? Float64Array.from(t.ic) : null,
      lc: t.lc ? Float64Array.from(t.lc) : null,
    }));
  }

  // Which child a value goes to at an internal node.
  decision(t, node, fval) {
    const flag = t.fl[node];
    if (flag & 1) {
      // categorical: NaN or negative -> right; listed category -> left
      if (Number.isNaN(fval)) return t.r[node];
      const iv = Math.trunc(fval);
      if (iv < 0) return t.r[node];
      return this.catSets[t.th[node]].has(iv) ? t.l[node] : t.r[node];
    }
    const missing = (flag >> 2) & 3; // 0 None, 1 Zero, 2 NaN
    const defaultLeft = (flag >> 1) & 1;
    if (Number.isNaN(fval) && missing !== 2) fval = 0.0;
    if ((missing === 1 && Math.abs(fval) <= K_ZERO) || (missing === 2 && Number.isNaN(fval))) {
      return defaultLeft ? t.l[node] : t.r[node];
    }
    return fval <= t.th[node] ? t.l[node] : t.r[node];
  }

  leaf(t, x) {
    if (t.lv.length === 1) return 0;
    let node = 0;
    while (node >= 0) node = this.decision(t, node, x[t.sf[node]]);
    return ~node;
  }

  predict(x) {
    let s = 0;
    for (const t of this.trees) s += t.lv[this.leaf(t, x)];
    return s;
  }

  // SHAP contributions: array of length nFeatures + 1, last entry is the expected value (bias).
  contrib(x) {
    const n = this.features.length;
    const phi = new Float64Array(n + 1);
    for (const t of this.trees) {
      if (!t.ic) throw new Error("model was exported without node counts; SHAP unavailable");
      phi[n] += expectedValue(t);
      if (t.lv.length > 1) {
        const path = [];
        treeShap(this, t, x, phi, 0, 0, path, 1, 1, -1);
      }
    }
    return phi;
  }
}

function expectedValue(t) {
  if (t.lv.length === 1) return t.lv[0];
  const total = t.ic[0];
  let e = 0;
  for (let i = 0; i < t.lv.length; i++) e += (t.lc[i] / total) * t.lv[i];
  return e;
}

function dataCount(t, node) {
  return node >= 0 ? t.ic[node] : t.lc[~node];
}

// Path elements: {f: feature index, z: zero fraction, o: one fraction, w: pweight}
function extendPath(path, depth, z, o, f) {
  path[depth] = { f, z, o, w: depth === 0 ? 1.0 : 0.0 };
  for (let i = depth - 1; i >= 0; i--) {
    path[i + 1].w += (o * path[i].w * (i + 1)) / (depth + 1);
    path[i].w = (z * path[i].w * (depth - i)) / (depth + 1);
  }
}

function unwindPath(path, depth, pathIndex) {
  const o = path[pathIndex].o;
  const z = path[pathIndex].z;
  let nextOne = path[depth].w;
  for (let i = depth - 1; i >= 0; --i) {
    if (o !== 0) {
      const tmp = path[i].w;
      path[i].w = (nextOne * (depth + 1)) / ((i + 1) * o);
      nextOne = tmp - (path[i].w * z * (depth - i)) / (depth + 1);
    } else {
      path[i].w = (path[i].w * (depth + 1)) / (z * (depth - i));
    }
  }
  for (let i = pathIndex; i < depth; ++i) {
    path[i].f = path[i + 1].f;
    path[i].z = path[i + 1].z;
    path[i].o = path[i + 1].o;
  }
}

function unwoundPathSum(path, depth, pathIndex) {
  const o = path[pathIndex].o;
  const z = path[pathIndex].z;
  let nextOne = path[depth].w;
  let total = 0;
  if (o !== 0) {
    for (let i = depth - 1; i >= 0; --i) {
      const tmp = nextOne / ((i + 1) * o);
      total += tmp;
      nextOne = path[i].w - tmp * z * (depth - i);
    }
  } else {
    for (let i = depth - 1; i >= 0; --i) total += path[i].w / (z * (depth - i));
  }
  return total * (depth + 1);
}

function treeShap(b, t, x, phi, node, depth, parentPath, pz, po, pf) {
  // copy the parent's path (LightGBM keeps one buffer per depth)
  const path = new Array(depth + 1);
  for (let i = 0; i < depth; i++) {
    const e = parentPath[i];
    path[i] = { f: e.f, z: e.z, o: e.o, w: e.w };
  }
  extendPath(path, depth, pz, po, pf);

  if (node < 0) {
    const v = t.lv[~node];
    for (let i = 1; i <= depth; ++i) {
      const w = unwoundPathSum(path, depth, i);
      const el = path[i];
      phi[el.f] += w * (el.o - el.z) * v;
    }
    return;
  }
  const f = t.sf[node];
  const hot = b.decision(t, node, x[f]);
  const cold = hot === t.l[node] ? t.r[node] : t.l[node];
  const w = dataCount(t, node);
  const hotZ = dataCount(t, hot) / w;
  const coldZ = dataCount(t, cold) / w;
  let inZ = 1;
  let inO = 1;
  let pathIndex = 0;
  for (; pathIndex <= depth; ++pathIndex) if (path[pathIndex].f === f) break;
  if (pathIndex !== depth + 1) {
    inZ = path[pathIndex].z;
    inO = path[pathIndex].o;
    unwindPath(path, depth, pathIndex);
    depth -= 1;
  }
  treeShap(b, t, x, phi, hot, depth + 1, path, hotZ * inZ, inO, f);
  treeShap(b, t, x, phi, cold, depth + 1, path, coldZ * inZ, 0, f);
}
