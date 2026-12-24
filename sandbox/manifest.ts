import {
  PLUGIN_BLOCK_TYPE,
  PLUGIN_ID,
  PLUGIN_LIMITS,
  PLUGIN_VERSION,
  utf8Length,
} from './plugin-block';
import { z } from 'zod';
import { API_VERSION, PERMISSIONS } from '../sdk/protocol';

export const MAX_ICON_BYTES = 8 * 1024;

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

export const MAX_HOSTS = 20;

export const permissionsSchema = z
  .array(z.enum(PERMISSIONS))
  .max(PERMISSIONS.length)
  .refine((list) => new Set(list).size === list.length, 'duplicate permission');

export const hostSchema = z.string().refine(isAllowedHost, 'host not allowed');

const manifestShape = {
  id: z.string().max(PLUGIN_LIMITS.pluginIdLength).regex(PLUGIN_ID),
  name: z.string().min(1).max(60),
  version: z.string().max(PLUGIN_LIMITS.versionLength).regex(PLUGIN_VERSION),
  apiVersion: z.number().int().min(1),
  description: z.string().max(200).default(''),
  author: z.string().max(100).default(''),
  icon: z
    .string()
    .refine((s) => s.startsWith('<svg') && utf8Length(s) <= MAX_ICON_BYTES, 'icon')
    .optional(),
  permissions: permissionsSchema.default([]),
  network: z.array(hostSchema).max(MAX_HOSTS).default([]),
};

const hostsNeedPermission = (m: { network: string[]; permissions: string[] }) =>
  m.network.length === 0 || m.permissions.includes('network');
const NEEDS_NETWORK = { message: 'network hosts need the network permission' };

export const manifestSchema = z
  .strictObject({
    ...manifestShape,
    blocks: z.array(z.strictObject(blockShape)).min(1).max(20),
  })
  .refine(hostsNeedPermission, NEEDS_NETWORK);

/** The same rules for a signed directory entry, where unknown fields are ignored so a later format stays readable. */
export const directoryManifestSchema = z
  .object({ ...manifestShape, blocks: z.array(z.object(blockShape)).min(1).max(20) })
  .refine(hostsNeedPermission, NEEDS_NETWORK);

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
