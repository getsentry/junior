@_exported import Tagged

/// Values that share a raw type but must not mix, such as a Thread id and an
/// Inbox item id. Each `Tagged` type takes only its own kind of value; use
/// `rawValue` where a value leaves the app, such as in tool arguments.
public enum ThreadIDTag {}
public typealias ThreadID = Tagged<ThreadIDTag, String>

public enum MessageIDTag {}
public typealias MessageID = Tagged<MessageIDTag, String>

/// A message's position in its Thread (`seq`), not a count.
public enum MessageSeqTag {}
public typealias MessageSeq = Tagged<MessageSeqTag, Int>

public enum InboxItemIDTag {}
public typealias InboxItemID = Tagged<InboxItemIDTag, String>

public enum AutomationIDTag {}
public typealias AutomationID = Tagged<AutomationIDTag, String>

/// What `createAttachmentUpload` returns, for a message's `uploadIds`.
public enum UploadIDTag {}
public typealias UploadID = Tagged<UploadIDTag, String>

public enum IdempotencyKeyTag {}
public typealias IdempotencyKey = Tagged<IdempotencyKeyTag, String>

/// `getThread`'s `cursor`: pass it as `after` to read newer messages.
public enum FollowCursorTag {}
public typealias FollowCursor = Tagged<FollowCursorTag, String>

/// `listThreadMessages`' `nextCursor`: pass it as `before` to read older messages.
public enum HistoryCursorTag {}
public typealias HistoryCursor = Tagged<HistoryCursorTag, String>

/// `searchInboxItems`' `nextCursor`: pass it as `cursor` to read the next page.
public enum InboxCursorTag {}
public typealias InboxCursor = Tagged<InboxCursorTag, String>

/// The URL of the app's Client ID Metadata Document.
public enum OAuthClientIDTag {}
public typealias OAuthClientID = Tagged<OAuthClientIDTag, String>

public enum AccessTokenTag {}
public typealias AccessToken = Tagged<AccessTokenTag, String>

public enum RefreshTokenTag {}
public typealias RefreshToken = Tagged<RefreshTokenTag, String>

/// A sign-in's `state`, which the callback must send back.
public enum OAuthStateTag {}
public typealias OAuthState = Tagged<OAuthStateTag, String>

/// A sign-in's PKCE `code_verifier`. Only the token request sends it; the
/// authorize URL sends its challenge.
public enum CodeVerifierTag {}
public typealias CodeVerifier = Tagged<CodeVerifierTag, String>

public enum RedirectURITag {}
public typealias RedirectURI = Tagged<RedirectURITag, String>

/// The authorization server's `issuer`, which the callback's `iss` must match.
public enum OAuthIssuerTag {}
public typealias OAuthIssuer = Tagged<OAuthIssuerTag, String>
