import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        paper: {
          DEFAULT: "#FAFAF9",
          dark: "#15161A",
        },
        ink: {
          DEFAULT: "#1C1D21",
          soft: "#53565F",
          dark: "#E7E7EA",
        },
        ai: {
          50: "rgb(var(--kotoba-ai-50) / <alpha-value>)",
          100: "rgb(var(--kotoba-ai-100) / <alpha-value>)",
          200: "rgb(var(--kotoba-ai-200) / <alpha-value>)",
          300: "rgb(var(--kotoba-ai-300) / <alpha-value>)",
          500: "rgb(var(--kotoba-ai-500) / <alpha-value>)",
          600: "rgb(var(--kotoba-ai-600) / <alpha-value>)",
          700: "rgb(var(--kotoba-ai-700) / <alpha-value>)",
        },
        vermilion: {
          DEFAULT: "#C1502E",
          soft: "#E2A28C",
        },
        line: {
          DEFAULT: "#E3E2DD",
          dark: "#2A2B30",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "sans-serif"],
        jp: ["var(--font-noto-jp)", "sans-serif"],
        display: ["var(--font-serif-jp)", "serif"],
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "6px",
        lg: "10px",
      },
    },
  },
  plugins: [],
};
export default config;
