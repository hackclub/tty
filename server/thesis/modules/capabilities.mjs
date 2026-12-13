import { REGIONS } from "../../../src/lib/regions.mjs";
import { declaredModules } from "../admin-api.mjs";

export const PII_FIELDS = ["name", "email", "phone", "address", "age_years"];

export default [
  {
    method: "GET",
    pattern: "/capabilities",
    module: "capabilities",
    action: "get",
    anyRole: true,
    async handler() {
      return {
        program: "tty",
        name: "TTY",
        contract_version: "1.2",
        currency: { unit: "shells", label: "shells", precision: 2, usd_per_unit_cents: 100 },
        regions: REGIONS.map(({ code, label }) => ({ code, label })),
        pii_fields: PII_FIELDS,
        modules: await declaredModules(),
      };
    },
  },
];
