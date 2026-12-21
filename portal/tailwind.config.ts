import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    screens: {
      sm: "480px",
      md: "768px",
      lg: "1024px",
      xl: "1280px",
    },
    extend: {
      // Values live in app/globals.css (:root), so the blueprint sidebar can redefine them.
      colors: {
        primary: {
          DEFAULT: "rgb(var(--c-primary) / <alpha-value>)",
          hover: "rgb(var(--c-primary-hover) / <alpha-value>)",
          tint: "rgb(var(--c-primary-tint) / <alpha-value>)",
        },
        secondary: "rgb(var(--c-secondary) / <alpha-value>)",
        heading: "rgb(var(--c-heading) / <alpha-value>)",
        body: "rgb(var(--c-body) / <alpha-value>)",
        background: "rgb(var(--c-background) / <alpha-value>)",
        surface: "rgb(var(--c-surface) / <alpha-value>)",
        border: "rgb(var(--c-border) / <alpha-value>)",
        muted: {
          DEFAULT: "rgb(var(--c-muted) / <alpha-value>)",
          text: "rgb(var(--c-muted) / <alpha-value>)",
        },
        success: "rgb(var(--c-success) / <alpha-value>)",
        warning: "rgb(var(--c-warning) / <alpha-value>)",
        error: "rgb(var(--c-error) / <alpha-value>)",
      },
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "Helvetica Neue",
          "sans-serif",
        ],
        mono: ["var(--font-mono)", "IBM Plex Mono", "Courier New", "monospace"],
        signature: ["var(--font-signature)", "Allura", "cursive"],
      },
      fontWeight: {
        light: "300",
        normal: "400",
        medium: "500",
        semibold: "500",
        bold: "500",
      },
      fontSize: {
        display: [
          "56px",
          { lineHeight: "1.1", letterSpacing: "-0.02em", fontWeight: "300" },
        ],
        h1: [
          "40px",
          { lineHeight: "1.2", letterSpacing: "-0.02em", fontWeight: "300" },
        ],
        h2: ["28px", { lineHeight: "1.3", fontWeight: "400" }],
        h3: ["20px", { lineHeight: "1.4", fontWeight: "500" }],
        h4: ["16px", { lineHeight: "1.5", fontWeight: "500" }],
        "body-lg": ["18px", { lineHeight: "1.7", fontWeight: "400" }],
        body: ["16px", { lineHeight: "1.7", fontWeight: "400" }],
        "body-sm": ["14px", { lineHeight: "1.6", fontWeight: "400" }],
        label: [
          "12px",
          { lineHeight: "1.4", letterSpacing: "0.08em", fontWeight: "500" },
        ],
        mono: ["13px", { lineHeight: "1.6", fontWeight: "400" }],
      },
      spacing: {
        xs: "4px",
        sm: "8px",
        md: "16px",
        lg: "24px",
        xl: "40px",
        "2xl": "64px",
        "3xl": "96px",
      },
      borderRadius: {
        card: "8px",
      },
      maxWidth: {
        container: "1160px",
        prose: "680px",
      },
      letterSpacing: {
        headline: "-0.02em",
        label: "0.08em",
      },
      transitionDuration: {
        hover: "150ms",
      },
      keyframes: {
        "slide-in": {
          from: { opacity: "0", transform: "translateX(32px)" },
          to: { opacity: "1", transform: "none" },
        },
      },
      animation: {
        "slide-in": "slide-in 450ms cubic-bezier(0.22, 1, 0.36, 1) both",
      },
    },
  },
  plugins: [],
};

export default config;
