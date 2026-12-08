import {
  Button,
  Field,
  Input,
  makeStyles,
  mergeClasses,
  Menu,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  tokens,
} from "@fluentui/react-components";
import { CalendarLtr20Regular } from "@fluentui/react-icons/svg/calendar-ltr";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { isoDay } from "@hb/shared/format";
import { useDisplay, useT } from "../display.tsx";
import { shellMessages } from "../messages.ts";
import { RANGES, resolveRange, type RangeKey } from "../search.ts";

const useStyles = makeStyles({
  root: { display: "flex", gap: tokens.spacingHorizontalS, alignItems: "end", flexWrap: "wrap" },
  fill: { flex: "1 1 100%" },
  fillButton: { flexGrow: 1 },
  date: { width: "150px" },
});

/** `fill`: takes a full row, as on a phone where it sits below the search box. */
export function RangePicker(props: { fallback: RangeKey; fill?: boolean }) {
  const t = useT(shellMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  const key = search.range ?? props.fallback;
  const setSearch = (patch: { range?: RangeKey; from?: string; to?: string }) =>
    void navigate({ to: ".", search: (prev) => ({ ...prev, ...patch }) });
  const resolved = resolveRange(search, props.fallback, format.timeZone);
  // The end is exclusive (the next midnight for a custom range), so the last day shown is one ms earlier.
  const span =
    resolved.from === undefined
      ? null
      : `${format.date(resolved.from)} – ${format.date((resolved.to ?? Date.now()) - 1)}`;
  const name = t(`range.${key}`);

  return (
    <div className={mergeClasses(styles.root, props.fill && styles.fill)}>
      <Menu
        checkedValues={{ range: [key] }}
        onCheckedValueChange={(_, d) => {
          const range = RANGES.find((r) => r === d.checkedItems[0]);
          if (!range) return;
          const today = isoDay(Date.now(), format.timeZone);
          setSearch(
            range === "custom"
              ? { range, from: search.from ?? today, to: search.to ?? today }
              : { range, from: undefined, to: undefined },
          );
        }}
      >
        <MenuTrigger>
          <Button
            className={props.fill ? styles.fillButton : undefined}
            icon={<CalendarLtr20Regular />}
            aria-label={`${t("range.label")}: ${span === null ? name : `${name}, ${span}`}`}
          >
            {span ?? name}
          </Button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {RANGES.map((r) => (
              <MenuItemRadio key={r} name="range" value={r}>
                {t(`range.${r}`)}
              </MenuItemRadio>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
      {key === "custom" && (
        <>
          <Field label={t("range.from")} size="small">
            <Input
              className={styles.date}
              type="date"
              value={search.from ?? ""}
              onChange={(_, d) => setSearch({ from: d.value || undefined })}
            />
          </Field>
          <Field label={t("range.to")} size="small">
            <Input
              className={styles.date}
              type="date"
              value={search.to ?? ""}
              onChange={(_, d) => setSearch({ to: d.value || undefined })}
            />
          </Field>
        </>
      )}
    </div>
  );
}
