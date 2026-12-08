import { getSettings, serverOrigin } from "../../store/settings.ts";
import { mountPage } from "../page.tsx";
import { LocalHistory } from "./LocalHistory.tsx";

const settings = await getSettings();
const webApp = settings.apiKey ? serverOrigin(settings) : null;

void mountPage(() => <LocalHistory webApp={webApp} />);
