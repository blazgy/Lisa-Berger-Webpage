// Shared by hash-password.mjs and set-admin-password.mjs.
import { webcrypto as crypto } from "node:crypto";
import { createInterface } from "node:readline";

export const MIN_PASSWORD_LENGTH = 12;

/** Same format the Worker verifies (src/auth.ts): pbkdf2$<iterations>$<salt>$<hash>, base64url. */
export async function hashPassword(password, iterations = 100_000) {
  const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return `pbkdf2$${iterations}$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

/**
 * Asks a question on the terminal without showing what is typed. The prompt goes to stderr, so
 * stdout stays free for a result that another command reads.
 */
export function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    // readline redraws "prompt + input" as one string: show the prompt, never the input.
    rl._writeToOutput = (text) => {
      if (text.startsWith(prompt)) process.stderr.write(prompt);
    };
    rl.question(prompt, (answer) => {
      rl.close();
      process.stderr.write("\n");
      resolve(answer);
    });
  });
}
