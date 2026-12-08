import { makeStyles, tokens } from "@fluentui/react-components";
import { useDisplay, useT } from "../../app/display.tsx";
import { sessionsMessages } from "./messages.ts";

const useStyles = makeStyles({
  bar: {
    display: "flex",
    gap: "2px",
    height: "10px",
    borderRadius: tokens.borderRadiusSmall,
    overflow: "hidden",
  },
  active: { backgroundColor: tokens.colorBrandBackground },
  idle: { backgroundColor: tokens.colorBrandStroke2 },
  away: { backgroundColor: tokens.colorNeutralStroke1 },
});

/** How a session's length splits into active, idle and away-from-the-browser time (shares, not a timeline). */
export function activityShares(session: {
  start: number;
  end: number;
  foregroundMs: number;
  activeMs: number;
}) {
  const active = Math.max(0, session.activeMs);
  const idle = Math.max(0, session.foregroundMs - active);
  const away = Math.max(0, session.end - session.start - session.foregroundMs);
  return { active, idle, away };
}

export function ActivityBar(props: {
  start: number;
  end: number;
  foregroundMs: number;
  activeMs: number;
}) {
  const t = useT(sessionsMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const shares = activityShares(props);
  const parts = (["active", "idle", "away"] as const).filter((k) => shares[k] > 0);
  return (
    <div
      className={styles.bar}
      role="img"
      aria-label={t("sessions.bar", {
        active: format.duration(shares.active),
        idle: format.duration(shares.idle),
        away: format.duration(shares.away),
      })}
    >
      {parts.map((k) => (
        <span key={k} className={styles[k]} style={{ flexGrow: shares[k] }} />
      ))}
    </div>
  );
}
