import js from "@eslint/js"
import globals from "globals"

export default [
  {
    ignores: ["node_modules/**", "dist/**", "_site/**", "site/**", "atlas/**"]
  },
  js.configs.recommended,
  {
    files: [
      "scripts/**/*.mjs",
      "tests/**/*.mjs",
      "tests/**/*.js",
      "eslint.config.mjs"
    ],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node
      }
    },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ]
    }
  },
  {
    files: ["scripts/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "commonjs",
      globals: {
        ...globals.node
      }
    },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ]
    }
  }
]
