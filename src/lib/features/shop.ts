import type { Command } from "../shell";
import { openPage } from "./guide";

export const shopCommand: Command = {
  name: "shop",
  help: [["hc shop", "open the prize shop in your browser"]],
  async run(_args, { shell }) {
    openPage(shell, "/shop/public");
  },
};
