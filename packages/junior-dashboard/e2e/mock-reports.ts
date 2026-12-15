import type { Route } from "@playwright/test";
import {
  codePersonReportSchema,
  codeRepositoryQuerySchema,
  codeRepositoryReportSchema,
  threadDetailQuerySchema,
  threadDetailReportSchema,
  threadFeedQuerySchema,
  threadFeedSchema,
  threadOutlineSchema,
  inboxItemCountSchema,
  objectLinksReportSchema,
  spaceListSchema,
  type CodePersonReport,
  type CodeRepositoryReport,
  type ThreadDetailReport,
  type ThreadFeed,
  type ObjectLinksReport,
} from "@sentry/junior/api/schema";
import type { z } from "zod";
import type * as DashboardApp from "../src/app";

const BUILT_APP = "../dist/app.js";

async function mockReports(): Promise<typeof DashboardApp.mockReports> {
  const app: typeof DashboardApp = await import(BUILT_APP);
  return app.mockReports;
}

function pathSegment(url: URL, fromEnd = 1): string {
  return decodeURIComponent(url.pathname.split("/").at(-fromEnd)!);
}

export async function mockFeedPage(
  route: Route,
  url = new URL(route.request().url()),
): Promise<ThreadFeed> {
  const query = threadFeedQuerySchema.parse(
    Object.fromEntries(url.searchParams),
  );
  const page = (await mockReports()).conversationFeedPage(query, url.origin);
  if (!page) throw new Error(`No mock feed page for ${url.search}`);
  return threadFeedSchema.parse(page);
}

type MockThreadDetail = ThreadDetailReport & { mailbox?: unknown };

export async function findMockThreadDetail(
  route: Route,
  threadId?: string,
): Promise<MockThreadDetail | undefined> {
  const url = new URL(route.request().url());
  const query = threadDetailQuerySchema.parse(
    Object.fromEntries(url.searchParams),
  );
  const report = (await mockReports()).conversationDetail(
    threadId ?? pathSegment(url),
    query,
  );
  if (!report) return undefined;
  const detail = threadDetailReportSchema.parse(report.detail);
  return report.mailbox ? { ...detail, mailbox: report.mailbox } : detail;
}

export async function mockThreadDetail(
  route: Route,
  threadId?: string,
): Promise<MockThreadDetail> {
  const detail = await findMockThreadDetail(route, threadId);
  if (!detail)
    throw new Error(`No mock Conversation for ${route.request().url()}`);
  return detail;
}

export async function mockObjectLinks(
  route: Route,
): Promise<ObjectLinksReport> {
  const urls = new URL(route.request().url()).searchParams.getAll("url");
  return objectLinksReportSchema.parse((await mockReports()).objectLinks(urls));
}

export async function mockPeopleCode(route: Route): Promise<CodePersonReport> {
  const email = pathSegment(new URL(route.request().url()), 2);
  const report = (await mockReports()).peopleCode(email);
  if (!report) throw new Error(`No mock person ${email}`);
  return codePersonReportSchema.parse(report);
}

export async function mockCodeRepository(
  route: Route,
): Promise<CodeRepositoryReport> {
  const url = new URL(route.request().url());
  const id = pathSegment(url);
  const { state } = codeRepositoryQuerySchema.parse(
    Object.fromEntries(url.searchParams),
  );
  const report = (await mockReports()).codeRepository(id, state);
  if (!report) throw new Error(`No mock repository ${id}`);
  return codeRepositoryReportSchema.parse(report);
}

export async function mockInboxItemCount(
  route: Route,
): Promise<z.output<typeof inboxItemCountSchema>> {
  const query = Object.fromEntries(new URL(route.request().url()).searchParams);
  return inboxItemCountSchema.parse(
    (await mockReports()).inboxItemCount(query),
  );
}

export async function mockServerSearchRows() {
  return (await mockReports()).searchRows();
}

export async function mockNotificationSettings() {
  return (await mockReports()).notificationSettings();
}

export async function mockThreadOutline(threadId: string) {
  const outline = (await mockReports()).conversationOutline(threadId);
  if (!outline) throw new Error(`No mock Conversation ${threadId}`);
  return threadOutlineSchema.parse(outline);
}

export async function mockSpaceList(
  route: Route,
): Promise<z.output<typeof spaceListSchema>> {
  const query = Object.fromEntries(new URL(route.request().url()).searchParams);
  const list = (await mockReports()).spaceList(query);
  if (!list) throw new Error(`Bad Space list query: ${route.request().url()}`);
  return spaceListSchema.parse(list);
}
