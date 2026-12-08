import { loadConfig } from "./config.js";
import { summarize } from "./commands/summarize.js";
import { extract } from "./commands/extract.js";
import { ask } from "./commands/ask.js";

const commands = { summarize, extract, ask } as const;

async function main(): Promise<void> {
  const [name, arg] = process.argv.slice(2);
  if (!name || !(name in commands) || !arg) {
    console.error("Usage: npm run summarize -- <path-to-filing.txt>\n       npm run extract -- <path-to-filing.txt>\n       npm run ask -- \"<question>\"");
    process.exit(2);
  }
  const config = loadConfig();
  await commands[name as keyof typeof commands](arg, config);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
