import { oauthRoutes } from "./oauth.mjs";
import { mcpEndpoint } from "./server.mjs";

export const mcpRoutes = {
  "/mcp": (req, res) => mcpEndpoint(req, res),
  ...oauthRoutes,
};
