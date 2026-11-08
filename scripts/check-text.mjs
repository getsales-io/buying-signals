#!/usr/bin/env node
// Writing style check for every text file in the repository: no en or em dash and no curly
// quotes. Use a hyphen, a comma, a colon or two sentences, and straight quotes.
//
// README.md is the public face of the package (GitHub and the npm page), so it gets more:
// the LinkedIn non-affiliation notice word for word as a paragraph of its own after the
// licence, the one sentence that says what GetSales is, and the one definition of a sender
// profile, each exactly as GetSales writes it everywhere else.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", "dist", ".git", "package-lock.json"]);
const FORBIDDEN_CHARACTERS = /[\u2013\u2014\u2018\u2019\u201C\u201D]/;

const DISCLAIMER =
  "GetSales is an independent product and is not affiliated with, endorsed by, or sponsored by LinkedIn Corporation. " +
  "LinkedIn and the LinkedIn logo are trademarks of LinkedIn Corporation. " +
  "Use of GetSales is at your own risk and subject to the applicable third-party platform terms.";
const WHAT_GETSALES_IS =
  "GetSales is LinkedIn and email outreach for agencies and GTM teams, in one app. " +
  "Describe who you sell to, and GetSales finds the people and their work emails, scores them and writes the first lines, " +
  "and every reply comes back to a team inbox.";
const SENDER_PROFILE = "A sender profile is the identity your team sends as, with its LinkedIn account and its mailboxes.";

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

let problems = 0;
let checked = 0;
function report(message) {
  problems += 1;
  console.error(message);
}

for await (const file of files(ROOT)) {
  const buffer = await readFile(file);
  if (buffer.includes(0)) continue;
  checked += 1;
  buffer.toString("utf8").split("\n").forEach((line, index) => {
    const match = FORBIDDEN_CHARACTERS.exec(line);
    if (match) {
      const code = match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
      report(`${path.relative(ROOT, file)}:${index + 1}: U+${code} (use a hyphen, a comma or a straight quote)`);
    }
  });
}

const readme = await readFile(path.join(ROOT, "README.md"), "utf8");
const squash = (text) => text.replace(/\s+/g, " ").trim();
const paragraphs = readme.split(/\n\s*\n/).map(squash);
const notice = paragraphs.indexOf(DISCLAIMER);
const licence = paragraphs.findIndex((paragraph) => paragraph.startsWith("## License"));
if (notice === -1) {
  report("README.md: the LinkedIn non-affiliation notice is missing, reworded, or not a paragraph of its own.");
} else if (licence === -1 || notice < licence) {
  report("README.md: the LinkedIn non-affiliation notice belongs near the end, after the License section.");
}
if (!squash(readme).includes(WHAT_GETSALES_IS)) {
  report("README.md: the fixed sentence saying what GetSales is has been reworded or removed.");
}
for (const definition of squash(readme).match(/A sender profile is [^.]*\./g) ?? []) {
  if (definition !== SENDER_PROFILE) report(`README.md: a sender profile is defined in other words: "${definition}"`);
}

if (problems > 0) {
  console.error(`${problems} problem(s) to fix.`);
  process.exit(1);
}
console.log(`OK: ${checked} text files, no en or em dashes and no curly quotes; README.md carries the notice and the fixed sentences.`);
