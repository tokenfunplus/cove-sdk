// The SDK's public TypeScript interface is the source of truth for all seven APIs.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../js/package.json", import.meta.url));
const ts = require("typescript");
const source = ts.createSourceFile(
  "contract.ts",
  readFileSync(new URL("../js/src/contract.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const contract = source.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === "CoveSDK");

export const languages = {
  java: "java/Cove.java",
  kotlin: "kotlin/Cove.kt",
  go: "go/cove/cove.go",
  swift: "swift/Cove.swift",
  python: "python/cove.py",
  rust: "rust/cove.rs",
  dart: "dart/cove.dart",
};
export const callbacks = new Set(["actions.register", "ui.onContextChange"]);
function parameter(p) {
  const type = p.type.getText(source);
  const name = p.name.text;
  let kind;
  if (type === "number") kind = "number";
  else if (type === "string" || type.startsWith("CoveMethod |")) kind = "text";
  else if (type === "string | null") kind = "nullable";
  else if (ts.isArrayTypeNode(p.type) || type === 'CoveStatement["params"]') kind = "list";
  else if (ts.isFunctionTypeNode(p.type)) kind = "callback";
  else if (
    ts.isTypeLiteralNode(p.type) ||
    ts.isTypeReferenceNode(p.type) ||
    (ts.isUnionTypeNode(p.type) && p.type.types.every(ts.isTypeLiteralNode))
  )
    kind = "object";
  else throw new Error("Unsupported SDK parameter type: " + type);
  return { name, kind, optional: !!p.questionToken };
}

function collect(node, path = []) {
  return node.members.flatMap(member => {
    const parts = [...path, member.name.text];
    const name = parts.join(".");
    if (ts.isMethodSignature(member)) {
      const params = member.parameters.map(parameter);
      if (params.some(p => p.kind === "callback") !== callbacks.has(name))
        throw new Error("Review the callback adapter for " + name);
      return [{ name, params }];
    }
    if (ts.isTypeLiteralNode(member.type)) return collect(member.type, parts);
    if (["version", "sdkVersion", "actions.thumbnailLimits"].includes(name)) return [{ name, params: [] }];
    if (name === "ready") return [];
    throw new Error("Specify a binding for " + name);
  });
}

export const api = collect(contract);
export const methods = api.filter(m => m.name.includes(".") && m.name !== "actions.thumbnailLimits");
export const calls = api.filter(m => !callbacks.has(m.name));
export const upper = name => name[0].toUpperCase() + name.slice(1);
export function identifier(language, name) {
  const [group, ...parts] = name.split(".");
  const camel = group + parts.map(upper).join("");
  if (language === "python" || language === "rust")
    return camel.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase());
  if (language === "go")
    return (
      (["ai", "ui", "sql"].includes(group) ? group.toUpperCase() : upper(group)) + parts.map(upper).join("")
    );
  return camel;
}
