import type { Command } from "../shell";
import { openPage } from "./guide";

export const submitCommand: Command = {
  name: "submit",
  help: [["hc submit", "submit your project in your browser"]],
  async run(_args, { shell }) {
    shell.println("submitting with Hack Club Auth and Hackatime");
    openPage(shell, "/submit");
  },
};
