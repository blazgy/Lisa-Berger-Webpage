// Usage: npm run set-password -- production            (or: staging)
//        npm run set-password -- production --check    only tests a password, changes nothing
//
// Sets the dashboard password of a deployed environment in one go and proves that it works:
//   1. asks for the new password twice (nothing is shown while typing),
//   2. stores its hash as the ADMIN_PASSWORD_HASH secret with wrangler,
//   3. logs in to the deployed dashboard with the password that was typed.
// The password and the hash are never printed or written to disk.
import { spawn } from "node:child_process";
import { webcrypto as crypto } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { readFileSync } from "node:fs";
import https from "node:https";
import { createInterface } from "node:readline";

const envName = process.argv[2];
const checkOnly = process.argv.includes("--check");
if (envName !== "production" && envName !== "staging") {
  console.error("Bitte die Umgebung angeben: production oder staging");
  process.exit(1);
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

const config = JSON.parse(stripJsonComments(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")));
const baseUrl = config.env[envName].vars.PUBLIC_BASE_URL.replace(/\/$/, "");

const b64url = (b) => Buffer.from(b).toString("base64url");

async function hash(password, iterations = 100_000) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return `pbkdf2$${iterations}$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

/** Asks a question on the terminal without showing what is typed. */
function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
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

function storeSecret(value) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "secret", "put", "ADMIN_PASSWORD_HASH", "--env", envName], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`wrangler endete mit Code ${code}`))));
    child.stdin.end(value);
  });
}

/** HTTPS request to the site, optionally to a fixed IP address (still with the right host name). */
function request(path, { method = "GET", body, ip } = {}) {
  const url = new URL(baseUrl + path);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: ip ?? url.hostname,
        servername: url.hostname,
        port: 443,
        path: url.pathname,
        method,
        headers: { host: url.hostname, origin: baseUrl, ...(body ? { "content-type": "application/json" } : {}) },
        timeout: 15_000,
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("Zeitüberschreitung")));
    req.on("error", reject);
    req.end(body);
  });
}

async function isBookingWorker(ip) {
  try {
    const res = await request("/api/config", { ip });
    return res.status === 200 && JSON.parse(res.text).environment === envName;
  } catch {
    return false;
  }
}

/**
 * Finds a way to reach the deployed Worker. Right after a DNS change this computer may still be
 * sent to the previous server; public resolvers that already know the new address help then.
 * Returns undefined for "use normal DNS", an IP address, or null if the Worker cannot be reached.
 */
async function findWorker() {
  if (await isBookingWorker()) return undefined;
  const host = new URL(baseUrl).hostname;
  for (const server of ["8.8.8.8", "1.1.1.1", "9.9.9.9"]) {
    try {
      const resolver = new Resolver({ timeout: 5000 });
      resolver.setServers([server]);
      for (const ip of await resolver.resolve4(host)) {
        if (await isBookingWorker(ip)) return ip;
      }
    } catch {
      // try the next resolver
    }
  }
  return null;
}

async function tryLogin(password, ip) {
  const res = await request("/api/admin/login", { method: "POST", body: JSON.stringify({ password }), ip });
  return res.status;
}

if (!process.stdin.isTTY) {
  console.error("Bitte direkt im Terminal ausführen (das Passwort wird abgefragt).");
  process.exit(1);
}

if (checkOnly) {
  const ip = await findWorker();
  if (ip === null) {
    console.error(`Die neue Website ist von diesem Computer aus gerade nicht erreichbar (${baseUrl}). Bitte später erneut versuchen.`);
    process.exit(2);
  }
  const password = await askHidden("Passwort prüfen: ");
  const status = await tryLogin(password, ip);
  if (status === 200) console.error("Geprüft: Dieses Passwort funktioniert.");
  else if (status === 401) console.error("Dieses Passwort wird abgelehnt (nicht korrekt).");
  else if (status === 429) console.error("Zu viele Anmeldeversuche. Bitte eine Minute warten.");
  else console.error(`Unerwartete Antwort (Status ${status}).`);
  process.exit(status === 200 ? 0 : 2);
}

console.error(`Neues Dashboard-Passwort für ${envName} (${baseUrl})`);
const first = await askHidden("Neues Passwort: ");
if (first.length < 12) {
  console.error("Bitte mindestens 12 Zeichen verwenden. Es wurde nichts geändert.");
  process.exit(1);
}
const second = await askHidden("Passwort wiederholen: ");
if (first !== second) {
  console.error("Die beiden Eingaben stimmen nicht überein. Es wurde nichts geändert.");
  process.exit(1);
}

await storeSecret(await hash(first));

// The new secret is live within seconds; a few spaced attempts stay below the login rate limit.
const ip = await findWorker();
if (ip === null) {
  console.error(`\nDas Passwort ist gespeichert. Die Test-Anmeldung war nicht möglich, weil die neue Website von diesem Computer aus gerade nicht erreichbar ist. Später prüfen mit: npm run set-password -- ${envName} --check`);
  process.exit(2);
}
let status = 0;
for (let attempt = 1; attempt <= 3; attempt++) {
  await new Promise((r) => setTimeout(r, 4000));
  status = await tryLogin(first, ip);
  if (status === 200) break;
}
if (status === 200) {
  console.error(`\nGeprüft: Die Anmeldung auf ${baseUrl}/admin.html funktioniert mit dem neuen Passwort.`);
} else if (status === 429) {
  console.error("\nDas Passwort ist gespeichert, aber die Prüfung wurde gebremst (zu viele Anmeldeversuche). Bitte in einer Minute im Browser anmelden.");
  process.exit(2);
} else {
  console.error(`\nDas Passwort ist gespeichert, aber die Test-Anmeldung wurde abgelehnt (Status ${status}).`);
  process.exit(2);
}
