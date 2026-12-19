import minecraftLinting from "eslint-plugin-minecraft-linting";
import tsParser from "@typescript-eslint/parser";
import ts from "@typescript-eslint/eslint-plugin";
export default [
  // 构建产物不参与 lint：flat config 不读 .gitignore，而 `lib/`、`.test-build/`、`dist/` 里是
  // 编译后的 JS，规则插件没挂在上面对应的 files 上，任何 disable 注释都会报「规则不存在」
  {
    ignores: ["lib/**", ".test-build/**", "dist/**", "node_modules/**"],
  },
  {
    files: ["scripts/**/*.ts"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: "latest",
    },
    plugins: {
      ts,
      "minecraft-linting": minecraftLinting,
    },
    rules: {
      "minecraft-linting/avoid-unnecessary-command": "error",
    },
  },
];
