import { loadConfig } from "./config.js";
import { summarize } from "./commands/summarize.js";
import { extract } from "./commands/extract.js";

const commands = { summarize, extract } as const;

async function main(): Promise<void> {
  const [name, file] = process.argv.slice(2);
  if (!name || !(name in commands) || !file) {
    console.error("Usage: npm run summarize -- <path-to-filing.txt>\n       npm run extract -- <path-to-filing.txt>");
    process.exit(2);
  }
  const config = loadConfig();
  await commands[name as keyof typeof commands](file, config);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
