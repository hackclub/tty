// the same HCB card-grant csv Embassy's buildGrantCsv makes: same header, cells, grouping and checks
export const GRANT_CSV_HEADER = [
  "email",
  "amount_cents",
  "purpose",
  "instructions",
  "one_time_use",
  "pre_authorization_required",
  "invite_message",
  "merchant_lock",
  "category_lock",
  "keyword_lock",
  "banned_merchants",
  "banned_categories",
];
export const GRANT_INSTRUCTIONS = "if anything goes wrong, ask in #tty";
export const GRANT_INVITE_MESSAGE = "Hack Club tty prize grant";

const PURPOSE_LIMIT = 30;
const formulaLead = () => /^(?:\s*[=+\-@]|[\t\r\n])/;
const emailShape = () => /^[\w.+-]+@[\w-]+\.[\w.-]+$/;

export function csvCell(value) {
  const guarded = formulaLead().test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

export function purposeForGrantItem(name) {
  let purpose = name
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/^\$\d+(?:\.\d+)?\s+/, "")
    .replace(/^\d+\$\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (purpose.length === 0) purpose = name;
  return purpose.slice(0, PURPOSE_LIMIT);
}

export function grantCents({ valueCents, quantity, perKind, perDollars }) {
  return perKind === "dollar" ? perDollars * 100 * quantity : valueCents;
}

// orders: [{id, email, prizeName, quantity, valueCents, perKind, perDollars}] oldest first
export function groupGrants(orders) {
  const grouped = new Map();
  for (const order of orders) {
    const purpose = purposeForGrantItem(order.prizeName);
    const email = order.email ?? "";
    const key = `${email}\u0000${purpose}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.amountCents += grantCents(order);
      existing.quantity += order.quantity;
      existing.orderIds.push(order.id);
    } else {
      grouped.set(key, { email, amountCents: grantCents(order), purpose, quantity: order.quantity, orderIds: [order.id] });
    }
  }
  return [...grouped.values()];
}

// issues never carry the email itself
export function grantIssues(rows) {
  const issues = [];
  for (const [index, row] of rows.entries()) {
    const where = `Row ${index + 1} (${row.orderIds.join(", ")})`;
    if (!emailShape().test(row.email)) issues.push(`${where}: invalid email.`);
    if (!Number.isInteger(row.amountCents) || row.amountCents <= 0) issues.push(`${where}: missing or invalid grant amount.`);
    if (row.purpose.length === 0) issues.push(`${where}: could not build a purpose.`);
  }
  return issues;
}

export function grantCsv(rows) {
  const lines = [GRANT_CSV_HEADER.join(",")];
  for (const row of rows) {
    const cells = [row.email, String(row.amountCents), row.purpose, GRANT_INSTRUCTIONS, "false", "true", GRANT_INVITE_MESSAGE, "", "", "", "", ""];
    lines.push(cells.map(csvCell).join(","));
  }
  return lines.join("\r\n");
}
