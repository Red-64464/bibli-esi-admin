import PropTypes from "prop-types";
import { useEffect, useState } from "react";
import { ThemeContext } from "./useTheme";

const STORAGE_KEY = "biblio_theme";

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || "dark";
    } catch {
      return "dark";
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.add("light");
      root.classList.remove("dark");
    } else {
      root.classList.add("dark");
      root.classList.remove("light");
    }
    try { localStorage.setItem(STORAGE_KEY, theme); } catch { /* Mode privé, thème conservé en mémoire. */ }
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === "dark" ? "light" : "dark"));

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

if (import.meta.env.DEV) {
  ThemeProvider.propTypes = { children: PropTypes.node.isRequired };
}
