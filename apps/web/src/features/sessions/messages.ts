import type { CatalogOf } from "@hb/shared/i18n";

const en = {
  "sessions.title": "Sessions",
  "sessions.caption": {
    one: "A session is a stretch of browsing activity; a pause of more than {count} minute starts a new one.",
    other:
      "A session is a stretch of browsing activity; a pause of more than {count} minutes starts a new one.",
  },
  "sessions.listLabel": "Browsing sessions in the selected period",
  "sessions.bar": "{active} active, {idle} idle, {away} away from the browser",
  "sessions.col.duration": "Duration",
  "sessions.col.active": "Est. active time",
  "sessions.col.visits": "Visits",
  "sessions.expand": "Show visits of the session starting {start}",
  "sessions.collapse": "Hide visits of the session starting {start}",
  "sessions.empty": "No browsing sessions in this period.",
  "sessions.truncated": "Showing the latest {count} sessions.",
  "sessions.openHistory": "Open in History",
  "sessions.openHistoryLabel": "Show the visits of the session starting {start} in History",
  "sessions.visitsLabel": "Visits of the session starting {start}",
  "sessions.noVisits": "No visits started during this session.",
  "sessions.moreVisits": {
    one: "Showing the first visit.",
    other: "Showing the first {count} visits.",
  },
  "sessions.unknownDevice": "Unknown device",
  "visit.time": "Time",
  "visit.page": "Page",
  "visit.domain": "Domain",
  "visit.active": "Est. active time",
  "state.loading": "Loading sessions…",
  "state.unavailable": "Not available right now.",
} as const;

const de: CatalogOf<typeof en> = {
  "sessions.title": "Sitzungen",
  "sessions.caption": {
    one: "Eine Sitzung ist ein zusammenhängender Zeitraum mit Aktivität; eine Pause von mehr als {count} Minute beginnt eine neue.",
    other:
      "Eine Sitzung ist ein zusammenhängender Zeitraum mit Aktivität; eine Pause von mehr als {count} Minuten beginnt eine neue.",
  },
  "sessions.listLabel": "Sitzungen im gewählten Zeitraum",
  "sessions.bar": "{active} aktiv, {idle} inaktiv, {away} nicht im Browser",
  "sessions.col.duration": "Dauer",
  "sessions.col.active": "Geschätzte aktive Zeit",
  "sessions.col.visits": "Besuche",
  "sessions.expand": "Besuche der Sitzung ab {start} anzeigen",
  "sessions.collapse": "Besuche der Sitzung ab {start} ausblenden",
  "sessions.empty": "Keine Sitzungen in diesem Zeitraum.",
  "sessions.truncated": "Es werden die letzten {count} Sitzungen angezeigt.",
  "sessions.openHistory": "Im Verlauf öffnen",
  "sessions.openHistoryLabel": "Besuche der Sitzung ab {start} im Verlauf anzeigen",
  "sessions.visitsLabel": "Besuche der Sitzung ab {start}",
  "sessions.noVisits": "In dieser Sitzung hat kein Besuch begonnen.",
  "sessions.moreVisits": {
    one: "Der erste Besuch wird angezeigt.",
    other: "Die ersten {count} Besuche werden angezeigt.",
  },
  "sessions.unknownDevice": "Unbekanntes Gerät",
  "visit.time": "Zeit",
  "visit.page": "Seite",
  "visit.domain": "Domain",
  "visit.active": "Geschätzte aktive Zeit",
  "state.loading": "Sitzungen werden geladen …",
  "state.unavailable": "Derzeit nicht abrufbar.",
};

export const sessionsMessages = { en, de };
