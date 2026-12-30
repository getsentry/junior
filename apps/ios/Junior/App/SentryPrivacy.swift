import Sentry

// The share and widget extensions compile this file too (`project.yml`).

extension SentryDataCollection.Options {
  /// Collects no user IDs, IP addresses, cookies, headers, bodies, or query
  /// parameters.
  static var off: Self {
    Self(
      userInfo: false,
      cookies: .off,
      httpHeaders: .init(request: .off, response: .off),
      httpBodies: [],
      urlQueryParams: .off)
  }
}
