// Usage: npm run hash-password   (prompts for the password; nothing is echoed or stored)
// Prints the value for ADMIN_PASSWORD_HASH, e.g. for .dev.vars. Also accepts the password on stdin.
// For a deployed environment use `npm run set-password -- staging|production` instead.
import { askHidden, hashPassword, MIN_PASSWORD_LENGTH } from "./password-lib.mjs";

let password = "";
if (process.stdin.isTTY) {
  password = await askHidden("Admin-Passwort: ");
} else {
  for await (const chunk of process.stdin) password += chunk;
  password = password.replace(/\r?\n$/, "");
}
if (password.length < MIN_PASSWORD_LENGTH) {
  console.error(`Bitte mindestens ${MIN_PASSWORD_LENGTH} Zeichen verwenden.`);
  process.exit(1);
}
console.log(await hashPassword(password));
