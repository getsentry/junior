import JuniorState
import SwiftUI

extension View {
  /// Keeps `dictation`'s send by itself in step with the person's setting.
  public func autoSends(_ dictation: Dictation) -> some View {
    modifier(AutoSendSetting(dictation: dictation))
  }
}

private struct AutoSendSetting: ViewModifier {
  @Environment(AppModel.self) private var app
  let dictation: Dictation

  /// A composer can swap its dictation, as when one is handed to it.
  private struct Key: Equatable {
    var dictation: ObjectIdentifier
    var seconds: Int?
  }

  func body(content: Content) -> some View {
    let key = Key(dictation: ObjectIdentifier(dictation), seconds: app.sendsAfterCountdown ? app.sendCountdown : nil)
    content.onChange(of: key, initial: true) { dictation.autoSendAfter = key.seconds.map(TimeInterval.init) }
  }
}
