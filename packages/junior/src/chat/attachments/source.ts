export interface AttachmentSource {
  id: string;
  provider: string;
}

export interface AttachmentSourceFile {
  bytes: number;
  open: () => Promise<ReadableStream<Uint8Array>>;
}

export type ReadAttachmentSource = (
  source: AttachmentSource,
) => Promise<AttachmentSourceFile>;

export class AttachmentSourceUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AttachmentSourceUnavailableError";
  }
}
