// The maker of the plugin's names: each is `<name>.<short>`. It imports nothing of the plugin's, so no cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

export const workspacesPlugin = plugin("tp.workspaces");
