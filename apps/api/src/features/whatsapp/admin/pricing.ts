import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

export const pricingCategories = [
  "service",
  "utility",
  "authentication",
  "authentication_international",
  "marketing",
] as const;
export const categorySchema = Type.Union([
  Type.Literal("service"),
  Type.Literal("utility"),
  Type.Literal("authentication"),
  Type.Literal("authentication_international"),
  Type.Literal("marketing"),
]);
const pricingSchema = Type.Object({
  billable: Type.Boolean(),
  pricing_model: Type.Literal("PMP"),
  category: categorySchema,
  type: Type.Union([
    Type.Literal("regular"),
    Type.Literal("free_entry_point"),
    Type.Literal("free_customer_service"),
    Type.Literal("free_group_customer_service"),
  ]),
  subtype: Type.Optional(Type.String({ pattern: "^[a-z_]{1,32}$" })),
});

export type PricingEvidence = Static<typeof pricingSchema> & { market?: "BR" };

export function readPricing(
  value: unknown,
  recipient: unknown,
): PricingEvidence | undefined {
  if (
    !Value.Check(pricingSchema, value) ||
    value.billable !== (value.type === "regular")
  )
    return;
  const { billable, pricing_model, category, type, subtype } = value;
  return {
    billable,
    pricing_model,
    category,
    type,
    ...(subtype ? { subtype } : {}),
    ...(typeof recipient === "string" && /^55[1-9][0-9]{9,10}$/.test(recipient)
      ? { market: "BR" }
      : {}),
  };
}
