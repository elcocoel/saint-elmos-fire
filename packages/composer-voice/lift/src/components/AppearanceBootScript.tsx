// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
type AppearanceBootScriptProps = {
  themeStorageKey: string;
  modeStorageKey: string;
  defaultTheme: string;
  defaultMode: string;
  themes: string[];
  modes: string[];
};

export function AppearanceBootScript(props: AppearanceBootScriptProps) {
  const config = JSON.stringify(props).replaceAll('<', '\\u003c');
  const script = `(() => {
    const config = ${config};
    try {
      const storedTheme = localStorage.getItem(config.themeStorageKey);
      const storedMode = localStorage.getItem(config.modeStorageKey);
      document.documentElement.dataset.constellationTheme = config.themes.includes(storedTheme)
        ? storedTheme
        : config.defaultTheme;
      document.documentElement.dataset.constellationMode = config.modes.includes(storedMode)
        ? storedMode
        : config.defaultMode;
    } catch {
      document.documentElement.dataset.constellationTheme = config.defaultTheme;
      document.documentElement.dataset.constellationMode = config.defaultMode;
    }
  })();`;

  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}
