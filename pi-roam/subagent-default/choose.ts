// Which of the session's model providers the default names. The setting names a provider as pi does (`openai-codex`);
// a session's providers are things: a built-in one by its kind, a compatible endpoint by its name, or the synthetic
// Antigravity provider handled through Rex (`agent-launcher`).

import { ANTIGRAVITY_PROVIDER, isAntigravityProvider } from "./core/antigravity.ts";
import type { ModelRef } from "./core/model-ref.ts";

/** A model provider the session's agents hold. */
export type Provider = { readonly thing: string; readonly kind: string; readonly name: string };

/** Synthetic provider thing ID used in Settings' ModelPicker for Antigravity (`agy`). */
export const ANTIGRAVITY_THING = "tp.subagent-default.antigravity";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Choice = { readonly provider: string; readonly model: string; readonly thinking: (typeof LEVELS)[number] };

const BUILT_IN = "pi.providers.";
const COMPATIBLE = `${BUILT_IN}compatible`;

/**
 * The provider `named` among `held` (nearest last): its login `login` where the session has it, else the nearest;
 * undefined where the session has none.
 */
export function providerOf(named: string, held: readonly Provider[], login?: string): Provider | undefined {
	if (isAntigravityProvider(named)) {
		return { thing: ANTIGRAVITY_THING, kind: ANTIGRAVITY_THING, name: "Antigravity (Rex)" };
	}
	const logins = held.filter(({ kind }) => kind === BUILT_IN + named && kind !== COMPATIBLE);
	return (
		logins.find(({ thing }) => thing === login) ??
		logins.at(-1) ??
		held.findLast(({ kind, name }) => kind === COMPATIBLE && name === named)
	);
}

/** The level named, `medium` for none or one unknown. */
export function thinkingOf(level: string | undefined): Choice["thinking"] {
	return LEVELS.find((each) => each === level) ?? "medium";
}

/** The default as a spawn takes it; undefined where the session has no such provider (or Antigravity, which routes to Rex). */
export function choiceOf(ref: ModelRef, held: readonly Provider[]): Choice | undefined {
	if (isAntigravityProvider(ref.provider)) return undefined;
	const provider = providerOf(ref.provider, held, ref.login);
	if (provider === undefined) return undefined;
	return { provider: provider.thing, model: ref.model, thinking: thinkingOf(ref.thinking) };
}

/** How the setting names provider `thing`; undefined where it can't: another plugin's kind. */
export function nameOf(thing: string, held: readonly Provider[]): { provider: string; login?: string } | undefined {
	if (thing === ANTIGRAVITY_THING) return { provider: ANTIGRAVITY_PROVIDER };
	const found = held.find((each) => each.thing === thing);
	if (found === undefined) return undefined;
	const { kind, name } = found;
	// An endpoint's name is all that tells it: of two named alike, the nearer is meant.
	if (kind === COMPATIBLE) return providerOf(name, held)?.thing === thing ? { provider: name } : undefined;
	return kind.startsWith(BUILT_IN) ? { provider: kind.slice(BUILT_IN.length), login: thing } : undefined;
}
