import type { RelayCalls } from './relay';

/** The part of Workers KV the sign-in library uses, kept in the relay's own object (see Relay). */
export function storeIn(relay: RelayCalls): KVNamespace {
  return {
    async get(key: string, options?: { type?: string } | string) { const value = await relay.kvGet(key); return value !== null && (typeof options === 'string' ? options : options?.type) === 'json' ? JSON.parse(value) as unknown : value; },
    put: (key: string, value: string, options: KVNamespacePutOptions = {}) => relay.kvPut(key, value, options.metadata ? JSON.stringify(options.metadata) : null, options.expiration ?? (options.expirationTtl ? Math.floor(Date.now() / 1000) + options.expirationTtl : null)),
    delete: (key: string) => relay.kvDelete(key),
    async list(options: KVNamespaceListOptions = {}) { const page = await relay.kvList(options.prefix ?? '', Math.min(options.limit ?? 1000, 1000), options.cursor ?? ''); return { keys: page.keys, list_complete: !page.cursor, ...(page.cursor ? { cursor: page.cursor } : {}), cacheStatus: null }; },
  } as unknown as KVNamespace;
}
