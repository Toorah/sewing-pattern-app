// Changed from upstream Atelier 3D: reads the mirrorId and mirrorTurn of linked mirrored pieces; saves only the added fabrics a project uses;
// reads the reference sheet and its joined pages, tilted placements and point types; sewing marks and grain; inner lines; closures; the autosave holds every open tab; pressure; unrolled pieces; halves of a cut piece; pieces that start flat; layer groups and their switches.
// Local autosave persistence for Atelier 3D garment projects.
//
// The on-disk format is a plain GarmentProject with a top-level `version`
// marker. The autosave is the project of the active tab, plus `tabs` for the
// other open ones, so an autosave from before `tabs` is still valid.
// Parsing is intentionally defensive: autosave data can be corrupted
// by quota errors, older builds or manual edits, and a malformed document must
// never crash the editor.
import { canSewShut } from '../pattern/holes';
import { tidyLayers } from '../pattern/layers';
import { MAX_PRESSURE } from '../pattern/pressure';
import type {
  ArmBend,
  AvatarMeasurements,
  ButtonMark,
  FabricPreset,
  GarmentProject,
  InnerLine,
  PanelPlacement,
  PatternPanel,
  PatternPoint,
  PlacementZone,
  Seam,
  JoinedPages,
  PageTile,
  SheetReference,
  Vec2,
  Vec3,
  Dart,
  Pleat,
  EdgeMarks,
  LayerGroup,
  Wrap,
} from '../types';
import { isBuiltInFabric } from '../fabric/presets';

export const STORAGE_KEY = 'atelier3d.autosave.v2';

const PROJECT_VERSION = 1;

const PLACEMENT_ZONES: readonly PlacementZone[] = ['front', 'back', 'left', 'right', 'left-arm', 'right-arm', 'left-leg', 'right-leg', 'flat'];

const FABRIC_CATEGORIES: readonly FabricPreset['category'][] = ['woven', 'knit', 'sheer', 'heavy'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function parseVec2(value: unknown): Vec2 | null {
  if (!isRecord(value)) return null;
  const x = asFiniteNumber(value.x);
  const y = asFiniteNumber(value.y);
  if (x === null || y === null) return null;
  return { x, y };
}

function parseVec3(value: unknown): Vec3 | null {
  if (!isRecord(value)) return null;
  const x = asFiniteNumber(value.x);
  const y = asFiniteNumber(value.y);
  const z = asFiniteNumber(value.z);
  if (x === null || y === null || z === null) return null;
  return { x, y, z };
}

function isPlacementZone(value: unknown): value is PlacementZone {
  return typeof value === 'string' && (PLACEMENT_ZONES as readonly string[]).includes(value);
}

function isFabricCategory(value: unknown): value is FabricPreset['category'] {
  return typeof value === 'string' && (FABRIC_CATEGORIES as readonly string[]).includes(value);
}

/** Sewing marks of one edge; anything unreadable is left out. */
function parseEdgeMarks(value: unknown): EdgeMarks | undefined {
  if (!isRecord(value)) return undefined;
  const isFraction = (at: unknown): at is number => typeof at === 'number' && at >= 0 && at <= 1;
  const marks: EdgeMarks = {};
  const allowance = asFiniteNumber(value.allowance);
  if (allowance !== null && allowance >= 0) marks.allowance = allowance;
  if (value.taped === true) marks.taped = true;
  if (Array.isArray(value.notches)) marks.notches = value.notches.filter(isFraction);
  if (Array.isArray(value.darts)) {
    marks.darts = value.darts.flatMap((dart): Dart[] => {
      const tip = isRecord(dart) ? parseVec2(dart.tip) : null;
      const width = isRecord(dart) ? asFiniteNumber(dart.width) : null;
      return isRecord(dart) && isFraction(dart.at) && tip && width !== null && width > 0
        ? [{ at: dart.at, width, tip }]
        : [];
    });
  }
  if (Array.isArray(value.pleats)) {
    marks.pleats = value.pleats.flatMap((pleat): Pleat[] => {
      if (!isRecord(pleat) || !isFraction(pleat.at)) return [];
      const [depth, gap, count] = [pleat.depth, pleat.gap, pleat.count].map(asFiniteNumber);
      if (!depth || depth < 0 || !gap || gap < 0 || !count || count < 1) return [];
      const bottom = asFiniteNumber(pleat.bottom);
      const kind = pleat.kind === 'box' || pleat.kind === 'inverted' ? pleat.kind : null;
      return [{ at: pleat.at, depth, gap, ...(kind && { kind }), ...(bottom && bottom > 0 && { bottom }), count: Math.min(Math.round(count), 200), ...(pleat.flip === true && { flip: true as const }), ...(pleat.pressed === true && { pressed: true as const }) }];
    });
  }
  return marks;
}

function parsePatternPoint(value: unknown): PatternPoint | null {
  if (!isRecord(value)) return null;

  const x = asFiniteNumber(value.x);
  const y = asFiniteNumber(value.y);
  if (x === null || y === null) return null;

  const point: PatternPoint = { x, y };

  if (value.outHandle !== undefined) {
    const outHandle = parseVec2(value.outHandle);
    if (!outHandle) return null;
    point.outHandle = outHandle;
  }

  if (value.inHandle !== undefined) {
    const inHandle = parseVec2(value.inHandle);
    if (!inHandle) return null;
    point.inHandle = inHandle;
  }

  if (point.inHandle && point.outHandle && (value.handleType === 'smooth' || value.handleType === 'symmetric')) {
    point.handleType = value.handleType;
  }
  const edge = parseEdgeMarks(value.edge);
  if (edge) point.edge = edge;

  return point;
}

function parsePoints(value: unknown): PatternPoint[] | null {
  if (!Array.isArray(value)) return null;
  const points = value.map(parsePatternPoint);
  return points.every((point) => point !== null) ? points : null;
}

function parseInnerLine(value: unknown): InnerLine | null {
  const points = isRecord(value) ? parsePoints(value.points) : null;
  if (!isRecord(value) || !points || points.length < 2) return null;
  const line: InnerLine = { points };
  if (value.closed === true && points.length >= 3) line.closed = true;
  if (line.closed && (value.cut === 'hole' || (value.cut === 'dart' && canSewShut(line)))) line.cut = value.cut;
  if (!line.closed && value.cut === 'slit') line.cut = 'slit';
  return line;
}

/** Unreadable buttons are left out, because nothing counts on their order. */
function parseButton(value: unknown): ButtonMark[] {
  const at = isRecord(value) ? parseVec2(value.at) : null;
  const size = isRecord(value) ? asFiniteNumber(value.size) : null;
  if (!isRecord(value) || !at || !size || size <= 0 || typeof value.id !== 'string') return [];
  if (value.kind !== 'button' && value.kind !== 'hole' && value.kind !== 'knot' && value.kind !== 'pin') return [];
  const button: ButtonMark = { id: value.id, kind: value.kind, at, size };
  if (value.along === true) button.along = true;
  if (typeof value.hole === 'string') button.hole = value.hole;
  if (value.open === true) button.open = true;
  return [button];
}

function parseBend(value: unknown): ArmBend[] {
  if (!isRecord(value)) return [];
  const at = asFiniteNumber(value.at);
  const down = parseVec3(value.down);
  const radius = asFiniteNumber(value.radius);
  return at === null || !down || radius === null ? [] : [{ at, down, radius }];
}

function parseWrap(value: unknown): Wrap | null {
  if (!isRecord(value) || !Array.isArray(value.sides)) return null;
  const radius = asFiniteNumber(value.radius);
  const top = asFiniteNumber(value.top);
  const sides = value.sides.map((side) => (Array.isArray(side) ? side.map(parseVec2) : []));
  if (radius === null || top === null || !sides.every((side): side is Vec2[] => side.length > 1 && !side.includes(null))) return null;
  return { radius, top, sides, ...(typeof value.whole === 'string' && { whole: value.whole }) };
}

function parsePlacement(value: unknown): PanelPlacement | null {
  if (!isRecord(value)) return null;

  const position = parseVec3(value.position);
  const rotationY = asFiniteNumber(value.rotationY);
  const curvature = asFiniteNumber(value.curvature);

  if (!position || rotationY === null || curvature === null || !isPlacementZone(value.zone)) {
    return null;
  }

  const placement: PanelPlacement = {
    zone: value.zone,
    position,
    rotationY,
    rotationX: asFiniteNumber(value.rotationX) ?? 0,
    rotationZ: asFiniteNumber(value.rotationZ) ?? 0,
    curvature,
  };
  // Projects saved before `moved` existed: only a piece turned by hand can be tilted.
  if (value.moved === true || placement.rotationX || placement.rotationZ) placement.moved = true;
  const turn = asFiniteNumber(value.turn);
  if (turn) placement.turn = turn;
  const shift = parseVec2(value.shift);
  if (shift) placement.shift = shift;
  if (Array.isArray(value.bends)) placement.bends = value.bends.flatMap(parseBend);
  if (value.flat === true) placement.flat = true;
  const wrap = parseWrap(value.wrap);
  if (wrap) placement.wrap = wrap;
  return placement;
}

function parseSwitches(value: Record<string, unknown>, layer: PatternPanel | LayerGroup): void {
  for (const key of ['hidden', 'off', 'locked'] as const) if (value[key] === true) layer[key] = true;
}

/** Unreadable groups are left out; their pieces are then in no group. */
function parseGroup(value: unknown): LayerGroup[] {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return [];
  const group: LayerGroup = { id: value.id, name: value.name };
  if (typeof value.parent === 'string') group.parent = value.parent;
  parseSwitches(value, group);
  return [group];
}

function parsePanel(value: unknown): PatternPanel | null {
  if (!isRecord(value)) return null;

  const { id, name, fabricId } = value;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof fabricId !== 'string') {
    return null;
  }
  const points = parsePoints(value.points);
  if (!points) return null;
  // Seams count on every line being there.
  const lines = Array.isArray(value.lines) ? value.lines.map(parseInnerLine) : [];
  if (!lines.every((line) => line !== null)) return null;

  const canvasOffset = parseVec2(value.canvasOffset);
  const placement = parsePlacement(value.placement);
  if (!canvasOffset || !placement) return null;

  const panel: PatternPanel = {
    id,
    name,
    points,
    fabricId,
    canvasOffset,
    placement,
  };

  if (lines.length > 0) panel.lines = lines;
  const buttons = Array.isArray(value.buttons) ? value.buttons.flatMap(parseButton) : [];
  if (buttons.length > 0) panel.buttons = buttons;

  if (value.pinnedEdges !== undefined) {
    if (!Array.isArray(value.pinnedEdges)) return null;
    const pinnedEdges: number[] = [];
    for (const rawEdge of value.pinnedEdges) {
      const edge = asNonNegativeInteger(rawEdge);
      if (edge === null) return null;
      pinnedEdges.push(edge);
    }
    panel.pinnedEdges = pinnedEdges;
  }

  if (typeof value.mirrorId === 'string') panel.mirrorId = value.mirrorId;
  const mirrorTurn = asFiniteNumber(value.mirrorTurn);
  if (mirrorTurn !== null) panel.mirrorTurn = mirrorTurn;
  const grain = asFiniteNumber(value.grain);
  if (grain !== null) panel.grain = grain;
  if (value.unrolled === true) panel.unrolled = true;
  if (typeof value.group === 'string') panel.group = value.group;
  parseSwitches(value, panel);

  return panel;
}

function parseSeam(value: unknown): Seam | null {
  if (!isRecord(value)) return null;

  const { id, panelA, panelB } = value;
  if (typeof id !== 'string' || typeof panelA !== 'string' || typeof panelB !== 'string') {
    return null;
  }
  if (typeof value.reversed !== 'boolean') return null;

  const edgeA = asNonNegativeInteger(value.edgeA);
  const edgeB = asNonNegativeInteger(value.edgeB);
  if (edgeA === null || edgeB === null) return null;

  const seam: Seam = { id, panelA, edgeA, panelB, edgeB, reversed: value.reversed };
  for (const key of ['countA', 'countB'] as const) {
    const count = asNonNegativeInteger(value[key]);
    if (count !== null && count > 1) seam[key] = count;
  }
  const { zip } = value;
  if (isRecord(zip) && (zip.from === 'start' || zip.from === 'end')) {
    seam.zip = { from: zip.from, opening: Math.max(0, Math.min(1, asFiniteNumber(zip.opening) ?? 1)) };
    if (value.open === true) seam.open = true;
  }
  return seam;
}

export function parseFabric(value: unknown): FabricPreset | null {
  if (!isRecord(value)) return null;

  const { id, name, description } = value;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof description !== 'string') {
    return null;
  }
  if (!isFabricCategory(value.category)) return null;

  const density = asFiniteNumber(value.density);
  const triKe = asFiniteNumber(value.triKe);
  const triKa = asFiniteNumber(value.triKa);
  const edgeKe = asFiniteNumber(value.edgeKe);
  const friction = asFiniteNumber(value.friction);
  const sheen = asFiniteNumber(value.sheen);
  const roughness = asFiniteNumber(value.roughness);
  const weaveScale = asFiniteNumber(value.weaveScale);

  if (
    density === null ||
    triKe === null ||
    triKa === null ||
    edgeKe === null ||
    friction === null ||
    sheen === null ||
    roughness === null ||
    weaveScale === null
  ) {
    return null;
  }

  if (!Array.isArray(value.color) || value.color.length !== 3) return null;
  const [r, g, b] = value.color;
  const red = asFiniteNumber(r);
  const green = asFiniteNumber(g);
  const blue = asFiniteNumber(b);
  if (red === null || green === null || blue === null) return null;

  const fabric: FabricPreset = {
    id,
    name,
    category: value.category,
    description,
    density,
    triKe,
    triKa,
    edgeKe,
    friction,
    color: [red, green, blue],
    sheen,
    roughness,
    weaveScale,
  };

  if (value.textureUrl !== undefined) {
    if (typeof value.textureUrl !== 'string') return null;
    // A web address would make the app contact that server; the app itself only saves embedded photos.
    if (value.textureUrl.startsWith('data:')) fabric.textureUrl = value.textureUrl;
  }

  return fabric;
}

export function parseMeasurements(value: unknown): AvatarMeasurements | null {
  if (!isRecord(value)) return null;

  const bustCm = asFiniteNumber(value.bustCm);
  const waistCm = asFiniteNumber(value.waistCm);
  const hipCm = asFiniteNumber(value.hipCm);
  const heightCm = asFiniteNumber(value.heightCm);

  if (bustCm === null || waistCm === null || hipCm === null || heightCm === null) {
    return null;
  }

  const measurements: AvatarMeasurements = { bustCm, waistCm, hipCm, heightCm };
  for (const key of ['shoulderCm', 'backCm', 'armCm', 'legCm', 'neckCm', 'upperArmCm', 'thighCm'] as const) {
    const size = asFiniteNumber(value[key]);
    if (size !== null && size > 0) measurements[key] = size;
  }
  return measurements;
}

function parseReference(value: unknown): SheetReference | null {
  if (!isRecord(value) || typeof value.fileId !== 'string' || typeof value.name !== 'string') return null;
  const page = asNonNegativeInteger(value.page);
  const pageCount = asNonNegativeInteger(value.pageCount);
  const pageWidth = asFiniteNumber(value.pageWidth);
  const pageHeight = asFiniteNumber(value.pageHeight);
  const scale = asFiniteNumber(value.scale);
  const x = asFiniteNumber(value.x);
  const y = asFiniteNumber(value.y);
  if (!page || !pageCount || page > pageCount || x === null || y === null) return null;
  if (!(pageWidth && pageWidth > 0 && pageHeight && pageHeight > 0 && scale && scale > 0)) return null;
  const { fileId, name } = value;
  const reference: SheetReference = { fileId, name, page, pageCount, pageWidth, pageHeight, scale, x, y, hidden: value.hidden === true };
  if (value.joined === undefined) return reference;
  const joined = parseJoinedPages(value.joined, pageCount);
  return joined && { ...reference, joined };
}

function parseJoinedPages(value: unknown, pageCount: number): JoinedPages | null {
  if (!isRecord(value) || !isRecord(value.box) || !Array.isArray(value.tiles) || value.tiles.length === 0) return null;
  const x = asFiniteNumber(value.box.x);
  const y = asFiniteNumber(value.box.y);
  const width = asFiniteNumber(value.box.width);
  const height = asFiniteNumber(value.box.height);
  if (x === null || y === null || !(width && width > 0 && height && height > 0)) return null;
  const tiles: PageTile[] = [];
  for (const tile of value.tiles) {
    if (!isRecord(tile)) return null;
    const page = asNonNegativeInteger(tile.page);
    const col = asNonNegativeInteger(tile.col);
    const row = asNonNegativeInteger(tile.row);
    if (!page || page > pageCount || col === null || row === null) return null;
    tiles.push({ page, col, row });
  }
  return { box: { x, y, width, height }, tiles };
}

function parseProject(value: unknown): GarmentProject | null {
  if (!isRecord(value)) return null;

  // Reject documents written by a future/incompatible format. A missing
  // version is tolerated so hand-authored fixtures remain loadable.
  if (value.version !== undefined && value.version !== PROJECT_VERSION) return null;

  // Support both the flat format written by serializeProject and the nested
  // { version, project } envelope used by some early builds.
  const source = isRecord(value.project) ? value.project : value;

  if (typeof source.name !== 'string') return null;
  if (!Array.isArray(source.panels)) return null;
  if (!Array.isArray(source.seams)) return null;
  if (!Array.isArray(source.fabrics)) return null;

  const panels: PatternPanel[] = [];
  for (const rawPanel of source.panels) {
    const panel = parsePanel(rawPanel);
    if (!panel) return null;
    panels.push(panel);
  }

  const seams: Seam[] = [];
  for (const rawSeam of source.seams) {
    const seam = parseSeam(rawSeam);
    if (!seam) return null;
    seams.push(seam);
  }

  const fabrics: FabricPreset[] = [];
  for (const rawFabric of source.fabrics) {
    const fabric = parseFabric(rawFabric);
    if (!fabric) return null;
    fabrics.push(fabric);
  }

  let selectedPanelId: string | null = null;
  if (source.selectedPanelId !== undefined && source.selectedPanelId !== null) {
    if (typeof source.selectedPanelId !== 'string') return null;
    selectedPanelId = source.selectedPanelId;
  }

  const project: GarmentProject = {
    name: source.name,
    panels,
    seams,
    fabrics,
    selectedPanelId,
  };

  if (source.avatarGender !== undefined) {
    if (source.avatarGender !== 'female' && source.avatarGender !== 'male') return null;
    project.avatarGender = source.avatarGender;
  }

  if (source.measurements !== undefined) {
    const measurements = parseMeasurements(source.measurements);
    if (!measurements) return null;
    project.measurements = measurements;
  }

  if (Array.isArray(source.groups)) project.groups = source.groups.flatMap(parseGroup);
  tidyLayers(project);

  const pressure = asFiniteNumber(source.pressure);
  if (pressure !== null && pressure > 0) project.pressure = Math.min(pressure, MAX_PRESSURE);
  if (source.hideBody === true) project.hideBody = true;

  // A broken reference sheet is dropped; the pieces are worth more than the sheet.
  const reference = parseReference(source.reference);
  if (reference) {
    project.reference = reference;
    if (typeof source.referenceFile === 'string' && source.referenceFile.startsWith('data:')) {
      project.referenceFile = source.referenceFile;
    }
  }

  return project;
}

/**
 * Serialize a project to the pretty-printed autosave format.
 * The document is a plain GarmentProject plus a top-level `version` marker.
 * Fabrics added on this device are included only when a piece uses them.
 */
export function serializeProject(project: GarmentProject): string {
  const used = new Set(project.panels.map((panel) => panel.fabricId));
  const fabrics = project.fabrics.filter((fabric) => isBuiltInFabric(fabric.id) || used.has(fabric.id));
  return JSON.stringify({ ...project, fabrics, version: PROJECT_VERSION }, null, 2);
}

/**
 * Parse and validate an autosave document.
 *
 * Returns `null` for invalid JSON, unknown versions or any schema mismatch so
 * callers can fall back to a fresh project without a try/catch of their own.
 */
export function parseProjectJson(jsonText: string): GarmentProject | null {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  try {
    return parseProject(parsed);
  } catch {
    return null;
  }
}

export function getLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    // Accessing localStorage can throw in sandboxed iframes / privacy modes.
    return null;
  }
}

/** The projects of all open tabs, in tab order. */
export interface OpenTabs {
  projects: GarmentProject[];
  activeIndex: number;
}

/** `tabs` holds null in the place of the active project. Fabrics are stored once, because their photos are big. */
export function serializeTabs({ projects, activeIndex }: OpenTabs): string {
  const active = projects[activeIndex]!;
  const used = new Set(projects.flatMap((project) => project.panels.map((panel) => panel.fabricId)));
  const fabrics = active.fabrics.filter((fabric) => isBuiltInFabric(fabric.id) || used.has(fabric.id));
  const tabs = projects.map((project) => (project === active ? null : { ...project, fabrics: undefined }));
  return JSON.stringify({ ...active, fabrics, version: PROJECT_VERSION, tabs });
}

/** Tabs that cannot be read are left out. Returns `null` when none can. */
export function parseTabsJson(jsonText: string): OpenTabs | null {
  const doc: unknown = JSON.parse(jsonText);
  if (!isRecord(doc)) return null;
  const projects: GarmentProject[] = [];
  let activeIndex = 0;
  for (const tab of Array.isArray(doc.tabs) ? doc.tabs : [null]) {
    const project = parseProject(isRecord(tab) ? { ...tab, fabrics: doc.fabrics } : doc);
    if (!project) continue;
    if (tab === null) activeIndex = projects.length;
    projects.push(project);
  }
  return projects.length > 0 ? { projects, activeIndex } : null;
}

/** Persist an autosave snapshot. Never throws; returns false when it was not stored (quota, private mode). */
export function saveAutosave(open: OpenTabs): boolean {
  try {
    const storage = getLocalStorage();
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, serializeTabs(open));
    return true;
  } catch {
    // Autosave is best-effort; the editor continues with in-memory state.
    return false;
  }
}

/** Load the latest autosave snapshot, or `null` when absent/corrupt. */
export function loadAutosave(): OpenTabs | null {
  try {
    const storage = getLocalStorage();
    if (!storage) return null;
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parseTabsJson(raw);
  } catch {
    return null;
  }
}

/** Remove the autosave snapshot. Never throws. */
export function clearAutosave(): void {
  try {
    const storage = getLocalStorage();
    if (!storage) return;
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing useful to do if storage is unavailable.
  }
}
