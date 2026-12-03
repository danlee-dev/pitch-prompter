import crypto from "node:crypto";

/** The page sends the passcode it got from the URL fragment; without a match nothing is served. */
export function allowed(req) {
  const want = process.env.PROMPTER_PASSCODE || "";
  const got = req.headers.get("x-pass") || "";
  if (!want || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
