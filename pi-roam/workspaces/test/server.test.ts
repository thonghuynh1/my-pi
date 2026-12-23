// The pull requests' owner: set by an Editor, read by a Viewer who can't set it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { PullRequests } from "../contract.ts";
import { workspacesPlugin } from "../plugin.ts";
import server from "../server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
let k: KindServer<typeof PullRequests>;
beforeEach(async () => {
	k = await kindServer({ name: workspacesPlugin.name, root, server }, PullRequests, context);
});
afterEach(() => k.close());

it("lets an Editor set the owner and a Viewer only read it", async () => {
	const ann = await k.person("Ann");
	const leo = await k.person("Leo");
	const thing = await k.thingIn(k.pi);
	await k.role(k.pi, thing, { kind: "person", person: ann.person }, "editor");
	await k.role(k.pi, thing, { kind: "person", person: leo.person }, "viewer");
	await k.holding(ann, k.pi, thing, async (ref, ctx) => {
		await ref.setOwner!({ owner: "acme" }, ctx);
	});
	await k.holding(leo, k.pi, thing, async (ref, ctx) => {
		assert.equal(ref.setOwner, undefined);
		await until(ref.owner!, (owner) => owner === "acme", within("the owner", ctx));
	});
});
