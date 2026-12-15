import { readFileSync } from "node:fs";

export const TICKET_NUMBER = "4729";

export function ticketScreenshotPng(): Buffer {
  return readFileSync(new URL("./images/ticket-4729.png", import.meta.url));
}

export function editedTicketScreenshotPng(): Buffer {
  return readFileSync(new URL("./images/ticket-1234.png", import.meta.url));
}

export function redPandaPng(): Buffer {
  return readFileSync(new URL("./images/red-panda.png", import.meta.url));
}
