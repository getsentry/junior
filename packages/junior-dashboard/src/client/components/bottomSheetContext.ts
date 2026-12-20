import { createContext, useContext } from "react";

const InBottomSheet = createContext(false);

export const BottomSheetBodyProvider = InBottomSheet.Provider;

export function useInBottomSheet(): boolean {
  return useContext(InBottomSheet);
}

export type ParentSheet = {
  closeAll(): void;
};

const ParentSheetContext = createContext<ParentSheet | undefined>(undefined);

export const ParentSheetProvider = ParentSheetContext.Provider;

export function useParentSheet(): ParentSheet | undefined {
  return useContext(ParentSheetContext);
}
