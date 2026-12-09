import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import { publishImage, unpublishImage } from "@/chat/files/store";
import { publicImageGET } from "@/handlers/public-images";
import { juniorFiles } from "@/db/schema";
import {
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
  useDatabase,
} from "../fixtures/sql";
import { migrateSchema } from "@/conversations/sql/migrations";

useDatabase();

const PNG_BYTES = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 0, 0, 0, 1,
]);
const OWNER_CONVERSATION_ID = "slack:C123:1718123456.000000";
const OTHER_CONVERSATION_ID = "slack:C999:1718123999.000000";

function filenameFromUrl(url: string): string {
  return url.split("/").at(-1)!;
}

describe("public image route", () => {
  let fixture: LocalJuniorSqlFixture | undefined;

  afterEach(async () => {
    await fixture?.close();
    fixture = undefined;
  });

  async function setup() {
    fixture = await createJuniorSqlFixture();
    await migrateSchema(fixture.sql);
    return fixture;
  }

  it("serves a published image only when the sql row allows it", async () => {
    const sql = await setup();
    const imageStorage = createMemoryAttachmentStorage();
    const published = await publishImage({
      body: PNG_BYTES,
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: imageStorage,
    });
    const filename = filenameFromUrl(published.url);
    expect(published.url).toMatch(
      /^https:\/\/junior\.example\.com\/public\/files\/[0-9a-f-]{36}\.png$/,
    );

    const response = await publicImageGET({
      db: sql.sql,
      filename,
      storage: imageStorage,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=300, must-revalidate",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_BYTES);

    const [row] = await sql.sql
      .db()
      .select()
      .from(juniorFiles)
      .where(eq(juniorFiles.conversationId, OWNER_CONVERSATION_ID));
    expect(row).toMatchObject({
      conversationId: OWNER_CONVERSATION_ID,
      deleteRequestedAt: null,
      storageKey: `artifacts/${filename}`,
      visibility: "public",
    });
  });

  it("unpublishes by a URL shared before the rename", async () => {
    const sql = await setup();
    const published = await publishImage({
      body: PNG_BYTES,
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: createMemoryAttachmentStorage(),
    });
    const filename = filenameFromUrl(published.url);
    await unpublishImage({
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      ref: `https://junior.example.com/public/artifacts/${filename}`,
    });

    const [row] = await sql.sql
      .db()
      .select({ deleteRequestedAt: juniorFiles.deleteRequestedAt })
      .from(juniorFiles)
      .where(eq(juniorFiles.conversationId, OWNER_CONVERSATION_ID));
    expect(row?.deleteRequestedAt).not.toBeNull();
  });

  it("returns no-store 404 after unpublish and restores on republish", async () => {
    const sql = await setup();
    const imageStorage = createMemoryAttachmentStorage();

    const first = await publishImage({
      body: PNG_BYTES,
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: imageStorage,
    });
    const filename = filenameFromUrl(first.url);
    await unpublishImage({
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      ref: first.url,
    });

    const unpublished = await publicImageGET({
      db: sql.sql,
      filename,
      storage: imageStorage,
    });
    expect(unpublished.status).toBe(404);
    expect(unpublished.headers.get("cache-control")).toBe("private, no-store");

    const restoredPublish = await publishImage({
      body: PNG_BYTES,
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: imageStorage,
    });
    expect(filenameFromUrl(restoredPublish.url)).toBe(filename);

    const restored = await publicImageGET({
      db: sql.sql,
      filename,
      storage: imageStorage,
    });
    expect(restored.status).toBe(200);
    expect(Buffer.from(await restored.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it("gives each expiring publish its own URL, which stops serving at its expiry", async () => {
    const sql = await setup();
    const imageStorage = createMemoryAttachmentStorage();
    const publish = (expiresAt?: Date) =>
      publishImage({
        body: PNG_BYTES,
        conversationId: OWNER_CONVERSATION_ID,
        db: sql.sql,
        ...(expiresAt ? { expiresAt } : undefined),
        publicBaseUrl: "https://junior.example.com",
        storage: imageStorage,
      });
    const get = (url: string) =>
      publicImageGET({
        db: sql.sql,
        filename: filenameFromUrl(url),
        storage: imageStorage,
      });

    const permanent = await publish();
    const expiresAt = new Date(Date.now() + 2 * 60_000);
    const brief = await publish(expiresAt);
    const other = await publish(expiresAt);
    expect(brief.expiresAt).toEqual(expiresAt);
    expect(permanent.expiresAt).toBeNull();
    // The same bytes never share a row with a URL that serves longer.
    expect(new Set([permanent.url, brief.url, other.url]).size).toBe(3);
    expect((await publish()).url).toBe(permanent.url);

    const live = await get(brief.url);
    expect(live.status).toBe(200);
    // No cache may serve the image past its expiry.
    const maxAge = Number(
      live.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1],
    );
    expect(maxAge).toBeGreaterThan(100);
    expect(maxAge).toBeLessThanOrEqual(120);

    await sql.sql
      .db()
      .update(juniorFiles)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(juniorFiles.id, filenameFromUrl(brief.url).split(".")[0]!));
    const expired = await get(brief.url);
    expect(expired.status).toBe(404);
    expect(expired.headers.get("cache-control")).toBe("private, no-store");
    expect((await get(other.url)).status).toBe(200);

    // Unpublishing an expiring URL leaves the URL that does not expire.
    await unpublishImage({
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      ref: other.url,
    });
    expect((await get(other.url)).status).toBe(404);
    expect((await get(permanent.url)).status).toBe(200);
  });

  it("rejects unpublish from a different conversation", async () => {
    const sql = await setup();
    const imageStorage = createMemoryAttachmentStorage();
    const published = await publishImage({
      body: PNG_BYTES,
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: imageStorage,
    });
    const filename = filenameFromUrl(published.url);

    await expect(
      unpublishImage({
        conversationId: OTHER_CONVERSATION_ID,
        db: sql.sql,
        ref: filename,
      }),
    ).rejects.toMatchObject({
      name: "ToolInputError",
      message: expect.stringContaining("not found for this conversation"),
    });

    const response = await publicImageGET({
      db: sql.sql,
      filename,
      storage: imageStorage,
    });
    expect(response.status).toBe(200);
  });

  it("gives each conversation its own image for the same bytes", async () => {
    const sql = await setup();
    const imageStorage = createMemoryAttachmentStorage();

    const owner = await publishImage({
      body: PNG_BYTES,
      conversationId: OWNER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: imageStorage,
    });
    const other = await publishImage({
      body: PNG_BYTES,
      conversationId: OTHER_CONVERSATION_ID,
      db: sql.sql,
      publicBaseUrl: "https://junior.example.com",
      storage: imageStorage,
    });

    const ownerFilename = filenameFromUrl(owner.url);
    const otherFilename = filenameFromUrl(other.url);
    expect(ownerFilename).not.toBe(otherFilename);

    await unpublishImage({
      conversationId: OTHER_CONVERSATION_ID,
      db: sql.sql,
      ref: other.url,
    });

    const ownerResponse = await publicImageGET({
      db: sql.sql,
      filename: ownerFilename,
      storage: imageStorage,
    });
    const otherResponse = await publicImageGET({
      db: sql.sql,
      filename: otherFilename,
      storage: imageStorage,
    });
    expect(ownerResponse.status).toBe(200);
    expect(otherResponse.status).toBe(404);
  });

  it("returns 404 for an invalid filename", async () => {
    const sql = await setup();
    const response = await publicImageGET({
      db: sql.sql,
      filename: "missing.png",
      storage: createMemoryAttachmentStorage(),
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
