/**
 * AI tool definitions for OpenAI/Anthropic tool calling.
 * Use these when configuring the LLM to call board operations.
 */

export const BOARD_TOOL_DEFINITIONS = [
  {
    name: "createStickyNote",
    description: "Create a sticky note on the board",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "The text content of the sticky note" },
        x: { type: "number", description: "X position on the board" },
        y: { type: "number", description: "Y position on the board" },
        color: {
          type: "string",
          description: "Hex color (e.g. #fef08a)",
          default: "#fef08a",
        },
      },
      required: ["text", "x", "y"],
    },
  },
  {
    name: "createShape",
    description: "Create a rectangle, circle, diamond, or triangle shape. Optionally add text inside the shape.",
    parameters: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["rect", "circle", "diamond", "triangle"],
          description: "Shape type",
        },
        x: { type: "number", description: "X position" },
        y: { type: "number", description: "Y position" },
        width: { type: "number", description: "Width (diameter for circle)" },
        height: { type: "number", description: "Height (diameter for circle)" },
        color: {
          type: "string",
          description: "Hex color",
          default: "#3b82f6",
        },
        text: {
          type: "string",
          description: "Optional text to display inside the shape",
        },
      },
      required: ["type", "x", "y", "width", "height"],
    },
  },
  {
    name: "arrangeInGrid",
    description:
      "Arrange EXISTING objects into a grid. MOVES objects—does NOT create new ones. Use when user says 'arrange these/selected into a grid'. objectIds from selectedIds.",
    parameters: {
      type: "object",
      properties: {
        objectIds: {
          type: "array",
          items: { type: "string" },
          description: "IDs of objects to arrange (use selectedIds)",
        },
        rows: { type: "number", description: "Number of rows" },
        cols: { type: "number", description: "Number of columns" },
      },
      required: ["objectIds", "rows", "cols"],
    },
  },
  {
    name: "createGrid",
    description:
      "Create a grid of objects. PREFER for ANY grid request. cellType: sticky | rect | circle | diamond | triangle | labeled. Each cell = one object of that type.",
    parameters: {
      type: "object",
      properties: {
        rows: { type: "number", description: "Number of rows" },
        cols: { type: "number", description: "Number of columns" },
        cellType: {
          type: "string",
          enum: ["sticky", "rect", "circle", "diamond", "triangle", "labeled"],
          description: "Object type per cell",
          default: "labeled",
        },
        cells: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Cell text or header" },
              items: {
                type: "array",
                items: { type: "string" },
                description: "Bullet items (labeled only)",
              },
              color: { type: "string", description: "Hex color" },
              type: {
                type: "string",
                enum: ["sticky", "rect", "circle", "diamond", "triangle", "labeled"],
                description: "Override per cell",
              },
            },
            required: ["label"],
          },
          description: "Row-major order, at least rows×cols entries",
        },
        title: {
          type: "string",
          nullable: true,
          description: "Optional frame title",
        },
      },
      required: ["rows", "cols", "cells"],
    },
  },
  {
    name: "createFrame",
    description: "Create a frame/container on the board",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Frame title" },
        x: { type: "number", description: "X position" },
        y: { type: "number", description: "Y position" },
        width: { type: "number", description: "Frame width", default: 600 },
        height: { type: "number", description: "Frame height", default: 400 },
      },
      required: ["title", "x", "y"],
    },
  },
  {
    name: "createConnector",
    description:
      "Create an arrow/connector line between two objects. Connector is the same as arrow.",
    parameters: {
      type: "object",
      properties: {
        fromId: { type: "string", description: "ID of the source object" },
        toId: { type: "string", description: "ID of the target object" },
        style: {
          type: "string",
          enum: ["line", "arrow", "both"],
          description:
            "line = no arrows, arrow = arrow at end, both = arrows at both ends",
          default: "arrow",
        },
      },
      required: ["fromId", "toId"],
    },
  },
  {
    name: "createStraightLine",
    description:
      "Draw straight line segments on the board. Use for geometric shapes, drawings, or anything with sharp corners. Points are relative to (x,y).",
    parameters: {
      type: "object",
      properties: {
        points: {
          type: "array",
          items: { type: "number" },
          description:
            "Flat array [x1,y1,x2,y2,...] of coordinates relative to (x,y). Each pair is a vertex; lines connect vertices with no curve. Minimum 4 numbers (2 points).",
        },
        x: { type: "number", description: "X position (omit to auto-place)" },
        y: { type: "number", description: "Y position (omit to auto-place)" },
        strokeColor: {
          type: "string",
          description: "Hex color for the stroke",
          default: "#1a1a2e",
        },
        strokeWidth: {
          type: "number",
          description: "Stroke width in pixels",
          default: 2,
        },
      },
      required: ["points"],
    },
  },
  {
    name: "createCurvedStroke",
    description:
      "Draw smooth curved strokes on the board. Use for organic shapes, smiley faces, waves, or freehand-style illustrations. Points are relative to (x,y); curves are interpolated between them.",
    parameters: {
      type: "object",
      properties: {
        points: {
          type: "array",
          items: { type: "number" },
          description:
            "Flat array [x1,y1,x2,y2,...] of coordinates relative to (x,y). Minimum 4 numbers (2 points). More points = smoother curves.",
        },
        x: { type: "number", description: "X position (omit to auto-place)" },
        y: { type: "number", description: "Y position (omit to auto-place)" },
        strokeColor: {
          type: "string",
          description: "Hex color for the stroke",
          default: "#1a1a2e",
        },
        strokeWidth: {
          type: "number",
          description: "Stroke width in pixels",
          default: 2,
        },
      },
      required: ["points"],
    },
  },
  {
    name: "moveObject",
    description:
      "Move an object. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
    parameters: {
      type: "object",
      properties: {
        objectId: { type: "string", description: "ID of the object to move" },
        x: { type: "number", description: "New X position" },
        y: { type: "number", description: "New Y position" },
      },
      required: ["objectId", "x", "y"],
    },
  },
  {
    name: "resizeObject",
    description:
      "Resize an object. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
    parameters: {
      type: "object",
      properties: {
        objectId: { type: "string", description: "ID of the object" },
        width: { type: "number", description: "New width" },
        height: { type: "number", description: "New height" },
      },
      required: ["objectId", "width", "height"],
    },
  },
  {
    name: "updateText",
    description:
      "Update text of a sticky note. For objectId: use selectedIds for 'these'/'them'/'it'—never chat history.",
    parameters: {
      type: "object",
      properties: {
        objectId: { type: "string", description: "ID of the sticky note" },
        newText: { type: "string", description: "New text content" },
      },
      required: ["objectId", "newText"],
    },
  },
  {
    name: "changeColor",
    description:
      "Change object color. For objectId: use selectedIds for 'these'/'them'/'it'—never chat history.",
    parameters: {
      type: "object",
      properties: {
        objectId: { type: "string", description: "ID of the object" },
        color: { type: "string", description: "Hex color (e.g. #ef4444)" },
      },
      required: ["objectId", "color"],
    },
  },
  {
    name: "deleteObject",
    description:
      "Remove an object from the board. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
    parameters: {
      type: "object",
      properties: {
        objectId: { type: "string", description: "ID of the object to delete" },
      },
      required: ["objectId"],
    },
  },
  {
    name: "getBoardState",
    description:
      "Get current board objects and selection. Returns { objects, selectedIds }. Use selectedIds for 'these'/'them'/'it'—never infer from chat history.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  // Calculator tools
  {
    name: "add",
    description: "Add two or more numbers",
    parameters: {
      type: "object",
      properties: {
        a: { type: "number", description: "First number" },
        b: { type: "number", description: "Second number" },
        rest: {
          type: "array",
          items: { type: "number" },
          description: "Additional numbers to add",
        },
      },
      required: ["a", "b"],
    },
  },
  {
    name: "subtract",
    description: "Subtract b from a, then subtract each additional number in order",
    parameters: {
      type: "object",
      properties: {
        a: { type: "number", description: "First number" },
        b: { type: "number", description: "Second number" },
        rest: {
          type: "array",
          items: { type: "number" },
          description: "Additional numbers to subtract",
        },
      },
      required: ["a", "b"],
    },
  },
  {
    name: "mult",
    description: "Multiply two or more numbers",
    parameters: {
      type: "object",
      properties: {
        a: { type: "number", description: "First number" },
        b: { type: "number", description: "Second number" },
        rest: {
          type: "array",
          items: { type: "number" },
          description: "Additional numbers to multiply",
        },
      },
      required: ["a", "b"],
    },
  },
  {
    name: "div",
    description: "Divide a by b, then divide by each additional number in order",
    parameters: {
      type: "object",
      properties: {
        a: { type: "number", description: "Dividend" },
        b: { type: "number", description: "Divisor" },
        rest: {
          type: "array",
          items: { type: "number" },
          description: "Additional divisors",
        },
      },
      required: ["a", "b"],
    },
  },
] as const;
