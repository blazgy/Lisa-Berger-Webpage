// Shared by hash-password.mjs, set-admin-password.mjs and set-mail-login.mjs.
import { spawn } from "node:child_process";
import { webcrypto as crypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import tls from "node:tls";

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

/** Asks a question on the terminal and shows what is typed. */
export function ask(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Removes // and block comments from JSONC without touching "https://…" inside strings. */
function stripJsonComments(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** The "vars" of one deployed environment (production or staging) from wrangler.jsonc. */
export function environmentVars(envName) {
  const config = JSON.parse(stripJsonComments(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")));
  return config.env[envName].vars;
}

/** Stores a secret with wrangler. The value goes in through stdin and is never printed. */
export function storeSecret(envName, name, value) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "secret", "put", name, "--env", envName], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`wrangler endete mit Code ${code}`))));
    child.stdin.end(value);
  });
}

/**
 * Tries a login at the mail server (SMTP over TLS, port 465) the same way the Worker does
 * (AUTH PLAIN) without sending anything. Resolves to { ok, code }; rejects if the server
 * cannot be reached.
 */
export function checkSmtpLogin(host, port, user, password) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, timeout: 15_000 });
    const fail = (err) => {
      socket.destroy();
      reject(err);
    };
    let buffer = "";
    let step = 0;
    socket.setEncoding("utf8");
    socket.on("timeout", () => fail(new Error("Zeitüberschreitung")));
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      buffer += chunk;
      // A reply is complete when its last line reads "<code> <text>" (a "-" marks more lines).
      const lines = buffer.split("\r\n");
      if (lines.pop() !== "" || !/^\d{3} /.test(lines.at(-1) ?? "")) return;
      const code = Number(lines.at(-1).slice(0, 3));
      buffer = "";
      if (step === 0) {
        if (code !== 220) return fail(new Error(`Unerwartete Begrüßung (${code})`));
        socket.write("EHLO localhost\r\n");
      } else if (step === 1) {
        if (code !== 250) return fail(new Error(`EHLO abgelehnt (${code})`));
        socket.write(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password}`, "utf8").toString("base64")}\r\n`);
      } else {
        socket.end("QUIT\r\n");
        resolve({ ok: code === 235, code });
      }
      step++;
    });
  });
}
