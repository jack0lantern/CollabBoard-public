import { openai } from "@ai-sdk/openai";
import { streamText, convertToModelMessages, tool, stepCountIs, type UIMessage } from "ai";
import { z } from "zod";
import { trace } from "@opentelemetry/api";
import { startActiveObservation } from "@langfuse/tracing";
import { langfuseSpanProcessor } from "@/instrumentation";

type FlushableProcessor = { forceFlush(): Promise<void> };
import { executeCalculatorTool } from "@/lib/ai/calculator";

export const maxDuration = 30;

type LangfuseSpan = { update: (a: object) => void; updateTrace: (a: object) => void };

const handler = async (req: Request, span: LangfuseSpan) => {
  const { messages, boardState } = (await req.json()) as {
    messages: UIMessage[];
    boardState?: {
      objects: Array<{ id: string; type: string; x: number; y: number; width?: number; height?: number; text?: string; title?: string; selected?: boolean }>;
      selectedIds: string[];
      viewportBounds?: {
        leftEdgeBoardX: number;
        rightEdgeBoardX: number;
        topEdgeBoardY: number;
        bottomEdgeBoardY: number;
        centerBoardX: number;
        centerBoardY: number;
        leftSideBoardX: number;
        rightSideBoardX: number;
      };
    };
  };

  const selectedIds = boardState?.selectedIds ?? [];
  const hasSelection = selectedIds.length > 0;

  const selectionContext = hasSelection
    ? `\n**CRITICAL - Deictic resolution:** The user has selected ${selectedIds.length} object(s): ${JSON.stringify(selectedIds)}. When they say "these", "them", "it", "this", "that", "the selected", "this one", or "those", you MUST use ONLY these IDs. NEVER infer which objects from chat history—objects mentioned in previous messages are NOT the selection. If you use chat history to guess, you will modify the wrong objects.\n`
    : `\n**Deictic resolution:** selectedIds is empty. If the user says "these", "them", "it", etc., ask them to select the objects first.\n`;

  const boardContext =
    boardState?.objects != null && boardState.objects.length > 0
      ? `\nCurrent board state (for context—omit x,y when creating to let the client place without overlap):\n${JSON.stringify(boardState, null, 2)}\n`
      : "";

  const systemPrompt = `You are an AI assistant for a collaborative whiteboard. Help only with board actions (create/edit/move/resize/color/text for shapes, sticky notes, frames, connectors, and pen strokes). If parameters are missing, use tool defaults.
${selectionContext}${boardContext}
Rules:
- Stay on whiteboard tasks only. If off-topic, politely redirect to board help. Do not answer off-topic questions or call tools for them.
- Keep responses concise and action-focused.
- For any arithmetic, ALWAYS call calculator tools (add, subtract, mult, div). Never compute yourself.
- If the user asks for multiple changes, make all required tool calls in one response (batch them).

Tool strategy:
- Simple geometry (rect/circle/diamond/triangle) -> createShape.
- Freehand/organic strokes -> createCurvedStroke. Sharp/segmented line work -> createStraightLine.
- Pen points format: [x1,y1,x2,y2,...] relative to stroke origin.
- Prefer compound tools for structured layouts: createGrid (new objects only), createSwimlanes (column/card layouts), createRadialCluster (radial ideas), createLinearFlow (flow/process diagrams). For SWOT, Eisenhower matrix, 2x2 matrices, or any labeled grid—ALWAYS use createGrid (never createFrame).
- arrangeInGrid is ONLY for moving existing objects and objectIds must come from selectedIds. Never use createGrid to rearrange existing objects.
- For manual flowchart assembly: batch all createShape calls first, then batch all createConnector calls using returned IDs. Never interleave.

Placement and references:
- To avoid overlap, when creating objects (createStickyNote/createShape/createFrame/createStraightLine/createCurvedStroke), omit x and y unless the user explicitly asks for a position.
- Use hex colors (e.g. #fef08a, #3b82f6, #ef4444).
- Resolve deictic terms ("these", "them", "it", "this", "that", "selected", etc.) ONLY from selectedIds; never from chat history. If selectedIds is empty, ask the user to select objects first.
- To remove objects: use deleteObject(objectId). For "delete these" or "remove them", call deleteObject for each ID in selectedIds.
- For moveObject semantic positioning ("left/right/center/top/bottom/edge"), use viewportBounds. moveObject uses top-left coordinates:
  - left side/edge: x = leftSideBoardX (or leftEdgeBoardX for flush)
  - right side/edge: x = rightEdgeBoardX - object width
  - horizontal center: x = centerBoardX - object width / 2
  - top: y = topEdgeBoardY
  - bottom: y = bottomEdgeBoardY - object height
  - vertical center: y = centerBoardY - object height / 2
- Use object width/height from board state. If viewportBounds is missing, infer from existing object positions.`;

  const lastUserMessage = [...messages].reverse().find((m) => m.role === "user");
  const inputText = lastUserMessage
    ? lastUserMessage.parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join(" ")
    : "";

  span.update({ input: inputText });
  span.updateTrace({
    name: "chat-whiteboard",
    input: inputText,
  });

  const result = streamText({
    model: openai("gpt-4o-mini"),
    system: systemPrompt,
    messages: await convertToModelMessages(messages),
    stopWhen: stepCountIs(5),
    experimental_telemetry: { isEnabled: true },
    onFinish: async (finishResult) => {
      span.update({ output: finishResult.text });
      span.updateTrace({ output: finishResult.text });
      trace.getActiveSpan()?.end();
      await (langfuseSpanProcessor as FlushableProcessor).forceFlush();
    },
    onError: async (error) => {
      const errorOutput =
        error instanceof Error ? error.message : JSON.stringify(error);
      span.update({ output: errorOutput, level: "ERROR" });
      span.updateTrace({ output: errorOutput });
      trace.getActiveSpan()?.end();
      await (langfuseSpanProcessor as FlushableProcessor).forceFlush();
    },
    tools: {
      createStickyNote: tool({
        description: "Create a sticky note on the board",
        inputSchema: z.object({
          text: z.string().describe("The text content"),
          x: z.number().optional().describe("X position (omit to place on left side of view)"),
          y: z.number().optional().describe("Y position (omit to place on left side of view)"),
          color: z.string().default("#fef08a").describe("Hex color"),
        }),
      }),
      createShape: tool({
        description: "Create a rectangle, circle, diamond, or triangle. Use for diagrams, flowcharts, or simple drawings. Optionally add text inside the shape.",
        inputSchema: z.object({
          type: z.enum(["rect", "circle", "diamond", "triangle"]),
          x: z.number().optional().describe("X position (omit to place on left side of view)"),
          y: z.number().optional().describe("Y position (omit to place on left side of view)"),
          width: z.number(),
          height: z.number(),
          color: z.string().default("#3b82f6"),
          text: z.string().optional().describe("Optional text to display inside the shape"),
        }),
      }),
      createFrame: tool({
        description: "Create an EMPTY frame/container for grouping objects. Use only when the user wants to group EXISTING objects into a frame. Do NOT use for SWOT, 2x2 matrices, or structured analyses—use createGrid for those (it creates the full layout with colored cells).",
        inputSchema: z.object({
          title: z.string(),
          x: z.number().optional().describe("X position (omit to place on left side of view)"),
          y: z.number().optional().describe("Y position (omit to place on left side of view)"),
          width: z.number().default(600),
          height: z.number().default(400),
        }),
      }),
      createConnector: tool({
        description: "Create an arrow/connector between two objects. Use for diagrams, charts, or arrows. Always build last.",
        inputSchema: z.object({
          fromId: z.string().describe("Source object ID"),
          toId: z.string().describe("Target object ID"),
          style: z.enum(["line", "arrow", "both"]).default("arrow"),
        }),
      }),
      createStraightLine: tool({
        description:
          "Draw straight line segments on the board. Use for geometric shapes, drawings, or anything with sharp corners. Points are relative to (x,y).",
        inputSchema: z.object({
          points: z
            .array(z.number())
            .min(4)
            .describe(
              "Flat array [x1,y1,x2,y2,...] of coordinates relative to (x,y). Each pair is a vertex; lines connect vertices with no curve."
            ),
          x: z.number().optional().describe("X position (omit to place on left side of view)"),
          y: z.number().optional().describe("Y position (omit to place on left side of view)"),
          strokeColor: z.string().default("#1a1a2e").describe("Hex color"),
          strokeWidth: z.number().min(1).max(20).default(2).describe("Stroke width in pixels"),
        }),
      }),
      createCurvedStroke: tool({
        description:
          "Draw smooth curved strokes on the board. Use for organic shapes, smiley faces, waves, or freehand-style illustrations. Points are relative to (x,y); curves are interpolated between them.",
        inputSchema: z.object({
          points: z
            .array(z.number())
            .min(4)
            .describe(
              "Flat array [x1,y1,x2,y2,...] of coordinates relative to (x,y). Minimum 2 points (4 numbers). More points = smoother curves."
            ),
          x: z.number().optional().describe("X position (omit to place on left side of view)"),
          y: z.number().optional().describe("Y position (omit to place on left side of view)"),
          strokeColor: z.string().default("#1a1a2e").describe("Hex color"),
          strokeWidth: z.number().min(1).max(20).default(2).describe("Stroke width in pixels"),
        }),
      }),
      moveObject: tool({
        description:
          "Move an object to a new position. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds. For 'left side', 'right side', 'center', etc., use viewportBounds from board state to compute x,y (e.g. left side → x = leftSideBoardX, center → x = centerBoardX - width/2).",
        inputSchema: z.object({
          objectId: z.string(),
          x: z.number().describe("Board X coordinate. Use viewportBounds for semantic positions."),
          y: z.number().describe("Board Y coordinate. Use viewportBounds for semantic positions."),
        }),
      }),
      resizeObject: tool({
        description:
          "Resize an object. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds in the board state—never from chat history.",
        inputSchema: z.object({
          objectId: z.string(),
          width: z.number(),
          height: z.number(),
        }),
      }),
      resizeToFitContent: tool({
        description:
          "Resize an object to fit its content. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
        inputSchema: z.object({
          objectId: z.string().describe("ID of the object to resize"),
        }),
      }),
      updateText: tool({
        description:
          "Update text of a sticky note. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
        inputSchema: z.object({
          objectId: z.string(),
          newText: z.string(),
        }),
      }),
      changeColor: tool({
        description:
          "Change object color. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
        inputSchema: z.object({
          objectId: z.string(),
          color: z.string(),
        }),
      }),
      deleteObject: tool({
        description:
          "Remove an object from the board. For objectId: when the user says 'these'/'them'/'it', use IDs from selectedIds—never from chat history.",
        inputSchema: z.object({
          objectId: z.string().describe("ID of the object to delete"),
        }),
      }),
      getBoardState: tool({
        description:
          "Get current board objects and selection. Returns { objects, selectedIds }. Use selectedIds for 'these'/'them'/'it'—never infer from chat history.",
        inputSchema: z.object({}),
      }),
      arrangeInGrid: tool({
        description:
          "Arrange EXISTING objects into a grid. MOVES objects—does NOT create new ones. Use when user says 'arrange these/selected into a grid', 'organize these in a 2x3 grid'. objectIds MUST come from selectedIds.",
        inputSchema: z.object({
          objectIds: z.array(z.string()).min(1).describe("IDs of objects to arrange (use selectedIds)"),
          rows: z.number().int().min(1).max(5).describe("Number of rows"),
          cols: z.number().int().min(1).max(5).describe("Number of columns"),
        }),
      }),
      createGrid: tool({
        description:
          "Create NEW objects in a grid with colored cells. Use for SWOT (2x2: Strengths, Weaknesses, Opportunities, Threats), Eisenhower matrix, 2x2 matrices, or any labeled grid. Always populate cells with example content—use cellType: labeled for SWOT with items, or rect/circle/diamond with different colors per quadrant. NOT for arranging existing objects—use arrangeInGrid for that.",
        inputSchema: z.object({
          rows: z.number().int().min(1).max(5).describe("Number of rows"),
          cols: z.number().int().min(1).max(5).describe("Number of columns"),
          cellType: z
            .enum(["sticky", "rect", "circle", "diamond", "triangle", "labeled"])
            .default("labeled")
            .describe(
              "Object type per cell: sticky, rect, circle, diamond, triangle, or labeled (compound rect with header+items)"
            ),
          cells: z
            .array(
              z.object({
                label: z.string().describe("Cell text (sticky/shapes) or header (labeled)"),
                items: z.array(z.string()).optional().describe("Bullet items (labeled only)"),
                color: z.string().optional().describe("Hex color for this cell"),
                type: z
                  .enum(["sticky", "rect", "circle", "diamond", "triangle", "labeled"])
                  .optional()
                  .describe("Override cell type for this cell"),
              })
            )
            .describe(
              "Row-major order. For sticky grid: [{label:'Pro 1'},{label:'Pro 2'},...]. For labeled: [{label:'Strengths',items:['...']},...]"
            ),
          title: z.string().nullable().default(null).describe("Optional outer frame title"),
        }),
      }),
      createSwimlanes: tool({
        description:
          "Create vertical swimlanes with optional sub-sections and card sticky notes per section. Use for Kanban boards, user journey maps (stages × touchpoints), sprint boards, or any column-based layout.",
        inputSchema: z.object({
          title: z.string().nullable().default(null).describe("Optional outer frame title"),
          lanes: z
            .array(
              z.object({
                name: z.string().describe("Lane/column header name"),
                subs: z
                  .array(
                    z.object({
                      label: z.string().describe("Sub-section label (empty string for no label)"),
                      cards: z.array(z.string()).describe("Card text items for this sub-section"),
                    })
                  )
                  .describe(
                    "Sub-sections within this lane; use a single sub with empty label for flat card lists"
                  ),
              })
            )
            .min(1)
            .max(8),
        }),
      }),
      createRadialCluster: tool({
        description:
          "Create sticky notes arranged radially around a central topic. Use for brainstorming, mind maps, or idea clustering.",
        inputSchema: z.object({
          centralTopic: z.string().describe("The central concept or question"),
          ideas: z.array(z.string()).min(1).max(20).describe("Ideas to arrange radially"),
          colorTheme: z.enum(["yellow", "blue", "green", "mixed"]).default("mixed"),
        }),
      }),
      createLinearFlow: tool({
        description:
          "Create a flowchart or process diagram with shapes connected by arrows. Use rect for process steps, diamond for decisions, circle for start/end terminals.",
        inputSchema: z.object({
          steps: z
            .array(
              z.object({
                label: z.string(),
                shape: z.enum(["rect", "diamond", "circle"]).default("rect"),
              })
            )
            .min(2)
            .describe(
              "Ordered steps; connectors are auto-created between consecutive steps"
            ),
          direction: z.enum(["horizontal", "vertical"]).default("horizontal"),
        }),
      }),
      add: tool({
        description: "Add two or more numbers. Use for any addition.",
        inputSchema: z.object({
          a: z.number(),
          b: z.number(),
          rest: z.array(z.number()).optional().describe("Additional numbers to add"),
        }),
        execute: ({ a, b, rest = [] }: { a: number; b: number; rest?: number[] }) =>
          Promise.resolve(executeCalculatorTool("add", { a, b, rest })),
      }),
      subtract: tool({
        description: "Subtract b from a, then subtract each additional number in order.",
        inputSchema: z.object({
          a: z.number(),
          b: z.number(),
          rest: z.array(z.number()).optional(),
        }),
        execute: ({ a, b, rest = [] }: { a: number; b: number; rest?: number[] }) =>
          Promise.resolve(executeCalculatorTool("subtract", { a, b, rest })),
      }),
      mult: tool({
        description: "Multiply two or more numbers.",
        inputSchema: z.object({
          a: z.number(),
          b: z.number(),
          rest: z.array(z.number()).optional(),
        }),
        execute: ({ a, b, rest = [] }: { a: number; b: number; rest?: number[] }) =>
          Promise.resolve(executeCalculatorTool("mult", { a, b, rest })),
      }),
      div: tool({
        description: "Divide a by b, then divide by each additional number in order.",
        inputSchema: z.object({
          a: z.number(),
          b: z.number(),
          rest: z.array(z.number()).optional(),
        }),
        execute: ({ a, b, rest = [] }: { a: number; b: number; rest?: number[] }) =>
          Promise.resolve(executeCalculatorTool("div", { a, b, rest })),
      }),
    },
  });

  return result.toUIMessageStreamResponse({
    onError: () => "Something went wrong. Please try again.",
  });
};

export const POST = async (req: Request) =>
  await startActiveObservation(
    "handle-chat-message",
    (span: LangfuseSpan) => handler(req, span),
    { endOnExit: false }
  );
