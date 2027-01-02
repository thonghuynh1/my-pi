// The way to the Rex server on Pi's computer: each WebSocket rides on `rex __internal dial-stdio`, which connects
// standard input and output to the server as the account Pi runs as (a plain connection to its named pipe is turned
// away). The control connection speaks `rex.control.v1`: a hello, then requests answered by id and server push events.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { WebSocket } from "@earendil-works/pi-roam/v1/server";

/** The newest control API this plugin was written for. */
const API_REVISION = 69;
/** How long a request may take before it fails. */
const CALL_MS = 15_000;

/** The `rex` program: `REX_BIN`, else the Windows install's, else the PATH's. */
export function rexProgram(): string {
	const named = process.env.REX_BIN;
	if (named !== undefined && named !== "") return named;
	const local = process.env.LOCALAPPDATA;
	if (process.platform === "win32" && local !== undefined) {
		const file = join(local, "Superlogical", "Rex", "bin", "rex.exe");
		if (existsSync(file)) return file;
	}
	return "rex";
}

/** A WebSocket to `path` on the Rex server, with `protocol`. */
export function rexSocket(path: string, protocol: string): WebSocket {
	const child = spawn(rexProgram(), ["__internal", "dial-stdio"], {
		stdio: ["pipe", "pipe", "ignore"],
		windowsHide: true,
	});
	const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
	// `ws` treats its connection as a socket: these are no-ops on a pipe.
	const socketLike = stream as unknown as Record<string, unknown>;
	for (const name of ["setTimeout", "setNoDelay", "setKeepAlive", "ref", "unref"]) socketLike[name] = () => stream;
	stream.on("error", () => undefined);
	child.on("error", () => stream.destroy());
	const socket = new WebSocket(`ws://rex${path}`, protocol, {
		createConnection: () => stream as never,
		perMessageDeflate: false,
	});
	let ended = false;
	const end = () => {
		if (ended) return;
		ended = true;
		// Let any WS close(1000) frame flush through dial-stdio before terminating the helper process so Rex ends the stream cleanly.
		try {
			child.stdin.end();
		} catch {
			// Already ended.
		}
		setTimeout(() => {
			if (child.exitCode === null) child.kill();
		}, 100).unref();
	};
	socket.on("close", end);
	socket.on("error", end);
	return socket;
}

/** A failure the Rex server answered, with its code. */
export class RexError extends Error {
	readonly code: string;
	constructor(method: string, code: string, message: string) {
		super(`agent launcher: Rex ${method}: ${message}`);
		this.code = code;
	}
}

/** A push event sent by the Rex server on the control connection. */
export type RexEvent = {
	readonly event: string;
	readonly sessionId?: string;
	readonly payload: Readonly<Record<string, unknown>>;
};

/** What the server said of a failed request, before the method is named. */
type Refusal = { readonly code: string; readonly message: string };

type Pending = { readonly resolve: (value: unknown) => void; readonly reject: (refusal: Refusal) => void };

/** A control connection to the Rex server. */
export class RexControl {
	readonly #socket: WebSocket;
	readonly #pending = new Map<string, Pending>();
	readonly #eventListeners = new Set<(event: RexEvent) => void>();
	readonly #closeListeners = new Set<() => void>();
	/** The server-assigned client ID from the welcome handshake (`client:<uuid>`). */
	readonly clientId: string | undefined;
	#next = 0;
	#closed = false;

	private constructor(socket: WebSocket, clientId: string | undefined) {
		this.#socket = socket;
		this.clientId = clientId;
		socket.on("message", (data: unknown, binary: boolean) => {
			if (binary) return;
			let message: {
				type?: unknown;
				id?: unknown;
				event?: unknown;
				session_id?: unknown;
				payload?: unknown;
				result?: unknown;
				error?: unknown;
			};
			try {
				message = JSON.parse(String(data));
			} catch {
				return;
			}
			if (message.type === "event" && typeof message.event === "string") {
				const payload =
					typeof message.payload === "object" && message.payload !== null
						? (message.payload as Readonly<Record<string, unknown>>)
						: {};
				const evt: RexEvent = {
					event: message.event,
					...(typeof message.session_id === "string" ? { sessionId: message.session_id } : {}),
					payload,
				};
				for (const listener of this.#eventListeners) {
					try {
						listener(evt);
					} catch {
						// Isolate listener errors from the control dispatch loop.
					}
				}
				return;
			}
			if (message.type !== "response" || typeof message.id !== "string") return;
			const pending = this.#pending.get(message.id);
			if (pending === undefined) return;
			this.#pending.delete(message.id);
			const error = message.error as { code?: unknown; message?: unknown } | undefined;
			if (error !== undefined && error !== null)
				pending.reject({ code: String(error.code ?? "failed"), message: String(error.message ?? "failed") });
			else pending.resolve(message.payload ?? message.result ?? {});
		});
		socket.on("close", () => this.#fail());
		socket.on("error", () => this.#fail());
	}

	/** Opens a control connection, named `name` among the server's clients. */
	static async open(name: string): Promise<RexControl> {
		const socket = rexSocket("/api/control", "rex.control.v1");
		await new Promise<void>((resolve, reject) => {
			socket.once("open", () => resolve());
			socket.once("error", (error: Error) =>
				reject(new Error(`agent launcher: Rex can't be reached (${error.message})`)),
			);
			socket.once("close", () => reject(new Error("agent launcher: Rex can't be reached")));
		});
		const welcome = new Promise<string | undefined>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("agent launcher: Rex sent no welcome")), CALL_MS);
			socket.once("message", (data: unknown) => {
				clearTimeout(timer);
				const message = JSON.parse(String(data)) as { type?: unknown; client?: { id?: unknown } };
				if (message.type === "welcome") {
					resolve(typeof message.client?.id === "string" ? message.client.id : undefined);
				} else {
					reject(new Error("agent launcher: Rex sent no welcome"));
				}
			});
		});
		socket.send(
			JSON.stringify({
				type: "hello",
				api_revision: API_REVISION,
				api_min_revision: 0,
				client: { kind: "other", name, version: "0.2.0" },
			}),
		);
		const clientId = await welcome;
		return new RexControl(socket, clientId);
	}

	get closed(): boolean {
		return this.#closed;
	}

	/** Subscribes to server push events on this control connection. Returns an unsubscribe function. */
	onEvent(listener: (event: RexEvent) => void): () => void {
		this.#eventListeners.add(listener);
		return () => {
			this.#eventListeners.delete(listener);
		};
	}

	/** Subscribes to connection closure. Fires immediately if already closed. */
	onClose(listener: () => void): () => void {
		if (this.#closed) {
			listener();
			return () => undefined;
		}
		this.#closeListeners.add(listener);
		return () => {
			this.#closeListeners.delete(listener);
		};
	}

	/** Calls `method`; its result, or a `RexError`. */
	call<T = Record<string, unknown>>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
		if (this.#closed) return Promise.reject(new Error("agent launcher: the connection to Rex is closed"));
		const id = String(++this.#next);
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(new RexError(method, "timeout", "no answer"));
			}, CALL_MS);
			this.#pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value as T);
				},
				reject: ({ code, message }) => {
					clearTimeout(timer);
					reject(new RexError(method, code, message));
				},
			});
			this.#socket.send(JSON.stringify({ type: "request", id, method, payload }));
		});
	}

	close(): void {
		this.#socket.close();
		this.#fail();
	}

	#fail(): void {
		if (this.#closed) return;
		this.#closed = true;
		for (const pending of this.#pending.values())
			pending.reject({ code: "closed", message: "the connection closed" });
		this.#pending.clear();
		for (const listener of this.#closeListeners) {
			try {
				listener();
			} catch {
				// Ignore listener failure on teardown.
			}
		}
		this.#closeListeners.clear();
		this.#eventListeners.clear();
	}
}
