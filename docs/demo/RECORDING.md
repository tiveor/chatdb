# Recording the README demo

Target: a 20-30 s GIF of Claude Code answering a real question against the demo store.

1. Fresh terminal, 110x30, dark theme, font size 16.
2. `claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo` (do this before recording).
3. Start recording (e.g. `asciinema rec demo.cast`, or a screen recorder at 2x).
4. In Claude Code, ask: `Why did revenue drop in March 2026? Check by region.`
5. Let it call list_tables, describe_table and run_sql a few times and give the answer (West region, shipping-delay refunds).
6. Stop. Convert with `agg demo.cast demo.gif --speed 1.5` (asciinema) or trim the screen recording and export as GIF under 5 MB.
7. Replace `demo.gif` at the repo root.

## CLI help GIF

`docs/demo/cli.tape` is a [VHS](https://github.com/charmbracelet/vhs) script that records `chatdb mcp --help`. From the repo root:

```bash
vhs docs/demo/cli.tape
```

It writes `docs/demo/cli-mcp-help.gif`.
