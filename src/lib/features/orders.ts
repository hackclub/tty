import { accountGet, dateText, wrap } from "../account-api";
import { bold, dim, green, red, yellow } from "../ansi";
import { sanitize } from "../chat-types";
import { formatShells } from "../shells.mjs";
import type { Command } from "../shell";

type Order = {
  id: string;
  prizeName: string;
  quantity: number;
  shells: number;
  status: string;
  createdAt: string;
  statusNote?: string;
  fulfilmentNote?: string;
};

const STATUS_COLOR: Record<string, (s: string) => string> = { fulfilled: green, rejected: red, pending: yellow };

export const ordersCommand: Command = {
  name: "orders",
  help: [["hc orders", "your shop orders and their status"]],
  async run(_args, { shell }) {
    const data = await accountGet<{ orders: Order[] }>(shell, "/api/shop");
    if (!data) return;
    if (!data.orders.length) return shell.println(dim(`no orders yet, browse the prizes with ${yellow("hc prizes")}`));
    const width = Math.max(...data.orders.map((o) => sanitize(`${o.prizeName}${o.quantity > 1 ? ` x${o.quantity}` : ""}`).length));
    for (const order of data.orders) {
      const name = sanitize(`${order.prizeName}${order.quantity > 1 ? ` x${order.quantity}` : ""}`);
      const status = (STATUS_COLOR[order.status] ?? dim)(order.status.padEnd(9));
      shell.println(`  ${dim(`#${order.id}`.padEnd(6))}${bold(name.padEnd(width))}  ${status}  ${formatShells(order.shells).padEnd(12)}${dim(dateText(order.createdAt))}`);
      for (const [label, note] of [["note", order.statusNote], ["shipping", order.fulfilmentNote]] as const) {
        if (!note) continue;
        const lines = wrap(note, Math.max(20, shell.cols - 20));
        shell.println(`      ${dim(`${label}:`.padEnd(10))}${lines[0]}`);
        for (const line of lines.slice(1)) shell.println(`      ${" ".repeat(10)}${line}`);
      }
    }
  },
};
