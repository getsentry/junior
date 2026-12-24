export class InboxItemActionError extends Error {
  readonly code: "conflict" | "forbidden" | "invalid" | "not_found";

  constructor(code: InboxItemActionError["code"], message: string) {
    super(message);
    this.name = "InboxItemActionError";
    this.code = code;
  }
}

export const INBOX_ITEM_ERROR_STATUS = {
  conflict: 409,
  forbidden: 403,
  invalid: 400,
  not_found: 404,
} as const;
