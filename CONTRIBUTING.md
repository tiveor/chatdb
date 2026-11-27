# Contributing to ChatDB

Thanks for helping. This guide gets you from clone to merged PR.

## Setup

Requirements: Node.js 22.16+ and pnpm (`corepack enable`).

```bash
git clone https://github.com/tiveor/chatdb.git
cd chatdb
pnpm install
pnpm test        # unit tests (SDK)
pnpm typecheck
pnpm build
```

Try the MCP server against the demo store:

```bash
cd packages/chatdb-sdk
pnpm build && node dist/cli/index.js mcp --demo   # speaks MCP on stdio
pnpm smoke                                          # scripted end-to-end check
```

## Layout

- `packages/chatdb-sdk` — the `@tiveor/chatdb` package: SDK, CLI and MCP server. Almost all work happens here.
- `server`, `client` — the demo web app built on the SDK.

## Tests

- Unit tests live next to the code in `src/__tests__`. New behavior needs a test.
- Postgres and MySQL integration tests run in CI. Locally they are skipped unless you set `CHATDB_TEST_PG_URL` / `CHATDB_TEST_MYSQL_URL`.
- Anything touching `src/guard` or adapter `execute()` is security-sensitive: add a test that proves the bypass you considered is blocked.

## Pull requests

1. Branch as `type/short-description` (`feat/…`, `fix/…`, `docs/…`).
2. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `feat(mcp): add …`.
3. If the change affects the published package, run `pnpm changeset` and commit the generated file.
4. CI must be green.

## Reporting security issues

Do not open a public issue for a guard bypass or data exposure. See [SECURITY.md](SECURITY.md).
