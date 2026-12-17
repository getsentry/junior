interface NoticeSource {
  on(
    event: "notice",
    listener: (notice: { message?: string; severity?: string }) => void,
  ): unknown;
}

export function forwardInfoMessages(
  pool: {
    on(event: "connect", listener: (client: NoticeSource) => void): unknown;
  },
  onInfo: (message: string) => void,
): void {
  pool.on("connect", (client) => {
    client.on("notice", (notice) => {
      if (notice.severity === "INFO" && notice.message) {
        onInfo(notice.message);
      }
    });
  });
}
