import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { createBodiceALineDress } from '../src/pattern/presets';
import { DEFAULT_FABRICS } from '../src/fabric/presets';
import { decodeFromDevice, decodeShareHash, encodeForDevice, encodeShareHash, isShareHash } from '../src/project/shareLink';
import { getDefaultMeasurements } from '../src/sim/avatar';
import type { GarmentProject } from '../src/types';

const own = { ...DEFAULT_FABRICS[0]!, id: 'own', name: 'Lining', edgeKe: 0.00012345, textureUrl: 'data:image/png;base64,PHOTO' };

function dress(): GarmentProject {
  const { panels, seams } = createBodiceALineDress();
  const [front, back] = panels as [(typeof panels)[0], (typeof panels)[0]];
  front.fabricId = own.id;
  front.mirrorId = back.id;
  back.mirrorId = front.id;
  front.points[0]!.x = -19.123456;
  front.points[0]!.edge = { allowance: 1.5, taped: true, notches: [0.25], darts: [{ at: 0.5, width: 2, tip: { x: 0, y: 9 } }] };
  front.buttons = [{ id: 'button-1', kind: 'button', at: { x: 0, y: 5 }, size: 1.5, hole: 'hole-1' }];
  back.buttons = [{ id: 'hole-1', kind: 'hole', at: { x: 0, y: 5 }, size: 1.7 }];
  front.placement.position.x = 0.12345;
  return {
    name: 'Sommerkleid ☀',
    panels,
    seams,
    fabrics: [...DEFAULT_FABRICS, own],
    selectedPanelId: front.id,
    avatarGender: 'male',
    measurements: getDefaultMeasurements('male'),
    reference: { fileId: 'ref', name: 'secret.pdf', page: 1, pageCount: 1, pageWidth: 20, pageHeight: 30, scale: 1, x: 0, y: 0 },
  };
}

const hashOf = (document: unknown) => `#pattern=${deflateRawSync(JSON.stringify(document)).toString('base64url')}`;

describe('share links', () => {
  it('carry the pieces, seams, marks and closures', async () => {
    const source = dress();
    const hash = await encodeShareHash(source);
    expect(hash).toMatch(/^#pattern=[\w-]+$/);
    const opened = (await decodeShareHash(hash))!;
    expect(opened.name).toBe(source.name);
    expect(opened.avatarGender).toBe('male');
    expect(opened.panels.map((p) => p.name)).toEqual(source.panels.map((p) => p.name));

    const [front, back] = opened.panels as [(typeof opened.panels)[0], (typeof opened.panels)[0]];
    expect(front.points[0]).toEqual({ ...source.panels[0]!.points[0], x: -19.12 });
    expect(front.placement.position.x).toBeCloseTo(0.1235, 6);
    expect([front.mirrorId, back.mirrorId]).toEqual([back.id, front.id]);
    expect(front.buttons![0]!.hole).toBe(back.buttons![0]!.id);

    const index = (project: GarmentProject, id: string) => project.panels.findIndex((p) => p.id === id);
    const ends = (project: GarmentProject) =>
      project.seams.map((s) => [index(project, s.panelA), s.edgeA, index(project, s.panelB), s.edgeB, s.reversed]);
    expect(ends(opened)).toEqual(ends(source));
  });

  it('leave out the reference, photos and measurements, and do not touch the project', async () => {
    const source = dress();
    const before = JSON.stringify(source);
    const opened = (await decodeShareHash(await encodeShareHash(source)))!;
    expect(JSON.stringify(source)).toBe(before);
    expect(opened.reference).toBeUndefined();
    expect(opened.measurements).toBeUndefined();
    expect(opened.fabrics).toEqual([{ ...own, textureUrl: undefined }]);
  });

  it('drop those parts from a link that was made to hold them', async () => {
    const opened = (await decodeShareHash(hashOf(dress())))!;
    expect(opened.reference).toBeUndefined();
    expect(opened.measurements).toBeUndefined();
    expect(opened.fabrics.every((f) => !f.textureUrl)).toBe(true);
  });

  it('are refused when cut short, damaged, oversized or something else', async () => {
    const hash = await encodeShareHash(dress());
    expect(await decodeShareHash(hash.slice(0, -40))).toBeNull();
    expect(await decodeShareHash('#pattern=%%%')).toBeNull();
    expect(await decodeShareHash('#pattern=')).toBeNull();
    expect(await decodeShareHash(hashOf({ hello: 1 }))).toBeNull();
    expect(await decodeShareHash(hashOf({ ...dress(), name: 'x'.repeat(5_000_000) }))).toBeNull();
    const huge = dress();
    huge.panels[0]!.points[1]!.x = 1e9;
    expect(await decodeShareHash(hashOf(huge))).toBeNull();
    const far = dress();
    far.panels[0]!.canvasOffset.x = 1e300;
    expect(await decodeShareHash(hashOf(far))).toBeNull();
    expect(isShareHash('#other')).toBe(false);
  });
});

describe('patterns sent to a linked computer', () => {
  it('bring the measurements but not the reference', async () => {
    const source = dress();
    const received = await decodeFromDevice(await encodeForDevice(source));
    expect(received!.measurements).toEqual(source.measurements);
    expect(received!.panels).toHaveLength(source.panels.length);
    expect(received!.reference).toBeUndefined();
  });

  it('are checked like a link', async () => {
    for (const text of ['', 'null', '{}', '{"pattern":5}', '{"pattern":"#pattern=AAAA"}']) expect(await decodeFromDevice(text)).toBeNull();
  });
});
