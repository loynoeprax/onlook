// electron.vite.config.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import { dirname as dirname3, resolve as resolve2 } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

// build/react.ts
import react from "@vitejs/plugin-react";
import reactCompiler from "babel-plugin-react-compiler";
var prebundleCompilerRuntime = {
  name: "studio-react-compiler-runtime",
  config: () => ({ optimizeDeps: { include: ["react/compiler-runtime"] } })
};
function studioReact() {
  return [
    ...react({ babel: { plugins: [[reactCompiler, { target: "19" }]] } }),
    prebundleCompilerRuntime
  ];
}

// electron.vite.config.ts
import { loadEnv } from "vite";

// ../../scripts/version.ts
import { spawnSync } from "node:child_process";
function git(args, cwd) {
  const result = spawnSync("git", args, { encoding: "utf8", cwd });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  }
  return (result.stdout ?? "").trim();
}
function commitCount(cwd) {
  return Number.parseInt(git(["rev-list", "--count", "HEAD"], cwd), 10);
}

// ../../packages/events/src/flags.ts
var FLAGS = {
  "samples-publish": {
    default: false,
    removeWhen: "Sharing Samples is available to everyone"
  },
  "preview-window": {
    default: false,
    removeWhen: "Preview tabs and windows are available to everyone (ONL-2595)",
    renderer: true
  },
  "web-attribution-link": {
    default: false,
    removeWhen: "Website attribution links are available to everyone (ONL-3080)"
  },
  "touched-files": {
    default: true,
    removeWhen: "The files-changed card is available to everyone (ONL-3039)",
    renderer: "touchedFiles"
  },
  "github-import": {
    default: false,
    removeWhen: "GitHub import is available to everyone (ONL-2815)",
    renderer: "githubImport"
  },
  connectors: {
    default: false,
    removeWhen: "Connectors and model-menu permissions are available to everyone (ONL-2808)",
    renderer: true
  },
  /** A frame that can't show its page gets a cover that says what's wrong and what to do, and a frame or an artifact shows the agent's brief while it builds; off keeps main's covers and no brief, and main gives the agent no quote arguments (ONL-2960). */
  "frame-covers": {
    default: false,
    removeWhen: "The frame covers and the brief on a frame or an artifact have held up with users (ONL-2960)",
    renderer: true
  },
  /** Sections on the Canvas, in the toolbar and in the Designs list (ONL-2661). */
  sections: {
    default: true,
    removeWhen: "Sections are available to everyone (ONL-2661)",
    renderer: true
  },
  "background-toasts": {
    default: false,
    removeWhen: "Background agent activity has a permanent notification surface (ONL-3640)"
  },
  /** The notification invite is a tip at the Left Rail foot, never in Project Chat; off draws it in Project Chat after a finished turn. Either way it waits for a returning person (ONL-2995). */
  "invite-tip": {
    default: false,
    removeWhen: "The notification invite as a tip at the foot of the Left Rail, not a card in Project Chat, has held up with users (ONL-2995)",
    renderer: true
  },
  /** "Ask for more than edits" at the Left Rail foot, a while after an imported project's next-task cards land unpicked (ONL-2960). */
  "prompt-tip": {
    default: false,
    removeWhen: "The prompt tip at the Left Rail foot, beside an imported project\u2019s next-task cards, has held up with users (ONL-2960)",
    renderer: true
  },
  teams: {
    default: false,
    removeWhen: "The team UI is available to everyone"
  },
  /** The Left Rail foot: the agent status list, setup's step bar, and the Tips pill, out of which the foot's tips grow after a beat. Off, the chat keeps its working row and setup checklist, the pill sits in the canvas corner and the composer, and a tip whose own flag is on draws alone at the foot (ONL-2961, ONL-2973). */
  "rail-foot": {
    default: false,
    removeWhen: "The Left Rail foot, holding the status list, setup progress and the Tips pill, has held up with users (ONL-2973)",
    renderer: true
  },
  /** The toolbar's Start hides while a new draft or an import sets up, comes in once the app is first up, and stays; off, it always shows (ONL-2960, ONL-2961). */
  "start-control": {
    default: false,
    removeWhen: "Start hiding while a new draft or an import sets up, and coming in once the app is up, has held up with users (ONL-2960)",
    renderer: true
  },
  /** A blank project's first moment: the chat's welcome rows, the idea cards on the empty canvas, the inspiration and scroll tips, the agent speaking first over the inspiration Frame, the flight to the first object, and the one-round asking rule. Off, a blank project opens as on main (ONL-2960). */
  "blank-first-moment": {
    default: false,
    removeWhen: "A blank project\u2019s first moment, its welcome, ideas and inspiration, has held up with users (ONL-2960)",
    renderer: true
  },
  /** Window → Task Manager, a window listing what each Tab, Frame, agent and dev server uses; off, the Window menu is the system's own and nothing reads processes for it (ONL-3112). */
  "task-manager": {
    default: false,
    removeWhen: "Window \u2192 Task Manager, listing what each Tab, Frame, agent and dev server is using, has held up with users (ONL-3112)"
  },
  /** Onboarding checks the machine before the first project, shows Check your computer when one needs attention, and names the cause when a later create fails; off, onboarding and a failed create are main's and no check runs (ONL-3111). */
  "machine-check": {
    default: false,
    removeWhen: "The machine check before the first project has held up with users (ONL-3111)",
    renderer: true
  },
  /** Project Chat in a folder an outside agent opened, shown in place; enabled by default for direct repository editing. */
  "in-place-chat": {
    default: true,
    removeWhen: "Project Chat in a folder an outside agent opened has held up with the team (ONL-3462)",
    renderer: true
  },
  /** The followed outside agent's work in another Project brings that Project's tab forward; off, following stays in its tab, and only the agent's own open_project, open_folder or create_project fronts another (ONL-3429). */
  "follow-across-tabs": {
    default: false,
    removeWhen: "Following an outside agent across Project tabs has held up with the team (ONL-3429)"
  },
  /** Onlook's own agent and agent apps on this computer get `send_feedback`, to send the Onlook team feedback once the person agrees in their chat; off, neither is offered it (ONL-3737). */
  "agent-feedback": {
    default: false,
    removeWhen: "Agents sending feedback after the person agrees has held up with the team and then with users (ONL-3737)"
  },
  "local-mcp-server": {
    default: true,
    removeWhen: "The local MCP server for outside agents no longer needs a remote off-switch (ONL-2720)"
  },
  /** Agents signed in to Onlook's hosted MCP server reach this app's tools through the cloud; off, the relay is never offered (ONL-2765). */
  "cloud-mcp": {
    default: false,
    removeWhen: "Agents connected through Onlook\u2019s hosted MCP server have held up with users (ONL-2765)",
    renderer: "cloudMcp",
    onAtFirstSignIn: true
  },
  "wsl-projects": {
    default: false,
    removeWhen: "Projects in WSL open, start and pick up edits reliably on Windows (ONL-3395)"
  }
};
var RETIRED_FLAGS = ["workos-login", "system-language", "frame-scroll", "question-sheet", "outside-agent-setup"];
var RENDERER_FLAGS = Object.entries(FLAGS).flatMap(
  ([key, { renderer }]) => renderer === void 0 ? [] : [[key, renderer === true ? key : renderer]]
);

// build/third-party.mjs
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
var repositoryRoot = resolve(import.meta.dirname, "../../..");
var inventoryPath = join(repositoryRoot, "compliance/dependencies.json");
function installedManifest(name, parent) {
  for (let directory = dirname(parent); ; directory = dirname(directory)) {
    const path = join(directory, "node_modules", name, "package.json");
    if (existsSync(path)) return path;
    if (dirname(directory) === directory) return null;
  }
}
function packagePath(name, parent) {
  const require2 = createRequire(parent);
  let entry;
  try {
    entry = require2.resolve(`${name}/package.json`);
  } catch {
    try {
      entry = require2.resolve(name);
    } catch (error) {
      entry = installedManifest(name, parent);
      if (!entry) throw error;
    }
  }
  let directory = dirname(realpathSync(entry));
  while (dirname(directory) !== directory) {
    const path = join(directory, "package.json");
    if (existsSync(path) && JSON.parse(readFileSync(path, "utf8")).name === name) return path;
    directory = dirname(directory);
  }
  throw new Error(`Cannot locate dependency ${name} from ${parent}`);
}
function licenseFlag(license) {
  if (!license || license === "UNKNOWN" || license === "UNLICENSED") return "unknown";
  if (/\b(A?GPL|LGPL|MPL|EPL|CDDL|OSL|SSPL)/i.test(license)) return "copyleft-review";
  if (!/^(MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD|CC0-1\.0|Unlicense|OFL-1\.1|BlueOak-1\.0\.0)$/.test(license)) return "custom-or-compound-review";
  return "permissive";
}
function isNoticeFile(name) {
  return /^(licen[cs]e|copying|notice|copyright)([.-]|$)/i.test(name) || /^third[-_]?party.*(notice|licen[cs]e)/i.test(name);
}
function publisherEvidence(directory, manifest) {
  const artifacts = [];
  const components = /* @__PURE__ */ new Map();
  if (manifest.name !== "posthog-js") return { artifacts, components: [] };
  for (const file of ["dist/module.no-external.js", "dist/posthog-recorder.js"]) {
    const mapFile = `${file}.map`;
    if (!existsSync(join(directory, mapFile))) throw new Error(`Missing publisher provenance: ${manifest.name}/${mapFile}`);
    const mapBytes = readFileSync(join(directory, mapFile));
    const map = JSON.parse(mapBytes.toString("utf8"));
    artifacts.push({ file: mapFile, sha256: createHash("sha256").update(mapBytes).digest("hex") });
    if (existsSync(join(directory, file))) artifacts.push({ file, sha256: createHash("sha256").update(readFileSync(join(directory, file))).digest("hex") });
    for (const source of map.sources) {
      const match = /\/links\/@\/(.+?)\/(\d+\.\d+\.\d+[^/]*)\/[^/]+\/node_modules\//.exec(source);
      if (match) {
        components.set(`${match[1]}@${match[2]}`, {
          name: match[1],
          version: match[2],
          source: `https://unpkg.com/${manifest.name}@${manifest.version}/${mapFile}`,
          publisherSource: source
        });
      } else if (source.startsWith("../../rrweb/")) {
        const name = `publisher-embedded:${source.slice("../../".length)}`;
        components.set(name, { name, version: `unresolved-in-${manifest.name}-${manifest.version}`, source: `https://unpkg.com/${manifest.name}@${manifest.version}/${mapFile}`, publisherSource: source });
      }
    }
  }
  return { artifacts, components: [...components.values()].sort((left, right) => `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`, "en")) };
}
function packageRecord(path) {
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const directory = dirname(path);
  const license = typeof manifest.license === "string" ? manifest.license : manifest.license?.type ?? "UNKNOWN";
  const referred = /^SEE LICENSE IN ([\w.-]+)$/i.exec(license)?.[1];
  const noticePaths = readdirSync(directory).filter((name) => isNoticeFile(name) || name === referred).filter((name) => !name.endsWith(".json"));
  if (manifest.name === "node-pty" && existsSync(join(directory, "deps/winpty/LICENSE"))) noticePaths.push("deps/winpty/LICENSE");
  const texts = noticePaths.sort().flatMap((name) => {
    try {
      return [{ file: name, text: readFileSync(join(directory, name), "utf8") }];
    } catch {
      return [];
    }
  });
  const publisher = publisherEvidence(directory, manifest);
  const provenance = publisher.artifacts.length ? { artifacts: publisher.artifacts, embeddedComponents: publisher.components } : {};
  return {
    name: manifest.name,
    version: manifest.version,
    license,
    flag: licenseFlag(license),
    textStatus: texts.length ? "preserved" : "missing-owner-review",
    source: `https://registry.npmjs.org/${manifest.name}/${manifest.version}`,
    texts,
    ...provenance,
    evidence: createHash("sha256").update(JSON.stringify({ license, texts, ...provenance })).digest("hex")
  };
}
var VENDORED = [
  { name: "noto-emoji-animation", directory: "apps/studio/src/renderer/src/canvas/emote/emoji", license: "CC-BY-4.0", source: "https://googlefonts.github.io/noto-emoji-animation/", notice: "CREDITS.txt" }
];
function vendoredRecords(root, moduleFiles) {
  const bundled = [...moduleFiles].map((id) => id.split("?")[0]);
  const inBuild = ({ directory }) => existsSync(join(root, directory)) && bundled.some((id) => id.startsWith(`${realpathSync(join(root, directory))}/`));
  return VENDORED.filter(inBuild).map(({ name, directory, license, source, notice }) => {
    const folder = join(root, directory);
    const files = readdirSync(folder).filter((file) => file !== notice).sort();
    const hash = createHash("sha256");
    for (const file of files) hash.update(file).update(readFileSync(join(folder, file)));
    const texts = [{ file: notice, text: readFileSync(join(folder, notice), "utf8") }];
    return {
      name,
      version: `sha256-${hash.digest("hex").slice(0, 16)}`,
      license,
      flag: licenseFlag(license),
      textStatus: "preserved",
      source,
      texts,
      evidence: createHash("sha256").update(JSON.stringify({ license, texts })).digest("hex")
    };
  });
}
function runtimePackages(path, seen = /* @__PURE__ */ new Set(), result = /* @__PURE__ */ new Map()) {
  path = realpathSync(path);
  if (seen.has(path)) return result;
  seen.add(path);
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest.name !== "@studio/app") result.set(`${manifest.name}@${manifest.version}`, packageRecord(path));
  if (manifest.name === "electron") return result;
  const required = /* @__PURE__ */ new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]);
  for (const name of required) {
    if (manifest.peerDependenciesMeta?.[name]?.optional || manifest.optionalDependencies?.[name]) continue;
    runtimePackages(packagePath(name, path), seen, result);
  }
  const optionalNames = /* @__PURE__ */ new Set([
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependenciesMeta ?? {}).filter((name) => manifest.peerDependenciesMeta[name].optional)
  ]);
  for (const name of optionalNames) {
    let optional;
    try {
      optional = packagePath(name, path);
    } catch {
      continue;
    }
    runtimePackages(optional, seen, result);
  }
  return result;
}
function assertCovered(records, inventory) {
  const entries = new Map(inventory.map((entry) => [`${entry.name}@${entry.version}`, entry]));
  for (const record of records) {
    const key = `${record.name}@${record.version}`;
    const entry = entries.get(key);
    if (!entry) throw new Error(`Missing third-party notice: ${key}`);
    if (record.evidence && entry.evidence !== record.evidence) throw new Error(`Changed third-party license: ${key}`);
    if (record.license && entry.license !== record.license) throw new Error(`Changed third-party license: ${key}`);
    if (!entry.license || !Array.isArray(entry.texts)) throw new Error(`Invalid third-party inventory: ${key}`);
    if (record.embeddedComponents?.length) assertCovered(record.embeddedComponents, inventory);
  }
}
function renderNotice(inventory) {
  return "Third-party notices\n\nThis file preserves upstream license and attribution evidence.\nIt does not license Onlook or grant rights to trademarks or unverified assets.\nEntries marked for review are not a statement of publication clearance.\n\n" + [...inventory].sort((left, right) => `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`, "en")).map((entry) => `${"=".repeat(72)}
${entry.name}@${entry.version}
License: ${entry.license}
Review: ${entry.flag}
Source: ${entry.source}
` + (entry.additionalNotices ?? []).map(({ file, sha256 }) => `Additional notice: ${file} (audit snapshot SHA-256 ${sha256}; packaged copy is target-specific)
`).join("") + "\n" + (entry.texts.length ? entry.texts.map(({ file, text }) => `--- ${file} ---
${text}`).join("\n\n") : "No upstream license text was found. Owner review is required.\n")).join("\n\n");
}
function buildPackages(root, moduleFiles) {
  const seen = /* @__PURE__ */ new Set();
  const records = runtimePackages(join(root, "apps/studio/package.json"), seen);
  for (const id of moduleFiles) {
    if (!id.includes("/node_modules/") || id.startsWith("\0")) continue;
    let directory = dirname(id.split("?")[0]);
    while (directory.includes("/node_modules/")) {
      const path = join(directory, "package.json");
      if (existsSync(path)) {
        const manifest = JSON.parse(readFileSync(path, "utf8"));
        if (manifest.name && manifest.version) {
          runtimePackages(path, seen, records);
          break;
        }
      }
      directory = dirname(directory);
    }
  }
  return [...records.values()];
}
function thirdPartyPlugin(root, starterPins = {}) {
  const packages = /* @__PURE__ */ new Map();
  let activeBuilds = 0;
  return {
    name: "studio-third-party-notices",
    apply: "build",
    buildStart() {
      if (activeBuilds === 0) packages.clear();
      activeBuilds++;
    },
    buildEnd() {
      activeBuilds--;
    },
    generateBundle() {
      const watchedAssets = this.getWatchFiles().filter((path) => /\.(css|scss|sass|less|woff2?|otf|ttf|png|jpe?g|svg|webp)(\?|$)/i.test(path));
      const moduleFiles = /* @__PURE__ */ new Set([...this.getModuleIds(), ...watchedAssets]);
      for (const entry of [...buildPackages(root, moduleFiles), ...vendoredRecords(root, moduleFiles)]) {
        packages.set(`${entry.name}@${entry.version}`, entry);
      }
      if (activeBuilds > 0) return;
      const entries = [...packages.values()];
      this.emitFile({ type: "asset", fileName: "third-party.json", source: JSON.stringify(entries, null, 2) + "\n" });
      if (process.env.STUDIO_COLLECT_NOTICES === "1") return;
      const inventory = JSON.parse(readFileSync(join(root, "compliance/dependencies.json"), "utf8"));
      assertCovered(entries, inventory);
      assertCovered(Object.entries(starterPins).map(([name, version]) => ({ name, version })), inventory);
      const notice = renderNotice(inventory);
      if (readFileSync(join(root, "NOTICE"), "utf8") !== notice) throw new Error("NOTICE is stale. Regenerate third-party notices.");
      this.emitFile({ type: "asset", fileName: "NOTICE", source: notice });
    }
  };
}

// src/main/starter/scaffold.ts
import { join as join4 } from "node:path";

// src/main/fs-atomic.ts
import { closeSync, constants, fchmodSync, fsyncSync, mkdirSync, openSync, readdirSync as readdirSync2, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname as dirname2, join as join3 } from "node:path";

// src/main/env/platform.ts
import { join as join2 } from "node:path";

// src/main/fs-atomic.ts
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";

// src/main/starter/scaffold.ts
var STARTER_PORT_GUARD_JS = `const PORT = Number(process.env.PORT);
if (!Number.isInteger(PORT) || PORT <= 0) {
  console.error('PORT must be set to the port to listen on');
  process.exit(2);
}`;
var STARTER_BACKSTOP_JS = `const parentPort =
  process.parentPort ??
  (typeof process.send === 'function'
    ? { on: (_event, listener) => process.on('message', (data) => listener({ data })) }
    : undefined);
if (parentPort) {
  const parentPid = Number(process.env.STARTER_PARENT_PID ?? process.ppid);
  let deadline;
  const arm = (windowMs) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      try {
        process.kill(parentPid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') {
          process.exit(3);
          return;
        }
      }
      arm(windowMs);
    }, windowMs);
  };
  arm(15000);
  parentPort.on('message', (event) => {
    const message = event.data;
    if (message && message.type === 'heartbeat' && Number.isFinite(message.windowMs)) {
      arm(message.windowMs);
    }
  });
}`;

// src/main/starter/adapters/react.ts
var REACT_PINS = {
  "@tanstack/react-router": "1.170.32",
  "@tanstack/router-plugin": "1.168.35",
  "@types/react": "19.2.18",
  "@types/react-dom": "19.2.5",
  "@vitejs/plugin-react": "6.1.0",
  react: "19.2.8",
  "react-dom": "19.2.8",
  typescript: "5.9.3",
  vite: "8.2.2"
};
var SERVER_MJS = `import { createServer } from 'vite';
${STARTER_PORT_GUARD_JS}
const server = await createServer({ server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'silent' });
await server.listen();
console.log('starter ready http://127.0.0.1:' + PORT);
${STARTER_BACKSTOP_JS}
`;

// electron.vite.config.ts
function commitSha() {
  const result = spawnSync2("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
    cwd: import.meta.dirname
  });
  return result.status === 0 ? (result.stdout ?? "").trim() : "unknown";
}
var CLOUD_EDITION = resolve2(import.meta.dirname, "../../packages/i18n/src/edition/cloud.js");
function editionStringsPlugin(cloud) {
  return {
    name: "edition-strings",
    enforce: "pre",
    resolveId(source, importer) {
      if (cloud || importer === void 0 || !source.startsWith(".")) return null;
      return resolve2(dirname3(importer), source) === CLOUD_EDITION ? resolve2(import.meta.dirname, "../../packages/i18n/src/edition/source.ts") : null;
    }
  };
}
function zodProseAnnotationPlugin() {
  return {
    name: "zod-prose-annotation",
    enforce: "pre",
    transform(code, id) {
      if (!/\/node_modules\/zod\/v4\/core\/(?:util|regexes)\.(?:js|cjs)$/.test(id.replaceAll("\\", "/"))) return null;
      const corrected = code.replace("// Wrapped in a `@__PURE__` IIFE:", "// Wrapped in an IIFE:").replace("esbuild will not drop a `@__PURE__` call whose own argument", "esbuild will not drop a pure call whose own argument");
      return corrected === code ? null : { code: corrected, map: null };
    }
  };
}
var envDir = resolve2(import.meta.dirname, "../..");
var bootEntry = resolve2(import.meta.dirname, "src/renderer/src/boot.ts");
var bootScript = {
  name: "studio-boot-ground",
  transformIndexHtml: {
    order: "post",
    handler(html, ctx) {
      if (!ctx.filename.endsWith("index.html")) return html;
      const built = Object.values(ctx.bundle ?? {}).find((output) => output.type === "chunk" && output.name === "boot");
      if (ctx.bundle !== void 0 && built === void 0) throw new Error("studio-boot-ground: the renderer build produced no `boot` chunk");
      if (built?.imports?.length) throw new Error(`studio-boot-ground: \`boot\` must import nothing, or it loads with the bundle it covers; it imports ${built.imports.join(", ")}`);
      if (!html.includes('<script type="module"')) throw new Error("studio-boot-ground: index.html has no module script to inject ahead of");
      const tag = `<script type="module" crossorigin src="${built ? `./${built.fileName}` : "/src/boot.ts"}"></script>
    `;
      return html.replace('<script type="module"', `${tag}<script type="module"`);
    }
  }
};
var LOCAL_PROVIDER = resolve2(import.meta.dirname, "src/main/cloud/local.ts");
function buildEnvironment(mode) {
  return { ...loadEnv(mode, envDir, "STUDIO_"), ...process.env };
}
function bakedFlagDefaults(env) {
  const flagDefaults = (env["STUDIO_FLAG_DEFAULTS"] ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const unknownFlags = flagDefaults.filter((key) => !Object.hasOwn(FLAGS, key) && !RETIRED_FLAGS.includes(key));
  if (unknownFlags.length) throw new Error(`Unknown STUDIO_FLAG_DEFAULTS: ${unknownFlags.join(", ")}`);
  return flagDefaults;
}
function createStudioConfig(options = {}) {
  return defineConfig(({ mode }) => studioConfig(options, buildEnvironment(mode)));
}
var electron_vite_config_default = createStudioConfig();
function studioConfig(options, env) {
  const flagDefaults = bakedFlagDefaults(env);
  const cloud = options.edition === "cloud";
  const telemetry = env["STUDIO_TELEMETRY"] !== "0";
  return {
    main: {
      envDir,
      resolve: {
        alias: {
          "@onlook/cloud-provider": options.providerEntry ?? LOCAL_PROVIDER
        }
      },
      define: {
        __COMMIT_SHA__: JSON.stringify(commitSha()),
        "import.meta.env.MAIN_VITE_TELEMETRY": JSON.stringify(String(telemetry)),
        __OFFICIAL_BUILD__: JSON.stringify(cloud),
        "import.meta.env.MAIN_VITE_FLAG_DEFAULTS": JSON.stringify(flagDefaults.join(",")),
        "import.meta.env.MAIN_VITE_CLOUD_BUILD": JSON.stringify(cloud ? commitCount(envDir) : 0),
        "import.meta.env.MAIN_VITE_ONLOOK_CLOUD": JSON.stringify(String(cloud)),
        "import.meta.env.RENDERER_VITE_ONLOOK_CLOUD": JSON.stringify(String(cloud)),
        ...options.defines
      },
      // Externalizes `dependencies`, bundles the rest: workspace packages are
      // devDependencies because electron-builder v26 mis-resolves `workspace:*`.
      plugins: [externalizeDepsPlugin(), thirdPartyPlugin(envDir, REACT_PINS), editionStringsPlugin(cloud), zodProseAnnotationPlugin(), {
        name: "telemetry-build-selection",
        enforce: "pre",
        resolveId(source, importer) {
          if (importer === void 0 || !source.startsWith(".")) return null;
          const path = resolve2(dirname3(importer), source);
          if (!telemetry && path === resolve2(import.meta.dirname, "src/main/telemetry/index.js")) return resolve2(import.meta.dirname, "src/main/telemetry/disabled.ts");
          if ((!telemetry || !cloud) && path === resolve2(import.meta.dirname, "src/main/log/export.js")) return resolve2(import.meta.dirname, "src/main/log/export-disabled.ts");
          return null;
        }
      }],
      build: {
        minify: false,
        rollupOptions: {
          input: {
            index: resolve2(import.meta.dirname, "src/main/index.ts"),
            "transcript-worker": resolve2(import.meta.dirname, "src/main/agent-host/transcript-worker.ts")
          }
        }
      }
    },
    /**
     * `cjs` for the whole target: the `guest` webview preload is sandboxed and cannot
     * be ESM, and electron-vite's preload validator throws on more than one output
     * format per target (ONL-1779). Flipping it moves the `.cjs` preload paths in
     * `main/index.ts` and `main/frames/index.ts` with it.
     */
    preload: {
      plugins: [thirdPartyPlugin(envDir, REACT_PINS), zodProseAnnotationPlugin()],
      envDir,
      build: {
        minify: false,
        isolatedEntries: true,
        externalizeDeps: false,
        rollupOptions: {
          input: {
            index: resolve2(import.meta.dirname, "src/preload/index.ts"),
            chrome: resolve2(import.meta.dirname, "src/preload/chrome.ts"),
            "task-manager": resolve2(import.meta.dirname, "src/preload/task-manager.ts"),
            preview: resolve2(import.meta.dirname, "src/preload/preview.ts"),
            guest: resolve2(import.meta.dirname, "src/preload/guest.ts")
          },
          output: { format: "cjs" }
        }
      }
    },
    renderer: {
      define: {
        "import.meta.env.RENDERER_VITE_ONLOOK_CLOUD": JSON.stringify(String(cloud)),
        "import.meta.env.RENDERER_VITE_TELEMETRY": JSON.stringify(String(telemetry))
      },
      envDir,
      root: resolve2(import.meta.dirname, "src/renderer"),
      resolve: {
        alias: {
          "@renderer": resolve2(import.meta.dirname, "src/renderer/src"),
          ...!cloud ? {
            "./replay/index.js": resolve2(import.meta.dirname, "src/renderer/src/replay/disabled.ts"),
            "../replay/index.js": resolve2(import.meta.dirname, "src/renderer/src/replay/disabled.ts")
          } : {}
        }
      },
      build: {
        ...env["STUDIO_FAST_BUILD"] === "1" ? { minify: false } : {},
        rollupOptions: {
          // Both pages sit at the renderer root: electron-vite's dev server serves
          // from there, so `${ELECTRON_RENDERER_URL}/chrome.html` resolves in dev
          // exactly as `out/renderer/chrome.html` does when packaged (ONL-2206).
          input: {
            index: resolve2(import.meta.dirname, "src/renderer/index.html"),
            chrome: resolve2(import.meta.dirname, "src/renderer/chrome.html"),
            "task-manager": resolve2(import.meta.dirname, "src/renderer/task-manager.html"),
            preview: resolve2(import.meta.dirname, "src/renderer/preview.html"),
            boot: bootEntry
          }
        }
      },
      // A dependency first seen after a view loaded re-bundles them all and the view's React splits in two, so the subpath families are never discovered late (ONL-2960).
      optimizeDeps: {
        force: true,
        exclude: ["@central-icons-react/round-outlined-radius-1-stroke-1.5"],
        include: ["@astryxdesign/core/[A-Z]*"]
      },
      plugins: [studioReact(), bootScript, thirdPartyPlugin(envDir, REACT_PINS), editionStringsPlugin(cloud), zodProseAnnotationPlugin(), {
        name: "replay-build-selection",
        enforce: "pre",
        resolveId(source, importer) {
          if (importer === void 0 || !source.startsWith(".") || telemetry && cloud) return null;
          return resolve2(dirname3(importer), source) === resolve2(import.meta.dirname, "src/renderer/src/replay/index.js") ? resolve2(import.meta.dirname, "src/renderer/src/replay/disabled.ts") : null;
        }
      }]
    }
  };
}
export {
  createStudioConfig,
  electron_vite_config_default as default,
  editionStringsPlugin
};
