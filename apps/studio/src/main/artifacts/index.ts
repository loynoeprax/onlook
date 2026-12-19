import { dialog, webContents } from 'electron';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { handle } from '../ipc/bridge.js';
import { senderProject } from '../ipc/project-scope.js';
import { canonicalPath } from '../lib/canonical-path.js';
import { exportArtifact, type ArtifactExportRefusal } from './export.js';
import { MAX_ARTIFACT_RASTER_PIXELS } from './assets.js';
import { importArtifactFromProject } from './import.js';
import { artifactPrivacyIssues } from './privacy.js';
import { artifactReferences } from './references.js';
import { electronImageOps } from '../canvas/thumbnail/compose.js';
import { hasWorkbenchProfile } from '../workbench/store.js';
import { dialogParent } from '../window/host.js';
import { writeAtomicFile } from '../fs-atomic.js';
import { broadcastToRenderers } from '../tabs/broadcast.js';
import { workspaceOf } from '../tabs/views.js';
import { knownProject } from '../workspace/store.js';
import { capture } from '../telemetry/index.js';
import { t } from '@studio/i18n';
import {
  IPC_INVOKE,
  IPC_EMIT,
  samplePageUrl,
  type ArtifactCreated,
  type ArtifactId,
  type ArtifactSummary,
  isArtifactId,
} from '@studio/events';
import { artifactStore } from './instance.js';
import { artifactsSession, installArtifactSessionPolicies } from './session.js';
import { starterPage } from './starter.js';
import { captureArtifactPreview } from './preview.js';
import { installArtifactPreviews } from './preview-instance.js';
import { onArtifactContentChanged } from './changes.js';
import { createArtifactPreviewHandler, artifactRendererAdmitted } from './preview-admission.js';
import { tabHost } from '../tabs/host.js';
import { joinArtifactPdf, printArtifactPage } from './pdf.js';
import { createArtifactPickHandler } from './pick.js';
import { createArtifactTextHandlers } from './text.js';
import { createArtifactPageStateHandler } from './page-state.js';
import { canvasSnapshotFor } from '../canvas/index.js';
import { createArtifactRenameHandler } from './rename.js';
import { createArtifactSearchHandler, createArtifactTextSearch } from './search.js';
import { createArtifactDeleteHandler } from './delete.js';
import { recordArtifactAction } from './telemetry.js';
import { manifestPagePath } from './manifest.js';
import { createImageExportHandler } from '../canvas/image-export.js';
import { captureExportImage } from '../canvas/image-capture.js';
import { frameBindings } from '../frames/bindings.js';
import { createFrameAttachHandler } from '../canvas/frame-attach.js';
import { createFrameReadyHandler } from '../canvas/frame-ready.js';
import { framesSession } from '../frames/partition.js';
import { ARTIFACT_PREVIEW_SIZE, withArtifactPageContents } from './preview.js';
import { offscreenRenderQueue } from './render-queue.js';
import { IMAGE_EXPORT_FORMATS, imageCaptureFailure, imageExportName } from '../canvas/image-export.js';
import { createImageTargetResolver } from '../canvas/image-target.js';

function exportRefusalMessage(reason: ArtifactExportRefusal): string {
  switch (reason) {
    case 'missing': return t('artifact.export.missing');
    case 'newer-reader': return t('artifact.export.newerReader');
    case 'files': return t('artifact.export.files');
    case 'privacy': return t('artifact.export.privacy');
    case 'references': return t('artifact.export.references');
    case 'too-large': return t('artifact.export.tooLarge');
  }
}

export function installArtifacts(): void {
  const renderers = () => tabHost()?.everyRenderer() ?? [];
  // Each handler below looks the sender up again after every wait: the view may have left the Project meanwhile.
  const frameReady = createFrameReadyHandler<Electron.IpcMainInvokeEvent>({
    admitted: event => artifactRendererAdmitted(event, renderers()),
    workspace: workspaceOf,
    snapshot: canvasSnapshotFor,
    readiness: (sender, docId, node, webContentsId) => frameBindings.readiness(sender, docId, node, webContentsId),
  });
  handle(IPC_INVOKE.canvasFrameReady, (_project, request, event) => frameReady(event, request), () => 'pending');
  const frameAttach = createFrameAttachHandler<Electron.IpcMainInvokeEvent>({
    admitted: event => artifactRendererAdmitted(event, renderers()),
    workspace: workspaceOf,
    snapshot: canvasSnapshotFor,
    browserUrl: (sender, docId, node) => frameBindings.browserUrl(sender, docId, node),
    sampleUrl: async node => {
      const read = await artifactStore().read(node.content.sampleId);
      const path = read.outcome === 'resolved' ? manifestPagePath(read.manifest, node.content.pagePath) : undefined;
      return path === undefined ? undefined : samplePageUrl(node.content.sampleId, path);
    },
    issue: (sender, docId, node, url) => frameBindings.issue(sender, docId, node, url),
  });
  handle(IPC_INVOKE.canvasFrameAttach, (_project, request, event) => frameAttach(event, request), () => null);
  const exportImage = createImageExportHandler<Electron.IpcMainInvokeEvent>({
    admitted: event => artifactRendererAdmitted(event, renderers()),
    target: createImageTargetResolver({
      admitted: event => artifactRendererAdmitted(event, renderers()),
      workspace: workspaceOf,
      snapshot: canvasSnapshotFor,
      boundGuest: (sender, docId, node, pageUrl) => frameBindings.guest(sender, docId, node, pageUrl) as Electron.WebContents | undefined,
      session: kind => kind === 'sample' ? artifactsSession() : framesSession(),
      sample: async (id, pagePath) => {
        const revision = previews.revision(id);
        const read = await artifactStore().read(id);
        const path = read.outcome === 'resolved' ? manifestPagePath(read.manifest, pagePath) : undefined;
        return read.outcome === 'resolved' && path !== undefined ? { title: read.manifest.title, revision, pagePath: path } : undefined;
      },
      revision: id => previews.revision(id),
      navigation: (boundGuest, changed) => {
        const guest = boundGuest as Electron.WebContents;
        const onNavigation = (_event: Electron.Event, _url: string, _inPlace: boolean, isMainFrame: boolean): void => { if (isMainFrame) changed(); };
        guest.on('did-start-navigation', onNavigation);
        return () => { guest.removeListener('did-start-navigation', onNavigation); };
      },
      capture: (guest, width, height, format) => {
        return captureExportImage(guest as Electron.WebContents, width, height, format);
      },
    }),
    choose: async (name, extension) => {
      const options = { title: t('canvas.export.dialogTitle'), defaultPath: name, filters: [{ name: t(extension === 'jpg' ? 'canvas.export.jpeg' : 'canvas.export.png'), extensions: [extension] }] };
      const parent = dialogParent();
      const chosen = parent === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(parent, options);
      return chosen.canceled ? undefined : chosen.filePath;
    },
    write: (path, bytes) => writeAtomicFile(path, Buffer.from(bytes)),
  });
  handle(IPC_INVOKE.canvasExportImage, (_project, request, event) => exportImage(event, request), () => ({ outcome: 'refused', reason: t('canvas.export.unavailable') }));
  installArtifactSessionPolicies(artifactsSession(), artifactStore());

  artifactStore().rebuildIndexOnce();
  const previews = installArtifactPreviews(captureArtifactPreview);
  const search = createArtifactTextSearch(artifactStore());
  onArtifactContentChanged(() => search.invalidate());
  handle(IPC_INVOKE.artifactSearch, createArtifactSearchHandler({renderers, search: async (query, wanted) => {const result = await search.search(query, wanted); if (result.outcome === 'ready') recordArtifactAction('searched', result.matches.length); return result;}}));
  handle(IPC_INVOKE.artifactRename, createArtifactRenameHandler({renderers, store: artifactStore(), changed: (artifactId) => {broadcastToRenderers(IPC_EMIT.artifactChanged, {artifactId}); recordArtifactAction('renamed', 1);}}));
  handle(IPC_INVOKE.artifactPreview, createArtifactPreviewHandler({
    renderers,
    request: (request, wanted) => previews.request(request, wanted),
  }));
  handle(IPC_INVOKE.artifactPreviewHeld, createArtifactPreviewHandler({
    renderers,
    request: async (request, wanted) => {
      const held = await previews.held(request);
      return wanted() ? held : { outcome: 'unavailable' };
    },
  }));
  handle(IPC_INVOKE.artifactList, () => artifactStore().list());
  handle(IPC_INVOKE.artifactPageState, createArtifactPageStateHandler({
    renderers, store: artifactStore(), revision: (artifactId) => previews.revision(artifactId),
  }));
  const pick = createArtifactPickHandler({
    renderers,
    guest: (id) => webContents.fromId(id) ?? undefined,
    session: artifactsSession,
    revision: (artifactId) => previews.revision(artifactId),
    node: async (senderId, nodeId) => {
      const cwd = workspaceOf(senderId);
      if (cwd === undefined) return undefined;
      const node = (await canvasSnapshotFor(cwd)).doc?.nodes[nodeId];
      if (!node || node.kind !== 'sample') return undefined;
      const read = await artifactStore().read(node.content.sampleId);
      if (read.outcome !== 'resolved') return undefined;
      const pagePath = manifestPagePath(read.manifest, node.content.pagePath);
      if (pagePath === undefined) return undefined;
      return { ...node, artifactUpdatedAt: read.manifest.updatedAt, content: { ...node.content, pagePath } };
    },
  });
  handle(IPC_INVOKE.artifactPick, (_project, request, event) => pick(event, request), () => ({ outcome: 'unavailable' }));
  const text = createArtifactTextHandlers({
    renderers,
    scope: workspaceOf,
    guest: id => webContents.fromId(id) ?? undefined,
    boundGuest: (sender, target, url) => frameBindings.guest(sender, target.docId, target.node, url),
    session: artifactsSession,
    revision: artifactId => previews.revision(artifactId),
    store: artifactStore(),
    projectNames: senderId => {
      const cwd = workspaceOf(senderId);
      const project = cwd === undefined ? undefined : knownProject(cwd);
      return project === undefined || project.internal === 'artifacts' ? [] : [project.sourceRepoName];
    },
    node: async (senderId, nodeId) => {
      const cwd = workspaceOf(senderId);
      if (cwd === undefined) return undefined;
      const snapshot = await canvasSnapshotFor(cwd);
      if (workspaceOf(senderId) !== cwd) return undefined;
      const node = snapshot.doc?.nodes[nodeId];
      if (!snapshot.doc || !node || node.kind !== 'sample') return undefined;
      const read = await artifactStore().read(node.content.sampleId);
      if (workspaceOf(senderId) !== cwd || read.outcome !== 'resolved') return undefined;
      const pagePath = manifestPagePath(read.manifest, node.content.pagePath);
      return pagePath === undefined ? undefined : {node, docId: snapshot.doc.docId, updatedAt: read.manifest.updatedAt, pagePath};
    },
    changed: artifactId => {
      broadcastToRenderers(IPC_EMIT.artifactChanged, {artifactId});
      capture('artifact_edited', {page_count: 1, first_write: false});
    },
  });
  handle(IPC_INVOKE.artifactTextPrepare, (_project, request, event) => text.prepare(event, request), () => ({ outcome: 'unavailable' }));
  // A token is prepared inside a Project, so a view showing none holds no live one.
  handle(IPC_INVOKE.artifactTextSave, (_project, request, event) => text.save(event, request), () => ({ outcome: 'stale' }));
  handle(IPC_INVOKE.artifactExport, async (sending, request, event) => {
    const wanted = () => artifactRendererAdmitted(event, renderers());
    if (!wanted() || typeof request !== 'object' || request === null || !isArtifactId(request.artifactId) || (request.format !== undefined && !['html', 'pdf', ...IMAGE_EXPORT_FORMATS].includes(request.format))) return { outcome: 'refused' as const, reason: t('artifact.export.unavailable') };
    const format = request.format ?? 'html';
    const revision = previews.revision(request.artifactId);
    const project = knownProject(sending.root);
    const exported = await exportArtifact(artifactStore(), request.artifactId, project === undefined || project.internal === 'artifacts' ? [] : [project.sourceRepoName]);
    if (!exported.ok) {
      capture('artifact_export_result', { outcome: 'refused', count: 1 });
      return { outcome: 'refused' as const, reason: exportRefusalMessage(exported.reason) };
    }
    const opened = await artifactStore().read(request.artifactId);
    if (opened.outcome !== 'resolved' || opened.readOnly) return { outcome: 'refused' as const, reason: t('artifact.export.unavailable') };
    const current = async () => {
      const read = await artifactStore().read(request.artifactId);
      return wanted() && previews.revision(request.artifactId) === revision && read.outcome === 'resolved' && !read.readOnly && read.manifest.updatedAt === opened.manifest.updatedAt;
    };
    const imageFormat = format !== 'html' && format !== 'pdf' ? format : undefined;
    const extension = imageFormat === 'jpeg' ? 'jpg' : imageFormat === undefined ? format : 'png';
    const options = { title: t('artifact.export.dialogTitle'), defaultPath: imageFormat ? imageExportName(exported.title, imageFormat) : `${exported.title.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 80) || 'artifact'}.${format}`, filters: [{ name: t(imageFormat === 'jpeg' ? 'canvas.export.jpeg' : imageFormat ? 'canvas.export.png' : format === 'pdf' ? 'artifact.export.pdfFileType' : 'artifact.export.fileType'), extensions: [extension] }] };
    const parent = dialogParent();
    try {
      const chosen = parent === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(parent, options);
      if (chosen.canceled || chosen.filePath === undefined) {
        capture('artifact_export_result', { outcome: 'cancelled', count: 1 });
        return { outcome: 'cancelled' as const };
      }
      if (!await current()) return { outcome: 'refused' as const, reason: t('artifact.export.changed') };
      const output = imageFormat
        ? await offscreenRenderQueue.run(wanted, () => withArtifactPageContents({ artifactId: request.artifactId, pagePath: opened.manifest.pages[0]!.path, updatedAt: opened.manifest.updatedAt }, contents => captureExportImage(contents, ARTIFACT_PREVIEW_SIZE.width, ARTIFACT_PREVIEW_SIZE.height, imageFormat), 15_000, imageFormat === 'png-2x' ? 2 : 1))
        : format === 'pdf'
        ? Buffer.from(await joinArtifactPdf(opened.manifest, { current, print: (page) => printArtifactPage(opened.manifest, page, () => wanted() && previews.revision(request.artifactId) === revision) }))
        : exported.html;
      if (!await current()) return { outcome: 'refused' as const, reason: t('artifact.export.changed') };
      try { writeAtomicFile(chosen.filePath, typeof output === 'string' ? output : Buffer.from(output)); }
      catch {
        capture('artifact_export_result', { outcome: 'refused', count: 1 });
        return { outcome: 'refused' as const, reason: t('artifact.export.writeFailed') };
      }
      capture('artifact_export_result', { outcome: 'saved', count: 1 });
      return { outcome: 'saved' as const, name: basename(chosen.filePath), location: chosen.filePath };
    } catch (error) {
      capture('artifact_export_result', { outcome: 'refused', count: 1 });
      return { outcome: 'refused' as const, reason: imageFormat ? imageCaptureFailure(error, t('canvas.export.failed')) : t('artifact.export.writeFailed') };
    }
  }, () => ({ outcome: 'refused', reason: t('artifact.export.unavailable') }));

const DEFAULT_WORKSPACE_HTML_ENTRIES = [
  'index.html',
  'public/index.html',
  'dist/index.html',
  'build/index.html',
] as const;
const MAX_FALLBACK_HTML_BYTES = 2 * 1024 * 1024;
const MAX_INLINE_CSS_BYTES = 512 * 1024;

function resolveWorkspaceRegularFile(root: string, candidateRel: string): string | null {
  const trimmed = candidateRel.trim();
  if (!trimmed || trimmed.includes('\0') || isAbsolute(trimmed)) return null;
  const target = resolve(root, trimmed);
  const rel = relative(root, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;

  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    try {
      const st = lstatSync(current);
      if (st.isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  try {
    if (!lstatSync(target).isFile()) return null;
  } catch {
    return null;
  }
  return rel.replace(/\\/g, '/');
}

function sanitizeInlineCss(cssText: string): string {
  return cssText
    .replace(/@import\s+(?:url\([^)]*\)|["'][^"']*["'])[^;]*;?/gi, '')
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi, (match, dq?: string, sq?: string, bare?: string) => {
      const ref = (dq ?? sq ?? bare ?? '').trim();
      if (/^data:image\/(?:png|jpeg);base64,[a-z\d+/=]+$/i.test(ref)) return match;
      return 'none';
    });
}

function tryBuildInlineFallbackHtml(
  cwd: string,
  htmlRel: string,
  rawHtml: string,
  projectNames: readonly string[],
): string | null {
  if (!rawHtml.trim() || rawHtml.includes('\0')) return null;
  if (!/<(?:!doctype|html|head|body|main|section|article|div|svg)\b/i.test(rawHtml)) return null;

  const htmlDir = dirname(resolve(cwd, htmlRel));
  let html = rawHtml;

  // Replace stylesheet <link> tags pointing to local regular .css files inside cwd with <style>, strip other <link> tags.
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet)\b/i.test(tag)) return '';
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const rawHref = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').split(/[?#]/)[0]?.trim() ?? '';
    if (!rawHref || /^(?:https?:|\/\/|data:)/i.test(rawHref)) return '';
    const candidateAbs = rawHref.startsWith('/') ? resolve(cwd, rawHref.slice(1)) : resolve(htmlDir, rawHref);
    const relToRoot = relative(cwd, candidateAbs);
    const safeCssRel = resolveWorkspaceRegularFile(cwd, relToRoot);
    if (!safeCssRel || extname(safeCssRel).toLowerCase() !== '.css') return '';
    try {
      const cssAbs = join(cwd, safeCssRel);
      const st = lstatSync(cssAbs);
      if (st.size > MAX_INLINE_CSS_BYTES) return '';
      const cssContent = readFileSync(cssAbs, 'utf8');
      if (cssContent.includes('\0')) return '';
      return `<style>\n${sanitizeInlineCss(cssContent)}\n</style>`;
    } catch {
      return '';
    }
  });

  // Strip disallowed embedded/media elements.
  html = html
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<(iframe|object|embed|video|audio)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:iframe|object|embed|video|audio|source|track)\b[^>]*\/?>/gi, '');

  // Keep only self-contained classic inline <script> blocks; drop module/external scripts.
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs: string, body: string) => {
    if (/\bsrc\s*=/i.test(attrs) || /\btype\s*=\s*["']?module\b/i.test(attrs)) return '';
    try {
      artifactReferences(body, '.js');
      return full;
    } catch {
      return '';
    }
  });

  // Sanitize inline <style> blocks and style="" attributes so external url(...) references do not fail portable validation.
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, attrs: string, body: string) => {
    return `<style${attrs}>${sanitizeInlineCss(body)}</style>`;
  });

  // Strip external/unresolved src, srcset, href, action, formaction attributes while preserving #hash and allowed data URIs.
  html = html.replace(
    /\s(src|srcset|href|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (attrMatch, attrName: string, dq?: string, sq?: string, bare?: string) => {
      const name = attrName.toLowerCase();
      const val = (dq ?? sq ?? bare ?? '').trim();
      if (name === 'href' && val.startsWith('#')) return attrMatch;
      if (name === 'src' && /^data:image\/(?:png|jpeg);base64,[a-z\d+/=]+$/i.test(val)) return attrMatch;
      return '';
    },
  );

  // Reject empty SPA mount shells (e.g. only `<div id="root"></div>`) so we return a clear error instead of a blank page.
  const withoutHeadAndScripts = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '');
  const visibleText = withoutHeadAndScripts.replace(/<[^>]+>/g, '').trim();
  const hasSvgOrCanvas = /<(?:svg|img|table|form|button|input|h[1-6]|p|ul|ol|main|article|header|footer)\b/i.test(withoutHeadAndScripts);
  if (!visibleText && !hasSvgOrCanvas) {
    return null;
  }

  try {
    const refs = artifactReferences(html, '.html');
    for (const ref of refs) {
      const v = ref.value.trim();
      if (v === '' || v.startsWith('#')) continue;
      if (/^data:image\/(?:png|jpeg);base64,[a-z\d+/=]+$/i.test(v)) continue;
      return null;
    }
  } catch {
    return null;
  }

  const testBundle = {
    pages: [{ path: 'pages/index.html', name: 'index' }],
    files: [{ path: 'pages/index.html', bytes: Buffer.from(html, 'utf8') }],
  };
  if (artifactPrivacyIssues(testBundle, projectNames).length > 0) {
    return null;
  }
  return html;
}

async function createWorkspaceArtifact(
  senderId: number,
  req: { title?: string; workspacePath: string; entryPath?: string },
): Promise<ArtifactCreated> {
  const rawWorkspace = req.workspacePath.trim();
  if (!rawWorkspace || rawWorkspace.includes('\0')) {
    return { code: 'invalidFiles', reason: 'Invalid workspace path.' };
  }
  const cwd = canonicalPath(rawWorkspace);
  const viewProject = senderProject(senderId);
  if (viewProject !== undefined && viewProject.root !== cwd) {
    return { code: 'unavailable', reason: 'Workspace does not match the active project tab.' };
  }
  const projectRecord = knownProject(cwd);
  if (viewProject?.root !== cwd && projectRecord === undefined && !hasWorkbenchProfile(cwd)) {
    return { code: 'unavailable', reason: 'Unknown project workspace.' };
  }
  if (!existsSync(cwd)) {
    return { code: 'unavailable', reason: 'Project workspace directory does not exist.' };
  }

  const asked = req.title?.trim() === '' ? undefined : req.title?.trim();
  let candidates: string[];
  if (req.entryPath !== undefined && req.entryPath.trim() !== '') {
    const safeEntry = resolveWorkspaceRegularFile(cwd, req.entryPath);
    if (!safeEntry || extname(safeEntry).toLowerCase() !== '.html') {
      return { code: 'invalidFiles', reason: 'Choose a valid HTML file inside this project workspace.' };
    }
    candidates = [safeEntry];
  } else {
    candidates = DEFAULT_WORKSPACE_HTML_ENTRIES
      .map((entry) => resolveWorkspaceRegularFile(cwd, entry))
      .filter((entry): entry is string => entry !== null);
  }

  if (candidates.length === 0) {
    return {
      code: 'invalidFiles',
      reason: 'No HTML entry file found (checked index.html, public/index.html, dist/index.html, build/index.html).',
    };
  }

  const reencode = (bytes: Buffer): Buffer | null => {
    const image = electronImageOps().decode(bytes);
    if (image === null) return null;
    const size = image.getSize();
    if (size.width * size.height > MAX_ARTIFACT_RASTER_PIXELS) return null;
    return image.toPNG();
  };

  let firstImportFailure: string | undefined;
  for (const htmlRel of candidates) {
    const imported = importArtifactFromProject(cwd, htmlRel, reencode);
    if (imported.ok) {
      const made = await artifactStore().create({
        ...imported.input,
        title: asked ?? imported.input.title,
      });
      if (!('code' in made)) broadcastToRenderers(IPC_EMIT.artifactChanged, { artifactId: made.id });
      return 'code' in made ? made : { ok: true as const, artifact: made };
    }
    firstImportFailure ??= imported.reason;
  }

  const projectNames = projectRecord && projectRecord.internal !== 'artifacts'
    ? [projectRecord.sourceRepoName]
    : [basename(cwd)];

  for (const htmlRel of candidates) {
    try {
      const absHtml = join(cwd, htmlRel);
      const st = lstatSync(absHtml);
      if (!st.isFile() || st.isSymbolicLink() || st.size === 0 || st.size > MAX_FALLBACK_HTML_BYTES) continue;
      const rawHtml = readFileSync(absHtml, 'utf8');
      const fallbackHtml = tryBuildInlineFallbackHtml(cwd, htmlRel, rawHtml, projectNames);
      if (fallbackHtml !== null) {
        const defaultTitle = basename(htmlRel, extname(htmlRel)) === 'index'
          ? basename(cwd)
          : basename(htmlRel, extname(htmlRel));
        const made = await artifactStore().create({
          title: asked ?? defaultTitle,
          html: fallbackHtml,
        });
        if (!('code' in made)) broadcastToRenderers(IPC_EMIT.artifactChanged, { artifactId: made.id });
        return 'code' in made ? made : { ok: true as const, artifact: made };
      }
    } catch {
      continue;
    }
  }

  return {
    code: 'invalidFiles',
    reason: firstImportFailure ?? 'Unable to import project HTML as a self-contained design asset.',
  };
}

  handle(
    IPC_INVOKE.artifactCreate,
    async (event, req: { title?: string; workspacePath?: string; entryPath?: string }): Promise<ArtifactCreated> => {
      if (typeof req.workspacePath === 'string' && req.workspacePath.trim() !== '') {
        return createWorkspaceArtifact(event.sender.id, {
          ...(req.title !== undefined ? { title: req.title } : {}),
          workspacePath: req.workspacePath,
          ...(req.entryPath !== undefined ? { entryPath: req.entryPath } : {}),
        });
      }
      const asked = req.title?.trim() === '' ? undefined : req.title;
      const made = await artifactStore().create({ title: asked, html: starterPage() });
      if (!('code' in made)) broadcastToRenderers(IPC_EMIT.artifactChanged, { artifactId: made.id });
      return 'code' in made ? made : { ok: true as const, artifact: made };
    },
  );

  handle(
    IPC_INVOKE.artifactRead,
    async (_event, req: { artifactId: ArtifactId }): Promise<ArtifactSummary | null> => {
      const read = await artifactStore().read(req.artifactId);
      if (read.outcome !== 'resolved') return null;
      const { manifest } = read;
      return {
        id: manifest.id,
        title: manifest.title,
        pagePath: manifest.pages[0]?.path ?? '',
        pages: manifest.pages,
        ...(manifest.dimensions === undefined ? {} : { dimensions: manifest.dimensions }),
        updatedAt: manifest.updatedAt,
        readOnly: read.readOnly,
        ...(read.blockedDocuments ? {blockedDocuments: read.blockedDocuments} : {}),
      };
    },
  );

  // The confirmation is the renderer's, the way `delete-page` asks: an in-app dialog is the one
  // a designer sees, and it keeps the sentence that names the work out of main (ONL-2568).
  handle(IPC_INVOKE.artifactDelete, createArtifactDeleteHandler({renderers, store: artifactStore(), changed: (artifactId) => {broadcastToRenderers(IPC_EMIT.artifactChanged, {artifactId}); recordArtifactAction('deleted', 1);}}));
}
