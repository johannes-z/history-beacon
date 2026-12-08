import type { CatalogOf } from "@hb/shared/i18n";

const en = {
  title: "Join with the sync code",
  description:
    "Enter the sync code from Settings › Devices on a signed-in device, or scan its QR code. You'll stay signed in on this browser.",
  code: "Sync code",
  submit: "Join",
  joining: "Signing in…",
  signIn: "Sign in with your account instead",
  fromQr: "Filled in from the QR code",
  warning:
    "The sync code works like a password: anyone who has it can see your history. Only use codes from your own server.",
  sessionNote: "This browser will appear in Settings › Web sessions.",
  "error.invalid_sync_code": "This sync code isn't valid. It may have been reset.",
  "error.rate_limited": "Too many attempts. Try again in a minute.",
  "error.bad_origin": "Open this page from the server's own address.",
  "error.validation": "Enter the 25-character sync code.",
  "error.generic": "Joining failed ({code}).",
} as const;

const de: CatalogOf<typeof en> = {
  title: "Mit dem Sync-Code beitreten",
  description:
    "Gib den Sync-Code aus Einstellungen › Geräte eines angemeldeten Geräts ein oder scanne seinen QR-Code. Du bleibst in diesem Browser angemeldet.",
  code: "Sync-Code",
  submit: "Beitreten",
  joining: "Anmeldung läuft …",
  signIn: "Stattdessen mit deinem Konto anmelden",
  fromQr: "Aus dem QR-Code übernommen",
  warning:
    "Der Sync-Code wirkt wie ein Passwort: Wer ihn hat, kann deinen Verlauf sehen. Verwende nur Codes von deinem eigenen Server.",
  sessionNote: "Dieser Browser erscheint unter Einstellungen › Web-Sitzungen.",
  "error.invalid_sync_code": "Dieser Sync-Code ist ungültig. Vielleicht wurde er zurückgesetzt.",
  "error.rate_limited": "Zu viele Versuche. Versuche es in einer Minute erneut.",
  "error.bad_origin": "Öffne diese Seite über die eigene Adresse des Servers.",
  "error.validation": "Gib den 25-stelligen Sync-Code ein.",
  "error.generic": "Beitreten fehlgeschlagen ({code}).",
};

export const joinMessages = { en, de };
