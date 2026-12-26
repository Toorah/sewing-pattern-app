// Changed from upstream Atelier 3D: handleType in PatternPoint; seamLines in GarmentMeshData; mirrorId and mirrorTurn in PatternPanel; rotationX, rotationZ, moved, turn and shift in PanelPlacement; SheetReference with joined pages;
// sewing marks (Dart, Pleat, EdgeMarks with stay tape) and grain; InnerLine; closures (ButtonMark, zip and open in Seam, buttons and closureLines in GarmentMeshData); pressure; countA and countB in Seam; unrolled in PatternPanel; flat in PanelPlacement; wrap in PanelPlacement; layer groups, hidden, off and locked pieces.
// Shared domain contracts for Atelier 3D (OSS CLO 3D alternative powered by NeDO WebGPU)

export interface Vec2 {
  x: number; // centimeters in 2D pattern space
  y: number;
}

export interface Vec3 {
  x: number; // meters in 3D simulation space
  y: number;
  z: number;
}

/** A dart cut into an edge and sewn shut. */
export interface Dart {
  /** Middle of the opening, as a fraction of the edge length. */
  at: number;
  /** Fabric taken in, measured along the edge (cm). */
  width: number;
  /** Tip seen from the middle of the opening (cm). */
  tip: Vec2;
}

/** Pleats side by side, folded into an edge; see pattern/pleats.ts. */
export interface Pleat {
  /** Middle of the fabric they take, as a fraction of the edge length. */
  at: number;
  /** Two knife pleats that face apart (box) or each other (inverted). Otherwise a knife pleat. */
  kind?: 'box' | 'inverted';
  /** From an outer fold to the fold behind it (cm). A knife pleat takes twice as much fabric, the others four times. */
  depth: number;
  /** Depth at the other side of the piece (cm), if it is not the same there. */
  bottom?: number;
  count: number;
  /** Between two pleats as worn (cm); at least `depth`, or twice that for box pleats. */
  gap: number;
  /** Knife pleats: folded towards the end of the edge instead of its start. */
  flip?: true;
  /** Creased along its whole length, down to the other side of the piece. Otherwise only held at the edge. */
  pressed?: true;
}

/** Sewing marks on one edge; see pattern/marks.ts. */
export interface EdgeMarks {
  /** Seam allowance in cm; undefined is DEFAULT_ALLOWANCE. */
  allowance?: number;
  /** Fractions of the edge length. */
  notches?: number[];
  darts?: Dart[];
  pleats?: Pleat[];
  /** Stay tape or a waistband keeps the edge from stretching. */
  taped?: true;
}

/** A vertex on a 2D pattern outline, with optional cubic Bezier control handles relative to (x, y). */
export interface PatternPoint {
  x: number; // cm
  y: number; // cm
  /** Outgoing handle offset from (x, y) toward next point (cm). Undefined = straight line. */
  outHandle?: Vec2;
  /** Incoming handle offset from (x, y) from previous point (cm). Undefined = straight line. */
  inHandle?: Vec2;
  /** Keeps both handles in one line, and equally long if symmetric. Undefined = they move separately. */
  handleType?: 'smooth' | 'symmetric';
  /** Marks on the edge from this point to the next one. */
  edge?: EdgeMarks;
}

/** A line drawn inside a piece, which edges can be sewn to. */
export interface InnerLine {
  points: PatternPoint[];
  /** The last point is joined to the first. */
  closed?: boolean;
  /** A closed line is cut out of the piece, and a dart then sewn shut (pattern/holes.ts). An open one is cut along (pattern/cutPath.ts). */
  cut?: 'hole' | 'dart' | 'slit';
}

/** A button, buttonhole, knot or pin on a piece; see pattern/closures.ts. A pin holds its spot where the piece starts in 3D. */
export interface ButtonMark {
  id: string;
  kind: 'button' | 'hole' | 'knot' | 'pin';
  at: PatternPoint;
  /** Diameter of a button or pin, length of a buttonhole, width of a knot (cm). */
  size: number;
  /** The buttonhole runs along the grain instead of across it. */
  along?: true;
  /** Id of the buttonhole this button goes through, or on one of two knots, of the other. */
  hole?: string;
  /** The button is not in its buttonhole now, or the knot is untied. */
  open?: true;
}

export type PlacementZone = 'front' | 'back' | 'left' | 'right' | 'left-arm' | 'right-arm' | 'left-leg' | 'right-leg' | 'flat';

/** 3D initial placement of a 2D pattern panel around the dress form (in meters). */
export interface PanelPlacement {
  zone: PlacementZone;
  position: Vec3;   // center position in meters (y up, dress form waist ~ 1.0m)
  rotationY: number; // radians around Y axis
  /** Tilt set with the 3D handles (radians, default 0); see pattern/placement.ts for the order. */
  rotationX?: number;
  rotationZ?: number;
  curvature: number; // gentle cylindrical wrap radius (0 = flat, >0 = wrap around Y)
  /** Starts flat instead of with its curve. A piece that starts rolled up does so all the same. */
  flat?: true;
  /** Placed by hand in 3D, so turning the piece in 2D no longer turns it on the body. */
  moved?: boolean;
  /** Outline to body: undo this turn (radians), then shift (cm). See bodyOutline in pattern/turn.ts. */
  turn?: number;
  shift?: Vec2;
  /** Where a piece around an arm or a leg follows its joints, from the top down. */
  bends?: ArmBend[];
  /** On the halves of a cut piece: how the whole piece was wrapped, so that they start where it was. */
  wrap?: Wrap;
}

/** How a piece is wrapped around the body; all in the outline as put on the body. */
export interface Wrap {
  /** Radius of the tube (m), 0 for a flat piece. */
  radius: number;
  /** Highest point (m). */
  top: number;
  /** The sides that are sewn together if the piece is rolled up (cm), else empty. */
  sides: Vec2[][];
  /** Id of the piece that was cut. */
  whole?: string;
}

/** From height `at` on the body (m, before the piece is moved) a piece runs along `down`, at least `radius` (m) wide. */
export interface ArmBend {
  at: number;
  down: Vec3;
  radius: number;
}

/** A single 2D sewing pattern piece. */
export interface PatternPanel {
  id: string;
  name: string;
  points: PatternPoint[]; // closed CCW loop in cm
  lines?: InnerLine[];
  buttons?: ButtonMark[];
  fabricId: string;
  /** 2D canvas offset (cm) so panels don't overlap on the 2D drafting table. */
  canvasOffset: Vec2;
  placement: PanelPlacement;
  /** Starts open although its left and right sides are sewn together, which otherwise rolls it up. */
  unrolled?: true;
  /** Id of the layer group it is in; the order of the pieces is the order of the layers. See pattern/layers.ts. */
  group?: string;
  /** Not drawn in 3D, but simulated all the same. */
  hidden?: true;
  /** Switched off: not part of the garment, and not drawn in 2D either. */
  off?: true;
  /** Not moved in 3D to fit the order of the layers. */
  locked?: true;
  /** Optional indices of boundary edges pinned during simulation (e.g. shoulder/waist tack). */
  pinnedEdges?: number[];
  /** Id of the linked mirrored piece, which names this one back (see pattern/mirrorLink.ts). */
  mirrorId?: string;
  /** How far linked pieces are turned away from a plain reflection (radians, the same on both). */
  mirrorTurn?: number;
  /** Direction that runs up the fabric (radians, counter-clockwise from the x axis); undefined is upright. */
  grain?: number;
}

/** A seam connecting edge `edgeA` of `panelA`, or several from there on, to edge `edgeB` of `panelB`. */
export interface Seam {
  id: string;
  panelA: string;
  /** Edge of the outline (from point edgeA to the next one) or of an inner line; numbered as in pattern/innerLines.ts. */
  edgeA: number;
  panelB: string;
  edgeB: number;
  /** How many connected edges each side covers, starting with edgeA or edgeB; undefined is 1. See pattern/seamRuns.ts. */
  countA?: number;
  countB?: number;
  /** Reverse direction along side B so seams don't twist. */
  reversed: boolean;
  /** The seam is a zipper: the end of edge A it opens from, and how much of it is undone when open (0 to 1). */
  zip?: { from: 'start' | 'end'; opening: number };
  /** The zipper is open now. */
  open?: true;
}

/** Physical + visual fabric definition mapped directly to NeDO parameters. */
export interface FabricPreset {
  id: string;
  name: string;
  category: 'woven' | 'knit' | 'sheer' | 'heavy';
  description: string;
  // NeDO physical parameters
  density: number;     // kg/m^2 (e.g. 0.08 organza .. 0.45 denim)
  triKe: number;       // stretching stiffness N/m (default 10.0)
  triKa: number;       // area/shear stiffness N/m (default 20.0)
  edgeKe: number;      // bending stiffness (default 1e-3)
  friction: number;    // contact friction (0.2 .. 0.9)
  // Visual PBR-ish properties
  color: [number, number, number]; // linear-ish sRGB 0..1
  sheen: number;       // 0..1 rim/silk luster
  roughness: number;   // 0..1
  weaveScale: number;  // UV tile density for subtle fabric weave
  textureUrl?: string; // optional user-uploaded print data URL
}

/** Triangulated multi-panel garment mesh ready for NedoWebGPUSolver. */
export interface GarmentMeshData {
  numVerts: number;
  numFaces: number;
  numHinges: number;
  numStitches: number;
  positions: Float32Array;       // numVerts * 4 (xyz, 1)
  velocities: Float32Array;      // numVerts * 4 (0, 0, 0, 0)
  pinTargets: Float32Array;      // numVerts * 4 (xyz, pinned ? 1 : 0)
  uvs: Float32Array;             // numVerts * 2
  panelIds: Uint32Array;         // numVerts (which panel index each vertex belongs to)
  facesU32: Uint32Array;         // numFaces * 4 (i, j, k, 0)
  indexBuffer: Uint32Array;      // numFaces * 3
  dmInv: Float32Array;           // numFaces * 4 (dm00, dm10, dm01, dm11)
  faceArea: Float32Array;        // numFaces
  vertexMass: Float32Array;      // numVerts
  hingesU32: Uint32Array;        // max(numHinges,1) * 4 (h0, h1, h2, h3)
  hingeWeightF32: Float32Array;  // max(numHinges,1)
  hingeRestF32: Float32Array;    // max(numHinges,1), the angle the cloth is pressed to (radians), 0 where it is flat
  rowPtr: Uint32Array;           // numVerts + 1
  neighbors: Uint32Array;        // CSR MeshGraph with self-loops
  vertElemPtr: Uint32Array;      // numVerts + 1
  vertElemSlots: Uint32Array;    // combined face + hinge + stitch gradient CSR
  stitchesU32: Uint32Array;      // max(numStitches,1) * 2 (vA, vB)
  /** The two corners at each point of a slit, which start in the same place, one after the other. */
  slitPairs: Uint32Array;
  seamLines: Uint32Array;        // (sewn edge segments + edge-to-edge connectors) * 3 (vA, vB, seamColorRgba8)
  /** Zipper edges, and dashed lines from where closed buttons are sewn on to their buttonholes; packed as seamLines. */
  closureLines: Uint32Array;
  /** Buttons, buttonholes, knots, zipper sliders and pins to draw: vertex, kind and more (see button_vs in render.wgsl), size in m as float bits. */
  buttons: Uint32Array;
  // Per-face material params (so different panels can have different fabrics!)
  faceMu: Float32Array;          // numFaces
  faceBulk: Float32Array;        // numFaces
  faceSlope: Float32Array;       // numFaces
  /** Which way pressure inside pushes a face: 1 along its normal, -1 against it, 0 if it is not on a closed shape. */
  faceOutward: Float32Array;     // numFaces
  /** How far the order of the layers moved each piece from its placement (m), by id. */
  layerShifts: Map<string, [number, number, number]>;
  // Per-vertex color (from panel fabric)
  vertexColors: Float32Array;    // numVerts * 4 (r, g, b, sheen)
}

export interface AvatarMeasurements {
  bustCm: number;   // default 88 (F) / 100 (M)
  waistCm: number;  // default 68 (F) / 84 (M)
  hipCm: number;    // default 96 (F) / 98 (M)
  heightCm: number; // default 168 (F) / 178 (M)
  // Lengths. One that is left out follows the height.
  shoulderCm?: number; // from tip to tip of the shoulders
  backCm?: number;     // nape to waist, along the spine
  armCm?: number;      // tip of the shoulder over the elbow to the wrist
  legCm?: number;      // inside leg, crotch to floor
  // More girths. Left out, the neck follows the height, the upper arms stay as they are and the thighs go with the hips.
  neckCm?: number;
  upperArmCm?: number;
  thighCm?: number;    // just below the crotch
}

/** The part of a page inside its cut lines, in points from the top-left corner of the page. */
export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A page and its place in the grid of a tiled pattern, counted from 0. */
export interface PageTile {
  page: number; // from 1
  col: number;
  row: number;
}

/** Pages of a tiled pattern put together as one sheet. All are cut to the same box. */
export interface JoinedPages {
  box: PageBox;
  tiles: PageTile[];
}

/** A page of an imported PDF or image shown behind the pieces. The file itself is in project/referenceStore.ts. */
export interface SheetReference {
  fileId: string;
  name: string;
  page: number; // from 1
  pageCount: number;
  /** Shown instead of `page`; `pageWidth` and `pageHeight` are then the size of the whole sheet. */
  joined?: JoinedPages;
  pageWidth: number; // cm, as stored in the file
  pageHeight: number;
  scale: number; // 1 = the size stored in the file
  /** Top-left corner on the drafting table (cm, y up). */
  x: number;
  y: number;
  hidden?: boolean;
}

/** Pieces and other groups that are arranged as one layer. */
export interface LayerGroup {
  id: string;
  name: string;
  /** Id of the group it is in. */
  parent?: string;
  /** For everything in the group, as on a piece. */
  hidden?: true;
  off?: true;
  locked?: true;
}

export interface GarmentProject {
  name: string;
  /** From the bottom layer to the top one. */
  panels: PatternPanel[];
  groups?: LayerGroup[];
  seams: Seam[];
  fabrics: FabricPreset[];
  selectedPanelId: string | null;
  avatarGender?: 'female' | 'male';
  measurements?: AvatarMeasurements;
  /** Pressure inside pieces sewn into a closed shape (Pa); undefined is none. */
  pressure?: number;
  /** The mannequin is not drawn in 3D. */
  hideBody?: boolean;
  reference?: SheetReference;
  /** The file of `reference` as a data URL. Only in saved project files, never in the autosave. */
  referenceFile?: string;
}
