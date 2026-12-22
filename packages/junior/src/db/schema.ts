import {
  juniorArtifactPreviews,
  juniorArtifactPublishes,
  juniorArtifacts,
  juniorArtifactVersions,
} from "./schema/artifacts";
import { juniorFiles } from "./schema/files";
import {
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
  juniorMemorySignals,
} from "./schema/memory";
import {
  juniorAttachmentUploads,
  juniorAttachments,
  juniorMessageAttachments,
} from "./schema/attachments";
import { juniorCodeChanges, juniorCodeRepositories } from "./schema/code";
import { juniorThreadAnnotations } from "./schema/thread-annotations";
import { juniorApiTokens } from "./schema/api-tokens";
import { juniorThreadEvents } from "./schema/thread-events";
import { juniorThreadMetrics } from "./schema/thread-metrics";
import { juniorThreadEmbeddings } from "./schema/thread-embeddings";
import { juniorThreadEventEmbeddings } from "./schema/thread-event-embeddings";
import { juniorThreadEventLexemes } from "./schema/thread-event-lexemes";
import { juniorThreadBindings } from "./schema/thread-bindings";
import { juniorThreadParticipants } from "./schema/thread-participants";
import { juniorThreadReadPositions } from "./schema/thread-read-positions";
import { juniorThreads } from "./schema/threads";
import { juniorAgentBindings } from "./schema/agent-bindings";
import { juniorLocationConfigurations } from "./schema/location-configurations";
import { juniorDestinations } from "./schema/destinations";
import { juniorIdentities } from "./schema/identities";
import {
  juniorInboxSnoozes,
  juniorInboxSnoozeTriggers,
} from "./schema/inbox-snoozes";
import { juniorStats } from "./schema/stats";
import { juniorAutomationRuns } from "./schema/automation-runs";
import { juniorAutomationVersions } from "./schema/automation-versions";
import { juniorAutomations } from "./schema/automations";
import {
  juniorInboxItemAssignees,
  juniorInboxItemThreads,
  juniorInboxItemDeliveries,
  juniorInboxItemHeads,
  juniorInboxItemSlackCards,
  juniorInboxItems,
} from "./schema/inbox-items";
import { juniorQuestions } from "./schema/questions";
import { juniorTodos, juniorTodoVersionSeq } from "./schema/todos";
import { juniorPushTokens } from "./schema/push-tokens";
import { juniorLiveActivityFollows } from "./schema/live-activity-follows";
import { juniorPushSubscriptions } from "./schema/push-subscriptions";
import { juniorSnapshots } from "./schema/snapshots";
import { juniorSpaceConfigurations, juniorSpaces } from "./schema/spaces";
import { juniorTurnInbox } from "./schema/turn-inbox";
import { juniorTurnOperationResults } from "./schema/turn-operation-results";
import { juniorTurnOutbox } from "./schema/turn-outbox";
import { juniorTurns } from "./schema/turns";
import { juniorUsers } from "./schema/users";
import { juniorWorkspaceRepos, juniorWorkspaces } from "./schema/workspaces";

export {
  juniorArtifactPreviews,
  juniorArtifactPublishes,
  juniorArtifacts,
  juniorArtifactVersions,
  juniorFiles,
  juniorAttachmentUploads,
  juniorAttachments,
  juniorMessageAttachments,
  juniorCodeChanges,
  juniorCodeRepositories,
  juniorThreadAnnotations,
  juniorApiTokens,
  juniorAgentBindings,
  juniorThreadEvents,
  juniorThreadMetrics,
  juniorThreadEmbeddings,
  juniorThreadEventEmbeddings,
  juniorThreadEventLexemes,
  juniorThreadBindings,
  juniorThreadParticipants,
  juniorThreadReadPositions,
  juniorThreads,
  juniorLocationConfigurations,
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
  juniorMemorySignals,
  juniorDestinations,
  juniorIdentities,
  juniorInboxSnoozes,
  juniorInboxSnoozeTriggers,
  juniorInboxItemAssignees,
  juniorInboxItemThreads,
  juniorInboxItemDeliveries,
  juniorInboxItemHeads,
  juniorInboxItemSlackCards,
  juniorInboxItems,
  juniorQuestions,
  juniorTodos,
  juniorTodoVersionSeq,
  juniorPushTokens,
  juniorLiveActivityFollows,
  juniorPushSubscriptions,
  juniorSnapshots,
  juniorSpaceConfigurations,
  juniorSpaces,
  juniorStats,
  juniorAutomationRuns,
  juniorAutomationVersions,
  juniorAutomations,
  juniorTurnInbox,
  juniorTurnOperationResults,
  juniorTurnOutbox,
  juniorTurns,
  juniorUsers,
  juniorWorkspaceRepos,
  juniorWorkspaces,
};

export const juniorSqlSchema = {
  juniorArtifactPreviews,
  juniorArtifactPublishes,
  juniorArtifacts,
  juniorArtifactVersions,
  juniorFiles,
  juniorAttachmentUploads,
  juniorAttachments,
  juniorMessageAttachments,
  juniorCodeChanges,
  juniorCodeRepositories,
  juniorConversationAnnotations: juniorThreadAnnotations,
  juniorApiTokens,
  juniorAgentBindings,
  juniorConversationEvents: juniorThreadEvents,
  juniorConversationMetrics: juniorThreadMetrics,
  juniorConversationEmbeddings: juniorThreadEmbeddings,
  juniorConversationEventEmbeddings: juniorThreadEventEmbeddings,
  juniorConversationEventLexemes: juniorThreadEventLexemes,
  juniorConversationBindings: juniorThreadBindings,
  juniorConversationParticipants: juniorThreadParticipants,
  juniorConversationReadPositions: juniorThreadReadPositions,
  juniorConversations: juniorThreads,
  juniorLocationConfigurations,
  juniorMemoryEmbeddings,
  juniorMemoryMemories,
  juniorMemorySignals,
  juniorDestinations,
  juniorIdentities,
  juniorInboxSnoozes,
  juniorInboxSnoozeTriggers,
  juniorInboxItemAssignees,
  juniorInboxItemConversations: juniorInboxItemThreads,
  juniorInboxItemDeliveries,
  juniorInboxItemSlackCards,
  juniorInboxItems,
  juniorQuestions,
  juniorTodos,
  juniorPushTokens,
  juniorLiveActivityFollows,
  juniorPushSubscriptions,
  juniorSnapshots,
  juniorSpaceConfigurations,
  juniorSpaces,
  juniorStats,
  juniorAutomationRuns,
  juniorAutomationVersions,
  juniorAutomations,
  juniorTurnInbox,
  juniorTurnOperationResults,
  juniorTurnOutbox,
  juniorTurns,
  juniorUsers,
  juniorWorkspaceRepos,
  juniorWorkspaces,
};
