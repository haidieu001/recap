/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "Segoe UI", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "Consolas", "monospace"],
      },
      colors: {
        // nền tối kiểu Revo
        ink: {
          950: "#0b0d14",
          900: "#0f1117",
          800: "#161925",
          700: "#1c2030",
          600: "#252a3d",
          500: "#333a52",
        },
        brand: {
          400: "#a78bfa",
          500: "#8b5cf6",
          600: "#7c3aed",
          700: "#6d28d9",
        },
      },
      boxShadow: {
        glow: "0 0 40px -12px rgba(139,92,246,0.55)",
      },
    },
  },
  plugins: [],
};
