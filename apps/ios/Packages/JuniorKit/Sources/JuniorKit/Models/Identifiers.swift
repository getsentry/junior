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

/// A question field's id: its key in the `values` of an answer.
public enum QuestionFieldIDTag {}
public typealias QuestionFieldID = Tagged<QuestionFieldIDTag, String>

public enum PushDeviceIDTag {}
public typealias PushDeviceID = Tagged<PushDeviceIDTag, String>

public enum SpaceIDTag {}
public typealias SpaceID = Tagged<SpaceIDTag, String>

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

/// A MIME type, such as `image/jpeg`.
public enum ContentTypeTag {}
public typealias ContentType = Tagged<ContentTypeTag, String>

/// An Inbox item subject's provider id, such as GitHub's numeric pull request
/// id. Do not show it.
public enum InboxSubjectIDTag {}
public typealias InboxSubjectID = Tagged<InboxSubjectIDTag, String>

/// The name that an Automation shows for the person who created it.
public enum CreatorLabelTag {}
public typealias CreatorLabel = Tagged<CreatorLabelTag, String>

public enum CreatedAtTag {}
public typealias CreatedAt = Tagged<CreatedAtTag, Timestamp>

public enum UpdatedAtTag {}
public typealias UpdatedAt = Tagged<UpdatedAtTag, Timestamp>

public enum NextRunAtTag {}
public typealias NextRunAt = Tagged<NextRunAtTag, Timestamp>

public enum LastRunAtTag {}
public typealias LastRunAt = Tagged<LastRunAtTag, Timestamp>

public enum StartedAtTag {}
public typealias StartedAt = Tagged<StartedAtTag, Timestamp>

/// A Thread's newest activity. Archive takes this exact value.
public enum LastSeenAtTag {}
public typealias LastSeenAt = Tagged<LastSeenAtTag, Timestamp>

public enum ArchivedAtTag {}
public typealias ArchivedAt = Tagged<ArchivedAtTag, Timestamp>

public enum PinnedAtTag {}
public typealias PinnedAt = Tagged<PinnedAtTag, Timestamp>

public enum ExecutedAtTag {}
public typealias ExecutedAt = Tagged<ExecutedAtTag, Timestamp>

/// The plugin that saved a piece of linked work, such as `github`.
public enum PluginNameTag {}
public typealias PluginName = Tagged<PluginNameTag, String>

/// With its `PluginName`, names one piece of linked work.
public enum LinkedWorkKeyTag {}
public typealias LinkedWorkKey = Tagged<LinkedWorkKeyTag, String>

/// The provider's state of a piece of linked work, such as `merged`.
public enum LinkedWorkStatusTag {}
public typealias LinkedWorkStatus = Tagged<LinkedWorkStatusTag, String>

/// The Junior release that the server runs, from `x-junior-version`. The app's
/// own version uses the same numbers, so keep the two apart.
public enum ServerVersionTag {}
public typealias ServerVersion = Tagged<ServerVersionTag, String>
