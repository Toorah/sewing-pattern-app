import { describe, expect, it } from 'vitest';
import { DEFAULT_FABRICS } from '../src/fabric/presets';
import {
  balanceMarks, cutLine, edgePath, fromSewn, grainLine, grainOf, joinMarks, markLines, MARK_KINDS, sewnDarts, sewnLength,
  splitMarks, toSewn,
} from '../src/pattern/marks';
import { mirrorPoints, syncTwin } from '../src/pattern/mirrorLink';
import { exportPanelsToSvg, importSvgToPanels } from '../src/pattern/svgIO';
import { buildGarmentMesh, samplePanelOutline } from '../src/pattern/triangulate';
import { turnPoints } from '../src/pattern/turn';
import { parseProjectJson, serializeProject } from '../src/project/storage';
import type { Dart, PatternPanel, PatternPoint, Seam, Vec2 } from '../src/types';

/** 40 x 50 cm, counter-clockwise from the bottom left; edge 2 is the top. */
function rectangle(id = 'a'): PatternPanel {
  return {
    id,
    name: id,
    points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 50 }, { x: 0, y: 50 }],
    fabricId: DEFAULT_FABRICS[0]!.id,
    canvasOffset: { x: 0, y: 0 },
    placement: { zone: 'front', position: { x: 0, y: 0, z: 0.3 }, rotationY: 0, curvature: 0 },
  };
}

const area = (pts: Vec2[]) =>
  pts.reduce((sum, p, i) => sum + p.x * pts[(i + 1) % pts.length]!.y - pts[(i + 1) % pts.length]!.x * p.y, 0) / 2;

const dart = (at: number, width: number, length: number, lean = 0): Dart => ({ at, width, tip: { x: lean, y: -length } });

describe('seam allowance', () => {
  it('adds the default allowance all round, with square corners', () => {
    expect(area(cutLine(rectangle().points))).toBeCloseTo(42 * 52);
  });

  it('takes a different allowance per edge, also none on a fold', () => {
    const { points } = rectangle();
    points[3]!.edge = { allowance: 0 };
    points[0]!.edge = { allowance: 4 };
    expect(area(cutLine(points))).toBeCloseTo(41 * 55);
  });

  it('cuts inner corners where the two sides cross', () => {
    const points = [[0, 0], [40, 0], [40, 20], [20, 20], [20, 50], [0, 50]].map(([x, y]) => ({ x: x!, y: y! }));
    expect(area(cutLine(points))).toBeCloseTo(42 * 22 + 22 * 30);
  });
});

describe('darts', () => {
  it.each([[2, 8, 0], [1, 14, 0], [6, 12, 3], [3, 5, -4], [0.5, 20, 0]])(
    'cuts a dart %s cm wide and %s cm long out of the mesh and sews it shut',
    (width, length, lean) => {
      for (const step of [1.8, 2.2, 3]) {
        const panel = rectangle();
        panel.points[2]!.edge = { darts: [dart(0.3, width, length, lean)] };
        const mesh = buildGarmentMesh([panel], [], DEFAULT_FABRICS, step);
        const cloth = mesh.faceArea.reduce((a, b) => a + b, 0) * 1e4;
        expect(Math.abs(cloth - (40 * 50 - (width * length) / 2))).toBeLessThan(0.05);
        const { dartPairs, pts } = samplePanelOutline(panel, step);
        expect(mesh.numStitches).toBe(dartPairs.length);
        const [a, b] = dartPairs[0]!;
        expect(Math.hypot(pts[a]!.x - pts[b]!.x, pts[a]!.y - pts[b]!.y)).toBeCloseTo(width);
      }
    },
  );

  it('sews a darted edge to its neighbour without the dart sides', () => {
    const [a, b] = [rectangle('a'), rectangle('b')];
    a.points[2]!.edge = { darts: [dart(0.25, 3, 10), dart(0.75, 3, 10)] };
    const seam: Seam = { id: 's', panelA: 'a', edgeA: 2, panelB: 'b', edgeB: 0, reversed: true };
    const mesh = buildGarmentMesh([a, b], [seam], DEFAULT_FABRICS, 2.2);
    const partners = new Map<number, number[]>();
    for (let i = 0; i < mesh.stitchesU32.length; i += 2) {
      const [u, v] = [mesh.stitchesU32[i]!, mesh.stitchesU32[i + 1]!];
      if (mesh.panelIds[u] !== mesh.panelIds[v]) partners.set(u, [...(partners.get(u) ?? []), v]);
    }
    const { edgeRanges, dartPairs } = samplePanelOutline(a, 2.2);
    // The far corner of a dart is sewn to its near corner instead.
    const farCorners = [dartPairs[0]![1], Math.max(...dartPairs.map((pair) => pair[1]))];
    const onSeam = edgeRanges[2]!.sewn!.map((s) => s.local).filter((local) => !farCorners.includes(local));
    expect([...partners.keys()].sort((x, y) => x - y)).toEqual([...onSeam].sort((x, y) => x - y));
  });

  it('measures an edge with its darts closed', () => {
    const { points } = rectangle();
    points[2]!.edge = { darts: [dart(0.25, 3, 10), dart(0.75, 2, 10)] };
    expect(sewnLength(points, 2)).toBeCloseTo(35);
    const darts = sewnDarts(edgePath(points, 2), points[2]!.edge);
    for (const at of [0, 0.1, 0.5, 0.9, 1]) expect(fromSewn(darts, toSewn(darts, at))).toBeCloseTo(at);
  });
});

describe('marks follow the piece', () => {
  const marked = (): PatternPoint[] => {
    const { points } = rectangle();
    points[2]!.edge = { allowance: 2, notches: [0.2], darts: [dart(0.3, 2, 8, 1)] };
    return points;
  };

  it('mirrors them, and restores them when mirrored twice', () => {
    const mirrored = mirrorPoints(marked());
    const at = mirrored.findIndex((p) => p.edge);
    expect([mirrored[at]!.y, mirrored[(at + 1) % 4]!.y]).toEqual([50, 50]);
    expect(mirrored[at]!.edge!.notches![0]).toBeCloseTo(0.8);
    const back = mirrorPoints(mirrored)[2]!.edge!;
    expect(back.notches![0]).toBeCloseTo(0.2);
    expect(back.darts![0]!.tip).toEqual({ x: 1, y: -8 });
  });

  it('turns and scales darts but not the allowance', () => {
    const { edge } = turnPoints(marked(), Math.PI / 2, 2)[2]!;
    expect(edge!.allowance).toBe(2);
    expect(edge!.darts![0]!.width).toBe(4);
    expect(edge!.darts![0]!.tip.x).toBeCloseTo(16);
    expect(edge!.darts![0]!.tip.y).toBeCloseTo(2);
  });

  it('keeps them in place when a point is added and deleted again', () => {
    const [a, b] = splitMarks({ notches: [0.2, 0.7], allowance: 2 }, 0.4);
    expect([a.notches, a.allowance, b.allowance]).toEqual([[0.5], 2, 2]);
    expect(b.notches![0]).toBeCloseTo(0.5);
    const joined = joinMarks(a, 4, b, 6).notches!;
    expect(joined[0]).toBeCloseTo(0.2);
    expect(joined[1]).toBeCloseTo(0.7);
  });

  it('balances an edge that crosses the symmetry line', () => {
    const { notches } = balanceMarks({ notches: [0.5, 0.1, 0.8] }, 0.1);
    expect([...notches!].sort()).toEqual([0.1, 0.5, 0.9]);
  });

  it('mirrors the grain onto a linked piece, also when that one is turned', () => {
    const [panel, twin] = [rectangle('a'), rectangle('b')];
    panel.grain = Math.PI / 2 - 0.3;
    panel.mirrorTurn = 0.5;
    syncTwin(panel, twin);
    expect(grainOf(twin)).toBeCloseTo(Math.PI / 2 + 0.8);
    syncTwin(twin, Object.assign(panel, { grain: 0 }));
    twin.mirrorTurn = 0.5;
    syncTwin(twin, panel);
    expect(grainOf(panel)).toBeCloseTo(Math.PI / 2 - 0.3);
  });

  it('saves them, and draws them without importing them as pieces', () => {
    const panel = { ...rectangle(), points: marked(), grain: 1 };
    const json = serializeProject({ name: 'x', panels: [panel], seams: [], fabrics: DEFAULT_FABRICS, selectedPanelId: null });
    const restored = parseProjectJson(json)!.panels[0]!;
    expect(restored.grain).toBe(1);
    expect(restored.points).toEqual(panel.points);
    expect(new Set(markLines(panel, new Set(MARK_KINDS)).map((l) => l.kind)).size).toBe(4);
    const svg = exportPanelsToSvg([panel]);
    expect(svg.match(/data-mark/g)!.length).toBeGreaterThan(4);
    expect(importSvgToPanels(svg, 'f')).toHaveLength(1);
  });
});

describe('grainline', () => {
  it('stays inside the piece at any angle', () => {
    const panel = rectangle();
    panel.points[1]!.x = panel.points[2]!.x = 8;
    for (const grain of [Math.PI / 2, 0, 0.7, -2]) {
      for (const p of grainLine({ ...panel, grain })) {
        expect(p.x > 0 && p.x < 8 && p.y > 0 && p.y < 50).toBe(true);
      }
    }
  });

  it('carries the print along, and leaves an unturned piece as it was', () => {
    const uvs = (panel: PatternPanel) => [...buildGarmentMesh([panel], [], DEFAULT_FABRICS).uvs.slice(0, 60)];
    const panel = rectangle();
    const turned = { ...panel, points: turnPoints(panel.points, 0.6), grain: Math.PI / 2 + 0.6 };
    uvs(turned).forEach((v, i) => expect(v).toBeCloseTo(uvs(panel)[i]!, 4));
  });
});

describe('stay tape', () => {
  it('stiffens a strip of fabric along its edge, equally at every cloth detail', () => {
    const fabric = DEFAULT_FABRICS[0]!;
    const taped = rectangle();
    taped.points[2]!.edge = { taped: true };
    for (const step of [3, 1.2]) {
      const { facesU32, uvs, faceMu } = buildGarmentMesh([taped], [], DEFAULT_FABRICS, step);
      const fromTop = (f: number) => 50 - (50 * [0, 1, 2].reduce((sum, k) => sum + uvs[facesU32[f * 4 + k]! * 2 + 1]!, 0)) / 3;
      faceMu.forEach((mu, f) => expect(mu).toBeCloseTo(fromTop(f) < 4 ? 150 : fabric.triKe, 3));
    }
  });
});
