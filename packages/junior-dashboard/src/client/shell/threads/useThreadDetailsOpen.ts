import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import {
  THREAD_REVIEW_OPEN,
  THREAD_REVIEW_PARAM,
} from "../../threads/threadRoutes";
import {
  saveDetailsOpen,
  useDetailsStartOpen,
} from "../../threads/threadSidebarLayout";

export function useThreadDetailsOpen(eventOpen: boolean) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [detailsChoice, setDetailsChoice] = useState<boolean | undefined>(() =>
    eventOpen ? false : undefined,
  );
  const reviewOpen =
    searchParams.get(THREAD_REVIEW_PARAM) === THREAD_REVIEW_OPEN;
  useEffect(() => {
    if (reviewOpen) setDetailsChoice(true);
  }, [reviewOpen]);
  const detailsDefault = useDetailsStartOpen();
  const detailsOpen = detailsChoice ?? (reviewOpen || detailsDefault);
  const openDetails = useCallback(() => {
    setDetailsChoice(true);
    saveDetailsOpen(true);
  }, []);
  const closeDetails = useCallback(() => {
    setDetailsChoice(false);
    saveDetailsOpen(false);
    setSearchParams(
      (current) => {
        if (!current.has(THREAD_REVIEW_PARAM)) return current;
        const next = new URLSearchParams(current);
        next.delete(THREAD_REVIEW_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);
  return {
    closeDetails,
    closedByReader: detailsChoice === false,
    detailsOpen,
    openDetails,
    reviewOpen,
  };
}
