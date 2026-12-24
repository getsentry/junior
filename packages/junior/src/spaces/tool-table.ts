import { forTurnsThat, toolTable } from "@/chat/tool-tables/table";
import { operationTool } from "@/chat/tool-tables/operation";
import { createSpaceOperation } from "./operations/create-space";
import { listSpacesOperation } from "./operations/list-spaces";
import { removeSpaceOperation } from "./operations/remove-space";
import { updateSpaceOperation } from "./operations/update-space";

export const spaceTools = toolTable({
  listSpaces: operationTool(listSpacesOperation),
  createSpace: operationTool(
    createSpaceOperation,
    forTurnsThat(
      ({ settings }) => settings,
      "Only a person's request makes a Space.",
    ),
  ),
  removeSpace: operationTool(
    removeSpaceOperation,
    forTurnsThat(
      ({ settings }) => settings,
      "Only a person's request removes a Space.",
    ),
  ),
  updateSpace: operationTool(
    updateSpaceOperation,
    forTurnsThat(
      ({ settings }) => settings,
      "Only a person's request changes a Space.",
    ),
  ),
});
