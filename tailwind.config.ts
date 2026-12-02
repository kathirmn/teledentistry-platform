import type { Config } from "tailwindcss";

// Semantic tokens resolve to CSS variables (space-separated RGB) defined per theme in globals.css.
const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  darkMode: "class",
  theme: {
    extend: {
      fontFamily: {
        sans: ["'Inter'", "system-ui", "-apple-system", "BlinkMacSystemFont", "'Segoe UI'", "sans-serif"],
        display: ["'Plus Jakarta Sans'", "'Inter'", "system-ui", "-apple-system", "sans-serif"],
        mono: ["'JetBrains Mono'", "ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"],
      },
      colors: {
        canvas: token("canvas"),
        surface: {
          DEFAULT: token("surface"),
          raised: token("surface-raised"),
          sunken: token("surface-sunken"),
        },
        elevated: token("elevated"),
        sunken: token("sunken"),
        fg: {
          DEFAULT: token("fg"),
          muted: token("fg-muted"),
          subtle: token("fg-subtle"),
        },
        line: {
          DEFAULT: token("line"),
          strong: token("line-strong"),
        },
        accent: {
          DEFAULT: token("accent"),
          hover: token("accent-hover"),
          fg: token("accent-fg"),
          soft: token("accent-soft"),
          "soft-fg": token("accent-soft-fg"),
        },
        success: {
          DEFAULT: token("success"),
          soft: token("success-soft"),
        },
        warning: {
          DEFAULT: token("warning"),
          soft: token("warning-soft"),
        },
        danger: {
          DEFAULT: token("danger"),
          soft: token("danger-soft"),
        },
        focus: token("focus-ring"),
        media: {
          scrim: token("media-scrim"),
          fg: token("media-fg"),
          muted: token("media-fg-muted"),
          border: token("media-border"),
        },
        dental: {
          50: "#f0f9ff",
          100: "#e0f2fe",
          200: "#bae6fd",
          300: "#7dd3fc",
          400: "#38bdf8",
          500: "#0ea5e9",
          600: "#0284c7",
          700: "#0369a1",
          800: "#075985",
          900: "#0c4a6e",
        },
        clinical: {
          dark: "rgb(var(--canvas) / 1)",
          card: "rgb(var(--surface) / 1)",
          border: "rgb(var(--line) / 1)",
          accent: "rgb(var(--accent) / 1)",
          danger: "rgb(var(--danger) / 1)",
          success: "rgb(var(--success) / 1)",
          warning: "rgb(var(--warning) / 1)",
        },
      },
      fontSize: {
        // Readable floor for dense clinical UI (never below 12px)
        "2xs": ["0.75rem", { lineHeight: "1rem" }],
      },
    },
  },
  plugins: [],
};
export default config;
