import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lte } from "drizzle-orm";
import {
  ticketInputSchema,
  type TicketInput,
  type TicketState,
} from "@sentry/junior-plugin-api";
import { isAnnotated } from "@/chat/plugins/annotations";
import type { JuniorDatabase } from "@/db/db";
import { juniorTickets } from "@/db/schema";

/**
 * Record that the provider deleted one Ticket. It marks a stored Ticket, or
 * adds a marked one when an Annotation of `subjectKinds` names it, so a
 * late webhook cannot bring the Ticket back.
 */
export async function recordDeletedTicket(
  db: JuniorDatabase,
  provider: string,
  subjectKinds: readonly string[],
  input: TicketInput,
): Promise<void> {
  const ticket = ticketInputSchema.parse(input);
  const tickets = juniorTickets;
  const deleted = { deletedAt: ticket.updatedAt, updatedAt: ticket.updatedAt };
  const updated = await db
    .update(tickets)
    .set(deleted)
    .where(
      and(
        eq(tickets.provider, provider),
        eq(tickets.providerId, ticket.providerId),
      ),
    )
    .returning({ id: tickets.id });
  if (updated.length > 0) return;
  if (!(await isAnnotated(db, subjectKinds, ticket.providerId))) return;
  await db
    .insert(tickets)
    .values({
      ...deleted,
      closedAt: ticket.closedAt ?? null,
      id: randomUUID(),
      openedAt: ticket.openedAt,
      provider,
      providerId: ticket.providerId,
      state: ticket.state,
      ...(ticket.title ? { title: ticket.title } : undefined),
    })
    .onConflictDoUpdate({
      target: [tickets.provider, tickets.providerId],
      set: deleted,
    });
}

/**
 * Record the latest state of one Ticket for the cards of its Annotations.
 * It updates a stored Ticket, and adds one only when an Annotation of
 * `subjectKinds` names it. An older update changes nothing.
 */
export async function recordAnnotatedTicket(
  db: JuniorDatabase,
  provider: string,
  subjectKinds: readonly string[],
  input: TicketInput,
): Promise<void> {
  const ticket = ticketInputSchema.parse(input);
  const tickets = juniorTickets;
  const state = {
    closedAt: ticket.closedAt ?? null,
    state: ticket.state,
    ...(ticket.title ? { title: ticket.title } : undefined),
    updatedAt: ticket.updatedAt,
  };
  // A deleted Ticket takes no update.
  const newer = and(
    lte(tickets.updatedAt, ticket.updatedAt),
    isNull(tickets.deletedAt),
  );
  const updated = await db
    .update(tickets)
    .set(state)
    .where(
      and(
        eq(tickets.provider, provider),
        eq(tickets.providerId, ticket.providerId),
        newer,
      ),
    )
    .returning({ id: tickets.id });
  if (updated.length > 0) return;
  if (!(await isAnnotated(db, subjectKinds, ticket.providerId))) return;
  await db
    .insert(tickets)
    .values({
      ...state,
      id: randomUUID(),
      openedAt: ticket.openedAt,
      provider,
      providerId: ticket.providerId,
    })
    .onConflictDoUpdate({
      target: [tickets.provider, tickets.providerId],
      set: state,
      where: newer,
    });
}

/** The state of one stored Ticket that a card shows. */
export interface TicketCardState {
  state: TicketState;
  title: string | null;
}

/**
 * Read the stored Tickets of the provider ids, in one query, keyed by
 * provider and provider id.
 */
export async function readTicketStates(
  db: JuniorDatabase,
  refs: ReadonlyArray<{ provider: string; providerId: string }>,
): Promise<Map<string, TicketCardState>> {
  if (refs.length === 0) return new Map();
  const tickets = juniorTickets;
  const rows = await db
    .select({
      provider: tickets.provider,
      providerId: tickets.providerId,
      state: tickets.state,
      title: tickets.title,
    })
    .from(tickets)
    .where(
      and(
        isNull(tickets.deletedAt),
        inArray(tickets.provider, [
          ...new Set(refs.map((ref) => ref.provider)),
        ]),
        inArray(tickets.providerId, [
          ...new Set(refs.map((ref) => ref.providerId)),
        ]),
      ),
    );
  return new Map(
    rows.map((row) => [
      `${row.provider}\n${row.providerId}`,
      { state: row.state, title: row.title },
    ]),
  );
}
