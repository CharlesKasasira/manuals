import js from "@eslint/js";
import parser from "@typescript-eslint/parser";

export default [{
  files: ["src/**/*.ts"],
  languageOptions: { parser },
  rules: {
    ...js.configs.recommended.rules,
    // TypeScript checks names and declarations, including type-only imports.
    "no-undef": "off",
    "no-unused-vars": "off",
    "no-redeclare": "off"
  }
}];
