// Creates or updates an HTML widget in a session and opens it beside the chat/terminal (`pi_widget` on the bridge).

import { reportError, type SessionId, type WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { type WidgetId, WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { makeThing, type ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { ShowWidget } from "./contract.ts";
import { agentLauncherPlugin } from "./plugin.ts";

export type WidgetInput = {
	readonly name?: string;
	readonly html: string;
	readonly widget?: string;
	readonly open: boolean;
};

export type WidgetOutput = {
	readonly widget: string;
	readonly version: number;
	readonly opened: boolean;
};

/** Creates a new widget or writes a new version of `widget` in `session`, then opens it beside the session if `open`. */
export async function publishWidget(
	runtime: { readonly value: ServerRuntime },
	session: SessionId,
	input: WidgetInput,
	ctx: Parameters<ServerRuntime["host"]["root"]>[1],
): Promise<WidgetOutput> {
	return runtime.value.host.root(async (root) => {
		const workspace = session as WorkspaceId;
		let widgetId: WidgetId;
		let version: number;
		if (input.widget !== undefined) {
			widgetId = input.widget as WidgetId;
			const held = withTicks(await root.get(WidgetKind.contract, { workspace, thing: widgetId }), "write");
			if (held === undefined) throw new Error(`widget ${widgetId} cannot be written in this session`);
			version = await held.writeVersion({ html: input.html }, root);
		} else {
			const name = input.name?.trim() || "Widget";
			const things = await root.get(Things, {});
			const made = await makeThing(
				things,
				WidgetKind,
				{
					workspace,
					name,
					input: { html: input.html },
					by: { kind: "plugin", plugin: agentLauncherPlugin.name },
				},
				root,
			);
			widgetId = made.thing;
			version = 1;
		}

		let opened = false;
		if (input.open) {
			try {
				await (await root.get(ShowWidget, { session })).show({ thing: widgetId }, root);
				opened = true;
			} catch (error) {
				reportError("agent launcher: widget could not be opened", error);
				opened = false;
			}
		}
		return { widget: widgetId, version, opened };
	}, ctx);
}
