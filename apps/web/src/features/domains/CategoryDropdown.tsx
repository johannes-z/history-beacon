import {
  Dropdown,
  Field,
  makeStyles,
  Menu,
  MenuButton,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
} from "@fluentui/react-components";
import { useT } from "../../app/display.tsx";
import { domainsMessages } from "./messages.ts";
import { useAssignCategory, type Category } from "./queries.ts";
import { errorCode } from "../../app/shell/PageError.tsx";

const NONE = "none";

// Fluent's default minimum width (250px) overflows a table cell.
const useStyles = makeStyles({ dropdown: { minWidth: "160px", maxWidth: "100%" } });

/** The category shown while a change is saving; `undefined` while it is still loading. */
export function useCategoryChoice(
  domain: string,
  current: Category | null | undefined,
  categories: readonly Category[],
) {
  const assign = useAssignCategory();
  const pendingId = assign.isPending ? assign.variables.categoryId : undefined;
  const selected =
    pendingId !== undefined ? (categories.find((c) => c.id === pendingId) ?? null) : current;
  const choose = (optionValue: string | undefined) => {
    const categoryId = optionValue === NONE ? null : Number(optionValue);
    if (categoryId !== (selected?.id ?? null)) assign.mutate({ domain, categoryId });
  };
  const value = selected === undefined ? undefined : selected ? String(selected.id) : NONE;
  return { assign, selected, value, choose };
}

/** Assigns a category manually; `current` undefined means the category is still loading. */
export function CategoryDropdown(props: {
  domain: string;
  current: Category | null | undefined;
  categories: readonly Category[];
}) {
  const t = useT(domainsMessages);
  const styles = useStyles();
  const { assign, selected, value, choose } = useCategoryChoice(
    props.domain,
    props.current,
    props.categories,
  );
  return (
    <Field
      validationState={assign.error ? "error" : "none"}
      validationMessage={
        assign.error ? t("category.saveError", { code: errorCode(assign.error) }) : undefined
      }
    >
      <Dropdown
        className={styles.dropdown}
        size="small"
        appearance="underline"
        aria-label={t("category.label", { domain: props.domain })}
        disabled={selected === undefined || assign.isPending}
        value={selected === undefined ? "" : (selected?.name ?? t("category.none"))}
        selectedOptions={value === undefined ? [] : [value]}
        onOptionSelect={(_, d) => choose(d.optionValue)}
      >
        <Option value={NONE}>{t("category.none")}</Option>
        {props.categories.map((c) => (
          <Option key={c.id} value={String(c.id)}>
            {c.name}
          </Option>
        ))}
      </Dropdown>
    </Field>
  );
}

/** "Change category" button with the categories as radio items, for the domain page header. */
export function CategoryMenu(props: {
  choice: ReturnType<typeof useCategoryChoice>;
  categories: readonly Category[];
}) {
  const t = useT(domainsMessages);
  const { assign, selected, value, choose } = props.choice;
  return (
    <Menu
      checkedValues={{ category: value === undefined ? [] : [value] }}
      onCheckedValueChange={(_, d) => choose(d.checkedItems[0])}
    >
      <MenuTrigger disableButtonEnhancement>
        <MenuButton disabled={selected === undefined || assign.isPending}>
          {t("category.change")}
        </MenuButton>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItemRadio name="category" value={NONE}>
            {t("category.none")}
          </MenuItemRadio>
          {props.categories.map((c) => (
            <MenuItemRadio key={c.id} name="category" value={String(c.id)}>
              {c.name}
            </MenuItemRadio>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
