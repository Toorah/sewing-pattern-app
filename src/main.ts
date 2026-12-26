// Changed from upstream Atelier 3D: Duplicate Selected Panel menu item; copies are placed clear of other panels.
// Atelier 3D — Multi-tab studio wiring 2D Pattern Editor, Avatar Measurements, Fabric Inspector,
// Dropdown Menus, Project Storage, and 3D WebGPU NeDO Solver
// Changed from upstream Atelier 3D: Seam Colours toggle; snapping and linked mirrored pieces; 2D and 3D side by side
// with a side panel; menus; piece names; undo for the body; editing the pattern resets the garment; pen and finger controls; piece actions in ActionBar.ts; fabric library shared by all
// open projects; reference file behind the pieces, and pieces made from it; move and turn handles in 3D;
// switches for the sewing marks, also when printing; all open tabs return after a reload;
// choice of design and light or dark; shortcuts run from the table in ui/shortcuts.ts;
// buttons and zippers that open and close; build number and list of changes; sleeves placed around an arm;
// a linked tablet sends its pattern to the computer; privacy and cookies; pressure inside closed shapes;
// library of presets and own patterns; layers; frame rate in the 3D view; wind.
import type { AvatarMeasurements, FabricPreset, GarmentProject, PatternPanel, PlacementZone, SheetReference } from './types';
import { PRESETS, type Preset } from './pattern/presets';
import { closedButtons, closureState, renewButtons, setAllOpen } from './pattern/closures';
import { exportPanelsToSvg, importSvgToPanels } from './pattern/svgIO';
import { exportPanelsToPdf, planPdfTiles, type PaperFormat } from './pattern/pdfExport';
import { MARK_KINDS, type MarkKind } from './pattern/marks';
import { CM_PER_POINT } from './pattern/reference';
import { groupLayers, hasFlag, moveLayer, tidyLayers, ungroupLayers, wornPieces } from './pattern/layers';
import { closedShapes, MAX_PRESSURE } from './pattern/pressure';
import { armPlacement, type Arm } from './pattern/onArm';
import { legPlacement } from './pattern/onLeg';
import { movePlacement, type Triple } from './pattern/placement';
import { useLightSeamColors } from './pattern/seamColors';
import { buildGarmentMesh } from './pattern/triangulate';
import { isBuiltInFabric } from './fabric/presets';
import {
  addFabricCopy,
  adoptProjectFabrics,
  FALLBACK_FABRIC_ID,
  followLinkedFabrics,
  loadLibrary,
  saveLibrary,
} from './fabric/library';
import { FabricPanel } from './ui/FabricPanel';
import { ActionBar } from './ui/ActionBar';
import { AvatarPanel } from './ui/AvatarPanel';
import { initChangeList } from './ui/changeList';
import { initTextDialog } from './ui/textDialog';
import { ImportDialog, type ImportChoice } from './ui/ImportDialog';
import { LayersPanel } from './ui/LayersPanel';
import { LibraryDialog } from './ui/LibraryDialog';
import { LinkDialog } from './ui/LinkDialog';
import { openReference } from './ui/referenceSource';
import { PatternEditor2D, type EditorTool } from './ui/PatternEditor2D';
import { attachStaticKeys, fillShortcutList, isUsable, pressShortcut, pressTarget } from './ui/shortcuts';
import { isDesktopLayout, isLightTheme, onThemeChange, savedLayout, setLayout, setThemeOption } from './ui/theme';
import { getDefaultMeasurements, type AvatarGender } from './sim/avatar';
import { loadAvatar, type LoadedAvatar } from './sim/avatarLoader';
import { shapeBody, type ShapedBody } from './sim/bodyShape';
import { startAround } from './sim/startAround';
import { computeSkinMatrices, evaluateSkeletalClip } from './sim/skeleton';
import { StepPacer } from './sim/stepPacer';
import { NedoSolver, type NedoShaderBundle } from './sim/NedoSolver';
import { Viewport3D } from './sim/Viewport3D';
import { FIT_COLORS } from './sim/fitColors';
import { WIGGLE_STEPS, wigglePush, type WiggleKind } from './sim/wiggle';
import { windAt, windSide, type WindStrength } from './sim/wind';
import type { FigureFinishId, StudioSceneId } from './sim/studioScenes';
import { blobToDataUrl, dataUrlToBlob, getReferenceFile, pruneReferenceFiles, putReferenceFile } from './project/referenceStore';
import { loadAutosave, parseProjectJson, saveAutosave, serializeProject, STORAGE_KEY } from './project/storage';
import { decodeFromDevice, decodeShareHash, encodeForDevice, encodeShareHash, isShareHash } from './project/shareLink';
import { isLinkHash } from './project/pairing';

interface GarmentTab {
  id: string;
  project: GarmentProject;
  undoStack: string[];
  redoStack: string[];
}

const MAX_UNDO_HISTORY = 60;
/** The shortest message limit among common chat apps is Discord's 2,000 characters. */
const SAFE_LINK_LENGTH = 2000;

function snapshotPatternState(project: GarmentProject): string {
  return JSON.stringify({
    panels: project.panels,
    groups: project.groups,
    seams: project.seams,
    selectedPanelId: project.selectedPanelId,
    reference: project.reference,
    avatarGender: project.avatarGender,
    measurements: project.measurements,
    pressure: project.pressure,
  });
}

/** The pieces and seams as text, to see whether anything besides `ignored` changed. */
function patternText({ panels, seams, groups }: Pick<GarmentProject, 'panels' | 'seams' | 'groups'>, ignored: readonly string[]): string {
  return JSON.stringify([panels, seams, groups], (key, value) => (ignored.includes(key) ? undefined : value));
}
/** Fields that the garment on the body does not depend on. */
const FLAT_ONLY = ['name', 'canvasOffset', 'mirrorId', 'notches', 'allowance', 'group', 'hidden', 'off', 'locked'];
/** As patternText, but only of what is part of the garment. */
function wornText(project: GarmentProject, ignored = FLAT_ONLY): string {
  return patternText({ panels: wornPieces(project), seams: project.seams }, ignored);
}

function applyPatternSnapshot(project: GarmentProject, snap: string): void {
  const parsed = JSON.parse(snap) as {
    panels: PatternPanel[];
    groups?: GarmentProject['groups'];
    seams: GarmentProject['seams'];
    selectedPanelId: string | null;
    reference?: SheetReference;
    avatarGender: AvatarGender;
    measurements: AvatarMeasurements;
    pressure?: number;
  };
  project.pressure = parsed.pressure;
  project.avatarGender = parsed.avatarGender;
  project.measurements = parsed.measurements;
  project.panels = parsed.panels;
  project.groups = parsed.groups;
  project.seams = parsed.seams;
  project.selectedPanelId = parsed.selectedPanelId;
  project.reference = parsed.reference;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
  return res.text();
}

function downloadText(filename: string, content: string, mime = 'image/svg+xml'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function normalizePanelFabrics(panels: PatternPanel[], fabrics: FabricPreset[]): void {
  const valid = new Set(fabrics.map((f) => f.id));
  for (const p of panels) {
    if (!valid.has(p.fabricId)) p.fabricId = FALLBACK_FABRIC_ID;
  }
}

function createPresetProject(preset: Preset | null, fabrics: FabricPreset[]): GarmentProject {
  const { panels, seams, groups }: ReturnType<Preset['create']> = preset?.create() ?? { panels: [], seams: [] };
  if (groups) normalizePanelFabrics(panels, fabrics);
  else for (const p of panels) p.fabricId = FALLBACK_FABRIC_ID;
  return {
    name: preset?.name ?? 'Untitled Pattern',
    panels,
    ...(groups && { groups }),
    seams,
    fabrics,
    selectedPanelId: panels[0]?.id ?? null,
    ...(preset?.pressure && { pressure: preset.pressure }),
    ...(preset?.hideBody && { hideBody: true }),
    avatarGender: 'female',
    measurements: getDefaultMeasurements('female'),
  };
}

async function main(): Promise<void> {
  const statsEl = document.getElementById('stats-3d')!;
  const canvas3d = document.getElementById('viewport-3d') as HTMLCanvasElement;
  const editorHost = document.getElementById('pattern-editor-host')!;
  const avatarHost = document.getElementById('avatar-panel-host')!;
  const fabricHost = document.getElementById('fabric-panel-host')!;
  const tabsListEl = document.getElementById('tabs-list')!;

  const noticeEl = document.getElementById('notice')!;
  const noticeAction = document.getElementById('notice-action') as HTMLButtonElement;
  const hideNotice = () => {
    noticeEl.hidden = true;
  };
  const showNotice = (msg: string, action?: { label: string; run: () => void }) => {
    document.getElementById('notice-text')!.textContent = msg;
    noticeEl.classList.remove('error');
    noticeEl.hidden = false;
    noticeAction.hidden = !action;
    noticeAction.textContent = action?.label ?? '';
    noticeAction.onclick = () => {
      hideNotice();
      action?.run();
    };
  };
  const showError = (msg: string) => {
    showNotice(msg);
    noticeEl.classList.add('error');
  };
  document.getElementById('notice-close')!.addEventListener('click', hideNotice);

  const setToggle = (el: HTMLElement, on: boolean) => {
    el.classList.toggle('active', on);
    el.setAttribute('aria-pressed', String(on));
  };

  // Dropdown menu wiring (click trigger to toggle, click item or outside to close)
  const dropdowns = Array.from(document.querySelectorAll<HTMLElement>('.dropdown'));
  const pressItems = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-press]'));
  /** Menu items that stand for another button look like it. */
  const syncPressItems = () => {
    for (const item of pressItems) {
      // Only in the menu: outside it, a button would stay disabled until a menu opens again.
      item.disabled = item.classList.contains('menu-item') && !isUsable(item);
      if (item.classList.contains('menu-toggle')) setToggle(item, pressTarget(item).classList.contains('active'));
    }
  };
  for (const item of pressItems) {
    item.addEventListener('click', () => {
      pressTarget(item).click();
      if (item.classList.contains('menu-toggle')) syncPressItems();
      else closeMenus();
    });
  }
  const setMenuOpen = (d: HTMLElement, open: boolean) => {
    if (open) syncPressItems();
    d.classList.toggle('open', open);
    if (!open) d.querySelector<HTMLElement>('.submenu')?.hidePopover();
    d.querySelector('.menu-trigger')?.setAttribute('aria-expanded', String(open));
  };
  const closeMenus = () => dropdowns.forEach((d) => setMenuOpen(d, false));
  let openedByPointing: HTMLElement | null = null;
  for (const dd of dropdowns) {
    const trigger = dd.querySelector<HTMLButtonElement>('.menu-trigger');
    trigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      // A click on the name of a menu that pointing has just opened leaves it open.
      const wasOpen = dd.classList.contains('open') && openedByPointing !== dd;
      openedByPointing = null;
      closeMenus();
      if (!wasOpen) setMenuOpen(dd, true);
    });
    // Once a menu of the menu bar is open, pointing at another one opens that.
    trigger?.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse' || dd.classList.contains('open')) return;
      if (!dd.closest('.menubar')?.querySelector('.dropdown.open')) return;
      closeMenus();
      setMenuOpen(dd, true);
      openedByPointing = dd;
    });
    dd.querySelector('.dropdown-menu')?.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }
  for (const trigger of document.querySelectorAll<HTMLButtonElement>('.submenu-trigger')) {
    const submenu = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const open = () => {
      submenu.showPopover();
      const at = trigger.getBoundingClientRect();
      submenu.style.left = `${Math.min(at.right, window.innerWidth - submenu.offsetWidth - 8)}px`;
      // Its first item is level with this one, if there is room below.
      submenu.style.top = `${Math.max(8, Math.min(at.top - 7, window.innerHeight - submenu.offsetHeight - 8))}px`;
    };
    trigger.addEventListener('click', open);
    submenu.addEventListener('toggle', (e) => trigger.setAttribute('aria-expanded', String((e as ToggleEvent).newState === 'open')));
    // A mouse opens it by pointing, and closes it by pointing at another item.
    trigger.closest('.dropdown-menu')!.addEventListener('pointerover', (e) => {
      const { pointerType, target } = e as PointerEvent;
      if (pointerType !== 'mouse' || submenu.contains(target as Node)) return;
      if (!trigger.contains(target as Node)) submenu.hidePopover();
      else if (!trigger.disabled) open();
    });
  }
  window.addEventListener('click', closeMenus);
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeMenus();
    for (const modal of document.querySelectorAll<HTMLElement>('.modal-backdrop')) modal.hidden = true;
  });

  // Initialize tabs (restore autosave if present)
  let nextTabNum = 1;
  const makeTabId = () => `tab-${nextTabNum++}`;
  const library = loadLibrary();
  const persistLibrary = () => {
    if (!saveLibrary(library)) {
      // Not showError: rebuilding the garment clears errors.
      showNotice('This device could not store your fabrics. Its browser storage may be full. Remove a fabric photo and try again.');
    }
  };
  const saved = loadAutosave();
  // Files of projects that were closed or replaced before this visit.
  pruneReferenceFiles(new Set(saved?.projects.map((p) => p.reference?.fileId))).catch((err) => console.error('Reference storage:', err));
  if (saved) {
    const known = library.length;
    for (const project of saved.projects) {
      adoptProjectFabrics(project, library);
      normalizePanelFabrics(project.panels, project.fabrics);
    }
    if (library.length > known) persistLibrary();
  }
  const initialProjects = saved?.projects ?? [createPresetProject(PRESETS[0]!, library)];
  const tabs: GarmentTab[] = initialProjects.map((project) => ({ id: makeTabId(), project, undoStack: [], redoStack: [] }));
  let activeTabId = tabs[saved?.activeIndex ?? 0]!.id;

  const getActiveTab = (): GarmentTab => {
    return tabs.find((t) => t.id === activeTabId) ?? tabs[0]!;
  };

  const getProject = (): GarmentProject => getActiveTab().project;

  function pushUndoState(): void {
    const tab = getActiveTab();
    storeBody();
    const snap = snapshotPatternState(tab.project);
    if (tab.undoStack[tab.undoStack.length - 1] === snap) return;
    tab.undoStack.push(snap);
    if (tab.undoStack.length > MAX_UNDO_HISTORY) tab.undoStack.shift();
    tab.redoStack.length = 0;
  }

  const initialProject = getProject();
  let avatarGender: AvatarGender = initialProject.avatarGender ?? 'female';
  const measurementsByGender: Record<AvatarGender, AvatarMeasurements> = {
    female: getDefaultMeasurements('female'),
    male: getDefaultMeasurements('male'),
  };
  if (initialProject.measurements) {
    measurementsByGender[avatarGender] = { ...initialProject.measurements };
  }
  let measurements: AvatarMeasurements = measurementsByGender[avatarGender];

  function storeBody(): void {
    const project = getProject();
    project.avatarGender = avatarGender;
    project.measurements = measurements;
  }

  /** Show the body of the active project. */
  function loadBody(): void {
    const project = getProject();
    avatarGender = project.avatarGender ?? 'female';
    measurements = { ...(project.measurements ?? measurementsByGender[avatarGender]) };
    measurementsByGender[avatarGender] = { ...measurements };
    avatarSelect.value = avatarGender;
    shapeMannequin();
  }

  /** Give the mannequin the current sizes. */
  function shapeMannequin(): void {
    if (!viewport || !avatars) return;
    const sizes = JSON.stringify([avatarGender, measurements]);
    if (body && sizes === bodySizes) return;
    bodySizes = sizes;
    const avatar = avatars[avatarGender];
    body = shapeBody(avatar, measurements);
    viewport.setBody(body, avatar.mesh.indices);
    viewport.floorY = body.floorY;
  }

  let device: GPUDevice | null = null;
  let shaders: NedoShaderBundle | null = null;
  let weightsF32: Float32Array | null = null;
  let avatars: Record<AvatarGender, LoadedAvatar> | null = null;
  let body: ShapedBody | null = null;
  let bodySizes = '';
  let viewport: Viewport3D | null = null;
  let solver: NedoSolver | null = null;
  let simPaused = true;
  let simStepsSinceReset = 0;
  let pacer = new StepPacer();
  /** The step at which the cloth was last set in motion: for some time after it, frames do as many steps as they can. */
  let movedAtStep = 0;
  /** The running wiggle with its next step, or null while the garment is not wiggled. */
  let wiggle: { kind: WiggleKind; step: number } | null = null;
  /** Wind blows whenever the garment is simulated. */
  let windOn = false;
  let windStrength: WindStrength = 'medium';
  /** Degrees around the vertical axis from the front of the mannequin. */
  let windFrom = 0;
  /** A button was closed while paused: the garment hangs as before until the simulation starts, which sews it again. */
  let sewAgainOnRun = false;
  /** How far the order of the layers moved each piece when the garment was last built, and then the body. */
  let layerShifts: Map<string, Triple> = new Map();
  let bodyShifts: Map<string, Triple> = new Map();
  /** From this step on, seams and gravity have their full strength. */
  const SEWN_STEPS = 42;
  /** Cloth has nearly settled this long after it was set in motion. One step per frame is enough then, and saves power. */
  const SETTLING_STEPS = 900;

  const qualityConfig = {
    fast: { edgeCm: 3.0, iters: 16 },
    studio: { edgeCm: 2.2, iters: 24 },
    high: { edgeCm: 1.8, iters: 28 },
    veryHigh: { edgeCm: 1.2, iters: 32 },
  } as const;
  let meshEdgeCm = 2.2;
  let nedoIters = 24;
  let halfPrecision = false;

  const base = import.meta.env.BASE_URL;

  if (!navigator.gpu) {
    statsEl.textContent = 'This browser cannot show the 3D view. Drafting still works. For 3D, use a current version of Chrome, Edge or Safari.';
  } else {
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('no usable graphics device');
      halfPrecision = adapter.features.has('shader-f16');
      device = await adapter.requestDevice({ requiredFeatures: halfPrecision ? ['shader-f16'] : [] });
      device.addEventListener('uncapturederror', (e) => {
        console.error('WebGPU error:', e.error);
        showError(`The 3D view ran into a problem: ${e.error?.message ?? String(e.error)}`);
      });
      // The system stops the graphics device when a step keeps it busy for too long.
      void device.lost.then((info) => {
        console.error('WebGPU device lost:', info.message);
        showError('The 3D view was stopped, probably because it was too much for this device. Reload the page, which keeps your patterns, and choose a lower Cloth detail in the Garment menu.');
      });

      // New with every build, so that a cached shader never runs with newer code.
      const q = `?v=${__BUILD__.commit}`;
      const [weightsBuf, physics, collision, common, reduce, encode, update, scale, apply, renderCode, femaleAv, maleAv] = await Promise.all([
        fetch(`${base}weights.bin${q}`).then((r) => r.arrayBuffer()),
        fetchText(`${base}shaders/physics.wgsl${q}`),
        fetchText(`${base}shaders/collision.wgsl${q}`),
        fetchText(`${base}shaders/nedo_common.wgsl${q}`),
        fetchText(`${base}shaders/nedo_reduce.wgsl${q}`),
        fetchText(`${base}shaders/nedo_encode.wgsl${q}`),
        fetchText(`${base}shaders/nedo_update.wgsl${q}`),
        fetchText(`${base}shaders/nedo_scale.wgsl${q}`),
        fetchText(`${base}shaders/nedo_apply.wgsl${q}`),
        fetchText(`${base}shaders/render.wgsl${q}`),
        loadAvatar(base, 'female'),
        loadAvatar(base, 'male'),
      ]);

      weightsF32 = new Float32Array(weightsBuf);
      shaders = { physics, collision, common, reduce, encode, update, scale, apply };
      avatars = { female: femaleAv, male: maleAv };
      viewport = new Viewport3D(device, canvas3d, renderCode);
      syncWindArrow();
      shapeMannequin();
      viewport.onPanelSelect = (panelIndex) => {
        const project = getProject();
        const panel = project.panels[panelIndex];
        if (panel && project.selectedPanelId !== panel.id) {
          project.selectedPanelId = panel.id;
          syncUI();
        }
      };
      viewport.onPanelArrangeCommit = (panelIndex, move) => {
        const { panels } = getProject();
        const panel = panels[panelIndex];
        if (!panel) return;
        pushUndoState();
        // It was moved from where it is shown. The others stay there too, although this one may not push them out now.
        placeAsShown(panel, layerShifts);
        for (const p of panels) placeAsShown(p, bodyShifts);
        panel.placement = movePlacement(panel.placement, move);
        syncUI();
        scheduleAutosave();
        rebuildSimulation(false); // the order of the layers may move it again
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      statsEl.textContent = `The 3D view could not start: ${msg}`;
    }
  }

  let remeshTimer: number | null = null;
  let remeshRun: boolean | undefined;
  let autosaveTimer: number | null = null;
  let autosaveFailed = false;

  function scheduleAutosave(): void {
    if (autosaveTimer !== null) window.clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(() => {
      autosaveTimer = null;
      storeBody();
      const stored = saveAutosave({ projects: tabs.map((t) => t.project), activeIndex: tabs.indexOf(getActiveTab()) });
      if (!stored && !autosaveFailed) {
        showNotice('This device could not store your open patterns, so a reload would lose recent changes. Use Save project in the File menu.');
      }
      autosaveFailed = !stored;
      void sendToComputer();
    }, 350);
  }

  const simToggleBtn = document.getElementById('btn-sim-toggle')!;
  function setSimPaused(paused: boolean): void {
    simPaused = paused;
    setToggle(simToggleBtn, !simPaused);
    syncArranging();
  }

  const wiggleKinds: readonly WiggleKind[] = ['strong', 'fast'];
  const wiggleBtns = wiggleKinds.map((kind) => document.getElementById(`btn-wiggle-${kind}`) as HTMLButtonElement);
  const wiggleMenuBtn = document.getElementById('btn-wiggle') as HTMLButtonElement;
  const wiggleNotice = document.getElementById('wiggle-notice')!;
  const wiggleBar = document.getElementById('wiggle-progress') as HTMLProgressElement;
  wiggleBar.max = WIGGLE_STEPS;
  function setWiggle(kind: WiggleKind | null): void {
    wiggle = kind && { kind, step: 0 };
    wiggleBar.value = 0;
    wiggleNotice.hidden = !kind;
    wiggleBtns.forEach((btn, i) => setToggle(btn, wiggleKinds[i] === kind));
  }
  wiggleBtns.forEach((btn, i) => btn.addEventListener('click', () => {
    setWiggle(wiggle?.kind === wiggleKinds[i] ? null : wiggleKinds[i]!);
    closeMenus(); // they cover the fabric
  }));
  document.getElementById('wiggle-stop')!.addEventListener('click', () => setWiggle(null));

  const windBtn = document.getElementById('btn-wind')!;
  function syncWindArrow(): void {
    if (viewport) viewport.windFrom = windOn ? windFrom : null;
  }
  function setWind(on: boolean): void {
    windOn = on;
    movedAtStep = simStepsSinceReset; // without wind it settles again
    setToggle(windBtn, on);
    document.getElementById('wind-controls')!.hidden = !on;
    syncWindArrow();
  }
  windBtn.addEventListener('click', () => {
    setWind(!windOn);
    closeMenus(); // they cover the controls
  });
  document.getElementById('wind-close')!.addEventListener('click', () => setWind(false));
  const windBtns = document.querySelectorAll<HTMLButtonElement>('[data-wind]');
  function setWindStrength(strength: WindStrength): void {
    windStrength = strength;
    for (const btn of windBtns) setToggle(btn, btn.dataset.wind === strength);
  }
  for (const btn of windBtns) btn.addEventListener('click', () => setWindStrength(btn.dataset.wind as WindStrength));
  setWindStrength(windStrength);
  const windInput = document.getElementById('inp-wind-from') as HTMLInputElement;
  function syncWindFrom(): void {
    windFrom = Number(windInput.value);
    const text = `${windFrom}°, ${windSide(windFrom)}`;
    document.getElementById('wind-from')!.textContent = text;
    windInput.setAttribute('aria-valuetext', text);
    syncWindArrow();
  }
  windInput.addEventListener('input', syncWindFrom);
  syncWindFrom();

  const fastenBtn = document.getElementById('btn-fasten')!;
  fastenBtn.addEventListener('click', () => {
    pushUndoState();
    const before = closedButtons(getProject().panels);
    setAllOpen(getProject(), closureState(getProject()) === 'closed');
    syncUI();
    scheduleAutosave();
    void updateClosures(before);
  });
  const pressureInput = document.getElementById('inp-pressure') as HTMLInputElement;
  pressureInput.max = String(MAX_PRESSURE);
  let changingPressure = false;
  pressureInput.addEventListener('input', () => {
    if (!changingPressure) pushUndoState(); // one step for the whole drag
    changingPressure = true;
    getProject().pressure = Number(pressureInput.value); // the next simulation step uses it
    movedAtStep = simStepsSinceReset;
    scheduleAutosave();
  });
  pressureInput.addEventListener('change', () => {
    changingPressure = false;
    syncUI();
  });
  const arrangeBtn = document.getElementById('btn-sim-arrange')!;
  const grabBtn = document.getElementById('btn-grab3d') as HTMLButtonElement;
  /** Pieces can be moved only at their start positions: paused, with no simulation step taken yet. */
  function syncArranging(): void {
    if (!viewport) return;
    const arranging = simPaused && simStepsSinceReset === 0 && solver !== null;
    viewport.arrangeMode = arranging;
    grabBtn.disabled = arranging; // there is no moving cloth to pull
    if (arranging && viewport.tool === 'grab') setPullCloth(false);
    syncStatus();
  }

  function setPullCloth(on: boolean): void {
    if (!viewport) return;
    viewport.tool = on ? 'grab' : 'orbit';
    setToggle(grabBtn, on);
    canvas3d.style.cursor = on ? 'crosshair' : 'grab';
  }

  /** The view that fills the workspace, or '' while both are shown. */
  type FullView = '' | '2d' | '3d';
  const FULL_KEY = 'atelier-3d-fullscreen';
  let fullView = (['2d', '3d'].find((view) => view === localStorage.getItem(FULL_KEY)) ?? '') as FullView;
  let showGarment = true;
  const garmentVisible = () => fullView !== '2d' && showGarment;
  /** Set when the garment must be rebuilt the next time it is on screen. */
  let pendingRebuild: { run?: boolean } | null = null;

  function syncStatus(): void {
    if (!viewport) return; // it says why there is no 3D view
    const canWiggle = !simPaused && garmentVisible();
    for (const btn of [wiggleMenuBtn, ...wiggleBtns]) btn.disabled = !canWiggle;
    if (!canWiggle) setWiggle(null);
    const { panels } = getProject();
    if (!garmentVisible()) statsEl.textContent = '';
    else if (panels.length === 0) statsEl.textContent = 'No pieces yet. Draw one in the pattern.';
    else if (wornPieces(getProject()).length === 0) statsEl.textContent = 'Every piece is turned off in Layers.';
    else statsEl.textContent = viewport.arrangeMode ? 'Move and turn the pieces here, or press Simulate to sew them.' : '';
  }

  /** Puts the pieces around the body again and simulates if `run`, pauses if it is false, or else goes on as before. */
  function rebuildSimulation(run?: boolean): void {
    if (remeshTimer !== null) {
      window.clearTimeout(remeshTimer);
      remeshTimer = null;
      run ??= remeshRun;
    }
    if (!device || !shaders || !weightsF32 || !viewport || !avatars || !body) return;
    if (!garmentVisible()) {
      pendingRebuild = { run: run ?? pendingRebuild?.run };
      return;
    }
    run ??= pendingRebuild?.run;
    pendingRebuild = null;
    sewAgainOnRun = false;
    const project = getProject();
    const worn = wornPieces(project);
    viewport.bindSolver(null);
    if (worn.length === 0) {
      solver?.destroy();
      solver = null;
      syncArranging();
      return;
    }
    try {
      const mesh = buildGarmentMesh(worn, project.seams, project.fabrics, meshEdgeCm);
      bodyShifts = startAround(mesh, worn, body);
      layerShifts = mesh.layerShifts;
      // Everything else counts the pieces of the project, also those that are turned off.
      const numbers = worn.map(({ id }) => project.panels.findIndex((p) => p.id === id));
      mesh.panelIds.forEach((piece, v) => (mesh.panelIds[v] = numbers[piece]!));
      const av = avatars[avatarGender];
      solver?.destroy();
      solver = new NedoSolver(device, shaders, weightsF32, mesh, body.sdf, halfPrecision);
      const restSkin = computeSkinMatrices(av.rig, evaluateSkeletalClip('idle', 0));
      viewport.updateBoneMatrices(restSkin.skinMatrices);
      solver.updateLimbCapsules(restSkin.limbCapsules);
      solver.updateSimParams({
        dt: 1 / 140,
        animatedLimbs: false,
        floorY: body.floorY,
        invPelvis: restSkin.invPelvisMat,
      });
      viewport.bindSolver(solver);
      hideLayers();
      simStepsSinceReset = 0;
      movedAtStep = 0;
      pacer = pacer.restarted();
      setWiggle(null);
      if (noticeEl.classList.contains('error')) hideNotice();

      // Pieces without seams would only fall down, so they stay in place until the user starts the simulation.
      if (run !== undefined || project.seams.length === 0) setSimPaused(run !== true);
      syncArranging();
    } catch (err) {
      console.error('Mesh/Solver build failed:', err);
      showError(`These pieces could not be sewn: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Open closures or close zippers on the garment as it hangs now, instead of sewing it again from the start.
   * Closing a button does start again: loose fronts can hang in any order, but the buttonhole has to be on top.
   * While paused, that waits until the simulation runs.
   */
  async function updateClosures(buttonsBefore: number): Promise<void> {
    const worn = solver;
    if (!worn || remeshTimer !== null || simStepsSinceReset === 0 || !garmentVisible()) {
      scheduleRemesh();
      return;
    }
    const sewAgain = sewAgainOnRun || closedButtons(getProject().panels) > buttonsBefore;
    const cloth = await worn.readPositions().catch(() => null); // fails if the garment is rebuilt meanwhile
    if (!cloth || solver !== worn || remeshTimer !== null) return;
    rebuildSimulation(!simPaused);
    if (sewAgain && !simPaused) return;
    if (!solver || solver === worn || solver.numVerts * 4 !== cloth.length) return;
    solver.setPositions(cloth);
    simStepsSinceReset = SEWN_STEPS;
    sewAgainOnRun = sewAgain;
    syncArranging();
  }

  /** Rebuild the garment shortly; `run` as in rebuildSimulation. */
  function scheduleRemesh(delayMs = 120, run?: boolean): void {
    if (remeshTimer !== null) window.clearTimeout(remeshTimer);
    else remeshRun = undefined;
    remeshRun = run ?? remeshRun;
    remeshTimer = window.setTimeout(() => {
      remeshTimer = null;
      rebuildSimulation(remeshRun);
    }, delayMs);
  }

  /** The pieces a fabric choice applies to: the selected one, or all of them. */
  function fabricTargets(): PatternPanel[] {
    const project = getProject();
    const sel = project.panels.find((p) => p.id === project.selectedPanelId);
    return sel ? [sel] : project.panels;
  }

  const avatarSelect = document.getElementById('avatar-select') as HTMLSelectElement;
  function renderTabs(): void {
    tabsListEl.innerHTML = '';
    for (const tab of tabs) {
      const el = document.createElement('div');
      el.className = 'tab' + (tab.id === activeTabId ? ' active' : '');
      const label = document.createElement('button');
      label.className = 'btn quiet';
      label.textContent = tab.project.name;
      el.appendChild(label);

      if (tabs.length > 1) {
        const closeBtn = document.createElement('button');
        closeBtn.className = 'btn quiet icon';
        closeBtn.innerHTML = '<svg><use href="#i-close" /></svg>';
        closeBtn.setAttribute('aria-label', `Close ${tab.project.name}`);
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeTab(tab.id);
        });
        el.appendChild(closeBtn);
      }

      el.addEventListener('click', () => {
        if (tab.id !== activeTabId) switchTab(tab.id);
      });
      tabsListEl.appendChild(el);
    }
  }

  function syncBodyVisible(): void {
    const shown = !getProject().hideBody;
    if (viewport) viewport.showDressForm = shown;
    setToggle(document.getElementById('btn-show-body')!, shown);
  }

  /** Leaves hidden pieces out of the 3D view. */
  function hideLayers(): void {
    const project = getProject();
    const hidden = new Set(project.panels.flatMap((p, i) => (hasFlag(project, p, 'hidden') ? [i] : [])));
    if (solver && [...hidden].join() !== [...solver.hidden].join()) solver.hidePanels(hidden);
  }

  function syncUI(): void {
    const project = getProject();
    tidyLayers(project);
    const worn = wornPieces(project);
    const off = new Set(project.panels.map((p) => p.id));
    for (const { id } of worn) off.delete(id);
    if (off.has(project.selectedPanelId ?? '')) project.selectedPanelId = null;
    const sel = project.panels.find((p) => p.id === project.selectedPanelId) ?? null;
    editor2d.setData(project.panels, project.seams, project.fabrics, project.selectedPanelId, project.reference ?? null, off);
    document.getElementById('btn-sheet')!.hidden = !project.reference;
    if (!project.reference && editor2d.activeTool === 'sheet') setTool('select');
    if (viewport) viewport.selectedPanel = project.panels.findIndex((p) => p.id === project.selectedPanelId);
    hideLayers();
    layersPanel.render(project);
    syncBodyVisible();
    avatarPanel.render(avatarGender, measurements, body?.sizes ?? null);
    fabricPanel.render(library, new Set(fabricTargets().map((p) => p.fabricId)), sel?.name ?? null, project.panels.length);
    const closures = closureState({ panels: worn, seams: project.seams.filter((s) => !off.has(s.panelA) && !off.has(s.panelB)) });
    for (const button of [fastenBtn, document.getElementById('btn-fasten3d')!]) {
      button.hidden = closures === 'none';
      setToggle(button, closures === 'closed');
    }
    pressureInput.value = String(project.pressure ?? 0);
    document.getElementById('pressure-field')!.hidden = closedShapes(worn, project.seams).length === 0;
    renderTabs();
  }

  function switchTab(tabId: string): void {
    activeTabId = tabId;
    loadBody();
    syncUI();
    scheduleAutosave();
    requestAnimationFrame(() => editor2d.fitToView());
    rebuildSimulation(false);
  }

  function openNewTab(project: GarmentProject): void {
    const known = library.length;
    const outdated = adoptProjectFabrics(project, library);
    if (outdated.length > 0) {
      showNotice(`${outdated.join(', ')} changed after this project was saved. The project now uses the current version.`);
    }
    if (library.length > known) persistLibrary();
    normalizePanelFabrics(project.panels, project.fabrics);
    const tab: GarmentTab = { id: makeTabId(), project, undoStack: [], redoStack: [] };
    tabs.push(tab);
    switchTab(tab.id);
    scheduleAutosave();
  }

  function undo(): void {
    if (editor2d.undoDraftPoint()) return;
    const { undoStack, redoStack } = getActiveTab();
    stepHistory(undoStack, redoStack);
  }

  function redo(): void {
    const { undoStack, redoStack } = getActiveTab();
    stepHistory(redoStack, undoStack);
  }

  /** Go to the last state of `from`, and keep the present one in `to`. */
  function stepHistory(from: string[], to: string[]): void {
    const snap = from.pop();
    if (!snap) return;
    const project = getProject();
    const read = () => ({
      shape: wornText(project, [...FLAT_ONLY, 'open', 'fabricId']),
      cloth: wornText(project, [...FLAT_ONLY, 'open']),
      open: wornText(project),
      body: JSON.stringify([project.avatarGender, project.measurements]),
    });
    storeBody();
    to.push(snapshotPatternState(project));
    const before = read();
    const buttonsBefore = closedButtons(project.panels);
    applyPatternSnapshot(project, snap);
    normalizePanelFabrics(project.panels, project.fabrics);
    const after = read();
    if (after.body !== before.body) loadBody();
    syncUI();
    scheduleAutosave();
    if (after.shape !== before.shape) scheduleRemesh(80, false);
    else if (after.cloth !== before.cloth || after.body !== before.body) scheduleRemesh(80);
    else if (after.open !== before.open) void updateClosures(buttonsBefore);
  }

  function closeTab(tabId: string): void {
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const [closed] = tabs.splice(idx, 1);
    showNotice(`Closed ${closed!.project.name}.`, {
      label: 'Undo',
      run: () => {
        tabs.splice(idx, 0, closed!);
        switchTab(closed!.id);
      },
    });
    if (activeTabId === tabId) {
      const next = tabs[Math.max(0, idx - 1)]!;
      switchTab(next.id);
    } else {
      renderTabs();
      scheduleAutosave();
    }
  }

  // Fingers move the view unless this is on; a pen or mouse always edits.
  const FINGER_KEY = 'atelier-3d-finger-editing';
  const fingerBtn = document.getElementById('btn-finger')!;
  let penSeen = false;
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'pen') penSeen = true;
  }, true);
  const setFingerEdits = (on: boolean) => {
    editor2d.fingerEdits = on;
    if (viewport) viewport.fingerEdits = on;
    setToggle(fingerBtn, on);
    localStorage.setItem(FINGER_KEY, on ? '1' : '0');
  };
  const showFingerTip = () => {
    if (penSeen || editor2d.fingerEdits) return;
    showNotice('Fingers move the view. To edit without a pen, turn on finger editing.', {
      label: 'Turn on',
      run: () => setFingerEdits(true),
    });
  };
  fingerBtn.addEventListener('click', () => {
    setFingerEdits(!editor2d.fingerEdits);
    if (editor2d.fingerEdits) hideNotice();
  });

  // 2D Pattern Editor
  const undoBtn = document.getElementById('mi-undo') as HTMLButtonElement;
  const redoBtn = document.getElementById('mi-redo') as HTMLButtonElement;
  const pointsBtn = document.getElementById('btn-points')!;
  pointsBtn.addEventListener('click', () => {
    const on = !pointsBtn.classList.contains('active');
    if (on) setTool('select');
    editor2d.setPointEditing(on);
    setToggle(pointsBtn, on);
  });
  const editor2d = new PatternEditor2D(editorHost, {
    onContext(context) {
      actionBar.render(context);
      setToggle(pointsBtn, context.editPoints);
      undoBtn.disabled = getActiveTab().undoStack.length === 0 && context.draftPoints === 0 && !context.curve;
      redoBtn.disabled = getActiveTab().redoStack.length === 0;
    },
    onIgnoredTap: showFingerTip,
    onResizeSheet(sheet) {
      const before = getProject().reference!.scale;
      changeSheet(sheet);
      hideNotice();
      // A big change can push the reference out of view.
      if (sheet.scale > before * 1.5 || sheet.scale < before / 1.5) editor2d.fitToView();
    },
    onSheetError(error) {
      console.error('Reference:', error);
      showNotice('The reference of this project could not be shown. Import the file again.');
    },
    onNoOutlines: () =>
      showNotice('This page has no closed outlines to make pieces from. It may be a scan. Draw over it instead.'),
    onToolDone: () => setTool('select'),
    onSelectPanel(panelId) {
      getProject().selectedPanelId = panelId;
      syncUI();
    },
    legOf: (zone) => (body && (zone === 'left-leg' || zone === 'right-leg') ? body.legs[zone] : null),
    onChange(panels, seams, needsRemesh) {
      pushUndoState();
      const project = getProject();
      const buttonsBefore = closedButtons(project.panels);
      project.panels = panels;
      project.seams = seams;
      normalizePanelFabrics(project.panels, project.fabrics);
      syncUI();
      scheduleAutosave();
      if (needsRemesh === 'closures') void updateClosures(buttonsBefore);
      else if (needsRemesh) scheduleRemesh(140, false);
      else pauseFor2D();
    },
  });

  /** Simulating slows a tablet down, so any work in the pattern pauses it. The garment stays as it hangs. */
  function pauseFor2D(): void {
    if (pendingRebuild) pendingRebuild.run = false;
    if (!simPaused) setSimPaused(true);
  }
  // `click` is for keys that press the zoom buttons.
  for (const type of ['pointerdown', 'wheel', 'click']) {
    editorHost.addEventListener(type, pauseFor2D, { capture: true, passive: true });
  }

  // Design and light or dark
  for (const option of ['design', 'appearance'] as const) {
    const select = document.getElementById(`${option}-select`) as HTMLSelectElement;
    const saved = document.documentElement.dataset[option];
    if (Array.from(select.options).some((o) => o.value === saved)) select.value = saved!;
    select.addEventListener('change', () => setThemeOption(option, select.value));
  }
  const sceneSelect = document.getElementById('scene-select') as HTMLSelectElement;
  const applyScene = () => {
    const chosen = sceneSelect.value;
    if (viewport) viewport.sceneId = chosen === 'match' ? (isLightTheme() ? 'daylight-loft' : 'daylight-dark') : (chosen as StudioSceneId);
  };
  const applyTheme = () => {
    applyScene();
    useLightSeamColors(isLightTheme());
    solver?.recolorSeams();
    editor2d.themeChanged();
  };
  onThemeChange(applyTheme);
  applyTheme();

  const pieceMenu = document.getElementById('piece-menu')!;
  pieceMenu.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) closeMenus();
  });
  pieceMenu.addEventListener('change', closeMenus);
  const detailsPage = document.getElementById('page-details')!;
  const actionBar = new ActionBar(document.getElementById('action-bar')!, detailsPage, pieceMenu, editor2d, {
    onRename(panelId, name) {
      const panel = getProject().panels.find((p) => p.id === panelId);
      if (!panel || panel.name === name) return;
      pushUndoState();
      panel.name = name;
      syncUI();
      scheduleAutosave();
    },
    onAskName() {
      showPanelTab('details');
      const input = document.getElementById('piece-name') as HTMLInputElement;
      input.focus();
      input.select();
    },
    onChooseFabric: () => showPanelTab('fabrics'),
    onNeedCanvas(run) {
      if (fullView !== '3d') {
        run();
        return;
      }
      setFullView('');
      // The view first has to be laid out and drawn at its new size.
      requestAnimationFrame(() => requestAnimationFrame(run));
    },
    onPlace: placeSelectedPanel,
    onDuplicate() {
      const project = getProject();
      const sel = project.panels.find((p) => p.id === project.selectedPanelId);
      if (sel) insertPanelCopy(sel);
    },
    onFitCurve(edgeIndex) {
      setTool('curve');
      editor2d.startCurve(edgeIndex);
    },
    onSheetPage: (page) => void showSheetPage(page),
    onSheetArrange: () => void arrangeSheetPages(),
    onSheetHidden: (hidden) => changeSheet({ ...getProject().reference!, hidden }),
    onSheetRemove: () => changeSheet(undefined),
    onSheetSizeRejected: () => showNotice('Enter the length of the line as a number above zero.'),
  });
  const layoutSelect = document.getElementById('layout-select') as HTMLSelectElement;
  layoutSelect.value = savedLayout();
  layoutSelect.addEventListener('change', () => {
    setLayout(layoutSelect.value);
    setPanelOpen(savedPanelOpen());
    actionBar.redraw();
  });
  if (viewport) viewport.onIgnoredTouch = showFingerTip;
  setFingerEdits(localStorage.getItem(FINGER_KEY) === '1');

  // Layers
  const layersPanel = new LayersPanel(document.getElementById('page-layers')!, {
    onSelect(panelId) {
      getProject().selectedPanelId = panelId;
      syncUI();
    },
    onMove: (id, spot) => changeLayers((project) => moveLayer(project, id, spot)),
    onGroup(groupId) {
      const id = `group-${Date.now()}`;
      const ids = groupId ? [groupId] : editor2d.chosenIds;
      changeLayers((project) => groupLayers(project, ids, id));
      layersPanel.pickGroup(id);
    },
    onUngroup: (id) => changeLayers((project) => ungroupLayers(project, id)),
    onRename: (id, name) =>
      changeLayers((project) => {
        project.groups!.find((g) => g.id === id)!.name = name;
      }),
    onSwitch: (id, flag) =>
      changeLayers((project) => {
        const layer = [...project.panels, ...(project.groups ?? [])].find((l) => l.id === id)!;
        const before = project.panels.filter((p) => !hasFlag(project, p, 'locked'));
        if (flag === 'locked' && (pendingRebuild || remeshTimer !== null)) {
          layerShifts = buildGarmentMesh(wornPieces(project), project.seams, project.fabrics, meshEdgeCm).layerShifts;
        }
        if (layer[flag]) delete layer[flag];
        else layer[flag] = true;
        if (flag !== 'locked') return;
        // A piece that is locked now stays where it is shown.
        for (const p of before) {
          if (hasFlag(project, p, 'locked')) placeAsShown(p, layerShifts);
        }
      }),
  });

  /** Puts a piece where the last build of the garment moved it to. */
  function placeAsShown(panel: PatternPanel, shifts: Map<string, Triple>): void {
    const shift = shifts.get(panel.id);
    if (!shift) return;
    shifts.delete(panel.id); // it is part of the placement now
    const { x, y, z } = panel.placement.position;
    panel.placement = { ...panel.placement, position: { x: x + shift[0], y: y + shift[1], z: z + shift[2] } };
  }

  /** The garment starts again only if the change makes a difference to it. */
  function changeLayers(change: (project: GarmentProject) => void): void {
    const project = getProject();
    pushUndoState();
    const order = () => wornPieces(project).map((p) => p.id).join();
    const unlocked = () => wornPieces(project).filter((p) => !p.locked).length;
    const [orderBefore, unlockedBefore] = [order(), unlocked()];
    change(project);
    syncUI();
    scheduleAutosave();
    const freed = unlocked() > unlockedBefore && viewport?.arrangeMode;
    if (order() !== orderBefore || freed) rebuildSimulation(false);
  }

  // Avatar Measurements Panel
  const avatarPanel = new AvatarPanel(avatarHost, {
    onChangeMeasurements(next, continued) {
      if (!continued) pushUndoState();
      changeBody(avatarGender, next);
    },
    onResetMeasurements() {
      pushUndoState();
      changeBody(avatarGender, getDefaultMeasurements(avatarGender));
    },
  });

  function changeBody(gender: AvatarGender, next: AvatarMeasurements): void {
    const project = getProject();
    project.avatarGender = gender;
    project.measurements = next;
    loadBody();
    syncUI();
    scheduleAutosave();
    // Making the collision field takes too long for every step of a slider.
    scheduleRemesh(200);
  }

  // Fabric manager
  const applyFabric = (pieces: PatternPanel[], fabricId: string) => {
    if (pieces.every((p) => p.fabricId === fabricId)) return;
    pushUndoState();
    for (const p of pieces) p.fabricId = fabricId;
    scheduleAutosave();
    scheduleRemesh(60);
  };
  const recolorCloth = () => {
    if (!solver) return;
    const { panels } = getProject();
    const colors = new Float32Array(solver.panelIds.length * 4);
    solver.panelIds.forEach((panelIndex, v) => {
      const fabric = library.find((f) => f.id === panels[panelIndex]?.fabricId) ?? library[0]!;
      colors.set([...fabric.color, fabric.sheen], v * 4);
    });
    solver.updateColors(colors);
  };
  const fabricPanel = new FabricPanel(fabricHost, {
    onUse(fabricId) {
      applyFabric(fabricTargets(), fabricId);
      syncUI();
    },
    onCreate(source) {
      const fabric = source
        ? addFabricCopy(library, source, `${source.name} copy`)
        : addFabricCopy(library, { ...library[0]!, color: [0.8, 0.8, 0.78] }, 'New fabric');
      persistLibrary();
      // A copy takes the place of its original on the pieces being worked on, so edits show at once.
      if (source) applyFabric(fabricTargets().filter((p) => p.fabricId === source.id), fabric.id);
      syncUI();
      return fabric.id;
    },
    onEdit(fabric, physical) {
      persistLibrary();
      syncUI();
      const inUse = getProject().panels.some((p) => p.fabricId === fabric.id);
      if (!inUse) return;
      scheduleAutosave();
      if (physical) scheduleRemesh(300);
      else recolorCloth();
    },
    onDelete(fabric) {
      if (isBuiltInFabric(fabric.id)) return;
      const index = library.indexOf(fabric);
      const wearers = tabs.map((tab) => ({
        tab,
        ids: tab.project.panels.filter((p) => p.fabricId === fabric.id).map((p) => p.id),
      }));
      const count = wearers.reduce((sum, w) => sum + w.ids.length, 0);
      const changePieces = (from: string, to: string) => {
        for (const { tab, ids } of wearers) {
          for (const p of tab.project.panels) if (ids.includes(p.id) && p.fabricId === from) p.fabricId = to;
        }
        persistLibrary();
        syncUI();
        scheduleAutosave();
        if (count > 0) scheduleRemesh(60);
      };
      library.splice(index, 1);
      const pieces = count === 1 ? '1 piece now uses' : `${count} pieces now use`;
      showNotice(`Deleted ${fabric.name}.${count > 0 ? ` ${pieces} ${library[0]!.name}.` : ''}`, {
        label: 'Undo',
        run: () => {
          library.splice(index, 0, fabric);
          changePieces(FALLBACK_FABRIC_ID, fabric.id);
        },
      });
      changePieces(fabric.id, FALLBACK_FABRIC_ID);
    },
    onError: showError,
  });

  avatarSelect.value = avatarGender;
  syncUI();
  requestAnimationFrame(() => editor2d.fitToView());
  rebuildSimulation(false);

  // Tab "+" button
  document.getElementById('btn-add-tab')!.addEventListener('click', () => {
    openNewTab(createPresetProject(null, library));
  });

  // Library: New project and Save to library
  const libraryDialog = new LibraryDialog(closeMenus, {
    onPreset: (preset) => {
      openNewTab(createPresetProject(preset, library));
      if (!preset?.marks) return;
      for (const kind of preset.marks) shownMarks.add(kind);
      setShownMarks(shownMarks);
    },
    onOwn: async (text) => {
      if (!(await openProjectText(text))) showError('That pattern could not be read.');
    },
    projectName: () => getProject().name,
    isDraped,
    async onSave(name) {
      hideNotice();
      const picture = await pictureOfGarment();
      const project = getProject();
      project.name = name;
      renderTabs();
      scheduleAutosave();
      return { name, picture, project: await projectText() };
    },
    onSaved(name) {
      // A notice shown meanwhile says what could not be saved.
      if (noticeEl.hidden) showNotice(`${name} is in the library. New project in the File menu opens a copy of it.`);
    },
  });

  /** Whether the garment on the body is sewn and belongs to the pattern as it is now. */
  function isDraped(): boolean {
    return solver !== null && simStepsSinceReset >= SEWN_STEPS && remeshTimer === null && pendingRebuild === null;
  }

  /** The garment as it hangs now, as a data URL; undefined if it has not been sewn yet. */
  async function pictureOfGarment(): Promise<string | undefined> {
    const worn = solver;
    if (!viewport || !worn || !isDraped()) return undefined;
    try {
      const image = await viewport.takePicture(worn, await worn.readPositions());
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d')!.putImageData(image, 0, 0);
      return canvas.toDataURL('image/webp', 0.85); // a browser that cannot write WebP makes a PNG
    } catch (err) {
      console.error('Library picture:', err);
      return undefined;
    }
  }

  const svgInput = document.getElementById('svg-file-input') as HTMLInputElement;
  document.getElementById('mi-import-svg')!.addEventListener('click', () => {
    closeMenus();
    svgInput.click();
  });
  svgInput.addEventListener('change', async () => {
    const file = svgInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    const imported = importSvgToPanels(text, FALLBACK_FABRIC_ID);
    if (imported.length > 0) {
      const cleanName = file.name.replace(/\.svg$/i, '') || 'Imported SVG';
      openNewTab({
        name: cleanName,
        panels: imported,
        seams: [],
        fabrics: library,
        selectedPanelId: imported[0]!.id,
        avatarGender,
        measurements: { ...measurements },
      });
    } else {
      showError('That SVG has no closed shapes, so there is nothing to import.');
    }
    svgInput.value = '';
  });

  // Reference file behind the pieces
  function changeSheet(sheet: SheetReference | undefined): void {
    pushUndoState();
    getProject().reference = sheet;
    syncUI();
    scheduleAutosave();
  }

  async function showSheetPage(page: number): Promise<void> {
    const sheet = getProject().reference!;
    try {
      const file = await getReferenceFile(sheet.fileId);
      if (!file) throw new Error('The file is no longer stored on this device');
      const size = await readReferencePage(file, page);
      if (getProject().reference === sheet) changeSheet({ ...sheet, ...size, page });
    } catch (err) {
      console.error('Reference page:', err);
      showNotice('That page could not be read.');
    }
  }

  async function readReferencePage(file: Blob, number: number) {
    const source = await openReference(file);
    try {
      const page = await source.openPage(number);
      return {
        pageWidth: page.width * CM_PER_POINT,
        pageHeight: page.height * CM_PER_POINT,
        pageCount: source.pageCount,
      };
    } finally {
      source.close();
    }
  }

  const importDialog = new ImportDialog();

  async function arrangeSheetPages(): Promise<void> {
    const sheet = getProject().reference!;
    try {
      const file = await getReferenceFile(sheet.fileId);
      if (!file) throw new Error('The file is no longer stored on this device');
      await importDialog.open(await openReference(file), sheet, (choice) => {
        changeSheet({ ...getProject().reference!, ...choice });
        requestAnimationFrame(() => editor2d.fitToView());
      });
    } catch (err) {
      console.error('Reference pages:', err);
      showNotice('The pages could not be read.');
    }
  }

  const referenceInput = document.getElementById('reference-file-input') as HTMLInputElement;
  document.getElementById('mi-import-reference')!.addEventListener('click', () => {
    closeMenus();
    referenceInput.click();
  });
  referenceInput.addEventListener('change', async () => {
    const file = referenceInput.files?.[0];
    referenceInput.value = '';
    if (!file) return;
    try {
      await importDialog.open(await openReference(file), null, (choice) => void importReference(file, choice));
    } catch (err) {
      console.error('Reference import:', err);
      const locked = err instanceof Error && err.name === 'PasswordException';
      showNotice(locked ? 'That PDF needs a password. Import a copy without one.' : 'That file could not be read. Use a PDF, an SVG or an image such as PNG or JPG.');
    }
  });

  async function importReference(file: File, choice: ImportChoice): Promise<void> {
    const project = getProject();
    let fileId: string;
    try {
      fileId = await putReferenceFile(file);
    } catch (err) {
      console.error('Reference storage:', err);
      showNotice('This device could not store the file. Its browser storage may be full.');
      return;
    }
    if (getProject() !== project) return;
    const points = project.panels.flatMap((p) => p.points.map((pt) => ({ x: pt.x + p.canvasOffset.x, y: pt.y + p.canvasOffset.y })));
    changeSheet({
      fileId,
      name: file.name,
      ...choice,
      // To the right of the pieces, level with their top.
      x: points.length > 0 ? Math.max(...points.map((p) => p.x)) + 12 : 0,
      y: points.length > 0 ? Math.max(...points.map((p) => p.y)) : 0,
    });
    if (fullView === '3d') setFullView('');
    setTool('sheet');
    requestAnimationFrame(() => editor2d.fitToView());
  }

  document.getElementById('mi-export-svg')!.addEventListener('click', () => {
    closeMenus();
    const project = getProject();
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    downloadText(`${slug || 'pattern'}.svg`, exportPanelsToSvg(wornPieces(project)));
  });

  // 1:1 Print Export (PDF) modal
  const printModal = document.getElementById('print-modal') as HTMLElement;
  const printPaperSelect = document.getElementById('print-paper-select') as HTMLSelectElement;
  const printOverlapSelect = document.getElementById('print-overlap-select') as HTMLSelectElement;
  const printMarksEl = document.getElementById('print-marks')!;
  const printMarks = () =>
    new Set(Array.from(printMarksEl.querySelectorAll<HTMLInputElement>(':checked'), (el) => el.value as MarkKind));
  const printSummaryEl = document.getElementById('print-summary') as HTMLElement;
  const printDownloadBtn = document.getElementById('btn-print-download') as HTMLButtonElement;

  const updatePrintSummary = () => {
    const project = getProject();
    const paper = printPaperSelect.value as PaperFormat;
    const plan = planPdfTiles(wornPieces(project), paper, printMarks(), Number(printOverlapSelect.value));
    if (plan.totalPages === 0) {
      printSummaryEl.textContent = 'There are no pieces to print.';
      printDownloadBtn.disabled = true;
    } else {
      const grid = plan.cols === 1 && plan.rows === 1 ? 'single sheet' : `${plan.cols} by ${plan.rows} sheets`;
      printSummaryEl.textContent = `${plan.totalPages} page${plan.totalPages > 1 ? 's' : ''} (${grid}) · ${plan.patternWidthCm.toFixed(1)} × ${plan.patternHeightCm.toFixed(1)} cm`;
      printDownloadBtn.disabled = false;
    }
  };
  const closePrintModal = () => {
    printModal.hidden = true;
  };
  document.getElementById('mi-print-pdf')!.addEventListener('click', () => {
    closeMenus();
    updatePrintSummary();
    printModal.hidden = false;
    printPaperSelect.focus(); // keys must not reach the pieces behind the dialog
  });
  printPaperSelect.addEventListener('change', updatePrintSummary);
  printOverlapSelect.addEventListener('change', updatePrintSummary);
  printMarksEl.addEventListener('change', updatePrintSummary);
  document.getElementById('btn-print-close')!.addEventListener('click', closePrintModal);
  document.getElementById('btn-print-cancel')!.addEventListener('click', closePrintModal);
  printModal.addEventListener('click', (e) => {
    if (e.target === printModal) closePrintModal();
  });
  printDownloadBtn.addEventListener('click', () => {
    const project = getProject();
    const paper = printPaperSelect.value as PaperFormat;
    const pdfBytes = exportPanelsToPdf(wornPieces(project), {
      projectName: project.name,
      paper,
      marks: printMarks(),
      overlapCm: Number(printOverlapSelect.value),
    });
    const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const blob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug || 'pattern'}-1to1-${paper}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
    closePrintModal();
  });

  const projInput = document.getElementById('proj-file-input') as HTMLInputElement;
  document.getElementById('mi-open-proj')!.addEventListener('click', () => {
    closeMenus();
    projInput.click();
  });
  projInput.addEventListener('change', async () => {
    const file = projInput.files?.[0];
    if (!file) return;
    if (!(await openProjectText(await file.text()))) showError('That file is not a saved project.');
    projInput.value = '';
  });

  /** Opens a saved project in a new tab. Returns false if the text is not one. */
  async function openProjectText(text: string): Promise<boolean> {
    const parsed = parseProjectJson(text);
    if (!parsed) return false;
    const { reference, referenceFile } = parsed;
    delete parsed.referenceFile;
    if (reference && referenceFile) {
      try {
        reference.fileId = await putReferenceFile(await dataUrlToBlob(referenceFile));
      } catch (err) {
        console.error('Reference storage:', err); // the reference then reports itself missing
      }
    }
    openNewTab(parsed);
    return true;
  }

  /** The active project as the text of a project file, with its reference file inside. */
  async function projectText(): Promise<string> {
    storeBody();
    const project = getProject();
    let referenceFile: string | undefined;
    if (project.reference) {
      try {
        const file = await getReferenceFile(project.reference.fileId);
        if (!file) throw new Error('The file is no longer stored on this device');
        referenceFile = await blobToDataUrl(file);
      } catch (err) {
        console.error('Reference storage:', err);
        showNotice('The project was saved without its reference, which could not be read.');
      }
    }
    return serializeProject({ ...project, referenceFile });
  }

  document.getElementById('mi-save-proj')!.addEventListener('click', async () => {
    closeMenus();
    const slug = getProject().name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    downloadText(`${slug || 'garment'}.atelier.json`, await projectText(), 'application/json');
  });

  // Share link
  const shareModal = document.getElementById('share-modal')!;
  const shareUrl = document.getElementById('share-url') as HTMLInputElement;
  const shareCopyBtn = document.getElementById('btn-share-copy') as HTMLButtonElement;
  document.getElementById('mi-share-link')!.addEventListener('click', async () => {
    closeMenus();
    shareUrl.value = location.href.split('#')[0] + (await encodeShareHash(getProject()));
    document.getElementById('share-length')!.textContent =
      `${shareUrl.value.length.toLocaleString('en-GB')} characters. ` +
      (shareUrl.value.length > SAFE_LINK_LENGTH
        ? 'Some chat apps cut off or refuse a link this long. If it does not open, send the file from Save project instead.'
        : 'Short enough for common chat apps.');
    shareCopyBtn.textContent = 'Copy link';
    shareModal.hidden = false;
    shareCopyBtn.focus(); // keys must not reach the pieces behind the dialog
  });
  shareCopyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrl.value);
      shareCopyBtn.textContent = 'Copied';
    } catch {
      // The browser refused: leave the link selected for copying by hand.
      shareUrl.select();
      shareCopyBtn.textContent = 'Copy the selected link';
    }
  });
  document.getElementById('btn-share-close')!.addEventListener('click', () => {
    shareModal.hidden = true;
  });
  shareModal.addEventListener('click', (e) => {
    if (e.target === shareModal) shareModal.hidden = true;
  });

  async function openSharedLink(): Promise<void> {
    const { hash } = location;
    if (!isShareHash(hash)) return;
    // Otherwise a reload would open the pattern once more.
    history.replaceState(null, '', location.pathname + location.search);
    const project = await decodeShareHash(hash);
    if (!project) {
      showNotice('That link does not hold a complete pattern. It may have been cut off on the way. Ask for the project file instead.');
      return;
    }
    // A missing photo must not make a fabric of this device look changed.
    for (const fabric of project.fabrics) fabric.textureUrl = library.find((f) => f.id === fabric.id)?.textureUrl;
    showNotice(`${project.name} was opened from a link, in a new tab. References, fabric photos and body measurements are not part of a link.`);
    openNewTab(project);
  }
  window.addEventListener('hashchange', () => void openSharedLink());

  // Link between a tablet, where the pattern is edited, and a computer, which simulates it.
  const linkDialog = new LinkDialog(closeMenus, {
    onOpen(role, again) {
      if (again) {
        showNotice('Linked again.');
      } else {
        setFullView(role === 'tablet' ? '2d' : '3d');
        showNotice(
          role === 'tablet'
            ? 'Linked. The computer shows the open pattern and follows your changes.'
            : 'Linked. The pattern of the tablet opens in its own tab and simulates again after each change.',
        );
        linkedTab = null;
      }
      lastSent = '';
      if (role === 'tablet') void sendToComputer();
    },
    onMessage: (text) => void receiveFromTablet(text),
    onLost: (resuming) =>
      showNotice(
        resuming
          ? 'The link to the other device was interrupted. Trying to link again…'
          : 'The link to the other device ended. Both keep their pattern. Link them again from the File menu.',
      ),
  });

  let lastSent = '';
  let sendTurn = 0;
  async function sendToComputer(): Promise<void> {
    if (linkDialog.linkedAs !== 'tablet') return;
    storeBody();
    const turn = ++sendTurn;
    const text = await encodeForDevice(getProject());
    if (turn !== sendTurn || text === lastSent || linkDialog.linkedAs !== 'tablet') return;
    try {
      linkDialog.send(text);
      lastSent = text;
    } catch (err) {
      console.error('Link:', err);
      showNotice('The last change could not be sent to the computer.');
    }
  }

  /** The tab on the computer that follows the tablet, and its pattern as it arrived. */
  let linkedTab: GarmentTab | null = null;
  const LINKED_KEY = 'atelier-3d-linked-pattern';
  let linkedText = sessionStorage.getItem(LINKED_KEY) ?? '';
  let receiveTurn = 0;
  const bodyText = ({ avatarGender, measurements }: GarmentProject) => JSON.stringify([avatarGender, measurements]);
  const linkedState = (project: GarmentProject) => patternText(project, []) + bodyText(project) + (project.pressure ?? 0);
  // After a reload, the same tab goes on following the tablet.
  if (linkedText) linkedTab = tabs.find((tab) => linkedState(tab.project) === linkedText) ?? null;

  async function receiveFromTablet(text: string): Promise<void> {
    const turn = ++receiveTurn;
    const project = await decodeFromDevice(text);
    if (turn !== receiveTurn) return;
    if (!project) {
      showNotice('The pattern from the tablet could not be read. Both devices need the same version of the app: reload it on both.');
      return;
    }
    project.name += ' (tablet)';
    project.avatarGender ??= 'female';
    project.measurements ??= getDefaultMeasurements(project.avatarGender);
    const clothChanged = followLinkedFabrics(project, library);
    if (clothChanged) persistLibrary();
    normalizePanelFabrics(project.panels, project.fabrics);

    const open = linkedTab && tabs.includes(linkedTab) ? linkedTab : null;
    if (open && linkedState(open.project) === linkedText) {
      const before = open.project;
      project.hideBody = before.hideBody; // each device keeps its own view
      open.project = project;
      if (open.id === activeTabId) {
        const bodyChanged = bodyText(before) !== bodyText(project);
        if (bodyChanged) loadBody();
        syncUI();
        if (clothChanged || bodyChanged || wornText(before) !== wornText(project)) scheduleRemesh(120, true);
      } else {
        renderTabs();
      }
      scheduleAutosave();
    } else {
      // Work done here is never replaced.
      if (open) showNotice('You changed this pattern on the computer. That version stays in its own tab, and a new tab follows the tablet.');
      linkedTab = { id: makeTabId(), project, undoStack: [], redoStack: [] };
      tabs.push(linkedTab);
      switchTab(linkedTab.id);
      rebuildSimulation(true);
    }
    linkedText = linkedState(project);
    try {
      sessionStorage.setItem(LINKED_KEY, linkedText);
    } catch {
      // Too large to store: after a reload the pattern opens in another tab.
    }
  }

  const openLinkHash = () => {
    const { hash } = location;
    if (!isLinkHash(hash)) return;
    history.replaceState(null, '', location.pathname + location.search);
    void linkDialog.answerHash(hash);
  };
  window.addEventListener('hashchange', openLinkHash);

  let otherWindowSeen = false;
  // A link usually opens a second window, and all windows store their open patterns in the same place.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY || otherWindowSeen) return;
    otherWindowSeen = true;
    showNotice('This app is also open in another window. Close one of them: after a reload, only the patterns of the window changed last are there.');
  });

  document.getElementById('mi-snapshot')!.addEventListener('click', () => {
    closeMenus();
    viewport?.requestSnapshot(`${import.meta.env.VITE_APP_NAME.toLowerCase()}-lookbook.png`);
  });

  // Pattern Menu actions
  function placeSelectedPanel(zone: PlacementZone): void {
    const project = getProject();
    const sel = project.panels.find((p) => p.id === project.selectedPanelId);
    if (!sel) return;
    pushUndoState();
    const { position: { y }, shift, flat } = sel.placement;
    if (zone === 'back') {
      sel.placement = { zone: 'back', position: { x: 0, y, z: -0.22 }, rotationY: Math.PI, curvature: 0.18 };
    } else if (zone === 'left') {
      sel.placement = { zone: 'left', position: { x: 0.26, y, z: 0 }, rotationY: -Math.PI / 2, curvature: 0.14 };
    } else if (zone === 'right') {
      sel.placement = { zone: 'right', position: { x: -0.26, y, z: 0 }, rotationY: Math.PI / 2, curvature: 0.14 };
    } else if ((zone === 'left-arm' || zone === 'right-arm') && body) {
      sel.placement = armPlacement(sel, zone, body.arms[zone]);
    } else if ((zone === 'left-leg' || zone === 'right-leg') && body) {
      sel.placement = legPlacement(sel, zone, body.legs[zone], project);
    } else {
      sel.placement = { zone: 'front', position: { x: 0, y, z: 0.22 }, rotationY: 0, curvature: 0.18 };
    }
    if (shift) sel.placement.shift ??= shift;
    if (flat) sel.placement.flat = flat;
    syncUI();
    scheduleAutosave();
    rebuildSimulation(false);
  }

  const symBtn = document.getElementById('btn-symmetry')!;
  const pairBtn = document.getElementById('btn-mirror-pair')!;
  const snapBtn = document.getElementById('btn-snap')!;
  const syncEditorToggles = () => {
    setToggle(symBtn, editor2d.isSymmetryEnabled());
    setToggle(pairBtn, editor2d.isMirrorPairEnabled());
    setToggle(snapBtn, editor2d.isSnappingEnabled());
  };
  const toggleSymmetry = () => {
    editor2d.setSymmetry(!editor2d.isSymmetryEnabled());
    syncEditorToggles();
  };
  const toggleMirrorPair = () => {
    editor2d.setMirrorPair(!editor2d.isMirrorPairEnabled());
    syncEditorToggles();
  };
  const toggleSnapping = () => {
    editor2d.setSnapping(!editor2d.isSnappingEnabled());
    syncEditorToggles();
  };
  symBtn.addEventListener('click', toggleSymmetry);
  pairBtn.addEventListener('click', toggleMirrorPair);
  snapBtn.addEventListener('click', toggleSnapping);

  // Sewing marks shown in the 2D view; hidden ones stay on the pieces.
  const MARKS_KEY = 'atelier-3d-marks';
  const markButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#marks-menu [data-mark]'));
  const setShownMarks = (kinds: ReadonlySet<string>) => {
    editor2d.showMarks(new Set(MARK_KINDS.filter((kind) => kinds.has(kind))));
    for (const b of markButtons) setToggle(b, kinds.has(b.dataset.mark!));
    localStorage.setItem(MARKS_KEY, [...kinds].join(' '));
  };
  const shownMarks = new Set((localStorage.getItem(MARKS_KEY) ?? '').split(' ').filter(Boolean));
  for (const b of markButtons) {
    b.addEventListener('click', () => {
      if (!shownMarks.delete(b.dataset.mark!)) shownMarks.add(b.dataset.mark!);
      setShownMarks(shownMarks);
    });
  }
  setShownMarks(shownMarks);

  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  document.getElementById('mi-fit2d')!.addEventListener('click', () => editor2d.fitToView());
  document.getElementById('btn-zoom-in')!.addEventListener('click', () => editor2d.zoomBy(1.25));
  document.getElementById('btn-zoom-out')!.addEventListener('click', () => editor2d.zoomBy(0.8));

  // 2D Tool segmented buttons
  const toolGroup = document.getElementById('tool-group')!;
  function setTool(tool: EditorTool): void {
    editor2d.setTool(tool);
    toolGroup.querySelectorAll<HTMLButtonElement>('button[data-tool]').forEach((b) => {
      setToggle(b, b.dataset.tool === tool);
    });
  }
  toolGroup.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-tool]');
    if (btn?.dataset.tool) setTool(btn.dataset.tool as EditorTool);
  });
  setTool('select');

  // Views and side panel
  const workspace = document.getElementById('workspace')!;
  const fullButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-fullscreen]'));
  function setFullView(next: FullView): void {
    fullView = next;
    workspace.dataset.full = next;
    localStorage.setItem(FULL_KEY, next);
    for (const b of fullButtons) setToggle(b, b.dataset.fullscreen === next);
    syncStatus();
    if (pendingRebuild && garmentVisible()) rebuildSimulation();
  }
  for (const b of fullButtons) {
    b.addEventListener('click', () => setFullView(b.dataset.fullscreen === fullView ? '' : (b.dataset.fullscreen as FullView)));
  }
  setFullView(fullView);

  const PANEL_KEY = 'atelier-3d-panel';
  const panelBtn = document.getElementById('btn-panel')!;
  const savedPanelOpen = () => (localStorage.getItem(PANEL_KEY) ?? (isDesktopLayout() ? '1' : '0')) === '1';
  function setPanelOpen(open: boolean): void {
    workspace.classList.toggle('panel-open', open);
    setToggle(panelBtn, open);
  }
  const choosePanelOpen = (open: boolean) => {
    localStorage.setItem(PANEL_KEY, open ? '1' : '0');
    setPanelOpen(open);
  };
  panelBtn.addEventListener('click', () => choosePanelOpen(!workspace.classList.contains('panel-open')));
  setPanelOpen(savedPanelOpen());

  type PanelTab = 'details' | 'layers' | 'fabrics' | 'mannequin';
  const PANEL_TABS: readonly PanelTab[] = ['details', 'layers', 'fabrics', 'mannequin'];
  const panelTab = (tab: PanelTab) => document.getElementById(`tab-${tab}`)!;
  function setPanelTab(tab: PanelTab): void {
    workspace.dataset.tab = tab;
    for (const t of PANEL_TABS) {
      panelTab(t).setAttribute('aria-selected', String(t === tab));
      panelTab(t).tabIndex = t === tab ? 0 : -1;
      document.getElementById(`page-${t}`)!.hidden = t !== tab;
    }
  }
  function showPanelTab(tab: PanelTab): void {
    if (!workspace.classList.contains('panel-open')) choosePanelOpen(true);
    setPanelTab(tab);
  }
  PANEL_TABS.forEach((tab, i) => {
    panelTab(tab).addEventListener('click', () => setPanelTab(tab));
    panelTab(tab).addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? 2 : 0;
      if (!step) return;
      const next = PANEL_TABS[(i + step) % PANEL_TABS.length]!;
      setPanelTab(next);
      panelTab(next).focus();
    });
  });
  setPanelTab('details');

  let copiedPanel: PatternPanel | null = null;
  let pasteSerial = 1;

  document.getElementById('mi-copy')!.addEventListener('click', () => {
    closeMenus();
    copySelectedPanel();
  });
  document.getElementById('mi-paste')!.addEventListener('click', () => {
    closeMenus();
    pastePanel();
  });

  function copySelectedPanel(): void {
    const project = getProject();
    const sel = project.panels.find((p) => p.id === project.selectedPanelId);
    if (!sel) return;
    copiedPanel = JSON.parse(JSON.stringify(sel)) as PatternPanel;
    (document.getElementById('mi-paste') as HTMLButtonElement).disabled = false;
  }

  function pastePanel(): void {
    // Keep the clone on the clipboard so repeated pastes keep alternating Front / Back.
    if (copiedPanel) copiedPanel = JSON.parse(JSON.stringify(insertPanelCopy(copiedPanel))) as PatternPanel;
  }

  /** Adds an unsewn copy of `source` to the active project and selects it. */
  function insertPanelCopy(source: PatternPanel): PatternPanel {
    const project = getProject();
    pushUndoState();
    const clone = JSON.parse(JSON.stringify(source)) as PatternPanel;
    clone.id = `panel-copy-${Date.now()}-${pasteSerial++}`;
    delete clone.mirrorId;
    renewButtons(clone, () => `button-copy-${Date.now()}-${pasteSerial++}`);
    clone.name = `${source.name.replace(/\s+Copy(\s+\d+)?$/, '')} Copy`;

    // Place the copy to the right of every panel so it never lands on a neighbour.
    const minX = Math.min(...clone.points.map((pt) => pt.x));
    const rightEdge = Math.max(...project.panels.flatMap((p) => p.points.map((pt) => pt.x + p.canvasOffset.x)));
    if (Number.isFinite(rightEdge - minX)) {
      clone.canvasOffset.x = Math.round((rightEdge + 12 - minX) * 10) / 10;
    }

    const { shift, flat } = clone.placement;
    // Flip Front <-> Back automatically so duplicating a front bodice gives a ready-to-sew back panel
    if (clone.placement.zone === 'front') {
      clone.placement = {
        zone: 'back',
        position: { x: 0, y: clone.placement.position.y, z: -0.22 },
        rotationY: Math.PI,
        curvature: clone.placement.curvature || 0.18,
      };
    } else if (clone.placement.zone === 'back') {
      clone.placement = {
        zone: 'front',
        position: { x: 0, y: clone.placement.position.y, z: 0.22 },
        rotationY: 0,
        curvature: clone.placement.curvature || 0.18,
      };
    }
    if (shift) clone.placement.shift = shift;
    if (flat) clone.placement.flat = flat;

    project.panels.push(clone);
    project.selectedPanelId = clone.id;
    normalizePanelFabrics(project.panels, project.fabrics);
    syncUI();
    editor2d.fitToView();
    scheduleAutosave();
    scheduleRemesh(80, false);
    return clone;
  }

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (document.querySelector('.modal-backdrop:not([hidden])')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'c' && !e.shiftKey) {
        if (getProject().selectedPanelId) {
          e.preventDefault();
          copySelectedPanel();
        }
        return;
      }
      if (k === 'v' && !e.shiftKey) {
        if (copiedPanel) {
          e.preventDefault();
          pastePanel();
        }
        return;
      }
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
        return;
      }
    }
    if (!e.altKey) pressShortcut(e);
  });

  initChangeList(closeMenus);
  initTextDialog('privacy', closeMenus);
  attachStaticKeys();
  fillShortcutList(document.getElementById('shortcut-list')!);
  for (const [name, opener, focused] of [
    ['shortcuts', 'btn-shortcuts', 'shortcut-list'], // focused so that arrow keys scroll it
    ['preferences', 'mi-preferences', 'design-select'],
  ] as const) {
    const modal = document.getElementById(`${name}-modal`)!;
    document.getElementById(opener)!.addEventListener('click', () => {
      closeMenus();
      modal.hidden = false;
      document.getElementById(focused)!.focus();
    });
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.hidden = true;
    });
    document.getElementById(`btn-${name}-close`)!.addEventListener('click', () => {
      modal.hidden = true;
    });
  }

  // Studio Menu controls
  avatarSelect.addEventListener('change', () => {
    const gender: AvatarGender = avatarSelect.value === 'male' ? 'male' : 'female';
    if (gender === avatarGender) return;
    pushUndoState();
    changeBody(gender, { ...measurementsByGender[gender] });
  });

  // Studio scene & figure finish selectors
  const figureSelect = document.getElementById('figure-select') as HTMLSelectElement | null;
  sceneSelect.addEventListener('change', () => {
    closeMenus();
    applyScene();
  });
  figureSelect?.addEventListener('change', () => {
    closeMenus();
    if (viewport) viewport.figureFinish = figureSelect.value as FigureFinishId;
  });

  const meshCmInput = document.getElementById('inp-mesh-cm') as HTMLInputElement;
  const nedoItersInput = document.getElementById('inp-nedo-iters') as HTMLInputElement;

  const applyMeshCm = () => {
    const val = Number.parseFloat(meshCmInput.value);
    if (!Number.isFinite(val)) return;
    meshEdgeCm = Math.max(1.0, Math.min(5.0, Math.round(val * 10) / 10));
    meshCmInput.value = meshEdgeCm.toFixed(1);
    scheduleRemesh(180);
  };
  const applyNedoIters = () => {
    const val = Number.parseInt(nedoItersInput.value, 10);
    if (!Number.isFinite(val)) return;
    nedoIters = Math.max(2, Math.min(64, val));
    nedoItersInput.value = String(nedoIters);
    pacer = pacer.restarted();
  };
  meshCmInput.addEventListener('change', applyMeshCm);
  nedoItersInput.addEventListener('input', applyNedoIters);
  nedoItersInput.addEventListener('change', applyNedoIters);

  const halfInput = document.getElementById('inp-half-precision') as HTMLInputElement;
  halfInput.checked = halfPrecision;
  halfInput.disabled = !halfPrecision;
  halfInput.addEventListener('change', () => {
    halfPrecision = halfInput.checked;
    rebuildSimulation();
  });

  const qualitySelect = document.getElementById('quality-select') as HTMLSelectElement;
  qualitySelect.addEventListener('change', () => {
    closeMenus();
    const preset = qualityConfig[qualitySelect.value as keyof typeof qualityConfig];
    if (preset) {
      meshEdgeCm = preset.edgeCm;
      nedoIters = preset.iters;
      meshCmInput.value = meshEdgeCm.toFixed(1);
      nedoItersInput.value = String(nedoIters);
    }
    rebuildSimulation();
  });

  grabBtn.addEventListener('click', (e) => {
    if (!viewport) return;
    if ((e as PointerEvent).pointerType === 'touch' && viewport.tool !== 'grab') showFingerTip();
    setPullCloth(viewport.tool !== 'grab');
  });

  const heatBtn = document.getElementById('btn-heatmap')!;
  const fitLegend = document.getElementById('fit-legend')!;
  fitLegend.style.setProperty('--fit-colors', FIT_COLORS.join(', '));
  heatBtn.addEventListener('click', () => {
    if (!viewport) return;
    viewport.heatmapMode = !viewport.heatmapMode;
    setToggle(heatBtn, viewport.heatmapMode);
    fitLegend.hidden = !viewport.heatmapMode;
  });

  const seamColorsBtn = document.getElementById('btn-seam-colors')!;
  seamColorsBtn.addEventListener('click', () => {
    if (!viewport) return;
    viewport.showSeamColors = !viewport.showSeamColors;
    setToggle(seamColorsBtn, viewport.showSeamColors);
  });

  document.getElementById('btn-show-body')!.addEventListener('click', () => {
    if (!viewport) return;
    const project = getProject();
    project.hideBody = !project.hideBody;
    syncBodyVisible();
    scheduleAutosave();
  });

  const garmentBtn = document.getElementById('btn-show-garment')!;
  garmentBtn.addEventListener('click', () => {
    if (!viewport) return;
    showGarment = !showGarment;
    viewport.bodyOnly = !showGarment;
    setToggle(garmentBtn, showGarment);
    syncStatus();
    if (pendingRebuild && garmentVisible()) rebuildSimulation();
  });

  const turnBtn = document.getElementById('btn-turntable')!;
  turnBtn.addEventListener('click', () => {
    if (!viewport) return;
    viewport.turntable = !viewport.turntable;
    setToggle(turnBtn, viewport.turntable);
  });

  const FPS_KEY = 'atelier-3d-show-fps';
  const fpsBtn = document.getElementById('btn-fps')!;
  const fpsEl = document.getElementById('fps-3d')!;
  function setShowFps(on: boolean): void {
    fpsEl.hidden = !on;
    setToggle(fpsBtn, on);
    localStorage.setItem(FPS_KEY, on ? '1' : '0');
  }
  setShowFps(localStorage.getItem(FPS_KEY) === '1');
  fpsBtn.addEventListener('click', () => setShowFps(fpsEl.hidden));

  simToggleBtn.addEventListener('click', () => {
    if (viewport?.arrangeMode || remeshTimer !== null || sewAgainOnRun) rebuildSimulation(true);
    else setSimPaused(!simPaused);
  });

  arrangeBtn.addEventListener('click', () => rebuildSimulation(false));

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
    btn.addEventListener('click', () => viewport?.lookFrom(btn.dataset.view as 'front' | 'side' | 'back'));
  }

  // Main render & physics loop
  const simStatsEl = document.getElementById('sim-stats')!;
  let lastNow = performance.now();
  let fpsFrames = 0;
  let fpsAccum = 0;
  let stepsDone = 0;

  function frame(now: number): void {
    const dtMs = now - lastNow;
    lastNow = now;
    fpsFrames++;
    fpsAccum += dtMs;

    if (fullView !== '2d' && device && viewport && avatars && body) {
      const shown = garmentVisible() ? solver : null;
      const av = avatars[avatarGender];
      const skin = computeSkinMatrices(av.rig, evaluateSkeletalClip('idle', 0));
      viewport.updateBoneMatrices(skin.skinMatrices);

      const { floorY } = body;
      const encodeStep = (enc: GPUCommandEncoder, shown: NedoSolver) => {
        const sewT = Math.min(1.0, (simStepsSinceReset + 1) / 35);
        const gravScale = 0.2 + 0.8 * Math.min(1.0, Math.max(0.0, (simStepsSinceReset - 12) / 30));
        // While the seams are still closing, it waits.
        const wiggling = simStepsSinceReset >= SEWN_STEPS ? wiggle : null;
        shown.updateLimbCapsules(skin.limbCapsules);
        shown.updateSimParams({
          dt: 1 / 140,
          gravity: 9.81 * gravScale,
          dampingRate: sewT < 1.0 ? 1.8 : 0.7,
          bodyRadius: 0.005,
          bodyStiffness: 2200.0,
          stitchStiffness: 20.0 + 180.0 * sewT,
          friction: 0.65,
          pressure: (getProject().pressure ?? 0) * sewT,
          wiggle: wiggling ? wigglePush(wiggling.kind, wiggling.step) : undefined,
          wind: windOn && simStepsSinceReset >= SEWN_STEPS ? windAt(windStrength, windFrom, simStepsSinceReset) : undefined,
          enableDressForm: true,
          enableFloor: true,
          animatedLimbs: false,
          floorY,
          poseVel: [0, 0, 0, 0],
          invPelvis: skin.invPelvisMat,
        });
        shown.encodeSubstep(enc, nedoIters);
        simStepsSinceReset++;
        stepsDone++;
        if (wiggling) {
          wiggleBar.value = ++wiggling.step;
          if (wiggling.step >= WIGGLE_STEPS) setWiggle(null);
        }
      };

      const started = performance.now();
      let steps = 0;
      if (shown && !simPaused) {
        if (shown.pulling || wiggle) movedAtStep = simStepsSinceReset;
        // Wind keeps the cloth moving, so there is nothing to hurry to: it goes at its real speed where the device can.
        if (windOn && simStepsSinceReset >= SEWN_STEPS) steps = Math.min(pacer.steps, Math.max(1, Math.round((dtMs / 1000) * 140)));
        else steps = simStepsSinceReset - movedAtStep < SETTLING_STEPS ? pacer.steps : 1;
      } else pacer.idleFrame(dtMs);
      // Each step reads its own settings, so all but the last are sent off by themselves.
      for (let i = 1; i < steps; i++) {
        const stepEnc = device.createCommandEncoder({ label: 'atelier_step' });
        encodeStep(stepEnc, shown!);
        device.queue.submit([stepEnc.finish()]);
      }
      const enc = device.createCommandEncoder({ label: 'atelier_frame' });
      if (steps > 0) encodeStep(enc, shown!);

      if (shown) {
        shown.encodeNormals(enc);
      }
      viewport.render(enc, shown, dtMs / 1000);
      device.queue.submit([enc.finish()]);
      const timed = pacer;
      if (steps > 0) void device.queue.onSubmittedWorkDone().then(() => timed.frameDone(steps, started, performance.now()));
      viewport.flushSnapshotIfPending();
    }

    if (fpsAccum >= 450) {
      const perSecond = (n: number) => ((n * 1000) / fpsAccum).toFixed(0);
      const steps = stepsDone > 0 ? ` and ${perSecond(stepsDone)} steps` : '';
      if (viewport) fpsEl.textContent = `${perSecond(fpsFrames)} FPS`;
      if (solver) simStatsEl.textContent = `${perSecond(fpsFrames)} frames${steps} per second, ${solver.numFaces} triangles`;
      fpsFrames = 0;
      fpsAccum = 0;
      stepsDone = 0;
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
  await openSharedLink();
  linkDialog.resumeAfterReload();
  openLinkHash();
}

main().catch((err) => console.error(err));
