import { CopilotClient } from "@github/copilot-sdk";

export function createClient(token: string) {
  return new CopilotClient({ gitHubToken: token, useLoggedInUser: false });
}
