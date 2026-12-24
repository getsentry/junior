import type { RichTextBlock } from "@slack/types";
import type {
  FilesInfoResponse,
  SlackListsItemsCreateArguments,
  SlackListsItemsUpdateArguments,
  SlackListsItemsListResponse,
} from "@slack/web-api";
import {
  getFilePermalink,
  getSlackClient,
  withSlackRetries,
} from "@/chat/slack/client";
import type { SlackUserId } from "@/chat/slack-format/ids";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { AppContext } from "@/app/context-types";

export interface ListColumnMap {
  titleColumnId?: string | undefined;
  completedColumnId?: string | undefined;
  assigneeColumnId?: string | undefined;
  dueDateColumnId?: string | undefined;
}

type SlackListsSchemaColumnResponse = NonNullable<
  NonNullable<NonNullable<FilesInfoResponse["file"]>["list_metadata"]>["schema"]
>[number];
type SlackListsItem = NonNullable<SlackListsItemsListResponse["items"]>[number];

function normalizeKey(value: string | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

export function inferListColumnMap(
  schema: SlackListsSchemaColumnResponse[] = [],
): ListColumnMap {
  const pick = (
    predicate: (column: SlackListsSchemaColumnResponse) => boolean,
  ): string | undefined => schema.find(predicate)?.id;

  return {
    titleColumnId: pick((column) => {
      const key = normalizeKey(column.key);
      return (
        column.is_primary_column ||
        key.includes("title") ||
        key.includes("task") ||
        key.includes("name")
      );
    }),
    completedColumnId: pick((column) => {
      const key = normalizeKey(column.key);
      return (
        column.type === "checkbox" ||
        key.includes("done") ||
        key.includes("complete") ||
        key.includes("status")
      );
    }),
    assigneeColumnId: pick((column) => {
      const key = normalizeKey(column.key);
      return (
        column.type === "user" ||
        key.includes("owner") ||
        key.includes("assignee")
      );
    }),
    dueDateColumnId: pick((column) => {
      const key = normalizeKey(column.key);
      return (
        column.type === "date" ||
        key.includes("due") ||
        key.includes("deadline")
      );
    }),
  };
}

function richTextField(
  columnId: string,
  value: string,
): { column_id: string; rich_text: RichTextBlock[] } {
  return {
    column_id: columnId,
    rich_text: [
      {
        type: "rich_text",
        elements: [
          {
            type: "rich_text_section",
            elements: [{ type: "text", text: value }],
          },
        ],
      },
    ],
  };
}

const DEFAULT_TODO_SCHEMA = [
  { key: "task", name: "Task", type: "text", is_primary_column: true },
];

export async function createTodoList(
  app: Pick<AppContext, "config">,
  name: string,
): Promise<{
  listId: string;
  listColumnMap: ListColumnMap;
  permalink?: string | undefined;
}> {
  const client = getSlackClient(app);
  const result = await withSlackRetries(
    () =>
      client.slackLists.create({
        name,
        schema: DEFAULT_TODO_SCHEMA,
        todo_mode: true,
      }),
    3,
    { action: "slackLists.create" },
  );

  if (!result.list_id) {
    throw new Error("Slack list was created without list_id");
  }

  const listColumnMap = inferListColumnMap(result.list_metadata?.schema ?? []);

  let permalink: string | undefined;
  try {
    permalink = await getFilePermalink(app, result.list_id);
  } catch {}

  return {
    listId: result.list_id,
    listColumnMap,
    permalink,
  };
}

type ListRead = { listColumnMap: ListColumnMap; permalink?: string };

async function readList(
  app: Pick<AppContext, "config">,
  listId: string,
): Promise<ListRead> {
  const client = getSlackClient(app);
  const response = await withSlackRetries(
    () => client.files.info({ file: listId }),
    3,
    { action: "files.info", idempotent: true },
  );
  const permalink = response.file?.permalink;
  return {
    listColumnMap: inferListColumnMap(response.file?.list_metadata?.schema),
    ...(permalink ? { permalink } : undefined),
  };
}

export async function addListItems(
  app: Pick<AppContext, "config">,
  input: {
    listId: string;
    titles: string[];
    listColumnMap?: ListColumnMap;
    assigneeUserId?: SlackUserId | undefined;
    dueDate?: string | undefined;
  },
): Promise<{
  createdItemIds: string[];
  listColumnMap?: ListColumnMap;
  permalink?: string;
}> {
  const client = getSlackClient(app);

  const list: ListRead = input.listColumnMap
    ? { listColumnMap: input.listColumnMap }
    : await readList(app, input.listId);
  const { listColumnMap } = list;
  if (!listColumnMap.titleColumnId) {
    throw new Error(
      "Cannot add list items because title column could not be inferred",
    );
  }

  const createdItemIds: string[] = [];

  /* oxlint-disable no-await-in-loop -- Create list items in the order given. */
  for (const title of input.titles) {
    const initialFields: NonNullable<
      SlackListsItemsCreateArguments["initial_fields"]
    > = [richTextField(listColumnMap.titleColumnId, title)];

    if (input.assigneeUserId && listColumnMap.assigneeColumnId) {
      initialFields.push({
        column_id: listColumnMap.assigneeColumnId,
        user: [input.assigneeUserId],
      });
    }

    if (input.dueDate && listColumnMap.dueDateColumnId) {
      initialFields.push({
        column_id: listColumnMap.dueDateColumnId,
        date: [input.dueDate],
      });
    }

    const response = await withSlackRetries(
      () =>
        client.slackLists.items.create({
          list_id: input.listId,
          initial_fields: initialFields,
        }),
      3,
      { action: "slackLists.items.create" },
    );

    if (response.item?.id) {
      createdItemIds.push(response.item.id);
    }
  }
  /* oxlint-enable no-await-in-loop */

  return {
    createdItemIds,
    listColumnMap,
    ...(list.permalink ? { permalink: list.permalink } : undefined),
  };
}

export async function listItems(
  app: Pick<AppContext, "config">,
  listId: string,
  limit = 100,
): Promise<SlackListsItem[]> {
  const client = getSlackClient(app);
  const items: SlackListsItem[] = [];
  let cursor: string | undefined;
  const cappedLimit = Math.max(1, Math.min(limit, 200));

  /* oxlint-disable no-await-in-loop -- Each page starts at the cursor of the page before. */
  do {
    const response: SlackListsItemsListResponse = await withSlackRetries(
      () =>
        client.slackLists.items.list({
          list_id: listId,
          limit: cappedLimit,
          cursor,
        }),
      3,
      { action: "slackLists.items.list" },
    );

    const remaining = cappedLimit - items.length;
    if (remaining <= 0) {
      break;
    }
    items.push(...(response.items ?? []).slice(0, remaining));
    if (items.length >= cappedLimit) {
      break;
    }
    cursor = response.response_metadata?.next_cursor || undefined;
  } while (cursor);
  /* oxlint-enable no-await-in-loop */

  return items;
}

export async function updateListItem(
  app: Pick<AppContext, "config">,
  input: {
    listId: string;
    itemId: string;
    listColumnMap: ListColumnMap;
    completed?: boolean | undefined;
    title?: string | undefined;
  },
): Promise<{ permalink?: string }> {
  const client = getSlackClient(app);
  const list: ListRead =
    Object.keys(input.listColumnMap).length > 0
      ? { listColumnMap: input.listColumnMap }
      : await readList(app, input.listId);
  const { listColumnMap } = list;
  const cells: SlackListsItemsUpdateArguments["cells"] = [];

  if (typeof input.completed === "boolean" && listColumnMap.completedColumnId) {
    cells.push({
      row_id: input.itemId,
      column_id: listColumnMap.completedColumnId,
      checkbox: input.completed,
    });
  }

  if (
    typeof input.title === "string" &&
    input.title.trim() &&
    listColumnMap.titleColumnId
  ) {
    cells.push({
      row_id: input.itemId,
      ...richTextField(listColumnMap.titleColumnId, input.title),
    });
  }

  if (cells.length === 0) {
    throw new ToolInputError(
      "No updatable fields were provided or inferred for this list item. Provide a title, or set completed only on a list that has a checkbox column.",
    );
  }

  await withSlackRetries(
    () =>
      client.slackLists.items.update({
        list_id: input.listId,
        cells,
      }),
    3,
    { action: "slackLists.items.update" },
  );
  return list.permalink ? { permalink: list.permalink } : {};
}
