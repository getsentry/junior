import * as z from "zod";

const url = z.url({ protocol: /^https?$/ });
const textField = z
  .strictObject({
    type: z.literal("string"),
    key: z.string().min(1),
    label: z.string().min(1),
    value: z.string(),
    long: z.boolean().optional(),
    format: z.literal("markdown").optional(),
    link: url.optional(),
  })
  .refine((field) => !field.format || !field.link, {
    message: "Slack string fields cannot combine format and link",
  });

const customField = z.discriminatedUnion("type", [
  textField,
  z.strictObject({
    type: z.literal("slack#/types/timestamp"),
    key: z.string().min(1),
    label: z.string().min(1),
    value: z.number().int(),
    link: url.optional(),
  }),
]);

const payload = z.strictObject({
  attributes: z.strictObject({
    title: z.strictObject({ text: z.string().min(1) }),
    display_id: z.string().optional(),
    display_type: z.string().optional(),
    product_name: z.string().optional(),
    product_icon: z
      .strictObject({ url, alt_text: z.string().min(1) })
      .optional(),
  }),
  custom_fields: z.array(customField).optional(),
  display_order: z.array(z.string()).optional(),
});
export const slackExternalRefIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Unsupported Slack external reference ID");

const entity = z.strictObject({
  external_ref: z.strictObject({
    id: slackExternalRefIdSchema,
    type: z.string().min(1).optional(),
  }),
  url,
});

export const slackEntitySchema = z.discriminatedUnion("entity_type", [
  entity.extend({
    entity_type: z.literal("slack#/entities/item"),
    entity_payload: payload.extend({ fields: z.never().optional() }),
  }),
  entity.extend({
    entity_type: z.literal("slack#/entities/task"),
    entity_payload: payload.extend({
      fields: z
        .strictObject({
          status: z.strictObject({ value: z.string() }).optional(),
        })
        .optional(),
    }),
  }),
]);

export type SlackEntity = z.output<typeof slackEntitySchema>;
export type SlackTextField = z.output<typeof textField>;

const SLACK_METADATA_MAX_BYTES = 4_000;

export function fitsSlackMetadataLimit(entities: SlackEntity[]): boolean {
  const json = JSON.stringify({ entities });
  const escapes =
    5 * (json.match(/[\u0080-\uffff]/g)?.length ?? 0) +
    (json.match(/\//g)?.length ?? 0);
  return json.length + escapes <= SLACK_METADATA_MAX_BYTES;
}
