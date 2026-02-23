# Fix: Flowchart Rectangles Vanish on Refresh (Connectors Stay)

## Problem Summary

When the AI agent generates a flowchart with rectangles and connectors, the flowchart displays correctly initially. After a page refresh, **rectangles vanish** while **connectors remain**.

## Root Cause Analysis

### 1. Database Schema: Missing Shape Types (Primary Cause)

The `board_objects` table has a CHECK constraint that limits allowed `type` values:

**Current schema** (`003_add_pen_type.sql`):
```sql
CHECK (type IN ('sticky', 'rect', 'circle', 'line', 'frame', 'text', 'pen'));
```

**Missing types:** `diamond`, `triangle`

**Impact:** When `createLinearFlow` creates flowcharts with decision nodes (diamonds) or when the agent uses `createShape` with diamonds/triangles, the INSERT fails for those rows. Two scenarios:

- **createLinearFlow:** If the flowchart has any diamond (or triangle) shapes, the entire batch upsert fails. Nothing persists → on refresh, nothing shows. But the user reports connectors stay, so this suggests the agent may use a different path.

- **createShape + createConnector (individual calls):** The agent may call `createShape` for rects and `createConnector` for arrows. Each uses `addObject` → `setBoardObject`. These are separate, non-awaited requests. If one fails (e.g., due to diamond in a mixed flow), we get partial persistence.

### 2. Race Condition: Non‑Atomic Persistence

When the agent uses **createShape + createConnector** instead of **createLinearFlow**:

1. `addObject(rect1)` → `setBoardObject` (fire-and-forget)
2. `addObject(rect2)` → `setBoardObject` (fire-and-forget)
3. `addObject(conn1)` → `setBoardObject` (fire-and-forget)
4. `addObject(conn2)` → `setBoardObject` (fire-and-forget)

Each `setBoardObject` is called without `await`. If the first few rect writes fail (timeout, validation, schema) while connector writes succeed, we get **connectors persisted, shapes not**.

### 3. Why Connectors Render Without Rectangles

Connectors store `x`, `y`, and `points` (e.g. `[0, 0, dx, dy]`). They can render using these alone. `lineStartConnection` and `lineEndConnection` are used for live updates when the connected shapes move; if those shapes are missing, the line falls back to stored points. So connectors stay visible even when their source/target shapes are missing.

## Fix Plan

### Phase 1: Schema Fix (Required)

**Add `diamond` and `triangle` to the allowed types.**

1. Create migration `004_add_diamond_triangle_types.sql`:

```sql
-- Add diamond and triangle to board_objects type constraint for flowcharts
ALTER TABLE board_objects DROP CONSTRAINT IF EXISTS board_objects_type_check;
ALTER TABLE board_objects ADD CONSTRAINT board_objects_type_check
  CHECK (type IN ('sticky', 'rect', 'circle', 'line', 'frame', 'text', 'pen', 'diamond', 'triangle'));
```

2. Run the migration.

### Phase 2: Prefer Atomic Persistence for Flowcharts

**Ensure flowcharts use createLinearFlow (batch) instead of createShape + createConnector.**

1. Strengthen the system prompt in `app/api/chat/route.ts` to prefer `createLinearFlow` for flowcharts:

   - Add explicit instruction: "For flowcharts and process diagrams, ALWAYS use createLinearFlow. Do NOT use createShape + createConnector for flowcharts."
   - Optionally add a negative example: "Do NOT create flowcharts by calling createShape multiple times and then createConnector."

2. Add `createLinearFlow` to the suggested prompts in `ChatPanel.tsx` so users are more likely to trigger the flowchart path.

### Phase 3: Persistence Reliability

**Improve persistence so individual writes are more reliable.**

1. **Await persistence in addObject** (optional, for debugging):

   - In `useBoardMutations.ts`, consider `await setBoardObject(...)` in `addObject` to avoid overlapping concurrent writes. This may block UI briefly; consider a small debounce or queue if needed.

2. **Batch individual writes when possible**:

   - When multiple `addObject` calls happen in quick succession (e.g., within one AI response), coalesce them into a single `updateMultipleBoardObjects` call. This reduces the chance of partial writes.

3. **Error handling and retry**:

   - Add error handling in `setBoardObject` and `updateMultipleBoardObjects` to surface failures.
   - Optionally retry failed writes once.

### Phase 4: Validation and Fallback

**Validate objects before persistence.**

1. In `objectToRow` or before calling `updateMultipleBoardObjects`, ensure:
   - Rect/diamond/triangle shapes have `width` and `height` defined and positive.
   - Line objects have `points` defined.

2. **Orphaned connectors** (optional): When loading from DB, if a connector references `lineStartConnection.objectId` or `lineEndConnection.objectId` that does not exist, consider:
   - Keeping the connector as-is (current behavior) – it still renders with stored points.
   - Or removing it to avoid orphaned lines – more aggressive.

## Implementation Order

1. **Phase 1** – Schema migration (highest impact, low risk).
2. **Phase 2** – Prompt updates (no code changes).
3. **Phase 3** – Persistence improvements (optional, for robustness).
4. **Phase 4** – Validation (optional).

## Verification

1. Create a flowchart via the AI agent (e.g. "Build a simple flowchart").
2. Confirm the flowchart displays with rectangles and connectors.
3. Refresh the page.
4. Confirm rectangles and connectors both persist.
5. Repeat with flowcharts that include diamond (decision) nodes.
