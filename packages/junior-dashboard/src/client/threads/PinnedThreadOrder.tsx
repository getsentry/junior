import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  MouseSensor,
  useDndContext,
  useSensor,
  useSensors,
  type Announcements,
  type DraggableSyntheticListeners,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable } from "@dnd-kit/sortable";
import { Pin } from "lucide-react";

import { threadDisplayTitle } from "../format";
import type { Thread } from "../types";
import type { ReorderPins } from "./useReorderPinnedThreads";

export type PinnedRowDrag = {
  dragging: boolean;
  listeners: DraggableSyntheticListeners;
  move: PinnedRowMove;
  onKeyDown(event: KeyboardEvent): void;
  setNodeRef(element: HTMLElement | null): void;
};

export type PinnedRowMove = {
  down: (() => void) | undefined;
  up: (() => void) | undefined;
};

type PinnedOrder = {
  count: number;
  disabled: boolean;
  ids: readonly string[];
  move(threadId: string, toIndex: number): void;
};

const PinnedOrderContext = createContext<PinnedOrder | null>(null);

export function PinnedThreadOrder(props: {
  children: ReactNode;
  conversations: Thread[];
  onError(conversation: Thread): void;
  reorder?: ReorderPins | undefined;
}) {
  const { conversations, onError, reorder } = props;
  const ids = useMemo(
    () => conversations.map((conversation) => conversation.id),
    [conversations],
  );
  const move = useCallback(
    (threadId: string, toIndex: number) => {
      const fromIndex = ids.indexOf(threadId);
      if (fromIndex < 0 || toIndex < 0 || toIndex >= ids.length) return;
      if (fromIndex === toIndex) return;
      reorder?.({
        threadIds: arrayMove(ids, fromIndex, toIndex),
        onError: () => onError(conversations[fromIndex]!),
      });
    },
    [conversations, ids, onError, reorder],
  );
  const disabled = !reorder || ids.length < 2;
  const order = useMemo(
    () => ({ count: ids.length, disabled, ids, move }),
    [disabled, ids, move],
  );
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
  );
  const announcements = useMemo(
    () => pinAnnouncements(conversations),
    [conversations],
  );
  return (
    <DndContext
      accessibility={{ announcements, container: document.body }}
      collisionDetection={closestCenter}
      onDragEnd={(event) => {
        if (!event.over) return;
        move(String(event.active.id), ids.indexOf(String(event.over.id)));
      }}
      sensors={sensors}
    >
      <SortableContext items={ids}>
        <PinnedOrderContext.Provider value={order}>
          {props.children}
        </PinnedOrderContext.Provider>
      </SortableContext>
      {createPortal(
        <>
          <DragOverlay dropAnimation={null}>
            <PinnedDragPreview conversations={conversations} />
          </DragOverlay>
          <PinDropLine ids={ids} />
        </>,
        document.body,
      )}
    </DndContext>
  );
}

export function usePinnedRowDrag(threadId: string): PinnedRowDrag | undefined {
  const order = useContext(PinnedOrderContext);
  const disabled = !order || order.disabled || !order.ids.includes(threadId);
  const sortable = useSortable({ disabled, id: threadId });
  const { index } = sortable;
  if (disabled) return undefined;
  const move: PinnedRowMove = {
    down:
      index < order.count - 1
        ? () => order.move(threadId, index + 1)
        : undefined,
    up: index > 0 ? () => order.move(threadId, index - 1) : undefined,
  };
  return {
    dragging: sortable.isDragging,
    listeners: sortable.listeners,
    move,
    onKeyDown: (event) => {
      if (!event.altKey) return;
      const run =
        event.key === "ArrowUp"
          ? move.up
          : event.key === "ArrowDown"
            ? move.down
            : undefined;
      if (!run) return;
      event.preventDefault();
      run();
    },
    setNodeRef: sortable.setNodeRef,
  };
}

function PinDropLine(props: { ids: string[] }) {
  const { active, over } = useDndContext();
  if (!active || !over || over.id === active.id) return null;
  const after =
    props.ids.indexOf(String(active.id)) < props.ids.indexOf(String(over.id));
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none fixed h-0.5 -translate-y-1/2 rounded-full bg-dashboard-accent"
      style={{
        left: over.rect.left + 8,
        top: after ? over.rect.top + over.rect.height : over.rect.top,
        width: over.rect.width - 16,
        zIndex: 1000,
      }}
    />
  );
}

function PinnedDragPreview(props: { conversations: Thread[] }) {
  const { active } = useDndContext();
  const conversation = props.conversations.find(
    (item) => item.id === active?.id,
  );
  if (!conversation) return null;
  return (
    <div className="flex min-w-0 max-w-sm cursor-grabbing items-center gap-2 rounded-lg border border-dashboard-border-strong bg-dashboard-surface-raised px-3 py-1.5 font-sans text-sm leading-snug text-dashboard-text shadow-lg">
      <Pin
        aria-hidden="true"
        className="size-3 shrink-0 text-dashboard-text-muted"
        fill="currentColor"
      />
      <span className="min-w-0 truncate">
        {threadDisplayTitle(conversation)}
      </span>
    </div>
  );
}

function pinAnnouncements(conversations: Thread[]): Announcements {
  const title = (id: string | number) => {
    const conversation = conversations.find((item) => item.id === id);
    return conversation ? threadDisplayTitle(conversation) : "pin";
  };
  return {
    onDragCancel: ({ active }) => `Stopped moving ${title(active.id)}.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Moved ${title(active.id)} to the place of ${title(over.id)}.`
        : `Stopped moving ${title(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${title(active.id)} is over ${title(over.id)}.` : undefined,
    onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
  };
}
