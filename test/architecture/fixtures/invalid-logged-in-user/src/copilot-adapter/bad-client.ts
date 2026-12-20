import { CopilotClient } from "@github/copilot-sdk";

export function badClient() {
  return new CopilotClient({ useLoggedInUser: true });
}
