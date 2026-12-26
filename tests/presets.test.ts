import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FABRICS } from '../src/fabric/presets';
import { fastenings } from '../src/pattern/closures';
import { allPoints } from '../src/pattern/innerLines';
import { sewnLength } from '../src/pattern/marks';
import { PRESETS } from '../src/pattern/presets';

describe('presets of the library', () => {
  it('have their own id, pieces to show and a 3D picture', () => {
    expect(new Set(PRESETS.map((preset) => preset.id)).size).toBe(PRESETS.length);
    for (const { id, create } of PRESETS) {
      expect(create().panels.length, id).toBeGreaterThan(0);
      expect(existsSync(`public/presets/${id}.webp`), `run scripts/preset_pictures.mjs --only=${id}`).toBe(true);
    }
  });
  it('have seams whose two edges are equally long', () => {
    for (const { id, create } of PRESETS) {
      const { panels, seams } = create();
      const length = (id: string, edge: number) => {
        const panel = panels.find((p) => p.id === id)!;
        return sewnLength(edge < panel.points.length ? panel.points : allPoints(panel), edge);
      };
      for (const seam of seams) {
        const difference = length(seam.panelA, seam.edgeA) - length(seam.panelB, seam.edgeB);
        expect(Math.abs(difference), `${id} ${seam.id}`).toBeLessThan(0.3);
      }
    }
  });

  it('have a buttonhole for every button', () => {
    for (const { id, create } of PRESETS) {
      const { panels } = create();
      expect(fastenings(panels).length, id).toBe(panels.flatMap((p) => p.buttons ?? []).filter((b) => b.kind === 'button' || b.hole).length);
    }
  });

  it('have garments worn over each other as groups, whose pieces do not share an id', () => {
    for (const { id, create } of PRESETS) {
      const { panels, seams, groups = [] } = create();
      expect(new Set(panels.map((p) => p.id)).size, id).toBe(panels.length);
      expect(new Set(seams.map((s) => s.id)).size, id).toBe(seams.length);
      expect([...new Set(panels.flatMap((p) => p.group ?? []))], id).toEqual(groups.map((g) => g.id));
      if (groups.length > 0) expect(panels.every((p) => p.group && DEFAULT_FABRICS.some((f) => f.id === p.fabricId)), id).toBe(true);
    }
  });
});
