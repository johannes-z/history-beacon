import { Avatar, Image } from "@fluentui/react-components";
import { isFavIconUrl } from "@hb/shared/telemetry";
import { useState } from "react";

function hostInitial(host: string): string {
  return host
    .replace(/^www\./, "")
    .charAt(0)
    .toUpperCase();
}

/** The site's favicon, or its initial on a colored tile when there is none or it fails to load. */
export function SiteIcon(props: { host: string; src: string | null; size?: 20 | 32 | 40 }) {
  const [failed, setFailed] = useState<string | null>(null);
  const { src } = props;
  const size = props.size ?? 20;
  if (src !== null && src !== failed && isFavIconUrl(src)) {
    return (
      <Image
        src={src}
        alt=""
        width={size}
        height={size}
        shape="rounded"
        referrerPolicy="no-referrer"
        onError={() => setFailed(src)}
      />
    );
  }
  return (
    <Avatar
      aria-hidden
      shape="square"
      size={size}
      color="colorful"
      idForColor={props.host}
      initials={hostInitial(props.host)}
    />
  );
}
