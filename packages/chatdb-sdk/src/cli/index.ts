import { parseArgs } from "node:util";
import { ChatDB } from "../chatdb.js";
import { VERSION } from "../version.js";
import { resolveConfig } from "./config.js";
import { printHelp, printTable } from "./output.js";
import { startRepl } from "./repl.js";

async function runChatCli(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      database: { type: "string", short: "d" },
      demo: { type: "boolean" },
      llm: { type: "string", short: "l" },
      "api-key": { type: "string", short: "k" },
      provider: { type: "string", short: "p" },
      model: { type: "string", short: "m" },
      schema: { type: "string", short: "s" },
      query: { type: "string", short: "q" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    strict: false,
  });

  if (values.help) {
    printHelp();
    return;
  }
  if (values.version) {
    console.log(`@tiveor/chatdb v${VERSION}`);
    return;
  }
  if (values.demo) {
    const { ensureDemoDatabase } = await import("../demo/index.js");
    values.database = await ensureDemoDatabase();
  }

  const config = resolveConfig(values as Record<string, string | boolean | undefined>);

  if (values.query) {
    const db = new ChatDB(config);
    try {
      const result = await db.query(values.query as string);
      if (values.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`\nSQL: ${result.sql}\n`);
        console.log(result.explanation + "\n");
        printTable(result);
        console.log(`${result.rowCount} rows | ${result.chartType}`);
      }
    } catch (err: any) {
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
    } finally {
      await db.close();
    }
    return;
  }

  console.log(`@tiveor/chatdb v${VERSION} - Chat with your database`);
  await startRepl(config);
}

const argv = process.argv.slice(2);
if (argv[0] === "mcp") {
  const { runMcpCli } = await import("../mcp/cli.js");
  await runMcpCli(argv.slice(1));
} else {
  await runChatCli(argv);
}
