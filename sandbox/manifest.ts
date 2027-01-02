import {
  PLUGIN_BLOCK_TYPE,
  PLUGIN_ID,
  PLUGIN_LIMITS,
  PLUGIN_VERSION,
  utf8Length,
} from './plugin-block';
import { z } from 'zod';
import { API_VERSION, PERMISSIONS, REQUEST_HEADERS } from '../sdk/protocol';

export const MAX_ICON_BYTES = 8 * 1024;

export const MAX_BUNDLE_BYTES = 1024 * 1024;

/** The one place that says how large a bundle may be: version 2 plugins may carry a large library. */
export const maxBundleBytes = (apiVersion: number): number =>
  apiVersion >= 2 ? 6 * MAX_BUNDLE_BYTES : MAX_BUNDLE_BYTES;

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A host a plugin may declare: an exact public DNS name. No wildcard, userinfo, port, IP literal, single label or
 * local-only suffix. The last label starts with a letter, which also rules out every IPv4 spelling.
 */
export function isAllowedHost(host: string): boolean {
  if (host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
  const last = labels[labels.length - 1] ?? '';
  return /^[a-z]/.test(last) && !['local', 'internal', 'localhost'].includes(last);
}

const blockShape = {
  type: z.string().max(PLUGIN_LIMITS.blockTypeLength).regex(PLUGIN_BLOCK_TYPE),
  name: z.string().min(1).max(60),
  keywords: z.array(z.string().max(40)).max(20).default([]),
  defaultHeight: z.number().min(PLUGIN_LIMITS.minHeight).max(PLUGIN_LIMITS.maxHeight),
};

export const CANVAS_SIZE = { min: 40, max: 2000 };

const canvasMin = z.number().int().min(CANVAS_SIZE.min).default(CANVAS_SIZE.min);
const canvasSize = z.number().int().min(CANVAS_SIZE.min).max(CANVAS_SIZE.max);

const canvasShape = {
  type: blockShape.type,
  name: blockShape.name,
  keywords: blockShape.keywords,
  defaultWidth: canvasSize,
  defaultHeight: canvasSize,
  minWidth: canvasMin,
  minHeight: canvasMin,
  /** Resizing keeps the shape. */
  lockRatio: z.boolean().default(false),
};

const minFits = (c: {
  minWidth: number;
  minHeight: number;
  defaultWidth: number;
  defaultHeight: number;
}) => c.minWidth <= c.defaultWidth && c.minHeight <= c.defaultHeight;
const MIN_OVER_DEFAULT = { message: 'the minimum size is over the default size' };

export const MAX_HOSTS = 20;

export const permissionsSchema = z
  .array(z.enum(PERMISSIONS))
  .max(PERMISSIONS.length)
  .refine((list) => new Set(list).size === list.length, 'duplicate permission');

export const hostSchema = z.string().refine(isAllowedHost, 'host not allowed');

const iconSchema = z
  .string()
  .refine((s) => s.startsWith('<svg') && utf8Length(s) <= MAX_ICON_BYTES, 'icon');

/** Endings of programs, scripts, documents with macros and web pages: a plugin can't have a saved file open as one of these. */
const BLOCKED_EXTENSIONS = new Set(
  (
    'aab action air apk app appimage applescript appx bash bat bin cab chm cjs class cmd com command cpl ' +
    'crx csh deb desktop dll dmg docm dotm dylib exe fish flatpak gadget hta htm html img inetloc inf ' +
    'ipa iso jar jnlp js jse jsx kext ksh lnk mht mhtml mjs mobileconfig msc msi msix msp mst osx out ' +
    'php pif pkg pl pptm prefpane ps1 psm1 py pyw rb reg rpm run scf scpt scr sh shtml slk snap so svg ' +
    'svgz swf terminal tool ts url vb vbe vbs vsix webarchive webloc workflow ws wsf wsh xht xhtml xlam ' +
    'xll xlsm xltm xml xpi xsl zsh'
  ).split(' '),
);

const documentShape = {
  type: z.string().max(PLUGIN_LIMITS.blockTypeLength).regex(PLUGIN_BLOCK_TYPE),
  name: z.string().min(1).max(60),
  keywords: z.array(z.string().max(40)).max(20).default([]),
  extension: z
    .string()
    .regex(/^[a-z0-9]{1,20}$/)
    .refine((s) => !BLOCKED_EXTENSIONS.has(s), 'extension not allowed')
    .optional(),
};

const pageShape = {
  id: z.string().max(PLUGIN_LIMITS.blockTypeLength).regex(PLUGIN_BLOCK_TYPE),
  name: z.string().min(1).max(60),
  icon: iconSchema.optional(),
  /** The type of its shared document, one of `documents`. */
  document: z.string().max(PLUGIN_LIMITS.blockTypeLength).optional(),
};

export const MAX_SECRETS = 5;

/**
 * Headers a key can't be sent in: the ones a plugin sets itself (it could read or replace the key), the ones that
 * change what a request does, and the forbidden request headers of the Fetch standard, which a browser drops without
 * a word. `Proxy-` and `Sec-` are refused as prefixes.
 */
const REFUSED_SECRET_HEADERS = new Set<string>([
  ...REQUEST_HEADERS,
  'user-agent',
  'x-http-method',
  'x-http-method-override',
  'x-method-override',
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'access-control-request-private-network',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);

const isSecretHeader = (header: string): boolean => {
  const lower = header.toLowerCase();
  return !REFUSED_SECRET_HEADERS.has(lower) && !/^(proxy|sec)-/.test(lower);
};

function isHelpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** A key the person gives the app and the plugin never reads: which header of which host it goes into. */
const secretShape = {
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  name: z.string().min(1).max(40),
  host: hostSchema,
  header: z
    .string()
    .regex(/^[A-Za-z0-9-]{1,64}$/)
    .refine(isSecretHeader, 'header not allowed for a secret'),
  format: z
    .string()
    .max(200)
    .regex(/^[\x20-\x7e]+$/)
    .refine((s) => s.split('{secret}').length === 2, 'format needs {secret} exactly once'),
  help: z.string().max(500).refine(isHelpUrl, 'help must be an https address').optional(),
};

const manifestShape = {
  id: z.string().max(PLUGIN_LIMITS.pluginIdLength).regex(PLUGIN_ID),
  name: z.string().min(1).max(60),
  version: z.string().max(PLUGIN_LIMITS.versionLength).regex(PLUGIN_VERSION),
  apiVersion: z.number().int().min(1),
  description: z.string().max(200).default(''),
  author: z.string().max(100).default(''),
  icon: iconSchema.optional(),
  permissions: permissionsSchema.default([]),
  network: z.array(hostSchema).max(MAX_HOSTS).default([]),
  /** Its documents and pages run down behind the app's pinned tabs, and it keeps its own controls clear of them. */
  fullHeight: z.boolean().optional(),
};

const hostsNeedPermission = (m: { network: string[]; permissions: string[] }) =>
  m.network.length === 0 || m.permissions.includes('network');
const NEEDS_NETWORK = { message: 'network hosts need the network permission' };

const VERSION_4 = ['network:write', 'secrets', 'settings:personal', 'settings:workspace'];

/** The rules of versions 2 to 4: what a manifest offers, and the permission each part needs. */
function checkParts(
  m: {
    apiVersion: number;
    permissions: string[];
    fullHeight?: boolean | undefined;
    blocks?: unknown[] | undefined;
    documents?: { type: string }[] | undefined;
    pages?: { id: string; document?: string | undefined }[] | undefined;
    canvas?: { type: string }[] | undefined;
    network: string[];
    secrets?: { id: string; host: string }[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const refuse = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (!m.blocks && !m.documents && !m.pages && !m.canvas) {
    refuse('needs blocks, documents, pages or canvas');
  }
  if (m.canvas && m.apiVersion < 3) refuse('canvas needs apiVersion 3');
  const components = m.canvas?.map((c) => c.type) ?? [];
  if (new Set(components).size !== components.length) refuse('duplicate canvas type');
  if ((m.documents || m.pages) && m.apiVersion < 2) refuse('documents and pages need apiVersion 2');
  if (m.fullHeight && !m.documents && !m.pages) refuse('fullHeight needs documents or pages');
  const types = m.documents?.map((d) => d.type) ?? [];
  const ids = m.pages?.map((p) => p.id) ?? [];
  if (new Set(types).size !== types.length) refuse('duplicate document type');
  if (new Set(ids).size !== ids.length) refuse('duplicate page id');
  if (m.pages?.some((p) => p.document !== undefined && !types.includes(p.document))) {
    refuse('a page names a document the plugin does not have');
  }
  if (m.documents && !m.permissions.includes('documents')) refuse('documents need the permission');
  if (m.pages && !m.permissions.includes('pages')) refuse('pages need the permission');
  if (m.apiVersion < 4 && (m.secrets || m.permissions.some((p) => VERSION_4.includes(p)))) {
    refuse('secrets, settings and writing need apiVersion 4');
  }
  if (m.secrets && !m.permissions.includes('secrets')) refuse('secrets need the permission');
  if (!m.secrets && m.permissions.includes('secrets'))
    refuse('the secrets permission needs secrets');
  const secretIds = m.secrets?.map((s) => s.id) ?? [];
  if (new Set(secretIds).size !== secretIds.length) refuse('duplicate secret id');
  if (m.secrets?.some((s) => !m.network.includes(s.host))) {
    refuse('a secret names a host that is not in network');
  }
  if (m.permissions.includes('network:write') && m.network.length === 0) {
    refuse('network:write needs a network host');
  }
}

export const manifestSchema = z
  .strictObject({
    ...manifestShape,
    blocks: z.array(z.strictObject(blockShape)).min(1).max(20).optional(),
    documents: z.array(z.strictObject(documentShape)).min(1).max(5).optional(),
    pages: z.array(z.strictObject(pageShape)).min(1).max(3).optional(),
    canvas: z
      .array(z.strictObject(canvasShape).refine(minFits, MIN_OVER_DEFAULT))
      .min(1)
      .max(20)
      .optional(),
    secrets: z.array(z.strictObject(secretShape)).min(1).max(MAX_SECRETS).optional(),
  })
  .refine(hostsNeedPermission, NEEDS_NETWORK)
  .superRefine(checkParts);

/** The same rules for a signed directory entry, where unknown fields are ignored so a later format stays readable. */
export const directoryManifestSchema = z
  .object({
    ...manifestShape,
    blocks: z.array(z.object(blockShape)).min(1).max(20).optional(),
    documents: z.array(z.object(documentShape)).min(1).max(5).optional(),
    pages: z.array(z.object(pageShape)).min(1).max(3).optional(),
    canvas: z
      .array(z.object(canvasShape).refine(minFits, MIN_OVER_DEFAULT))
      .min(1)
      .max(20)
      .optional(),
    secrets: z.array(z.object(secretShape)).min(1).max(MAX_SECRETS).optional(),
  })
  .refine(hostsNeedPermission, NEEDS_NETWORK)
  .superRefine(checkParts);

export type PluginManifest = z.infer<typeof manifestSchema>;

/** The plugins that ship inside the app. A directory entry can never take one of these ids. */
export const BUILTIN_PLUGIN_IDS = ['vellwyn.chart', 'vellwyn.countdown'] as const;

export const isBuiltinId = (id: string): boolean =>
  (BUILTIN_PLUGIN_IDS as readonly string[]).includes(id);

/** `vellwyn.*` ids are first-party only. */
export const isReservedId = (id: string): boolean => id.startsWith('vellwyn.');

/** A plugin built for a newer API shows "Update Vellwyn to use this plugin" instead of running. */
export const supportsApi = (manifest: Pick<PluginManifest, 'apiVersion'>): boolean =>
  manifest.apiVersion <= API_VERSION;
