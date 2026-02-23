"use client";

import type { ReactNode } from "react";
import { useBoardObjects } from "@/hooks/useBoardObjects";
import {
  BoardObjectsContext,
  PatchObjectContext,
  PatchMultipleContext,
  AddObjectContext,
  AddObjectBatchContext,
  RemoveObjectContext,
} from "@/hooks/useBoardObjects";

export function BoardObjectsProvider({ children }: { children: ReactNode }) {
  const value = useBoardObjects();
  return (
    <BoardObjectsContext.Provider value={value}>
      <PatchObjectContext.Provider value={value.patchObject}>
        <PatchMultipleContext.Provider value={value.patchMultipleObjects}>
          <AddObjectContext.Provider value={value.addObject}>
            <AddObjectBatchContext.Provider value={value.addObjectsBatch}>
              <RemoveObjectContext.Provider value={value.removeObject}>
                {children}
              </RemoveObjectContext.Provider>
            </AddObjectBatchContext.Provider>
          </AddObjectContext.Provider>
        </PatchMultipleContext.Provider>
      </PatchObjectContext.Provider>
    </BoardObjectsContext.Provider>
  );
}
