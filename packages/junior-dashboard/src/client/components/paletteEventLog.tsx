import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type EventLogShownValue = { setShown(shown: boolean): void; shown: boolean };

const EventLogShownContext = createContext<EventLogShownValue | null>(null);

export function EventLogShownProvider(props: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  const value = useMemo(() => ({ setShown, shown }), [shown]);
  return (
    <EventLogShownContext.Provider value={value}>
      {props.children}
    </EventLogShownContext.Provider>
  );
}

export function useReportEventLogShown(shown: boolean) {
  const setShown = useContext(EventLogShownContext)?.setShown;
  useEffect(() => {
    setShown?.(shown);
    return () => setShown?.(false);
  }, [setShown, shown]);
}

export function useEventLogShown(): boolean {
  return useContext(EventLogShownContext)?.shown ?? false;
}
