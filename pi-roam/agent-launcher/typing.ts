// Types a command into a terminal just opened, as its person: over the socket a terminal's view uses, attached for the
// moment it takes. The shell gets the command once it has printed its prompt and gone quiet; one that says nothing gets
// it anyway, and reads it when it is ready.

/** How long the shell is silent before it counts as ready, and the longest wait for it. */
const QUIET_MS = 700;
const READY_MS = 12_000;

/** The socket's address for `url` as `Terminals.attach` answers it: a path of the page's origin, or a whole address. */
export function socketUrl(url: string, page: { readonly protocol: string; readonly host: string }): string {
	if (/^wss?:/.test(url)) return url;
	if (/^https?:/.test(url)) return url.replace(/^http/, "ws");
	return `${page.protocol === "https:" ? "wss" : "ws"}://${page.host}${url}`;
}

/** Types `command` and Enter; rejects where the socket fails before it was sent. */
export function typeInto(url: string, command: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(socketUrl(url, location));
		socket.binaryType = "arraybuffer";
		let sent = false;
		let heard: number | undefined;
		const opened = Date.now();
		const timer = setInterval(() => {
			const now = Date.now();
			if (socket.readyState !== WebSocket.OPEN) {
				if (now - opened > READY_MS) socket.close();
				return;
			}
			const ready = heard !== undefined && now - heard > QUIET_MS;
			if (sent || !(ready || now - opened > READY_MS)) return;
			sent = true;
			socket.send(new TextEncoder().encode(`${command}\r`));
			// Closing waits for what was sent.
			socket.close();
		}, 100);
		socket.onmessage = ({ data }) => {
			if (!(data instanceof ArrayBuffer)) return;
			if (data.byteLength > 0) heard = Date.now();
			socket.send(JSON.stringify({ type: "ack", bytes: data.byteLength }));
		};
		socket.onclose = () => {
			clearInterval(timer);
			if (sent) resolve();
			else reject(new Error("the terminal's socket closed"));
		};
	});
}
