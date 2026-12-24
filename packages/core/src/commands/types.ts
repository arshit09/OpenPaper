import type { NewNode } from '../model/ops.ts';
import type { LayoutGuide, RulerGuides, TextList, TextListLine, TextRun, TokenType } from '../model/types.ts';
import type { StyleInput } from '../editing/styles.ts';
import type { SvgPaintPatch } from '../editing/svg-paint.ts';
import type { CombineOperation } from '../vector/operations.ts';
import type { Bounds } from '../vector/path.ts';
import type { VectorEdit } from '../vector/svg.ts';

/**
 * Edits the editor UI sends to the server. Each runs one of the core edits that MCP tools use too, so a change
 * made on the canvas and the same change made by an agent end in the same records.
 *
 * `canvas`, where a command finds a free spot on the canvas: the boxes of what stands there, in canvas
 * coordinates, for layers whose size their styles leave open.
 */
export type EditorCommand =
  | { type: 'createNodes'; parentId: string; index?: number; nodes: NewNode[] }
  /**
   * keepLayout: pasting onto the canvas keeps the layers' relative positions (left/top) as one group.
   * at: put the pasted layers at this position in the parent (paste on top of a selection).
   * replaceIds: each of these layers is replaced by a copy of the pasted layers, in its place.
   */
  | {
      type: 'insertHtml';
      parentId: string;
      index?: number;
      html: string;
      keepLayout?: boolean;
      at?: { x: number; y: number };
      replaceIds?: string[];
      canvas?: Record<string, Bounds>;
    }
  | { type: 'updateStyles'; updates: Array<{ nodeIds: string[]; styles: StyleInput }> }
  /** Shader layers: apply a preset (its background becomes the fill) and/or patch params (null removes). */
  | { type: 'setShaderProps'; nodeIds: string[]; preset?: string; patch?: Record<string, unknown> }
  /** Remember the animation time a shader is showing (not undoable). */
  | { type: 'setShaderFrame'; frames: Record<string, number> }
  /**
   * runs: rich text (text runs with inline styles); without them the node becomes plain `text`. lists: which lines
   * are list items; without it every line stays what it was.
   */
  | { type: 'setText'; nodeId: string; text: string; runs?: TextRun[]; lists?: Array<TextListLine | null> }
  /** The same for several layers at once (find and replace): one undo step. */
  | { type: 'setTexts'; items: Array<{ nodeId: string; text: string; runs?: TextRun[] }> }
  /** Text layers become a list, line by line (null: plain lines again). */
  | { type: 'setTextList'; nodeIds: string[]; list: TextList | null }
  | { type: 'rename'; nodeId: string; name: string }
  | { type: 'renameLayers'; items: Array<{ nodeId: string; name: string }> }
  | { type: 'delete'; nodeIds: string[] }
  /** styles: applied to the layer once it has moved (its spot in the new parent, say). */
  | { type: 'move'; moves: Array<{ nodeId: string; parentId: string; index?: number; styles?: StyleInput }> }
  /** place: per source id, where its copy goes (parent, child index, styles such as a drop position) instead of the default spot. */
  | {
      type: 'duplicate';
      nodeIds: string[];
      offset?: { x: number; y: number };
      place?: Record<string, { parentId?: string; index?: number; styles?: StyleInput }>;
      canvas?: Record<string, Bounds>;
    }
  /** Several copies of each layer in one step (a repeated grid). Each entry is one round of copies, like `place` above. */
  | { type: 'repeat'; nodeIds: string[]; copies: Array<Record<string, { index?: number; styles?: StyleInput }>> }
  /** Scale layers with everything in them. styles: applied to the layer afterwards (its new spot). */
  | { type: 'scale'; items: Array<{ nodeId: string; factor: number; styles?: StyleInput }> }
  /** Vector layers: colours and line width of the drawing (null takes the fill or stroke off). */
  | { type: 'setSvgPaint'; nodeIds: string[]; paint: SvgPaintPatch }
  /** Make one vector shape of several layers. boxes: where they are laid out in their parent (for sizes the styles leave open). */
  | { type: 'combine'; nodeIds: string[]; operation: CombineOperation | 'flatten'; boxes?: Record<string, Bounds> }
  /** Vector layers: move, add and delete points. Outlines are in the drawing's own coordinates; box: the layer as laid out. */
  | { type: 'editVector'; nodeId: string; edits: VectorEdit[]; box?: Bounds }
  /** Frames: columns, rows and grids to line layers up with (null takes them off). */
  | { type: 'setLayoutGuides'; nodeIds: string[]; guides: LayoutGuide[] | null }
  /** The bottom layer clips the others to its shape. */
  | { type: 'mask'; nodeIds: string[] }
  | { type: 'setFlags'; nodeIds: string[]; isVisible?: boolean; isLocked?: boolean }
  /** Video and Lottie layers: loop (false plays once) and speed (1 = normal). */
  | { type: 'setPlayback'; nodeIds: string[]; loop?: boolean; speed?: number }
  /** Wrap layers in a new frame. styles are applied to the frame; ordered keeps nodeIds order inside it (else layer order); boxes: as in `combine`. */
  | { type: 'group'; nodeIds: string[]; label?: string; styles?: StyleInput; ordered?: boolean; boxes?: Record<string, Bounds> }
  | { type: 'ungroup'; nodeIds: string[] }
  /**
   * Add a section to a page (or in another section) with the layers in it that stand there. rect: where, in the
   * parent's coordinates (default: around the layers). boxes: as in `combine`.
   */
  | { type: 'section'; parentId: string; nodeIds: string[]; rect?: Bounds; label?: string; boxes?: Record<string, Bounds> }
  /** Make a component of layers that share a parent. boxes: as in `combine`. */
  | { type: 'createComponent'; nodeIds: string[]; name?: string; boxes?: Record<string, Bounds> }
  /** Place an instance of a component. at: in the parent's coordinates (default: a free spot, or the frame's middle). */
  | { type: 'insertInstance'; componentId: string; parentId: string; index?: number; at?: { x: number; y: number }; canvas?: Record<string, Bounds> }
  /** Instances, or layers in one: follow the component again in everything. */
  | { type: 'resetInstances'; nodeIds: string[] }
  /** Turn instances into ordinary layers, and components back into ordinary frames. */
  | { type: 'detach'; nodeIds: string[] }
  /** Make instances ones of another component. */
  | { type: 'swapInstances'; nodeIds: string[]; componentId: string }
  | { type: 'createPage'; name?: string }
  | { type: 'updatePage'; pageId: string; name?: string; icon?: string | null; canvasColor?: string | null; guides?: RulerGuides | null }
  /** A page with everything on it, or a divider. */
  | { type: 'deletePage'; pageId: string }
  | { type: 'duplicatePage'; pageId: string }
  | { type: 'addDivider'; afterId?: string }
  | { type: 'createToken'; token: { type: TokenType; name: string; value: string } }
  /** `name`: the token's CSS variable name (`--brand`). */
  | { type: 'updateToken'; name: string; value?: string; newName?: string }
  | { type: 'deleteToken'; name: string }
  | { type: 'renameFile'; name: string }
  | { type: 'createComment'; pageId: string; nodeId: string | null; position: { x: number; y: number }; text: string }
  | { type: 'replyComment'; threadId: string; text: string }
  | { type: 'setCommentStatus'; threadId: string; status: 'open' | 'resolved' };

/** What each command answers (commands not listed answer `{}`). */
export interface CommandResults {
  createNodes: { ids: string[] };
  insertHtml: { ids: string[] };
  duplicate: { ids: string[] };
  repeat: { ids: string[] };
  mask: { ids: string[] };
  combine: { ids: string[] };
  group: { ids: string[] };
  ungroup: { ids: string[] };
  section: { ids: string[] };
  createComponent: { ids: string[] };
  insertInstance: { ids: string[] };
  createPage: { pageId: string };
  duplicatePage: { pageId: string };
  createComment: { threadId: string };
}

export type CommandResult<C extends EditorCommand = EditorCommand> = C['type'] extends keyof CommandResults ? CommandResults[C['type']] : Record<string, never>;
