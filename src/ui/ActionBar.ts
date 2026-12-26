// Actions for whatever is picked in the 2D editor, so every step works by pen or finger without double-clicks,
// right-clicks or keys. The steps of a drawing tool are in the bar. The actions for a selection are in the Details tab
// of the side panel and in the Piece menu, and in the tablet layout also in the bar; on desktop the bar only says what
// is selected.
import type { PlacementZone } from '../types';
import type { PointType } from '../pattern/pointType';
import type { CutProblem, SlitProblem } from '../pattern/cutPath';
import type { MarkKind } from '../pattern/marks';
import type { EditorContext, PatternEditor2D } from './PatternEditor2D';
import { attachKeys } from './shortcuts';
import { isDesktopLayout } from './theme';

export interface ActionBarCallbacks {
  onPlace(zone: PlacementZone): void;
  onDuplicate(): void;
  onRename(panelId: string, name: string): void;
  /** Put the cursor in the name field of the Details tab. */
  onAskName(): void;
  /** Open the list of fabrics. */
  onChooseFabric(): void;
  /** Run an action that needs the 2D view, and show that view first if it is hidden. */
  onNeedCanvas(run: () => void): void;
  /** Turn the picked edge into a curve with the Curve tool. */
  onFitCurve(edgeIndex: number): void;
  onSheetPage(page: number): void;
  /** Open the dialog that joins pages. */
  onSheetArrange(): void;
  onSheetHidden(hidden: boolean): void;
  onSheetRemove(): void;
  onSheetSizeRejected(): void;
}

const ZONES: ReadonlyArray<[PlacementZone, string]> = [
  ['front', 'Front'],
  ['back', 'Back'],
  ['left', 'Left'],
  ['right', 'Right'],
  ['left-arm', 'Left arm'],
  ['right-arm', 'Right arm'],
  ['left-leg', 'Left leg'],
  ['right-leg', 'Right leg'],
];

const PLEAT_KINDS: ReadonlyArray<[Parameters<PatternEditor2D['setPleatKind']>[0], label: string, title: string]> = [
  ['knife', 'Knife', 'One fold, laid to one side'],
  ['box', 'Box', 'Two folds that face apart'],
  ['inverted', 'Inverted box', 'Two folds that meet in front'],
];

const POINT_TYPES: ReadonlyArray<[PointType, string, string]> = [
  ['corner', 'Corner', 'No handles (double-click the point)'],
  ['free', 'Free', 'Each handle moves on its own'],
  ['smooth', 'Smooth', 'Handles stay in one line, each with its own length'],
  ['symmetric', 'Symmetric', 'Handles stay in one line and equally long'],
];

const CUT_PROBLEMS: Record<CutProblem, string> = {
  ends: 'To cut the piece in two, both ends of the line have to be on its edge.',
  path: 'Cannot cut the piece here: the line leaves it, crosses itself or cuts off almost nothing.',
  blocked: 'Cannot cut the piece here: another line, a hole or a dart is in the way.',
};

const SLIT_PROBLEMS: Record<SlitProblem, string> = {
  ends: 'Not a slit: the line goes from edge to edge. Use Cut in two instead.',
  path: 'Not a slit: the line leaves the piece, crosses itself or runs along the edge.',
  blocked: 'Not a slit: another line, a hole or a dart is in the way.',
  sewn: 'Not a slit: something is sewn to this line.',
};

const UNITS = { mm: 0.1, cm: 1, in: 2.54 } as const;
type Unit = keyof typeof UNITS;

interface ButtonOptions {
  title?: string;
  disabled?: boolean;
  primary?: boolean;
  pressed?: boolean;
  /** One of a few to choose from, not a switch of its own. */
  choice?: boolean;
  /** Asks for a value on the canvas. */
  asks?: boolean;
  /** False where the key of this action does something else. */
  showKey?: boolean;
}

/** Where actions are being drawn: buttons in the bar, only text in the status line, or rows in the panel or menu. */
type Place = 'bar' | 'status' | 'details' | 'menu';

export class ActionBar {
  private host: HTMLElement;
  private place: Place = 'bar';
  private shown = '';
  private context: EditorContext | null = null;
  private unit: Unit = 'cm';

  constructor(
    private readonly bar: HTMLElement,
    private readonly details: HTMLElement,
    private readonly menu: HTMLElement,
    private readonly editor: PatternEditor2D,
    private readonly callbacks: ActionBarCallbacks,
  ) {
    this.host = bar;
  }

  render(context: EditorContext): void {
    const key = JSON.stringify(context);
    if (key === this.shown) return;
    this.shown = key;
    this.context = context;
    this.redraw();
  }

  redraw(): void {
    const { context } = this;
    if (!context) return;
    const steps = context.tool !== 'select';
    this.bar.parentElement!.classList.toggle('steps', steps);
    const places: [Place, HTMLElement][] = [
      [steps || !isDesktopLayout() ? 'bar' : 'status', this.bar],
      ['details', this.details],
      ['menu', this.menu],
    ];
    for (const [place, host] of places) {
      this.place = place;
      this.host = host;
      host.replaceChildren();
      if (!steps) this.renderSelection(context);
      else if (place !== 'bar') this.text('Choose the Select tool to edit a piece.');
      else if (context.tool === 'draw') this.renderDraw(context);
      else if (context.tool === 'line') this.renderLine(context);
      else if (context.tool === 'seam') this.renderSeam(context);
      else if (context.tool === 'button') this.renderButton(context);
      else if (context.tool === 'knot') this.renderKnot(context);
      else if (context.tool === 'pin') this.text('Tap a piece to pin it. It stays at that spot where you placed it in 3D.', true);
      else if (context.tool === 'curve') this.renderCurve(context);
      else if (context.tool === 'sheet') this.renderSheet(context);
    }
  }

  private renderDraw({ draftPoints, canFinish }: EditorContext): void {
    const { editor } = this;
    if (draftPoints === 0) {
      this.text('Place points to draw the outline of a piece.');
      return;
    }
    this.text(draftPoints === 1 ? '1 point' : `${draftPoints} points`);
    this.button('Finish piece', () => editor.finishDraft(), {
      primary: true,
      disabled: !canFinish,
      title: 'Join the last point to the first',
    });
    this.button('Undo point', () => editor.undoDraftPoint(), { title: 'Remove the last point' });
    this.button('Cancel', () => editor.cancel(), { title: 'Discard this outline' });
  }

  private renderLine({ draftPoints, canFinish }: EditorContext): void {
    const { editor } = this;
    if (draftPoints === 0) {
      this.text('Place points inside a piece to draw a line that edges can be sewn to.', true);
      return;
    }
    this.text(draftPoints === 1 ? '1 point' : `${draftPoints} points`);
    if (draftPoints >= 3) this.text('Tap the first point to close the shape.', true);
    this.button('Finish line', () => editor.finishDraft(), {
      primary: true,
      disabled: !canFinish,
      title: 'End the line at the last point',
    });
    this.button('Undo point', () => editor.undoDraftPoint(), { title: 'Remove the last point' });
    this.button('Cancel', () => editor.cancel(), { title: 'Discard this line' });
  }

  private renderButton({ buttonStart }: EditorContext): void {
    if (!buttonStart) this.text('Tap where a button goes, or a button to pair it again.', true);
    else {
      this.text(`Now tap where its ${buttonStart === 'button' ? 'buttonhole' : 'button'} goes.`, true);
      this.button('Cancel', () => this.editor.cancel(), { title: 'Discard this one' });
    }
  }

  private renderKnot({ buttonStart }: EditorContext): void {
    if (!buttonStart) this.text('Tap a tie where its knot goes, or a knot to pair it again. Add tie is in the actions of an edge.', true);
    else {
      this.text('Now tap the tie it is knotted to.', true);
      this.button('Cancel', () => this.editor.cancel(), { title: 'Discard this one' });
    }
  }

  private renderSeam({ seam, zip }: EditorContext): void {
    const { editor } = this;
    const side = (count: number, length: string) => `${count} ${count === 1 ? 'edge' : 'edges'} (${length} cm)`;
    if (seam.picked === 0) {
      this.text(seam.multi ? 'Choose connected edges, then those they are sewn to.' : 'Choose an edge, then the edge it is sewn to.', true);
    } else if (seam.other > 0) this.text(`${side(seam.picked, seam.lengths[0])} to ${side(seam.other, seam.lengths[1])}`, true);
    else if (seam.multi || seam.picked > 1) this.text(`${side(seam.picked, seam.lengths[0])}, add connected ones or choose the other side`, true);
    else this.text(seam.sewn ? 'Sewn edge' : 'Now choose the edge it is sewn to.');

    if (seam.other > 0) {
      this.button('Sew edges', () => editor.sewPickedEdges(), {
        primary: true,
        title: 'Sew all chosen edges as one seam',
      });
    }
    if (seam.sewn) {
      this.button('Reverse direction', () => editor.reversePickedSeams(), {
        title: 'Swap which ends of the seam meet',
      });
      this.button('Zipper', () => editor.toggleZip(), { pressed: !!zip, title: 'Make this seam a zipper that can be opened' });
      if (zip) this.zipButtons(zip);
      this.button('Remove seam', () => editor.removePickedSeams());
    }
    this.button('Several edges', () => editor.setMultiEdge(!seam.multi), {
      pressed: seam.multi,
      title: 'Sew edges that follow each other as one, such as both halves of a split curve to a single edge',
    });
    if (seam.picked > 0) this.button('Cancel', () => editor.cancel(), { title: 'Choose nothing' });
  }

  private renderCurve({ curve }: EditorContext): void {
    const { editor } = this;
    if (!curve) {
      this.text('Choose the edge to turn into a curve.', true);
      return;
    }
    if (curve.samples === 0) this.text('Tap points along the curve it should follow.', true);
    else {
      this.text(`Curve, ${curve.length} cm`);
      if (curve.missed) this.text(`Warning: up to ${curve.miss} mm away from your points.`, true);
      else this.text(`Within ${curve.miss} mm of your points`);
    }
    this.button('Finish curve', () => editor.finishCurve(), {
      primary: true,
      disabled: curve.samples === 0,
    });
    this.button('Delete point', () => editor.deleteSample(), {
      disabled: !curve.samplePicked,
      title: 'Remove the chosen point',
    });
    if (curve.split || curve.parts > 1) {
      this.button(curve.parts > 1 ? `Split into ${curve.parts}` : 'Split', () => editor.setCurveSplit(!curve.split), {
        pressed: curve.split,
        title: 'Follow the points more closely by dividing the edge',
      });
    }
    this.button('Cancel', () => editor.cancel(), { title: 'Discard this curve' });
  }

  private renderSheet({ sheet }: EditorContext): void {
    const { editor, callbacks } = this;
    if (!sheet) return;
    if (sheet.line !== null) {
      this.sheetLengthForm(sheet.line);
      return;
    }
    if (sheet.started) {
      this.text('Now choose the other end.', true);
      this.button('Cancel', () => editor.cancel(), { title: 'Discard this line' });
      return;
    }
    if (sheet.picked !== null) {
      this.text('Tap the outlines to turn into pieces.', true);
      const what = sheet.picked === 1 ? '1 piece' : `${sheet.picked} pieces`;
      this.button(sheet.picked === 0 ? 'Make pieces' : `Make ${what}`, () => editor.makePiecesFromOutlines(), {
        primary: true,
        disabled: sheet.picked === 0,
      });
      this.button('Cancel', () => editor.cancel(), { title: 'Stop choosing outlines' });
      return;
    }
    if (!sheet.hidden) this.text(`Reference is ${sheet.size}. To correct that, draw a line over a known length.`, true);
    if (sheet.joined > 0) {
      this.text(`${sheet.joined} of ${sheet.pageCount} pages joined`);
      this.button('Arrange pages', () => callbacks.onSheetArrange(), { title: 'Move pages, or change their overlap' });
    } else if (sheet.pageCount > 1) {
      this.button('Previous page', () => callbacks.onSheetPage(sheet.page - 1), { disabled: sheet.page === 1 });
      this.text(`Page ${sheet.page} of ${sheet.pageCount}`);
      this.button('Next page', () => callbacks.onSheetPage(sheet.page + 1), { disabled: sheet.page === sheet.pageCount });
      this.button('Join pages', () => callbacks.onSheetArrange(), { title: 'Put the pages of a tiled pattern together' });
    }
    if (sheet.hasLines && !sheet.hidden) {
      this.button('Make pieces', () => void editor.startPicking(), { title: 'Turn outlines in the reference into pieces' });
    }
    this.button(sheet.hidden ? 'Show reference' : 'Hide reference', () => callbacks.onSheetHidden(!sheet.hidden));
    this.button('Remove reference', () => callbacks.onSheetRemove());
  }

  /** Asks for the real length of the reference line, starting from its present length. */
  private sheetLengthForm(lineCm: number): void {
    this.text('Real length of this line', true);
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.className = 'length-input';
    input.setAttribute('aria-label', 'Real length of this line');
    const unit = document.createElement('select');
    unit.setAttribute('aria-label', 'Unit');
    for (const name of Object.keys(UNITS)) unit.add(new Option(name, name));
    unit.value = this.unit;
    let typed = false;
    const suggest = () => {
      if (!typed) input.value = (lineCm / UNITS[this.unit]).toFixed(1);
    };
    const apply = () => {
      const length = Number(input.value.trim().replace(',', '.')) * UNITS[this.unit];
      if (length > 0 && this.editor.setSheetLineLength(length)) this.editor.focus();
      else this.callbacks.onSheetSizeRejected();
    };
    input.addEventListener('input', () => {
      typed = true;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') apply();
      else if (event.key === 'Escape') {
        this.editor.focus();
        this.editor.cancel();
      }
    });
    unit.addEventListener('change', () => {
      this.unit = unit.value as Unit;
      suggest();
    });
    suggest();
    this.host.append(input, unit);
    this.button('Set size', apply, { primary: true, title: 'Resize the reference to match' });
    this.button('Cancel', () => this.editor.cancel(), { title: 'Discard this line' });
    input.focus();
    input.select();
  }

  private renderSelection({ piece, point, edge, shape, openLine, mark, pleats, shownMarks, group, button, zip, editPoints }: EditorContext): void {
    const { editor, place } = this;
    const shown = (kind: MarkKind) => shownMarks.includes(kind);
    if (group !== null) {
      if (group === 0) this.text('Tap the pieces to move, rotate or scale together.', true);
      else {
        this.text(group === 1 ? '1 piece' : `${group} pieces`);
        this.transformButtons();
        if (shown('allowance')) this.allowanceButton('every edge of these pieces');
      }
      this.severalButton(true);
      if (group > 0) this.text('Tap an edge length to scale everything to it.', true);
    } else if (!piece) {
      this.text(place === 'details' ? 'Select something' : 'Choose a piece to edit it.');
      if (place !== 'details') this.severalButton(false);
    } else if (point) {
      this.text(point.inner ? 'Point of a line' : 'Point');
      const { host } = this;
      if (place === 'details' && !point.end) {
        this.host = document.createElement('div');
        this.host.className = 'choices';
        host.append(this.host);
      }
      for (const [type, label, title] of point.end ? [] : POINT_TYPES) {
        this.button(label, () => editor.setSelectedPointType(type), { title, pressed: point.type === type, choice: true });
      }
      this.host = host;
      this.separator();
      this.button('Delete point', () => editor.deleteSelectedPoint(), {
        disabled: !point.canDelete,
        title: point.canDelete ? undefined : `A ${point.inner ? 'line this short' : 'piece with three points'} can only be deleted as a whole`,
      });
      if (point.inner) this.deleteLineButton(false); // here Backspace deletes the point
    } else if (button?.kind === 'pin') {
      this.text('Pin');
      this.text(button.outside ? 'Not on the cloth, so it holds nothing.' : 'Holds the piece where it is placed in 3D. Drag it to move it.', true);
      this.button('Delete pin', () => editor.deleteSelectedButton());
    } else if (button?.kind === 'knot') {
      this.text(place === 'details' ? 'Knot' : 'Knot. Drag it along the tie to make the garment tighter or looser.', true);
      this.numberField('Size', button.size, () => editor.editButtonSize());
      if (button.outside) this.text('Not on the cloth, so it holds nothing.', true);
      if (button.open === null) this.text('Not paired. Use the Knot tool to pair it with one on another tie.', true);
      else this.openButton(button.open);
      if (place !== 'details') this.button('Set size', () => editor.editButtonSize(), { asks: true });
      this.button('Delete knot', () => editor.deleteSelectedButton(), { title: 'Also deletes its other half' });
    } else if (button) {
      const what = button.kind === 'button' ? 'Button' : 'Buttonhole';
      this.text(place === 'details' ? what : `${what}, ${button.size} cm. Drag it to move it.`, true);
      this.numberField('Size', button.size, () => editor.editButtonSize());
      if (button.outside) this.text('Not on the cloth, so it holds nothing.', true);
      if (button.open === null) {
        this.text(`Not paired. Use the Button tool to give it a ${button.kind === 'button' ? 'buttonhole' : 'button'}.`, true);
      } else this.openButton(button.open);
      if (place !== 'details') this.button('Set size', () => editor.editButtonSize(), { asks: true });
      if (button.kind === 'hole') {
        this.button('Along grain', () => editor.turnButtonhole(), {
          pressed: button.along,
          title: 'Turn the buttonhole along the grain instead of across it',
        });
      }
      this.button('Delete button', () => editor.deleteSelectedButton(), { title: 'Also deletes its other half' });
    } else if (mark) {
      const place = `${mark.distance} cm from the end`;
      if (mark.kind === 'notch') this.text(`Notch, ${place}`, true);
      else if (pleats) {
        const { kind, count, fits, depth, bottom, least, gap, sewn, pressed } = pleats;
        const name = { knife: 'pleat', box: 'box pleat', inverted: 'inverted box pleat' }[kind];
        const ends = bottom && bottom !== depth ? `, ${bottom} cm at the other end` : '';
        this.text(`${count === 1 ? name[0]!.toUpperCase() + name.slice(1) : `${count} ${name}s`}, ${depth} cm deep${ends}${count === 1 ? '' : `, ${gap} cm apart`}. Drag to move.`, true);
        if (fits < count) this.text(count === 1 ? 'Not folded: no room for it here.' : `Only ${fits} fit here.`, true);
        if (ends && least) this.text(`Only ${least} cm fits at the other end.`, true);
        this.text(`Edge ${sewn} cm once sewn.`, true);
        const { host } = this;
        if (this.place === 'details') {
          this.host = document.createElement('div');
          this.host.className = 'choices';
          host.append(this.host);
        }
        for (const [value, label, title] of PLEAT_KINDS) {
          this.button(label, () => editor.setPleatKind(value), { title, pressed: kind === value, choice: true });
        }
        this.host = host;
        this.button('Set depth', () => editor.editPleats('depth'), { asks: true });
        if (bottom) {
          this.button('Set depth at other end', () => editor.editPleats('bottom'), {
            asks: true,
            title: 'Make the pleats deeper or less deep towards the other side of the piece. Shows best when they are pressed',
          });
        }
        this.button('Set number', () => editor.editPleats('count'), { asks: true });
        if (count > 1) this.button('Set spacing', () => editor.editPleats('gap'), { asks: true });
        this.button('Pressed', () => editor.switchPleats('pressed'), {
          pressed,
          title: 'Crease the pleats from this edge to the other side of the piece. Turned off, they are only held at this edge',
        });
        if (kind === 'knife') this.button('Fold other way', () => editor.switchPleats('flip'), { title: 'Fold towards the other end of the edge' });
      }
      else {
        const [a, b] = mark.legs;
        this.text(`Dart, ${mark.width} cm wide, sides ${a === b ? a : `${a} and ${b}`} cm, ${place}`, true);
        this.button('Set width', () => editor.editDartWidth(), { asks: true });
        this.button('Set length', () => editor.editDartLength(), { asks: true });
      }
      this.button('Set position', () => editor.editMarkPosition(), {
        asks: true,
        title: 'Enter the distance from the highlighted end of the edge',
      });
      this.button({ notch: 'Delete notch', dart: 'Delete dart', pleat: 'Delete pleats' }[mark.kind], () => editor.deleteSelectedMark());
    } else if (edge?.inner) {
      if (shape?.cut === 'dart') this.text(`Dart, ${shape.width} cm wide, ${shape.length} cm long. Drag it to move it.`, true);
      else this.text(`${shape?.cut ? 'Hole, edge' : openLine?.slit && !openLine.slitProblem ? 'Slit,' : 'Line,'} ${edge.length} cm. Drag it to move it.`, true);
      if (shape?.blocked) {
        this.text('Not cut out: it must be 0.5 cm clear of the edge of the piece and of other holes, and not cross itself.', true);
      }
      if (shape) {
        this.button('Cut out', () => editor.setLineCut(shape.cut === 'hole' ? null : 'hole'), {
          pressed: shape.cut === 'hole',
          title: 'Make this shape a hole in the piece',
        });
        this.button('Dart', () => editor.setLineCut(shape.cut === 'dart' ? null : 'dart'), {
          pressed: shape.cut === 'dart',
          disabled: !shape.canSew,
          title: shape.canSew
            ? 'Cut this shape out and sew its two sides together'
            : 'A dart needs an even number of points, at least four',
        });
      }
      if (shape?.cut === 'dart') {
        this.button('Set width', () => editor.editInnerDart('width'), { asks: true });
        this.button('Set length', () => editor.editInnerDart('length'), { asks: true });
        this.curveButton(edge);
      } else {
        this.lengthField(edge.length);
        if (zip) this.text('Zipper');
        if (zip) this.zipButtons(zip);
        this.edgeButtons(edge);
      }
      if (openLine) this.cutButtons(openLine);
      this.deleteLineButton();
    } else if (edge) {
      const sewn = edge.sewn ? `${edge.sewn} cm once sewn` : '';
      if (place === 'details') {
        this.text('Edge');
        this.lengthField(edge.length);
        if (sewn) this.text(sewn, true);
        this.separator();
      } else this.text(`Edge, ${edge.length} cm${sewn && `, ${sewn}`}`, true);
      if (zip) this.text('Zipper');
      if (zip) this.zipButtons(zip);
      if (shown('allowance')) this.allowanceButton('this edge');
      if (shown('darts')) {
        this.button('Add dart', () => editor.addMark('dart'), { title: 'Add a dart where you chose the edge' });
      }
      if (shown('pleats')) {
        this.button('Add pleat', () => editor.addMark('pleat'), { title: 'Fold the fabric of this edge where you chose it' });
      }
      if (shown('notches')) {
        this.button('Add notch', () => editor.addMark('notch'), { title: 'Add a notch where you chose the edge' });
        if (edge.canMatch) {
          this.button('Copy notches to sewn edge', () => editor.matchNotches(), {
            title: 'Replace the notches of the edge this one is sewn to, so that they meet',
          });
        }
      }
      if (shown('grain')) {
        this.button('Grain along edge', () => editor.grainAlongEdge(), {
          title: 'Turn the grainline of this piece parallel to this edge',
        });
      }
      this.button('Stay tape', () => editor.toggleTape(), {
        pressed: edge.taped,
        title: 'Keep this edge from stretching, as tape or a waistband would. Trousers and skirts stay up better with it at the waist',
      });
      this.button('Scale to length', () => editor.editScaleToEdge(), {
        asks: true,
        title: 'Enter the length of this edge and scale the whole piece to match',
      });
      this.button('Level edge', () => editor.levelSelectedEdge(), {
        disabled: edge.level,
        title: edge.level
          ? 'This edge is already level or upright'
          : 'Rotate the piece as little as needed to make this edge level or upright',
      });
      this.edgeButtons(edge);
    } else {
      if (place === 'details') this.nameField(piece);
      else if (place !== 'status') this.text(piece.name);
      else if (editPoints) this.text('Drag a point or a handle. Double-click an edge to add a point.');
      else this.text(`${piece.name} selected. Turn on Edit points to change its shape, or Shift+click to choose several pieces.`);
      if (place === 'menu') this.button('Rename', () => this.callbacks.onAskName(), { asks: true });
      this.placementSelect(piece.zone);
      if (piece.rolledUp !== null) {
        this.button('Start rolled up', () => editor.toggleRolledUp(), {
          pressed: piece.rolledUp,
          title: 'Start as a tube, with the two sewn sides together. Turned off, the piece starts open',
        });
      }
      if (piece.curved !== null) {
        this.button('Start curved', () => editor.toggleCurved(), {
          pressed: piece.curved,
          title: 'Start curved around the body. Turned off, the piece starts flat',
        });
      }
      if (place === 'details') this.fabricField(piece.fabric);
      this.separator();
      if (shown('allowance')) this.allowanceButton('every edge of this piece');
      if (shown('grain')) {
        this.button('Set grain', () => editor.editGrain(), { asks: true, title: 'Enter the direction of the grainline' });
      }
      if (shown('darts')) {
        this.button('Add waist dart', () => editor.addInnerDart(), { title: 'Add a dart with a point at both ends' });
      }
      this.button('Duplicate', () => this.callbacks.onDuplicate(), { title: 'Separate copy, not linked' });
      this.transformButtons();
      this.button('Flip', () => editor.mirrorSelectedPanel(), { title: 'Turn this piece over, left to right' });
      if (piece.linked) {
        this.button('Unlink mirror', () => editor.breakMirrorLink(), {
          title: 'Keep both pieces, but edit them separately from now on',
        });
      } else {
        this.button('Add mirror', () => editor.addLinkedMirror(), {
          title: 'Add a mirrored piece whose shape follows this one. Seams, fabric and 3D position stay separate',
        });
      }
      this.severalButton(false);
      this.separator();
      this.button('Delete', () => editor.deleteSelectedPanel());
    }
  }

  private openButton(open: boolean): void {
    this.button('Open', () => this.editor.toggleOpen(), { pressed: open, title: 'Open or close this closure on the body' });
  }

  private zipButtons({ open, opening }: NonNullable<EditorContext['zip']>): void {
    this.text(open ? `Open ${opening} cm` : 'Closed');
    this.openButton(open);
    this.button('Set opening', () => this.editor.editZipOpening(), { asks: true, title: 'Enter how far the zipper is open' });
    this.button('Open from other end', () => this.editor.turnZip());
  }

  /** Actions for an edge of the outline or of a line inside. */
  private edgeButtons({ curved, canTie }: { curved: boolean; canTie: boolean }): void {
    const { editor } = this;
    if (this.place !== 'details') {
      this.button('Set length', () => editor.editSelectedEdgeLength(), {
        asks: true,
        title: 'Move one end of this edge; the other points stay where they are',
      });
    }
    this.button('Add tie', () => editor.addTie(), {
      disabled: !canTie,
      title: canTie ? 'Sew a new tie on where you chose the edge' : 'There is no room for a tie here',
    });
    this.button('Add point', () => editor.addPointToSelectedEdge(), { title: 'Double-click the edge' });
    this.curveButton({ curved });
    this.button('Fit curve', () => this.callbacks.onFitCurve(editor.selectedEdgeIndex!), {
      asks: true,
      title: 'Make this edge follow a curve by tapping points along it',
    });
  }

  private cutButtons({ problem, slit, slitProblem }: NonNullable<EditorContext['openLine']>): void {
    const reason = problem ? CUT_PROBLEMS[problem] : undefined;
    this.separator();
    // Most lines are not meant to cut, so in the bar only say what is wrong with one that goes from edge to edge.
    if (reason && !slit && (problem !== 'ends' || this.place === 'details')) this.text(reason, true);
    if (slit && slitProblem) this.text(SLIT_PROBLEMS[slitProblem], true);
    this.button('Slit', () => this.editor.setLineCut(slit ? null : 'slit'), {
      pressed: slit,
      disabled: !slit && !!slitProblem,
      title: slitProblem ? SLIT_PROBLEMS[slitProblem] : 'Let the fabric come apart along this line, inside the piece or from one edge inwards',
    });
    this.button('Cut in two', () => this.editor.cutAlongLine(false), {
      disabled: !!problem,
      title: reason ?? 'Cut the piece along this line and leave the halves loose',
    });
    this.button('Cut and sew', () => this.editor.cutAlongLine(true), {
      disabled: !!problem,
      title: reason ?? 'Cut the piece along this line and sew the halves together there',
    });
    this.separator();
  }

  private curveButton({ curved }: { curved: boolean }): void {
    this.button(curved ? 'Straighten' : 'Make curve', () => this.editor.toggleSelectedCurve(), {
      title: 'Right-click the edge',
    });
  }

  private deleteLineButton(showKey = true): void {
    this.button('Delete line', () => this.editor.deleteInnerLine(), {
      title: 'Delete the whole line and its seams',
      showKey,
    });
  }

  private allowanceButton(target: string): void {
    this.button('Seam allowance', () => this.editor.editAllowance(), { asks: true, title: `Seam allowance of ${target}` });
  }

  private transformButtons(): void {
    const { editor } = this;
    this.button('Rotate 90°', () => editor.rotateSelection(90), { title: 'Rotate a quarter turn clockwise' });
    this.button('Rotate by', () => editor.editRotation(), { asks: true, title: 'Enter an angle in degrees' });
    this.button('Scale by', () => editor.editScale(), { asks: true, title: 'Enter a size in percent' });
  }

  private severalButton(pressed: boolean): void {
    this.button('Several pieces', () => this.editor.setMultiPiece(!pressed), {
      pressed,
      title: 'Choose more than one piece',
    });
  }

  /** `hint` text is shown in full instead of being shortened. In the panel, the first text is the title. */
  private text(content: string, hint = false): void {
    const el = document.createElement('span');
    if (this.place === 'details') el.className = this.host.childElementCount === 0 ? 'details-title' : 'details-note';
    else if (this.place === 'menu') el.className = 'menu-note';
    else el.className = `action-label${hint ? ' hint' : ''}`;
    el.textContent = content;
    this.host.append(el);
  }

  private separator(): void {
    if (this.place !== 'details' && this.place !== 'menu') return;
    const el = document.createElement('div');
    el.className = 'menu-sep';
    this.host.append(el);
  }

  private button(label: string, run: () => void, options: ButtonOptions = {}): void {
    if (this.place === 'status') return;
    const el = document.createElement('button');
    const row = this.place !== 'bar';
    const { pressed, choice } = options;
    el.type = 'button';
    el.className = row ? 'menu-item' : 'btn';
    if (pressed !== undefined && !choice) el.classList.add(row ? 'menu-toggle' : 'toggle');
    if (options.primary) el.classList.add('primary');
    if (pressed) el.classList.add('active');
    el.textContent = label;
    el.title = options.title ?? '';
    if (options.showKey !== false) attachKeys(el);
    if (row && options.asks) el.firstChild!.textContent += '…';
    if (row && pressed !== undefined && !choice) el.insertAdjacentHTML('beforeend', '<svg class="check"><use href="#i-check" /></svg>');
    el.disabled = options.disabled ?? false;
    if (pressed !== undefined) el.setAttribute('aria-pressed', String(pressed));
    el.addEventListener('click', () => {
      // Focus first: some actions open their own input. Keys such as Backspace act on the canvas.
      this.editor.focus();
      if (options.asks) this.callbacks.onNeedCanvas(run);
      else run();
    });
    this.host.append(el);
  }

  /** A labelled row for a control in the panel or a menu. */
  private field(label: string, control: HTMLElement): void {
    const el = document.createElement('label');
    el.className = this.place === 'menu' ? 'menu-field' : 'field';
    el.append(label, control);
    this.host.append(el);
  }

  private input(value: string, commit: (value: string) => void): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = value;
    input.addEventListener('change', () => commit(input.value));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') input.value = value;
      if (event.key === 'Enter' || event.key === 'Escape') this.editor.focus(); // leaving the field commits it
    });
    return input;
  }

  /** `edit` is the action that would ask for this value on the canvas. */
  private numberField(label: string, value: string, edit: () => void): void {
    if (this.place !== 'details') return;
    const input = this.input(value, (typed) => {
      const number = Number.parseFloat(typed.trim().replace(',', '.'));
      if (Number.isFinite(number)) this.editor.withValue(number, edit);
      this.redraw(); // shows the value again if it was refused
    });
    input.inputMode = 'decimal';
    input.className = 'length-input';
    this.field(`${label} (cm)`, input);
  }

  private lengthField(length: string): void {
    this.numberField('Length', length, () => this.editor.editSelectedEdgeLength());
  }

  private nameField({ id, name }: NonNullable<EditorContext['piece']>): void {
    const input = this.input(name, (typed) => {
      if (typed.trim()) this.callbacks.onRename(id, typed.trim());
      else input.value = name;
    });
    input.id = 'piece-name';
    input.maxLength = 60;
    input.autocomplete = 'off';
    this.field('Name', input);
  }

  private fabricField({ name, color }: NonNullable<EditorContext['piece']>['fabric']): void {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'btn fabric-field';
    el.title = 'Choose another fabric';
    const chip = document.createElement('span');
    chip.className = 'fabric-chip';
    chip.style.backgroundColor = color;
    const text = document.createElement('span');
    text.textContent = name;
    el.append(chip, text);
    el.addEventListener('click', () => this.callbacks.onChooseFabric());
    this.field('Fabric', el);
  }

  private placementSelect(zone: PlacementZone): void {
    if (this.place === 'status') return;
    const select = document.createElement('select');
    select.title = 'Where the piece sits on the body';
    for (const [value, label] of ZONES) select.add(new Option(this.place === 'bar' ? `Body ${label.toLowerCase()}` : label, value));
    select.value = zone === 'flat' ? 'front' : zone;
    select.addEventListener('change', () => this.callbacks.onPlace(select.value as PlacementZone));
    if (this.place === 'bar') {
      select.setAttribute('aria-label', 'Place on body');
      this.host.append(select);
    } else this.field('Place on body', select);
  }
}
