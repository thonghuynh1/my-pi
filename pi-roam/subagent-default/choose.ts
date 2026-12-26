// Which of the session's model providers the default names. The setting names a provider as pi does (`openai-codex`);
// a session's providers are things: a built-in one by its kind, a compatible endpoint by its name.

import type { ModelRef } from "./core/model-ref.ts";

/** A model provider the session's agents hold. */
export type Provider = { readonly thing: string; readonly kind: string; readonly name: string };

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Choice = { readonly provider: string; readonly model: string; readonly thinking: (typeof LEVELS)[number] };

const BUILT_IN = "pi.providers.";
const COMPATIBLE = `${BUILT_IN}compatible`;

/** The provider `named` among `held` (nearest last: the nearest wins); undefined where the session has none. */
export function providerOf(named: string, held: readonly Provider[]): Provider | undefined {
	return (
		held.findLast(({ kind }) => kind === BUILT_IN + named && kind !== COMPATIBLE) ??
		held.findLast(({ kind, name }) => kind === COMPATIBLE && name === named)
	);
}

/** The level named, `medium` for none or one unknown. */
export function thinkingOf(level: string | undefined): Choice["thinking"] {
	return LEVELS.find((each) => each === level) ?? "medium";
}

/** The default as a spawn takes it; undefined where the session has no such provider. */
export function choiceOf(ref: ModelRef, held: readonly Provider[]): Choice | undefined {
	const provider = providerOf(ref.provider, held);
	if (provider === undefined) return undefined;
	return { provider: provider.thing, model: ref.model, thinking: thinkingOf(ref.thinking) };
}

/**
 * The name the setting gives provider `thing`; undefined where it can't name it: another plugin's kind, or a login
 * another one of its provider is nearer than.
 */
export function nameOf(thing: string, held: readonly Provider[]): string | undefined {
	const provider = held.find((each) => each.thing === thing);
	if (provider === undefined) return undefined;
	const { kind, name } = provider;
	const named = kind === COMPATIBLE ? name : kind.startsWith(BUILT_IN) ? kind.slice(BUILT_IN.length) : undefined;
	return named !== undefined && providerOf(named, held)?.thing === thing ? named : undefined;
}
