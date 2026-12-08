import {
  makeStyles,
  Menu,
  MenuButton,
  MenuItem,
  MenuItemCheckbox,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Tag,
  TagGroup,
  tokens,
} from "@fluentui/react-components";
import { Laptop20Regular } from "@fluentui/react-icons/svg/laptop";
import { keyValues, parseSearch, setKeyValues } from "@hb/shared/search";
import { BROWSERS } from "@hb/shared/telemetry";
import type { ReactElement } from "react";
import { useT } from "../../app/display.tsx";
import { historyMessages } from "./messages.ts";
import { useDevices } from "./queries.ts";

const useStyles = makeStyles({
  chips: { flexWrap: "wrap", rowGap: tokens.spacingVerticalXS },
});

type Option = { value: string; text: string };
type FilterProps = { q: string; onChange: (q: string) => void };

/** A multi-select menu over the positive terms of one search key, labelled with the current choice. */
function TermMenu(props: {
  name: string;
  label: string;
  icon?: ReactElement;
  selected: string[];
  options: Option[];
  onChange: (values: string[]) => void;
}) {
  const t = useT(historyMessages);
  // Terms typed into the search may differ in case from an option, or name no current option.
  const selected = props.selected.map(
    (value) =>
      props.options.find((o) => o.value.toLowerCase() === value.toLowerCase())?.value ?? value,
  );
  const options = [
    ...props.options,
    ...selected
      .filter((value) => !props.options.some((o) => o.value === value))
      .map((value) => ({ value, text: value })),
  ];
  const textOf = (value: string) => options.find((o) => o.value === value)?.text ?? value;
  const summary =
    selected.length === 0
      ? t("filter.all")
      : selected.length <= 2
        ? selected.map(textOf).join(", ")
        : t("select.count", { count: selected.length });
  return (
    <Menu
      checkedValues={{ [props.name]: selected }}
      onCheckedValueChange={(_, d) =>
        props.onChange(options.map((o) => o.value).filter((v) => d.checkedItems.includes(v)))
      }
    >
      <MenuTrigger disableButtonEnhancement>
        <MenuButton appearance="subtle" icon={props.icon}>
          {t("toolbar.summary", { label: props.label, value: summary })}
        </MenuButton>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {options.length === 0 ? (
            <MenuItem disabled>{t("filter.noOptions")}</MenuItem>
          ) : (
            options.map((o) => (
              <MenuItemCheckbox key={o.value} name={props.name} value={o.value}>
                {o.text}
              </MenuItemCheckbox>
            ))
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** Device and browser menus; they read and write the `device:` and `browser:` terms of `q`. */
export function FilterMenus(props: FilterProps) {
  const t = useT(historyMessages);
  const devices = useDevices();
  const { q, onChange } = props;
  return (
    <>
      <TermMenu
        name="device"
        label={t("filter.device")}
        icon={<Laptop20Regular />}
        selected={keyValues(q, "device")}
        options={(devices.data?.devices ?? []).map((d) => ({ value: d.name, text: d.name }))}
        onChange={(values) => onChange(setKeyValues(q, "device", values))}
      />
      <TermMenu
        name="browser"
        label={t("filter.browser")}
        selected={keyValues(q, "browser")}
        options={BROWSERS.map((b) => ({ value: b, text: t(`browser.${b}`) }))}
        onChange={(values) => onChange(setKeyValues(q, "browser", values))}
      />
    </>
  );
}

/** One removable chip per search term. */
export function FilterChips(props: FilterProps) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { q, onChange } = props;
  const chips = parseSearch(q).terms.map((term) => ({
    ...term,
    text: q.slice(term.start, term.end),
  }));

  const removeChip = (index: number) => {
    const chip = chips[index];
    if (chip)
      onChange(`${q.slice(0, chip.start)} ${q.slice(chip.end)}`.replace(/\s+/g, " ").trim());
  };

  if (chips.length === 0) return null;
  return (
    <TagGroup
      className={styles.chips}
      aria-label={t("filter.chips")}
      onDismiss={(_, d) => removeChip(Number(d.value))}
    >
      {chips.map((chip, i) => (
        <Tag
          key={`${chip.start}:${chip.text}`}
          value={String(i)}
          dismissible
          dismissIcon={{ "aria-label": t("filter.remove", { term: chip.text }) }}
          size="small"
          appearance={chip.negated ? "outline" : "brand"}
        >
          {chip.text}
        </Tag>
      ))}
    </TagGroup>
  );
}

/** The search's syntax errors, each with the text it refers to. */
export function SearchErrors(props: { q: string }) {
  const t = useT(historyMessages);
  const { q } = props;
  return parseSearch(q).errors.map((err) => (
    <MessageBar key={`${err.start}:${err.code}`} intent="warning">
      <MessageBarBody>
        {t("searchError.at", {
          reason: t(`searchError.${err.code}`),
          text: q.slice(err.start, err.end),
        })}
      </MessageBarBody>
    </MessageBar>
  ));
}
