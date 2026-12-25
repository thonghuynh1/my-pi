// A socket's address from what an attach answers: a path of the page's origin, or a whole address.

/** The socket's address for `url`, on `page`'s origin where `url` is a path. */
export function socketUrl(url: string, page: { readonly protocol: string; readonly host: string }): string {
	if (/^wss?:/.test(url)) return url;
	if (/^https?:/.test(url)) return url.replace(/^http/, "ws");
	return `${page.protocol === "https:" ? "wss" : "ws"}://${page.host}${url}`;
}
