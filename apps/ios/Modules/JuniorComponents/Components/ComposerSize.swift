/// How tall the composer is. It starts `fitting` and grows with the draft,
/// also a running dictation, up to all the height it gets. Past
/// one line it is `grown`. Collapse holds it at one line, the height it starts
/// at, scrolling, until the draft fits in it again or is sent, so new words do
/// not undo the collapse. Expand fills the height it gets.
public enum ComposerSize: Sendable {
  case fitting, grown, collapsed, expanded
}
