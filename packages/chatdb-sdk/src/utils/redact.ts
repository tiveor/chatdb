const MASK = "***";

interface Credentials {
  /** Index in the URL where the userinfo starts (just past "://"). */
  start: number;
  /** Index of the "@" that ends the userinfo. */
  at: number;
  user: string;
  password: string | null;
}

/**
 * Locate the userinfo of a connection URL. Passwords are often pasted without percent-encoding,
 * so "/", "?", "#" and "@" may appear inside them and the WHATWG URL parser either fails or reads
 * part of the password as the host or path. The userinfo is therefore taken to end at the LAST
 * "@" of the string. That over-redacts a URL whose query string holds an "@", which is the safe
 * side for logs.
 */
function findCredentials(url: string): Credentials | null {
  const scheme = url.indexOf("://");
  if (scheme === -1) return null;
  const start = scheme + 3;
  const at = url.lastIndexOf("@");
  if (at < start) return null;
  const userinfo = url.slice(start, at);
  const colon = userinfo.indexOf(":");
  if (colon === -1) return { start, at, user: userinfo, password: null };
  return { start, at, user: userinfo.slice(0, colon), password: userinfo.slice(colon + 1) };
}

/**
 * Hide the password in a database URL: "postgresql://alice:secret@host/db" becomes
 * "postgresql://alice:***@host/db". Paths and URLs without a password are returned unchanged.
 */
export function redactUrl(url: string): string {
  const creds = findCredentials(url);
  if (!creds || creds.password === null) return url;
  // A user part with URL delimiters means the "@" is not where it seems: hide all of it.
  const user = /[/?#]/.test(creds.user) ? MASK : creds.user;
  const userinfo = user === MASK ? MASK : `${user}:${MASK}`;
  return `${url.slice(0, creds.start)}${userinfo}${url.slice(creds.at)}`;
}

/**
 * Remove a URL's secrets from free text, such as a driver error message: the raw URL, its
 * replaced by its redacted form, and the password itself (raw and percent-decoded).
 */
export function redactSecrets(text: string, url: string): string {
  let out = text.split(url).join(redactUrl(url));
  const creds = findCredentials(url);
  if (creds?.password) {
    const variants = new Set([creds.password]);
    try {
      variants.add(decodeURIComponent(creds.password));
    } catch {
      // Malformed percent-encoding: the raw form is enough.
    }
    for (const secret of variants) {
      // Very short passwords would mask unrelated text; the URL itself is already handled.
      if (secret.length >= 3) out = out.split(secret).join(MASK);
    }
  }
  return out;
}
