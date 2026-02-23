/**
 * AI tool-callable board operations.
 * These types and helpers define the shape creation/update API for AI integration.
 */

import type { ObjectData, ShapeType } from "@/types";
import { findConnectorEndpoints } from "@/lib/utils/snapPoints";
import { getObjectBoundingBox } from "@/lib/utils/boundingBox";

export const DEFAULT_COLORS = [
  "#fef08a",
  "#3b82f6",
  "#10b981",
  "#ef4444",
  "#8b5cf6",
] as const;

/** Padding from the left edge of the view when placing new objects */
const DEFAULT_LEFT_PADDING = 50;

/** Vertical offset from center when placing new objects */
const DEFAULT_TOP_OFFSET = 0;

export interface Viewport {
  position: { x: number; y: number };
  scale: number;
  dimensions: { width: number; height: number };
}

/** Gap between placed objects to prevent overlap */
const PLACEMENT_GAP = 24;

/**
 * Get the center of the user's viewport in board coordinates.
 * Use for centering compound layouts (grids, swimlanes, etc.).
 */
export function getViewportCenter(viewport: Viewport): { x: number; y: number } {
  const { position, scale, dimensions } = viewport;
  return {
    x: (dimensions.width / 2 - position.x) / scale,
    y: (dimensions.height / 2 - position.y) / scale,
  };
}

/**
 * Get the default position for a new object: left side of the user's view.
 * X is at the left edge + padding; Y is vertically centered.
 */
export function getDefaultObjectPosition(viewport: Viewport): { x: number; y: number } {
  const { position, scale, dimensions } = viewport;
  const leftEdgeBoardX = -position.x / scale;
  const centerBoardY = (dimensions.height / 2 - position.y) / scale;
  return {
    x: leftEdgeBoardX + DEFAULT_LEFT_PADDING,
    y: centerBoardY + DEFAULT_TOP_OFFSET,
  };
}

/** Viewport bounds in board coordinates, for AI positioning (e.g. "left side of view") */
export interface ViewportBoundsForAI {
  leftEdgeBoardX: number;
  rightEdgeBoardX: number;
  topEdgeBoardY: number;
  bottomEdgeBoardY: number;
  centerBoardX: number;
  centerBoardY: number;
  /** Left edge + padding—use for "left side" alignment (matches new object placement) */
  leftSideBoardX: number;
  /** Right edge - padding—use for "right side" alignment */
  rightSideBoardX: number;
}

/**
 * Get viewport bounds in board coordinates.
 * Use when the AI needs to position objects at "left side", "right side", "center" of the visible area.
 */
export function getViewportBounds(viewport: Viewport): ViewportBoundsForAI {
  const { position, scale, dimensions } = viewport;
  const leftEdgeBoardX = -position.x / scale;
  const topEdgeBoardY = -position.y / scale;
  const visibleW = dimensions.width / scale;
  const visibleH = dimensions.height / scale;
  const rightEdgeBoardX = leftEdgeBoardX + visibleW;
  const bottomEdgeBoardY = topEdgeBoardY + visibleH;
  const centerBoardX = leftEdgeBoardX + visibleW / 2;
  const centerBoardY = topEdgeBoardY + visibleH / 2;
  return {
    leftEdgeBoardX,
    rightEdgeBoardX,
    topEdgeBoardY,
    bottomEdgeBoardY,
    centerBoardX,
    centerBoardY,
    leftSideBoardX: leftEdgeBoardX + DEFAULT_LEFT_PADDING,
    rightSideBoardX: rightEdgeBoardX - DEFAULT_LEFT_PADDING,
  };
}

/** Get bounding box for overlap detection. Uses getObjectBoundingBox for proper defaults (text, frame, etc.). Skips line/pen. */
function getObjectBounds(obj: ObjectData): { x: number; y: number; width: number; height: number } | null {
  if (obj.type === "line" || obj.type === "pen") return null;
  return getObjectBoundingBox(obj);
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    a.x < b.x + b.width + PLACEMENT_GAP &&
    b.x < a.x + a.width + PLACEMENT_GAP &&
    a.y < b.y + b.height + PLACEMENT_GAP &&
    b.y < a.y + a.height + PLACEMENT_GAP
  );
}

/**
 * Get the next non-overlapping position for a new object.
 * Uses existing objects (including those added in the same tool-call batch) to avoid overlap.
 * Places objects in a horizontal row, wrapping to the next row when needed.
 */
export function getNextPositionForNewObject(
  viewport: Viewport,
  objects: Record<string, ObjectData>,
  width: number,
  height: number
): { x: number; y: number } {
  const base = getDefaultObjectPosition(viewport);
  const candidate = { x: base.x, y: base.y, width, height };

  const bounds = Object.values(objects)
    .map(getObjectBounds)
    .filter((b): b is { x: number; y: number; width: number; height: number } => b != null);

  const overlaps = () => bounds.some((b) => rectsOverlap(candidate, b));
  if (!overlaps()) return { x: candidate.x, y: candidate.y };

  const stepX = width + PLACEMENT_GAP;
  const stepY = height + PLACEMENT_GAP;
  const maxAttempts = 50;
  for (let i = 0; i < maxAttempts; i++) {
    const col = i % 5;
    const row = Math.floor(i / 5);
    candidate.x = base.x + col * stepX;
    candidate.y = base.y + row * stepY;
    if (!overlaps()) return { x: candidate.x, y: candidate.y };
  }
  return { x: candidate.x, y: candidate.y };
}

/** Connector/arrow style: line only, arrow at end, or arrows at both ends */
export type ConnectorStyle = "line" | "arrow" | "both";

/** Shape type for createShape (rect, circle, diamond, triangle) */
export type CreateShapeType = "rect" | "circle" | "diamond" | "triangle";

export function getNextZIndex(objects: Record<string, ObjectData>): number {
  const values = Object.values(objects).filter(
    (o): o is ObjectData =>
      typeof o === "object" && "id" in o && "type" in o
  );
  const max = Math.max(0, ...values.map((o) => o.zIndex ?? 0));
  return max + 1;
}

/**
 * Build ObjectData for createStickyNote.
 */
export function buildStickyNoteObject(
  text: string,
  x: number,
  y: number,
  color: string,
  zIndex: number,
  id: string,
  width?: number,
  height?: number
): ObjectData {
  return {
    id,
    type: "sticky",
    x,
    y,
    zIndex,
    width: width ?? 200,
    height: height ?? 150,
    color,
    text,
  };
}

/**
 * Build ObjectData for createShape (rect, circle, diamond, triangle).
 */
export function buildShapeObject(
  type: CreateShapeType,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
  zIndex: number,
  id: string,
  text?: string
): ObjectData {
  const base = { id, x, y, zIndex, color, ...(text != null && text !== "" && { text }) };
  if (type === "rect") {
    return { ...base, type: "rect", width, height };
  }
  if (type === "circle") {
    const radius = Math.max(1, Math.min(width, height) / 2);
    return { ...base, type: "circle", radius };
  }
  // diamond | triangle
  return { ...base, type, width, height };
}

/**
 * Build ObjectData for createFrame.
 */
export function buildFrameObject(
  title: string,
  x: number,
  y: number,
  width: number,
  height: number,
  zIndex: number,
  id: string
): ObjectData {
  return {
    id,
    type: "frame",
    x,
    y,
    zIndex,
    width,
    height,
    title,
    frameColor: "#ffffff",
    strokeColor: "#e5e7eb",
    strokeWidth: 1,
  };
}

/**
 * Build ObjectData for pen strokes (straight lines or curves).
 * Points are relative to (x, y); tension: 0 = straight, 0.5 = smooth curves.
 */
export function buildPenObject(
  x: number,
  y: number,
  points: number[],
  strokeColor: string,
  strokeWidth: number,
  tension: number,
  zIndex: number,
  id: string
): ObjectData {
  const normalizedPoints = points.length >= 4 ? points : [0, 0, 1, 1];
  return {
    id,
    type: "pen",
    x,
    y,
    zIndex,
    points: normalizedPoints,
    strokeColor,
    strokeWidth,
    tension,
  };
}

/**
 * Build ObjectData for createConnector (line/arrow between two objects).
 */
export function buildConnectorObject(
  fromId: string,
  toId: string,
  style: ConnectorStyle,
  objects: Record<string, ObjectData>,
  zIndex: number,
  id: string
): ObjectData | null {
  const fromObj = objects[fromId];
  const toObj = objects[toId];
  if (fromObj == null || toObj == null) return null;

  const result = findConnectorEndpoints(fromObj, toObj);
  if (result == null) return null;

  const arrowStart = style === "both";
  const arrowEnd = style === "arrow" || style === "both";

  return {
    id,
    type: "line",
    x: result.x,
    y: result.y,
    zIndex,
    points: result.points,
    color: "#6b7280",
    strokeColor: "#6b7280",
    arrowStart,
    arrowEnd,
    lineStartConnection: result.lineStartConnection,
    lineEndConnection: result.lineEndConnection,
  };
}

// --- Compound layout types ---

/** Cell object type. sticky/rect/circle/diamond/triangle = single object; labeled = compound rect with header + bullet items */
export type GridCellType = "sticky" | "rect" | "circle" | "diamond" | "triangle" | "labeled";

export interface GridCell {
  label: string;
  items?: string[];
  color?: string;
  /** Override cell type for this cell. Default: use grid cellType */
  type?: GridCellType;
}

export interface SwimlaneSub {
  label: string;
  cards: string[];
}

export interface SwimlaneItem {
  name: string;
  subs: SwimlaneSub[];
}

export interface FlowStep {
  label: string;
  shape: "rect" | "diamond" | "circle";
}

// --- Compound layout constants ---

const CELL_W = 280;
const CELL_H = 260;
const SHAPE_CELL_W = 160;
const SHAPE_CELL_H = 120;
const STICKY_CELL_W = 200;
const STICKY_CELL_H = 150;
const GAP = 12;
const LABEL_H = 36;
const OUTER_PADDING = 28;
const TITLE_FRAME_H = 48;

const LANE_W = 220;
const LANE_HEADER_H = 52;
const SUB_HEADER_H = 30;
const CARD_W = 188;
const CARD_H = 110;
const CARD_GAP = 10;
const LANE_PADDING = 12;
const LANE_GAP = 14;
const OUTER_PADDING_X = 28;
const OUTER_PADDING_Y = 44;
const LANE_COLORS = ["#3b82f6", "#8b5cf6", "#10b981", "#ef4444", "#f59e0b"] as const;

const DEFAULT_CELL_COLORS = ["#f3f4f6", "#f3f4f6", "#f3f4f6", "#f3f4f6"] as const;

function darkenHex(hex: string, factor: number): string {
  const r = Math.max(0, Math.min(255, parseInt(hex.slice(1, 3), 16) * factor));
  const g = Math.max(0, Math.min(255, parseInt(hex.slice(3, 5), 16) * factor));
  const b = Math.max(0, Math.min(255, parseInt(hex.slice(5, 7), 16) * factor));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

function computeRadialPositions(
  cx: number,
  cy: number,
  radius: number,
  count: number,
  itemW: number,
  itemH: number,
  startAngleDeg: number
): { x: number; y: number }[] {
  const result: { x: number; y: number }[] = [];
  for (let i = 0; i < count; i++) {
    const angleDeg = startAngleDeg + (360 / count) * i;
    const rad = (angleDeg * Math.PI) / 180;
    const centerX = cx + radius * Math.cos(rad);
    const centerY = cy + radius * Math.sin(rad);
    result.push({ x: centerX - itemW / 2, y: centerY - itemH / 2 });
  }
  return result;
}

/** Gap for arrangeInGrid layout */
const ARRANGE_GAP = 16;

/**
 * Compute new (x,y) positions to arrange existing objects in a grid.
 * Does NOT create objects—only returns positions for moving them.
 * Skips line/pen objects. Uses object bounding boxes; centers each object in its cell.
 */
export function computeArrangeInGridPositions(
  objects: Record<string, ObjectData>,
  objectIds: string[],
  rows: number,
  cols: number,
  cx: number,
  cy: number
): Array<{ id: string; x: number; y: number }> {
  const result: Array<{ id: string; x: number; y: number }> = [];
  const arrangerIds = objectIds.filter((id) => {
    const obj = objects[id];
    return obj != null && obj.type !== "line" && obj.type !== "pen";
  });
  const count = Math.min(arrangerIds.length, rows * cols);
  if (count === 0) return result;

  let maxW = 0;
  let maxH = 0;
  const bounds: Array<{ id: string; w: number; h: number }> = [];
  for (let i = 0; i < count; i++) {
    const obj = objects[arrangerIds[i]];
    if (!obj) continue;
    const box = getObjectBoundingBox(obj);
    maxW = Math.max(maxW, box.width);
    maxH = Math.max(maxH, box.height);
    bounds.push({ id: obj.id, w: box.width, h: box.height });
  }

  const cellW = maxW + ARRANGE_GAP;
  const cellH = maxH + ARRANGE_GAP;
  const gridW = cols * cellW + (cols - 1) * ARRANGE_GAP;
  const gridH = rows * cellH + (rows - 1) * ARRANGE_GAP;
  const originX = cx - gridW / 2;
  const originY = cy - gridH / 2;

  for (let i = 0; i < bounds.length; i++) {
    const { id, w, h } = bounds[i];
    const obj = objects[id];
    if (!obj) continue;
    const row = Math.floor(i / cols);
    const col = i % cols;
    const cellX = originX + col * (cellW + ARRANGE_GAP);
    const cellY = originY + row * (cellH + ARRANGE_GAP);
    const boxLeft = cellX + (cellW - w) / 2;
    const boxTop = cellY + (cellH - h) / 2;
    const x = obj.type === "circle" ? boxLeft + w / 2 : boxLeft;
    const y = obj.type === "circle" ? boxTop + h / 2 : boxTop;
    result.push({ id, x, y });
  }
  return result;
}

function getCellDimensions(cellType: GridCellType): { w: number; h: number } {
  switch (cellType) {
    case "sticky":
      return { w: STICKY_CELL_W, h: STICKY_CELL_H };
    case "labeled":
      return { w: CELL_W, h: CELL_H };
    case "rect":
    case "circle":
    case "diamond":
    case "triangle":
      return { w: SHAPE_CELL_W, h: SHAPE_CELL_H };
    default:
      return { w: CELL_W, h: CELL_H };
  }
}

export function buildGrid(
  cx: number,
  cy: number,
  rows: number,
  cols: number,
  cells: GridCell[],
  title: string | null,
  startZIndex: number,
  cellType: GridCellType = "labeled"
): ObjectData[] {
  const result: ObjectData[] = [];
  const totalCells = rows * cols;
  const cellCount = Math.min(cells.length, totalCells);

  const { w: cellW, h: cellH } = getCellDimensions(cellType);
  const gridW = cols * cellW + (cols - 1) * GAP;
  const gridH = rows * cellH + (rows - 1) * GAP;
  const outerW = title != null ? gridW + 2 * OUTER_PADDING : gridW;
  const outerH = title != null ? gridH + 2 * OUTER_PADDING + TITLE_FRAME_H : gridH;
  const originX = cx - outerW / 2;
  const originY = cy - outerH / 2;

  let z = startZIndex;

  if (title != null) {
    result.push(
      buildFrameObject(title, originX, originY, outerW, outerH, z++, crypto.randomUUID())
    );
  }

  const gridOriginX = title != null ? originX + OUTER_PADDING : originX;
  const gridOriginY = title != null ? originY + OUTER_PADDING + TITLE_FRAME_H : originY;

  for (let i = 0; i < cellCount; i++) {
    const cell = cells[i];
    const row = Math.floor(i / cols);
    const col = i % cols;
    const cellX = gridOriginX + col * (cellW + GAP);
    const cellY = gridOriginY + row * (cellH + GAP);
    const effectiveType = (cell.type ?? cellType) as GridCellType;
    const cellColor =
      cell.color ??
      (effectiveType === "labeled"
        ? DEFAULT_CELL_COLORS[i % DEFAULT_CELL_COLORS.length]
        : DEFAULT_COLORS[i % DEFAULT_COLORS.length]);

    if (effectiveType === "sticky") {
      const items = cell.items ?? [];
      const text =
        items.length > 0
          ? `${cell.label}\n${items.map((it) => `• ${it}`).join("\n")}`
          : cell.label;
      result.push(
        buildStickyNoteObject(
          text,
          cellX,
          cellY,
          cellColor,
          z++,
          crypto.randomUUID(),
          cellW,
          cellH
        )
      );
    } else if (
      effectiveType === "rect" ||
      effectiveType === "circle" ||
      effectiveType === "diamond" ||
      effectiveType === "triangle"
    ) {
      const shapeType = effectiveType as CreateShapeType;
      result.push(
        buildShapeObject(
          shapeType,
          cellX,
          cellY,
          cellW,
          cellH,
          cellColor,
          z++,
          crypto.randomUUID(),
          cell.label || undefined
        )
      );
    } else {
      const items = cell.items ?? [];
      result.push(
        buildShapeObject("rect", cellX, cellY, cellW, cellH, cellColor, z++, crypto.randomUUID())
      );
      const labelRect = buildShapeObject(
        "rect",
        cellX,
        cellY,
        cellW,
        LABEL_H,
        "#f3f4f6",
        z++,
        crypto.randomUUID(),
        cell.label
      );
      result.push({ ...labelRect, textColor: "#1f2937" });
      const itemsText =
        items.length > 0 ? items.map((it) => `• ${it}`).join("\n") : "";
      const contentW = cellW - 16;
      const contentH = cellH - LABEL_H - 16;
      const contentRect = buildShapeObject(
        "rect",
        cellX + 8,
        cellY + LABEL_H + 8,
        contentW,
        contentH,
        "#ffffff",
        z++,
        crypto.randomUUID(),
        itemsText
      );
      result.push({ ...contentRect, textColor: "#374151" });
    }
  }

  return result;
}

export function buildSwimlanes(
  cx: number,
  cy: number,
  title: string | null,
  lanes: SwimlaneItem[],
  startZIndex: number
): ObjectData[] {
  const result: ObjectData[] = [];
  let z = startZIndex;

  let maxLaneH = 0;
  for (const lane of lanes) {
    let laneContentH = 0;
    for (let si = 0; si < lane.subs.length; si++) {
      const sub = lane.subs[si];
      const subLabelH = sub.label.trim() !== "" ? SUB_HEADER_H : 0;
      const cardsH =
        sub.cards.length > 0
          ? sub.cards.length * CARD_H + (sub.cards.length - 1) * CARD_GAP
          : 0;
      laneContentH += subLabelH + cardsH;
      if (si < lane.subs.length - 1) laneContentH += LANE_PADDING;
    }
    const laneH = LANE_HEADER_H + laneContentH + 2 * LANE_PADDING;
    maxLaneH = Math.max(maxLaneH, laneH);
  }

  const totalW =
    lanes.length * LANE_W + (lanes.length - 1) * LANE_GAP + 2 * OUTER_PADDING_X;
  const totalH = maxLaneH + 2 * OUTER_PADDING_Y + (title != null ? TITLE_FRAME_H : 0);
  const originX = cx - totalW / 2;
  const originY = cy - totalH / 2;

  if (title != null) {
    result.push(
      buildFrameObject(title, originX, originY, totalW, totalH, z++, crypto.randomUUID())
    );
  }

  const contentOriginY = originY + (title != null ? OUTER_PADDING_Y + TITLE_FRAME_H : OUTER_PADDING_Y);
  const contentOriginX = originX + OUTER_PADDING_X;

  for (let li = 0; li < lanes.length; li++) {
    const lane = lanes[li];
    const laneColor = LANE_COLORS[li % LANE_COLORS.length];
    const laneX = contentOriginX + li * (LANE_W + LANE_GAP);
    const laneY = contentOriginY;

    result.push(
      buildShapeObject(
        "rect",
        laneX,
        laneY,
        LANE_W,
        maxLaneH,
        "#ffffff",
        z++,
        crypto.randomUUID()
      )
    );
    result.push(
      buildShapeObject(
        "rect",
        laneX,
        laneY,
        LANE_W,
        LANE_HEADER_H,
        laneColor,
        z++,
        crypto.randomUUID(),
        lane.name
      )
    );

    let subY = laneY + LANE_HEADER_H + LANE_PADDING;
    for (const sub of lane.subs) {
      const subLabelH = sub.label.trim() !== "" ? SUB_HEADER_H : 0;
      if (subLabelH > 0) {
        result.push(
          buildShapeObject(
            "rect",
            laneX,
            subY,
            LANE_W,
            SUB_HEADER_H,
            darkenHex(laneColor, 0.95),
            z++,
            crypto.randomUUID(),
            sub.label
          )
        );
        subY += SUB_HEADER_H;
      }
      for (const cardText of sub.cards) {
        result.push(
          buildStickyNoteObject(
            cardText,
            laneX + (LANE_W - CARD_W) / 2,
            subY,
            "#fef08a",
            z++,
            crypto.randomUUID()
          )
        );
        subY += CARD_H + CARD_GAP;
      }
      subY += LANE_PADDING;
    }
  }

  return result;
}

export function buildRadialCluster(
  cx: number,
  cy: number,
  centralTopic: string,
  ideas: string[],
  colorTheme: "yellow" | "blue" | "green" | "mixed",
  startZIndex: number
): ObjectData[] {
  const result: ObjectData[] = [];
  let z = startZIndex;

  const centralW = 200;
  const centralH = 150;
  const ideaW = 200;
  const ideaH = 150;

  const centralColors = { yellow: "#fde047", blue: "#3b82f6", green: "#10b981", mixed: "#fde047" };
  const ideaColors = {
    yellow: "#fef08a",
    blue: "#bfdbfe",
    green: "#bbf7d0",
    mixed: ["#fef08a", "#bfdbfe", "#bbf7d0", "#fecaca", "#e9d5ff"] as const,
  };

  result.push(
    buildStickyNoteObject(
      centralTopic,
      cx - centralW / 2,
      cy - centralH / 2,
      centralColors[colorTheme],
      z++,
      crypto.randomUUID()
    )
  );

  /** Minimum radius ensures clearance from central sticky; per-idea factor prevents overlap at high counts */
  const RADIAL_MIN_RADIUS = 320;
  const RADIAL_PER_IDEA = 80;
  const radius = Math.max(RADIAL_MIN_RADIUS, ideas.length * RADIAL_PER_IDEA);
  const positions = computeRadialPositions(cx, cy, radius, ideas.length, ideaW, ideaH, -90);

  for (let i = 0; i < ideas.length; i++) {
    const color =
      colorTheme === "mixed"
        ? ideaColors.mixed[i % ideaColors.mixed.length]
        : ideaColors[colorTheme];
    const pos = positions[i];
    result.push(
      buildStickyNoteObject(ideas[i], pos.x, pos.y, color, z++, crypto.randomUUID())
    );
  }

  return result;
}

export function buildLinearFlow(
  cx: number,
  cy: number,
  steps: FlowStep[],
  direction: "horizontal" | "vertical",
  startZIndex: number
): ObjectData[] {
  const result: ObjectData[] = [];
  const tempObjects: Record<string, ObjectData> = {};
  let z = startZIndex;

  const RECT_W = 160;
  const RECT_H = 80;
  const DIAMOND_W = 160;
  const DIAMOND_H = 100;
  const STEP_GAP = 80;

  const shapes: { id: string; obj: ObjectData }[] = [];

  if (direction === "horizontal") {
    const totalW = steps.length * 160 + (steps.length - 1) * STEP_GAP;
    let x = cx - totalW / 2;
    for (const step of steps) {
      const id = crypto.randomUUID();
      let obj: ObjectData;
      if (step.shape === "rect") {
        obj = buildShapeObject(
          "rect",
          x,
          cy - RECT_H / 2,
          RECT_W,
          RECT_H,
          "#3b82f6",
          z,
          id,
          step.label
        );
      } else if (step.shape === "diamond") {
        obj = buildShapeObject(
          "diamond",
          x,
          cy - DIAMOND_H / 2,
          DIAMOND_W,
          DIAMOND_H,
          "#3b82f6",
          z,
          id,
          step.label
        );
      } else {
        obj = buildShapeObject(
          "circle",
          x + 80,
          cy,
          72,
          72,
          "#3b82f6",
          z,
          id,
          step.label
        );
      }
      shapes.push({ id, obj });
      tempObjects[id] = obj;
      result.push(obj);
      z++;
      x += 160 + STEP_GAP;
    }
  } else {
    const totalH = steps.length * 80 + (steps.length - 1) * STEP_GAP;
    let y = cy - totalH / 2;
    for (const step of steps) {
      const id = crypto.randomUUID();
      let obj: ObjectData;
      const slotCenterY = y + 40;
      if (step.shape === "rect") {
        obj = buildShapeObject(
          "rect",
          cx - RECT_W / 2,
          slotCenterY - RECT_H / 2,
          RECT_W,
          RECT_H,
          "#3b82f6",
          z,
          id,
          step.label
        );
      } else if (step.shape === "diamond") {
        obj = buildShapeObject(
          "diamond",
          cx - DIAMOND_W / 2,
          slotCenterY - DIAMOND_H / 2,
          DIAMOND_W,
          DIAMOND_H,
          "#3b82f6",
          z,
          id,
          step.label
        );
      } else {
        obj = buildShapeObject(
          "circle",
          cx,
          slotCenterY,
          72,
          72,
          "#3b82f6",
          z,
          id,
          step.label
        );
      }
      shapes.push({ id, obj });
      tempObjects[id] = obj;
      result.push(obj);
      z++;
      y += 80 + STEP_GAP;
    }
  }

  for (let i = 0; i < shapes.length - 1; i++) {
    const connId = crypto.randomUUID();
    const conn = buildConnectorObject(
      shapes[i].id,
      shapes[i + 1].id,
      "arrow",
      tempObjects,
      z++,
      connId
    );
    if (conn) {
      result.push(conn);
      tempObjects[connId] = conn;
    }
  }

  return result;
}

/** Compact object representation for AI context */
export type BoardObjectForAI = {
  id: string;
  type: ShapeType;
  x: number;
  y: number;
  width?: number;
  height?: number;
  text?: string;
  title?: string;
  color?: string;
  strokeColor?: string;
  points?: number[];
  tension?: number;
  selected?: boolean;
};

/** Board state including selection for AI context */
export interface BoardStateForAI {
  objects: BoardObjectForAI[];
  selectedIds: string[];
  /** Viewport bounds in board coordinates. Present when viewport is provided. Use for "left side", "right side", "center" of view. */
  viewportBounds?: ViewportBoundsForAI;
}

/**
 * Format board state for AI context (compact representation).
 * Includes selection so the agent knows what the user has selected.
 * When viewport is provided, includes viewportBounds for semantic positioning ("left side of view", etc.).
 */
export function formatBoardStateForAI(
  objects: Record<string, ObjectData>,
  selectedIds: string[] = [],
  viewport?: Viewport
): BoardStateForAI {
  const selectedSet = new Set(selectedIds);
  const objectsArray: BoardObjectForAI[] = Object.values(objects).map((obj) => {
    const base: BoardObjectForAI = {
      id: obj.id,
      type: obj.type,
      x: obj.x,
      y: obj.y,
      width: obj.width,
      height: obj.height,
      text: obj.text,
      title: obj.title,
      color: obj.color ?? obj.strokeColor,
      selected: selectedSet.has(obj.id),
    };
    if (obj.type === "line" || obj.type === "pen") {
      return { ...base, strokeColor: obj.strokeColor, points: obj.points, tension: obj.tension };
    }
    return base;
  });
  const result: BoardStateForAI = { objects: objectsArray, selectedIds };
  if (viewport != null) {
    result.viewportBounds = getViewportBounds(viewport);
  }
  return result;
}
