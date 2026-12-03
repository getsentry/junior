import * as z from "zod";

export const ticketStateSchema = z.enum(["closed", "open"]);
export type TicketState = z.output<typeof ticketStateSchema>;

export const ticketInputSchema = z
  .object({
    closedAt: z.date().optional(),
    openedAt: z.date(),
    /** The provider's id of the Ticket, as the subject of its Annotations. */
    providerId: z.string().min(1),
    state: ticketStateSchema,
    title: z.string().min(1).optional(),
    updatedAt: z.date(),
  })
  .strict();

export type TicketInput = z.input<typeof ticketInputSchema>;

/** A plugin's Tickets, such as GitHub issues, in Junior's records. */
export interface PluginTickets {
  /**
   * Record the latest state of a Ticket, such as from a webhook, for the
   * cards of its Annotations. Junior adds a Ticket only when an Annotation
   * names it, and updates one that it has. An older update changes nothing.
   */
  recordAnnotated(input: TicketInput): Promise<void>;
  /** Forget a Ticket that its provider deleted. */
  remove(providerId: string): Promise<void>;
}
