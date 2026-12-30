import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js";
import ts from "typescript";
import { labels, languages } from "./content/ui.mjs";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const read = path => readFileSync(path, "utf8");
const write = (name, text) => writeFileSync("dist/" + name, text);
const repo = "https://github.com/tokenfunplus/cove-sdk";
const source = repo + "/blob/main/";
const locales = Object.keys(languages);
const prefix = lang => (lang === "en" ? "" : lang + "/");
const md = new MarkdownIt();
const escape = md.utils.escapeHtml;
const icons = new Map();
function icon(name) {
  if (!icons.has(name)) {
    icons.set(
      name,
      read("node_modules/lucide-static/icons/" + name + ".svg")
        .replace(
          /^[\s\S]*?<svg[\s\S]*?viewBox/,
          '<svg aria-hidden="true" class="lucide-' + name + '" viewBox',
        )
        .replaceAll(/\s+/g, " ")
        .trim(),
    );
  }
  return icons.get(name);
}

const nav = {
  start: { index: "book-open", quickstart: "rocket", architecture: "layers" },
  guides: {
    javascript: "code-xml",
    bindings: "boxes",
    generation: "sparkles",
    storage: "database",
    testing: "test-tube",
    packaging: "package",
  },
  api: {
    ai: "bot",
    chat: "message-square",
    ui: "app-window",
    sql: "database",
    actions: "mouse-pointer-click",
    files: "folder-open",
    web: "globe",
    browser: "panels-top-left",
    local: "cpu",
    audio: "audio-lines",
    camera: "camera",
    media: "library",
    health: "heart-pulse",
    images: "image",
    speech: "mic",
    types: "braces",
  },
};

const file = ts.createSourceFile("contract.ts", read("../js/src/contract.ts"), ts.ScriptTarget.Latest, true);
const sdk = file.statements.find(node => node.name?.text === "CoveSDK");
const groups = sdk.members.filter(m => m.type && ts.isTypeLiteralNode(m.type));
const version = read("../js/src/methods.ts").match(/sdkVersion: "([^"]+)"/)[1];
const api = new Map();
let count = 0;
function members(node, path = "") {
  return node.type.members.flatMap(m => {
    const name = path + m.name.text;
    if (m.type && ts.isTypeLiteralNode(m.type)) return members(m, name + ".");
    if (ts.isMethodSignature(m)) count++;
    return [{ name, node: m }];
  });
}
for (const group of groups) api.set(group.name.text, members(group));
assert.deepEqual(new Set([...api.keys(), "types"]), new Set(Object.keys(nav.api)));
const descriptions = new Map(
  read("content/api.txt")
    .trim()
    .split("\n")
    .map(line => {
      const [key, ...values] = line.split(" | ");
      assert(values.length === locales.length && values.every(Boolean), "Missing translation for " + key);
      return [key, values];
    }),
);
const fence = (code, lang = "ts") => ["```" + lang, code.trim(), "```"].join("\n");
const snippets = Object.fromEntries(
  read("content/snippets.md")
    .trim()
    .split(/^# /m)
    .slice(1)
    .map(part => {
      const [name, ...body] = part.split("\n");
      return [name, body.join("\n").trim()];
    }),
);
snippets.manifest = fence(read("../examples/js/translator/manifest.json"), "json");
snippets.connection = fence(
  sdk.members
    .filter(m => !groups.includes(m))
    .map(m => m.getText(file))
    .join("\n"),
);
const tools = [
  ["Java", "App.java", "JDK 21 · Maven 3.9 · TeaVM", "JavaScript"],
  ["Kotlin", "App.kt", "JDK 21 · Maven 3.9 · TeaVM (`-Pkotlin`)", "JavaScript"],
  ["Python", "main.py", "Python 3.12 · Transcrypt 3.9.4", "JavaScript"],
  ["Dart", "main.dart", "Dart 3.3+", "JavaScript"],
  ["Go", "main.go", "Go 1.24+", "WebAssembly"],
  ["Swift", "App.swift", "Swift 6.3.3 · Embedded Wasm SDK", "WebAssembly"],
  ["Rust", "app.rs", "Rust 2021 · wasm32-unknown-unknown", "WebAssembly"],
];

function content(lang, t) {
  const vars = {
    ...snippets,
    count,
    groups: groups.length,
    version,
    diagram: `![${t.app} ↔ Cove SDK ↔ ${t.host}](architecture.svg)`,
    tools: [
      `|${t.language}|${t.tools}|${t.output}|`,
      "|---|---|---|",
      ...tools.map(
        ([name, path, compiler, target]) =>
          `|[${name}](${source}bindings/test/fixtures/${path})|${compiler}|${target}|`,
      ),
    ].join("\n"),
  };
  const pages = {};
  for (const part of read("content/" + lang + ".md")
    .split(/^# /m)
    .slice(1)) {
    const [, id, title, body] = part.match(/^(\w+) (.+)\n([\s\S]*)$/);
    pages[id] = {
      title,
      body: body.trim().replace(/\{\{(\w+)\}\}/g, (_, key) => {
        assert(key in vars, "Unknown snippet " + key);
        return vars[key];
      }),
    };
  }
  const description = key => {
    assert(descriptions.has(key), "Missing API description for " + key);
    return descriptions.get(key)[locales.indexOf(lang)];
  };
  const declaration = node => {
    const indent = file.getLineAndCharacterOfPosition(node.getStart(file)).character;
    const text = node
      .getText(file)
      .replace(/\/\*\*[\s\S]*?\*\/\s*/g, "")
      .replace(/ +\/\/.*$/gm, "");
    return fence(text.replace(new RegExp("^ {" + indent + "}", "gm"), ""));
  };
  for (const [id, items] of api) {
    const sections = items.map(
      ({ name, node }) => `## ${name} ${name}\n\n${description(id + "." + name)}\n\n${declaration(node)}`,
    );
    pages[id] = { title: "cove." + id, body: [description(id), ...sections].join("\n\n") };
  }
  for (const node of file.statements.filter(n => n !== sdk)) {
    pages.types.body += `\n\n## ${node.name.text} ${node.name.text}\n\n${declaration(node)}`;
  }
  return Object.entries(nav).flatMap(([group, links]) =>
    Object.entries(links).map(([id, symbol]) => {
      const { title, body } = pages[id];
      assert(title && body, "Missing content for " + lang + "/" + id);
      const [lead, ...parts] = body.split(/^## /m);
      const sections = parts.map(part => {
        const [, anchor, label, text] = part.match(/^([\w.]+) (.+)\n([\s\S]+)$/);
        return { anchor, label, text: text.trim() };
      });
      return { id, symbol, group, title, lead: lead.trim(), sections, url: id + ".html" };
    }),
  );
}

function render(lang, t, pages, i) {
  const { id, group, url, title, lead, sections } = pages[i];
  const root = lang === "en" ? "./" : "../";
  const heading = id === "index" ? "Cove SDK" : title;
  const button = (label, cls, symbol) =>
    `<button class="${cls}" aria-label="${label}" title="${label}">${icon(symbol)}</button>`;
  md.renderer.rules.fence = (tokens, i) => {
    const { info, content } = tokens[i];
    const lang = { sh: "bash", ts: "typescript", js: "javascript" }[info] || info;
    const code = hljs.highlight(content.trimEnd(), { language: lang }).value;
    return `<div class="code"><div class="bar">${icon(info === "sh" ? "terminal" : "code")}${info === "sh" ? t.terminal : { ts: "TypeScript", js: "JavaScript" }[info] || info.toUpperCase()}${button(t.code, "copy", "copy")}</div><pre><code>${code}</code></pre></div>`;
  };
  const side = Object.keys(nav)
    .map(
      key =>
        `<h3>${t[key]}</h3>${pages
          .filter(p => p.group === key)
          .map(
            p =>
              `<a href="${p.url}" ${p.id === id ? 'aria-current="page"' : ""}>${icon(p.symbol)}${p.id === "javascript" ? "JavaScript / TS" : p.title}</a>`,
          )
          .join("")}`,
    )
    .join("");
  const adjacent = (page, dir) =>
    page
      ? `<a href="${page.url}"><small>${t[dir]}</small>${page.title}${icon(dir === "next" ? "arrow-right" : "arrow-left")}</a>`
      : "<span></span>";
  const alternates = locales
    .map(key => `<link rel="alternate" hreflang="${key}" href="${root + prefix(key) + url}">`)
    .join("");
  const outline = sections.map(s => `<a href="#${s.anchor}">${s.label}</a>`).join("");
  const isAPI = group === "api";
  const doc = ["# " + heading, lead, ...sections.map(s => "## " + s.label + "\n\n" + s.text)].join("\n\n");
  return `<!doctype html>
<html lang="${lang === "zh" ? "zh-CN" : lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Cove SDK</title>
<meta name="description" content="${escape(lead.split("\n")[0].replaceAll("`", ""))}">
${alternates}
<link rel="icon" href="${root}assets/cove-mark.svg">
<script>try {document.documentElement.dataset.theme = localStorage.coveTheme || (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')} catch {}</script>
<link rel="stylesheet" href="${root}assets/style.css">
<script defer src="search.js"></script>
<script defer src="${root}assets/site.js"></script>
</head>
<body data-done="${t.done}" data-failed="${t.failed}">
<header><div class="wrap">
<div class="brand">${button(t.menu, "menu", "menu")}<a href="index.html"><img src="${root}assets/cove-mark.svg" width="31" height="31" alt="">Cove SDK</a></div>
<button class="search" aria-label="${t.search}">${icon("search")}<span>${t.search}</span><kbd>⌘ K</kbd></button>
<div class="controls">
<label>${icon("globe")}<span>${languages[lang]}</span>${icon("chevron-down")}<select aria-label="${t.language}">${locales.map(key => `<option lang="${key}" value="${root + prefix(key) + url}" ${key === lang ? "selected" : ""}>${languages[key]}</option>`).join("")}</select></label>
<button class="theme" aria-label="${t.theme}" title="${t.theme}">${icon("sun")}${icon("moon")}</button>
<a class="github" href="${repo}">GitHub ${icon("arrow-up-right")}</a>
</div></div></header>
<div class="wrap layout">
<nav aria-label="${t.menu}">${side}</nav>
<main>
<div class="intro"><strong>${t[group]}</strong><button class="copy page">${icon("copy")}${t.copy}</button></div>
<article><h1>${heading}</h1>${md.render(lead)}
<details class="mobile"><summary>${t.toc}</summary>${outline}</details>
${sections.map(s => `<h2 id="${s.anchor}"><a href="#${s.anchor}">${s.label}${icon("link")}</a></h2>${md.render(s.text)}`).join("")}
</article>
<footer>${adjacent(pages[i - 1], "previous")}${adjacent(pages[i + 1], "next")}</footer>
</main>
<aside><h3>${icon("table-of-contents")}${t.toc}</h3>
<div class="outline">${outline}</div>
<a class="source" href="${isAPI ? source + "js/src/contract.ts" : repo + "/edit/main/docs/content/" + lang + ".md"}">${icon(isAPI ? "file-code" : "square-pen")}${isAPI ? t.source : t.edit}${icon("arrow-up-right")}</a></aside>
</div>
<dialog id="drawer" aria-label="${t.menu}">${button(t.close, "close", "x")}</dialog>
<dialog id="finder" aria-label="${t.search}">
<div>${icon("search")}<input type="search" placeholder="${t.search}" aria-label="${t.search}" autofocus>${button(t.close, "close", "x")}</div>
<section data-none="${t.none}"></section></dialog>
<div role="status"></div>
<template id="markdown">${escape(doc)}</template>
</body></html>`;
}

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/assets", { recursive: true });
for (const asset of ["style.css", "site.js", "cove-mark.svg"])
  copyFileSync("assets/" + asset, "dist/assets/" + asset);
const font = "node_modules/@fontsource-variable/inter/";
copyFileSync(font + "files/inter-latin-wght-normal.woff2", "dist/assets/inter.woff2");
write(
  "licenses.txt",
  [read("../LICENSE"), read(font + "LICENSE"), read("node_modules/lucide-static/LICENSE")].join("\n"),
);
let structure;
for (const [index, lang] of locales.entries()) {
  const t = Object.fromEntries(Object.entries(labels).map(([key, values]) => [key, values[index]]));
  assert(Object.values(t).every(Boolean), "Missing interface translation in " + lang);
  const pages = content(lang, t);
  const links = pages.map(p => [p.url, ...p.sections.map(s => p.url + "#" + s.anchor)]).flat();
  structure ??= links;
  assert.deepEqual(links, structure, "Mismatched sections in " + lang);
  assert.equal(links.length, new Set(links).size);
  const dir = prefix(lang);
  mkdirSync("dist/" + dir, { recursive: true });
  write(
    dir + "architecture.svg",
    read("assets/architecture.svg").replace("{{app}}", t.app).replace("{{host}}", t.host),
  );
  const search = [];
  for (const [i, p] of pages.entries()) {
    const html = render(lang, t, pages, i);
    for (const [, href] of html.matchAll(/<a [^>]*href="(.*?)"/g)) {
      if (!href.startsWith("https://"))
        assert(links.includes(href.startsWith("#") ? p.url + href : href), "Invalid link " + href);
    }
    write(dir + p.url, html);
    search.push([p.title, t[p.group], p.url, p.lead]);
    for (const s of p.sections) search.push([s.label, p.title, p.url + "#" + s.anchor, s.text]);
  }
  write(dir + "search.js", "const searchEntries = " + JSON.stringify(search) + ";");
  console.log(`${lang}: ${pages.length} pages, ${count} methods, ${links.length} search entries`);
}
