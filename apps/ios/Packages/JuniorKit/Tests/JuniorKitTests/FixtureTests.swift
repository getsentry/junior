import Foundation
import Testing

@testable import JuniorKit

/// Responses captured from the mock server (`scripts/mock-server.mjs`),
/// which maps the dashboard's mock data with the real tools' rules.
func fixture<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
  let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
  return try JSONDecoder.junior.decode(type, from: Data(contentsOf: url))
}

@Suite struct FixtureTests {
  @Test func decodesEveryToolResult() throws {
    let list = try fixture("searchThreads", as: ThreadList.self)
    #expect(!list.threads.isEmpty)
    #expect(list.threads.contains { $0.treeState == .needsInput })
    let state = try fixture("getThread", as: ThreadState.self)
    #expect(state.thread.summary?.isEmpty == false)
    #expect(state.lastReply?.isAssistant == true)
    #expect(state.messages == nil)
    let pullRequest = try #require(state.linkedWork?.first)
    #expect(pullRequest.objectType == .codeChange && pullRequest.isPending)
    #expect(pullRequest.reference == "getsentry/payments#42")
    let after = try fixture("getThread-after", as: ThreadState.self)
    #expect(after.lastReply == nil)
    #expect(after.messages != nil)
    let page = try fixture("listThreadMessages", as: MessagePage.self)
    #expect(!page.messages.isEmpty)
    #expect(page.messages.map(\.seq) == page.messages.map(\.seq).sorted())
    _ = try fixture("sendMessage", as: AcceptedMessage.self)
    _ = try fixture("createThread", as: AcceptedMessage.self)
    let items = try fixture("searchInboxItems", as: InboxItemList.self)
    #expect(items.items.allSatisfy { $0.status == .open })
    // A reply notice lists for its starter, but the badge does not count it.
    let notice = try #require(items.items.first { $0.kind == .notice })
    #expect(notice.canAct && !notice.needsViewer)
    // A To-do is an action with no question and no Thread.
    let todo = try #require(items.items.first { $0.id == "qa-todo-preview-deploy" })
    #expect(todo.question == nil && todo.threadIds.isEmpty && todo.needsViewer)
    _ = try fixture("getInboxItem", as: InboxItem.self)
    let automations = try fixture("searchAutomations", as: AutomationList.self)
    #expect(automations.total >= automations.automations.count)
    let automation = try fixture("getAutomation", as: Automation.self)
    #expect(!automation.task.text.isEmpty)
    let runs = try fixture("listAutomationExecutions", as: AutomationRunList.self)
    #expect(!runs.executions.isEmpty)
  }

  @Test func decodesARESTFeedRow() throws {
    let feed = #"""
      {"threads":[{"displayTitle":"Fix the deploy","threadId":"t1","kind":"thread","isParticipant":true,
      "status":"done","treeState":"done","turnActive":false,"startedAt":"2026-01-01T00:00:00.000Z",
      "lastSeenAt":"2026-01-02T00:00:00.000Z","lastProgressAt":"2026-01-02T00:00:00.000Z","surface":"slack",
      "cumulativeDurationMs":0,"archivedAt":null,"pinnedAt":null,"channelName":"private-channel",
      "channelNameRedacted":true,"threads":[]}],"source":"live","generatedAt":"2026-01-02T00:00:00.000Z"}
      """#
    let list = try JSONDecoder.junior.decode(ThreadList.self, from: Data(feed.utf8))
    let row = try #require(list.threads.first)
    #expect(row.threadId == "t1" && row.title == "Fix the deploy")
    #expect(row.archivedAt == nil && row.channelName == nil && row.locationLabel == "Slack")
  }

  @Test func decodesARESTInboxItem() throws {
    let json = #"""
      {"items":[{"id":"i1","kind":"action","status":"open","title":"Review","body":"Look","assignedToEveryone":false,
      "assignees":[{"userId":"u1","email":"ada@example.com","displayName":"Ada"},{"userId":"u2","email":"bo@example.com"}],
      "canAct":true,"canAnswer":true,"canTake":false,"needsViewer":true,"threadIds":["t1"],
      "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z",
      "owner":{"id":"t1","kind":"thread"},"visibility":"private",
      "request":{"fields":[{"id":"f1","kind":"text","label":"Name"},{"id":"f2","kind":"text","label":"Why",
      "description":"Say why"}]},
      "subject":{"id":"s1","kind":"github:pull_request_review","url":"https://github.com/x/y/pull/1",
      "object":{"title":"Fix it"}}}]}
      """#
    let decoder = JSONDecoder.junior
    decoder.userInfo[.juniorBaseURL] = URL(string: "https://junior.example.com")!
    let item = try #require(try decoder.decode(InboxItemList.self, from: Data(json.utf8)).items.first)
    #expect(item.assignees == ["Ada", "bo@example.com"])
    #expect(item.question == "Name\n\nSay why")
    #expect(item.subject == InboxItem.Subject(id: "s1", title: "Fix it", url: "https://github.com/x/y/pull/1"))
    #expect(item.threadIds == ["t1"] && item.needsViewer)
    #expect(item.url == "https://junior.example.com/inbox?item=i1")
    #expect(item.canAnswer && item.form?.status == .open)
    #expect(item.form?.fields.map(\.question) == [nil, "Say why"])
  }

  @Test func readsTheAnswerOfAClosedInboxItem() throws {
    func item(_ status: String, answer: String = "") throws -> InboxItem {
      let json = #"""
        {"id":"i1","kind":"action","status":"\#(status)","title":"Ship?","body":"Ship?","assignedToEveryone":true,
        "assignees":[],"canAct":false,"canAnswer":false,"needsViewer":false,"threadIds":[],
        "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","request":{"question":"Ready?",
        "fields":[{"id":"q1","kind":"choice","label":"Ship","options":[{"label":"Ship"},{"label":"Hold"}]},
        {"id":"q2","kind":"multi_choice","label":"Where","options":[{"label":"US"},{"label":"EU"}]}]}\#(answer)}
        """#
      return try JSONDecoder.junior.decode(InboxItem.self, from: Data(json.utf8))
    }
    let answered = try item(
      "done",
      answer: #","answeredBy":{"userId":"u1","email":"ana@example.com"},"#
        + #""answer":{"requestId":"i1","values":{"q2":["US","EU"]},"other":"Go slow"}"#)
    let form = try #require(answered.form)
    #expect(form.text == "Ready?" && form.status == .answered && form.answeredBy == "ana@example.com")
    #expect(form.fields.map(\.answers) == [nil, ["US", "EU"]] && form.note == "Go slow")
    #expect(form.fields.map(\.multiple) == [false, true])
    #expect(try item("dismissed").form?.status == .dismissed)
    #expect(try item("done").form?.status != .answered)
  }

  @Test func decodesRESTAutomations() throws {
    let json = #"""
      {"automations":[
      {"kind":"scheduled","id":"a1","title":"Digest","task":{"kind":"instruction","instruction":"Sum up"},
      "status":"active","schedule":"0 9 * * 1","timezone":"UTC","nextRunAt":"2026-01-05T09:00:00.000Z",
      "destination":{"channelId":"C1","label":"#eng","teamId":"T1","visibility":"public"},"createdBy":"Ada",
      "ownedByViewer":true,"lastThreadId":"t1","recentRuns":[],"outcomes":[]},
      {"kind":"event","id":"a2","title":"Triage","task":{"kind":"skill","skill":"triage"},"status":"paused",
      "trigger":{"events":["issue.opened"],"filters":["label is bug"],"exclude":["author is bot"],"problems":[]},
      "resource":"repository","source":"github",
      "destination":{"channelId":"C2","label":"#ops","teamId":"T1","visibility":"private"},"createdBy":"Bo",
      "ownedByViewer":false,"recentRuns":[],"outcomes":[]}],
      "total":2,"page":1,"pageSize":25,"counts":{"all":2,"mine":1,"public":1,"private":1},
      "creators":[],"destinations":[]}
      """#
    let decoder = JSONDecoder.junior
    decoder.userInfo[.juniorBaseURL] = URL(string: "https://junior.example.com")!
    let list = try decoder.decode(AutomationList.self, from: Data(json.utf8))
    let scheduled = list.automations[0]
    #expect(scheduled.trigger == "0 9 * * 1 (UTC)" && scheduled.destination == "#eng" && scheduled.ownedByYou)
    #expect(scheduled.lastThreadId == "t1" && scheduled.url == "https://junior.example.com/automations/a1")
    let event = list.automations[1]
    #expect(event.trigger == "issue.opened on repository; label is bug; skip when author is bot")
    #expect(event.destination == "#ops" && !event.ownedByYou && event.nextRunAt == nil)
  }

  @Test func leadsLinkedWorkWithWorkThatCanNeedTheReader() throws {
    func link(_ json: String) throws -> LinkedWork {
      try JSONDecoder.junior.decode(LinkedWork.self, from: Data(json.utf8))
    }
    let merged = try link(
      #"{"plugin":"github","key":"k","objectType":"code_change","label":"getsentry/junior#35","title":"Fix it","status":"merged","url":"https://github.com/getsentry/junior/pull/35"}"#
    )
    #expect(!merged.isPending && merged.iconName == "git-merge" && merged.statusLabel == "Merged")
    // A link that no plugin read has only its label.
    let bare = try link(
      #"{"plugin":"github","key":"k","objectType":"item","label":"github.com","url":"https://github.com/x"}"#)
    #expect(!bare.isPending && bare.reference == nil && bare.displayTitle == "github.com")
    let failed = try link(
      #"{"plugin":"github","key":"k","objectType":"deployment","label":"web","title":"Deploy web","status":"failed","url":"https://vercel.com/x"}"#
    )
    #expect(failed.isPending && failed.iconName == "rocket")
  }

  @Test func labelsAnInboxItemSubjectWithoutItsOpaqueId() {
    // A pull request subject's id is GitHub's numeric id. With no card, such
    // as when GitHub can't be read, the chip shows the link.
    let url = "https://github.com/getsentry/junior/pull/4164"
    var subject = InboxItem.Subject(id: "2984417615", title: nil, url: url)
    #expect(subject.label == url)
    subject.title = "Name each Inbox item by its subject kind and id"
    #expect(subject.label == subject.title)
  }

  @Test func readsThreadsFromAnOlderJunior() throws {
    // Junior 0.310 and older send their old statuses, and no `turnActive` or
    // `treeState`.
    func row(_ status: String) throws -> MCPThread {
      let json = """
        {"threadId":"c1","title":"T","status":"\(status)","surface":"api",\
        "startedAt":"2026-08-07T12:00:00Z","lastSeenAt":"2026-08-07T12:00:00Z"}
        """
      return try JSONDecoder.junior.decode(MCPThread.self, from: Data(json.utf8))
    }
    #expect(try row("active").turnActive)
    #expect(try !row("completed").turnActive)
    #expect(try row("needs_input").treeState == .needsInput)
    #expect(try row("active").treeState == .working)
    #expect(try row("completed").treeState == .done)
  }

  @Test func archiveKeepsTheExactLastSeenAt() throws {
    // Archive compares `lastSeenAt` to the millisecond, so it must round-trip.
    let list = try fixture("searchThreads", as: ThreadList.self)
    let raw = try #require(list.threads.first?.lastSeenAt.raw)
    let json = try String(
      contentsOf: #require(
        Bundle.module.url(forResource: "searchThreads", withExtension: "json", subdirectory: "Fixtures")),
      encoding: .utf8)
    #expect(json.contains("\"lastSeenAt\":\"\(raw)\"") || json.contains("\"lastSeenAt\": \"\(raw)\""))
  }

  @Test func groupsHomeSections() throws {
    let list = try fixture("searchThreads", as: ThreadList.self)
    let clock = DisplayClock(now: Date.junior("2026-08-07T12:00:00Z")!)
    let sections = threadSections(list.threads, clock: clock)
    #expect(sections.flatMap(\.rows).count == list.threads.count)
    if list.threads.contains(where: { $0.pinnedAt != nil }) { #expect(sections.first?.id == "pinned") }
    for section in sections where section.id != "pinned" {
      let dates = section.rows.compactMap(\.lastSeenAt.date)
      #expect(dates == dates.sorted(by: >))
    }
  }

  @Test func foldsEventRunsIntoOneRow() throws {
    let state = try fixture("getThread-after", as: ThreadState.self)
    let messages = try #require(state.messages)
    let rows = transcriptRows(messages)
    #expect(rows.map(\.id) == [12, 16, 17, 19, 20])
    #expect(rows.last == .events(seq: 20, count: 2))
  }

  @Test func decodesQuestionsAndAgentMessages() throws {
    let json = """
      {"messages": [
        {"seq": 3, "messageId": "questions:3", "createdAt": "2026-08-07T12:00:00Z", "role": "assistant",
         "text": "Ship?", "questions": [{"itemId": "item-1", "title": "Ship?", "status": "answered",
         "answeredBy": "Ana", "fields": [{"id": "q1", "label": "Ship",
         "options": [{"label": "Ship", "recommended": true}, {"label": "Hold"}], "answers": ["Ship"]}]}]},
        {"seq": 4, "messageId": "m4", "createdAt": "2026-08-07T12:01:00Z", "role": "user", "text": "Ana answered",
         "questionChange": {"kind": "answered", "question": {"itemId": "item-1", "title": "Ship?",
         "status": "answered", "fields": []}}},
        {"seq": 5, "messageId": "m5", "createdAt": "2026-08-07T12:02:00Z", "role": "user", "text": "<wrapped>",
         "from": {"text": "Done.", "author": "Ana", "thread": {"threadId": "web:other", "title": "Other work"}}}
      ]}
      """
    let page = try JSONDecoder.junior.decode(MessagePage.self, from: Data(json.utf8))
    let question = try #require(page.messages[0].questions?.first)
    #expect(question.itemId == "item-1" && question.status == .answered)
    #expect(question.fields.first?.options?.map(\.label) == ["Ship", "Hold"])
    #expect(question.fields.first?.answers == ["Ship"])
    #expect(page.messages[1].questionChange?.kind == .answered)
    #expect(page.messages[2].from?.thread?.threadId == "web:other")
    #expect(page.messages[2].displayText == "Done.")
  }

  @Test func answersAQuestionFromItsCard() throws {
    let single = MessageQuestion.Field(id: "q1", label: "Ship", options: [.init(label: "Ship"), .init(label: "Hold")])
    let multiple = MessageQuestion.Field(
      id: "q2", label: "Where", options: [.init(label: "US"), .init(label: "EU")], multiple: true)
    let open = MessageQuestion(itemId: "item-1", title: "Ship?", fields: [single, multiple], status: .open)
    var answer = QuestionAnswer()
    #expect(answer.isEmpty)
    answer.toggle("Ship", in: single)
    answer.toggle("Hold", in: single)
    answer.toggle("US", in: multiple)
    answer.toggle("EU", in: multiple)
    #expect(answer["q1"] == ["Hold"] && answer["q2"] == ["US", "EU"])
    answer.toggle("Hold", in: single)
    answer.note = " \n"
    #expect(answer.count == 1)
    let request = try RESTRoute.actOnInboxItem.request(
      base: server.baseURL, arguments: answer.arguments(itemId: "item-1"))
    #expect(request.httpMethod == "POST" && request.url?.path() == "/api/inbox-items/item-1/actions")
    let sent = #"{"action":"submit","answer":{"values":{"q2":["US","EU"]}}}"#
    let decoder = JSONDecoder()
    #expect(
      try decoder.decode(JSONValue.self, from: #require(request.httpBody))
        == decoder.decode(JSONValue.self, from: Data(sent.utf8)))

    func message(_ seq: MessageSeq, questions: [MessageQuestion]? = nil, change: QuestionChange? = nil) -> MCPMessage {
      MCPMessage(
        seq: seq, messageId: "m", createdAt: CreatedAt(Timestamp(raw: "2026-08-07T12:00:00Z")), role: .user, text: "",
        questions: questions, questionChange: change)
    }
    var answered = open
    answered.status = .answered
    let merged = mergeMessages(
      [message(1, questions: [open])], [message(2, change: QuestionChange(kind: .answered, question: answered))])
    #expect(merged.first?.questions == [answered])
  }

  @Test func mergesPagesAndDropsReadPending() throws {
    func message(_ seq: MessageSeq, _ id: MessageID, _ text: String) -> MCPMessage {
      MCPMessage(
        seq: seq, messageId: id, createdAt: CreatedAt(Timestamp(raw: "2026-08-07T12:00:00Z")), role: .user, author: nil,
        text: text, attachments: nil)
    }
    let merged = mergeMessages(
      [message(1, "a", "old"), message(3, "c", "x")], [message(2, "b", "y"), message(3, "c", "new")])
    #expect(merged.map(\.seq) == [1, 2, 3])
    #expect(merged.last?.text == "new")
    let pending = [
      PendingMessage(
        messageId: "c", createdAt: CreatedAt(Timestamp(raw: "2026-08-07T12:00:00Z")), author: nil, text: "x",
        attachments: nil,
        delivery: .defer),
      PendingMessage(
        messageId: "d", createdAt: CreatedAt(Timestamp(raw: "2026-08-07T12:00:00Z")), author: nil, text: "y",
        attachments: nil,
        delivery: .interrupt),
    ]
    #expect(unreadPending(pending, transcript: merged).map(\.messageId) == ["d"])
  }
}
