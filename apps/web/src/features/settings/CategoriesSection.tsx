import {
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  makeStyles,
  Option,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  tokens,
} from "@fluentui/react-components";
import { Add20Regular } from "@fluentui/react-icons/svg/add";
import { Delete20Regular } from "@fluentui/react-icons/svg/delete";
import { Edit20Regular } from "@fluentui/react-icons/svg/edit";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { api, unwrap } from "../../app/api.ts";
import { useT } from "../../app/display.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { settingsMessages } from "./messages.ts";
import {
  ConfirmDialog,
  ErrorBar,
  QueryView,
  SettingsCard,
  useAction,
  useSettingsStyles,
} from "./ui.tsx";
import { SkeletonCard } from "../../components/Skeletons.tsx";
import { useTableStyles } from "../../components/table.ts";
import { TableScroll, useVirtualTable, type TableColumn } from "../../components/VirtualTable.tsx";

const PALETTE = [
  { key: "blue", hex: "#0f6cbd" },
  { key: "teal", hex: "#038387" },
  { key: "green", hex: "#107c10" },
  { key: "yellow", hex: "#c19c00" },
  { key: "orange", hex: "#da3b01" },
  { key: "red", hex: "#d13438" },
  { key: "pink", hex: "#e43ba6" },
  { key: "purple", hex: "#8764b8" },
  { key: "brown", hex: "#8e562e" },
  { key: "gray", hex: "#69797e" },
] as const;
const RULE_KINDS = ["domain", "suffix", "pattern"] as const;
type RuleKind = (typeof RULE_KINDS)[number];

const fetchCategories = () => unwrap(api.categories.get());
type Category = Awaited<ReturnType<typeof fetchCategories>>["categories"][number];
type CategoryInput = { name: string; color: string };

const useStyles = makeStyles({
  swatch: { width: "16px", height: "16px", verticalAlign: "middle", flexShrink: 0 },
  actions: { display: "flex", justifyContent: "flex-end", gap: tokens.spacingHorizontalXS },
});

// Two subtle buttons of Fluent's 96px minimum width, or two icon buttons on a phone, plus the cell padding.
const CATEGORY_COLUMNS: readonly TableColumn[] = [
  { min: 160, grow: 2 },
  { min: 120, grow: 1 },
  { min: 212 },
];
const NARROW_CATEGORY_COLUMNS: readonly TableColumn[] = [{ min: 120, grow: 1 }, { min: 96 }];
// The Delete button and the cell padding.
const DELETE_COLUMN: TableColumn = { min: 112 };
const RULE_COLUMNS: readonly TableColumn[] = [
  { min: 120, grow: 1 },
  { min: 120, grow: 1 },
  { min: 160, grow: 2 },
  { min: 80 },
  DELETE_COLUMN,
];
const NARROW_RULE_COLUMNS: readonly TableColumn[] = [{ min: 150, grow: 1 }, DELETE_COLUMN];

/** An SVG fill instead of a style attribute: the CSP blocks inline styles. */
function Swatch(props: { color: string }) {
  const styles = useStyles();
  return (
    <svg className={styles.swatch} viewBox="0 0 16 16" aria-hidden="true">
      <rect width="16" height="16" rx="3" fill={props.color} />
    </svg>
  );
}

function ColorDropdown(props: { value: string; onChange: (hex: string) => void }) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const colorName = (hex: string) => {
    const known = PALETTE.find((c) => c.hex === hex.toLowerCase());
    return known ? t(`categories.color.${known.key}`) : hex;
  };
  const options = PALETTE.some((c) => c.hex === props.value.toLowerCase())
    ? PALETTE.map((c) => c.hex)
    : [props.value, ...PALETTE.map((c) => c.hex)];
  return (
    <Field label={t("categories.color")}>
      <div className={styles.row}>
        <Swatch color={props.value} />
        <Dropdown
          value={colorName(props.value)}
          selectedOptions={[props.value]}
          onOptionSelect={(_, d) => {
            if (d.optionValue) props.onChange(d.optionValue);
          }}
        >
          {options.map((hex) => (
            <Option key={hex} value={hex} text={colorName(hex)}>
              <Swatch color={hex} /> {colorName(hex)}
            </Option>
          ))}
        </Dropdown>
      </div>
    </Field>
  );
}

function CategoryForm(props: {
  title: string;
  initial: CategoryInput;
  pending: boolean;
  error: unknown;
  onSubmit: (value: CategoryInput) => void;
  onClose: () => void;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [name, setName] = useState(props.initial.name);
  const [color, setColor] = useState(props.initial.color);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) props.onSubmit({ name: name.trim(), color });
      }}
    >
      <DialogBody>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogContent>
          <div className={styles.form}>
            <Field label={t("field.name")} required>
              <Input value={name} maxLength={60} onChange={(_, d) => setName(d.value)} />
            </Field>
            <ColorDropdown value={color} onChange={setColor} />
            <ErrorBar error={props.error} />
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={props.onClose}>{t("action.cancel")}</Button>
          <Button type="submit" appearance="primary" disabled={!name.trim() || props.pending}>
            {t("action.save")}
          </Button>
        </DialogActions>
      </DialogBody>
    </form>
  );
}

type CategoryDialog =
  | { kind: "create" }
  | { kind: "edit"; category: Category }
  | { kind: "delete"; category: Category }
  | null;

function CategoriesCard(props: { categories: Category[] }) {
  const tables = useTableStyles();
  const local = useStyles();
  const narrow = useNarrow();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [dialog, setDialog] = useState<CategoryDialog>(null);
  const close = () => setDialog(null);
  const create = useAction(
    (c: CategoryInput) => unwrap(api.categories.post(c)),
    () => t("categories.created"),
  );
  const update = useAction(
    (v: { id: number } & CategoryInput) =>
      unwrap(api.categories({ id: v.id }).put({ name: v.name, color: v.color })),
    () => t("saved"),
  );
  const remove = useAction(
    (id: number) => unwrap(api.categories({ id }).delete()),
    () => t("categories.deleted"),
  );
  const open = (next: CategoryDialog) => {
    create.reset();
    update.reset();
    remove.reset();
    setDialog(next);
  };
  // Two labelled buttons leave a phone's name column too narrow; there they show icons only.
  const action = (label: string, icon: ReactElement, onClick: () => void) =>
    narrow ? (
      <Button appearance="subtle" icon={icon} aria-label={label} onClick={onClick} />
    ) : (
      <Button appearance="subtle" onClick={onClick}>
        {label}
      </Button>
    );
  const editing = dialog?.kind === "create" || dialog?.kind === "edit" ? dialog : null;
  const save = editing?.kind === "edit" ? update : create;
  const virtual = useVirtualTable({
    count: props.categories.length,
    estimateSize: () => (narrow ? 52 : 44),
    getItemKey: (i) => props.categories[i]?.id ?? i,
    columns: narrow ? NARROW_CATEGORY_COLUMNS : CATEGORY_COLUMNS,
  });

  return (
    <SettingsCard
      title={t("categories.title")}
      description={t("categories.description")}
      action={
        <Button
          appearance="primary"
          icon={<Add20Regular />}
          onClick={() => open({ kind: "create" })}
        >
          {t("categories.add")}
        </Button>
      }
    >
      {props.categories.length === 0 ? (
        <Text>{t("categories.empty")}</Text>
      ) : (
        <TableScroll ref={virtual.scrollRef} className={styles.tableScroll}>
          <Table
            noNativeElements
            size="small"
            aria-label={t("categories.title")}
            {...virtual.tableProps}
          >
            <TableHeader {...virtual.headerProps}>
              <TableRow {...virtual.headerRowProps}>
                <TableHeaderCell>{t("field.name")}</TableHeaderCell>
                {!narrow && <TableHeaderCell>{t("categories.domains")}</TableHeaderCell>}
                <TableHeaderCell className={styles.end}>{t("profiles.actions")}</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody {...virtual.bodyProps}>
              {virtual.rows.map((row) => {
                const c = props.categories[row.index];
                if (!c) return null;
                return (
                  <TableRow key={row.key} {...virtual.rowProps(row)}>
                    <TableCell>
                      <div className={tables.stack}>
                        <Swatch color={c.color} /> {c.name}
                        {narrow && (
                          <Caption1 className={styles.details}>
                            {t("categories.domainCount", { count: c.domains })}
                          </Caption1>
                        )}
                      </div>
                    </TableCell>
                    {!narrow && (
                      <TableCell>{t("categories.domainCount", { count: c.domains })}</TableCell>
                    )}
                    <TableCell className={styles.end}>
                      <div className={local.actions}>
                        {action(t("action.edit"), <Edit20Regular />, () =>
                          open({ kind: "edit", category: c }),
                        )}
                        {action(t("action.delete"), <Delete20Regular />, () =>
                          open({ kind: "delete", category: c }),
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableScroll>
      )}
      <Dialog open={editing !== null} onOpenChange={(_, d) => !d.open && close()}>
        <DialogSurface>
          {editing && (
            <CategoryForm
              title={editing.kind === "edit" ? t("categories.edit.title") : t("categories.add")}
              initial={
                editing.kind === "edit" ? editing.category : { name: "", color: PALETTE[0].hex }
              }
              pending={save.isPending}
              error={save.error}
              onClose={close}
              onSubmit={(value) =>
                editing.kind === "edit"
                  ? update.mutate({ id: editing.category.id, ...value }, { onSuccess: close })
                  : create.mutate(value, { onSuccess: close })
              }
            />
          )}
        </DialogSurface>
      </Dialog>
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        title={t("categories.delete.title", {
          name: dialog?.kind === "delete" ? dialog.category.name : "",
        })}
        confirmLabel={t("action.delete")}
        pending={remove.isPending}
        error={remove.error}
        onClose={close}
        onConfirm={() => {
          if (dialog?.kind === "delete") remove.mutate(dialog.category.id, { onSuccess: close });
        }}
      >
        <Text>{t("categories.delete.body")}</Text>
      </ConfirmDialog>
    </SettingsCard>
  );
}

type NewRule = { categoryId: number; kind: RuleKind; value: string; priority: number };

function RulesCard(props: {
  categories: Category[];
  rules: Awaited<ReturnType<typeof fetchCategories>>["rules"];
}) {
  const tables = useTableStyles();
  const narrow = useNarrow();
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [kind, setKind] = useState<RuleKind>("domain");
  const [value, setValue] = useState("");
  const [priority, setPriority] = useState("0");
  const add = useAction(
    (rule: NewRule) => unwrap(api["category-rules"].post(rule)),
    () => t("categories.rules.added"),
  );
  const remove = useAction(
    (id: number) => unwrap(api["category-rules"]({ id }).delete()),
    () => t("categories.rules.removed"),
  );
  const category = props.categories.find((c) => c.id === categoryId) ?? props.categories[0];
  const priorityValue = Number(priority);
  const priorityValid =
    Number.isInteger(priorityValue) && priorityValue >= -1000 && priorityValue <= 1000;
  const categoryName = (id: number) => props.categories.find((c) => c.id === id)?.name ?? `#${id}`;
  const kindLabel = (k: string) => {
    const known = RULE_KINDS.find((x) => x === k);
    return known ? t(`categories.rules.kind.${known}`) : k;
  };
  const virtual = useVirtualTable({
    count: props.rules.length,
    estimateSize: () => (narrow ? 56 : 44),
    getItemKey: (i) => props.rules[i]?.id ?? i,
    columns: narrow ? NARROW_RULE_COLUMNS : RULE_COLUMNS,
  });

  return (
    <SettingsCard
      title={t("categories.rules.title")}
      description={t("categories.rules.description")}
    >
      {props.rules.length === 0 ? (
        <Text>{t("categories.rules.empty")}</Text>
      ) : (
        <TableScroll ref={virtual.scrollRef} className={styles.tableScroll}>
          <Table
            noNativeElements
            size="small"
            aria-label={t("categories.rules.title")}
            {...virtual.tableProps}
          >
            <TableHeader {...virtual.headerProps}>
              <TableRow {...virtual.headerRowProps}>
                {!narrow && <TableHeaderCell>{t("categories.rules.category")}</TableHeaderCell>}
                {!narrow && <TableHeaderCell>{t("categories.rules.kind")}</TableHeaderCell>}
                <TableHeaderCell>{t("categories.rules.value")}</TableHeaderCell>
                {!narrow && <TableHeaderCell>{t("categories.rules.priority")}</TableHeaderCell>}
                <TableHeaderCell className={styles.end}>{t("profiles.actions")}</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody {...virtual.bodyProps}>
              {virtual.rows.map((row) => {
                const r = props.rules[row.index];
                if (!r) return null;
                return (
                  <TableRow key={row.key} {...virtual.rowProps(row)}>
                    {!narrow && <TableCell>{categoryName(r.categoryId)}</TableCell>}
                    {!narrow && <TableCell>{kindLabel(r.kind)}</TableCell>}
                    <TableCell>
                      <div className={tables.stack}>
                        <span className={styles.mono}>{r.value}</span>
                        {narrow && (
                          <Caption1 className={styles.details}>
                            {[
                              categoryName(r.categoryId),
                              kindLabel(r.kind),
                              t("categories.rules.priorityValue", { priority: r.priority }),
                            ].join(" · ")}
                          </Caption1>
                        )}
                      </div>
                    </TableCell>
                    {!narrow && <TableCell>{r.priority}</TableCell>}
                    <TableCell className={styles.end}>
                      <Button
                        appearance="subtle"
                        disabled={remove.isPending}
                        onClick={() => remove.mutate(r.id)}
                      >
                        {t("action.delete")}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableScroll>
      )}
      <ErrorBar error={remove.error} />
      {category ? (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            if (!value.trim() || !priorityValid) return;
            add.mutate(
              { categoryId: category.id, kind, value: value.trim(), priority: priorityValue },
              { onSuccess: () => setValue("") },
            );
          }}
        >
          <Field label={t("categories.rules.category")}>
            <Dropdown
              value={category.name}
              selectedOptions={[String(category.id)]}
              onOptionSelect={(_, d) => setCategoryId(Number(d.optionValue))}
            >
              {props.categories.map((c) => (
                <Option key={c.id} value={String(c.id)} text={c.name}>
                  <Swatch color={c.color} /> {c.name}
                </Option>
              ))}
            </Dropdown>
          </Field>
          <Field label={t("categories.rules.kind")}>
            <Dropdown
              value={kindLabel(kind)}
              selectedOptions={[kind]}
              onOptionSelect={(_, d) => {
                const next = RULE_KINDS.find((k) => k === d.optionValue);
                if (next) setKind(next);
              }}
            >
              {RULE_KINDS.map((k) => (
                <Option key={k} value={k}>
                  {kindLabel(k)}
                </Option>
              ))}
            </Dropdown>
          </Field>
          <Field label={t("categories.rules.value")} className={styles.grow} required>
            <Input
              value={value}
              maxLength={253}
              placeholder={t(`categories.rules.kind.${kind}.placeholder`)}
              onChange={(_, d) => setValue(d.value)}
            />
          </Field>
          <Field
            label={t("categories.rules.priority")}
            validationState={priorityValid ? "none" : "error"}
            validationMessage={priorityValid ? undefined : t("categories.rules.priorityInvalid")}
          >
            <Input
              type="number"
              min={-1000}
              max={1000}
              value={priority}
              onChange={(_, d) => setPriority(d.value)}
            />
          </Field>
          <Button
            type="submit"
            appearance="primary"
            disabled={!value.trim() || !priorityValid || add.isPending}
          >
            {t("categories.rules.add")}
          </Button>
        </form>
      ) : (
        <Text>{t("categories.rules.needCategory")}</Text>
      )}
      <ErrorBar error={add.error} />
    </SettingsCard>
  );
}

export function CategoriesSection() {
  const styles = useSettingsStyles();
  const categories = useQuery({ queryKey: ["settings", "categories"], queryFn: fetchCategories });
  return (
    <QueryView
      query={categories}
      skeleton={
        <div className={styles.stack}>
          <SkeletonCard columns={4} />
          <SkeletonCard columns={4} />
        </div>
      }
    >
      {(data) => (
        <div className={styles.stack}>
          <CategoriesCard categories={data.categories} />
          <RulesCard categories={data.categories} rules={data.rules} />
        </div>
      )}
    </QueryView>
  );
}
