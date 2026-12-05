// Usage: npm run set-mail -- production            (or: staging)
//        npm run set-mail -- production --check    only tests a login, changes nothing
//
// Sets the mailbox login the booking system sends its e-mails with (secrets SMTP_USER and
// SMTP_PASSWORD). The login is tried at the mail server first; it is stored only if the mail
// server accepts it. The password is never printed or written to disk.
import { ask, askHidden, checkSmtpLogin, environmentVars, storeSecret } from "./password-lib.mjs";

const envName = process.argv[2];
const checkOnly = process.argv.includes("--check");
if (envName !== "production" && envName !== "staging") {
  console.error("Bitte die Umgebung angeben: production oder staging");
  process.exit(1);
}
if (!process.stdin.isTTY) {
  console.error("Bitte direkt im Terminal ausführen (das Passwort wird abgefragt).");
  process.exit(1);
}

const vars = environmentVars(envName);
const host = vars.SMTP_HOST;
const port = Number(vars.SMTP_PORT || 465);
if (port !== 465) {
  console.error(`Dieses Werkzeug prüft nur Port 465 (eingestellt ist ${port}).`);
  process.exit(1);
}

console.error(`Postfach-Anmeldung für ${envName} (Mailserver ${host})`);
console.error("Das sind die Zugangsdaten des Postfachs bei netcup, mit denen man sich auch im Webmail anmeldet.");
const user = (await ask(`Benutzername [Eingabetaste = ${vars.MAIL_FROM}]: `)) || vars.MAIL_FROM;
const password = await askHidden("Passwort des Postfachs: ");
if (!password) {
  console.error("Kein Passwort eingegeben. Es wurde nichts geändert.");
  process.exit(1);
}

let result;
try {
  result = await checkSmtpLogin(host, port, user, password);
} catch (err) {
  console.error(`Der Mailserver ist von diesem Computer aus nicht erreichbar (${err.message}). Es wurde nichts geändert.`);
  process.exit(2);
}
if (!result.ok) {
  console.error(`Der Mailserver lehnt diese Anmeldung ab (Antwort ${result.code}). Es wurde nichts geändert.`);
  console.error("Bitte Benutzername und Passwort im netcup-Kundenbereich prüfen und erneut versuchen.");
  process.exit(2);
}
console.error("Geprüft: Der Mailserver nimmt diese Anmeldung an.");
if (checkOnly) process.exit(0);

await storeSecret(envName, "SMTP_USER", user);
await storeSecret(envName, "SMTP_PASSWORD", password);
console.error(
  "\nGespeichert. Wartende E-Mails werden beim nächsten automatischen Versuch verschickt (alle 10 Minuten). " +
    "Bereits fehlgeschlagene lassen sich im Dashboard unter „E-Mails“ mit „Erneut senden“ verschicken.",
);
