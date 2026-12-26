// Changed from upstream Atelier 3D: two-finger pan/pinch; touch taps act on release; seam colours moved to seamColors.ts;
// reverse button for sewn edges; optional snapping; linked mirrored pieces; colours and font come from theme.css;
// hints moved out of the canvas; finger and pen rules; selectable edges; public actions for ActionBar.ts;
// reference sheet behind the pieces, sized with a reference line; rotating, scaling and choosing several pieces;
// pieces made from outlines in the reference; point types that link the two curve handles;
// edges turned into curves through sampled points; seam allowance, darts, pleats, notches and grainlines; lines, holes and darts inside pieces;
// buttons, buttonholes, zippers, ties with knots, and pins; points only shown while they are edited; two edges of one piece can be sewn together, which rolls it up unless that is turned off; several connected edges sewn as one; cutting a piece in two; pieces switched off in the layers are left out.
import type { ButtonMark, Dart, EdgeMarks, FabricPreset, InnerLine, PatternPanel, PatternPoint, PlacementZone, Pleat, Seam, SheetReference, Vec2 } from '../types';
import { allEdges, allPoints, edgeEnd, flipPoints, mapLines, minPoints, placeOf, setLines } from '../pattern/innerLines';
import {
  BUTTON_SIZE,
  buttonShape,
  fastenings,
  HOLE_EXTRA,
  isJoinedAt,
  KNOT_SIZE,
  mapButtons,
  setButtons,
  setOpen,
  sliderAt,
} from '../pattern/closures';
import { canSewShut, dartSize, dartTips, newDart, openHoles, resizeDart } from '../pattern/holes';
import { placementRotation, rotate } from '../pattern/placement';
import { alongRun, changeRun, edgeRun, mirrorRun, placeOnRun, runCorners, seamEdges } from '../pattern/seamRuns';
import { insertPoint, remapEdges, rememberPoints } from '../pattern/editEdges';
import { cutPiece, cutProblem } from '../pattern/cutPiece';
import { openSlits, slitProblem, type CutProblem, type SlitProblem } from '../pattern/cutPath';
import { placeOnLines } from '../pattern/patch';
import { findTwin, mirrorEdge, mirrorPoints, placeTwin, syncTwin } from '../pattern/mirrorLink';
import { moveHandle, pointType, releaseSymmetric, setPointType, type PointType } from '../pattern/pointType';
import { keepLegsApart, type Leg } from '../pattern/onLeg';
import { addTie, tieSpot } from '../pattern/ties';
import { bodyPiece, levelTurn, recenterPanel, turnPoints } from '../pattern/turn';
import { closestCurve, curvesThrough, largestMiss, MISS_WARNING, replaceEdge, sampleIndex } from '../pattern/curveThrough';
import type { Cubic } from '../pattern/curveFit';
import { outlinePoints, type Outline } from '../pattern/outlines';
import { polygonCentroid } from '../pattern/curve';
import { leastGap, lineAcross, MIN_PLEAT_DEPTH, pleatFolds, pleatMiddle } from '../pattern/pleats';
import { canRollUp, samplePanelOutline } from '../pattern/triangulate';
import {
  allowanceOf,
  balanceMarks,
  dartShape,
  edgePath,
  fractionAt,
  fromSewn,
  grainLine,
  grainOf,
  joinMarks,
  mirrorMarks,
  nearestFraction,
  pointOn,
  setGrain,
  sewnLength,
  splitMarks,
  takenOn,
  toSewn,
  type MarkKind,
} from '../pattern/marks';
import { scaleSheetToLine, sheetSize, CM_PER_POINT } from '../pattern/reference';
import { seamColor } from '../pattern/seamColors';
import { drawMarkHandles, drawMarks, markHandles, MARKS_OF, type MarkHandle, type MarkRef } from './markHandles';
import { sheetKey, SheetLayer } from './SheetLayer';
import { isLightTheme, themeValue, themeFont } from './theme';
import { TouchPinch, type ClientPoint } from './touchPinch';

export type EditorTool = 'select' | 'draw' | 'line' | 'seam' | 'button' | 'knot' | 'pin' | 'curve' | 'sheet';

export interface PatternEditorCallbacks {
  onSelectPanel(panelId: string | null): void;
  /** `needsRemesh` is 'closures' if a closure was opened or closed and nothing else changed. */
  onChange(panels: PatternPanel[], seams: Seam[], needsRemesh: boolean | 'closures'): void;
  /** The leg of the mannequin that a place on the body belongs to, if any. */
  legOf(zone: PlacementZone): Leg | null;
  /** Called after every redraw with what is picked now. */
  onContext(context: EditorContext): void;
  /** A finger tapped the canvas while fingers only move the view. */
  onIgnoredTap(): void;
  /** The sheet was resized with a reference line. */
  onResizeSheet(sheet: SheetReference): void;
  onSheetError(error: unknown): void;
  /** The reference has no closed outlines to make pieces from. */
  onNoOutlines(): void;
  /** Pieces were made from outlines, or a curve or inner line was finished, which ends the work with that tool. */
  onToolDone(): void;
}

/** What is picked in the editor, for the action bar. */
export interface EditorContext {
  tool: EditorTool;
  /** Number of chosen pieces while several can be chosen, otherwise null. */
  group: number | null;
  draftPoints: number;
  canFinish: boolean;
  /** `rolledUp` is null for a piece that cannot start rolled up, `curved` for one that does or that has no curve. */
  piece: {
    id: string;
    name: string;
    linked: boolean;
    zone: PlacementZone;
    rolledUp: boolean | null;
    curved: boolean | null;
    fabric: { name: string; color: string };
  } | null;
  /** Points are shown and can be changed. */
  editPoints: boolean;
  /** `inner` if it is on a line inside the piece, `end` if it is an open end of one. */
  point: { type: PointType; canDelete: boolean; inner: boolean; end: boolean } | null;
  /** `inner` if it is a line inside the piece; `sewn` is the length once the darts and pleats are closed; `canMatch` if it has notches and is sewn to another edge; `canTie` if there is room for a tie where it was chosen; `taped` if it has stay tape. */
  edge: { inner: boolean; curved: boolean; length: string; level: boolean; sewn: string | null; canMatch: boolean; canTie: boolean; taped: boolean } | null;
  /** The picked edge is on this closed line. `blocked` if it should be cut out but is not clear of an edge or hole. */
  shape: { cut: InnerLine['cut'] | null; canSew: boolean; blocked: boolean; width: string; length: string } | null;
  /** The picked edge is on this open line, and why that cannot cut the piece in two, if it cannot. */
  /** Why the line cannot cut the piece in two, and why it cannot be a slit. */
  openLine: { problem: CutProblem | null; slit: boolean; slitProblem: SlitProblem | null } | null;
  /** The picked notch, dart or group of pleats. `distance` is measured from the nearer end of its edge; `legs` are the sides of a dart. */
  mark: { kind: MarkRef['kind']; distance: string; width: string; legs: [string, string] } | null;
  /** The picked group of pleats. `fits` is how many of them there is room for, `sewn` the length of the edge once sewn; `bottom` is the depth at the other end, null if pleats there have their own, and `least` what there is room for if that is less. */
  pleats: { kind: NonNullable<Pleat['kind']> | 'knife'; depth: string; bottom: string | null; least: string | null; gap: string; count: number; fits: number; sewn: string; pressed: boolean } | null;
  shownMarks: MarkKind[];
  /** The picked button, buttonhole, knot or pin. `open` is null if it is not paired; `outside` if it is not on the cloth. */
  button: { kind: ButtonMark['kind']; size: string; along: boolean; open: boolean | null; outside: boolean } | null;
  /** What the Button or Knot tool has so far. */
  buttonStart: ButtonMark['kind'] | null;
  /** The seam on the picked edge, if it is a zipper; `opening` is how much is undone when it is open. */
  zip: { open: boolean; opening: string } | null;
  seam: { picked: number; other: number; sewn: boolean; lengths: [string, string]; multi: boolean };
  /** The edge being turned into a curve, or null while it is still to be chosen. */
  curve: {
    length: string;
    samples: number;
    samplePicked: boolean;
    /** Largest distance from a sample to the curve in mm. */
    miss: string;
    /** That distance is too large. */
    missed: boolean;
    /** Curves it takes to pass all samples closely; `split` if the user chose that. */
    parts: number;
    split: boolean;
  } | null;
  sheet: {
    size: string;
    page: number;
    pageCount: number;
    /** Number of pages joined into the reference, or 0 for a single page. */
    joined: number;
    hidden: boolean;
    /** The reference line has a first point. */
    started: boolean;
    /** Length of the finished reference line in cm. */
    line: number | null;
    hasLines: boolean;
    /** Number of outlines picked, or null while outlines are not being picked. */
    picked: number | null;
  } | null;
}

/* -------------------------------------------------------------------------- */
/*  Small math / geometry helpers                                             */
/* -------------------------------------------------------------------------- */

interface ScreenPoint {
  x: number;
  y: number;
}

interface Segment {
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
  curved: boolean;
}

interface EdgeHit {
  panelId: string;
  edgeIndex: number;
  t: number;
  distance: number;
}

interface EdgeLabelHit {
  panelId: string;
  edgeIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  length: number;
}

interface PanelDrag {
  kind: 'panel';
  panelId: string;
  startWorld: Vec2;
  /** 2D position of every piece that moves along, by id. */
  startOffsets: Map<string, Vec2>;
  /** Pressed while already chosen in a group, so a tap takes it out again. */
  tapRemoves: boolean;
  /** Pressed while already selected, so a tap picks the edge under it. */
  tapPicksEdge: boolean;
  moved: boolean;
}

interface VertexDrag {
  kind: 'vertex';
  panelId: string;
  pointIndex: number;
  mirrorPointIndex: number | null;
  symmetryAxisX: number;
  grabDX: number;
  grabDY: number;
  moved: boolean;
}

interface HandleDrag {
  kind: 'handle';
  panelId: string;
  pointIndex: number;
  mirrorPointIndex: number | null;
  symmetryAxisX: number;
  which: 'in' | 'out';
  grabDX: number;
  grabDY: number;
  moved: boolean;
}

/** The chosen pieces before they are rotated or scaled together around `pivot`, each centred on its middle. */
interface TransformStart {
  pivot: Vec2;
  pieces: { panelId: string; points: PatternPoint[]; lines?: InnerLine[]; buttons?: ButtonMark[]; twinButtons?: ButtonMark[]; offset: Vec2; bodyTurn: number; mirrorTurn: number; grain: number }[];
}

interface TransformDrag extends TransformStart {
  kind: 'rotate' | 'scale';
  /** Where the pointer started, seen from the pivot (cm). */
  from: Vec2;
  /** Angle in radians, counter-clockwise. */
  angle: number;
  scale: number;
  moved: boolean;
}

interface MarkDrag {
  kind: 'mark';
  handle: MarkHandle;
  /** From the pointer to the handle (cm). */
  grab: Vec2;
  moved: boolean;
}

/** A button, buttonhole, knot or pin; `grab` goes from the pointer to its middle (cm). */
interface ButtonDrag {
  kind: 'button';
  id: string;
  grab: Vec2;
  moved: boolean;
}

/** A whole inner line; `points` are where its points were and `mirrors` the points opposite, by number. */
interface InnerDrag {
  kind: 'inner';
  start: number;
  points: Vec2[];
  mirrors: (number | null)[];
  startWorld: Vec2;
  moved: boolean;
}

interface PanDrag {
  kind: 'pan';
  startX: number;
  startY: number;
  panX: number;
  panY: number;
  moved: boolean;
}

interface NoDrag {
  kind: 'none';
}

/** A sample of the curve tool; `start` is where it was, so a pinch can put it back. */
interface SampleDrag {
  kind: 'sample';
  index: number;
  start: Vec2;
  moved: boolean;
}

/** The edge being turned into a curve. */
interface CurveDraft {
  panelId: string;
  edgeIndex: number;
  /** Table positions the curve should pass, in order. */
  samples: Vec2[];
  picked: number | null;
  /** Use as many curves as it takes to pass all samples closely. */
  split: boolean;
}

/** A touch that acts on release, so a second finger can still turn it into a pinch. */
interface TapDrag {
  kind: 'tap';
  label?: EdgeLabelHit;
}

/** A snapped position; guides are the points it lines up with vertically (x) or horizontally (y). */
interface Snap extends Vec2 {
  onPoint: boolean;
  guideX?: Vec2;
  guideY?: Vec2;
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** The end of the reference line follows the pointer. */
interface LineDrag {
  kind: 'line';
}

type DragState = NoDrag | TapDrag | LineDrag | SampleDrag | PanDrag | VertexDrag | HandleDrag | PanelDrag | TransformDrag | MarkDrag | InnerDrag | ButtonDrag;

const RULER_TOP = 24;
const RULER_LEFT = 40;
const HANDLE_HIT_RADIUS = 8;
const VERTEX_HIT_RADIUS = 8;
/** An end of an inner line this close to the outline goes onto it. */
const LINE_STICK_RADIUS = 8;
const EDGE_HIT_RADIUS = 12;
/** Pens and fingers hide or miss small targets, so hit areas grow with the pointer. */
const HIT_SCALE: Record<string, number> = { pen: 1.6, touch: 2.5 };
/** How far a press must travel before it moves something (CSS pixels). */
const DRAG_START: Record<string, number> = { mouse: 2, pen: 5, touch: 8 };
/** Snap distances in screen pixels, so zooming in gives finer control. */
const SNAP_POINT_RADIUS = 10;
const SNAP_LINE_RADIUS = 7;
/** Rotation handle: distance above the piece and size, in screen pixels. */
const ROTATE_OFFSET = 60;
const HANDLE_RADIUS = 11;
/** Scale handle: distance from the bottom right corner. */
const SCALE_OFFSET = 26;
/** Rotation step with snapping on or Shift held (degrees). */
const ROTATE_STEP = 15;
const SCALE_STEP = 0.05;
const SCALE_MIN = 0.1;
const SCALE_MAX = 10;
/** Size of a new dart, and the snapping step of marks (cm). */
const NEW_DART = { width: 2, length: 8 };
/** Depth of a new pleat (cm). */
const NEW_PLEAT = 2;
const MAX_PLEATS = 200;
const NEW_INNER_DART = { width: 3, length: 24 };
const MARK_STEP = 0.5;
const MAX_ALLOWANCE = 10;
const MAX_BUTTON = 10;
/** A pin has no real size, so it stays easy to see when zoomed out (px across). */
const MIN_PIN = 13;
/** Gap between the two pieces of a new mirrored pair (cm). */
const PAIR_GAP = 4;
/** Cm. Smaller closed outlines in a reference are letters and marks, not pieces. */
const MIN_OUTLINE = 1.5;

const DEFAULT_FABRIC_COLOR: [number, number, number] = [0.55, 0.67, 0.82];

let editorIdCounter = 0;

function makeId(prefix: string): string {
  editorIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${editorIdCounter.toString(36)}`;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function cubicPoint(segment: Segment, t: number): Vec2 {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * segment.p0.x + b * segment.p1.x + c * segment.p2.x + d * segment.p3.x,
    y: a * segment.p0.y + b * segment.p1.y + c * segment.p2.y + d * segment.p3.y,
  };
}

function cubicTangent(segment: Segment, t: number): Vec2 {
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const c = 3 * t * t;
  return {
    x:
      a * (segment.p1.x - segment.p0.x) +
      b * (segment.p2.x - segment.p1.x) +
      c * (segment.p3.x - segment.p2.x),
    y:
      a * (segment.p1.y - segment.p0.y) +
      b * (segment.p2.y - segment.p1.y) +
      c * (segment.p3.y - segment.p2.y),
  };
}

function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { dist: number; u: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let u = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  u = clamp(u, 0, 1);
  const qx = ax + dx * u;
  const qy = ay + dy * u;
  return { dist: Math.hypot(px - qx, py - qy), u };
}

function pointInPolygon(point: Vec2, polygon: Vec2[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (!pi || !pj) continue;
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function polygonArea(polygon: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (!a || !b) continue;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function modIndex(value: number, length: number): number {
  if (length <= 0) return 0;
  return ((value % length) + length) % length;
}

function roundCm(value: number): number {
  return Math.round(value * 10) / 10;
}

function rgba(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function tracePolyline(
  ctx: CanvasRenderingContext2D,
  points: ScreenPoint[],
  close: boolean,
): void {
  if (points.length === 0) return;
  const first = points[0];
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i];
    if (!p) continue;
    ctx.lineTo(p.x, p.y);
  }
  if (close) ctx.closePath();
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/* -------------------------------------------------------------------------- */
/*  Data cloning                                                              */
/* -------------------------------------------------------------------------- */

function clonePoint(point: PatternPoint): PatternPoint {
  const out: PatternPoint = { x: point.x, y: point.y };
  if (point.outHandle) {
    out.outHandle = { x: point.outHandle.x, y: point.outHandle.y };
  }
  if (point.inHandle) {
    out.inHandle = { x: point.inHandle.x, y: point.inHandle.y };
  }
  if (point.handleType) out.handleType = point.handleType;
  if (point.edge) out.edge = point.edge; // never changed in place
  return out;
}

function clonePanel(panel: PatternPanel): PatternPanel {
  const out: PatternPanel = {
    id: panel.id,
    name: panel.name,
    points: panel.points.map(clonePoint),
    fabricId: panel.fabricId,
    canvasOffset: { x: panel.canvasOffset.x, y: panel.canvasOffset.y },
    placement: { ...panel.placement, position: { ...panel.placement.position } },
  };
  setLines(out, mapLines(panel.lines, (points) => points.map(clonePoint)));
  setButtons(out, mapButtons(panel.buttons, (points) => points.map(clonePoint)));
  if (panel.pinnedEdges) out.pinnedEdges = panel.pinnedEdges.slice();
  if (panel.mirrorId) out.mirrorId = panel.mirrorId;
  if (panel.mirrorTurn) out.mirrorTurn = panel.mirrorTurn;
  if (panel.grain !== undefined) out.grain = panel.grain;
  if (panel.unrolled) out.unrolled = true;
  if (panel.group) out.group = panel.group;
  for (const key of ['hidden', 'off', 'locked'] as const) if (panel[key]) out[key] = true;
  return out;
}

function cloneFabric(fabric: FabricPreset): FabricPreset {
  return {
    ...fabric,
    color: [fabric.color[0], fabric.color[1], fabric.color[2]],
  };
}

function cloneSeam(seam: Seam): Seam {
  return { ...seam };
}

function nextPanelNumberFor(panels: PatternPanel[]): number {
  let max = 0;
  for (const panel of panels) {
    const match = /(\d+)\s*$/.exec(panel.name);
    if (match && match[1]) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value)) max = Math.max(max, value);
    }
  }
  return max + 1;
}

/* -------------------------------------------------------------------------- */
/*  PatternEditor2D                                                           */
/* -------------------------------------------------------------------------- */

export class PatternEditor2D {
  private readonly container: HTMLElement;
  private readonly callbacks: PatternEditorCallbacks;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver | null;
  private readonly adjustedContainerPosition: boolean;

  private panels: PatternPanel[] = [];
  /** Ids of pieces that are switched off in the layers: they are kept up to date but not shown, and cannot be tapped. */
  private off: ReadonlySet<string> = new Set();
  private seams: Seam[] = [];
  private fabrics: FabricPreset[] = [];
  private fabricsById = new Map<string, FabricPreset>();
  private selectedPanelId: string | null = null;
  private tool: EditorTool = 'select';

  // View transform: world cm -> CSS pixels. Screen y is inverted (Y-up in cm).
  private scale = 8;
  private panX = 0;
  private panY = 0;
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 0;

  private drag: DragState = { kind: 'none' };
  private activePointerId: number | null = null;
  private readonly pinch = new TouchPinch();
  /** State when the dragging finger landed, restored if the touch becomes a pinch. */
  private touchStart: {
    panels: PatternPanel[];
    selectedPanelId: string | null;
    alsoChosen: string[];
    selectedPointIndex: number | null;
  } | null = null;
  private pointerScreen: ScreenPoint | null = null;
  private hoverEdge: EdgeHit | null = null;

  private draftPoints: Vec2[] = [];
  private pendingSeam: { panelId: string; edges: number[] } | null = null;
  private pendingSeamB: { panelId: string; edges: number[] } | null = null;

  private nextPanelNumber = 1;
  private hasData = false;
  private userAdjustedView = false;

  private rafId: number | null = null;
  private destroyed = false;
  private selectedPointIndex: number | null = null;
  /** Edge picked with the Select tool; `count` goes stale when points are added or removed. */
  private selectedEdge: (EdgeHit & { count: number }) | null = null;
  private selectedMark: MarkRef | null = null;
  private selectedButton: string | null = null;
  /** First half of a pair for the Button or Knot tool: a button on the piece, or a new one at `at`. */
  private buttonStart: { panelId: string; at: Vec2; button?: ButtonMark } | null = null;
  private shownMarks: ReadonlySet<MarkKind> = new Set();
  private pointerType = 'mouse';
  private pressedAt: ScreenPoint | null = null;
  private multiEdge = false;
  /** Taps add and remove pieces; the pieces chosen beside the selected one are in `alsoChosen`. */
  private multiPiece = false;
  private alsoChosen: string[] = [];
  /** Off: fingers only move the view, and drawing is left to the pen or mouse. */
  fingerEdits = false;
  private pointEditing = false;
  /** A value given in the side panel, used instead of asking for one on the canvas. */
  private givenValue: number | null = null;
  private symmetryMode = false;
  /** Draw tool creates two linked mirrored pieces instead of one. */
  private mirrorPairMode = false;
  private snapping = false;
  private snap: Snap | null = null;
  private curve: CurveDraft | null = null;
  /** The curve as last drawn. */
  private curveShape: Cubic[] = [];
  private sheet: SheetReference | null = null;
  private readonly sheetLayer: SheetLayer;
  /** Reference line on the sheet: no points, a start, or both ends. */
  private sheetLine: Vec2[] = [];
  /** Outlines to pick from, only while picking. */
  private outlines: Outline[] | null = null;
  private pickedOutlines = new Set<Outline>();
  private edgeLabelHits: EdgeLabelHit[] = [];
  private activeLengthInput: HTMLInputElement | null = null;

  constructor(container: HTMLElement, callbacks: PatternEditorCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.sheetLayer = new SheetLayer(() => this.requestRender(), callbacks.onSheetError);

    this.adjustedContainerPosition = window.getComputedStyle(container).position === 'static';
    if (this.adjustedContainerPosition) {
      container.style.position = 'relative';
    }

    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    canvas.style.userSelect = 'none';
    canvas.style.outline = 'none';
    canvas.style.cursor = 'default';
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'Interactive 2D sewing pattern editor');
    this.canvas = canvas;

    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('PatternEditor2D requires a 2D canvas context.');
    }
    this.ctx = context;

    container.appendChild(canvas);

    this.resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            this.handleResize();
          })
        : null;
    if (this.resizeObserver) this.resizeObserver.observe(container);

    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerCancel);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('dblclick', this.handleDoubleClick);
    canvas.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('keydown', this.handleKeyDown);

    this.handleResize();
    if (this.cssWidth > 0 && this.cssHeight > 0) {
      this.panX = this.cssWidth / 2;
      this.panY = this.cssHeight / 2;
    }
    this.requestRender();
  }

  /* ------------------------------------------------------------------------ */
  /*  Public API                                                              */
  /* ------------------------------------------------------------------------ */

  public setData(
    panels: PatternPanel[],
    seams: Seam[],
    fabrics: FabricPreset[],
    selectedPanelId: string | null,
    sheet: SheetReference | null,
    off: ReadonlySet<string> = new Set(),
  ): void {
    if (this.destroyed) return;

    this.off = off;
    this.panels = panels.map(clonePanel);
    this.seams = seams.map(cloneSeam);
    this.fabrics = fabrics.map(cloneFabric);
    this.fabricsById = new Map(this.fabrics.map((fabric) => [fabric.id, fabric]));

    if (selectedPanelId !== this.selectedPanelId) this.setMultiPiece(false);
    this.alsoChosen = this.alsoChosen.filter((id) => this.findPanel(id) && !off.has(id));
    this.selectedPanelId =
      selectedPanelId && this.shownPanels.some((panel) => panel.id === selectedPanelId)
        ? selectedPanelId
        : null;

    if ((sheet && sheetKey(sheet)) !== (this.sheet && sheetKey(this.sheet)) || sheet?.hidden) this.stopPicking();
    this.sheet = sheet;
    this.sheetLayer.show(sheet);
    this.sheetLine = [];

    this.nextPanelNumber = nextPanelNumberFor(this.panels);
    this.draftPoints = [];
    this.curve = null;
    this.buttonStart = null;
    this.pendingSeam = null;
    this.hoverEdge = null;
    this.drag = { kind: 'none' };

    if (this.panels.length > 0) {
      if (!this.hasData) {
        this.hasData = true;
        this.fitToView();
      }
    } else {
      this.hasData = false;
    }

    this.requestRender();
  }

  private get shownPanels(): PatternPanel[] {
    return this.off.size === 0 ? this.panels : this.panels.filter((panel) => !this.off.has(panel.id));
  }

  /** The selected piece and those chosen with it. */
  public get chosenIds(): string[] {
    return this.chosenPanels().map((panel) => panel.id);
  }

  public get activeTool(): EditorTool {
    return this.tool;
  }

  /** Show the points of the selected piece and let them be changed. Only the Select tool uses them. */
  public setPointEditing(on: boolean): void {
    this.pointEditing = on;
    this.selectedPointIndex = null;
    this.requestRender();
  }

  /** Run one of the edit… actions with this value instead of opening its input on the canvas. */
  public withValue(value: number, edit: () => void): void {
    this.givenValue = value;
    edit();
    this.givenValue = null;
  }

  /** Redraw in the colours and font now in use. */
  themeChanged(): void {
    this.sheetLayer.setLight(isLightTheme());
    this.requestRender();
  }

  public setTool(tool: EditorTool): void {
    if (this.destroyed || this.tool === tool) return;
    this.tool = tool;
    this.setPointEditing(false);
    this.setMultiPiece(false);
    this.multiEdge = false;
    this.stopPicking();
    this.sheetLine = [];
    this.draftPoints = [];
    this.curve = null;
    this.buttonStart = null;
    this.pendingSeam = null;
    this.hoverEdge = null;
    this.drag = { kind: 'none' };
    this.canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    this.requestRender();
  }

  public fitToView(): void {
    if (this.destroyed) return;

    const bounds = this.contentBounds();
    const padding = 42;
    const left = RULER_LEFT + padding;
    const top = RULER_TOP + ROTATE_OFFSET + 24; // keeps the rotation handle in view
    const right = Math.max(left + 40, this.cssWidth - padding);
    const bottom = Math.max(top + 40, this.cssHeight - 66);
    const availableWidth = Math.max(1, right - left);
    const availableHeight = Math.max(1, bottom - top);

    const boundsWidth = Math.max(1e-3, bounds.maxX - bounds.minX);
    const boundsHeight = Math.max(1e-3, bounds.maxY - bounds.minY);
    const fitScale = Math.min(availableWidth / boundsWidth, availableHeight / boundsHeight);

    this.scale = clamp(fitScale, 0.35, 40);

    const centerX = (bounds.minX + bounds.maxX) / 2;
    const centerY = (bounds.minY + bounds.maxY) / 2;
    this.panX = left + availableWidth / 2 - centerX * this.scale;
    this.panY = top + availableHeight / 2 + centerY * this.scale;
    this.userAdjustedView = false;
    this.requestRender();
  }

  /** Zoom around the middle of the view. */
  public zoomBy(factor: number): void {
    this.zoomAt(this.cssWidth / 2, this.cssHeight / 2, factor);
    this.requestRender();
  }

  public mirrorSelectedPanel(): void {
    const panel = this.getSelectedPanel();
    if (!panel || panel.points.length < 2) return;

    this.centerPiece(panel);
    const count = panel.points.length;

    panel.points = mirrorPoints(panel.points);
    setLines(panel, mapLines(panel.lines, flipPoints));
    setButtons(panel, mapButtons(panel.buttons, flipPoints));
    setGrain(panel, Math.PI - grainOf(panel));
    this.selectedMark = null;
    const twin = findTwin(this.panels, panel);
    for (const piece of twin ? [panel, twin] : [panel]) {
      if (piece.mirrorTurn) piece.mirrorTurn = -piece.mirrorTurn;
      if (piece.placement.turn) piece.placement.turn = -piece.placement.turn;
    }
    if (twin) setButtons(twin, mapButtons(twin.buttons, flipPoints));

    if (panel.pinnedEdges) {
      panel.pinnedEdges = panel.pinnedEdges.map((edge) => mirrorEdge(edge, count));
    }

    // Mirroring reverses the outline, so its edge indices and seam direction flip (on a linked twin too).
    for (const id of [panel.id, findTwin(this.panels, panel)?.id]) {
      for (const seam of this.seams) {
        if (seam.panelA === id) {
          seam.edgeA = mirrorRun(seam.edgeA, seam.countA, count);
          if (seam.edgeA < count) {
            seam.reversed = !seam.reversed;
            if (seam.zip) seam.zip = { ...seam.zip, from: seam.zip.from === 'start' ? 'end' : 'start' };
          }
        }
        if (seam.panelB === id) {
          seam.edgeB = mirrorRun(seam.edgeB, seam.countB, count);
          if (seam.edgeB < count) seam.reversed = !seam.reversed;
        }
      }
    }

    this.pendingSeam = null;
    this.emitChange(true);
    this.requestRender();
  }

  /** Rotate the chosen pieces around their shared middle; positive degrees are clockwise. */
  public rotateSelection(degrees: number): void {
    if (degrees) this.transformSelection((-degrees * Math.PI) / 180, 1);
  }

  public scaleSelection(scale: number): void {
    if (scale !== 1 && scale >= SCALE_MIN && scale <= SCALE_MAX) this.transformSelection(0, scale);
  }

  public levelSelectedEdge(): void {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge();
    if (!panel || !edge) return;
    const { p0, p3 } = this.segment(panel, edge.edgeIndex);
    this.transformSelection(levelTurn(p0, p3), 1);
  }

  public editRotation(): void {
    this.openNumberInput(
      this.screenOf(this.chosenMiddle()),
      '0',
      'Degrees to rotate, clockwise; a minus rotates the other way',
      (degrees) => this.rotateSelection(degrees % 360),
    );
  }

  public editScale(): void {
    this.openNumberInput(
      this.screenOf(this.chosenMiddle()),
      '100',
      'New size in percent of the size now, from 10 to 1000',
      (percent) => this.scaleSelection(percent / 100),
    );
  }

  /** Scale the chosen pieces so that the selected edge gets the length typed in. */
  public editScaleToEdge(): void {
    const label = this.selectedEdgeLabel();
    if (label) this.openScaleToLength(label);
  }

  private openScaleToLength(hit: EdgeLabelHit): void {
    this.openNumberInput(
      { x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 },
      hit.length.toFixed(1),
      'Edge length in cm; everything chosen is scaled to match',
      (length) => this.scaleSelection(length / hit.length),
    );
  }

  /** Let taps add and remove pieces. Turning it off keeps only the selected piece. */
  public setMultiPiece(enabled: boolean): void {
    this.multiPiece = enabled;
    this.alsoChosen = [];
    this.selectedPointIndex = null;
    this.selectedEdge = null;
    this.selectedMark = null;
    this.selectedButton = null;
    this.requestRender();
  }

  private isChosen(panel: PatternPanel): boolean {
    return panel.id === this.selectedPanelId || this.alsoChosen.includes(panel.id);
  }

  private chosenPanels(): PatternPanel[] {
    return this.panels.filter((panel) => this.isChosen(panel));
  }

  private removeFromGroup(panelId: string): void {
    if (panelId === this.selectedPanelId) this.selectPanel(this.alsoChosen.shift() ?? null);
    else this.alsoChosen = this.alsoChosen.filter((id) => id !== panelId);
  }

  /** Middle of the chosen pieces, weighted by area so that rotating and scaling leave it in place. */
  private chosenMiddle(): Vec2 {
    let total = 0;
    const sum = { x: 0, y: 0 };
    for (const panel of this.chosenPanels()) {
      const outline = this.flattenPanel(panel);
      const area = Math.abs(polygonArea(outline)) || 1e-6;
      const middle = polygonCentroid(outline);
      total += area;
      sum.x += middle.x * area;
      sum.y += middle.y * area;
    }
    return total > 0 ? { x: sum.x / total, y: sum.y / total } : sum;
  }

  /** Put (0, 0) of a piece, and of its linked piece, in its middle. Nothing moves on the table or the body. */
  private centerPiece(panel: PatternPanel): void {
    const world = this.panelCentroidWorld(panel);
    const center = { x: world.x - panel.canvasOffset.x, y: world.y - panel.canvasOffset.y };
    recenterPanel(panel, center);
    const twin = findTwin(this.panels, panel);
    if (!twin) return;
    const [twinCenter] = turnPoints([{ x: -center.x, y: center.y }], panel.mirrorTurn ?? 0);
    recenterPanel(twin, twinCenter!);
  }

  private startTransform(): TransformStart {
    const pivot = this.chosenMiddle();
    const chosen = this.chosenPanels();
    chosen.forEach((panel) => this.centerPiece(panel));
    return {
      pivot,
      pieces: chosen.map((panel) => ({
        panelId: panel.id,
        points: panel.points,
        lines: panel.lines,
        buttons: panel.buttons,
        twinButtons: findTwin(this.panels, panel)?.buttons,
        offset: panel.canvasOffset,
        bodyTurn: panel.placement.turn ?? 0,
        mirrorTurn: panel.mirrorTurn ?? 0,
        grain: grainOf(panel),
      })),
    };
  }

  private applyTransform({ pivot, pieces }: TransformStart, angle: number, scale: number): void {
    for (const start of pieces) {
      const panel = this.findPanel(start.panelId);
      if (!panel) continue;
      const [offset] = turnPoints([{ x: start.offset.x - pivot.x, y: start.offset.y - pivot.y }], angle, scale);
      panel.points = turnPoints(start.points, angle, scale);
      setLines(panel, mapLines(start.lines, (points) => turnPoints(points, angle, scale)));
      setButtons(panel, mapButtons(start.buttons, (points) => turnPoints(points, angle, scale)));
      panel.canvasOffset = { x: pivot.x + offset!.x, y: pivot.y + offset!.y };
      setGrain(panel, start.grain + angle);
      if (panel.placement.moved) panel.placement.turn = start.bodyTurn + angle;
      // It no longer lies where it was in the piece it was cut from.
      if (scale !== 1 || !panel.placement.moved) delete panel.placement.wrap;

      const twin = findTwin(this.panels, panel);
      if (!twin) continue;
      // Linked pieces share their size but not their angle, so remember how far they are turned apart.
      const both = pieces.some((piece) => piece.panelId === twin.id);
      panel.mirrorTurn = start.mirrorTurn + (both ? 2 * angle : angle);
      twin.mirrorTurn = panel.mirrorTurn;
      if (both) continue;
      if (scale !== 1) delete twin.placement.wrap;
      syncTwin(panel, twin);
      setButtons(twin, mapButtons(start.twinButtons, (points) => turnPoints(points, 0, scale)));
    }
  }

  private transformSelection(angle: number, scale: number): void {
    if (this.chosenPanels().length === 0) return;
    this.applyTransform(this.startTransform(), angle, scale);
    this.finishTransform(scale);
  }

  /** Pieces placed by hand in 3D do not notice a rotation, so the garment is then left as it is. */
  private finishTransform(scale: number): void {
    this.emitChange(scale !== 1 || this.chosenPanels().some((panel) => !panel.placement.moved));
    this.requestRender();
  }

  /* Sewing marks */

  /** Marks to show; hidden ones stay on the piece but cannot be edited. */
  public showMarks(kinds: ReadonlySet<MarkKind>): void {
    this.shownMarks = kinds;
    this.requestRender();
  }

  /** The picked mark if it still exists and is shown, with its fraction along the edge. */
  private pickedMark(): { panel: PatternPanel; mark: MarkRef; at: number } | null {
    const mark = this.selectedMark;
    const panel = this.tool === 'select' && !this.multiPiece ? this.getSelectedPanel() : undefined;
    if (!mark || !panel || !this.shownMarks.has(MARKS_OF[mark.kind])) return null;
    const marks = panel.points[mark.edge]?.edge;
    const found = marks?.[MARKS_OF[mark.kind]]?.[mark.index];
    const at = typeof found === 'object' ? found.at : found;
    return at === undefined ? null : { panel, mark, at };
  }

  /** Replace the marks of an edge. With symmetry on, the half that holds `at` is copied to the other side. */
  private setMarks(panel: PatternPanel, edge: number, marks: EdgeMarks, at: number): void {
    const point = panel.points[edge]!;
    point.edge = marks;
    if (this.symmetryMode) {
      const other = this.findMirrorEdgeIndex(panel, edge);
      if (other !== null) panel.points[other]!.edge = mirrorMarks(marks);
      else if (this.isOwnMirror(panel, edge)) point.edge = balanceMarks(marks, at);
    }
    this.syncSelectedTwin();
  }

  /** An edge that crosses the symmetry line at its middle, such as a hem. */
  private isOwnMirror(panel: PatternPanel, edge: number): boolean {
    const a = panel.points[edge]!;
    const b = panel.points[modIndex(edge + 1, panel.points.length)]!;
    return Math.abs((a.x + b.x) / 2 - this.panelSymmetryAxisX(panel)) < 0.15 && Math.abs(a.y - b.y) < 0.35;
  }

  /** Change the picked mark. */
  private moveMark(change: { at?: number } & Partial<Omit<Dart, 'at'>> & Partial<Omit<Pleat, 'at'>>): void {
    const picked = this.pickedMark();
    if (!picked) return;
    const { panel, mark } = picked;
    let at = change.at ?? picked.at;
    if (this.symmetryMode && this.isOwnMirror(panel, mark.edge) && Math.abs(picked.at - 0.5) > 1e-3) {
      // Its mirror image is on the other half, so it stays on its own.
      at = picked.at < 0.5 ? Math.min(at, 0.499) : Math.max(at, 0.501);
    }
    const marks = { ...panel.points[mark.edge]!.edge };
    if (mark.kind === 'notch') marks.notches = marks.notches!.map((n, i) => (i === mark.index ? at : n));
    else if (mark.kind === 'dart') marks.darts = marks.darts!.map((d, i) => (i === mark.index ? { ...d, ...change, at } : d));
    else {
      const pleat = { ...marks.pleats![mark.index]!, ...change, at };
      at = pleatMiddle(pleat, edgePath(panel.points, mark.edge).length) ?? at;
      marks.pleats = marks.pleats!.map((p, i) => (i === mark.index ? { ...pleat, at } : p));
    }
    this.setMarks(panel, mark.edge, marks, at);
    this.pickMarkAt(panel, mark, at);
  }

  private pickMarkAt(panel: PatternPanel, { kind, edge }: Omit<MarkRef, 'index'>, at: number): void {
    const marks = panel.points[edge]!.edge;
    const positions = (marks?.[MARKS_OF[kind]] ?? []).map((mark) => (typeof mark === 'object' ? mark.at : mark));
    this.selectedMark = { kind, edge, index: positions.indexOf(at) };
    this.selectedPointIndex = null;
    this.selectedEdge = null;
  }

  /** Add a notch, dart or pleat where the selected edge was tapped. */
  public addMark(kind: MarkRef['kind']): void {
    const panel = this.getSelectedPanel();
    const picked = this.pickedEdge();
    if (!panel || !picked) return;
    const edge = picked.edgeIndex;
    const path = edgePath(panel.points, edge);
    let at = fractionAt(path, picked.t);
    const marks = { ...panel.points[edge]!.edge };
    if (kind === 'notch') marks.notches = [...(marks.notches ?? []), at];
    else if (kind === 'pleat') {
      const pleat = { at, depth: NEW_PLEAT, count: 1, gap: NEW_PLEAT };
      at = pleatMiddle(pleat, path.length) ?? at;
      marks.pleats = [...(marks.pleats ?? []), { ...pleat, at }];
    }
    else {
      const { inward } = pointOn(path, at);
      const tip = { x: inward.x * NEW_DART.length, y: inward.y * NEW_DART.length };
      marks.darts = [...(marks.darts ?? []), { at, width: Math.min(NEW_DART.width, path.length / 4), tip }];
    }
    this.setMarks(panel, edge, marks, at);
    this.pickMarkAt(panel, { kind, edge }, at);
    this.emitChange(kind !== 'notch');
    this.requestRender();
  }

  /** Sew a new tie on where the edge was chosen, and select it. */
  public addTie(): void {
    const panel = this.getSelectedPanel();
    const picked = this.pickedEdge();
    const added = panel && picked && addTie({ panels: this.panels, seams: this.seams }, panel, picked.edgeIndex, picked.t, makeId);
    if (!added) return;
    this.panels = added.panels;
    this.seams = added.seams;
    this.selectedPanelId = added.tie.id;
    this.selectedEdge = null;
    this.emitChange(true);
    this.callbacks.onSelectPanel(added.tie.id);
    this.fitToView();
  }

  public deleteSelectedMark(): boolean {
    const picked = this.pickedMark();
    if (!picked) return false;
    const { panel, mark, at } = picked;
    const marks = { ...panel.points[mark.edge]!.edge };
    if (mark.kind === 'notch') marks.notches = marks.notches!.filter((_, i) => i !== mark.index);
    else if (mark.kind === 'dart') marks.darts = marks.darts!.filter((_, i) => i !== mark.index);
    else marks.pleats = marks.pleats!.filter((_, i) => i !== mark.index);
    this.setMarks(panel, mark.edge, marks, at);
    this.selectedMark = null;
    this.emitChange(mark.kind !== 'notch');
    this.requestRender();
    return true;
  }

  /** Distance of the picked mark from the nearer end of its edge. */
  public editMarkPosition(): void {
    const picked = this.pickedMark();
    if (!picked) return;
    const { panel, mark, at } = picked;
    const path = edgePath(panel.points, mark.edge);
    const distance = Math.min(at, 1 - at) * path.length;
    this.openNumberInput(
      this.screenOfPoint(panel, pointOn(path, at).point),
      distance.toFixed(1),
      'Distance in cm along the edge, from the highlighted end',
      (value) => {
        if (value < 0 || value > path.length) return;
        this.moveMark({ at: at <= 0.5 ? value / path.length : 1 - value / path.length });
        this.emitChange(mark.kind !== 'notch');
        this.requestRender();
      },
    );
  }

  public editDartWidth(): void {
    this.editDart('Fabric taken in, in cm along the edge', ({ width }) => width, (width) => ({ width }));
  }

  public editDartLength(): void {
    this.editDart(
      'Length of the dart in cm, from the edge to the tip',
      ({ tip }) => Math.hypot(tip.x, tip.y),
      (length, { tip }) => {
        const scale = length / Math.hypot(tip.x, tip.y);
        return { tip: { x: tip.x * scale, y: tip.y * scale } };
      },
    );
  }

  private editDart(
    label: string,
    read: (dart: { width: number; tip: Vec2 }) => number,
    change: (value: number, dart: { width: number; tip: Vec2 }) => { width?: number; tip?: Vec2 },
  ): void {
    const picked = this.pickedMark();
    const dart = picked && picked.panel.points[picked.mark.edge]!.edge?.darts?.[picked.mark.index];
    if (!picked || !dart) return;
    const middle = pointOn(edgePath(picked.panel.points, picked.mark.edge), picked.at).point;
    this.openNumberInput(this.screenOfPoint(picked.panel, middle), read(dart).toFixed(1), label, (value) => {
      if (value < 0.1 || value > 200) return;
      this.moveMark(change(value, dart));
      this.emitChange(true);
      this.requestRender();
    });
  }

  public editPleats(field: 'depth' | 'bottom' | 'count' | 'gap'): void {
    const picked = this.pickedMark();
    const pleat = picked?.mark.kind === 'pleat' && picked.panel.points[picked.mark.edge]!.edge!.pleats![picked.mark.index];
    if (!picked || !pleat) return;
    const label = {
      depth: `Depth in cm, from fold to fold, at least ${MIN_PLEAT_DEPTH}. A pleat takes ${pleat.kind ? 'four times' : 'twice'} as much fabric`,
      bottom: `Depth in cm at the other end of the pleats, at least ${MIN_PLEAT_DEPTH}`,
      count: 'Number of pleats',
      gap: `Distance between the folds in cm, once folded. At least ${leastGap(pleat)}`,
    }[field];
    const middle = pointOn(edgePath(picked.panel.points, picked.mark.edge), picked.at).point;
    this.openNumberInput(this.screenOfPoint(picked.panel, middle), field === 'count' ? `${pleat.count}` : (pleat[field] ?? pleat.depth).toFixed(1), label, (value) => {
      if (field === 'count' ? value < 1 || value > MAX_PLEATS : value < MIN_PLEAT_DEPTH || value > 100) return;
      const next = { ...pleat, [field]: field === 'count' ? Math.round(value) : value };
      this.moveMark({ [field]: next[field], gap: Math.max(next.gap, leastGap(next)) });
      this.emitChange(true);
      this.requestRender();
    });
  }

  /** Fold the picked pleats towards the other end of their edge, or press them along their whole length. */
  public switchPleats(field: 'flip' | 'pressed'): void {
    const picked = this.pickedMark();
    if (picked?.mark.kind !== 'pleat') return;
    const pleat = picked.panel.points[picked.mark.edge]!.edge!.pleats![picked.mark.index]!;
    this.moveMark({ [field]: pleat[field] ? undefined : true });
    this.emitChange(true);
    this.requestRender();
  }

  /** Make the picked pleats of another kind. */
  public setPleatKind(kind: 'knife' | NonNullable<Pleat['kind']>): void {
    const picked = this.pickedMark();
    if (picked?.mark.kind !== 'pleat') return;
    const pleat = { ...picked.panel.points[picked.mark.edge]!.edge!.pleats![picked.mark.index]!, kind: kind === 'knife' ? undefined : kind };
    this.moveMark({ kind: pleat.kind, gap: Math.max(pleat.gap, leastGap(pleat)) });
    this.emitChange(true);
    this.requestRender();
  }

  /** Put stay tape on the selected edge, or take it off. */
  public toggleTape(): void {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge()?.edgeIndex;
    if (!panel || edge === undefined) return;
    const { taped, ...marks } = panel.points[edge]!.edge ?? {};
    this.setMarks(panel, edge, taped ? marks : { ...marks, taped: true }, 0.5);
    this.emitChange(true);
    this.requestRender();
  }

  /** Seam allowance of the selected edge, or of every edge of the chosen pieces. */
  public editAllowance(): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    const edge = this.pickedEdge()?.edgeIndex;
    const center =
      edge === undefined ? this.chosenMiddle() : cubicPoint(this.segment(panel, edge), 0.5);
    this.openNumberInput(
      this.screenOf(center),
      allowanceOf(panel.points[edge ?? 0]!).toFixed(1),
      `Seam allowance in cm for ${edge === undefined ? 'every edge' : 'this edge'}, 0 for none`,
      (allowance) => {
        if (allowance < 0 || allowance > MAX_ALLOWANCE) return;
        if (edge !== undefined) this.setMarks(panel, edge, { ...panel.points[edge]!.edge, allowance }, 0.5);
        else {
          for (const chosen of this.chosenPanels()) {
            for (const point of chosen.points) point.edge = { ...point.edge, allowance };
            const twin = findTwin(this.panels, chosen);
            if (twin) syncTwin(chosen, twin);
          }
        }
        this.emitChange(false);
        this.requestRender();
      },
    );
  }

  /** What `edge` is sewn to: the rows of edges on its own side and on the other, and whether they run in opposite directions. */
  private sewnTo(panel: PatternPanel, edge: number): { own: number[]; panel: PatternPanel; edges: number[]; reversed: boolean } | null {
    for (const { panelA, edgeA, countA, panelB, edgeB, countB, reversed } of this.seams) {
      const [a, b] = [this.findPanel(panelA), this.findPanel(panelB)];
      if (!a || !b) continue;
      const [runA, runB] = [edgeRun(a, edgeA, countA), edgeRun(b, edgeB, countB)];
      if (a === panel && runA.includes(edge)) return { own: runA, panel: b, edges: runB, reversed };
      if (b === panel && runB.includes(edge)) return { own: runB, panel: a, edges: runA, reversed };
    }
    return null;
  }

  /** Give what is sewn to the selected edge the same notches, so that they meet when the seam is sewn. */
  public matchNotches(): void {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge()?.edgeIndex;
    const other = panel && edge !== undefined && this.sewnTo(panel, edge);
    if (!other) return;
    const takenOf = (p: PatternPanel, e: number) => takenOn(edgePath(p.points, e), p.points[e]!.edge);
    const turned = (share: number) => (other.reversed ? 1 - share : share);
    const corners = runCorners(panel, other.own);
    const [from, to] = [corners[other.own.indexOf(edge)]!, corners[other.own.indexOf(edge) + 1]!];
    const there = runCorners(other.panel, other.edges);
    const kept = other.edges.map((e, i) => {
      const taken = takenOf(other.panel, e);
      return (other.panel.points[e]!.edge?.notches ?? []).filter((at) => {
        const share = turned(there[i]! + (there[i + 1]! - there[i]!) * toSewn(taken, at));
        return share < from - 1e-6 || share > to + 1e-6; // opposite another edge than the selected one
      });
    });
    for (const at of panel.points[edge]!.edge?.notches ?? []) {
      const place = placeOnRun(other.panel, other.edges, turned(from + (to - from) * toSewn(takenOf(panel, edge), at)));
      kept[other.edges.indexOf(place.edge)]!.push(place.at);
    }
    other.edges.forEach((e, i) => {
      const point = other.panel.points[e]!;
      if (point.edge?.notches?.length || kept[i]!.length) point.edge = { ...point.edge, notches: kept[i]! };
    });
    const twin = findTwin(this.panels, other.panel);
    if (twin) syncTwin(other.panel, twin);
    this.emitChange(false);
    this.requestRender();
  }

  public editGrain(): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    const degrees = 90 - (grainOf(panel) * 180) / Math.PI;
    this.openNumberInput(
      this.screenOf(this.chosenMiddle()),
      (degrees > 180 ? degrees - 360 : degrees).toFixed(1),
      'Direction of the grainline in degrees clockwise from upright',
      (value) => this.changeGrain(panel, ((90 - value) * Math.PI) / 180),
    );
  }

  /** Lay the grainline along the selected edge, turning it as little as possible. */
  public grainAlongEdge(): void {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge();
    if (!panel || !edge) return;
    const { p0, p3 } = this.segment(panel, edge.edgeIndex);
    const angle = Math.atan2(p3.y - p0.y, p3.x - p0.x);
    this.changeGrain(panel, Math.cos(angle - grainOf(panel)) < 0 ? angle + Math.PI : angle);
  }

  private changeGrain(panel: PatternPanel, angle: number): void {
    setGrain(panel, angle);
    this.emitChange(true); // the print follows the grain
    this.requestRender();
  }

  private hitMark(position: ScreenPoint): { handle: MarkHandle; at: Vec2 } | null {
    const panel = this.multiPiece ? undefined : this.getSelectedPanel();
    if (!panel) return null;
    let best: { handle: MarkHandle; at: Vec2 } | null = null;
    let bestDistance = this.reach(VERTEX_HIT_RADIUS);
    for (const hit of markHandles(panel, this.shownMarks)) {
      const screen = this.screenOfPoint(panel, hit.at);
      const d = Math.hypot(position.x - screen.x, position.y - screen.y);
      if (d > bestDistance) continue;
      bestDistance = d;
      best = hit;
    }
    return best;
  }

  private dragMark({ handle, grab }: MarkDrag, position: ScreenPoint, stepped: boolean): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    const world = this.screenToWorld(position.x, position.y);
    const target = { x: world.x - panel.canvasOffset.x + grab.x, y: world.y - panel.canvasOffset.y + grab.y };
    if (handle.part === 'grain') {
      const [bottom, top] = grainLine(panel);
      const side = handle.index === 0 ? -1 : 1;
      const angle = Math.atan2(side * (target.y - (bottom.y + top.y) / 2), side * (target.x - (bottom.x + top.x) / 2));
      const step = (ROTATE_STEP * Math.PI) / 180;
      setGrain(panel, stepped ? Math.round(angle / step) * step : angle);
      this.syncSelectedTwin();
      return;
    }
    const path = edgePath(panel.points, handle.edge);
    const round = (cm: number) => Math.round(cm / MARK_STEP) * MARK_STEP;
    if (handle.part === 'mark') {
      const at = nearestFraction(path, target);
      const distance = Math.min(at, 1 - at) * path.length;
      const snapped = Math.min(round(distance) / path.length, 0.5);
      this.moveMark({ at: !stepped ? at : at <= 0.5 ? snapped : 1 - snapped });
      return;
    }
    const picked = this.pickedMark();
    const dart = picked && panel.points[picked.mark.edge]!.edge?.darts?.[picked.mark.index];
    if (!picked || !dart) return;
    const { middle } = dartShape(path, dart, picked.mark.index);
    let tip = { x: target.x - middle.x, y: target.y - middle.y };
    if (stepped) {
      // Square to the edge, so both sides of the dart are equally long.
      const { inward } = pointOn(path, picked.at);
      const length = Math.max(round(tip.x * inward.x + tip.y * inward.y), MARK_STEP);
      tip = { x: inward.x * length, y: inward.y * length };
    }
    if (Math.hypot(tip.x, tip.y) >= 0.1) this.moveMark({ tip });
  }

  private markContext(): EditorContext['mark'] {
    const picked = this.pickedMark();
    if (!picked) return null;
    const { panel, mark, at } = picked;
    const path = edgePath(panel.points, mark.edge);
    const dart = panel.points[mark.edge]!.edge?.darts?.[mark.index];
    const shape = mark.kind === 'dart' && dart ? dartShape(path, dart, mark.index) : null;
    return {
      kind: mark.kind,
      distance: (Math.min(at, 1 - at) * path.length).toFixed(1),
      width: shape ? ((shape.to - shape.from) * path.length).toFixed(1) : '',
      legs: shape
        ? [distance(shape.start, shape.tip).toFixed(1), distance(shape.end, shape.tip).toFixed(1)]
        : ['', ''],
    };
  }

  private pleatContext(): EditorContext['pleats'] {
    const picked = this.pickedMark();
    if (picked?.mark.kind !== 'pleat') return null;
    const { panel, mark } = picked;
    const { edge } = panel.points[mark.edge]!;
    const { kind = 'knife', depth, bottom = depth, gap, count } = edge!.pleats![mark.index]!;
    const path = edgePath(panel.points, mark.edge);
    const folds = pleatFolds(path, edge).filter((fold) => fold.index === mark.index);
    const across = folds[0] && lineAcross(panel, mark.edge, folds[0].centre);
    const least = Math.min(...folds.map((fold) => fold.bottom));
    return {
      kind,
      depth: depth.toFixed(1),
      bottom: across && panel.points[across.edge]!.edge?.pleats?.length ? null : bottom.toFixed(1),
      least: least < bottom - 0.05 ? least.toFixed(1) : null,
      gap: gap.toFixed(1),
      count,
      fits: folds.length / (kind === 'knife' ? 1 : 2),
      sewn: sewnLength(panel.points, mark.edge).toFixed(1),
      pressed: !!edge!.pleats![mark.index]!.pressed,
    };
  }

  public setSymmetry(enabled: boolean): void {
    this.symmetryMode = enabled;
    if (enabled) this.mirrorPairMode = false;
    this.requestRender();
  }

  /** Symmetry draws one symmetric piece, a mirrored pair draws two pieces, so only one can be on. */
  public setMirrorPair(enabled: boolean): void {
    this.mirrorPairMode = enabled;
    if (enabled) this.symmetryMode = false;
    this.requestRender();
  }

  public isMirrorPairEnabled(): boolean {
    return this.mirrorPairMode;
  }

  public setSnapping(enabled: boolean): void {
    this.snapping = enabled;
    this.requestRender();
  }

  public isSnappingEnabled(): boolean {
    return this.snapping;
  }

  /** Add an unsewn mirrored piece whose shape stays linked to the selected one. */
  public addLinkedMirror(): void {
    const panel = this.getSelectedPanel();
    if (!panel || panel.points.length < 3 || findTwin(this.panels, panel)) return;
    this.createTwin(panel);
    this.emitChange(true);
    this.fitToView();
  }

  public breakMirrorLink(): void {
    const panel = this.getSelectedPanel();
    const twin = findTwin(this.panels, panel);
    if (!panel || !twin) return;
    delete panel.mirrorId;
    delete twin.mirrorId;
    this.emitChange(false);
    this.requestRender();
  }

  private createTwin(panel: PatternPanel): void {
    delete panel.mirrorTurn;
    const twin = clonePanel(panel);
    twin.id = makeId('panel');
    twin.name = `${panel.name} (Mirrored)`;
    twin.mirrorId = panel.id;
    delete twin.buttons;
    panel.mirrorId = twin.id;
    syncTwin(panel, twin);
    placeTwin(panel, twin);
    const axisX = this.pairAxisX(this.boundsOf(this.flattenPanel(panel)));
    twin.canvasOffset.x = roundCm(2 * axisX - panel.canvasOffset.x);
    this.panels.push(twin);
  }

  private boundsOf(points: Vec2[]): Bounds {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  }

  /** Mirror line that puts the twin right beside its piece, or right of all pieces if that spot is taken. */
  private pairAxisX(box: Bounds): number {
    const width = box.maxX - box.minX;
    const others = this.shownPanels
      .map((p) => this.boundsOf(this.flattenPanel(p)))
      .filter((o) => o.maxY > box.minY && o.minY < box.maxY);
    let left = box.maxX + PAIR_GAP;
    if (others.some((o) => o.maxX > left && o.minX < left + width)) {
      left = Math.max(...others.map((o) => o.maxX)) + PAIR_GAP;
    }
    return (box.maxX + left) / 2;
  }

  public isSymmetryEnabled(): boolean {
    return this.symmetryMode;
  }

  public focus(): void {
    this.canvas.focus({ preventScroll: true });
  }

  public finishDraft(): void {
    if (!this.canFinishDraft()) return;
    if (this.tool === 'line') this.finishInnerLine(false);
    else this.closeDraftAsPanel();
  }

  /** Drop the outline or edges being picked, or the selection if there are none. */
  public cancel(): void {
    if (this.tool === 'sheet') {
      this.sheetLine = [];
      this.stopPicking();
    } else if (this.curve) {
      this.curve = null;
    } else if (this.draftPoints.length > 0) {
      this.draftPoints = [];
    } else if (this.buttonStart) {
      this.buttonStart = null;
    } else if (this.pendingSeam || this.pendingSeamB) {
      this.pendingSeam = null;
      this.pendingSeamB = null;
    } else {
      this.setMultiPiece(false);
      this.selectPanel(null);
    }
    this.hoverEdge = null;
    this.requestRender();
  }

  /** Resize the sheet so the reference line on it becomes `lengthCm` long. Returns false if it cannot. */
  public setSheetLineLength(lengthCm: number): boolean {
    const [a, b] = this.sheetLine;
    const sheet = this.sheet && a && b && scaleSheetToLine(this.sheet, a, b, lengthCm);
    if (!sheet) return false;
    this.callbacks.onResizeSheet(sheet);
    return true;
  }

  public async startPicking(): Promise<void> {
    const sheet = this.sheet;
    try {
      const outlines = await this.sheetLayer.readOutlines();
      if (this.tool !== 'sheet' || this.sheet !== sheet || !sheet) return;
      const min = MIN_OUTLINE / (sheet.scale * CM_PER_POINT);
      const usable = outlines.filter((o) => o.maxX - o.minX >= min && o.maxY - o.minY >= min);
      if (usable.length === 0) {
        this.callbacks.onNoOutlines();
        return;
      }
      this.sheetLine = [];
      this.outlines = usable;
      this.requestRender();
    } catch (error) {
      this.callbacks.onSheetError(error);
    }
  }

  private stopPicking(): void {
    this.outlines = null;
    this.pickedOutlines.clear();
  }

  /** Make a piece from each picked outline, lying exactly on top of it. */
  public makePiecesFromOutlines(): void {
    const { sheet } = this;
    if (!sheet || this.pickedOutlines.size === 0) return;
    const factor = sheet.scale * CM_PER_POINT;
    const toCm = (p: Vec2): Vec2 => ({ x: sheet.x + p.x * factor, y: sheet.y - p.y * factor });
    const round = (v: number) => Math.round(v * 1000) / 1000;
    const made: string[] = [];
    for (const outline of this.pickedOutlines) {
      const points = outlinePoints(outline, toCm).map((source) => {
        const point: PatternPoint = { x: round(source.x), y: round(source.y) };
        if (source.inHandle) point.inHandle = { x: round(source.inHandle.x), y: round(source.inHandle.y) };
        if (source.outHandle) point.outHandle = { x: round(source.outHandle.x), y: round(source.outHandle.y) };
        if (source.handleType) point.handleType = source.handleType;
        return point;
      });
      made.push(this.addPanel(points).id);
    }
    this.stopPicking();
    this.emitChange(true);
    this.callbacks.onSelectPanel(made.length === 1 ? made[0]! : null);
    this.callbacks.onToolDone();
    this.requestRender();
  }

  public setMultiEdge(enabled: boolean): void {
    this.multiEdge = enabled;
    this.requestRender();
  }

  public sewPickedEdges(): void {
    if (!this.pendingSeam || !this.pendingSeamB) return;
    this.commitPendingSeams(
      this.pendingSeam.panelId,
      this.pendingSeam.edges,
      this.pendingSeamB.panelId,
      this.pendingSeamB.edges,
    );
  }

  public removePickedSeams(): void {
    const removed = this.pickedSeams();
    if (removed.length === 0) return;
    this.seams = this.seams.filter((seam) => !removed.includes(seam));
    this.placePatches(this.sewnToAny(removed.filter((s) => s.panelA === s.panelB).map((s) => s.panelA)));
    this.pendingSeam = null;
    this.emitChange(true);
    this.requestRender();
  }

  public deleteSelectedPoint(): boolean {
    const panel = this.getSelectedPanel();
    if (!panel || this.selectedPointIndex === null) return false;
    if (!this.deletePointWithSymmetry(panel, this.selectedPointIndex)) return false;
    this.selectedPointIndex = null;
    this.emitChange(true);
    this.requestRender();
    return true;
  }

  /** Curve or straighten the selected point or edge. */
  public toggleSelectedCurve(): void {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge();
    if (!panel) return;
    if (this.selectedPointIndex !== null) this.toggleCorner(panel, this.selectedPointIndex);
    else if (edge) this.curveEdge(panel, edge.edgeIndex);
  }

  public setSelectedPointType(type: PointType): void {
    const panel = this.getSelectedPanel();
    if (panel && this.selectedPointIndex !== null) this.changePointType(panel, this.selectedPointIndex, type);
  }

  public addPointToSelectedEdge(): void {
    const edge = this.pickedEdge();
    if (!edge) return;
    this.setPointEditing(true); // the new point would be out of sight
    this.addPointAt(edge);
  }

  public editSelectedEdgeLength(): void {
    const label = this.selectedEdgeLabel();
    if (label) this.openEdgeLengthEditor(label);
  }

  /** Length label of the selected edge, or its middle if the label has no room. */
  private selectedEdgeLabel(): EdgeLabelHit | null {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge();
    if (!panel || !edge) return null;
    const label = this.edgeLabelHits.find((hit) => hit.edgeIndex === edge.edgeIndex);
    const mid = this.screenOf(cubicPoint(this.segment(panel, edge.edgeIndex), 0.5));
    return (
      label ?? {
        panelId: panel.id,
        edgeIndex: edge.edgeIndex,
        x: mid.x,
        y: mid.y,
        w: 0,
        h: 0,
        length: this.edgeLength(panel, edge.edgeIndex),
      }
    );
  }

  private canFinishDraft(): boolean {
    return this.draftPoints.length >= (this.symmetryMode || this.tool === 'line' ? 2 : 3);
  }

  private pickedEdge(): EdgeHit | null {
    const edge = this.selectedEdge;
    const panel = this.tool === 'select' ? this.getSelectedPanel() : undefined;
    return edge && panel?.id === edge.panelId && allPoints(panel).length === edge.count ? edge : null;
  }

  private context(): EditorContext {
    const panel = this.getSelectedPanel();
    const place = panel && this.selectedPointIndex !== null ? placeOf(panel, this.selectedPointIndex) : null;
    const edge = this.pickedEdge();
    const marks = edge && panel?.points[edge.edgeIndex]?.edge;
    const sewnTo = panel && edge && this.sewnTo(panel, edge.edgeIndex);
    const rolledUp = panel && canRollUp(panel, this.seams) ? !panel.unrolled : null;
    return {
      tool: this.tool,
      group: this.multiPiece ? this.chosenPanels().length : null,
      draftPoints: this.draftPoints.length,
      canFinish: this.canFinishDraft(),
      piece: panel
        ? {
            id: panel.id,
            name: panel.name,
            linked: !!findTwin(this.panels, panel),
            zone: panel.placement.zone,
            rolledUp,
            curved: rolledUp || !(panel.placement.curvature > 0) ? null : !panel.placement.flat,
            fabric: {
              name: this.fabricsById.get(panel.fabricId)?.name ?? '',
              color: `rgb(${this.fabricRgb(panel).join(' ')})`,
            },
          }
        : null,
      editPoints: this.pointEditing,
      point:
        place
          ? {
              type: pointType(place.points[place.index]!),
              canDelete: this.canChangePoints(panel!, this.selectedPointIndex!) && place.points.length > minPoints(place),
              inner: !!place.line,
              end: !!place.line && !place.line.closed && (place.index === 0 || place.index === place.points.length - 1),
            }
          : null,
      edge:
        panel && edge
          ? {
              inner: edge.edgeIndex >= panel.points.length,
              curved: this.segment(panel, edge.edgeIndex).curved,
              length: this.edgeLength(panel, edge.edgeIndex).toFixed(1),
              level: this.isLevel(panel, edge.edgeIndex),
              canTie: !!tieSpot(panel, this.seams, edge.edgeIndex, edge.t),
              sewn: marks?.darts?.length || marks?.pleats?.length
                ? sewnLength(panel.points, edge.edgeIndex).toFixed(1)
                : null,
              taped: !!marks?.taped,
              canMatch: !!marks?.notches?.length && !!sewnTo && sewnTo.edges[0]! < sewnTo.panel.points.length,
            }
          : null,
      shape: this.shapeContext(),
      openLine: this.openLineContext(),
      mark: this.markContext(),
      pleats: this.pleatContext(),
      shownMarks: [...this.shownMarks],
      button: this.buttonContext(),
      buttonStart: this.buttonStart && (this.buttonStart.button?.kind ?? (this.tool === 'knot' ? 'knot' : 'button')),
      zip: this.zipContext(),
      seam: {
        picked: this.pendingSeam?.edges.length ?? 0,
        other: this.pendingSeamB?.edges.length ?? 0,
        sewn: this.pickedSeams().length > 0,
        lengths: [this.pendingSeam, this.pendingSeamB].map((side) => this.pickedLength(side).toFixed(1)) as [string, string],
        multi: this.multiEdge,
      },
      curve: this.curveContext(),
      sheet: this.sheetContext(),
    };
  }

  private sheetContext(): EditorContext['sheet'] {
    if (!this.sheet) return null;
    const { width, height } = sheetSize(this.sheet);
    return {
      size: `${width.toFixed(1)} × ${height.toFixed(1)} cm`,
      page: this.sheet.page,
      pageCount: this.sheet.pageCount,
      joined: this.sheet.joined?.tiles.length ?? 0,
      hidden: this.sheet.hidden ?? false,
      started: this.sheetLine.length > 0,
      line: this.finishedSheetLineLength(),
      hasLines: this.sheetLayer.hasLines,
      picked: this.outlines && this.pickedOutlines.size,
    };
  }

  private finishedSheetLineLength(): number | null {
    const [a, b] = this.sheetLine;
    return a && b && this.drag.kind !== 'line' ? distance(a, b) : null;
  }

  private isLevel(panel: PatternPanel, edgeIndex: number): boolean {
    const { p0, p3 } = this.segment(panel, edgeIndex);
    return Math.abs(levelTurn(p0, p3)) < 1e-4;
  }

  /** Take back the last step of the outline or curve being made. Returns false if there is none. */
  public undoDraftPoint(): boolean {
    if (this.curve) {
      if (this.curve.samples.length > 0) this.deleteSample();
      else this.cancel();
      return true;
    }
    if (this.draftPoints.length === 0) return false;
    this.draftPoints.pop();
    this.requestRender();
    return true;
  }

  public deleteSelectedPanel(): void {
    const selectedId = this.selectedPanelId;
    if (!selectedId) return;

    const index = this.panels.findIndex((panel) => panel.id === selectedId);
    if (index < 0) return;

    const twin = findTwin(this.panels, this.panels[index]);
    if (twin) delete twin.mirrorId;
    this.panels.splice(index, 1);
    this.seams = this.seams.filter(
      (seam) => seam.panelA !== selectedId && seam.panelB !== selectedId,
    );
    this.selectedPanelId = null;
    this.pendingSeam = null;
    this.hoverEdge = null;
    this.draftPoints = [];
    if (this.panels.length === 0) this.hasData = false;

    this.emitChange(true);
    this.callbacks.onSelectPanel(null);
    this.requestRender();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver?.disconnect();
    this.sheetLayer.destroy();
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('dblclick', this.handleDoubleClick);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('keydown', this.handleKeyDown);

    this.closeEdgeLengthEditor();
    this.canvas.remove();
    if (this.adjustedContainerPosition) {
      this.container.style.position = '';
    }
  }

  /* ------------------------------------------------------------------------ */
  /*  Rendering                                                               */
  /* ------------------------------------------------------------------------ */

  private requestRender(): void {
    if (this.destroyed || this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  }

  private handleResize = (): void => {
    if (this.destroyed) return;
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(
      1,
      Math.round(rect.width || this.container.clientWidth || this.cssWidth || 800),
    );
    const height = Math.max(
      1,
      Math.round(rect.height || this.container.clientHeight || this.cssHeight || 600),
    );
    const dpr = Math.max(1, window.devicePixelRatio || 1);

    if (width === this.cssWidth && height === this.cssHeight && dpr === this.dpr) {
      return;
    }

    const wasEmpty = this.cssWidth <= 0 || this.cssHeight <= 0;
    const shiftX = (width - this.cssWidth) / 2;
    const shiftY = (height - this.cssHeight) / 2;
    this.cssWidth = width;
    this.cssHeight = height;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));

    if (wasEmpty) {
      this.panX = width / 2;
      this.panY = height / 2;
    }

    if (this.panels.length > 0 && (wasEmpty || !this.userAdjustedView)) {
      this.fitToView();
    } else {
      if (!wasEmpty) {
        this.panX += shiftX;
        this.panY += shiftY;
      }
      this.requestRender();
    }
  };

  private render(): void {
    if (this.destroyed) return;
    const ctx = this.ctx;
    const width = this.cssWidth;
    const height = this.cssHeight;
    if (width <= 0 || height <= 0) return;
    this.edgeLabelHits = [];

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';

    ctx.fillStyle = themeValue('draft-bg');
    ctx.fillRect(0, 0, width, height);

    this.drawGrid(ctx, width, height);
    if (this.sheet && !this.sheet.hidden) {
      const scale = this.sheet.scale * CM_PER_POINT * this.scale;
      const { x, y } = this.screenOf(this.sheet);
      this.sheetLayer.draw(ctx, { x, y, scale, width, height, dpr: this.dpr });
    }

    for (const panel of this.shownPanels) {
      this.drawPanelBase(ctx, panel);
    }

    this.drawSeams(ctx);
    this.drawButtons(ctx);
    if (this.shownMarks.size > 0) {
      for (const panel of this.shownPanels) {
        drawMarks(ctx, panel, this.shownMarks, (p) => this.screenOfPoint(panel, p), this.isChosen(panel));
      }
    }
    this.drawPanelLabels(ctx);
    this.drawSelectedPanelOverlay(ctx);
    this.drawPendingAndHover(ctx);
    if (this.tool === 'draw' || this.tool === 'line') this.snap = this.pointerScreen && this.snapDraft(this.pointerScreen);
    else if (this.drag.kind === 'none') this.snap = null;
    this.drawDraft(ctx);
    this.drawCurve(ctx);
    this.drawOutlines(ctx);
    this.drawSheetLine(ctx);
    this.drawSnap(ctx);
    this.drawRulers(ctx, width, height);
    this.drawHud(ctx, width, height);
    this.callbacks.onContext(this.context());
  }

  private gridSteps(): { major: number; minor: number } {
    let major = 5;
    while (major * this.scale < 32) major *= 2;
    return { major, minor: major / 5 };
  }

  private snapLine(value: number): number {
    return Math.round(value) + 0.5;
  }

  private drawGrid(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const { major, minor } = this.gridSteps();
    const left = this.screenToWorldX(0);
    const right = this.screenToWorldX(width);
    const top = this.screenToWorldY(0);
    const bottom = this.screenToWorldY(height);

    if (minor * this.scale >= 7) {
      ctx.beginPath();
      ctx.strokeStyle = themeValue('draft-grid');
      ctx.lineWidth = 1;

      const firstX = Math.floor(left / minor);
      const lastX = Math.ceil(right / minor);
      for (let i = firstX; i <= lastX; i += 1) {
        const sx = this.snapLine(this.worldToScreenX(i * minor));
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, height);
      }

      const firstY = Math.floor(bottom / minor);
      const lastY = Math.ceil(top / minor);
      for (let i = firstY; i <= lastY; i += 1) {
        const sy = this.snapLine(this.worldToScreenY(i * minor));
        ctx.moveTo(0, sy);
        ctx.lineTo(width, sy);
      }
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.strokeStyle = themeValue('draft-grid-major');
    ctx.lineWidth = 1;

    const firstMajorX = Math.floor(left / major);
    const lastMajorX = Math.ceil(right / major);
    for (let i = firstMajorX; i <= lastMajorX; i += 1) {
      const sx = this.snapLine(this.worldToScreenX(i * major));
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }

    const firstMajorY = Math.floor(bottom / major);
    const lastMajorY = Math.ceil(top / major);
    for (let i = firstMajorY; i <= lastMajorY; i += 1) {
      const sy = this.snapLine(this.worldToScreenY(i * major));
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.stroke();

    // Origin axes.
    ctx.beginPath();
    ctx.strokeStyle = themeValue('draft-origin');
    ctx.lineWidth = 1;
    if (left <= 0 && right >= 0) {
      const sx = this.snapLine(this.worldToScreenX(0));
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    if (bottom <= 0 && top >= 0) {
      const sy = this.snapLine(this.worldToScreenY(0));
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.stroke();
  }

  private drawRulers(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): void {
    const { major, minor } = this.gridSteps();
    const left = this.screenToWorldX(0);
    const right = this.screenToWorldX(width);
    const top = this.screenToWorldY(0);
    const bottom = this.screenToWorldY(height);

    ctx.save();
    ctx.fillStyle = themeValue('draft-ruler-bg');
    ctx.fillRect(0, 0, width, RULER_TOP);
    ctx.fillRect(0, 0, RULER_LEFT, height);
    ctx.fillStyle = themeValue('draft-ruler-bg');
    ctx.fillRect(0, 0, RULER_LEFT, RULER_TOP);

    ctx.strokeStyle = themeValue('draft-ruler-line');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, this.snapLine(RULER_TOP));
    ctx.lineTo(width, this.snapLine(RULER_TOP));
    ctx.moveTo(this.snapLine(RULER_LEFT), 0);
    ctx.lineTo(this.snapLine(RULER_LEFT), height);
    ctx.stroke();

    ctx.font = this.uiFont(11, 500);
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.fillStyle = themeValue('draft-ruler-text');

    const firstMinorX = Math.floor(left / minor);
    const lastMinorX = Math.ceil(right / minor);
    ctx.strokeStyle = themeValue('draft-ruler-line');
    ctx.beginPath();
    for (let i = firstMinorX; i <= lastMinorX; i += 1) {
      const sx = this.snapLine(this.worldToScreenX(i * minor));
      if (sx < RULER_LEFT + 1 || sx > width) continue;
      ctx.moveTo(sx, RULER_TOP - 3);
      ctx.lineTo(sx, RULER_TOP);
    }
    ctx.stroke();

    const firstMajorX = Math.floor(left / major);
    const lastMajorX = Math.ceil(right / major);
    ctx.strokeStyle = themeValue('draft-ruler-line');
    ctx.beginPath();
    for (let i = firstMajorX; i <= lastMajorX; i += 1) {
      const value = i * major;
      const rawX = this.worldToScreenX(value);
      const sx = this.snapLine(rawX);
      if (sx < RULER_LEFT + 1 || rawX > width) continue;
      ctx.moveTo(sx, RULER_TOP - 8);
      ctx.lineTo(sx, RULER_TOP);
    }
    ctx.stroke();

    for (let i = firstMajorX; i <= lastMajorX; i += 1) {
      const value = i * major;
      const rawX = this.worldToScreenX(value);
      if (rawX < RULER_LEFT + 13 || rawX > width - 2) continue;
      ctx.fillText(this.formatRulerLabel(value, major), rawX, 3);
    }

    // Left ruler ticks and labels.
    const firstMinorY = Math.floor(bottom / minor);
    const lastMinorY = Math.ceil(top / minor);
    ctx.strokeStyle = themeValue('draft-ruler-line');
    ctx.beginPath();
    for (let i = firstMinorY; i <= lastMinorY; i += 1) {
      const sy = this.snapLine(this.worldToScreenY(i * minor));
      if (sy < RULER_TOP + 1 || sy > height) continue;
      ctx.moveTo(RULER_LEFT - 3, sy);
      ctx.lineTo(RULER_LEFT, sy);
    }
    ctx.stroke();

    const firstMajorY = Math.floor(bottom / major);
    const lastMajorY = Math.ceil(top / major);
    ctx.strokeStyle = themeValue('draft-ruler-line');
    ctx.beginPath();
    for (let i = firstMajorY; i <= lastMajorY; i += 1) {
      const value = i * major;
      const sy = this.snapLine(this.worldToScreenY(value));
      if (sy < RULER_TOP + 1 || sy > height) continue;
      ctx.moveTo(RULER_LEFT - 8, sy);
      ctx.lineTo(RULER_LEFT, sy);
    }
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = themeValue('draft-ruler-text');
    for (let i = firstMajorY; i <= lastMajorY; i += 1) {
      const value = i * major;
      const rawY = this.worldToScreenY(value);
      if (rawY < RULER_TOP + 11 || rawY > height - 4) continue;
      ctx.fillText(this.formatRulerLabel(value, major), RULER_LEFT - 11, rawY);
    }

    ctx.font = this.uiFont(11, 600);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = themeValue('draft-ruler-text');
    ctx.fillText('cm', RULER_LEFT / 2, RULER_TOP / 2 + 0.5);
    ctx.restore();
  }

  private drawHud(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): void {
    ctx.save();
    if (width > RULER_LEFT + 240 && height > 80) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      if (this.pointerScreen) {
        const world = this.snap ?? this.screenToWorld(this.pointerScreen.x, this.pointerScreen.y);
        ctx.font = this.uiFont(12, 500);
        ctx.fillStyle = themeValue('draft-ruler-text');
        ctx.fillText(
          `x ${world.x.toFixed(1)}   y ${world.y.toFixed(1)} cm`,
          width - 14,
          height - 14,
        );
      }
    }
    ctx.restore();
  }

  private drawPanelBase(ctx: CanvasRenderingContext2D, panel: PatternPanel): void {
    if (panel.points.length < 2) return;
    const selected = this.isChosen(panel);
    const rgb = this.fabricRgb(panel);

    if (!this.buildPanelPath(ctx, panel)) return;

    ctx.fillStyle = rgba(rgb, selected ? 0.27 : 0.16);
    const open = this.openHoles(panel);
    if ([...open.keys()].some((line) => line.cut === 'hole')) {
      ctx.save();
      const outline = this.flattenPanel(panel).map((p) => this.screenOf(p));
      const holes = [...open].flatMap(([line, polygon]) =>
        line.cut === 'hole' ? [polygon.map((p) => this.screenOfPoint(panel, p))] : [],
      );
      ctx.beginPath();
      for (const polygon of [outline, ...holes]) {
        polygon.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
      }
      ctx.fill('evenodd');
      ctx.restore();
      this.buildPanelPath(ctx, panel);
    } else ctx.fill();

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = rgba(rgb, selected ? 0.38 : 0.2);
    ctx.lineWidth = selected ? 4.5 : 3.5;
    ctx.stroke();
    ctx.restore();

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = selected
      ? themeValue('draft-outline-active')
      : themeValue('draft-outline');
    ctx.lineWidth = selected ? 1.8 : 1.2;
    ctx.stroke();
    const slits = openSlits(panel, this.seams);
    for (const edge of allEdges(panel).slice(panel.points.length)) {
      const line = placeOf(panel, edge)!.line!;
      ctx.setLineDash(open.has(line) || slits.has(line) ? [] : [7, 4]);
      tracePolyline(ctx, this.sampleEdgeScreen(panel, edge, 36), false);
      ctx.stroke();
    }
    ctx.setLineDash([7, 4]);
    for (const { cut, points } of open.keys()) {
      if (cut !== 'dart') continue;
      tracePolyline(ctx, dartTips(points).map((i) => this.screenOfPoint(panel, points[i]!)), false);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private drawPanelLabels(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    for (const panel of this.shownPanels) {
      if (panel.points.length < 3) continue;
      const center = this.screenOf(this.panelCentroidWorld(panel));
      if (
        center.x < RULER_LEFT + 4 ||
        center.y < RULER_TOP + 4 ||
        center.x > this.cssWidth - 4 ||
        center.y > this.cssHeight - 4
      ) {
        continue;
      }

      const selected = this.isChosen(panel);
      const rgb = this.fabricRgb(panel);

      ctx.beginPath();
      ctx.arc(center.x, center.y - 13, selected ? 3 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = rgba(rgb, selected ? 1 : 0.78);
      ctx.fill();

      ctx.font = this.uiFont(selected ? 14 : 13, selected ? 650 : 500);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = selected
        ? themeValue('draft-outline-active')
        : themeValue('draft-outline');
      if (this.shownMarks.has('grain')) {
        // The grainline runs behind the name.
        ctx.strokeStyle = themeValue('draft-bg');
        ctx.lineWidth = 6;
        ctx.lineJoin = 'round';
        ctx.strokeText(panel.name, center.x, center.y);
      }
      ctx.fillText(panel.name, center.x, center.y);
      if (findTwin(this.panels, panel)) {
        ctx.font = this.uiFont(12, 500);
        ctx.fillStyle = themeValue('draft-symmetry');
        ctx.fillText('linked mirror', center.x, center.y + 17);
      }
    }
    ctx.restore();
  }

  private drawSelectedPanelOverlay(ctx: CanvasRenderingContext2D): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    if (this.multiPiece) {
      for (const chosen of this.chosenPanels()) this.drawEdgeLengths(ctx, chosen);
      this.drawTransformHandles(ctx);
      return;
    }
    if (this.symmetryMode && this.tool === 'select') {
      const axisWorldX = panel.canvasOffset.x + this.panelSymmetryAxisX(panel);
      const axisScreenX = this.worldToScreenX(axisWorldX);
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = themeValue('draft-symmetry');
      ctx.lineWidth = 1.1;
      ctx.moveTo(axisScreenX, RULER_TOP);
      ctx.lineTo(axisScreenX, this.cssHeight);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    const edge = this.pickedEdge();
    if (edge) {
      ctx.save();
      ctx.strokeStyle = themeValue('draft-point-active');
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      tracePolyline(ctx, this.sampleEdgeScreen(panel, edge.edgeIndex, 36), false);
      ctx.stroke();
      ctx.restore();
    }
    if (this.curve) return; // room for the samples
    this.drawEdgeLengths(ctx, panel);
    if (this.tool === 'select') {
      drawMarkHandles(ctx, panel, this.shownMarks, (p) => this.screenOfPoint(panel, p), this.pickedMark());
    }
    this.drawVerticesAndHandles(ctx, panel);
    if (this.tool === 'select') this.drawTransformHandles(ctx);
  }

  /** Rotation and scale handles on screen; one that is out of view is left out. */
  private transformHandles(): { kind: TransformDrag['kind']; at: ScreenPoint; pivot: ScreenPoint }[] {
    const { drag } = this;
    if (drag.kind === 'rotate' || drag.kind === 'scale') {
      const pivot = this.screenOf(drag.pivot);
      return [{ kind: drag.kind, at: this.pointerScreen ?? pivot, pivot }];
    }
    const outline = this.chosenPanels().flatMap((panel) => this.flattenPanel(panel));
    if (outline.length === 0) return [];
    const pivot = this.screenOf(this.chosenMiddle());
    const box = this.boundsOf(outline);
    const edge = HANDLE_RADIUS + 6;
    const right = this.worldToScreenX(box.maxX) + SCALE_OFFSET;
    const bottom = this.worldToScreenY(box.minY) + SCALE_OFFSET;
    const handles = [
      {
        kind: 'rotate' as const,
        at: { x: pivot.x, y: Math.max(this.worldToScreenY(box.maxY) - ROTATE_OFFSET, RULER_TOP + edge) },
        pivot,
      },
      {
        kind: 'scale' as const,
        at: { x: Math.min(right, this.cssWidth - edge), y: Math.min(bottom, this.cssHeight - edge) },
        pivot,
      },
    ];
    return handles.filter(
      ({ kind, at }) =>
        at.x > RULER_LEFT + edge - 1 &&
        at.x < this.cssWidth - edge + 1 &&
        at.y > RULER_TOP + edge - 1 &&
        at.y < this.cssHeight - edge + 1 &&
        (kind === 'rotate' ? pivot.y - at.y > 40 : at.x - pivot.x > 30 && at.y - pivot.y > 30),
    );
  }

  private hitTransformHandle(position: ScreenPoint): TransformDrag['kind'] | null {
    if (!this.selectedPanelId) return null;
    const hit = this.transformHandles().find(
      ({ at }) => Math.hypot(position.x - at.x, position.y - at.y) <= this.reach(HANDLE_RADIUS),
    );
    return hit?.kind ?? null;
  }

  private drawTransformHandles(ctx: CanvasRenderingContext2D): void {
    const { drag } = this;
    const active = drag.kind === 'rotate' || drag.kind === 'scale';
    const hovered = this.pointerScreen && this.hitTransformHandle(this.pointerScreen);
    ctx.save();
    for (const { kind, at, pivot } of this.transformHandles()) {
      if (active) {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = themeValue('draft-handle-line');
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pivot.x, pivot.y);
        ctx.lineTo(at.x, at.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const color = themeValue(active || hovered === kind ? 'draft-outline-active' : 'draft-point');
      ctx.beginPath();
      ctx.arc(at.x, at.y, HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = themeValue('draft-point-fill');
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (kind === 'rotate') this.drawTurnArrow(ctx, at);
      else this.drawScaleArrow(ctx, at);
    }
    if (active) {
      const text =
        drag.kind === 'rotate'
          ? `${((-drag.angle * 180) / Math.PI).toFixed(1).replace(/^-0\.0$/, '0.0')}°`
          : `${(drag.scale * 100).toFixed(0)}%`;
      this.drawHandleValue(ctx, this.pointerScreen ?? this.screenOf(drag.pivot), text);
    }
    ctx.restore();
  }

  /** Clockwise arrow inside the rotation handle. */
  private drawTurnArrow(ctx: CanvasRenderingContext2D, at: ScreenPoint): void {
    const r = 5;
    const end = -0.35;
    const tip = { x: at.x + r * Math.cos(end), y: at.y + r * Math.sin(end) };
    ctx.beginPath();
    ctx.arc(at.x, at.y, r, 0.6, end + Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tip.x + 3, tip.y - 1.5);
    ctx.lineTo(tip.x - 3, tip.y - 1.5);
    ctx.lineTo(tip.x + 0.5, tip.y + 3);
    ctx.closePath();
    ctx.fill();
  }

  /** Two-way diagonal arrow inside the scale handle. */
  private drawScaleArrow(ctx: CanvasRenderingContext2D, at: ScreenPoint): void {
    ctx.beginPath();
    ctx.moveTo(at.x - 4.5, at.y - 4.5);
    ctx.lineTo(at.x + 4.5, at.y + 4.5);
    for (const end of [-4.5, 4.5]) {
      const back = -Math.sign(end) * 4;
      ctx.moveTo(at.x + end + back, at.y + end);
      ctx.lineTo(at.x + end, at.y + end);
      ctx.lineTo(at.x + end, at.y + end + back);
    }
    ctx.stroke();
  }

  private drawHandleValue(ctx: CanvasRenderingContext2D, at: ScreenPoint, text: string): void {
    ctx.font = this.uiFont(13, 600);
    const width = ctx.measureText(text).width + 14;
    const y = at.y < RULER_TOP + 50 ? at.y + 34 : at.y - 34;
    roundedRectPath(ctx, at.x - width / 2, y - 11, width, 22, 8);
    ctx.fillStyle = themeValue('draft-label-bg');
    ctx.fill();
    ctx.strokeStyle = themeValue('draft-label-border');
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = themeValue('draft-label-text');
    ctx.fillText(text, at.x, y + 0.5);
  }

  private drawEdgeLengths(ctx: CanvasRenderingContext2D, panel: PatternPanel): void {
    if (panel.points.length < 2) return;

    const pieceCenter = this.screenOf(this.panelCentroidWorld(panel));
    ctx.save();
    for (const edgeIndex of allEdges(panel)) {
      const segment = this.segment(panel, edgeIndex);
      const length = this.edgeLength(panel, edgeIndex);
      if (length * this.scale < 60) continue; // no room for the label

      // Labels of an inner line go around that line.
      const { line } = placeOf(panel, edgeIndex)!;
      const box = line && this.boundsOf(line.points.map((p) => this.screenOfPoint(panel, p)));
      const centerScreen = box ? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } : pieceCenter;

      const mid = this.screenOf(cubicPoint(segment, 0.5));
      const tangent = cubicTangent(segment, 0.5);
      // Use true perpendicular to the edge tangent, oriented outward from panel centroid
      let nx = tangent.y;
      let ny = tangent.x; // screen Y is flipped, so screen tangent is (tx, -ty) and perp is (ty, tx)
      let normalLength = Math.hypot(nx, ny);
      if (normalLength < 1e-4) {
        nx = mid.x - centerScreen.x;
        ny = mid.y - centerScreen.y;
        normalLength = Math.hypot(nx, ny);
      }
      if (normalLength < 1e-4) {
        nx = 0;
        ny = -1;
      } else {
        nx /= normalLength;
        ny /= normalLength;
        // Ensure it points outward away from the panel centroid
        const toOutX = mid.x - centerScreen.x;
        const toOutY = mid.y - centerScreen.y;
        if (nx * toOutX + ny * toOutY < 0) {
          nx = -nx;
          ny = -ny;
        }
      }

      const labelX = mid.x + nx * 32;
      const labelY = mid.y + ny * 32;
      const text = `${length.toFixed(1)} cm`;

      ctx.font = this.uiFont(12, 600);
      const textWidth = ctx.measureText(text).width;
      const boxWidth = textWidth + 12;
      const boxHeight = 20;
      const boxLeft = labelX - boxWidth / 2;
      const boxTop = labelY - boxHeight / 2;

      this.edgeLabelHits.push({
        panelId: panel.id,
        edgeIndex,
        x: boxLeft,
        y: boxTop,
        w: boxWidth,
        h: boxHeight,
        length,
      });

      const pointer = this.pointerScreen;
      const hovered =
        this.tool === 'select' &&
        pointer !== null &&
        pointer.x >= boxLeft &&
        pointer.x <= boxLeft + boxWidth &&
        pointer.y >= boxTop &&
        pointer.y <= boxTop + boxHeight;

      roundedRectPath(ctx, boxLeft, boxTop, boxWidth, boxHeight, 8);
      ctx.fillStyle = hovered ? themeValue('draft-ruler-bg') : themeValue('draft-label-bg');
      ctx.fill();
      ctx.strokeStyle = hovered ? themeValue('draft-handle-out') : themeValue('draft-label-border');
      ctx.lineWidth = hovered ? 1.4 : 1;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = hovered ? themeValue('draft-outline-active') : themeValue('draft-label-text');
      ctx.fillText(text, labelX, labelY + 0.5);
    }
    ctx.restore();
  }

  private drawVerticesAndHandles(
    ctx: CanvasRenderingContext2D,
    panel: PatternPanel,
  ): void {
    if (!this.pointEditing) return;
    const pointer = this.pointerScreen;
    ctx.save();

    for (const [i, point] of allPoints(panel).entries()) {
      const vertex = this.screenOfPoint(panel, point);

      const drawHandle = (handle: Vec2, color: string): void => {
        const handleScreen = this.screenOfPoint(panel, {
          x: point.x + handle.x,
          y: point.y + handle.y,
        });
        ctx.beginPath();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = themeValue('draft-handle-line');
        ctx.lineWidth = 1;
        ctx.moveTo(vertex.x, vertex.y);
        ctx.lineTo(handleScreen.x, handleScreen.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const near =
          pointer !== null &&
          Math.hypot(pointer.x - handleScreen.x, pointer.y - handleScreen.y) <= this.reach(HANDLE_HIT_RADIUS);
        ctx.beginPath();
        ctx.arc(handleScreen.x, handleScreen.y, near ? 4.4 : 3.3, 0, Math.PI * 2);
        ctx.fillStyle = themeValue('draft-point-fill');
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = near ? 2 : 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(handleScreen.x, handleScreen.y, 1.25, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      };

      if (point.inHandle) drawHandle(point.inHandle, themeValue('draft-handle-in'));
      if (point.outHandle) drawHandle(point.outHandle, themeValue('draft-handle-out'));

      const nearVertex =
        pointer !== null &&
        Math.hypot(pointer.x - vertex.x, pointer.y - vertex.y) <= this.reach(VERTEX_HIT_RADIUS);
      const isSelectedPt = this.selectedPointIndex === i;
      ctx.beginPath();
      ctx.arc(vertex.x, vertex.y, nearVertex || isSelectedPt ? 5.2 : 3.7, 0, Math.PI * 2);
      ctx.fillStyle = isSelectedPt ? themeValue('draft-point-active') : nearVertex ? themeValue('draft-outline-active') : themeValue('draft-point-fill');
      ctx.fill();
      ctx.strokeStyle = isSelectedPt ? themeValue('draft-outline-active') : nearVertex ? themeValue('draft-outline-active') : themeValue('draft-point');
      ctx.lineWidth = isSelectedPt ? 2 : 1.5;
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawSeams(ctx: CanvasRenderingContext2D): void {
    for (let index = 0; index < this.seams.length; index += 1) {
      const seam = this.seams[index];
      if (!seam) continue;
      const panelA = this.findPanel(seam.panelA);
      const panelB = this.findPanel(seam.panelB);
      if (!panelA || !panelB || this.off.has(panelA.id) || this.off.has(panelB.id)) continue;
      if (panelA.points.length < 2 || panelB.points.length < 2) continue;

      const color = seamColor(index);
      const [runA, runB] = [edgeRun(panelA, seam.edgeA, seam.countA), edgeRun(panelB, seam.edgeB, seam.countB)];
      if (runA.length === 0 || runB.length === 0) continue;

      // Faint dashed tie between the two sides.
      const midA = this.screenOf(this.worldOfPoint(panelA, alongRun(panelA, runA, 3)[1]!));
      const midB = this.screenOf(this.worldOfPoint(panelB, alongRun(panelB, runB, 3)[1]!));
      ctx.save();
      ctx.setLineDash([2, 5]);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.2;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(midA.x, midA.y);
      ctx.lineTo(midB.x, midB.y);
      ctx.stroke();
      ctx.restore();

      for (const edge of runA) this.drawSeamEdge(ctx, panelA, edge, color, 1);
      for (const edge of runB) this.drawSeamEdge(ctx, panelB, edge, color, seam.reversed ? -1 : 1);
      if (seam.zip) {
        this.drawZip(ctx, panelA, runA, seam, false);
        this.drawZip(ctx, panelB, runB, seam, seam.reversed);
      }
    }
  }

  private drawSeamEdge(
    ctx: CanvasRenderingContext2D,
    panel: PatternPanel,
    edgeIndex: number,
    color: string,
    direction: 1 | -1,
  ): void {
    const segment = this.segment(panel, edgeIndex);
    const screenPoints = this.sampleEdgeScreen(panel, edgeIndex, 36);
    if (screenPoints.length < 2) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;

    tracePolyline(ctx, screenPoints, false);
    ctx.globalAlpha = 0.2;
    ctx.lineWidth = 8;
    ctx.stroke();

    ctx.globalAlpha = 0.92;
    ctx.lineWidth = 2.3;
    ctx.stroke();

    // Ticks along the seam edge, unless they could be taken for notches.
    ctx.globalAlpha = 0.92;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    for (const t of this.shownMarks.has('notches') ? [] : [0.22, 0.47, 0.72]) {
      const point = cubicPoint(segment, t);
      const tangent = cubicTangent(segment, t);
      const tangentScreen = {
        x: tangent.x * this.scale,
        y: -tangent.y * this.scale,
      };
      const tangentLength = Math.hypot(tangentScreen.x, tangentScreen.y);
      if (tangentLength < 1e-4) continue;
      const nx = -tangentScreen.y / tangentLength;
      const ny = tangentScreen.x / tangentLength;
      const p = this.screenOf(point);
      ctx.moveTo(p.x - nx * 4.5, p.y - ny * 4.5);
      ctx.lineTo(p.x + nx * 4.5, p.y + ny * 4.5);
    }
    ctx.stroke();

    // A small arrow communicates the stitch direction along this edge.
    const tipT = direction > 0 ? 0.9 : 0.12;
    const baseT = direction > 0 ? 0.82 : 0.2;
    const tip = this.screenOf(cubicPoint(segment, tipT));
    const base = this.screenOf(cubicPoint(segment, baseT));
    const dx = tip.x - base.x;
    const dy = tip.y - base.y;
    const length = Math.hypot(dx, dy);
    if (length > 0.5) {
      const nx = (-dy / length) * 3.1;
      const ny = (dx / length) * 3.1;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(base.x + nx, base.y + ny);
      ctx.lineTo(base.x - nx, base.y - ny);
      ctx.closePath();
      ctx.globalAlpha = 0.96;
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  }

  private drawPendingAndHover(ctx: CanvasRenderingContext2D): void {
    if (this.hoverEdge) {
      const panel = this.findPanel(this.hoverEdge.panelId);
      if (panel) {
        const points = this.sampleEdgeScreen(panel, this.hoverEdge.edgeIndex, 30);
        ctx.save();
        ctx.strokeStyle = themeValue('draft-outline-active');
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        tracePolyline(ctx, points, false);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (this.pendingSeam) {
      const panel = this.findPanel(this.pendingSeam.panelId);
      if (panel) {
        ctx.save();
        for (const edgeIndex of this.pendingSeam.edges) {
          const points = this.sampleEdgeScreen(panel, edgeIndex, 36);
          if (points.length < 2) continue;
          ctx.strokeStyle = themeValue('draft-pick');
          ctx.lineCap = 'round';
          tracePolyline(ctx, points, false);
          ctx.globalAlpha = 0.24;
          ctx.lineWidth = 9;
          ctx.stroke();
          ctx.globalAlpha = 0.96;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([7, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (this.pointerScreen && this.pendingSeam.edges.length > 0 && !this.pendingSeamB) {
          const lastIdx = this.pendingSeam.edges.at(-1)!;
          const segment = this.segment(panel, lastIdx);
          const midpoint = this.screenOf(cubicPoint(segment, 0.5));
          ctx.globalAlpha = 0.38;
          ctx.strokeStyle = themeValue('draft-pick');
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(midpoint.x, midpoint.y);
          ctx.lineTo(this.pointerScreen.x, this.pointerScreen.y);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }
    }

    if (this.pendingSeamB) {
      const panelB = this.findPanel(this.pendingSeamB.panelId);
      if (panelB) {
        ctx.save();
        for (const edgeIndex of this.pendingSeamB.edges) {
          const points = this.sampleEdgeScreen(panelB, edgeIndex, 36);
          if (points.length < 2) continue;
          ctx.strokeStyle = themeValue('draft-new');
          ctx.lineCap = 'round';
          tracePolyline(ctx, points, false);
          ctx.globalAlpha = 0.24;
          ctx.lineWidth = 9;
          ctx.stroke();
          ctx.globalAlpha = 0.96;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([7, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }
    }
  }

  private buildMirroredDraft(half: Vec2[]): Vec2[] {
    if (half.length < 2) return half.map((p) => ({ x: p.x, y: p.y }));
    const axisX = half[0]!.x;
    const out: Vec2[] = half.map((p) => ({ x: p.x, y: p.y }));
    for (let i = half.length - 1; i >= 0; i -= 1) {
      const p = half[i]!;
      if (Math.abs(p.x - axisX) < 0.15) continue;
      out.push({ x: roundCm(2 * axisX - p.x), y: p.y });
    }
    return out;
  }

  private panelSymmetryAxisX(panel: PatternPanel): number {
    if (panel.points.length === 0) return 0;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const pt of panel.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
    }
    const mid = (minX + maxX) * 0.5;
    return Math.abs(mid) < 0.25 ? 0 : mid;
  }

  private findMirrorPointIndex(panel: PatternPanel, pointIndex: number): number | null {
    const points = allPoints(panel);
    const count = panel.points.length;
    const pt = points[pointIndex];
    const axisX = this.panelSymmetryAxisX(panel);
    if (!pt || Math.abs(pt.x - axisX) < 0.15) return null;
    const mirrorX = 2 * axisX - pt.x;
    let bestIdx: number | null = null;
    let bestDist = 1.2; // cm tolerance
    for (let i = 0; i < points.length; i += 1) {
      if (i === pointIndex || i < count !== pointIndex < count) continue;
      const other = points[i];
      if (!other) continue;
      const d = Math.hypot(other.x - mirrorX, other.y - pt.y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findMirrorEdgeIndex(panel: PatternPanel, edgeIndex: number): number | null {
    const count = panel.points.length;
    const [a, b] = this.edgeEnds(panel, edgeIndex) ?? [];
    if (count < 3 || !a || !b) return null;
    const axisX = this.panelSymmetryAxisX(panel);
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    if (Math.abs(midX - axisX) < 0.15) return null;
    const targetX = 2 * axisX - midX;

    let bestEdge: number | null = null;
    let bestDist = 1.5;
    for (const e of allEdges(panel)) {
      if (e === edgeIndex || e < count !== edgeIndex < count) continue;
      const [p, q] = this.edgeEnds(panel, e)!;
      const d = Math.hypot((p.x + q.x) * 0.5 - targetX, (p.y + q.y) * 0.5 - midY);
      if (d < bestDist) {
        bestDist = d;
        bestEdge = e;
      }
    }
    return bestEdge;
  }

  private drawDraft(ctx: CanvasRenderingContext2D): void {
    if (this.draftPoints.length === 0) return;

    const points = this.draftPoints.map((point) => this.screenOf(point));
    const pointer = this.pointerScreen;
    const first = points[0];
    const last = points[points.length - 1];
    const piece = this.tool === 'draw';
    const symmetric = piece && this.symmetryMode;
    const axisWorldX = this.draftPoints[0]!.x;
    const axisScreenX = this.worldToScreenX(axisWorldX);
    const nearAxisClose =
      symmetric &&
      pointer !== null &&
      this.draftPoints.length >= 2 &&
      Math.abs(pointer.x - axisScreenX) <= this.reach(10);
    const nearFirst =
      !symmetric &&
      pointer !== null &&
      first !== undefined &&
      this.draftPoints.length >= 3 &&
      Math.hypot(pointer.x - first.x, pointer.y - first.y) <= this.reach(10);

    ctx.save();

    // Draw vertical symmetry fold axis + live mirrored half when Symmetry is active
    if (symmetric) {
      ctx.beginPath();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = themeValue('draft-symmetry');
      ctx.lineWidth = 1.25;
      ctx.moveTo(axisScreenX, RULER_TOP);
      ctx.lineTo(axisScreenX, this.cssHeight);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = this.uiFont(12, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = themeValue('draft-symmetry');
      ctx.fillText('Fold line', axisScreenX + 6, RULER_TOP + 8);

      const previewHalf = [...this.draftPoints];
      if (pointer) {
        const w = this.snap ?? this.screenToWorld(pointer.x, pointer.y);
        previewHalf.push({ x: nearAxisClose ? axisWorldX : roundCm(w.x), y: roundCm(w.y) });
      }
      const mirroredFull = this.buildMirroredDraft(previewHalf);
      if (mirroredFull.length >= 3) {
        const fullScreen = mirroredFull.map((p) => this.screenOf(p));
        tracePolyline(ctx, fullScreen, true);
        ctx.fillStyle = themeValue('draft-symmetry-fill');
        ctx.fill();
        ctx.strokeStyle = themeValue('draft-symmetry');
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else if (piece && points.length >= 3) {
      tracePolyline(ctx, points, true);
      ctx.fillStyle = themeValue('draft-new-fill');
      ctx.fill();
    }

    const cursor = this.snap ? this.screenOf(this.snap) : pointer;
    if (piece && this.mirrorPairMode) {
      const outline = [...this.draftPoints];
      if (cursor && !nearFirst) outline.push(this.screenToWorld(cursor.x, cursor.y));
      const axisX = this.pairAxisX(this.boundsOf(outline));
      tracePolyline(ctx, outline.map((p) => this.screenOf({ x: 2 * axisX - p.x, y: p.y })), true);
      ctx.fillStyle = themeValue('draft-symmetry-fill');
      ctx.fill();
      ctx.strokeStyle = themeValue('draft-symmetry');
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
    }

    ctx.strokeStyle = themeValue('draft-new');
    ctx.lineWidth = 1.7;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([5, 4]);
    tracePolyline(ctx, points, false);
    ctx.stroke();
    ctx.setLineDash([]);

    if (pointer && cursor && last) {
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      if (nearFirst && first) {
        ctx.strokeStyle = themeValue('draft-new-active');
        ctx.lineTo(first.x, first.y);
      } else if (nearAxisClose) {
        ctx.strokeStyle = themeValue('draft-symmetry');
        ctx.lineTo(axisScreenX, cursor.y);
      } else {
        ctx.strokeStyle = themeValue('draft-new');
        ctx.setLineDash([3, 5]);
        ctx.lineTo(cursor.x, cursor.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (let i = 0; i < points.length; i += 1) {
      const p = points[i];
      if (!p) continue;
      const isFirst = i === 0;
      if (isFirst) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, nearFirst ? 7 : 5.5, 0, Math.PI * 2);
        ctx.strokeStyle = nearFirst ? themeValue('draft-new-active') : themeValue('draft-new');
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, isFirst ? 3 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = themeValue('draft-point-fill');
      ctx.fill();
      ctx.strokeStyle = themeValue('draft-new');
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (nearAxisClose && pointer) {
      ctx.beginPath();
      ctx.arc(axisScreenX, pointer.y, 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = themeValue('draft-symmetry');
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = this.uiFont(12, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = themeValue('draft-symmetry');
      ctx.fillText('Finish on the fold', axisScreenX + 10, pointer.y - 10);
    } else if (nearFirst && first) {
      ctx.font = this.uiFont(12, 600);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = themeValue('draft-new-active');
      ctx.fillText(piece ? 'Finish piece' : 'Close shape', first.x + 11, first.y - 12);
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------------------ */
  /*  Snapping                                                                */
  /* ------------------------------------------------------------------------ */

  /**
   * Snap a world position to, in order: a point of another piece, an edge of another piece, or, per
   * axis, the nearest of the visible grid and the `align` points (level or plumb with them).
   * `skipIds` are pieces that move with the pointer; the outline of `outlineOf` still counts. Returns null when nothing
   * is close.
   */
  private snapWorld(world: Vec2, align: Vec2[], skipIds: (string | undefined)[], outlineOf?: PatternPanel): Snap | null {
    if (!this.snapping) return null;
    const others = this.shownPanels.filter((panel) => !skipIds.includes(panel.id));
    if (outlineOf) others.push({ ...outlineOf, lines: undefined });

    let nearest: Vec2 | null = null;
    let best = SNAP_POINT_RADIUS / this.scale;
    for (const panel of others) {
      for (const point of allPoints(panel)) {
        const target = this.worldOfPoint(panel, point);
        const d = distance(world, target);
        if (d <= best) {
          best = d;
          nearest = target;
        }
      }
    }
    if (nearest) return { ...nearest, onPoint: true };

    const screen = this.screenOf(world);
    const edge = this.nearestEdgeAt(screen.x, screen.y, SNAP_LINE_RADIUS, others);
    const edgePanel = edge && this.findPanel(edge.panelId);
    if (edge && edgePanel) {
      return { ...cubicPoint(this.segment(edgePanel, edge.edgeIndex), edge.t), onPoint: true };
    }

    return this.snapAxes(world, align, this.gridSteps().minor);
  }

  private snapAxes(world: Vec2, align: Vec2[], gridStep: number | null): Snap | null {
    const radius = SNAP_LINE_RADIUS / this.scale;
    const snapAxis = (axis: 'x' | 'y'): { value: number; guide?: Vec2 } | null => {
      let found: { value: number; guide?: Vec2 } | null = null;
      let best = radius;
      for (const guide of align) {
        const d = Math.abs(guide[axis] - world[axis]);
        if (d <= best) {
          best = d;
          found = { value: guide[axis], guide };
        }
      }
      if (gridStep !== null) {
        const grid = Math.round(world[axis] / gridStep) * gridStep;
        if (Math.abs(grid - world[axis]) < best - 1e-6) found = { value: grid };
      }
      return found;
    };
    const x = snapAxis('x');
    const y = snapAxis('y');
    if (!x && !y) return null;
    const snap: Snap = { x: x?.value ?? world.x, y: y?.value ?? world.y, onPoint: false };
    if (x?.guide) snap.guideX = x.guide;
    if (y?.guide) snap.guideY = y.guide;
    return snap;
  }

  private snapDraft(position: ScreenPoint): Snap | null {
    return this.snapWorld(this.screenToWorld(position.x, position.y), this.draftPoints, []);
  }

  private drawOutlines(ctx: CanvasRenderingContext2D): void {
    if (!this.outlines) return;
    ctx.save();
    ctx.lineJoin = 'round';
    for (const outline of this.outlines) {
      const picked = this.pickedOutlines.has(outline);
      tracePolyline(ctx, this.outlineOnScreen(outline), true);
      if (picked) {
        ctx.fillStyle = themeValue('draft-new-fill');
        ctx.fill();
      }
      ctx.strokeStyle = themeValue(picked ? 'draft-new' : 'draft-pick');
      ctx.lineWidth = picked ? 3 : 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  private outlineOnScreen(outline: Outline): ScreenPoint[] {
    const scale = this.sheet!.scale * CM_PER_POINT * this.scale;
    const { x, y } = this.screenOf(this.sheet!);
    return outline.polygon.map((p) => ({ x: x + p.x * scale, y: y + p.y * scale }));
  }

  /** Pick or drop the outline whose line is nearest, or else the smallest one around `position`. */
  private pickOutline(position: ScreenPoint): void {
    let best: Outline | null = null;
    let bestRank: [number, number, number] = [Infinity, 0, 0];
    for (const outline of this.outlines ?? []) {
      const polygon = this.outlineOnScreen(outline);
      const inside = pointInPolygon(position, polygon);
      let gap = Infinity;
      polygon.forEach((a, i) => {
        const b = polygon[(i + 1) % polygon.length]!;
        gap = Math.min(gap, distancePointToSegment(position.x, position.y, a.x, a.y, b.x, b.y).dist);
      });
      const onLine = gap <= this.reach(EDGE_HIT_RADIUS);
      if (!onLine && !inside) continue;
      // Whole pixels, so that two outlines sharing a line rank by the side the pointer is on.
      const rank: [number, number, number] = [onLine ? Math.round(gap) : 1e3, inside ? 0 : 1, outline.area];
      const order = rank.map((v, i) => v - bestRank[i]!).find((d) => d !== 0) ?? 0;
      if (order < 0) {
        best = outline;
        bestRank = rank;
      }
    }
    if (best && !this.pickedOutlines.delete(best)) this.pickedOutlines.add(best);
    this.requestRender();
  }

  private drawSheetLine(ctx: CanvasRenderingContext2D): void {
    const start = this.sheetLine[0];
    if (!start) return;
    const a = this.screenOf(start);
    const end = this.sheetLine[1];
    const b = end ? this.screenOf(end) : this.pointerScreen;

    ctx.save();
    ctx.strokeStyle = themeValue('draft-pick');
    ctx.lineWidth = 1.5;
    if (b) {
      ctx.setLineDash(end ? [] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Open crosses, so the point being measured stays visible.
    for (const p of end && b ? [a, b] : [a]) {
      ctx.beginPath();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        ctx.moveTo(p.x + dx * 4, p.y + dy * 4);
        ctx.lineTo(p.x + dx * 12, p.y + dy * 12);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private addSheetLinePoint(position: ScreenPoint): void {
    if (!this.sheet || this.sheet.hidden) return;
    const point = this.screenToWorld(position.x, position.y);
    this.sheetLine = this.sheetLine.length === 1 ? [this.sheetLine[0]!, point] : [point];
    this.requestRender();
  }

  private drawSnap(ctx: CanvasRenderingContext2D): void {
    if (!this.snap) return;
    const p = this.screenOf(this.snap);
    ctx.save();
    ctx.strokeStyle = themeValue('draft-pick');
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    for (const guide of [this.snap.guideX, this.snap.guideY]) {
      if (!guide) continue;
      const g = this.screenOf(guide);
      ctx.moveTo(g.x, g.y);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.6;
    const r = this.snap.onPoint ? 7 : 4;
    ctx.strokeRect(p.x - r, p.y - r, r * 2, r * 2);
    ctx.restore();
  }

  /* ------------------------------------------------------------------------ */
  /*  Curve tool                                                              */
  /* ------------------------------------------------------------------------ */

  /** Edge under the pointer that a tap would pick with the Seam or Curve tool. */
  private edgeToPick(position: ScreenPoint): EdgeHit | null {
    if (this.tool !== 'seam' && (this.tool !== 'curve' || this.curve)) return null;
    const radius = this.reach(EDGE_HIT_RADIUS);
    // Prefer the chosen piece where two pieces touch.
    const own = this.tool === 'curve' && this.getSelectedPanel();
    return (
      (own && this.nearestEdgeInPanel(own, position.x, position.y, radius)) ||
      this.nearestEdgeAt(position.x, position.y, radius)
    );
  }

  /** Turn an edge of the selected piece into a curve. Needs the Curve tool. */
  public startCurve(edgeIndex: number): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    this.curve = { panelId: panel.id, edgeIndex, samples: [], picked: null, split: false };
    this.hoverEdge = null;
    this.requestRender();
  }

  public get selectedEdgeIndex(): number | null {
    return this.pickedEdge()?.edgeIndex ?? null;
  }

  private handleCurveClick(position: ScreenPoint): void {
    const { curve } = this;
    if (curve) {
      const sample = this.snapSample(position, null);
      const [start, end] = this.curveEnds(curve);
      const row = [start, ...curve.samples, end];
      // Not on top of an end or another sample.
      if (row.some((p) => distance(p, sample) < 0.05)) return;
      const index = sampleIndex(row, sample) - 1;
      curve.samples.splice(index, 0, sample);
      curve.picked = index;
      this.requestRender();
      return;
    }
    const hit = this.edgeToPick(position);
    if (!hit) return;
    // Choosing a piece reloads the data and drops the curve, so that comes first.
    this.selectPanel(hit.panelId);
    this.startCurve(hit.edgeIndex);
  }

  public deleteSample(): void {
    const { curve } = this;
    if (!curve || curve.samples.length === 0) return;
    curve.samples.splice(curve.picked ?? curve.samples.length - 1, 1);
    curve.picked = null;
    this.requestRender();
  }

  public setCurveSplit(split: boolean): void {
    if (this.curve) this.curve.split = split;
    this.requestRender();
  }

  public finishCurve(): void {
    const { curve } = this;
    const panel = curve && this.findPanel(curve.panelId);
    if (!curve || !panel || curve.samples.length === 0) return;
    const { x, y } = panel.canvasOffset;
    const local = (p: Vec2): Vec2 => ({ x: p.x - x, y: p.y - y });
    const curves = this.curvesOf(curve).map(([a, b, c, d]): Cubic => [local(a), local(b), local(c), local(d)]);

    const axisX = this.panelSymmetryAxisX(panel);
    const mirrorEdge = this.symmetryMode ? this.findMirrorEdgeIndex(panel, curve.edgeIndex) : null;
    const put = (edge: number, shapes: Cubic[]): ((edge: number) => number[]) => {
      const old = rememberPoints(panel);
      const place = placeOf(panel, edge)!;
      const { points, edgeMap } = replaceEdge(place.points, place.index, shapes);
      if (place.line) place.line.points = points;
      else panel.points = points;
      const map = (e: number): number[] => (e < place.start ? [e] : edgeMap(e - place.start).map((mapped) => mapped + place.start));
      this.seams = remapEdges({ panels: this.panels, seams: this.seams }, panel, old, map);
      return map;
    };
    const edgeMap = put(curve.edgeIndex, curves);
    const [other, ...parts] = mirrorEdge === null ? [] : edgeMap(mirrorEdge);
    if (other !== undefined && parts.length === 0) {
      const flip = (p: Vec2): Vec2 => ({ x: 2 * axisX - p.x, y: p.y });
      put(other, curves.map(([a, b, c, d]): Cubic => [flip(d), flip(c), flip(b), flip(a)]).reverse());
    }

    this.curve = null;
    this.selectedPointIndex = null;
    this.selectedEdge = null;
    this.selectedMark = null;
    this.emitChange(true);
    this.callbacks.onToolDone();
    this.requestRender();
  }

  /** Both ends of the edge on the table. They stay where they are. */
  private curveEnds(curve: CurveDraft): [Vec2, Vec2] {
    const { p0, p3 } = this.segment(this.findPanel(curve.panelId)!, curve.edgeIndex);
    return [p0, p3];
  }

  private curvesOf(curve: CurveDraft): Cubic[] {
    const [start, end] = this.curveEnds(curve);
    const row = [start, ...curve.samples, end];
    return curve.split ? curvesThrough(row) : [closestCurve(row)];
  }

  private curveContext(): EditorContext['curve'] {
    const { curve, curveShape } = this;
    if (!curve) return null;
    const { panelId, edgeIndex, samples, split } = curve;
    const panel = this.findPanel(panelId)!;
    const length = samples.length
      ? curveShape.reduce((sum, [p0, p1, p2, p3]) => sum + this.segmentLength({ p0, p1, p2, p3, curved: true }), 0)
      : this.edgeLength(panel, edgeIndex);
    const miss = largestMiss(curveShape, samples);
    const missed = miss > MISS_WARNING;
    const [start, end] = this.curveEnds(curve);
    const parts = split ? curveShape.length : missed ? curvesThrough([start, ...samples, end]).length : 1;
    return {
      length: length.toFixed(1),
      samples: samples.length,
      samplePicked: curve.picked !== null,
      miss: (miss * 10).toFixed(1),
      missed,
      parts,
      split,
    };
  }

  private snapSample(position: ScreenPoint, index: number | null): Vec2 {
    const world = this.screenToWorld(position.x, position.y);
    const { curve } = this;
    if (!curve) return world;
    const align = [...this.curveEnds(curve), ...curve.samples.filter((_, i) => i !== index)];
    this.snap = this.snapWorld(world, align, [curve.panelId, this.findPanel(curve.panelId)?.mirrorId]);
    return { x: this.snap?.x ?? world.x, y: this.snap?.y ?? world.y };
  }

  /** Start dragging the sample under the pointer, if there is one. */
  private grabSample(event: PointerEvent, position: ScreenPoint): boolean {
    let index = -1;
    let best = this.reach(VERTEX_HIT_RADIUS);
    this.curve?.samples.forEach((sample, i) => {
      const s = this.screenOf(sample);
      const d = Math.hypot(position.x - s.x, position.y - s.y);
      if (d <= best) {
        best = d;
        index = i;
      }
    });
    if (index < 0) return false;
    this.curve!.picked = index;
    this.capturePointer(event);
    this.drag = { kind: 'sample', index, start: this.curve!.samples[index]!, moved: false };
    this.requestRender();
    return true;
  }

  private drawCurve(ctx: CanvasRenderingContext2D): void {
    this.curveShape = [];
    const { curve } = this;
    const panel = curve && this.findPanel(curve.panelId);
    if (!curve || !panel) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = themeValue('draft-pick');
    ctx.lineWidth = 3;
    if (curve.samples.length > 0) {
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
    }
    tracePolyline(ctx, this.sampleEdgeScreen(panel, curve.edgeIndex, 36), false);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = themeValue('draft-new');
    if (curve.samples.length > 0) {
      this.curveShape = this.curvesOf(curve);
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const shape of this.curveShape) {
        const [a, b, c, d] = shape.map((p) => this.screenOf(p)) as [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint];
        ctx.moveTo(a.x, a.y);
        ctx.bezierCurveTo(b.x, b.y, c.x, c.y, d.x, d.y);
      }
      ctx.stroke();
    }

    ctx.lineWidth = 1.5;
    const dot = (p: Vec2, radius: number, fill: string) => {
      const s = this.screenOf(p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = themeValue(fill);
      ctx.fill();
      ctx.stroke();
    };
    curve.samples.forEach((sample, i) => {
      if (i === curve.picked) dot(sample, 5.2, 'draft-point-active');
      else dot(sample, 4, 'draft-point-fill');
    });
    // Squares are the points the outline will have; the samples are not among them.
    const points = [...this.curveEnds(curve), ...this.curveShape.slice(1).map((shape) => shape[0])];
    for (const p of points.map((point) => this.screenOf(point))) ctx.strokeRect(p.x - 7, p.y - 7, 14, 14);
    ctx.restore();
  }

  /* ------------------------------------------------------------------------ */
  /*  Path building / geometry                                                */
  /* ------------------------------------------------------------------------ */

  private worldToScreenX(x: number): number {
    return this.panX + x * this.scale;
  }

  private worldToScreenY(y: number): number {
    return this.panY - y * this.scale;
  }

  private screenToWorldX(x: number): number {
    return (x - this.panX) / this.scale;
  }

  private screenToWorldY(y: number): number {
    return (this.panY - y) / this.scale;
  }

  private screenToWorld(x: number, y: number): Vec2 {
    return { x: this.screenToWorldX(x), y: this.screenToWorldY(y) };
  }

  private screenOf(point: Vec2): ScreenPoint {
    return {
      x: this.worldToScreenX(point.x),
      y: this.worldToScreenY(point.y),
    };
  }

  private worldOfPoint(panel: PatternPanel, point: PatternPoint): Vec2 {
    return {
      x: point.x + panel.canvasOffset.x,
      y: point.y + panel.canvasOffset.y,
    };
  }

  private screenOfPoint(panel: PatternPanel, point: PatternPoint): ScreenPoint {
    return this.screenOf(this.worldOfPoint(panel, point));
  }

  private edgeEnds(panel: PatternPanel, edge: number): [PatternPoint, PatternPoint] | null {
    const end = edgeEnd(panel, edge);
    if (end === null) return null;
    const points = allPoints(panel);
    return [points[edge]!, points[end]!];
  }

  private segment(panel: PatternPanel, edgeIndex: number): Segment {
    const [a, b] = this.edgeEnds(panel, edgeIndex) ?? [];
    if (!a || !b) {
      return {
        p0: { x: 0, y: 0 },
        p1: { x: 0, y: 0 },
        p2: { x: 0, y: 0 },
        p3: { x: 0, y: 0 },
        curved: false,
      };
    }

    const offset = panel.canvasOffset;
    const p0: Vec2 = { x: a.x + offset.x, y: a.y + offset.y };
    const p3: Vec2 = { x: b.x + offset.x, y: b.y + offset.y };
    const curved = Boolean(a.outHandle || b.inHandle);
    const p1: Vec2 = a.outHandle
      ? { x: p0.x + a.outHandle.x, y: p0.y + a.outHandle.y }
      : lerpVec(p0, p3, 1 / 3);
    const p2: Vec2 = b.inHandle
      ? { x: p3.x + b.inHandle.x, y: p3.y + b.inHandle.y }
      : lerpVec(p0, p3, 2 / 3);

    return { p0, p1, p2, p3, curved };
  }

  private buildPanelPath(
    ctx: CanvasRenderingContext2D,
    panel: PatternPanel,
  ): boolean {
    const count = panel.points.length;
    if (count < 2) return false;

    const first = this.segment(panel, 0);
    const firstScreen = this.screenOf(first.p0);
    ctx.beginPath();
    ctx.moveTo(firstScreen.x, firstScreen.y);

    for (let i = 0; i < count; i += 1) {
      const segment = this.segment(panel, i);
      const c1 = this.screenOf(segment.p1);
      const c2 = this.screenOf(segment.p2);
      const end = this.screenOf(segment.p3);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
    }
    ctx.closePath();
    return true;
  }

  private segmentSteps(segment: Segment): number {
    const controlLength =
      distance(segment.p0, segment.p1) +
      distance(segment.p1, segment.p2) +
      distance(segment.p2, segment.p3);
    return clamp(Math.ceil((controlLength * this.scale) / 7), 8, 64);
  }

  private flattenPanel(panel: PatternPanel): Vec2[] {
    const count = panel.points.length;
    if (count < 2) return [];
    const points: Vec2[] = [];
    for (let i = 0; i < count; i += 1) {
      const segment = this.segment(panel, i);
      const steps = this.segmentSteps(segment);
      for (let step = 0; step < steps; step += 1) {
        points.push(cubicPoint(segment, step / steps));
      }
    }
    return points;
  }

  private sampleEdgeScreen(
    panel: PatternPanel,
    edgeIndex: number,
    steps: number,
  ): ScreenPoint[] {
    const segment = this.segment(panel, edgeIndex);
    const points: ScreenPoint[] = [];
    for (let i = 0; i <= steps; i += 1) {
      points.push(this.screenOf(cubicPoint(segment, i / steps)));
    }
    return points;
  }

  private edgeLength(panel: PatternPanel, edgeIndex: number): number {
    return this.segmentLength(this.segment(panel, edgeIndex));
  }

  private segmentLength(segment: Segment): number {
    const steps = Math.max(16, this.segmentSteps(segment));
    let length = 0;
    let previous = segment.p0;
    for (let i = 1; i <= steps; i += 1) {
      const point = cubicPoint(segment, i / steps);
      length += distance(previous, point);
      previous = point;
    }
    return length;
  }

  private panelCentroidWorld(panel: PatternPanel): Vec2 {
    return polygonCentroid(this.flattenPanel(panel));
  }

  private contentBounds(): { minX: number; maxX: number; minY: number; maxY: number } {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    const include = (x: number, y: number): void => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };

    for (const panel of this.shownPanels) {
      const offset = panel.canvasOffset;
      for (const point of panel.points) {
        const wx = point.x + offset.x;
        const wy = point.y + offset.y;
        include(wx, wy);
        if (point.outHandle) {
          include(wx + point.outHandle.x, wy + point.outHandle.y);
        }
        if (point.inHandle) {
          include(wx + point.inHandle.x, wy + point.inHandle.y);
        }
      }
    }

    if (this.sheet && !this.sheet.hidden) {
      const { width, height } = sheetSize(this.sheet);
      include(this.sheet.x, this.sheet.y);
      include(this.sheet.x + width, this.sheet.y - height);
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
      return { minX: -30, maxX: 30, minY: -30, maxY: 30 };
    }
    return { minX, maxX, minY, maxY };
  }

  /* ------------------------------------------------------------------------ */
  /*  Hit testing                                                             */
  /* ------------------------------------------------------------------------ */

  private findPanel(panelId: string): PatternPanel | undefined {
    return this.panels.find((panel) => panel.id === panelId);
  }

  private getSelectedPanel(): PatternPanel | undefined {
    if (!this.selectedPanelId) return undefined;
    return this.findPanel(this.selectedPanelId);
  }

  private reach(radius: number): number {
    return radius * (HIT_SCALE[this.pointerType] ?? 1);
  }

  /** Reach inside a piece: less on a small or narrow one, so that its middle stays free for moving it. */
  private reachIn(panel: PatternPanel, radius: number, sx: number, sy: number): number {
    const reach = this.reach(radius);
    const outline = this.flattenPanel(panel);
    if (!pointInPolygon(this.screenToWorld(sx, sy), outline)) return reach;
    let area = 0;
    let around = 0;
    outline.forEach((a, i) => {
      const b = outline[(i + 1) % outline.length]!;
      area += (a.x * b.y - b.x * a.y) / 2;
      around += distance(a, b);
    });
    // A quarter of the width of a strip, an eighth of the side of a square.
    return Math.min(reach, (Math.abs(area) / Math.max(around, 1e-6) / 2) * this.scale);
  }

  private hitVertex(panel: PatternPanel, sx: number, sy: number): number | null {
    if (!this.pointEditing) return null;
    let bestIndex: number | null = null;
    let bestDistance = this.reachIn(panel, VERTEX_HIT_RADIUS, sx, sy);
    for (const [i, point] of allPoints(panel).entries()) {
      const screen = this.screenOfPoint(panel, point);
      const d = Math.hypot(sx - screen.x, sy - screen.y);
      if (d <= bestDistance) {
        bestDistance = d;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  private hitHandle(
    panel: PatternPanel,
    sx: number,
    sy: number,
  ): { pointIndex: number; which: 'in' | 'out'; distance: number } | null {
    if (!this.pointEditing) return null;
    let best: { pointIndex: number; which: 'in' | 'out'; distance: number } | null = null;
    let bestDistance = this.reachIn(panel, HANDLE_HIT_RADIUS, sx, sy);
    const handles: Array<'in' | 'out'> = ['in', 'out'];

    for (const [i, point] of allPoints(panel).entries()) {
      for (const which of handles) {
        const handle = which === 'in' ? point.inHandle : point.outHandle;
        if (!handle) continue;
        const screen = this.screenOfPoint(panel, {
          x: point.x + handle.x,
          y: point.y + handle.y,
        });
        const d = Math.hypot(sx - screen.x, sy - screen.y);
        if (d <= bestDistance) {
          bestDistance = d;
          best = { pointIndex: i, which, distance: d };
        }
      }
    }
    return best;
  }

  private nearestEdgeInPanel(
    panel: PatternPanel,
    sx: number,
    sy: number,
    maxDistance: number,
  ): EdgeHit | null {
    if (panel.points.length < 2) return null;

    let best: EdgeHit | null = null;
    let bestDistance = maxDistance;

    for (const edgeIndex of allEdges(panel)) {
      const segment = this.segment(panel, edgeIndex);
      const controlLength =
        distance(segment.p0, segment.p1) +
        distance(segment.p1, segment.p2) +
        distance(segment.p2, segment.p3);
      const steps = clamp(Math.ceil((controlLength * this.scale) / 8), 10, 64);

      let previous = this.screenOf(cubicPoint(segment, 0));
      for (let step = 1; step <= steps; step += 1) {
        const current = this.screenOf(cubicPoint(segment, step / steps));
        const result = distancePointToSegment(
          sx,
          sy,
          previous.x,
          previous.y,
          current.x,
          current.y,
        );
        if (result.dist < bestDistance) {
          bestDistance = result.dist;
          best = {
            panelId: panel.id,
            edgeIndex,
            t: (step - 1 + result.u) / steps,
            distance: result.dist,
          };
        }
        previous = current;
      }
    }

    return best;
  }

  private nearestEdgeAt(
    sx: number,
    sy: number,
    maxDistance: number,
    panels = this.shownPanels,
  ): EdgeHit | null {
    let best: EdgeHit | null = null;
    let bestDistance = maxDistance;
    for (const panel of panels) {
      const hit = this.nearestEdgeInPanel(panel, sx, sy, bestDistance);
      if (hit && hit.distance < bestDistance) {
        bestDistance = hit.distance;
        best = hit;
      }
    }
    return best;
  }

  private hitPanelAt(sx: number, sy: number): PatternPanel | undefined {
    const world = this.screenToWorld(sx, sy);
    const topFirst = this.shownPanels.filter((panel) => panel.points.length >= 2).reverse();
    const around = topFirst.find((panel) => pointInPolygon(world, this.flattenPanel(panel)));
    // On an edge shared with a neighbour, stay on the piece being edited, unless the neighbour is small.
    const selected = this.getSelectedPanel();
    const reach = around ? this.reachIn(around, 6, sx, sy) : this.reach(6);
    if (selected && this.nearestEdgeInPanel(selected, sx, sy, reach)) return selected;
    return around ?? topFirst.find((panel) => this.nearestEdgeInPanel(panel, sx, sy, reach));
  }

  /* ------------------------------------------------------------------------ */
  /*  Pointer interaction                                                     */
  /* ------------------------------------------------------------------------ */

  private eventScreenPosition(event: ClientPoint): ScreenPoint {
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : this.cssWidth;
    const height = rect.height > 0 ? rect.height : this.cssHeight;
    return {
      x: ((event.clientX - rect.left) / Math.max(1, width)) * this.cssWidth,
      y: ((event.clientY - rect.top) / Math.max(1, height)) * this.cssHeight,
    };
  }

  private capturePointer(event: PointerEvent): void {
    this.activePointerId = event.pointerId;
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail if the pointer is already gone.
    }
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const action = this.pinch.down(event, this.activePointerId);
    if (action === 'ignore') return;
    if (this.activePointerId !== null) this.cancelTouchDrag();
    if (action === 'pinch') return;
    this.pointerType = event.pointerType;
    const touch = event.pointerType === 'touch';
    const position = this.eventScreenPosition(event);
    this.pressedAt = position;
    if (touch && !this.fingerEdits) {
      this.touchStart = null;
      this.pointerScreen = null;
      this.hoverEdge = null;
      this.beginPan(event, position);
      return;
    }
    this.touchStart = touch
      ? {
          panels: this.panels.map(clonePanel),
          selectedPanelId: this.selectedPanelId,
          alsoChosen: [...this.alsoChosen],
          selectedPointIndex: this.selectedPointIndex,
        }
      : null;
    this.focus();
    this.pointerScreen = position;

    if (event.button === 1 || (event.button === 0 && event.altKey)) {
      event.preventDefault();
      this.beginPan(event, position);
      return;
    }
    if (event.button !== 0) return;

    if (this.tool === 'curve' && this.grabSample(event, position)) return;
    if (touch && this.tool !== 'select') {
      this.capturePointer(event);
      this.drag = { kind: 'tap' };
      this.requestRender();
      return;
    }
    if (this.tool === 'draw') {
      this.handleDrawClick(position);
      return;
    }
    if (this.tool === 'line') {
      this.handleLineClick(position);
      return;
    }
    if (this.tool === 'curve') {
      this.handleCurveClick(position);
      this.grabSample(event, position);
      return;
    }
    if (this.tool === 'sheet' && this.outlines) {
      this.pickOutline(position);
      return;
    }
    if (this.tool === 'sheet') {
      this.addSheetLinePoint(position);
      this.capturePointer(event);
      this.drag = { kind: 'line' };
      return;
    }
    if (this.tool === 'seam') {
      this.handleSeamClick(position, event.shiftKey);
      return;
    }
    if (this.tool === 'button' || this.tool === 'knot') {
      this.handleButtonClick(position);
      return;
    }
    if (this.tool === 'pin') {
      this.addPin(position);
      return;
    }

    this.handleSelectPointerDown(event, position);
  };

  /** Undo whatever the first finger did when a second finger or the pen takes over. */
  private cancelTouchDrag(): void {
    const { drag, touchStart } = this;
    this.drag = { kind: 'none' };
    this.activePointerId = null;
    this.touchStart = null;
    this.pointerScreen = null;
    this.hoverEdge = null;
    if (touchStart) {
      if (drag.kind === 'vertex' || drag.kind === 'handle' || drag.kind === 'panel' || drag.kind === 'rotate' || drag.kind === 'scale' || drag.kind === 'mark' || drag.kind === 'button' || drag.kind === 'inner') {
        this.panels = touchStart.panels;
      } else if (drag.kind === 'sample') {
        this.curve!.samples[drag.index] = drag.start;
      }
      this.alsoChosen = touchStart.alsoChosen;
      this.selectPanel(touchStart.selectedPanelId);
      this.selectedPointIndex = touchStart.selectedPointIndex;
    }
    this.requestRender();
  }

  private beginPan(event: PointerEvent, position: ScreenPoint): void {
    this.capturePointer(event);
    this.drag = {
      kind: 'pan',
      startX: position.x,
      startY: position.y,
      panX: this.panX,
      panY: this.panY,
      moved: false,
    };
    this.canvas.style.cursor = 'grabbing';
    this.requestRender();
  }

  private hitEdgeLabel(screenX: number, screenY: number): EdgeLabelHit | null {
    const pad = this.reach(4) - 4;
    for (let i = this.edgeLabelHits.length - 1; i >= 0; i -= 1) {
      const box = this.edgeLabelHits[i];
      if (
        box &&
        screenX >= box.x - pad &&
        screenX <= box.x + box.w + pad &&
        screenY >= box.y - pad &&
        screenY <= box.y + box.h + pad
      ) {
        return box;
      }
    }
    return null;
  }

  private closeEdgeLengthEditor(): void {
    if (this.activeLengthInput) {
      this.activeLengthInput.remove();
      this.activeLengthInput = null;
    }
  }

  private openEdgeLengthEditor(hit: EdgeLabelHit): void {
    if (this.multiPiece) {
      this.openScaleToLength(hit);
      return;
    }
    this.openNumberInput(
      { x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 },
      hit.length.toFixed(1),
      'Edge length in cm',
      (length) => {
        const panel = this.findPanel(hit.panelId);
        if (length >= 0.5 && length <= 500 && panel && this.setEdgeLength(panel, hit.edgeIndex, length)) {
          this.emitChange(true);
          this.requestRender();
        }
      },
    );
  }

  private openNumberInput(
    center: ScreenPoint,
    value: string,
    label: string,
    apply: (value: number) => void,
  ): void {
    if (this.givenValue !== null) {
      apply(this.givenValue);
      return;
    }
    this.closeEdgeLengthEditor();
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.value = value;
    input.title = label;
    input.setAttribute('aria-label', label);
    const w = 88;
    const h = this.pointerType === 'mouse' ? 28 : 44;
    Object.assign(input.style, {
      position: 'absolute',
      left: `${Math.round(clamp(center.x - w / 2, 4, Math.max(4, this.cssWidth - w - 4)))}px`,
      top: `${Math.round(clamp(center.y - h / 2, 4, Math.max(4, this.cssHeight - h - 4)))}px`,
      width: `${w}px`,
      height: `${h}px`,
      padding: '0 6px',
      borderRadius: '8px',
      border: '1.5px solid var(--accent)',
      background: 'var(--surface)',
      color: 'var(--text)',
      font: this.uiFont(15, 600),
      textAlign: 'center',
      outline: 'none',
      zIndex: '20',
      boxSizing: 'border-box',
      boxShadow: 'var(--shadow)',
    });

    let finished = false;
    const commit = () => {
      if (finished) return;
      finished = true;
      const parsed = Number.parseFloat(input.value.trim().replace(',', '.'));
      this.closeEdgeLengthEditor();
      // The value shown is rounded, so leaving it as it was must not change anything.
      if (Number.isFinite(parsed) && input.value !== value) apply(parsed);
      this.canvas.focus({ preventScroll: true });
    };
    const cancel = () => {
      if (finished) return;
      finished = true;
      this.closeEdgeLengthEditor();
      this.canvas.focus({ preventScroll: true });
    };

    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        commit();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        cancel();
      }
    });
    input.addEventListener('blur', commit);
    input.addEventListener('pointerdown', (ev) => ev.stopPropagation());

    this.container.appendChild(input);
    this.activeLengthInput = input;
    input.focus();
    input.select();
  }

  private setEdgeLength(panel: PatternPanel, edgeIndex: number, targetLen: number): boolean {
    const i0 = edgeIndex;
    const i1 = edgeEnd(panel, edgeIndex);
    const [a, b] = this.edgeEnds(panel, edgeIndex) ?? [];
    if (i1 === null || !a || !b) return false;

    const curLen = this.edgeLength(panel, edgeIndex);
    if (!(curLen > 1e-4)) return false;
    const ratio = targetLen / curLen;
    if (Math.abs(ratio - 1) < 1e-4) return false;

    const axisX = this.panelSymmetryAxisX(panel);
    const mirrorEdge = this.symmetryMode ? this.findMirrorEdgeIndex(panel, edgeIndex) : null;

    // If this edge is centered symmetrically across the axis (e.g. waist or hem), scale both ends around midpoint
    const symmetricHorizontal =
      Math.abs((a.x + b.x) * 0.5 - axisX) < 0.35 &&
      Math.abs(a.y - b.y) < 0.35 &&
      Math.abs(b.x - a.x) > 0.5;
    if (symmetricHorizontal) {
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      a.x = roundCm(mx + (a.x - mx) * ratio);
      a.y = roundCm(my + (a.y - my) * ratio);
      b.x = roundCm(mx + (b.x - mx) * ratio);
      b.y = roundCm(my + (b.y - my) * ratio);
    } else {
      const mirrorIdx = this.symmetryMode ? this.findMirrorPointIndex(panel, i1) : null;
      b.x = roundCm(a.x + (b.x - a.x) * ratio);
      b.y = roundCm(a.y + (b.y - a.y) * ratio);
      if (mirrorIdx !== null && mirrorIdx !== i0) {
        const m = allPoints(panel)[mirrorIdx];
        if (m) {
          m.x = roundCm(2 * axisX - b.x);
          m.y = b.y;
        }
      }
    }

    if (a.outHandle) {
      a.outHandle = { x: a.outHandle.x * ratio, y: a.outHandle.y * ratio };
      releaseSymmetric(a);
    }
    if (b.inHandle) {
      b.inHandle = { x: b.inHandle.x * ratio, y: b.inHandle.y * ratio };
      releaseSymmetric(b);
    }

    if (mirrorEdge !== null && mirrorEdge !== i0) {
      const [ma, mb] = this.edgeEnds(panel, mirrorEdge) ?? [];
      if (ma && mb) {
        if (b.inHandle) ma.outHandle = { x: -b.inHandle.x, y: b.inHandle.y };
        if (a.outHandle) mb.inHandle = { x: -a.outHandle.x, y: a.outHandle.y };
        releaseSymmetric(ma);
        releaseSymmetric(mb);
      }
    }
    return true;
  }

  private handleSelectPointerDown(event: PointerEvent, position: ScreenPoint): void {
    if (event.shiftKey && !this.multiPiece && this.hitPanelAt(position.x, position.y)) this.setMultiPiece(true);
    // While choosing several pieces, taps only choose; points and edges are left alone.
    const selected = this.multiPiece ? undefined : this.getSelectedPanel();

    if (selected) {
      const vertexIndex = this.hitVertex(selected, position.x, position.y);
      const points = allPoints(selected);
      const vertex = vertexIndex === null ? undefined : points[vertexIndex];
      const vertexScreen = vertex && this.screenOfPoint(selected, vertex);
      const handle = this.hitHandle(selected, position.x, position.y);
      if (
        handle &&
        (!vertexScreen ||
          handle.distance < Math.hypot(position.x - vertexScreen.x, position.y - vertexScreen.y))
      ) {
        const point = points[handle.pointIndex];
        const source = handle.which === 'in' ? point?.inHandle : point?.outHandle;
        if (point && source) {
          const world = this.screenToWorld(position.x, position.y);
          const handleWorld = {
            x: point.x + selected.canvasOffset.x + source.x,
            y: point.y + selected.canvasOffset.y + source.y,
          };
          this.selectedPointIndex = handle.pointIndex;
          this.selectedEdge = null;
          this.capturePointer(event);
          this.drag = {
            kind: 'handle',
            panelId: selected.id,
            pointIndex: handle.pointIndex,
            mirrorPointIndex: this.symmetryMode
              ? this.findMirrorPointIndex(selected, handle.pointIndex)
              : null,
            symmetryAxisX: this.panelSymmetryAxisX(selected),
            which: handle.which,
            grabDX: world.x - handleWorld.x,
            grabDY: world.y - handleWorld.y,
            moved: false,
          };
          this.canvas.style.cursor = 'grabbing';
          this.requestRender();
          return;
        }
      }

      if (vertexIndex !== null) {
        const point = points[vertexIndex];
        if (point) {
          this.selectedPointIndex = vertexIndex;
          this.selectedEdge = null;
          this.selectedMark = null;
          const world = this.screenToWorld(position.x, position.y);
          const pointWorld = this.worldOfPoint(selected, point);
          this.capturePointer(event);
          this.drag = {
            kind: 'vertex',
            panelId: selected.id,
            pointIndex: vertexIndex,
            mirrorPointIndex: this.symmetryMode
              ? this.findMirrorPointIndex(selected, vertexIndex)
              : null,
            symmetryAxisX: this.panelSymmetryAxisX(selected),
            grabDX: world.x - pointWorld.x,
            grabDY: world.y - pointWorld.y,
            moved: false,
          };
          this.canvas.style.cursor = 'grabbing';
          this.requestRender();
          return;
        }
      }
    }

    this.selectedButton = null;
    const button = selected && this.hitButton(position, [selected])?.button;
    if (selected && button) {
      this.selectedPointIndex = null;
      this.selectedEdge = null;
      this.selectedMark = null;
      this.selectedButton = button.id;
      const world = this.screenToWorld(position.x, position.y);
      const at = this.worldOfPoint(selected, button.at);
      this.capturePointer(event);
      this.drag = { kind: 'button', id: button.id, grab: { x: at.x - world.x, y: at.y - world.y }, moved: false };
      this.canvas.style.cursor = 'grabbing';
      this.requestRender();
      return;
    }

    const mark = selected && this.hitMark(position);
    if (selected && mark) {
      const { handle, at } = mark;
      this.selectedPointIndex = null;
      this.selectedEdge = null;
      this.selectedMark = handle.part === 'grain' ? null : { kind: handle.kind, edge: handle.edge, index: handle.index };
      const world = this.screenToWorld(position.x, position.y);
      const atWorld = this.worldOfPoint(selected, at);
      this.capturePointer(event);
      this.drag = { kind: 'mark', handle, grab: { x: atWorld.x - world.x, y: atWorld.y - world.y }, moved: false };
      this.canvas.style.cursor = 'grabbing';
      this.requestRender();
      return;
    }

    if (selected && this.grabInnerLine(event, position, selected)) return;

    const handle = this.hitTransformHandle(position);
    if (handle) {
      const world = this.screenToWorld(position.x, position.y);
      const start = this.startTransform();
      this.capturePointer(event);
      this.drag = {
        ...start,
        kind: handle,
        from: { x: world.x - start.pivot.x, y: world.y - start.pivot.y },
        angle: 0,
        scale: 1,
        moved: false,
      };
      this.canvas.style.cursor = 'grabbing';
      this.requestRender();
      return;
    }

    const labelHit = this.hitEdgeLabel(position.x, position.y);
    if (labelHit) {
      event.preventDefault();
      if (event.pointerType === 'touch') {
        this.capturePointer(event);
        this.drag = { kind: 'tap', label: labelHit };
      } else {
        this.openEdgeLengthEditor(labelHit);
      }
      return;
    }

    this.selectedPointIndex = null;
    this.selectedEdge = null;
    this.selectedMark = null;
    const panel = this.hitPanelAt(position.x, position.y);
    if (panel) {
      const tapRemoves = this.multiPiece && this.isChosen(panel);
      const tapPicksEdge = !this.multiPiece && this.selectedPanelId === panel.id;
      if (!this.multiPiece || !this.selectedPanelId) this.selectPanel(panel.id);
      else if (!tapRemoves) this.alsoChosen.push(panel.id);
      const world = this.screenToWorld(position.x, position.y);
      this.capturePointer(event);
      this.drag = {
        kind: 'panel',
        panelId: panel.id,
        startWorld: world,
        startOffsets: new Map(this.chosenPanels().map((p) => [p.id, p.canvasOffset])),
        tapRemoves,
        tapPicksEdge,
        moved: false,
      };
      this.canvas.style.cursor = 'grabbing';
      this.requestRender();
      return;
    }

    if (!this.multiPiece) {
      this.selectPanel(null);
    }
    this.beginPan(event, position);
  }

  private handleDrawClick(position: ScreenPoint): void {
    const world = this.snapDraft(position) ?? this.screenToWorld(position.x, position.y);
    const rounded: Vec2 = { x: roundCm(world.x), y: roundCm(world.y) };
    const first = this.draftPoints[0];
    const firstScreen = first ? this.screenOf(first) : null;

    if (this.symmetryMode && first) {
      const axisScreenX = this.worldToScreenX(first.x);
      if (this.draftPoints.length >= 2 && Math.abs(position.x - axisScreenX) <= this.reach(10)) {
        const endPt: Vec2 = { x: first.x, y: rounded.y };
        const last = this.draftPoints[this.draftPoints.length - 1];
        if (!last || distance(last, endPt) >= 0.05) {
          this.draftPoints.push(endPt);
        }
        this.closeDraftAsPanel();
        return;
      }
    }

    if (
      !this.symmetryMode &&
      firstScreen &&
      this.draftPoints.length >= 3 &&
      Math.hypot(position.x - firstScreen.x, position.y - firstScreen.y) <= this.reach(10)
    ) {
      this.closeDraftAsPanel();
      return;
    }

    if (
      firstScreen &&
      this.draftPoints.length < 3 &&
      Math.hypot(position.x - firstScreen.x, position.y - firstScreen.y) <= 5
    ) {
      return;
    }

    const last = this.draftPoints[this.draftPoints.length - 1];
    if (last && distance(last, rounded) < 0.05) return;

    this.draftPoints.push(rounded);
    this.requestRender();
  }

  /** The first point chooses the piece; points beside it end up on its outline. */
  private handleLineClick(position: ScreenPoint): void {
    if (this.draftPoints.length === 0) {
      const { x, y } = position;
      const hit = this.hitPanelAt(x, y) ?? this.findPanel(this.nearestEdgeAt(x, y, this.reach(EDGE_HIT_RADIUS))?.panelId ?? '');
      if (!hit) return;
      this.selectPanel(hit.id);
    }
    const panel = this.getSelectedPanel();
    if (!panel) return;
    const first = this.draftPoints[0] && this.screenOf(this.draftPoints[0]);
    if (first && this.draftPoints.length >= 3 && Math.hypot(position.x - first.x, position.y - first.y) <= this.reach(10)) {
      this.finishInnerLine(true);
      return;
    }

    const snap = this.snapDraft(position);
    let point: Vec2 = snap ?? this.screenToWorld(position.x, position.y);
    if (!snap?.onPoint) point = { x: roundCm(point.x), y: roundCm(point.y) };
    if (!pointInPolygon(point, this.flattenPanel(panel))) point = this.onOutline(panel, point) ?? point;
    if (this.draftPoints.some((p) => distance(p, point) < 0.05)) return;
    this.draftPoints.push({ x: point.x, y: point.y });
    this.requestRender();
  }

  /** The nearest place on the outline of a piece, on the table, if there is one within `reach` pixels. */
  private onOutline(panel: PatternPanel, point: Vec2, reach = Infinity): Vec2 | null {
    const { x, y } = this.screenOf(point);
    const edge = this.nearestEdgeInPanel({ ...panel, lines: undefined }, x, y, reach);
    return edge && cubicPoint(this.segment(panel, edge.edgeIndex), edge.t);
  }

  private finishInnerLine(closed: boolean): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    // An end close to the edge goes onto it, so that the line can cut the piece in two.
    const last = this.draftPoints.length - 1;
    if (!closed) this.draftPoints = this.draftPoints.map((p, i) => (0 < i && i < last ? p : this.onOutline(panel, p, this.reach(LINE_STICK_RADIUS)) ?? p));
    const { x, y } = panel.canvasOffset;
    const line: InnerLine = { points: this.draftPoints.map((p) => ({ x: p.x - x, y: p.y - y })) };
    if (closed) line.closed = true;
    this.draftPoints = [];
    this.addInnerLine(panel, line);
  }

  /** Add a line to the piece and select it; with symmetry on, the other half gets one too. */
  private addInnerLine(panel: PatternPanel, line: InnerLine): void {
    const added = [line];
    const axisX = this.panelSymmetryAxisX(panel);
    const sides = line.points.map((p) => p.x - axisX);
    if (this.symmetryMode && (sides.every((s) => s > -0.15) || sides.every((s) => s < 0.15))) {
      added.push({ ...line, points: mirrorPoints(line.points, axisX) });
    }
    const edgeIndex = allPoints(panel).length;
    setLines(panel, [...(panel.lines ?? []), ...added]);
    this.emitChange(true);
    this.callbacks.onToolDone();
    this.selectedPointIndex = null;
    this.selectedEdge = { panelId: panel.id, edgeIndex, t: 0.5, distance: 0, count: allPoints(panel).length };
    this.requestRender();
  }

  /** The lines of a piece that are really cut out, with their shape. */
  private openHoles(panel: PatternPanel): Map<InnerLine, Vec2[]> {
    if (!panel.lines?.some((line) => line.cut && line.closed)) return new Map();
    return openHoles(panel, samplePanelOutline({ ...panel, lines: undefined }, 1).pts);
  }

  /** Both sides of a dart need the same points, so none can be added or deleted. */
  private canChangePoints(panel: PatternPanel, point: number): boolean {
    return placeOf(panel, point)?.line?.cut !== 'dart';
  }

  /** The line that the selected edge is on, and with symmetry on its mirror image. */
  private pickedLines(): InnerLine[] {
    const panel = this.getSelectedPanel();
    const edge = this.pickedEdge();
    const place = panel && edge && placeOf(panel, edge.edgeIndex);
    if (!panel || !place?.line) return [];
    const mirror = this.symmetryMode ? this.findMirrorEdgeIndex(panel, edge!.edgeIndex) : null;
    const other = mirror === null ? undefined : placeOf(panel, mirror)?.line;
    return other && other !== place.line && other.points.length === place.points.length ? [place.line, other] : [place.line];
  }

  /** The same, if it is closed. */
  private pickedShapes(): InnerLine[] {
    return this.pickedLines().filter((line) => line.closed);
  }

  private openLineContext(): EditorContext['openLine'] {
    const [line] = this.pickedLines();
    if (!line || line.closed) return null;
    const panel = this.getSelectedPanel()!;
    return { problem: cutProblem(panel, line), slit: line.cut === 'slit', slitProblem: slitProblem(panel, this.seams, line) };
  }

  /** Cut the selected piece in two along the selected line, and with symmetry on along its mirror image too. */
  public cutAlongLine(sew: boolean): void {
    const id = this.selectedPanelId;
    for (const line of this.pickedLines()) {
      const panel = this.panels.find((p) => p.lines?.includes(line));
      const cut = panel && cutPiece({ panels: this.panels, seams: this.seams }, panel, line, sew, makeId);
      if (!cut) continue;
      this.panels = cut.panels;
      this.seams = cut.seams;
    }
    this.selectedPanelId = id;
    this.selectedPointIndex = null;
    this.selectedEdge = null;
    this.hoverEdge = null;
    this.emitChange(true);
    this.requestRender();
  }

  private shapeContext(): EditorContext['shape'] {
    const [line] = this.pickedShapes();
    if (!line) return null;
    const { width, length } = canSewShut(line) ? dartSize(line.points) : { width: 0, length: 0 };
    return {
      cut: line.cut ?? null,
      canSew: canSewShut(line),
      blocked: !!line.cut && !this.openHoles(this.getSelectedPanel()!).has(line),
      width: width.toFixed(1),
      length: length.toFixed(1),
    };
  }

  /** Cut the selected shape out, as a hole or a dart, or open the selected line as a slit, or make it a plain line again. */
  public setLineCut(cut: InnerLine['cut'] | null): void {
    for (const line of this.pickedLines()) {
      if (cut) line.cut = cut;
      else delete line.cut;
    }
    this.emitChange(true);
    this.requestRender();
  }

  /** Add an upright dart with a point at both ends in the middle of the piece, or with symmetry on one in each half. */
  public addInnerDart(): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    const world = this.panelCentroidWorld(panel);
    const { minX, maxX, minY, maxY } = this.boundsOf(panel.points);
    const middle = { x: world.x - panel.canvasOffset.x, y: world.y - panel.canvasOffset.y };
    if (this.symmetryMode) middle.x = this.panelSymmetryAxisX(panel) + (maxX - minX) / 4;
    const { width, length } = NEW_INNER_DART;
    const dart = newDart(middle, Math.min(width, (maxX - minX) / 8), Math.min(length, (maxY - minY) / 2));
    this.addInnerLine(panel, dart);
  }

  public editInnerDart(part: 'width' | 'length'): void {
    const panel = this.getSelectedPanel();
    const shapes = this.pickedShapes();
    if (!panel || !shapes[0]) return;
    this.openNumberInput(
      this.screenOfPoint(panel, polygonCentroid(shapes[0].points)),
      dartSize(shapes[0].points)[part].toFixed(1),
      part === 'width' ? 'Widest part of the dart in cm' : 'Length of the dart in cm, from tip to tip',
      (value) => {
        if (value < 0.1 || value > 200) return;
        for (const line of shapes) line.points = resizeDart(line.points, { [part]: value });
        this.emitChange(true);
        this.requestRender();
      },
    );
  }

  /** Delete the whole inner line that the selected point or edge is on. */
  public deleteInnerLine(): boolean {
    const panel = this.tool === 'select' ? this.getSelectedPanel() : undefined;
    const picked = this.selectedPointIndex ?? this.pickedEdge()?.edgeIndex;
    const place = panel && picked !== undefined ? placeOf(panel, picked) : null;
    if (!panel || !place?.line) return false;
    const mirror = this.symmetryMode ? this.findMirrorPointIndex(panel, place.start) : null;
    const other = mirror === null ? null : placeOf(panel, mirror);
    for (const line of new Set([place.line, other?.line])) {
      const first = line && allPoints(panel).indexOf(line.points[0]!);
      if (first === undefined) continue;
      const count = line!.points.length;
      const old = rememberPoints(panel);
      setLines(panel, panel.lines!.filter((l) => l !== line));
      this.seams = remapEdges({ panels: this.panels, seams: this.seams }, panel, old, (edge) => (edge < first ? [edge] : edge < first + count ? [] : [edge - count]));
    }
    this.selectedPointIndex = null;
    this.selectedEdge = null;
    this.emitChange(true);
    this.requestRender();
    return true;
  }

  /** Start dragging the selected inner line as a whole. */
  private grabInnerLine(event: PointerEvent, position: ScreenPoint, panel: PatternPanel): boolean {
    const picked = this.pickedEdge();
    const place = picked && placeOf(panel, picked.edgeIndex);
    const hit = place?.line && this.nearestEdgeInPanel(panel, position.x, position.y, this.reach(EDGE_HIT_RADIUS));
    if (!place || !hit || placeOf(panel, hit.edgeIndex)?.line !== place.line) return false;
    this.selectedEdge = { ...hit, count: allPoints(panel).length };
    const { start, points } = place;
    this.capturePointer(event);
    this.drag = {
      kind: 'inner',
      start,
      points: points.map(({ x, y }) => ({ x, y })),
      mirrors: points.map((_, i) => (this.symmetryMode ? this.findMirrorPointIndex(panel, start + i) : null)),
      startWorld: this.screenToWorld(position.x, position.y),
      moved: false,
    };
    this.canvas.style.cursor = 'grabbing';
    this.requestRender();
    return true;
  }

  private dragInnerLine({ start, points, mirrors, startWorld }: InnerDrag, position: ScreenPoint): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    const all = allPoints(panel);
    const world = this.screenToWorld(position.x, position.y);
    const move = { x: world.x - startWorld.x, y: world.y - startWorld.y };
    // The first point snaps, and the others follow.
    const first = this.worldOfPoint(panel, points[0]!);
    const target = { x: first.x + move.x, y: first.y + move.y };
    const align = panel.points.map((p) => this.worldOfPoint(panel, p));
    this.snap = this.snapWorld(target, align, [panel.id, panel.mirrorId], panel);
    if (this.snap) {
      move.x = this.snap.x - first.x;
      move.y = this.snap.y - first.y;
    }
    // A line that is its own mirror image only moves up and down.
    if (mirrors.some((m) => m !== null && m >= start && m < start + points.length)) move.x = 0;
    const axisX = this.panelSymmetryAxisX(panel);
    points.forEach((p, i) => {
      const point = all[start + i]!;
      point.x = p.x + move.x;
      point.y = p.y + move.y;
      const mirror = mirrors[i] === null ? undefined : all[mirrors[i]!];
      if (!mirror || mirrors[i]! >= start && mirrors[i]! < start + points.length) return;
      mirror.x = 2 * axisX - point.x;
      mirror.y = point.y;
    });
    this.syncSelectedTwin();
  }

  /* ------------------------------------------------------------------------ */
  /*  Buttons, zippers, ties and pins                                         */
  /* ------------------------------------------------------------------------ */

  private hitButton(position: ScreenPoint, panels = this.shownPanels, pins = true): { panel: PatternPanel; button: ButtonMark } | null {
    let best: { panel: PatternPanel; button: ButtonMark } | null = null;
    let bestDistance = Infinity;
    for (const panel of panels) {
      for (const button of panel.buttons ?? []) {
        if (button.kind === 'pin' && !pins) continue;
        if ((this.tool === 'button' || this.tool === 'knot') && (button.kind === 'knot') !== (this.tool === 'knot')) continue;
        const { x, y } = this.screenOfPoint(panel, button.at);
        const d = Math.hypot(position.x - x, position.y - y);
        if (d > Math.max(this.reach(VERTEX_HIT_RADIUS), (button.size / 2) * this.scale) || d >= bestDistance) continue;
        bestDistance = d;
        best = { panel, button };
      }
    }
    return best;
  }

  /** Whether there is cloth at this point of the piece. */
  private isOnCloth(panel: PatternPanel, at: Vec2): boolean {
    return (
      pointInPolygon(this.worldOfPoint(panel, at), this.flattenPanel(panel)) &&
      ![...this.openHoles(panel).values()].some((hole) => pointInPolygon(at, hole))
    );
  }

  /** Where the partner of the started button belongs on its linked mirrored piece, in that piece's coordinates. */
  private matchingSpot(): { panel: PatternPanel; at: Vec2 } | null {
    const panel = this.buttonStart && this.findPanel(this.buttonStart.panelId);
    const twin = findTwin(this.panels, panel ?? undefined);
    if (!panel || !twin) return null;
    const [at] = turnPoints(flipPoints([this.buttonStart!.at]), panel.mirrorTurn ?? 0);
    return { panel: twin, at: at! };
  }

  /** The first tap chooses or places a button, the second its buttonhole. Two knots are paired in the same way. */
  private handleButtonClick(position: ScreenPoint): void {
    const start = this.buttonStart;
    let target: NonNullable<typeof start> | null = null;
    const hit = this.hitButton(position, this.shownPanels, false);
    const match = this.tool === 'button' ? this.matchingSpot() : null;
    const matchScreen = match && this.screenOfPoint(match.panel, match.at);
    if (hit) target = { panelId: hit.panel.id, at: hit.button.at, button: hit.button };
    else if (match && matchScreen && Math.hypot(position.x - matchScreen.x, position.y - matchScreen.y) <= this.reach(14)) {
      target = { panelId: match.panel.id, at: match.at };
    } else {
      const panel = this.hitPanelAt(position.x, position.y);
      const at = panel && this.buttonSpot(panel, this.screenToWorld(position.x, position.y));
      if (panel && at) target = { panelId: panel.id, at };
    }
    if (!target) return;
    if (!start) this.buttonStart = target;
    else if (start.button && start.button === target.button) this.buttonStart = null;
    else if (this.tool === 'knot') this.pairKnots(start, target);
    else this.pairButtons(start, target);
    this.requestRender();
  }

  /** Put a pin on the piece, unless there is one already. */
  private addPin(position: ScreenPoint): void {
    const panel = this.hitPanelAt(position.x, position.y);
    if (!panel || this.hitButton(position, [panel])?.button.kind === 'pin') return;
    const at = this.buttonSpot(panel, this.screenToWorld(position.x, position.y));
    if (!at) return;
    setButtons(panel, [...(panel.buttons ?? []), { id: makeId('pin'), kind: 'pin', at, size: BUTTON_SIZE }]);
    this.emitChange(true);
    this.requestRender();
  }

  /** `world` as a spot on the piece, snapped if that is on, or null if there is no cloth. */
  private buttonSpot(panel: PatternPanel, world: Vec2, skip?: ButtonMark): Vec2 | null {
    const align = [...(panel.buttons ?? []).filter((b) => b !== skip).map((b) => b.at), ...panel.points];
    this.snap = this.snapWorld(world, align.map((p) => this.worldOfPoint(panel, p)), [panel.id, panel.mirrorId], panel);
    const { x, y } = this.snap ?? world;
    const at = { x: x - panel.canvasOffset.x, y: y - panel.canvasOffset.y };
    return this.isOnCloth(panel, at) ? at : null;
  }

  private pairKnots(...ends: { panelId: string; at: Vec2; button?: ButtonMark }[]): void {
    const size = fastenings(this.panels).filter(({ button }) => button.kind === 'knot').at(-1)?.button.size ?? KNOT_SIZE;
    const [first, second] = ends.map(({ panelId, at, button }) => {
      if (button) return button;
      const made: ButtonMark = { id: makeId('knot'), kind: 'knot', at: { x: at.x, y: at.y }, size };
      const panel = this.findPanel(panelId)!;
      setButtons(panel, [...(panel.buttons ?? []), made]);
      return made;
    }) as [ButtonMark, ButtonMark];
    // Each knot has one partner.
    for (const other of this.panels.flatMap((p) => p.buttons ?? [])) {
      if (other !== first && other !== second && other.hole !== first.id && other.hole !== second.id) continue;
      delete other.hole;
      delete other.open;
    }
    first.hole = second.id;
    this.buttonStart = null;
    this.emitChange(true);
  }

  private pairButtons(start: { panelId: string; at: Vec2; button?: ButtonMark }, end: typeof start): void {
    const kind = start.button?.kind ?? 'button';
    const mark = ({ panelId, at, button }: typeof start, wanted: ButtonMark['kind'], size: number): ButtonMark => {
      if (button) {
        if (button.kind !== wanted) {
          button.kind = wanted;
          delete button.hole;
          delete button.open;
        }
        return button;
      }
      const made: ButtonMark = { id: makeId('button'), kind: wanted, at: { x: at.x, y: at.y }, size };
      const panel = this.findPanel(panelId)!;
      setButtons(panel, [...(panel.buttons ?? []), made]);
      return made;
    };
    // A new row of buttons takes the size of the last pair.
    const last = fastenings(this.panels).filter(({ button }) => button.kind === 'button').at(-1);
    const size = start.button?.kind === 'hole' ? start.button.size - HOLE_EXTRA : (start.button?.size ?? last?.button.size ?? BUTTON_SIZE);
    const [buttonEnd, holeEnd] = kind === 'button' ? [start, end] : [end, start];
    const button = mark(buttonEnd, 'button', Math.max(size, 0.3));
    const isNew = !holeEnd.button;
    const hole = mark(holeEnd, 'hole', button.size + HOLE_EXTRA);
    if (isNew && last?.hole.along) hole.along = true;
    for (const other of this.panels.flatMap((p) => p.buttons ?? [])) {
      if (other.hole !== hole.id) continue;
      delete other.hole;
      delete other.open;
    }
    button.hole = hole.id;
    delete button.open;
    this.buttonStart = null;
    this.emitChange(true);
  }

  private dragButton({ id, grab }: ButtonDrag, position: ScreenPoint): void {
    const panel = this.getSelectedPanel();
    const button = panel?.buttons?.find((b) => b.id === id);
    if (!panel || !button) return;
    const world = this.screenToWorld(position.x, position.y);
    const at = this.buttonSpot(panel, { x: world.x + grab.x, y: world.y + grab.y }, button);
    if (at) button.at = at;
  }

  private pickedButton(): ButtonMark | undefined {
    if (this.tool !== 'select' || !this.selectedButton) return undefined;
    return this.getSelectedPanel()?.buttons?.find((b) => b.id === this.selectedButton);
  }

  private pickedFastening() {
    const picked = this.pickedButton();
    return picked && fastenings(this.panels).find((f) => f.button === picked || f.hole === picked);
  }

  private buttonContext(): EditorContext['button'] {
    const picked = this.pickedButton();
    if (!picked) return null;
    const pair = this.pickedFastening();
    return {
      kind: picked.kind,
      size: picked.size.toFixed(1),
      along: !!picked.along,
      open: pair ? !!pair.button.open : null,
      outside: !this.isOnCloth(this.getSelectedPanel()!, picked.at),
    };
  }

  /** The seams on the picked edge or edges. */
  private seamsAtPick(): Seam[] {
    if (this.tool === 'seam') return this.pickedSeams();
    const edge = this.pickedEdge();
    if (!edge) return [];
    return this.seamsOn(edge.panelId, [edge.edgeIndex]);
  }

  /** The seams that cover any of these edges of a piece. */
  private seamsOn(panelId: string, edges: number[]): Seam[] {
    const panel = this.findPanel(panelId);
    if (!panel) return [];
    return this.seams.filter((seam) => seamEdges(seam, panel).some((edge) => edges.includes(edge)));
  }

  private pickedZips(): Seam[] {
    return this.seamsAtPick().filter((seam) => seam.zip);
  }

  private zipLength(seam: Seam): number {
    const panel = this.findPanel(seam.panelA);
    return panel ? edgeRun(panel, seam.edgeA, seam.countA).reduce((sum, edge) => sum + this.edgeLength(panel, edge), 0) : 0;
  }

  private zipContext(): EditorContext['zip'] {
    const [seam] = this.pickedZips();
    return seam ? { open: !!seam.open, opening: (seam.zip!.opening * this.zipLength(seam)).toFixed(1) } : null;
  }

  private emitSeamChange(needsRemesh: true | 'closures'): void {
    const picked = this.pendingSeam;
    this.emitChange(needsRemesh);
    this.pendingSeam = picked; // emitting clears it; keep the edge picked for the next change
    this.requestRender();
  }

  /** Turn the picked seams into zippers, or back into plain seams. A zipper opens from its higher end on the body. */
  public toggleZip(): void {
    const on = this.pickedZips().length === 0;
    for (const seam of this.seamsAtPick()) {
      setOpen(seam, false);
      delete seam.zip;
      const panel = this.findPanel(seam.panelA);
      const run = panel ? edgeRun(panel, seam.edgeA, seam.countA) : [];
      if (!on || !panel || run.length === 0) continue;
      const [a, b] = alongRun(bodyPiece(panel), run, 2).map((p) => this.mapPoint3D(panel, p).y) as [number, number];
      seam.zip = { from: a > b ? 'start' : 'end', opening: 1 };
    }
    this.emitSeamChange(true);
  }

  public turnZip(): void {
    for (const seam of this.pickedZips()) {
      seam.zip = { ...seam.zip!, from: seam.zip!.from === 'start' ? 'end' : 'start' };
    }
    this.emitSeamChange('closures');
  }

  public editZipOpening(): void {
    const [seam] = this.pickedZips();
    const panel = seam && this.findPanel(seam.panelA);
    if (!seam || !panel) return;
    const picked = this.pendingSeam;
    this.openNumberInput(
      this.screenOf(cubicPoint(this.segment(panel, seam.edgeA), 0.5)),
      (seam.zip!.opening * this.zipLength(seam)).toFixed(1),
      'How far the zipper is open, in cm',
      (length) => {
        if (length < 0) return;
        this.pendingSeam = picked;
        for (const zipped of this.pickedZips()) {
          if (length > 0) zipped.zip = { ...zipped.zip!, opening: Math.min(1, length / (this.zipLength(zipped) || 1)) };
          setOpen(zipped, length > 0);
        }
        this.emitSeamChange('closures');
      },
    );
  }

  /** Open the picked button or zipper, or close it. */
  public toggleOpen(): void {
    const pair = this.pickedFastening();
    if (pair) setOpen(pair.button, !pair.button.open);
    const zips = pair ? [] : this.pickedZips();
    for (const seam of zips) setOpen(seam, !zips[0]!.open);
    if (pair) this.emitChange('closures');
    else this.emitSeamChange('closures');
    this.requestRender();
  }

  public editButtonSize(): void {
    const panel = this.getSelectedPanel();
    const picked = this.pickedButton();
    if (!panel || !picked) return;
    const pair = this.pickedFastening();
    this.openNumberInput(
      this.screenOfPoint(panel, picked.at),
      picked.size.toFixed(1),
      {
        button: 'Diameter of the button in cm; its buttonhole follows',
        hole: 'Length of the buttonhole in cm',
        knot: 'Width of the knot in cm, only for looks',
        pin: '',
      }[picked.kind],
      (size) => {
        if (size < 0.3 || size > MAX_BUTTON) return;
        picked.size = size;
        if (pair && picked.kind === 'knot') pair.button.size = pair.hole.size = size;
        else if (pair && picked === pair.button) pair.hole.size = size + HOLE_EXTRA;
        this.emitChange(true);
        this.requestRender();
      },
    );
  }

  public turnButtonhole(): void {
    const picked = this.pickedButton();
    if (!picked) return;
    if (picked.along) delete picked.along;
    else picked.along = true;
    this.emitChange(true);
    this.requestRender();
  }

  /** Delete the picked button together with its buttonhole, or the other way round, or both knots of a pair. */
  public deleteSelectedButton(): boolean {
    const picked = this.pickedButton();
    if (!picked) return false;
    const pair = this.pickedFastening();
    const gone = pair ? [pair.button, pair.hole] : [picked];
    for (const panel of this.panels) setButtons(panel, panel.buttons?.filter((b) => !gone.includes(b)));
    this.selectedButton = null;
    this.emitChange(true);
    this.requestRender();
    return true;
  }

  private drawButtons(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.lineCap = 'round';
    const pairs = fastenings(this.shownPanels);
    for (const { button, buttonPanel, hole, holePanel } of pairs) {
      ctx.strokeStyle = themeValue('draft-outline');
      ctx.globalAlpha = button.open ? 0.25 : 0.6;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 5]);
      tracePolyline(ctx, [this.screenOfPoint(buttonPanel, button.at), this.screenOfPoint(holePanel, hole.at)], false);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    const closed = new Set(pairs.flatMap((f) => (f.button.open ? [] : [f.button, f.hole])));
    for (const panel of this.shownPanels) {
      for (const button of panel.buttons ?? []) {
        const at = this.screenOfPoint(panel, button.at);
        const picked = this.pickedButton() === button || this.buttonStart?.button === button;
        ctx.strokeStyle = themeValue(picked ? 'draft-point-active' : this.isChosen(panel) ? 'draft-outline-active' : 'draft-outline');
        ctx.lineWidth = picked ? 2.5 : 1.5;
        const size = button.kind === 'pin' ? Math.max(button.size, MIN_PIN / this.scale) : button.size;
        for (const { points, closed: loop, solid } of buttonShape({ ...button, size }, grainOf(panel), !!button.along)) {
          tracePolyline(ctx, points.map((p) => this.screenOfPoint(panel, p)), !!loop);
          if (loop) {
            if (solid) ctx.fillStyle = ctx.strokeStyle;
            else ctx.fillStyle = closed.has(button) ? themeValue('draft-label-border') : themeValue('draft-bg');
            ctx.fill();
          }
          ctx.stroke();
        }
        if (!picked) continue;
        ctx.beginPath();
        ctx.arc(at.x, at.y, Math.max(9, (size / 2) * this.scale + 5), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    this.drawButtonStart(ctx);
    ctx.restore();
  }

  /** The started button, a line to the pointer, and where its partner would match on a linked piece. */
  private drawButtonStart(ctx: CanvasRenderingContext2D): void {
    const panel = this.buttonStart && this.findPanel(this.buttonStart.panelId);
    if (!panel) return;
    const at = this.screenOfPoint(panel, this.buttonStart!.at);
    ctx.strokeStyle = themeValue('draft-pick');
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(at.x, at.y, Math.max(5, (BUTTON_SIZE / 2) * this.scale), 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([3, 5]);
    ctx.lineWidth = 1;
    const match = this.tool === 'button' ? this.matchingSpot() : null;
    if (match) {
      const spot = this.screenOfPoint(match.panel, match.at);
      ctx.beginPath();
      ctx.arc(spot.x, spot.y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (this.pointerScreen) {
      tracePolyline(ctx, [at, this.pointerScreen], false);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  /** Teeth along one side of a zipper, faint where it is open, and its slider. */
  private drawZip(ctx: CanvasRenderingContext2D, panel: PatternPanel, run: number[], seam: Seam, backwards: boolean): void {
    const corners = runCorners(panel, run);
    run.forEach((edge, i) => this.drawZipEdge(ctx, panel, edge, seam, backwards, corners[i]!, corners[i + 1]!));
  }

  /** The part of a zipper from share `from` to share `to` of its side, which is on this edge. */
  private drawZipEdge(
    ctx: CanvasRenderingContext2D,
    panel: PatternPanel,
    edge: number,
    seam: Seam,
    backwards: boolean,
    from: number,
    to: number,
  ): void {
    const segment = this.segment(panel, edge);
    const count = Math.max(2, Math.floor((this.segmentLength(segment) * this.scale) / 5));
    const across = (t: number, reach: number): [ScreenPoint, ScreenPoint] => {
      const tangent = cubicTangent(segment, t);
      const length = Math.hypot(tangent.x, tangent.y) || 1;
      const [nx, ny] = [(tangent.y / length) * reach, (tangent.x / length) * reach];
      const p = this.screenOf(cubicPoint(segment, t));
      return [{ x: p.x - nx, y: p.y - ny }, { x: p.x + nx, y: p.y + ny }];
    };
    ctx.save();
    ctx.strokeStyle = themeValue('draft-outline-active');
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= count; i += 1) {
      const t = i / count;
      const share = from + (to - from) * t;
      ctx.globalAlpha = isJoinedAt(seam, backwards ? 1 - share : share) ? 1 : 0.3;
      tracePolyline(ctx, across(t, 3.5), false);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 5;
    const slider = backwards ? 1 - sliderAt(seam) : sliderAt(seam);
    if (slider >= from && slider <= to) {
      tracePolyline(ctx, across((slider - from) / (to - from || 1), 6), false);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Add a piece with this counter-clockwise outline, given in table positions. */
  private addPanel(points: PatternPoint[]): PatternPanel {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const cx = roundCm((minX + maxX) * 0.5);
    const cy = roundCm((minY + maxY) * 0.5);

    const halfHeightM = (maxY - minY) * 0.5 * 0.01;
    // Keep top edge cleanly below the avatar's neck/chin (<= 0.34 m)
    const placementY = Math.min(0.14, 0.34 - halfHeightM);
    const zLayer = 0.22 + (this.panels.length % 4) * 0.025;
    const panel: PatternPanel = {
      id: makeId('panel'),
      name: `Panel ${this.nextPanelNumber}`,
      points: points.map((point) => ({ ...point, x: point.x - cx, y: point.y - cy })),
      fabricId: this.fabrics[0]?.id ?? '',
      canvasOffset: { x: cx, y: cy },
      placement: {
        zone: 'front',
        position: { x: 0, y: placementY, z: zLayer },
        rotationY: 0,
        curvature: 0.18,
      },
    };

    this.nextPanelNumber += 1;
    this.panels.push(panel);
    this.hasData = true;
    return panel;
  }

  private closeDraftAsPanel(): void {
    const minPts = this.symmetryMode ? 2 : 3;
    if (this.draftPoints.length < minPts) return;

    const rawPoints = this.symmetryMode
      ? this.buildMirroredDraft(this.draftPoints)
      : this.draftPoints;

    const worldPoints = rawPoints
      .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
      .map((point) => ({ x: point.x, y: point.y }));
    if (worldPoints.length < 3) return;
    if (Math.abs(polygonArea(worldPoints)) < 0.05) return;

    if (polygonArea(worldPoints) < 0) worldPoints.reverse();

    const wasFirstPanel = this.panels.length === 0;
    const panel = this.addPanel(worldPoints.map((p) => ({ x: roundCm(p.x), y: roundCm(p.y) })));
    if (this.mirrorPairMode) this.createTwin(panel);
    this.selectedPanelId = panel.id;
    this.draftPoints = [];
    this.pendingSeam = null;
    this.pendingSeamB = null;
    this.hoverEdge = null;

    this.emitChange(true);
    this.callbacks.onSelectPanel(panel.id);
    if (wasFirstPanel) this.fitToView();
    this.requestRender();
  }

  /** Lay the pieces that are sewn onto inner lines on those lines. */
  private placePatches(ids: string[]): void {
    for (const id of new Set(ids)) this.panels = placeOnLines(this.panels, this.seams, id);
  }

  /** The pieces sewn to any of these. */
  private sewnToAny(ids: Array<string | undefined>): string[] {
    return this.seams.flatMap((s) => (ids.includes(s.panelA) ? [s.panelB] : ids.includes(s.panelB) ? [s.panelA] : []));
  }

  /** The seam between exactly these two rows of edges. */
  private findSeam(panelAId: string, runA: number[], panelBId: string, runB: number[]): Seam | undefined {
    const [a, b] = [this.findPanel(panelAId), this.findPanel(panelBId)];
    if (!a || !b) return undefined;
    const is = (id: string, first: number, count: number | undefined, panel: PatternPanel, run: number[]) =>
      id === panel.id && first === run[0] && (count ?? 1) === run.length;
    return this.seams.find(
      (s) =>
        (is(s.panelA, s.edgeA, s.countA, a, runA) && is(s.panelB, s.edgeB, s.countB, b, runB)) ||
        (is(s.panelA, s.edgeA, s.countA, b, runB) && is(s.panelB, s.edgeB, s.countB, a, runA)),
    );
  }

  private mapPoint3D(panel: PatternPanel, pt: Vec2): { x: number; y: number; z: number } {
    const p = panel.placement;
    const xm = pt.x * 0.01;
    const ym = pt.y * 0.01;
    let x = xm;
    let z = 0;
    if (p.curvature > 0 && !p.flat) {
      const r = Math.max(p.curvature, Math.abs(xm) / 1.2, 1e-4);
      const theta = xm / r;
      x = r * Math.sin(theta);
      z = -r * (1 - Math.cos(theta));
    }
    const r = rotate(placementRotation(p), [x, ym, z]);
    return { x: p.position.x + r[0], y: p.position.y + r[1], z: p.position.z + r[2] };
  }

  /** Whether the two rows of edges are closer together on the body when they run in opposite directions. */
  private autoSeamReversed(panelA: PatternPanel, runA: number[], panelB: PatternPanel, runB: number[]): boolean {
    // Two outline edges of one piece always run in opposite directions; otherwise the tube they form is twisted.
    if (panelA === panelB && Math.max(...runA, ...runB) < panelA.points.length) return true;
    // Points in between count too, because the ends of a long row can be close together, as around an armhole.
    const onBody = (panel: PatternPanel, run: number[]) => alongRun(bodyPiece(panel), run).map((p) => this.mapPoint3D(panel, p));
    const [a, b] = [onBody(panelA, runA), onBody(panelB, runB)];
    const apart = (from: typeof a, to: typeof b) =>
      from.reduce((sum, p, i) => sum + Math.hypot(p.x - to[i]!.x, p.y - to[i]!.y, p.z - to[i]!.z), 0);
    return apart(a, [...b].reverse()) <= apart(a, b);
  }

  /** Sew two rows of edges together as one seam, or undo that seam if they are already sewn. */
  private commitPendingSeams(panelAId: string, runA: number[], panelBId: string, runB: number[]): void {
    const panelA = this.findPanel(panelAId);
    const panelB = this.findPanel(panelBId);
    if (!panelA || !panelB || runA.length === 0 || runB.length === 0) return;

    const existing = this.findSeam(panelAId, runA, panelBId, runB);
    if (existing) {
      this.seams = this.seams.filter((seam) => seam !== existing);
    } else {
      // The new seam takes the place of seams between parts of the same rows.
      const within = (id: string, first: number, count: number | undefined, panel: PatternPanel, run: number[]) =>
        id === panel.id && edgeRun(panel, first, count).every((edge) => run.includes(edge));
      this.seams = this.seams.filter(
        (s) =>
          !(within(s.panelA, s.edgeA, s.countA, panelA, runA) && within(s.panelB, s.edgeB, s.countB, panelB, runB)) &&
          !(within(s.panelA, s.edgeA, s.countA, panelB, runB) && within(s.panelB, s.edgeB, s.countB, panelA, runA)),
      );
      const seam: Seam = {
        id: makeId('seam'),
        panelA: panelAId,
        edgeA: runA[0]!,
        panelB: panelBId,
        edgeB: runB[0]!,
        reversed: this.autoSeamReversed(panelA, runA, panelB, runB),
      };
      if (runA.length > 1) seam.countA = runA.length;
      if (runB.length > 1) seam.countB = runB.length;
      this.seams.push(seam);
    }

    // A piece that is now sewn to itself starts rolled up, so what lies on it has to follow.
    this.placePatches(panelAId === panelBId ? this.sewnToAny([panelAId]) : [panelAId, panelBId]);
    this.multiEdge = false;
    this.pendingSeam = null;
    this.pendingSeamB = null;
    this.emitChange(true);
    this.requestRender();
  }

  private pickedLength(side: { panelId: string; edges: number[] } | null): number {
    const panel = side && this.findPanel(side.panelId);
    return panel ? side.edges.reduce((sum, edge) => sum + this.edgeLength(panel, edge), 0) : 0;
  }

  /** Whether the selected piece starts as a tube, where its sides are sewn together. */
  public toggleRolledUp(): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    if (panel.unrolled) delete panel.unrolled;
    else panel.unrolled = true;
    this.placePatches(this.sewnToAny([panel.id]));
    this.emitChange(true);
    this.requestRender();
  }

  /** Whether the selected piece starts with its curve around the body. */
  public toggleCurved(): void {
    const panel = this.getSelectedPanel();
    if (!panel) return;
    if (panel.placement.flat) delete panel.placement.flat;
    else panel.placement.flat = true;
    const leg = this.callbacks.legOf(panel.placement.zone);
    if (leg) keepLegsApart(panel, this.seams, leg);
    this.placePatches(this.sewnToAny([panel.id]));
    this.emitChange(true);
    this.requestRender();
  }

  /** Seams already sewn to the edge(s) picked with the Seam tool. */
  private pickedSeams(): Seam[] {
    const picked = this.pendingSeam;
    if (this.tool !== 'seam' || !picked || this.pendingSeamB) return [];
    return this.seamsOn(picked.panelId, picked.edges);
  }

  public reversePickedSeams(): void {
    const picked = this.pendingSeam;
    for (const seam of this.pickedSeams()) {
      seam.reversed = !seam.reversed;
      this.placePatches([seam.panelA, seam.panelB]);
    }
    this.emitChange(true);
    this.pendingSeam = picked; // emitting clears it; keep the edge picked so it can be flipped back
    this.requestRender();
  }

  /**
   * Whether tapping `edge` sews it to the picked edge of the same piece, such as the two sides of a sleeve.
   * If either is already sewn to something else, the tap picks `edge` instead, to change its seam.
   */
  private canSewWithin(panelId: string, edge: number): boolean {
    const [picked, ...more] = this.pendingSeam?.edges ?? [];
    if (picked === undefined || more.length > 0) return false;
    return !!this.findSeam(panelId, [picked], panelId, [edge]) || this.seamsOn(panelId, [picked, edge]).length === 0;
  }

  private handleSeamClick(position: ScreenPoint, shiftKey: boolean): void {
    const multi = shiftKey || this.multiEdge;
    const hit = this.nearestEdgeAt(position.x, position.y, this.reach(EDGE_HIT_RADIUS));

    if (!hit) {
      if (this.pendingSeam || this.pendingSeamB) {
        this.pendingSeam = null;
        this.pendingSeamB = null;
        this.requestRender();
      }
      return;
    }

    if (!this.pendingSeam) {
      this.pendingSeam = { panelId: hit.panelId, edges: [hit.edgeIndex] };
      this.pendingSeamB = null;
      this.requestRender();
      return;
    }

    if (multi) {
      this.pickAnother(hit.panelId, hit.edgeIndex);
      this.requestRender();
      return;
    }

    const [a, b] = [this.pendingSeam, this.pendingSeamB];
    const panel = this.findPanel(hit.panelId)!;
    // A tap that is not for choosing several edges finishes the seam.
    if (b?.panelId === hit.panelId && !(a.panelId === hit.panelId && a.edges.includes(hit.edgeIndex))) {
      const runB = b.edges.includes(hit.edgeIndex) ? b.edges : (changeRun(panel, b.edges, hit.edgeIndex) ?? [hit.edgeIndex]);
      this.commitPendingSeams(a.panelId, a.edges, b.panelId, runB);
      return;
    }
    if (a.panelId !== hit.panelId || this.canSewWithin(hit.panelId, hit.edgeIndex)) {
      this.commitPendingSeams(a.panelId, a.edges, hit.panelId, [hit.edgeIndex]);
      return;
    }
    const again = a.edges.length === 1 && a.edges[0] === hit.edgeIndex;
    this.pendingSeam = again ? null : { panelId: hit.panelId, edges: [hit.edgeIndex] };
    this.pendingSeamB = null;
    this.requestRender();
  }

  /**
   * Choose one more edge, or no longer choose it. Each side is a row of connected edges, so an edge that is not
   * connected to the first side starts the second one, also on the same piece.
   */
  private pickAnother(panelId: string, edge: number): void {
    const panel = this.findPanel(panelId);
    const [a, b] = [this.pendingSeam, this.pendingSeamB];
    if (!panel || !a) return;
    const onA = a.panelId === panelId;
    const onB = b?.panelId === panelId;
    const inA = onA && a.edges.includes(edge);
    const runB = onB && !inA ? changeRun(panel, b.edges, edge) : null;
    const runA = onA && !runB ? changeRun(panel, a.edges, edge) : null;
    if (runB) this.pendingSeamB = runB.length > 0 ? { panelId, edges: runB } : null;
    else if (runA && !(onB && b.edges.includes(edge))) {
      this.pendingSeam = runA.length > 0 ? { panelId, edges: runA } : b;
      if (runA.length === 0) this.pendingSeamB = null;
    } else if (!inA && !(onB && b.edges.includes(edge))) this.pendingSeamB = { panelId, edges: [edge] };
  }

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const step = this.pinch.move(event);
    if (step) {
      const from = this.eventScreenPosition(step.from);
      const to = this.eventScreenPosition(step.to);
      this.panX += to.x - from.x;
      this.panY += to.y - from.y;
      this.zoomAt(to.x, to.y, step.scale);
      this.requestRender();
      return;
    }
    if (this.pinch.active) return;
    if (this.activePointerId !== null && event.pointerId !== this.activePointerId) return;
    const position = this.eventScreenPosition(event);
    this.pointerType = event.pointerType;
    const { drag, pressedAt } = this;
    if (drag.kind === 'pan' && event.pointerType === 'touch') this.pointerScreen = null;
    else this.pointerScreen = position;

    if ((drag.kind === 'vertex' || drag.kind === 'handle' || drag.kind === 'panel' || drag.kind === 'rotate' || drag.kind === 'scale' || drag.kind === 'sample' || drag.kind === 'mark' || drag.kind === 'button' || drag.kind === 'inner') && !drag.moved) {
      // A press that barely moves only selects, so tapping a point never nudges it.
      const travel = pressedAt ? Math.hypot(position.x - pressedAt.x, position.y - pressedAt.y) : Infinity;
      if (travel < (DRAG_START[event.pointerType] ?? 0)) return;
    }

    if (this.drag.kind === 'line') {
      const start = this.sheetLine[0];
      const travel = pressedAt ? Math.hypot(position.x - pressedAt.x, position.y - pressedAt.y) : Infinity;
      // Either drag the line in one go, or tap its two ends and zoom in between.
      if (start && (this.sheetLine.length === 2 || travel >= (DRAG_START[event.pointerType] ?? 0))) {
        this.sheetLine = [start, this.screenToWorld(position.x, position.y)];
      }
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'sample') {
      this.drag.moved = true;
      this.curve!.samples[this.drag.index] = this.snapSample(position, this.drag.index);
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'pan') {
      const dx = position.x - this.drag.startX;
      const dy = position.y - this.drag.startY;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        this.drag.moved = true;
        this.userAdjustedView = true;
      }
      this.panX = this.drag.panX + dx;
      this.panY = this.drag.panY + dy;
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'vertex') {
      const panel = this.findPanel(this.drag.panelId);
      const points = panel ? allPoints(panel) : [];
      const point = points[this.drag.pointIndex];
      if (panel && point) {
        const world = this.screenToWorld(position.x, position.y);
        const target = { x: world.x - this.drag.grabDX, y: world.y - this.drag.grabDY };
        const { pointIndex, mirrorPointIndex } = this.drag;
        const align = points
          .filter((_, i) => i !== pointIndex && i !== mirrorPointIndex)
          .map((p) => this.worldOfPoint(panel, p));
        const inner = pointIndex >= panel.points.length;
        this.snap = this.snapWorld(target, align, [panel.id, panel.mirrorId], inner ? panel : undefined);
        point.x = (this.snap ?? target).x - panel.canvasOffset.x;
        point.y = (this.snap ?? target).y - panel.canvasOffset.y;
        if (this.drag.mirrorPointIndex !== null) {
          const mirror = points[this.drag.mirrorPointIndex];
          if (mirror) {
            mirror.x = 2 * this.drag.symmetryAxisX - point.x;
            mirror.y = point.y;
          }
        }
        this.syncSelectedTwin();
        this.drag.moved = true;
        this.requestRender();
      }
      return;
    }

    if (this.drag.kind === 'handle') {
      const panel = this.findPanel(this.drag.panelId);
      const points = panel ? allPoints(panel) : [];
      const point = points[this.drag.pointIndex];
      if (panel && point) {
        const world = this.screenToWorld(position.x, position.y);
        const target = {
          x: world.x - this.drag.grabDX,
          y: world.y - this.drag.grabDY,
        };
        const pointWorld = this.worldOfPoint(panel, point);
        // Curve handles only snap level or plumb with their own point.
        this.snap = this.snapping ? this.snapAxes(target, [pointWorld], null) : null;
        const handleWorld = this.snap ?? target;
        const handle = {
          x: handleWorld.x - pointWorld.x,
          y: handleWorld.y - pointWorld.y,
        };
        const onAxis = Math.abs(point.x - this.drag.symmetryAxisX) < 0.15;
        // On the symmetry axis, handles in one line only stay symmetric when level.
        if (this.symmetryMode && onAxis && point.handleType) {
          handle.y = 0;
          moveHandle(point, this.drag.which === 'in' ? 'out' : 'in', { x: -handle.x, y: 0 });
        }
        moveHandle(point, this.drag.which, handle);
        if (this.drag.mirrorPointIndex !== null) {
          const mirror = points[this.drag.mirrorPointIndex];
          if (mirror) {
            const linked = !!point.handleType;
            if (point.inHandle && (linked || this.drag.which === 'in')) {
              mirror.outHandle = { x: -point.inHandle.x, y: point.inHandle.y };
            }
            if (point.outHandle && (linked || this.drag.which === 'out')) {
              mirror.inHandle = { x: -point.outHandle.x, y: point.outHandle.y };
            }
            if (linked) mirror.handleType = point.handleType;
            else delete mirror.handleType;
          }
        }
        this.syncSelectedTwin();
        this.drag.moved = true;
        this.requestRender();
      }
      return;
    }

    if (this.drag.kind === 'inner') {
      this.dragInnerLine(this.drag, position);
      this.drag.moved = true;
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'button') {
      this.dragButton(this.drag, position);
      this.drag.moved = true;
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'mark') {
      this.dragMark(this.drag, position, this.snapping || event.shiftKey);
      this.drag.moved = true;
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'rotate' || this.drag.kind === 'scale') {
      const change = this.drag;
      const { pivot, from } = change;
      const world = this.screenToWorld(position.x, position.y);
      const to = { x: world.x - pivot.x, y: world.y - pivot.y };
      const stepped = this.snapping || event.shiftKey;
      if (change.kind === 'rotate') {
        const turned = Math.atan2(to.y, to.x) - Math.atan2(from.y, from.x);
        const step = (ROTATE_STEP * Math.PI) / 180;
        const angle = stepped ? Math.round(turned / step) * step : turned;
        change.angle = Math.atan2(Math.sin(angle), Math.cos(angle)); // -180 to 180 degrees
      } else {
        const scale = (to.x * from.x + to.y * from.y) / (from.x * from.x + from.y * from.y);
        const step = stepped ? SCALE_STEP : 0.01;
        change.scale = clamp(Math.round(scale / step) * step, SCALE_MIN, SCALE_MAX);
      }
      this.applyTransform(change, change.angle, change.scale);
      change.moved = true;
      this.requestRender();
      return;
    }

    if (this.drag.kind === 'panel') {
      const world = this.screenToWorld(position.x, position.y);
      for (const [id, offset] of this.drag.startOffsets) {
        const panel = this.findPanel(id);
        if (!panel) continue;
        panel.canvasOffset = {
          x: offset.x + (world.x - this.drag.startWorld.x),
          y: offset.y + (world.y - this.drag.startWorld.y),
        };
      }
      this.drag.moved = true;
      this.requestRender();
      return;
    }

    this.hoverEdge = this.edgeToPick(position);
    this.updateCursor(position);
    this.requestRender();
  };

  private updateCursor(position: ScreenPoint): void {
    if (this.tool !== 'select') {
      this.canvas.style.cursor = 'crosshair';
      return;
    }
    const selected = this.multiPiece ? undefined : this.getSelectedPanel();
    if (selected) {
      if (this.hitHandle(selected, position.x, position.y)) {
        this.canvas.style.cursor = 'grab';
        return;
      }
      if (this.hitVertex(selected, position.x, position.y) !== null) {
        this.canvas.style.cursor = 'pointer';
        return;
      }
      if (this.hitMark(position) || this.hitButton(position, [selected])) {
        this.canvas.style.cursor = 'grab';
        return;
      }
    }
    if (this.hitTransformHandle(position)) {
      this.canvas.style.cursor = 'grab';
      return;
    }
    if (this.hitEdgeLabel(position.x, position.y)) {
      this.canvas.style.cursor = 'text';
      return;
    }
    const panel = this.hitPanelAt(position.x, position.y);
    if (panel) {
      this.canvas.style.cursor = this.isChosen(panel) ? 'move' : 'pointer';
      return;
    }
    this.canvas.style.cursor = 'default';
  }

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.pinch.up(event)) return;
    if (this.activePointerId !== null && event.pointerId !== this.activePointerId) {
      return;
    }
    const position = this.eventScreenPosition(event);
    this.pointerScreen = position;
    const drag = this.drag;
    this.finishDrag();
    if (event.pointerType === 'touch' && !this.fingerEdits) {
      this.pointerScreen = null;
      const { pressedAt } = this;
      const travel = pressedAt ? Math.hypot(position.x - pressedAt.x, position.y - pressedAt.y) : Infinity;
      if (drag.kind === 'pan' && travel < DRAG_START.touch!) this.callbacks.onIgnoredTap();
      this.requestRender();
      return;
    }
    if (drag.kind === 'panel' && !drag.moved && this.multiPiece) {
      if (drag.tapRemoves) this.removeFromGroup(drag.panelId);
    } else if (drag.kind === 'panel' && !drag.moved) {
      const panel = this.findPanel(drag.panelId);
      const hit =
        panel &&
        drag.tapPicksEdge &&
        this.nearestEdgeInPanel(
          panel,
          position.x,
          position.y,
          this.reachIn(panel, EDGE_HIT_RADIUS, position.x, position.y),
        );
      this.selectedEdge = hit ? { ...hit, count: allPoints(panel).length } : null;
    }
    if (drag.kind === 'tap') {
      if (drag.label) this.openEdgeLengthEditor(drag.label);
      else if (this.tool === 'draw') this.handleDrawClick(position);
      else if (this.tool === 'line') this.handleLineClick(position);
      else if (this.tool === 'curve') this.handleCurveClick(position);
      else if (this.tool === 'sheet' && this.outlines) this.pickOutline(position);
      else if (this.tool === 'sheet') this.addSheetLinePoint(position);
      else if (this.tool === 'seam') this.handleSeamClick(position, event.shiftKey);
      else if (this.tool === 'button' || this.tool === 'knot') this.handleButtonClick(position);
      else if (this.tool === 'pin') this.addPin(position);
    }
    this.hoverEdge = this.edgeToPick(position);
    this.updateCursor(position);
    this.requestRender();
  };

  private handlePointerCancel = (event: PointerEvent): void => {
    if (this.pinch.up(event)) return;
    if (this.activePointerId !== null && event.pointerId !== this.activePointerId) {
      return;
    }
    this.finishDrag();
    this.requestRender();
  };

  private finishDrag(): void {
    const drag = this.drag;
    this.drag = { kind: 'none' };
    this.touchStart = null;

    if (this.activePointerId !== null) {
      try {
        this.canvas.releasePointerCapture(this.activePointerId);
      } catch {
        // The pointer may already be released.
      }
      this.activePointerId = null;
    }

    if (drag.kind === 'rotate' || drag.kind === 'scale') {
      if (drag.moved) this.finishTransform(drag.scale);
    } else if (drag.kind === 'vertex' || drag.kind === 'handle' || drag.kind === 'inner') {
      if (drag.moved) {
        const panel = this.getSelectedPanel();
        const twin = findTwin(this.panels, panel);
        if (drag.kind === 'inner' || drag.pointIndex >= (panel?.points.length ?? 0)) {
          const ids = [panel?.id, twin?.id];
          this.placePatches(this.sewnToAny(ids));
        }
        this.emitChange(true);
      }
    } else if (drag.kind === 'mark') {
      if (drag.moved) this.emitChange(drag.handle.part === 'grain' || drag.handle.kind !== 'notch');
    } else if (drag.kind === 'button') {
      if (drag.moved) this.emitChange(true);
    } else if (drag.kind === 'panel') {
      if (drag.moved) this.emitChange(false);
    }
  }

  private handlePointerLeave = (): void => {
    if (this.drag.kind !== 'none') return;
    this.pointerScreen = null;
    this.hoverEdge = null;
    this.canvas.style.cursor = this.tool === 'select' ? 'default' : 'crosshair';
    this.requestRender();
  };

  private handleWheel = (event: WheelEvent): void => {
    if (this.destroyed) return;
    event.preventDefault();
    const position = this.eventScreenPosition(event);
    const delta =
      event.deltaMode === 1
        ? event.deltaY * 16
        : event.deltaMode === 2
          ? event.deltaY * 400
          : event.deltaY;
    const factor = Math.exp(-delta * 0.0015);
    this.zoomAt(position.x, position.y, factor);
    this.pointerScreen = position;
    this.requestRender();
  };

  private zoomAt(screenX: number, screenY: number, factor: number): void {
    const worldX = this.screenToWorldX(screenX);
    const worldY = this.screenToWorldY(screenY);
    this.scale = clamp(this.scale * factor, 0.35, 120);
    this.panX = screenX - worldX * this.scale;
    this.panY = screenY + worldY * this.scale;
    this.userAdjustedView = true;
  }

  private handleDoubleClick = (event: MouseEvent): void => {
    if (this.destroyed || this.tool !== 'select' || this.multiPiece) return;
    event.preventDefault();
    if (!this.pointEditing || (this.pointerType === 'touch' && !this.fingerEdits)) return;
    const position = this.eventScreenPosition(event);

    // Double-clicking a vertex toggles smooth Bezier curve handles <-> sharp corner
    const selected = this.getSelectedPanel();
    if (selected) {
      const vertexIndex = this.hitVertex(selected, position.x, position.y);
      if (vertexIndex !== null) {
        this.selectedPointIndex = vertexIndex;
        this.toggleCorner(selected, vertexIndex);
        return;
      }
    }

    const hit = this.nearestEdgeAt(position.x, position.y, this.reach(EDGE_HIT_RADIUS));
    if (hit) this.addPointAt(hit);
  };

  private addPointAt(hit: EdgeHit): void {
    const panel = this.findPanel(hit.panelId);
    if (!panel) return;

    const mirrorEdge = this.symmetryMode
      ? this.findMirrorEdgeIndex(panel, hit.edgeIndex)
      : null;

    const inserted = this.insertPointOnEdge(panel, hit.edgeIndex, hit.t);
    if (!inserted) return;

    if (mirrorEdge !== null && mirrorEdge !== hit.edgeIndex) {
      const adjustedMirrorEdge = mirrorEdge > hit.edgeIndex ? mirrorEdge + 1 : mirrorEdge;
      this.insertPointOnEdge(panel, adjustedMirrorEdge, 1 - hit.t);
    }

    const needsSelect = panel.id !== this.selectedPanelId;
    if (needsSelect) {
      this.selectedPanelId = panel.id;
    }
    this.selectedPointIndex = hit.edgeIndex + 1;
    this.emitChange(true);
    if (needsSelect) {
      this.callbacks.onSelectPanel(panel.id);
    }
    this.requestRender();
  }

  private toggleCorner(panel: PatternPanel, pointIndex: number): void {
    const point = allPoints(panel)[pointIndex];
    if (point) this.changePointType(panel, pointIndex, pointType(point) === 'corner' ? 'smooth' : 'corner');
  }

  private changePointType(panel: PatternPanel, pointIndex: number, type: PointType): void {
    const mirrorIdx = this.symmetryMode ? this.findMirrorPointIndex(panel, pointIndex) : null;
    for (const i of mirrorIdx === null ? [pointIndex] : [pointIndex, mirrorIdx]) {
      const { points, index, line } = placeOf(panel, i)!;
      // An open end has only one edge, so its handle has no partner.
      if (line && !line.closed && (index === 0 || index === points.length - 1)) continue;
      setPointType(points, index, type);
    }
    this.emitChange(true);
    this.requestRender();
  }

  private curveEdge(panel: PatternPanel, edgeIndex: number): void {
    const mirrorIdx = this.symmetryMode ? this.findMirrorEdgeIndex(panel, edgeIndex) : null;
    this.toggleEdgeCurve(panel, edgeIndex);
    if (mirrorIdx !== null && mirrorIdx !== edgeIndex) this.toggleEdgeCurve(panel, mirrorIdx);
    this.emitChange(true);
    this.requestRender();
  }

  private deletePointWithSymmetry(panel: PatternPanel, pointIndex: number): boolean {
    const mirrorIdx = this.symmetryMode
      ? this.findMirrorPointIndex(panel, pointIndex)
      : null;
    const place = placeOf(panel, pointIndex);
    const other = mirrorIdx === null ? null : placeOf(panel, mirrorIdx);
    const room = other && other.points.length - (other.points === place?.points ? 2 : 1) >= minPoints(other);
    if (mirrorIdx !== null && mirrorIdx !== pointIndex && room) {
      const hi = Math.max(pointIndex, mirrorIdx);
      const lo = Math.min(pointIndex, mirrorIdx);
      const okHi = this.deletePoint(panel, hi);
      const okLo = this.deletePoint(panel, lo);
      return okHi || okLo;
    }
    return this.deletePoint(panel, pointIndex);
  }

  private handleContextMenu = (event: MouseEvent): void => {
    if (this.destroyed || this.tool !== 'select' || this.multiPiece) return;
    event.preventDefault();
    // Holding a finger or pen still also lands here, and must not delete anything.
    if (!this.pointEditing || this.pointerType !== 'mouse') return;
    const position = this.eventScreenPosition(event);

    // Right-click a vertex on the selected panel to delete it (if > 3 points)
    const selected = this.getSelectedPanel();
    if (selected) {
      const vertexIndex = this.hitVertex(selected, position.x, position.y);
      if (vertexIndex !== null) {
        this.selectedPointIndex = vertexIndex;
        this.deleteSelectedPoint();
        return;
      }
    }

    // Right-click an edge to curve / straighten that edge
    const hit = this.nearestEdgeAt(position.x, position.y, this.reach(EDGE_HIT_RADIUS));
    if (!hit) return;
    const panel = this.findPanel(hit.panelId);
    if (!panel) return;
    if (panel.id !== this.selectedPanelId) this.selectPanel(panel.id);
    this.selectedPointIndex = null;
    this.selectedEdge = { ...hit, count: allPoints(panel).length };
    this.curveEdge(this.findPanel(hit.panelId) ?? panel, hit.edgeIndex);
  };

  private toggleEdgeCurve(panel: PatternPanel, edgeIndex: number): void {
    const [a, b] = this.edgeEnds(panel, edgeIndex) ?? [];
    if (!a || !b) return;

    if (a.outHandle || b.inHandle) {
      delete a.outHandle;
      delete b.inHandle;
      delete a.handleType;
      delete b.handleType;
      return;
    }

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return;
    // Outward normal for CCW polygon is (dy, -dx) / len
    const nx = dy / len;
    const ny = -dx / len;
    const bow = len * 0.16;
    a.outHandle = { x: roundCm(dx / 3 + nx * bow), y: roundCm(dy / 3 + ny * bow) };
    b.inHandle = { x: roundCm(-dx / 3 + nx * bow), y: roundCm(-dy / 3 + ny * bow) };
  }

  private deletePoint(panel: PatternPanel, pointIndex: number): boolean {
    const place = placeOf(panel, pointIndex);
    if (!place || place.points.length <= minPoints(place) || !this.canChangePoints(panel, pointIndex)) return false;
    const { points, index } = place;
    const old = rememberPoints(panel);
    // The edge from this point goes, or the one to it if this is the end of an open line.
    const removed = edgeEnd(panel, pointIndex) === null ? pointIndex - 1 : pointIndex;
    const before = modIndex(index - 1, points.length);
    const [a, b] = [points[before]!, points[index]!];
    if (a.edge || b.edge) {
      a.edge = joinMarks(a.edge, edgePath(points, before).length, b.edge, edgePath(points, index).length);
    }
    points.splice(index, 1);
    if (place.line && !place.line.closed) {
      delete points[0]!.inHandle;
      delete points.at(-1)!.outHandle;
    }

    // Take the removed edge out of its seams, shift higher edge indices down
    this.seams = remapEdges({ panels: this.panels, seams: this.seams }, panel, old, (edge) => (edge === removed ? [] : [edge > pointIndex ? edge - 1 : edge]));
    if (this.pendingSeam && this.pendingSeam.panelId === panel.id) {
      this.pendingSeam = null;
    }
    return true;
  }

  private insertPointOnEdge(panel: PatternPanel, edgeIndex: number, t: number): boolean {
    const seams = this.canChangePoints(panel, edgeIndex) ? insertPoint({ panels: this.panels, seams: this.seams }, panel, edgeIndex, t) : null;
    if (!seams) return false;
    this.seams = seams;
    if (this.pendingSeam?.panelId === panel.id || this.pendingSeamB?.panelId === panel.id) {
      this.pendingSeam = null;
      this.pendingSeamB = null;
    }
    return true;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.destroyed || document.activeElement !== this.canvas) return;

    if (event.key === 'Escape') {
      this.cancel();
      event.preventDefault();
      return;
    }

    if (this.curve && ['Backspace', 'Delete', 'Enter'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Enter') this.finishCurve();
      else this.deleteSample();
      return;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (this.draftPoints.length > 0) {
        event.preventDefault();
        this.undoDraftPoint();
        return;
      }
      if (this.tool === 'select' && (this.deleteSelectedPoint() || this.deleteSelectedMark() || this.deleteSelectedButton() || this.deleteInnerLine())) {
        event.preventDefault();
        return;
      }
    }

    if (event.key === 'Enter' && this.tool === 'seam' && this.pendingSeam && this.pendingSeamB) {
      event.preventDefault();
      this.sewPickedEdges();
      return;
    }

    if (event.key === 'Enter' && (this.tool === 'draw' || this.tool === 'line')) {
      event.preventDefault();
      this.finishDraft();
      return;
    }
  };

  /* ------------------------------------------------------------------------ */
  /*  Small rendering helpers                                                 */
  /* ------------------------------------------------------------------------ */

  private uiFont(size: number, weight: number | string = 400): string {
    return `${weight} ${size}px ${themeFont()}`;
  }

  private formatRulerLabel(value: number, step: number): string {
    const decimals = step < 1 ? 1 : 0;
    const rounded = Math.abs(value) < 1e-9 ? 0 : value;
    const text = rounded.toFixed(decimals);
    return decimals === 0 ? text : text.replace(/\.0$/, '');
  }

  private fabricRgb(panel: PatternPanel): [number, number, number] {
    const fabric = this.fabricsById.get(panel.fabricId);
    const color = fabric ? fabric.color : DEFAULT_FABRIC_COLOR;
    return [
      Math.round(clamp(color[0], 0, 1) * 255),
      Math.round(clamp(color[1], 0, 1) * 255),
      Math.round(clamp(color[2], 0, 1) * 255),
    ];
  }

  private selectPanel(panelId: string | null): void {
    if (this.selectedPanelId === panelId) return;
    this.selectedPanelId = panelId;
    this.selectedPointIndex = null;
    this.selectedEdge = null;
    this.selectedMark = null;
    this.selectedButton = null;
    this.callbacks.onSelectPanel(panelId);
    this.requestRender();
  }

  /** Outline edits always happen on the selected piece; carry them over to its linked twin. */
  private syncSelectedTwin(): void {
    const panel = this.getSelectedPanel();
    const twin = findTwin(this.panels, panel);
    if (panel && twin) syncTwin(panel, twin);
  }

  private emitChange(needsRemesh: boolean | 'closures'): void {
    if (this.destroyed) return;
    this.syncSelectedTwin();
    this.touchStart = null;
    this.callbacks.onChange(
      this.panels.map(clonePanel),
      this.seams.map(cloneSeam),
      needsRemesh,
    );
  }
}
