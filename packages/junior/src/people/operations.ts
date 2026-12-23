import type { SignedInOperation } from "@/operations/operation";
import { getCurrentUserOperation } from "./operations/get-current-user";
import { getPersonCardOperation } from "./operations/get-person-card";
import { getPersonCodeOperation } from "./operations/get-person-code";
import { getPersonPluginReportsOperation } from "./operations/get-person-plugin-reports";
import { getPersonProfileOperation } from "./operations/get-person-profile";
import { getPersonalSpendOperation } from "./operations/get-personal-spend";
import { searchPeopleOperation } from "./operations/search-people";
import { searchUsersOperation } from "./operations/search-users";

export const peopleOperations: readonly SignedInOperation[] = [
  getCurrentUserOperation,
  getPersonalSpendOperation,
  searchPeopleOperation,
  searchUsersOperation,
  getPersonPluginReportsOperation,
  getPersonCardOperation,
  getPersonCodeOperation,
  getPersonProfileOperation,
];
