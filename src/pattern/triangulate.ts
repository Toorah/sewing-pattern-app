// Changed from upstream Atelier 3D: emits coloured seam lines and connectors; tilted placements;
// darts are cut out and sewn shut; pleats start folded and are held at their edge; the mesh follows inner lines, leaves out holes and comes apart at slits; the print follows the grainline; stacked start layers; buttons, zippers, knots and pins; a piece sewn to itself starts rolled up, unless that is turned off; seams of several edges; halves of a cut piece start where it was; the curve can be turned off;
// edges with stay tape; which way is out of a closed shape; how far layers moved the pieces.
// Pattern outline sampling, constrained Delaunay triangulation and garment
// mesh assembly for the Atelier 3D solver.
//
// Conventions:
//   * 2D pattern coordinates are centimetres, +Y up and CCW.
//   * 3D simulation coordinates are metres, +Y up.
//   * `dmInv` is the inverse of the 2x2 rest-shape matrix, packed column-major
//     as [dm00, dm10, dm01, dm11] (matching ModelBuilder._build_geometry).

import { BUTTON_SIZE, fastenings, isJoinedAt, sliderAt } from './closures';
import { openSlits } from './cutPath';
import { dartSides, openHoles, linePolygon } from './holes';
import { allPoints, edgeEnd, placeOf } from './innerLines';
import { aroundAxis, multiply, NO_ROTATION, placementRotation, rotate, turnBetween, type Mat3, type Triple } from './placement';
import { curvePoint, edgeCurve, type EdgeCurve } from './curve';
import { foldPleats, lineAcross, pleatLean, pleatSpacing, type PleatFold, type PleatLine } from './pleats';
import { closedShapes } from './pressure';
import { edgePath, fractionAt, grainOf, pointOn, takenOn, toSewn, type EdgePath } from './marks';
import { separateStartLayers, type ButtonPair, type PlacedPiece } from './startLayers';
import { bodyPiece, turnPoints } from './turn';
import { edgeRun, pathOf, runCorners, runStretches, type Stretch } from './seamRuns';
import type {
  FabricPreset,
  GarmentMeshData,
  PanelPlacement,
  PatternPanel,
  Seam,
  Vec2,
  Vec3,
  Wrap,
} from '../types';
import { seamColorRgba8 } from './seamColors';

interface EdgeRange {
  edgeIdx: number;
  start: number;
  count: number;
  /** On an edge with darts or pleats, the outline points left once they are closed; on an inner line, the points along it. */
  sewn?: Array<{ local: number; at: number }>;
  /** Shares of the length that its points are at, if it was divided to match the other side of a seam. */
  shares?: number[];
}

export interface SampledOutline {
  pts: Vec2[];
  edgeRanges: EdgeRange[];
  /** Points on the two sides of a dart, or in the layers of a pleat, that are sewn together. */
  dartPairs: Array<[number, number]>;
  /** The holes, as point numbers in order. */
  holes: number[][];
  /** Points along the inner lines, numbered on from the outline points. */
  inner: Vec2[];
  /** Lines of points across the piece from its pleats: the folds, which mesh edges have to follow, and columns between them. */
  pleatLines: Array<{ locals: number[]; kind: PleatColumn['kind'] }>;
  /** Point number of each button, buttonhole and pin that is on the cloth, by id. */
  buttons: Map<string, number>;
}

interface Triangle {
  a: number;
  b: number;
  c: number;
}

interface PanelInfo {
  panel: PatternPanel;
  globalStart: number;
  boundaryCount: number;
  edgeRanges: EdgeRange[];
  dartPairs: Array<[number, number]>;
  buttons: Map<string, number>;
}

/** Stitches that hold one button, which carries what a seam spreads over many corners. */
const BUTTON_STITCHES = 4;
/** Kinds of `GarmentMeshData.buttons`. */
const DRAWN = { button: 0, across: 1, along: 2, slider: 3, sewnOn: 4, pin: 5, knot: 6 };
const SLIDER_SIZE = 0.8; // cm
const ZIP_COLOR = 0x8c969696; // grey, a little over half as wide as a seam line
const BUTTON_LINE_COLOR = 0x66000000; // so thin that seam_line_vs dashes it

/**
 * Stay tape: how far from its edge it reaches (cm), and how hard it is to stretch (N/m). The fabrics are at 4 to 22, much
 * stretchier than real ones. At 550 the solver no longer converges on a fine mesh, and the cloth flies apart.
 */
const TAPE = { width: 4, stiffness: 150 };

const FALLBACK_FABRIC: FabricPreset = {
  id: '__default-fabric',
  name: 'Default Fabric',
  category: 'woven',
  description: 'Internal fallback fabric',
  density: 0.2,
  triKe: 10,
  triKa: 20,
  edgeKe: 0.001,
  friction: 0.5,
  color: [0.8, 0.8, 0.8],
  sheen: 0,
  roughness: 0.8,
  weaveScale: 20,
};

/* ------------------------------------------------------------------ */
/* Outline sampling                                                    */
/* ------------------------------------------------------------------ */

function approximateEdgeLength(curve: EdgeCurve): number {
  const { p0: p, p1: q, curved } = curve;
  if (!curved) return Math.hypot(q.x - p.x, q.y - p.y);
  let length = 0;
  let prev = p;
  for (let i = 1; i <= 8; i += 1) {
    const current = curvePoint(curve, i / 8);
    length += Math.hypot(current.x - prev.x, current.y - prev.y);
    prev = current;
  }
  return length;
}

/** A place on an edge with pleats from which a line of mesh points runs across the piece. */
interface PleatColumn {
  /** Fraction of the edge length. */
  at: number;
  kind: 'column' | 'fold' | 'pressed';
  /** Spacing of the columns there (cm). */
  spacing: number;
}

/** Sample an edge with darts, going down one side of each dart and up the other, and pleats, with points that meet when folded. */
function sampleTakenEdge(
  path: EdgePath,
  taken: ReturnType<typeof takenOn>,
  step: number,
  pts: Vec2[],
  dartPairs: Array<[number, number]>,
  columns: PleatColumn[] = [],
): NonNullable<EdgeRange['sewn']> {
  const sewn: NonNullable<EdgeRange['sewn']> = [];
  const divide = (from: number, to: number, spacing: number, fine: boolean): void => {
    const count = Math.max(1, Math.ceil(((to - from) * path.length) / spacing - 1e-6));
    for (let k = 0; k < count; k += 1) {
      const at = from + ((to - from) * k) / count;
      if (fine) columns.push({ at, kind: 'column', spacing });
      sewn.push({ local: pts.length, at: toSewn(taken, at) });
      pts.push(pointOn(path, at).point);
    }
  };
  /** The part between two pleats or other things, as fine as a pleat for a little way beside it. */
  const addStretch = (from: number, to: number, before?: PleatFold, after?: PleatFold): void => {
    const near = (pleat?: PleatFold) => (pleat ? (BESIDE_PLEAT * pleat.depth) / path.length : 0);
    const fine = (pleat: PleatFold) => pleatSpacing(pleat, step);
    const [first, last] = [from + near(before), to - near(after)];
    if (first > last - 1e-6 && (before || after)) {
      divide(from, to, Math.min(...[before, after].flatMap((pleat) => (pleat ? [fine(pleat)] : []))), true);
      return;
    }
    if (before) divide(from, first, fine(before), true);
    divide(first, last, step, false);
    if (after) divide(last, to, fine(after), true);
  };
  let reached = 0;
  let last: PleatFold | undefined;
  for (const part of taken) {
    const { from, to } = part;
    if ('depth' in part) {
      const half = (to - from) / 2;
      const spacing = pleatSpacing(part, step);
      const count = Math.max(1, Math.ceil(part.depth / spacing - 1e-6));
      const cover = part.flip ? to + half : from - half;
      if (!part.flip && cover > reached + 1e-6) addStretch(reached, cover, last, part);
      if (part.flip && from > reached + 1e-6) addStretch(reached, from, last, part);
      const first = pts.length;
      const low = Math.min(from, cover);
      // The outer fold is one layer from the end where the pleat is covered, the fold behind it two.
      const [outer, behind] = part.flip ? [2 * count, count] : [count, 2 * count];
      for (let k = 0; k < 3 * count; k += 1) {
        const at = low + (half * k) / count;
        if (at < from + 1e-9 || at > to - 1e-9) sewn.push({ local: pts.length, at: toSewn(taken, at) });
        columns.push({ at, kind: k !== outer && k !== behind ? 'column' : part.pressed ? 'pressed' : 'fold', spacing });
        pts.push(pointOn(path, at).point);
      }
      const towards = part.flip ? 1 : -1;
      for (let k = 0; k <= count; k += 1) {
        dartPairs.push([first + outer + towards * k, first + behind - towards * (count - k)]);
        if (k > 0 && k < count) dartPairs.push([first + outer + towards * k, first + outer - towards * k]);
      }
      reached = Math.max(to, cover);
      last = part;
      continue;
    }
    const { start, end, tip } = part;
    if (from > reached + 1e-6) addStretch(reached, from, last);
    last = undefined;
    // Both sides get the same number of points, so that each point has its partner.
    const longest = Math.max(Math.hypot(tip.x - start.x, tip.y - start.y), Math.hypot(tip.x - end.x, tip.y - end.y));
    const count = Math.max(1, Math.ceil(longest / step));
    const first = pts.length;
    sewn.push({ local: first, at: toSewn(taken, from) });
    for (let k = 0; k < 2 * count; k += 1) {
      const side = k < count ? start : end;
      const down = k < count ? k / count : 2 - k / count;
      pts.push({ x: side.x + (tip.x - side.x) * down, y: side.y + (tip.y - side.y) * down });
      if (k < count) dartPairs.push([first + k, first + 2 * count - k]);
    }
    reached = to;
  }
  if (reached < 1 - 1e-6) addStretch(reached, 1, last);
  sewn.push({ local: pts.length, at: 1 }); // the next edge starts here
  return sewn;
}

/**
 * Sample a closed panel outline at approximately `stepCm` spacing.
 *
 * Each edge contributes its start point and intermediate points, but not its
 * end point (the next edge starts there), so `pts` has no duplicate corners and
 * the sum of `edgeRanges.count` equals `pts.length`. `stretches` says how to divide some of the edges instead.
 */
export function samplePanelOutline(panel: PatternPanel, stepCm: number, stretches?: Map<number, Stretch[]>): SampledOutline {
  const points = panel.points;
  const n = points.length;
  const pts: Vec2[] = [];
  const edgeRanges: EdgeRange[] = [];
  const dartPairs: Array<[number, number]> = [];
  if (n < 3) return { pts, edgeRanges, dartPairs, inner: [], pleatLines: [], holes: [], buttons: new Map() };

  const step = Math.max(Number.isFinite(stepCm) ? stepCm : 3, 0.05);

  const across = linesAcross(panel, step);
  for (let edgeIdx = 0; edgeIdx < n; edgeIdx += 1) {
    const p = points[edgeIdx];
    const q = points[(edgeIdx + 1) % n];
    if (!p || !q) {
      edgeRanges.push({ edgeIdx, start: pts.length, count: 0 });
      continue;
    }

    const start = pts.length;
    if (p.edge?.darts?.length || p.edge?.pleats?.length) {
      const path = edgePath(points, edgeIdx);
      const sewn = sampleTakenEdge(path, takenOn(path, p.edge), step, pts, dartPairs);
      edgeRanges.push({ edgeIdx, start, count: pts.length - start, sewn });
      continue;
    }

    const curve = edgeCurve(p, q);
    const count = Math.max(1, Math.ceil(approximateEdgeLength(curve) / step));
    const parts = stretches?.get(edgeIdx);
    const ends = across.filter((line) => line.edge === edgeIdx);
    if (parts || ends.length > 0) {
      const path = edgePath(points, edgeIdx);
      let shares =
        parts?.flatMap(({ from, to, count: n }) => Array.from({ length: n }, (_, k) => from + ((to - from) * k) / n)) ??
        Array.from({ length: count }, (_, k) => fractionAt(path, k / count));
      if (ends.length > 0) {
        // A line from a pleat ends at a point of its own, in place of those close to it.
        const room = (cm: number) => (LINE_ROOM * cm) / path.length;
        const own = ends.filter(({ at, spacing }) => at > room(spacing) && at < 1 - room(spacing)).map(({ at }) => at);
        shares = [...shares.filter((at) => at === 0 || own.every((end) => Math.abs(end - at) > room(step))), ...own].sort((a, b) => a - b);
      }
      for (const at of shares) pts.push(pointOn(path, at).point);
      edgeRanges.push({ edgeIdx, start, count: shares.length, shares: [...shares, 1] });
      continue;
    }

    for (let j = 0; j < count; j += 1) pts.push(curvePoint(curve, j / count));
    edgeRanges.push({ edgeIdx, start, count });
  }

  // The end of the last edge is the first point.
  for (const { sewn } of edgeRanges) for (const s of sewn ?? []) s.local %= pts.length;
  for (const pair of dartPairs) pair[1] %= pts.length;

  return { pts, edgeRanges, dartPairs, ...sampleInnerLines(panel, step, pts, edgeRanges, dartPairs, across) };
}

/** Closer than this share of the mesh spacing, a point of an inner line shares a corner with what is there. */
const SHARE_CORNER = 0.2;
/** Closer than this share of the mesh spacing to a line from a pleat, an outline point makes way for the end of the line. */
const LINE_ROOM = 0.35;
/** How far beside a pleat the mesh is as fine as in it, in depths of the pleat. */
const BESIDE_PLEAT = 1;

/** The lines of mesh points that run across a piece from its pleats. */
function linesAcross(panel: PatternPanel, step: number): Array<PleatLine & PleatColumn> {
  const { points } = panel;
  return points.flatMap(({ edge }, i) => {
    if (!edge?.pleats?.length) return [];
    const path = edgePath(points, i);
    const columns: PleatColumn[] = [];
    sampleTakenEdge(path, takenOn(path, edge), step, [], [], columns);
    const lean = pleatLean(panel, i);
    return columns.flatMap((column) => {
      const line = lineAcross(panel, i, column.at, lean(column.at));
      // Columns from two edges opposite each other would be in each other's way.
      if (!line || (column.kind === 'column' && line.edge < i && points[line.edge]!.edge?.pleats?.length)) return [];
      return [{ ...column, ...line }];
    });
  });
}

/** Sample the inner lines and buttons, and add their edges to `edgeRanges` and `dartPairs`. */
function sampleInnerLines(
  panel: PatternPanel,
  step: number,
  pts: Vec2[],
  edgeRanges: EdgeRange[],
  dartPairs: Array<[number, number]>,
  across: Array<PleatLine & PleatColumn>,
): Pick<SampledOutline, 'inner' | 'holes' | 'pleatLines' | 'buttons'> {
  const inner: Vec2[] = [];
  const open = openHoles(panel, pts);
  const near = SHARE_CORNER * Math.min(step, ...across.map((line) => line.spacing));
  // Outline points that must stay: corners and everything on an edge with darts.
  const fixed = new Set([...edgeRanges.flatMap((r) => [r.start, ...(r.sewn ?? []).map((s) => s.local)]), ...dartPairs.flat()]);

  /** The outline point at `p`, which is on the outline or close to it. The nearest one is moved there if it can be. */
  const onOutline = (p: Vec2): number => {
    let best = { distance: Infinity, at: p, ends: [0, 0] };
    pts.forEach((a, i) => {
      const end = (i + 1) % pts.length;
      const at = nearestOnSegment(p, a, pts[end]!);
      const distance = Math.hypot(p.x - at.x, p.y - at.y);
      if (distance < best.distance) best = { distance, at, ends: [i, end] };
    });
    const gap = (i: number) => Math.hypot(pts[i]!.x - best.at.x, pts[i]!.y - best.at.y);
    const [first, second] = best.ends.sort((a, b) => gap(a) - gap(b)) as [number, number];
    const move = fixed.has(first) && gap(first) > near ? second : first;
    if (fixed.has(move)) return first;
    pts[move] = best.at;
    fixed.add(move);
    return move;
  };
  const cornerAt = (p: Vec2): number | null => {
    if (distanceToPolygonBoundary(p, pts) < near) return onOutline(p);
    if (!pointInPolygon(p, pts)) return null;
    const known = inner.findIndex((q) => Math.hypot(p.x - q.x, p.y - q.y) < near);
    if (known >= 0) return pts.length + known;
    if ([...open.values()].some((hole) => pointInPolygon(p, hole))) return null;
    return pts.length + inner.push(p) - 1;
  };

  const all = allPoints(panel);
  const countOn = (edge: number): number =>
    Math.max(1, Math.ceil(approximateEdgeLength(edgeCurve(all[edge]!, all[edgeEnd(panel, edge)!]!)) / step));

  // Holes come first and keep their exact shape; other lines then join up with them.
  const holes: number[][] = [];
  let start = panel.points.length;
  for (const line of panel.lines ?? []) {
    const { points } = line;
    if (open.has(line)) {
      const sides = line.cut === 'dart' ? dartSides(line) : [];
      const counts = points.map((_, i) => countOn(start + i));
      // Both sides of a dart get the same number of points, so that each point has its partner.
      for (const [a, b] of sides) counts[a] = counts[b] = Math.max(counts[a]!, counts[b]!);
      const first = pts.length + inner.length;
      const total = counts.reduce((sum, n) => sum + n, 0);
      let reached = 0;
      const ranges = points.map((point, i) => {
        const curve = edgeCurve(point, points[(i + 1) % points.length]!);
        const count = counts[i]!;
        for (let j = 0; j < count; j += 1) inner.push(curvePoint(curve, j / count));
        const sewn = Array.from({ length: count + 1 }, (_, j) => ({ local: first + ((reached + j) % total), at: j / count }));
        reached += count;
        return { edgeIdx: start + i, start: sewn[0]!.local, count, sewn };
      });
      for (const range of ranges) edgeRanges[range.edgeIdx] = range;
      for (const [a, b] of sides) {
        ranges[a]!.sewn.forEach(({ local }, j) => {
          const partner = ranges[b]!.sewn[counts[b]! - j]!.local;
          if (local !== partner) dartPairs.push([local, partner]);
        });
      }
      holes.push(Array.from({ length: total }, (_, k) => first + k));
    }
    start += points.length;
  }

  for (let edgeIdx = panel.points.length; edgeIdx < all.length; edgeIdx += 1) {
    if (open.has(placeOf(panel, edgeIdx)!.line!)) continue;
    const sewn: NonNullable<EdgeRange['sewn']> = [];
    const end = edgeEnd(panel, edgeIdx);
    if (end !== null) {
      const curve = edgeCurve(all[edgeIdx]!, all[end]!);
      const count = countOn(edgeIdx);
      for (let j = 0; j <= count; j += 1) {
        const local = cornerAt(curvePoint(curve, j / count));
        if (local !== null && local !== sewn.at(-1)?.local) sewn.push({ local, at: j / count });
      }
    }
    edgeRanges[edgeIdx] = { edgeIdx, start: sewn[0]?.local ?? 0, count: Math.max(0, sewn.length - 1), sewn };
  }
  const pleatLines = across.map(({ points: [a, b], inward, kind }) => {
    const length = (b.x - a.x) * inward.x + (b.y - a.y) * inward.y;
    const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length];
    // At the same heights on every line, so that the mesh runs straight across from one to the next.
    const from = a.x * inward.x + a.y * inward.y;
    const locals: number[] = [];
    for (let at = step * Math.ceil(from / step + 0.5); at < from + length - 0.5 * step; at += step) {
      const local = cornerAt({ x: a.x + dx * (at - from), y: a.y + dy * (at - from) });
      if (local === null) break; // a hole
      locals.push(local);
    }
    return { kind, locals: [onOutline(a), ...locals, onOutline(b)].filter((local, i, all) => local !== all[i - 1]) };
  });
  const buttons = new Map<string, number>();
  for (const { id, at } of panel.buttons ?? []) {
    const local = cornerAt(at);
    if (local !== null) buttons.set(id, local);
  }
  return { inner, holes, pleatLines, buttons };
}

/** Outline points along an edge, from corner to corner and without its darts and pleats. */
function edgePoints({ start, count, sewn }: EdgeRange, boundaryCount: number): number[] {
  return sewn?.map((s) => s.local) ?? Array.from({ length: count + 1 }, (_, k) => (start + k) % boundaryCount);
}

/** The range with the place of each point, if they are not evenly spaced. */
function withPlaces(range: EdgeRange, boundaryCount: number): EdgeRange {
  const { sewn, shares } = range;
  return sewn || !shares ? range : { ...range, sewn: edgePoints(range, boundaryCount).map((local, k) => ({ local, at: shares[k]! })) };
}

/**
 * Divide what is sewn to pleats where the mesh of the pleated side has its points, which are not evenly spaced.
 * Otherwise some points are sewn to two others, and a waistband puckers.
 */
function divideAlongPleats(panels: PatternPanel[], seams: Seam[], step: number, stretches: Map<string, Map<number, Stretch[]>>): void {
  for (const seam of seams) {
    const [a, b] = [seam.panelA, seam.panelB].map((id) => panels.find((p) => p.id === id));
    if (!a || !b) continue;
    const sides = [{ panel: a, run: edgeRun(a, seam.edgeA, seam.countA) }, { panel: b, run: edgeRun(b, seam.edgeB, seam.countB) }];
    const marksOf = ({ panel, run }: (typeof sides)[number]) => run.map((edge) => panel.points[edge]?.edge);
    const own = sides.findIndex((side) => marksOf(side).some((marks) => marks?.pleats?.length));
    if (own < 0) continue;
    const [side, other] = [sides[own]!, sides[1 - own]!];
    if (other.run.some((edge) => edge >= other.panel.points.length)) continue;
    if (marksOf(other).some((marks) => marks?.pleats?.length || marks?.darts?.length)) continue;

    const corners = runCorners(side.panel, side.run);
    const shares = side.run.flatMap((edge, i) => {
      const path = pathOf(side.panel, edge);
      const marks = side.panel.points[edge]?.edge;
      let places: number[];
      if (marks?.pleats?.length || marks?.darts?.length) places = sampleTakenEdge(path, takenOn(path, marks), step, [], []).map(({ at }) => at);
      else {
        const parts = stretches.get(side.panel.id)?.get(edge) ?? [{ from: 0, to: 1, count: Math.max(1, Math.ceil(path.length / step)) }];
        stretches.get(side.panel.id)?.set(edge, parts);
        places = parts.flatMap(({ from, to, count }) => Array.from({ length: count + 1 }, (_, k) => from + ((to - from) * k) / count));
      }
      return places.map((at) => corners[i]! + (corners[i + 1]! - corners[i]!) * at);
    });
    const there = shares.map((at) => (seam.reversed ? 1 - at : at)).sort((p, q) => p - q);
    const otherCorners = runCorners(other.panel, other.run);
    other.run.forEach((edge, i) => {
      const [from, to] = [otherCorners[i]!, otherCorners[i + 1]!];
      const near = (0.25 * step) / pathOf(other.panel, edge).length;
      const inside = there.map((at) => (at - from) / (to - from || 1)).filter((at, k, all) => at > near && at < 1 - near && at - (all[k - 1] ?? -1) > 1e-6);
      const ends = [0, ...inside, 1];
      stretches.get(other.panel.id)!.set(edge, ends.slice(1).map((end, k) => ({ from: ends[k]!, to: end, count: 1 })));
    });
  }
}

/** Several edges of a piece as one, with the place of each point as a share of their whole sewn length. */
function joinRanges(panel: PatternPanel, run: number[], { edgeRanges, boundaryCount }: PanelInfo): EdgeRange {
  const corners = runCorners(panel, run);
  const sewn = run.flatMap((edge, i) => {
    const range = edgeRanges[edge]!;
    const { count, shares } = range;
    const path = pathOf(panel, edge);
    // Points of a plain edge or an inner line are spread by curve parameter; those beside darts already by length.
    const shareOf = (k: number): number => {
      if (shares) return shares[k]!;
      const at = range.sewn ? range.sewn[k]!.at : k / count;
      return range.sewn && edge < panel.points.length ? at : fractionAt(path, at);
    };
    return edgePoints(range, boundaryCount)
      .map((local, k) => ({ local, at: corners[i]! + (corners[i + 1]! - corners[i]!) * shareOf(k) }))
      .slice(i === 0 ? 0 : 1);
  });
  return { edgeIdx: run[0]!, start: sewn[0]?.local ?? 0, count: Math.max(0, sewn.length - 1), sewn };
}

/** The outline point nearest to fraction `t` of the sewn edge. */
function seamPoint({ start, count, sewn }: EdgeRange, boundaryCount: number, t: number): number {
  if (!sewn) return (start + Math.round(t * count)) % boundaryCount;
  return sewn.reduce((best, s) => (Math.abs(s.at - t) < Math.abs(best.at - t) ? s : best)).local;
}

/* ------------------------------------------------------------------ */
/* Polygon helpers                                                     */
/* ------------------------------------------------------------------ */

function cross2(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function orient2D(a: Vec2, b: Vec2, c: Vec2): number {
  return cross2(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
}

function pointOnSegment(p: Vec2, a: Vec2, b: Vec2, eps = 1e-9): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < eps) return Math.hypot(p.x - a.x, p.y - a.y) <= eps;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = a.x + t * dx;
  const y = a.y + t * dy;
  return Math.hypot(p.x - x, p.y - y) <= Math.sqrt(eps);
}

function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    if (!a || !b) continue;
    if (pointOnSegment(p, a, b)) return true;
    if ((a.y > p.y) !== (b.y > p.y)) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

function nearestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return a;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const q = nearestOnSegment(p, a, b);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

function distanceToPolygonBoundary(p: Vec2, poly: Vec2[]): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (!a || !b) continue;
    const d = distanceToSegment(p, a, b);
    if (d < best) best = d;
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Interior Steiner grid                                               */
/* ------------------------------------------------------------------ */

function generateInteriorPoints(poly: Vec2[], step: number, lines: Array<[Vec2, Vec2]>, holes: Vec2[][]): Vec2[] {
  if (poly.length < 3) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return [];

  const spacing = Math.max(step, 0.1);
  const margin = 0.45 * spacing;
  const out: Vec2[] = [];
  let row = 0;

  for (let y = minY + spacing * 0.5; y < maxY; y += spacing, row += 1) {
    const stagger = row % 2 === 0 ? 0 : spacing * 0.5;
    for (let x = minX + spacing * 0.5 + stagger; x < maxX; x += spacing) {
      const p: Vec2 = { x, y };
      if (!pointInPolygon(p, poly)) continue;
      if (distanceToPolygonBoundary(p, poly) < margin) continue;
      // Room along inner lines, so that triangle edges run along them.
      if (holes.some((hole) => pointInPolygon(p, hole))) continue;
      if (lines.some(([a, b]) => distanceToSegment(p, a, b) < margin)) continue;
      out.push(p);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Bowyer-Watson Delaunay triangulation                                */
/* ------------------------------------------------------------------ */

function inCircumcircle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const ax = a.x - p.x;
  const ay = a.y - p.y;
  const bx = b.x - p.x;
  const by = b.y - p.y;
  const cx = c.x - p.x;
  const cy = c.y - p.y;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const det =
    a2 * (bx * cy - by * cx) -
    b2 * (ax * cy - ay * cx) +
    c2 * (ax * by - ay * bx);
  return det > -1e-9;
}

function delaunay(points: Vec2[]): Triangle[] {
  const n = points.length;
  if (n < 3) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;

  // Super triangle, CCW in a y-up coordinate system.
  const superLeft: Vec2 = { x: midX - 20 * span, y: midY - span };
  const superRight: Vec2 = { x: midX + 20 * span, y: midY - span };
  const superTop: Vec2 = { x: midX, y: midY + 20 * span };
  const all = points.concat([superLeft, superRight, superTop]);

  const triangles: Triangle[] = [{ a: n, b: n + 1, c: n + 2 }];

  for (let pi = 0; pi < n; pi += 1) {
    const p = all[pi];
    if (!p) continue;

    const bad: number[] = [];
    for (let ti = 0; ti < triangles.length; ti += 1) {
      const t = triangles[ti];
      if (!t) continue;
      const a = all[t.a];
      const b = all[t.b];
      const c = all[t.c];
      if (!a || !b || !c) continue;
      if (inCircumcircle(p, a, b, c)) bad.push(ti);
    }
    if (bad.length === 0) continue;

    const edgeMap = new Map<string, { u: number; v: number; count: number }>();
    const addEdge = (u: number, v: number): void => {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const existing = edgeMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        // Preserve the direction of the first occurrence.
        edgeMap.set(key, { u, v, count: 1 });
      }
    };

    for (const ti of bad) {
      const t = triangles[ti];
      if (!t) continue;
      addEdge(t.a, t.b);
      addEdge(t.b, t.c);
      addEdge(t.c, t.a);
    }

    const badSet = new Set(bad);
    const kept: Triangle[] = [];
    for (let ti = 0; ti < triangles.length; ti += 1) {
      if (!badSet.has(ti)) {
        const t = triangles[ti];
        if (t) kept.push(t);
      }
    }

    for (const edge of edgeMap.values()) {
      if (edge.count !== 1) continue;
      let a = all[edge.u];
      let b = all[edge.v];
      const c = p;
      if (!a || !b) continue;
      let triangle: Triangle = { a: edge.u, b: edge.v, c: pi };
      if (orient2D(a, b, c) < 0) {
        const tmp = a;
        a = b;
        b = tmp;
        triangle = { a: edge.v, b: edge.u, c: pi };
      }
      if (Math.abs(orient2D(a, b, c)) < 1e-12) continue;
      kept.push(triangle);
    }
    triangles.length = 0;
    triangles.push(...kept);
  }

  return triangles.filter((t) => t.a < n && t.b < n && t.c < n);
}

/** Make `u`-`v` an edge of the triangulation by flipping the edges that cross it. */
function forceEdge(points: Vec2[], triangles: Triangle[], u: number, v: number): void {
  const crosses = (a: number, b: number, c: number, d: number): boolean => {
    const [p, q, r, s] = [points[a]!, points[b]!, points[c]!, points[d]!];
    return orient2D(p, q, r) * orient2D(p, q, s) < 0 && orient2D(r, s, p) * orient2D(r, s, q) < 0;
  };
  const queue: Array<[number, number]> = [];
  for (const { a, b, c } of triangles) {
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) if (crosses(u, v, p, q)) queue.push([p, q]);
  }
  // Two triangles that do not form a convex shape cannot be flipped yet, so they are tried again after the others.
  for (let tries = queue.length ** 2 + queue.length; queue.length > 0 && tries > 0; tries -= 1) {
    const [p, q] = queue.shift()!;
    const beside = triangles.filter((t) => [t.a, t.b, t.c].includes(p) && [t.a, t.b, t.c].includes(q));
    const [r, s] = beside.map((t) => t.a + t.b + t.c - p - q);
    if (r === undefined || s === undefined) continue;
    if (!crosses(p, q, r, s)) {
      queue.push([p, q]);
      continue;
    }
    Object.assign(beside[0]!, { a: r, b: s, c: p });
    Object.assign(beside[1]!, { a: s, b: r, c: q });
    if (crosses(u, v, r, s)) queue.push([Math.min(r, s), Math.max(r, s)]);
  }
}

/**
 * Take the triangulation apart along `cuts`: each corner on them gets a copy for every part of the fabric around it that
 * the cuts separate, so the end of a cut inside the piece stays one corner. Returns the corner that each copy is of; the
 * first copy is numbered `count`.
 */
function openCuts(triangles: Triangle[], cuts: Array<[number, number]>, count: number): number[] {
  const cut = new Set(cuts.map(([u, v]) => hingeKey(u, v)));
  const copies: number[] = [];
  const around = new Map<number, Triangle[]>([...cuts.flat()].map((v) => [v, []]));
  for (const t of triangles) for (const v of [t.a, t.b, t.c]) around.get(v)?.push(t);
  // Which parts there are has to be known before the triangles get new corners.
  const parts = [...around].map(([v, left]) => {
    const own: Triangle[][] = [];
    while (left.length > 0) {
      const part = [left.pop()!];
      for (const t of part) { // also visits the triangles added on the way
        for (const w of [t.a, t.b, t.c]) {
          if (w === v || cut.has(hingeKey(v, w))) continue;
          const next = left.findIndex((o) => o.a === w || o.b === w || o.c === w);
          if (next >= 0) part.push(...left.splice(next, 1));
        }
      }
      own.push(part);
    }
    return { v, own };
  });
  for (const { v, own } of parts) {
    for (const part of own.slice(1)) {
      const copy = count + copies.push(v) - 1;
      for (const t of part) for (const k of ['a', 'b', 'c'] as const) if (t[k] === v) t[k] = copy;
    }
  }
  return copies;
}

/* ------------------------------------------------------------------ */
/* 3D placement                                                        */
/* ------------------------------------------------------------------ */

/** How far around a tube each side of its piece starts (radians); a little open, so that the edges do not touch. */
const TUBE_HALF_ANGLE = 2.8;

/** Radius (m) of the tube that a piece reaching `maxAbsXm` to the side is rolled into. */
export function tubeRadius(maxAbsXm: number): number {
  return Math.max(maxAbsXm / TUBE_HALF_ANGLE, 1e-4);
}

function wrappingRadius(curvature: number, maxAbsXm: number): number {
  if (!(curvature > 0)) return 0;
  // The placement value is a cylinder radius.  For very wide panels we gently
  // widen the effective radius so the wrap never folds past ~69 degrees.
  return Math.max(curvature, maxAbsXm / 1.2, 1e-4);
}

/**
 * The sewn sides of a piece (as put on the body) whose left and right are sewn together, as in a sleeve, else empty.
 * Such a piece starts rolled up, because the edges of a flatter one would be pulled together in front of the arm, not
 * around it.
 */
function sewnSides(panel: PatternPanel, seams: Seam[]): Vec2[][] {
  return seams.flatMap(({ panelA, edgeA, countA, panelB, edgeB, countB }) => {
    if (panelA !== panel.id || panelB !== panel.id || Math.max(edgeA, edgeB) >= panel.points.length) return [];
    const sides = [edgeRun(panel, edgeA, countA), edgeRun(panel, edgeB, countB)].map((run) =>
      run.flatMap((edge) => edgePath(panel.points, edge).points),
    );
    const [a, b] = sides.map((path) => {
      const [p, q] = [path[0]!, path.at(-1)!];
      return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    }) as [Vec2, Vec2];
    return a.x * b.x < 0 && Math.abs(a.x - b.x) > Math.abs(a.y - b.y) ? sides : [];
  });
}

/** Whether the piece can start rolled up, because its sides are sewn together. */
export function canRollUp(panel: PatternPanel, seams: Seam[]): boolean {
  return sewnSides(bodyPiece(panel), seams).length > 0;
}

/** The sides that meet when the piece starts rolled up, empty if it does not. */
function tubeSides(panel: PatternPanel, seams: Seam[]): Vec2[][] {
  return panel.unrolled ? [] : sewnSides(panel, seams);
}

/** How far (m) the wider of the sewn `sides` is from the middle at height `y` (m); beyond their ends, as at that end. */
function halfWidthAt(sides: Vec2[][], y: number): number {
  const heights = sides.flat().map((p) => p.y);
  const at = Math.min(Math.max(...heights), Math.max(Math.min(...heights), y * 100));
  let width = 0;
  for (const side of sides) {
    for (let i = 1; i < side.length; i += 1) {
      const [p, q] = [side[i - 1]!, side[i]!];
      if (at < Math.min(p.y, q.y) || at > Math.max(p.y, q.y)) continue;
      width = Math.max(width, Math.abs(p.y === q.y ? p.x : p.x + ((q.x - p.x) * (at - p.y)) / (q.y - p.y)));
    }
  }
  return Math.max(width * 0.01, 1e-4);
}

/** Radius (m) that a piece starts wrapped with. `panel` is as put on the body, and reaches `maxAbsXm` to the side. */
export function startRadius(panel: PatternPanel, seams: Seam[], maxAbsXm: number): number {
  if (panel.placement.wrap && !panel.unrolled) return panel.placement.wrap.radius;
  if (tubeSides(panel, seams).length > 0) return tubeRadius(maxAbsXm);
  return wrappingRadius(panel.placement.curvature, maxAbsXm);
}

const BEND_STEP = 0.005;
/** Length (m) over which a piece widens to the radius that a bend asks for. */
const WIDENING = 0.05;

/** The line that a piece is wrapped around, at height `y` (m): its middle, its direction and its smallest radius. */
type Axis = (y: number) => { middle: Triple; turn: Mat3; radius: number };

function wrapAxis({ bends = [] }: PanelPlacement, radius: number, top: number): Axis {
  if (bends.length === 0) return (y) => ({ middle: [0, y, -radius], turn: NO_ROTATION, radius: 0 });
  let before: Triple = [0, -1, 0];
  const joints = bends.map(({ at, down, radius: least }) => {
    const next: Triple = [down.x, down.y, down.z];
    const { axis, angle } = turnBetween(before, next);
    before = next;
    // Bent along an arc that is wider than the piece, so that the inside of the bend does not fold over.
    return { at, axis, angle, half: Math.max(0.6 * angle * radius, BEND_STEP), least };
  });
  const turnAt = (y: number) =>
    joints.reduce((turn, { at, axis, angle, half }) => {
      const done = Math.min(1, Math.max(0, (at + half - y) / (2 * half)));
      return done === 0 ? turn : multiply(aroundAxis(axis, angle * done), turn);
    }, NO_ROTATION);
  const middles: Triple[] = [[0, top, -radius]];
  const step = (from: Triple, y: number, length: number): Triple => {
    const down = rotate(turnAt(y), [0, -length, 0]);
    return [from[0] + down[0], from[1] + down[1], from[2] + down[2]];
  };
  return (y) => {
    const steps = Math.max(0, Math.floor((top - y) / BEND_STEP));
    while (middles.length <= steps) {
      middles.push(step(middles.at(-1)!, top - (middles.length - 0.5) * BEND_STEP, BEND_STEP));
    }
    const least = joints.map((j) => j.least * Math.min(1, Math.max(0, (j.at + WIDENING - y) / WIDENING)));
    return { middle: step(middles[steps]!, y, top - y - steps * BEND_STEP), turn: turnAt(y), radius: Math.max(...least) };
  };
}

/** Whether a piece, as put on the body, starts without its curve. One that starts rolled up does not. */
export function startsFlat(panel: PatternPanel, seams: Seam[]): boolean {
  return !!panel.placement.flat && tubeSides(panel, seams).length === 0;
}

/** How a piece, as put on the body, is wrapped when its curve is on. */
export function wrapOf(panel: PatternPanel, seams: Seam[], boundary = linePolygon(panel)): Wrap {
  if (panel.placement.wrap && !panel.unrolled) return panel.placement.wrap;
  const fold = foldPleats(panel);
  const folded = boundary.map(fold);
  return {
    radius: startRadius(panel, seams, Math.max(...folded.map((p) => Math.abs(p.x))) * 0.01),
    top: Math.max(...folded.map((p) => p.y)) * 0.01,
    sides: tubeSides(panel, seams).map((side) => side.map(fold).map(({ x, y }) => ({ x, y }))),
  };
}

function make3DMapper(panel: PatternPanel, seams: Seam[], boundary: Vec2[]): (p: Vec2) => Vec3 {
  const { placement } = panel;
  const { radius, top, sides } = wrapOf(panel, seams, boundary);
  const flat = startsFlat(panel, seams);
  const axisAt = wrapAxis(placement, radius, top);
  const rotation = placementRotation(placement);
  const fold = foldPleats(panel);

  return (p: Vec2): Vec3 => {
    const { x, y, lift } = fold(p);
    const [xm, ym] = [x * 0.01, y * 0.01];
    let local: Triple = [xm, ym, lift];
    if (radius > 0 && !flat) {
      const { middle, turn, radius: least } = axisAt(ym);
      const width = sides.length > 0 ? halfWidthAt(sides, ym) : 0;
      const r = width > 0 ? Math.max(tubeRadius(width), least) : radius;
      const theta = width > 0 ? (xm / width) * TUBE_HALF_ANGLE : xm / radius;
      const out = rotate(turn, [(r + lift) * Math.sin(theta), 0, (r + lift) * Math.cos(theta)]);
      local = [middle[0] + out[0], middle[1] + out[1], middle[2] + out[2]];
    }
    const r = rotate(rotation, local);
    return {
      x: placement.position.x + r[0],
      y: placement.position.y + r[1],
      z: placement.position.z + r[2],
    };
  };
}

/* ------------------------------------------------------------------ */
/* Fabric + material helpers                                           */
/* ------------------------------------------------------------------ */

function fabricFor(panel: PatternPanel, fabrics: FabricPreset[], byId: Map<string, FabricPreset>): FabricPreset {
  const direct = byId.get(panel.fabricId);
  if (direct) return direct;
  const fallback = fabrics[0];
  return fallback ?? FALLBACK_FABRIC;
}

/* ------------------------------------------------------------------ */
/* Mesh assembly                                                       */
/* ------------------------------------------------------------------ */

/**
 * How far a pressed fold is closed (radians), and how much stiffer it is than the fabric beside it.
 * Closed further, the crease works against the gap between cloth layers, and stiffer the solver no longer settles.
 */
const CREASE_ANGLE = 0.8 * Math.PI;
const CREASE_STIFFNESS = 5;

const hingeKey = (u: number, v: number): string => (u < v ? `${u}:${v}` : `${v}:${u}`);

/** Angle between two faces that share the edge u-v, as in bending_gradient (physics.wgsl): 0 is flat. */
function hingeAngle(positions: number[], opp0: number, opp1: number, u: number, v: number): number {
  const at = (i: number): Triple => [positions[i * 4]!, positions[i * 4 + 1]!, positions[i * 4 + 2]!];
  const sub = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: Triple, b: Triple): Triple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: Triple, b: Triple) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [x0, x1, x2, x3] = [at(opp0), at(opp1), at(u), at(v)];
  const first = cross(sub(x2, x0), sub(x3, x0));
  const second = cross(sub(x3, x1), sub(x2, x1));
  const edge = sub(x3, x2);
  return Math.atan2(dot(edge, cross(first, second)) / (Math.hypot(...edge) || 1), dot(first, second));
}

function emptyMesh(): GarmentMeshData {
  return {
    numVerts: 0,
    numFaces: 0,
    numHinges: 0,
    numStitches: 0,
    positions: new Float32Array(0),
    velocities: new Float32Array(0),
    pinTargets: new Float32Array(0),
    uvs: new Float32Array(0),
    panelIds: new Uint32Array(0),
    facesU32: new Uint32Array(0),
    indexBuffer: new Uint32Array(0),
    dmInv: new Float32Array(0),
    faceArea: new Float32Array(0),
    vertexMass: new Float32Array(0),
    hingesU32: new Uint32Array(4),
    hingeWeightF32: new Float32Array(1),
    hingeRestF32: new Float32Array(1),
    rowPtr: new Uint32Array(1),
    neighbors: new Uint32Array(0),
    vertElemPtr: new Uint32Array(1),
    vertElemSlots: new Uint32Array(0),
    stitchesU32: new Uint32Array(2),
    slitPairs: new Uint32Array(0),
    seamLines: new Uint32Array(0),
    closureLines: new Uint32Array(0),
    buttons: new Uint32Array(0),
    faceMu: new Float32Array(0),
    faceBulk: new Float32Array(0),
    faceSlope: new Float32Array(0),
    faceOutward: new Float32Array(0),
    layerShifts: new Map(),
    vertexColors: new Float32Array(0),
  };
}

/** Six times the volume inside the given faces, negative if their `sides` point inwards. The seams may still be apart. */
function signedVolume(positions: number[], corners: number[], sides: Float32Array, faces: number[]): number {
  const at = (f: number, k: number): Triple => {
    const v = corners[f * 3 + k]! * 4;
    return [positions[v]!, positions[v + 1]!, positions[v + 2]!];
  };
  const centre = [0, 1, 2].map((d) => faces.reduce((sum, f) => sum + at(f, 0)[d]!, 0) / faces.length);
  return faces.reduce((sum, f) => {
    const [a, b, c] = [0, 1, 2].map((k) => at(f, k).map((x, d) => x - centre[d]!)) as [Triple, Triple, Triple];
    const volume =
      a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    return sum + sides[f]! * volume;
  }, 0);
}

/**
 * Triangulate all panels, stitch seams and produce the packed mesh expected by
 * the WebGPU solver.
 */
export function buildGarmentMesh(
  panels: PatternPanel[],
  seams: Seam[],
  fabrics: FabricPreset[],
  targetEdgeCm = 3.0,
): GarmentMeshData {
  if (panels.length === 0) return emptyMesh();

  const step = Math.max(Number.isFinite(targetEdgeCm) ? targetEdgeCm : 3, 0.1);
  const fabricById = new Map<string, FabricPreset>();
  for (const fabric of fabrics) {
    if (!fabricById.has(fabric.id)) fabricById.set(fabric.id, fabric);
  }

  const panelFabric: FabricPreset[] = panels.map((panel) => fabricFor(panel, fabrics, fabricById));
  const panelInfoByPanelId = new Map<string, PanelInfo>();
  const placedPieces: PlacedPiece[] = [];

  const positionValues: number[] = [];
  const uvValues: number[] = [];
  const panelIdValues: number[] = [];
  const pinned = new Set<number>();

  const faceValues: number[] = [];
  const facePanelValues: number[] = [];
  const faceDmValues: number[] = [];
  const faceAreaValues: number[] = [];
  const faceMuValues: number[] = [];
  const faceBulkValues: number[] = [];
  const faceSlopeValues: number[] = [];
  /** Mesh edges along pressed folds. */
  const creases = new Set<string>();
  /** Both sides of the slits, and by corner the copies of it on other sides. */
  const slitPairs: number[] = [];
  const copiesOf = new Map<number, number[]>();

  const stretches = runStretches(panels, seams, step);
  divideAlongPleats(panels, seams, step, stretches);
  for (let panelIndex = 0; panelIndex < panels.length; panelIndex += 1) {
    const source = panels[panelIndex];
    if (!source || source.points.length < 3) continue;
    const panel = bodyPiece(source);
    const slits = openSlits(panel, seams);
    const slitEdges = new Set(allPoints(panel).flatMap((_, i) => (slits.has(placeOf(panel, i)!.line!) ? [i] : [])));
    if (slits.size > 0) panel.lines = panel.lines!.map((line) => ({ ...line, points: slits.get(line) ?? line.points }));

    const sampled = samplePanelOutline(panel, step, stretches.get(panel.id));
    const boundary = sampled.pts;
    if (boundary.length < 3) continue;

    const globalStart = positionValues.length / 4;
    const boundaryCount = boundary.length;

    let bboxMinX = Infinity;
    let bboxMinY = Infinity;
    let bboxMaxX = -Infinity;
    let bboxMaxY = -Infinity;
    // The print runs along the grainline.
    const printTurn = Math.PI / 2 - (grainOf(source) - (source.placement.turn ?? 0));
    const onFabric = (p: Vec2): Vec2 => (Math.abs(printTurn) < 1e-9 ? p : turnPoints([p], printTurn)[0]!);
    for (const p of boundary.map(onFabric)) {
      if (p.x < bboxMinX) bboxMinX = p.x;
      if (p.y < bboxMinY) bboxMinY = p.y;
      if (p.x > bboxMaxX) bboxMaxX = p.x;
      if (p.y > bboxMaxY) bboxMaxY = p.y;
    }
    const bboxW = bboxMaxX - bboxMinX;
    const bboxH = bboxMaxY - bboxMinY;
    const invW = bboxW > 1e-9 ? 1 / bboxW : 0;
    const invH = bboxH > 1e-9 ? 1 / bboxH : 0;

    const map3D = make3DMapper(panel, seams, boundary);

    const addVertex = (p: Vec2): void => {
      const p3 = map3D(p);
      positionValues.push(p3.x, p3.y, p3.z, 1);
      const print = onFabric(p);
      uvValues.push((print.x - bboxMinX) * invW, (print.y - bboxMinY) * invH);
      panelIdValues.push(panelIndex);
    };

    for (const p of boundary) addVertex(p);

    // Pin the shoulder (or other requested) edges, including both corners.
    if (panel.pinnedEdges && panel.pinnedEdges.length > 0) {
      const pinnedSet = new Set(panel.pinnedEdges);
      for (const range of sampled.edgeRanges) {
        if (!pinnedSet.has(range.edgeIdx) || range.count <= 0) continue;
        for (const local of edgePoints(range, boundaryCount)) pinned.add(globalStart + local);
      }
    }

    const localPoints = boundary.concat(sampled.inner);
    const innerEdges = sampled.edgeRanges.slice(panel.points.length).flatMap(({ sewn = [] }) =>
      sewn.slice(1).map((s, k): [Vec2, Vec2] => [localPoints[sewn[k]!.local]!, localPoints[s.local]!]),
    );
    for (const { locals } of sampled.pleatLines) locals.slice(1).forEach((local, k) => innerEdges.push([localPoints[locals[k]!]!, localPoints[local]!]));
    // Room around buttons too, so that they keep a corner of their own.
    for (const local of sampled.buttons.values()) innerEdges.push([localPoints[local]!, localPoints[local]!]);
    const holes = sampled.holes.map((hole) => hole.map((local) => localPoints[local]!));
    localPoints.push(...generateInteriorPoints(boundary, step, innerEdges, holes));
    for (const p of localPoints.slice(boundaryCount)) addVertex(p);

    const rawTriangles = delaunay(localPoints);
    for (const hole of sampled.holes) {
      hole.forEach((local, k) => forceEdge(localPoints, rawTriangles, local, hole[(k + 1) % hole.length]!));
    }
    for (const { locals, kind } of sampled.pleatLines) {
      if (kind === 'column') continue;
      locals.slice(1).forEach((local, k) => {
        forceEdge(localPoints, rawTriangles, locals[k]!, local);
        if (kind === 'pressed') creases.add(hingeKey(globalStart + locals[k]!, globalStart + local));
      });
    }
    const cuts = sampled.edgeRanges.flatMap(({ edgeIdx, sewn = [] }) =>
      slitEdges.has(edgeIdx) ? sewn.slice(1).map((s, k): [number, number] => [sewn[k]!.local, s.local]) : [],
    );
    for (const [u, v] of cuts) forceEdge(localPoints, rawTriangles, u, v);
    const isFabric = ({ a, b, c }: Triangle): boolean => {
      const [pa, pb, pc] = [localPoints[a]!, localPoints[b]!, localPoints[c]!];
      const centroid: Vec2 = { x: (pa.x + pb.x + pc.x) / 3, y: (pa.y + pb.y + pc.y) / 3 };
      return pointInPolygon(centroid, boundary) && !holes.some((hole) => pointInPolygon(centroid, hole));
    };
    const triangles = rawTriangles.filter(isFabric);
    for (const local of openCuts(triangles, cuts, localPoints.length)) {
      const copy = globalStart + localPoints.length;
      localPoints.push(localPoints[local]!);
      addVertex(localPoints[local]!);
      const own = globalStart + local;
      slitPairs.push(own, copy);
      copiesOf.set(own, [...(copiesOf.get(own) ?? []), copy]);
      if (pinned.has(own)) pinned.add(copy);
    }
    const firstFace = faceValues.length;
    const taped = sampled.edgeRanges.flatMap((range) => {
      const along = panel.points[range.edgeIdx]?.edge?.taped ? edgePoints(range, boundaryCount) : [];
      return along.slice(1).map((local, k): [Vec2, Vec2] => [localPoints[along[k]!]!, localPoints[local]!]);
    });

    for (const raw of triangles) {
      let ia = raw.a;
      let ib = raw.b;
      let ic = raw.c;
      const pa = localPoints[ia];
      const pb = localPoints[ib];
      const pc = localPoints[ic];
      if (!pa || !pb || !pc) continue;

      // CCW winding in plan view.
      if (orient2D(pa, pb, pc) < 0) {
        const tmp = ib;
        ib = ic;
        ic = tmp;
      }
      const qa = localPoints[ia];
      const qb = localPoints[ib];
      const qc = localPoints[ic];
      if (!qa || !qb || !qc) continue;

      const e1x = (qb.x - qa.x) * 0.01;
      const e1y = (qb.y - qa.y) * 0.01;
      const e2x = (qc.x - qa.x) * 0.01;
      const e2y = (qc.y - qa.y) * 0.01;
      let det = e1x * e2y - e1y * e2x;
      if (det <= 1e-12) continue;

      const area = 0.5 * det;
      if (area < 1e-12) continue;

      const inv00 = e2y / det;
      const inv10 = -e1y / det;
      const inv01 = -e2x / det;
      const inv11 = e1x / det;

      const fabric = panelFabric[panelIndex] ?? FALLBACK_FABRIC;

      faceValues.push(globalStart + ia, globalStart + ib, globalStart + ic);
      facePanelValues.push(panelIndex);
      faceDmValues.push(inv00, inv10, inv01, inv11);
      faceAreaValues.push(area);
      const middle: Vec2 = { x: (qa.x + qb.x + qc.x) / 3, y: (qa.y + qb.y + qc.y) / 3 };
      const isTaped = taped.some(([a, b]) => distanceToSegment(middle, a, b) < TAPE.width);
      const tape = isTaped ? Math.max(1, TAPE.stiffness / fabric.triKe) : 1;
      const mu = fabric.triKe * tape;
      const bulk = fabric.triKa * tape + mu;
      faceMuValues.push(mu);
      faceBulkValues.push(bulk);
      faceSlopeValues.push((bulk * (1e-10 - 1) - mu) / 2e-10);
    }

    placedPieces.push({
      panel,
      start: globalStart,
      end: positionValues.length / 4,
      triangles: faceValues.slice(firstFace),
    });
    panelInfoByPanelId.set(panel.id, {
      panel,
      globalStart,
      boundaryCount,
      edgeRanges: sampled.edgeRanges,
      dartPairs: sampled.dartPairs,
      buttons: sampled.buttons,
    });
  }

  const numVerts = panelIdValues.length;
  if (numVerts === 0) return emptyMesh();

  const numFaces = faceAreaValues.length;
  const cornerOf = (panel: PatternPanel, id: string): number | undefined => {
    const info = panelInfoByPanelId.get(panel.id);
    const local = info?.buttons.get(id);
    return local === undefined ? undefined : info!.globalStart + local;
  };
  const buttonPairs = fastenings(panels).flatMap((f): Array<ButtonPair & { open: boolean; id: string; knot: boolean }> => {
    const button = cornerOf(f.buttonPanel, f.button.id);
    const hole = cornerOf(f.holePanel, f.hole.id);
    if (button === undefined || hole === undefined) return [];
    return [{ button, hole, open: !!f.button.open, id: f.button.id, knot: f.button.kind === 'knot' }];
  });
  const layerShifts = separateStartLayers(positionValues, placedPieces, buttonPairs.filter((pair) => !pair.knot));

  /* -------- outward side of closed shapes -------- */

  const faceOutward = new Float32Array(numFaces);
  for (const shape of closedShapes(panels, seams)) {
    const inShape: number[] = [];
    facePanelValues.forEach((panelIndex, f) => {
      const side = shape.get(panels[panelIndex]!.id);
      if (side === undefined) return;
      faceOutward[f] = side;
      inShape.push(f);
    });
    if (signedVolume(positionValues, faceValues, faceOutward, inShape) < 0) for (const f of inShape) faceOutward[f]! *= -1;
  }

  /* -------- stitches -------- */

  const stitchValues: number[] = [];
  const seenStitches = new Set<string>();

  const seamLineValues: number[] = [];
  const closureLineValues: number[] = [];
  const buttonValues: number[] = [];
  const drawButton = (vertex: number, kind: number, sizeCm: number): void => {
    buttonValues.push(vertex, kind, new Uint32Array(new Float32Array([sizeCm * 0.01]).buffer)[0]!);
  };

  const addStitch = (idxA: number, idxB: number): void => {
    if (idxA === idxB) return;
    // Where a slit reaches a seam, both its sides are sewn.
    for (const a of [idxA, ...(copiesOf.get(idxA) ?? [])]) for (const b of [idxB, ...(copiesOf.get(idxB) ?? [])]) stitch(a, b);
  };
  const stitch = (idxA: number, idxB: number): void => {
    const key = idxA < idxB ? `${idxA}:${idxB}` : `${idxB}:${idxA}`;
    if (seenStitches.has(key)) return;
    seenStitches.add(key);
    stitchValues.push(idxA, idxB);
  };
  for (const { globalStart, dartPairs } of panelInfoByPanelId.values()) {
    for (const [a, b] of dartPairs) addStitch(globalStart + a, globalStart + b);
  }

  for (const [seamIndex, seam] of seams.entries()) {
    const infoA = panelInfoByPanelId.get(seam.panelA);
    const infoB = panelInfoByPanelId.get(seam.panelB);
    if (!infoA || !infoB) continue;
    const several = Math.max(seam.countA ?? 1, seam.countB ?? 1) > 1;
    const rangeOf = (info: PanelInfo, first: number, count?: number): EdgeRange | undefined => {
      if (several) return joinRanges(info.panel, edgeRun(info.panel, first, count), info);
      const range = info.edgeRanges[first];
      return range && withPlaces(range, info.boundaryCount);
    };
    const rangeA = rangeOf(infoA, seam.edgeA, seam.countA);
    const rangeB = rangeOf(infoB, seam.edgeB, seam.countB);
    if (!rangeA || !rangeB || rangeA.count <= 0 || rangeB.count <= 0) continue;

    const color = seamColorRgba8(seamIndex);
    for (const [info, range] of [[infoA, rangeA], [infoB, rangeB]] as const) {
      edgePoints(range, info.boundaryCount).forEach((local, k, locals) => {
        if (k === 0) return;
        const ends = [info.globalStart + locals[k - 1]!, info.globalStart + local] as const;
        seamLineValues.push(...ends, color);
        if (seam.zip) closureLineValues.push(...ends, ZIP_COLOR);
      });
    }

    // The two mesh vertices sewn together at fraction `t` along the seam.
    const sewnPair = (t: number): [number, number] => {
      const tB = seam.reversed ? 1 - t : t;
      const localA = seamPoint(rangeA, infoA.boundaryCount, t);
      const localB = seamPoint(rangeB, infoB.boundaryCount, tB);
      return [infoA.globalStart + localA, infoB.globalStart + localB];
    };

    const connectorColor = seamColorRgba8(seamIndex, 0.45);
    for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      if (isJoinedAt(seam, t)) seamLineValues.push(...sewnPair(t), connectorColor);
    }

    // Several edges have points at matching places, which are sewn below.
    const intervals = several ? 0 : Math.max(rangeA.count, rangeB.count);
    for (let k = 0; k <= intervals; k += 1) {
      const t = k / Math.max(intervals, 1);
      if (isJoinedAt(seam, t)) addStitch(...sewnPair(t));
    }
    // These points, such as those beside a dart, are not evenly spaced, so make sure each of them is sewn.
    const between = [
      ...(rangeA.sewn ?? []).map(({ at }) => at),
      ...(rangeB.sewn ?? []).map(({ at }) => (seam.reversed ? 1 - at : at)),
    ];
    for (const t of between) if (isJoinedAt(seam, t)) addStitch(...sewnPair(t));
    if (seam.zip) drawButton(sewnPair(sliderAt(seam))[0], DRAWN.slider, SLIDER_SIZE);
  }

  // A closed button is drawn on top of its buttonhole, which shows past its sides.
  // A line joins it to the place where it is sewn on.
  const closed = new Map<string, number>();
  for (const { button, hole, open, id, knot } of buttonPairs) {
    if (open || button === hole) continue;
    for (let k = 0; k < BUTTON_STITCHES; k += 1) stitchValues.push(button, hole);
    if (!knot) closed.set(id, hole);
    closureLineValues.push(button, hole, BUTTON_LINE_COLOR);
    if (!knot) continue;
    // Rings show the two spots until they meet, and then the knot takes their place.
    const { size } = panels.flatMap((panel) => panel.buttons ?? []).find((b) => b.id === id)!;
    drawButton(button, DRAWN.sewnOn + hole * 8, BUTTON_SIZE);
    drawButton(hole, DRAWN.sewnOn + button * 8, BUTTON_SIZE);
    drawButton(button, DRAWN.knot + hole * 8, size);
  }
  for (const panel of panels) {
    for (const { id, kind, along, size } of panel.buttons ?? []) {
      const own = cornerOf(panel, id);
      if (own === undefined || kind === 'knot') continue;
      if (kind === 'pin') {
        for (const v of [own, ...(copiesOf.get(own) ?? [])]) pinned.add(v);
        drawButton(own, DRAWN.pin, size);
        continue;
      }
      const vertex = closed.get(id) ?? own;
      if (vertex !== own) drawButton(own, DRAWN.sewnOn + vertex * 8, size); // with the corner its button is at
      drawButton(vertex, kind === 'button' ? DRAWN.button : along ? DRAWN.along : DRAWN.across, size);
    }
  }

  const numStitches = stitchValues.length / 2;

  /* -------- bending hinges -------- */

  interface HingeRecord {
    u: number;
    v: number;
    opp0: number;
    face0: number;
    opp1?: number;
  }

  const hingeMap = new Map<string, HingeRecord>();
  for (let f = 0; f < numFaces; f += 1) {
    const a = faceValues[f * 3];
    const b = faceValues[f * 3 + 1];
    const c = faceValues[f * 3 + 2];
    if (a === undefined || b === undefined || c === undefined) continue;

    const record = (u: number, v: number, opp: number): void => {
      const key = hingeKey(u, v);
      const existing = hingeMap.get(key);
      if (!existing) {
        hingeMap.set(key, {
          u: Math.min(u, v),
          v: Math.max(u, v),
          opp0: opp,
          face0: f,
        });
      } else if (existing.opp1 === undefined) {
        existing.opp1 = opp;
      }
    };

    record(a, b, c);
    record(b, c, a);
    record(c, a, b);
  }

  const hingeValues: number[] = [];
  const hingeWeights: number[] = [];
  const hingeRests: number[] = [];
  for (const [key, record] of hingeMap) {
    if (record.opp1 === undefined) continue;
    hingeValues.push(record.opp0, record.opp1, record.u, record.v);
    const fabric = panelFabric[facePanelValues[record.face0] ?? 0] ?? FALLBACK_FABRIC;
    const ux = positionValues[record.u * 4];
    const uy = positionValues[record.u * 4 + 1];
    const uz = positionValues[record.u * 4 + 2];
    const vx = positionValues[record.v * 4];
    const vy = positionValues[record.v * 4 + 1];
    const vz = positionValues[record.v * 4 + 2];
    let restLength = 0;
    if (
      ux !== undefined &&
      uy !== undefined &&
      uz !== undefined &&
      vx !== undefined &&
      vy !== undefined &&
      vz !== undefined
    ) {
      restLength = Math.hypot(vx - ux, vy - uy, vz - uz);
    }
    const crease = creases.has(key);
    // The piece starts folded, which tells which way the crease goes.
    hingeRests.push(crease ? Math.sign(hingeAngle(positionValues, record.opp0, record.opp1, record.u, record.v)) * CREASE_ANGLE : 0);
    hingeWeights.push(fabric.edgeKe * restLength * (crease ? CREASE_STIFFNESS : 1));
  }
  const numHinges = hingeWeights.length;

  /* -------- vertex lumped areas, masses and colours -------- */

  const vertexArea = new Float64Array(numVerts);
  for (let f = 0; f < numFaces; f += 1) {
    const area = faceAreaValues[f] ?? 0;
    const third = area / 3;
    const a = faceValues[f * 3];
    const b = faceValues[f * 3 + 1];
    const c = faceValues[f * 3 + 2];
    if (a !== undefined) vertexArea[a] += third;
    if (b !== undefined) vertexArea[b] += third;
    if (c !== undefined) vertexArea[c] += third;
  }

  const vertexMass = new Float32Array(numVerts);
  const vertexColors = new Float32Array(numVerts * 4);
  for (let v = 0; v < numVerts; v += 1) {
    const pIndex = panelIdValues[v] ?? 0;
    const fabric = panelFabric[pIndex] ?? FALLBACK_FABRIC;
    vertexMass[v] = (vertexArea[v] ?? 0) * fabric.density;
    const color = fabric.color;
    vertexColors[v * 4] = color[0];
    vertexColors[v * 4 + 1] = color[1];
    vertexColors[v * 4 + 2] = color[2];
    vertexColors[v * 4 + 3] = fabric.sheen;
  }

  /* -------- CSR mesh graph (self loops + mesh + stitch edges) -------- */

  const adj: Array<Set<number>> = new Array(numVerts);
  for (let v = 0; v < numVerts; v += 1) adj[v] = new Set<number>([v]);

  const addAdj = (u: number, v: number): void => {
    if (u < 0 || v < 0 || u >= numVerts || v >= numVerts) return;
    adj[u]?.add(v);
    adj[v]?.add(u);
  };

  for (let f = 0; f < numFaces; f += 1) {
    const a = faceValues[f * 3];
    const b = faceValues[f * 3 + 1];
    const c = faceValues[f * 3 + 2];
    if (a === undefined || b === undefined || c === undefined) continue;
    addAdj(a, b);
    addAdj(b, c);
    addAdj(c, a);
  }
  for (let h = 0; h < numHinges; h += 1) {
    const u = hingeValues[h * 4 + 2];
    const v = hingeValues[h * 4 + 3];
    if (u !== undefined && v !== undefined) addAdj(u, v);
  }
  for (let s = 0; s < numStitches; s += 1) {
    const a = stitchValues[s * 2];
    const b = stitchValues[s * 2 + 1];
    if (a !== undefined && b !== undefined) addAdj(a, b);
  }

  const rowPtr = new Uint32Array(numVerts + 1);
  for (let v = 0; v < numVerts; v += 1) {
    rowPtr[v + 1] = (rowPtr[v] ?? 0) + (adj[v]?.size ?? 0);
  }
  const neighbors = new Uint32Array(rowPtr[numVerts] ?? 0);
  for (let v = 0; v < numVerts; v += 1) {
    const sorted = Array.from(adj[v] ?? []).sort((a, b) => a - b);
    let cursor = rowPtr[v] ?? 0;
    for (const neighbor of sorted) {
      neighbors[cursor] = neighbor;
      cursor += 1;
    }
  }

  /* -------- combined face + hinge + stitch element CSR -------- */

  const faceSlotBase = 0;
  const hingeSlotBase = numFaces * 3;
  const stitchSlotBase = hingeSlotBase + numHinges * 4;
  const slotCount = stitchSlotBase + numStitches * 2;

  const elemCounts = new Uint32Array(numVerts);
  for (let f = 0; f < numFaces; f += 1) {
    for (let c = 0; c < 3; c += 1) {
      const v = faceValues[f * 3 + c];
      if (v !== undefined) elemCounts[v] = (elemCounts[v] ?? 0) + 1;
    }
  }
  for (let h = 0; h < numHinges; h += 1) {
    for (let c = 0; c < 4; c += 1) {
      const v = hingeValues[h * 4 + c];
      if (v !== undefined) elemCounts[v] = (elemCounts[v] ?? 0) + 1;
    }
  }
  for (let s = 0; s < numStitches; s += 1) {
    for (let c = 0; c < 2; c += 1) {
      const v = stitchValues[s * 2 + c];
      if (v !== undefined) elemCounts[v] = (elemCounts[v] ?? 0) + 1;
    }
  }

  const vertElemPtr = new Uint32Array(numVerts + 1);
  for (let v = 0; v < numVerts; v += 1) {
    vertElemPtr[v + 1] = (vertElemPtr[v] ?? 0) + (elemCounts[v] ?? 0);
  }
  const vertElemSlots = new Uint32Array(slotCount);
  const elemCursor = new Uint32Array(numVerts);
  for (let v = 0; v < numVerts; v += 1) elemCursor[v] = vertElemPtr[v] ?? 0;

  const writeSlot = (v: number | undefined, slot: number): void => {
    if (v === undefined || v >= numVerts) return;
    const cursor = elemCursor[v] ?? 0;
    if (cursor >= vertElemSlots.length) return;
    vertElemSlots[cursor] = slot;
    elemCursor[v] = cursor + 1;
  };

  for (let f = 0; f < numFaces; f += 1) {
    for (let c = 0; c < 3; c += 1) {
      writeSlot(faceValues[f * 3 + c], faceSlotBase + f * 3 + c);
    }
  }
  for (let h = 0; h < numHinges; h += 1) {
    for (let c = 0; c < 4; c += 1) {
      writeSlot(hingeValues[h * 4 + c], hingeSlotBase + h * 4 + c);
    }
  }
  for (let s = 0; s < numStitches; s += 1) {
    for (let c = 0; c < 2; c += 1) {
      writeSlot(stitchValues[s * 2 + c], stitchSlotBase + s * 2 + c);
    }
  }

  /* -------- packed typed arrays -------- */

  const positions = new Float32Array(numVerts * 4);
  for (let v = 0; v < numVerts; v += 1) {
    positions[v * 4] = positionValues[v * 4] ?? 0;
    positions[v * 4 + 1] = positionValues[v * 4 + 1] ?? 0;
    positions[v * 4 + 2] = positionValues[v * 4 + 2] ?? 0;
    positions[v * 4 + 3] = 1;
  }

  const pinTargets = new Float32Array(numVerts * 4);
  for (const v of pinned) {
    if (v < 0 || v >= numVerts) continue;
    pinTargets[v * 4] = positions[v * 4] ?? 0;
    pinTargets[v * 4 + 1] = positions[v * 4 + 1] ?? 0;
    pinTargets[v * 4 + 2] = positions[v * 4 + 2] ?? 0;
    pinTargets[v * 4 + 3] = 1;
  }

  const uvs = new Float32Array(numVerts * 2);
  for (let v = 0; v < numVerts * 2; v += 1) uvs[v] = uvValues[v] ?? 0;

  const panelIds = new Uint32Array(numVerts);
  for (let v = 0; v < numVerts; v += 1) panelIds[v] = panelIdValues[v] ?? 0;

  const facesU32 = new Uint32Array(numFaces * 4);
  const indexBuffer = new Uint32Array(numFaces * 3);
  for (let f = 0; f < numFaces; f += 1) {
    const a = faceValues[f * 3] ?? 0;
    const b = faceValues[f * 3 + 1] ?? 0;
    const c = faceValues[f * 3 + 2] ?? 0;
    facesU32[f * 4] = a;
    facesU32[f * 4 + 1] = b;
    facesU32[f * 4 + 2] = c;
    facesU32[f * 4 + 3] = 0;
    indexBuffer[f * 3] = a;
    indexBuffer[f * 3 + 1] = b;
    indexBuffer[f * 3 + 2] = c;
  }

  const dmInv = new Float32Array(numFaces * 4);
  for (let i = 0; i < numFaces * 4; i += 1) dmInv[i] = faceDmValues[i] ?? 0;

  const faceArea = new Float32Array(numFaces);
  const faceMu = new Float32Array(numFaces);
  const faceBulk = new Float32Array(numFaces);
  const faceSlope = new Float32Array(numFaces);
  for (let f = 0; f < numFaces; f += 1) {
    faceArea[f] = faceAreaValues[f] ?? 0;
    faceMu[f] = faceMuValues[f] ?? FALLBACK_FABRIC.triKe;
    faceBulk[f] = faceBulkValues[f] ?? FALLBACK_FABRIC.triKa + FALLBACK_FABRIC.triKe;
    faceSlope[f] = faceSlopeValues[f] ?? 0;
  }

  const hingesU32 = new Uint32Array(Math.max(numHinges, 1) * 4);
  for (let i = 0; i < numHinges * 4; i += 1) hingesU32[i] = hingeValues[i] ?? 0;
  const hingeWeightF32 = new Float32Array(Math.max(numHinges, 1));
  for (let h = 0; h < numHinges; h += 1) hingeWeightF32[h] = hingeWeights[h] ?? 0;
  const hingeRestF32 = new Float32Array(Math.max(numHinges, 1));
  hingeRestF32.set(hingeRests);

  const stitchesU32 = new Uint32Array(Math.max(numStitches, 1) * 2);
  for (let i = 0; i < numStitches * 2; i += 1) stitchesU32[i] = stitchValues[i] ?? 0;

  return {
    numVerts,
    numFaces,
    numHinges,
    numStitches,
    positions,
    velocities: new Float32Array(numVerts * 4),
    pinTargets,
    uvs,
    panelIds,
    facesU32,
    indexBuffer,
    dmInv,
    faceArea,
    vertexMass,
    hingesU32,
    hingeWeightF32,
    hingeRestF32,
    rowPtr,
    neighbors,
    vertElemPtr,
    vertElemSlots,
    stitchesU32,
    slitPairs: new Uint32Array(slitPairs),
    seamLines: new Uint32Array(seamLineValues),
    closureLines: new Uint32Array(closureLineValues),
    buttons: new Uint32Array(buttonValues),
    faceMu,
    faceBulk,
    faceSlope,
    faceOutward,
    layerShifts,
    vertexColors,
  };
}
