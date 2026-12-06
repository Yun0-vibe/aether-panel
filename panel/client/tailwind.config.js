/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        display: ["var(--font-display)", "sans-serif"],
        ui: ["var(--font-ui)", "sans-serif"],
        sans: ["var(--font-ui)", "sans-serif"],
        mono: ["var(--font-mono)", "monospace"],
      },
      // Stark theme: near-square corners everywhere.
      borderRadius: {
        none: "0",
        sm: "2px",
        DEFAULT: "3px",
        md: "3px",
        lg: "4px",
        xl: "4px",
        "2xl": "4px",
        "3xl": "6px",
        full: "9999px",
      },
      opacity: Object.fromEntries(
        [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 18, 20, 22, 24, 26, 28, 30, 35, 40, 50, 60, 70, 90, 95].flatMap((n) => [[n, `${n}%`], [String(n) + "p", `${n}%`]]),
      ),
      colors: {
        green: { DEFAULT: "#4ade80" },
        red: { DEFAULT: "#f87171" },
        violet: { DEFAULT: "#a855f7" },
        slate: { DEFAULT: "#94a3b8" },
        text: {
          DEFAULT: "#e6e8eb",
          2: "#9ba1ab",
          3: "#7a8290",
        },
        brand: {
          DEFAULT: "#4f9bed",
          strong: "#2563eb",
          deep: "#13151b",
          magenta: "#4f9bed",
        },
        surface: {
          DEFAULT: "#1b1d23",
          1: "#1b1d23",
          2: "#20232a",
          3: "#262a32",
          solid: "#17191f",
        },
        border: {
          DEFAULT: "rgba(255, 255, 255, 0.07)",
          glass: "rgba(255, 255, 255, 0.06)",
          brand: "rgba(79, 155, 237, 0.55)",
        },
      },
      animation: {
        "spin-slow": "spin 3s linear infinite",
        "pulse-slow": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite",
      },
      typography: {
        DEFAULT: {
          css: {
            color: "#e6e8eb",
            a: { color: "#4f9bed", textDecoration: "none", "&:hover": { color: "#78b4f2" } },
          },
        },
      },
    },
  },
  plugins: [
    require("@tailwindcss/forms"),
    require("@tailwindcss/typography"),
  ],
};
