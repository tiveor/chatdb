declare const __CHATDB_VERSION__: string | undefined;

/** Package version, injected by tsup at build time ("dev" when running from source). */
export const VERSION: string = typeof __CHATDB_VERSION__ === "string" ? __CHATDB_VERSION__ : "dev";
