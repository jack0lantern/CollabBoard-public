"use client";

import { useCallback } from "react";
import { useBoardMutations } from "@/hooks/useBoardMutations";
import { useBoardObjectsContext } from "@/hooks/useBoardObjects";
import { useSelection } from "@/hooks/useSelection";
import { measureText } from "@/lib/utils/measureText";
import {
  TEXT_BOX_PADDING,
  computeTextBoxDimensions,
} from "@/lib/utils/textShapeLayout";
import {
  getObjectBoundingBox,
  computeGroupBoundingBox,
  rectsIntersect,
} from "@/lib/utils/boundingBox";
import {
  getNextZIndex,
  getViewportCenter,
  buildStickyNoteObject,
  buildShapeObject,
  buildFrameObject,
  buildConnectorObject,
  buildPenObject,
  buildGrid,
  buildSwimlanes,
  buildRadialCluster,
  buildLinearFlow,
  formatBoardStateForAI,
  computeArrangeInGridPositions,
  type ConnectorStyle,
  type CreateShapeType,
  type GridCell,
  type GridCellType,
  type SwimlaneItem,
  type FlowStep,
  type Viewport,
} from "@/lib/ai/boardTools";

/**
 * Hook that provides AI tool-callable methods for board operations.
 * Use these methods when the AI returns tool calls to create/update shapes.
 */
export function useBoardTools() {
  const { addObject, updateObject, updateMultipleObjects, deleteObject, addObjectsBatch } = useBoardMutations();
  const { objects, objectsRef } = useBoardObjectsContext();
  const { selectedIds } = useSelection();

  const createStickyNote = useCallback(
    (text: string, x: number, y: number, color: string) => {
      const id = crypto.randomUUID();
      const obj = buildStickyNoteObject(
        text,
        x,
        y,
        color,
        getNextZIndex(objects),
        id
      );
      addObject(obj);
      return id;
    },
    [addObject, objects]
  );

  const createShape = useCallback(
    (
      type: CreateShapeType,
      x: number,
      y: number,
      width: number,
      height: number,
      color: string,
      text?: string
    ) => {
      const id = crypto.randomUUID();
      const obj = buildShapeObject(
        type,
        x,
        y,
        width,
        height,
        color,
        getNextZIndex(objects),
        id,
        text
      );
      addObject(obj);
      return id;
    },
    [addObject, objects]
  );

  const createFrame = useCallback(
    (
      title: string,
      x: number,
      y: number,
      width: number = 600,
      height: number = 400
    ) => {
      const id = crypto.randomUUID();
      const obj = buildFrameObject(
        title,
        x,
        y,
        width,
        height,
        getNextZIndex(objects),
        id
      );
      addObject(obj);
      return id;
    },
    [addObject, objects]
  );

  const createConnector = useCallback(
    (fromId: string, toId: string, style: ConnectorStyle = "arrow") => {
      // Use objectsRef so we see objects added in the same tick (e.g. when AI batches
      // createShape + createConnector). React state updates are async; objectsRef is
      // updated synchronously in addObject.
      const currentObjects = objectsRef.current;
      const obj = buildConnectorObject(
        fromId,
        toId,
        style,
        currentObjects,
        getNextZIndex(currentObjects),
        crypto.randomUUID()
      );
      if (!obj) return null;
      addObject(obj);
      return obj.id;
    },
    [addObject, objectsRef]
  );

  const createStraightLine = useCallback(
    (
      x: number,
      y: number,
      points: number[],
      strokeColor: string = "#1a1a2e",
      strokeWidth: number = 2
    ) => {
      const id = crypto.randomUUID();
      const obj = buildPenObject(
        x,
        y,
        points,
        strokeColor,
        strokeWidth,
        0,
        getNextZIndex(objects),
        id
      );
      addObject(obj);
      return id;
    },
    [addObject, objects]
  );

  const createCurvedStroke = useCallback(
    (
      x: number,
      y: number,
      points: number[],
      strokeColor: string = "#1a1a2e",
      strokeWidth: number = 2
    ) => {
      const id = crypto.randomUUID();
      const obj = buildPenObject(
        x,
        y,
        points,
        strokeColor,
        strokeWidth,
        0.5,
        getNextZIndex(objects),
        id
      );
      addObject(obj);
      return id;
    },
    [addObject, objects]
  );

  const moveObject = useCallback(
    (objectId: string, x: number, y: number) => {
      const obj = objects[objectId];
      if (!obj) return false;
      updateObject(objectId, { x, y });
      return true;
    },
    [objects, updateObject]
  );

  const resizeObject = useCallback(
    (objectId: string, width: number, height: number) => {
      const obj = objects[objectId];
      if (!obj) return false;
      if (obj.type === "circle") {
        const radius = Math.max(1, Math.min(width, height) / 2);
        updateObject(objectId, { radius });
      } else       if (
        obj.type === "rect" ||
        obj.type === "sticky" ||
        obj.type === "frame" ||
        obj.type === "text" ||
        obj.type === "diamond" ||
        obj.type === "triangle"
      ) {
        updateObject(objectId, { width, height });
      } else {
        return false;
      }
      return true;
    },
    [objects, updateObject]
  );

  const TEXT_PADDING = 8;
  const STICKY_MIN_SIZE = 40;
  const SHAPE_MIN_SIZE = 20;
  const FRAME_PADDING = 12;

  const resizeToFitContent = useCallback(
    (objectId: string) => {
      const obj = objects[objectId];
      if (!obj) return false;

      if (obj.type === "sticky" || obj.type === "text") {
        const text = obj.text ?? "";
        const fontSize = obj.fontSize ?? (obj.type === "text" ? 16 : 14);
        const fontFamily = obj.fontFamily ?? "sans-serif";
        const fontWeight = obj.fontWeight ?? "normal";
        const fontStyle = obj.fontStyle ?? "normal";
        const padding = obj.type === "text" ? TEXT_BOX_PADDING : TEXT_PADDING;
        const minSize = obj.type === "sticky" ? STICKY_MIN_SIZE : SHAPE_MIN_SIZE;

        const measured =
          text === ""
            ? { width: 1, height: fontSize * 1.2 }
            : measureText(text, {
                fontFamily,
                fontSize,
                fontWeight,
                fontStyle,
                maxWidth: 4000,
              });
        const { width, height } = computeTextBoxDimensions({
          measuredWidth: measured.width,
          measuredHeight: measured.height,
          padding,
          minWidth: minSize,
          minHeight: minSize,
        });
        updateObject(objectId, { width, height });
        return true;
      }

      if (
        obj.type === "rect" ||
        obj.type === "diamond" ||
        obj.type === "triangle"
      ) {
        const text = obj.text ?? "";
        if (text === "") return false;
        const fontSize = obj.fontSize ?? 14;
        const fontFamily = obj.fontFamily ?? "sans-serif";
        const fontWeight = obj.fontWeight ?? "normal";
        const fontStyle = obj.fontStyle ?? "normal";

        const measured = measureText(text, {
          fontFamily,
          fontSize,
          fontWeight,
          fontStyle,
          maxWidth: 4000,
        });
        const { width, height } = computeTextBoxDimensions({
          measuredWidth: measured.width,
          measuredHeight: measured.height,
          padding: TEXT_PADDING,
          minWidth: SHAPE_MIN_SIZE,
          minHeight: SHAPE_MIN_SIZE,
        });
        updateObject(objectId, { width, height });
        return true;
      }

      if (obj.type === "circle") {
        const text = obj.text ?? "";
        if (text === "") return false;
        const fontSize = obj.fontSize ?? 14;
        const fontFamily = obj.fontFamily ?? "sans-serif";
        const fontWeight = obj.fontWeight ?? "normal";
        const fontStyle = obj.fontStyle ?? "normal";

        const measured = measureText(text, {
          fontFamily,
          fontSize,
          fontWeight,
          fontStyle,
          maxWidth: 4000,
        });
        const contentSize = Math.max(measured.width, measured.height) + TEXT_PADDING * 2;
        const radius = Math.max(SHAPE_MIN_SIZE / 2, contentSize / 2);
        updateObject(objectId, { radius });
        return true;
      }

      if (obj.type === "frame") {
        const frameBox = getObjectBoundingBox(obj);
        const allObjects = Object.values(objects);
        const overlapping = allObjects.filter((o) => {
          if (o.id === obj.id) return false;
          if (o.type === "line" || o.type === "pen") return false;
          const oBox = getObjectBoundingBox(o);
          return rectsIntersect(frameBox, oBox);
        });
        const groupBox = computeGroupBoundingBox(overlapping);
        if (overlapping.length === 0) {
          updateObject(objectId, { width: 100, height: 80 });
        } else {
          const width = Math.max(100, groupBox.width + FRAME_PADDING * 2);
          const height = Math.max(80, groupBox.height + FRAME_PADDING * 2);
          const x = groupBox.x - FRAME_PADDING;
          const y = groupBox.y - FRAME_PADDING;
          updateObject(objectId, { x, y, width, height });
        }
        return true;
      }

      return false;
    },
    [objects, updateObject]
  );

  const updateText = useCallback(
    (objectId: string, newText: string) => {
      const obj = objects[objectId];
      if (!obj) return false;
      if (obj.type !== "sticky" && obj.type !== "text") return false;
      updateObject(objectId, { text: newText });
      return true;
    },
    [objects, updateObject]
  );

  const changeColor = useCallback(
    (objectId: string, color: string) => {
      const obj = objects[objectId];
      if (!obj) return false;
      const updates: { color?: string; strokeColor?: string } = { color };
      if (obj.type === "line" || obj.type === "pen") {
        updates.strokeColor = color;
      }
      updateObject(objectId, updates);
      return true;
    },
    [objects, updateObject]
  );

  const removeObject = useCallback(
    (objectId: string) => {
      const obj = objects[objectId];
      if (!obj) return false;
      deleteObject(objectId);
      return true;
    },
    [objects, deleteObject]
  );

  const getBoardState = useCallback(
    (viewport?: Viewport) => {
      return formatBoardStateForAI(objects, selectedIds, viewport);
    },
    [objects, selectedIds]
  );

  const arrangeInGrid = useCallback(
    (
      viewport: Viewport,
      objectIds: string[],
      rows: number,
      cols: number
    ): boolean => {
      const center = getViewportCenter(viewport);
      const positions = computeArrangeInGridPositions(
        objectsRef.current,
        objectIds,
        rows,
        cols,
        center.x,
        center.y
      );
      if (positions.length === 0) return false;
      updateMultipleObjects(
        positions.map(({ id, x, y }) => ({ id, updates: { x, y } }))
      );
      return true;
    },
    [updateMultipleObjects]
  );

  const createGrid = useCallback(
    (
      viewport: Viewport,
      rows: number,
      cols: number,
      cells: GridCell[],
      title: string | null,
      cellType: GridCellType = "labeled"
    ): string[] => {
      const center = getViewportCenter(viewport);
      const baseZ = getNextZIndex(objectsRef.current);
      const objs = buildGrid(center.x, center.y, rows, cols, cells, title, baseZ, cellType);
      addObjectsBatch(objs);
      return objs.map((o) => o.id);
    },
    [addObjectsBatch]
  );

  const createSwimlanes = useCallback(
    (
      viewport: Viewport,
      title: string | null,
      lanes: SwimlaneItem[]
    ): string[] => {
      const center = getViewportCenter(viewport);
      const baseZ = getNextZIndex(objectsRef.current);
      const objs = buildSwimlanes(center.x, center.y, title, lanes, baseZ);
      addObjectsBatch(objs);
      return objs.map((o) => o.id);
    },
    [addObjectsBatch]
  );

  const createRadialCluster = useCallback(
    (
      viewport: Viewport,
      centralTopic: string,
      ideas: string[],
      colorTheme: "yellow" | "blue" | "green" | "mixed" = "mixed"
    ): string[] => {
      const center = getViewportCenter(viewport);
      const baseZ = getNextZIndex(objectsRef.current);
      const objs = buildRadialCluster(
        center.x,
        center.y,
        centralTopic,
        ideas,
        colorTheme,
        baseZ
      );
      addObjectsBatch(objs);
      return objs.map((o) => o.id);
    },
    [addObjectsBatch]
  );

  const createLinearFlow = useCallback(
    (
      viewport: Viewport,
      steps: FlowStep[],
      direction: "horizontal" | "vertical" = "horizontal"
    ): string[] => {
      const center = getViewportCenter(viewport);
      const baseZ = getNextZIndex(objectsRef.current);
      const objs = buildLinearFlow(center.x, center.y, steps, direction, baseZ);
      addObjectsBatch(objs);
      return objs.map((o) => o.id);
    },
    [addObjectsBatch]
  );

  return {
    createStickyNote,
    createShape,
    createFrame,
    createConnector,
    createStraightLine,
    createCurvedStroke,
    arrangeInGrid,
    createGrid,
    createSwimlanes,
    createRadialCluster,
    createLinearFlow,
    moveObject,
    resizeObject,
    resizeToFitContent,
    updateText,
    changeColor,
    removeObject,
    getBoardState,
  };
}
