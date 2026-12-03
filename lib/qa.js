import fs from "node:fs";
import path from "node:path";

// Server only: the Q&A prep. It holds internal notes, so it lives in lib/qa.private.md, which is kept out
// of git (see .gitignore) but uploaded with `vercel --prod`. Without it the Q&A screen answers from the
// script alone.
export function loadQA() {
  try {
    return fs.readFileSync(path.join(process.cwd(), "lib", "qa.private.md"), "utf8");
  } catch {
    return "";
  }
}
