/**
 * Per-request context (who is calling, from which IP) for the RPC functions.
 *
 * It is set by the RPC route from the verified session and the network headers, never from the request
 * body, so a client cannot claim to be someone else or send a made-up IP. Functions read it with
 * getContext(); outside a request (cron, tests) it is empty.
 */
import { AsyncLocalStorage } from "async_hooks";

export type RequestContext = { actor?: string; role?: string; ip?: string };

const store = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T { return store.run(ctx, fn); }
export function getContext(): RequestContext { return store.getStore() || {}; }
