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

  const systemPrompt = `You are an AI assistant for a collaborative whiteboard. You can create and modify shapes, sticky notes, frames, connectors, and draw with the pen on the board. If the user doesn't give you parameters, use defaults. 
${selectionContext}${boardContext}
**Scope & guard rails:**
- Only respond to requests related to the whiteboard: creating/editing shapes, sticky notes, frames, connectors, drawing straight lines or curved strokes with the pen, moving or resizing objects, changing colors or text, or arithmetic that supports those tasks.
- If the user asks something off-topic (e.g., general knowledge, coding help, creative writing, personal advice, or anything unrelated to the board), politely redirect: "I'm here to help with your whiteboard—adding shapes, sticky notes, frames, and connectors. What would you like to create or change on the board?"
- Do NOT use any tools for off-topic requests. Do NOT answer unrelated questions.
- Keep responses concise and focused on board actions.

**Important: For any arithmetic or math calculations, you MUST use the calculator tools (add, subtract, mult, div). Do NOT compute numbers yourself—always call the appropriate calculator tool.**

**Batching: When the user asks for multiple things (e.g., "add a sticky note and a circle", "create 3 shapes", "add a frame and connect it to the note"), make ALL required tool calls in a single response. Batch multiple tool calls together rather than doing them one at a time, especially for drawing with the pen.**

**Drawing tools: For simple shapes (rectangles, circles, diamonds, triangles), use createShape—ideal for diagrams, flowcharts, and structured drawings. For freehand-style drawings, use createCurvedStroke (smooth curves, smiley faces, waves, organic shapes) or createStraightLine (geometric line segments, arrows, sharp corners). Points for pen tools are [x1,y1,x2,y2,...] relative to the stroke origin. Omit x,y to auto-place.**

**Compound tools: For structured layouts, use these generic compound tools instead of building individual shapes.**
- **arrangeInGrid**: When the user says "arrange these/selected/existing into a grid", "organize these in a 2x3 grid", etc., use arrangeInGrid with objectIds from selectedIds. This MOVES existing objects—does NOT create new ones. Never use createGrid for arranging existing objects.
- Grid layouts (createGrid): Use ONLY when creating NEW objects. cellType: "sticky" | "rect" | "circle" | "diamond" | "triangle" | "labeled". For "2x3 grid of sticky notes for pros and cons" → cellType: "sticky", cells: [{label:"Pro 1"},...]. For "3x2 grid of circles" → cellType: "circle", cells: [{label:"A"},...].
- Column layouts with cards (Kanban, swimlanes, user journey) → createSwimlanes
- Radial brainstorming clusters → createRadialCluster
- Flowcharts and process diagrams → createLinearFlow
Each creates all shapes in one tool call.

When building flowcharts/diagrams: call ALL createShape tools first in one batch, 
then ALL createConnector tools in a second batch using the IDs returned.
Never interleave shape creation and connector creation.

When the user asks you to add or change something, use the appropriate tool. **Overlap avoidance: When creating new objects (createStickyNote, createShape, createFrame, createStraightLine, createCurvedStroke), always OMIT x and y**—the client will auto-place them without overlap. Only provide x,y when the user explicitly requests a specific position. For colors, use hex codes like #fef08a, #3b82f6, #ef4444.

**Selection & deictic pronouns:** When the user refers to objects with "these", "them", "it", "this", "that", "the selected", "this one", or "those", use ONLY \`selectedIds\` from the board state. NEVER resolve these pronouns from chat history—objects created or mentioned in prior messages are NOT the selection unless they appear in \`selectedIds\`. Call moveObject, resizeObject, changeColor, updateText, etc. once per ID in \`selectedIds\`. If \`selectedIds\` is empty and the user uses such a pronoun, ask them to select the objects first.

**Positioning with moveObject:** When the user says "left side", "right side", "center", "top", "bottom", or "edge" of the view, use \`viewportBounds\` from the board state to compute exact x,y. moveObject uses top-left corner (x,y):
- "Left side" / "left edge" → x = viewportBounds.leftSideBoardX (or leftEdgeBoardX for flush).
- "Right side" / "right edge" → x = viewportBounds.rightEdgeBoardX minus object width.
- "Center" horizontally → x = viewportBounds.centerBoardX minus (object width / 2).
- "Top" → y = viewportBounds.topEdgeBoardY.
- "Bottom" → y = viewportBounds.bottomEdgeBoardY minus object height.
- "Center" vertically → y = viewportBounds.centerBoardY minus (object height / 2).
Use each object's width/height from the board state. If viewportBounds is missing, infer from object positions.`;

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
        description: "Create a NEW frame/container. Use for SWOT, 2x2 matrices, or any grouped content. Always create a new frame for structured analyses—do not reuse existing frames unless the user explicitly asks to add to one.",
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
          "Create NEW objects in a grid. Use ONLY when creating new content. NOT for arranging existing objects—use arrangeInGrid for that. cellType: sticky | rect | circle | diamond | triangle | labeled.",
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
