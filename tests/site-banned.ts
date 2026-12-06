import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

/** Words that belong to the hosted service, which no longer exists. */
export const BANNED =
  /\bcredits?\b|\bcloud\b|\bfree videos\b|\bon us\b|\btop.?ups?\b|\$\d|\baccounts?\b|\bsign(ed)? in\b|\bpropelauth\b|\bstripe\b|fly\.io|\btigris\b/i;

const TEXT = new Set([".ts", ".tsx", ".css", ".html", ".txt", ".xml", ".json", ".js", ".svg", ".md"]);

function walk(dir: string, skip: (path: string) => boolean, out: string[] = []): string[] {
  if (!statSync(dir).isDirectory()) {
    if (TEXT.has(extname(dir))) out.push(dir);
    return out;
  }
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (skip(path)) continue;
    if (statSync(path).isDirectory()) walk(path, skip, out);
    else if (TEXT.has(extname(path))) out.push(path);
  }
  return out;
}

/** "file:line: text" for each line of a text file under `paths` (files or directories) that matches BANNED. */
export function offendingLines(
  paths: string[],
  skip: (path: string) => boolean = () => false,
  root = process.cwd(),
): string[] {
  const found: string[] = [];
  for (const dir of paths) {
    for (const file of walk(dir, skip)) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (BANNED.test(line)) found.push(`${relative(root, file)}:${i + 1}: ${line.trim()}`);
        });
    }
  }
  return found;
}
