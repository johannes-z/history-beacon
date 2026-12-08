import {
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuItemCheckbox,
  MenuList,
  MenuPopover,
  MenuTrigger,
} from "@fluentui/react-components";
import { Laptop20Regular } from "@fluentui/react-icons/svg/laptop";
import { keyValues, setKeyValues } from "@hb/shared/search";
import { useNavigate } from "@tanstack/react-router";
import { useT } from "../../app/display.tsx";
import { useDevices } from "../history/queries.ts";
import { dashboardMessages } from "./messages.ts";
import { useStatsFilter } from "./useStatsFilter.ts";

/** The deck's "All devices" filter; it edits the `device:` terms of the search, like History's picker. */
export function DeviceFilter() {
  const t = useT(dashboardMessages);
  const navigate = useNavigate({ from: "/dashboard" });
  const devices = useDevices();
  const { search } = useStatsFilter();
  const q = search.q ?? "";
  const selected = keyValues(q, "device");
  const setSelected = (values: string[]) =>
    void navigate({
      search: (prev) => ({ ...prev, q: setKeyValues(q, "device", values) || undefined }),
    });
  const label =
    selected.length === 0
      ? t("devices.all")
      : selected.length === 1
        ? (selected[0] ?? "")
        : t("devices.count", { count: selected.length });

  return (
    <Menu
      checkedValues={{ device: selected }}
      onCheckedValueChange={(_, d) => setSelected(d.checkedItems)}
    >
      <MenuTrigger disableButtonEnhancement>
        <MenuButton icon={<Laptop20Regular />} aria-label={`${t("devices.filter")}: ${label}`}>
          {label}
        </MenuButton>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem disabled={selected.length === 0} onClick={() => setSelected([])}>
            {t("devices.all")}
          </MenuItem>
          <MenuDivider />
          {(devices.data?.devices ?? []).map((d) => (
            <MenuItemCheckbox key={d.id} name="device" value={d.name}>
              {d.name}
            </MenuItemCheckbox>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
