import { makeStyles } from "@fluentui/react-components";
import { encode } from "uqr";

const useStyles = makeStyles({ qr: { width: "200px", height: "200px", maxWidth: "100%" } });

/** Built from the module matrix instead of uqr's SVG string, so no HTML injection is needed under the CSP. */
export function QrCode(props: { value: string; label: string }) {
  const styles = useStyles();
  const qr = encode(props.value, { ecc: "M", border: 2 });
  const path = qr.data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  // Always dark on light, also in the dark theme: inverted codes don't scan with every reader.
  return (
    <svg
      className={styles.qr}
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      role="img"
      aria-label={props.label}
      shapeRendering="crispEdges"
    >
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
