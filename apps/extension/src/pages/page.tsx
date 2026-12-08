import { createFormatter, type Formatter } from "@hb/shared/format";
import { createTranslator, resolveLanguage, type Translate } from "@hb/shared/i18n";
import { parseDisplay, type Language } from "@hb/shared/preferences";
import { ThemeProvider } from "@hb/shared/theme";
import {
  createContext,
  StrictMode,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ComponentType,
} from "react";
import { createRoot } from "react-dom/client";
import { HttpError } from "../api.ts";
import { ask, type WorkerRequest, type WorkerStatus } from "../messages.ts";
import { getServerConfig, getSettings, type Settings } from "../store/settings.ts";
import { messages, type MessageKey } from "./messages.ts";

type Page = { t: Translate<MessageKey>; format: Formatter; language: Language };

const PageContext = createContext<Page | null>(null);

export function usePage(): Page {
  const page = useContext(PageContext);
  if (!page) throw new Error("usePage outside mountPage");
  return page;
}

/** Display preferences come from the server config the worker caches; defaults before the first connect. */
export async function mountPage(Component: ComponentType) {
  // A config cached before an update may lack newer fields until the next sync.
  const display = parseDisplay((await getServerConfig())?.display);
  const language = resolveLanguage(display.language, navigator.languages);
  const format = createFormatter(display, language, navigator.languages);
  const page: Page = {
    t: createTranslator<MessageKey>(messages[language], language, format.number),
    format,
    language,
  };
  document.documentElement.lang = language;
  document.title = page.t("extName");
  const root = document.getElementById("root");
  if (!root) throw new Error("#root missing");
  createRoot(root).render(
    <StrictMode>
      <PageContext value={page}>
        <ThemeProvider preference={display.theme} language={language}>
          <Component />
        </ThemeProvider>
      </PageContext>
    </StrictMode>,
  );
}

/** User-facing text for a failure: server error codes and known conditions are translated. */
export function errorText(t: Translate<MessageKey>, err: unknown): string {
  if (err instanceof HttpError) {
    if (err.code === "invalid_sync_code") return t("error.invalidSyncCode");
    if (err.code === "installation_taken") return t("error.installationTaken");
    if (err.code === "rate_limited") return t("error.rateLimited");
    if (err.code === "invalid_response") return t("error.invalidResponse");
    if (err.status === 401 || err.status === 403) return t("error.unauthorized");
    return t("error.http", { status: err.status, code: err.code ?? "" });
  }
  if (err instanceof DOMException && err.name === "TimeoutError") return t("error.timeout");
  if (err instanceof TypeError) return t("error.network");
  return err instanceof Error ? err.message : String(err);
}

/** Polls the worker: its status changes from events the page can't observe (alarms, sync results). */
export function useWorkerStatus(intervalMs = 2000) {
  const [status, setStatus] = useState<WorkerStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = useCallback(
    () =>
      ask({ type: "status" }).then(
        (s) => {
          setStatus(s);
          setError(null);
        },
        (err: unknown) => setError(err),
      ),
    [],
  );
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(id);
  }, [refresh, intervalMs]);
  const send = useCallback(async (request: WorkerRequest) => setStatus(await ask(request)), []);
  return { status, error, send };
}

/** Runs one user action at a time and keeps its error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}

/** Current settings, refreshed when the worker or another page changes them. */
export function useSettings(): Settings | null {
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    const load = () => void getSettings().then(setSettings);
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && "settings" in changes) load();
    };
    load();
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);
  return settings;
}
