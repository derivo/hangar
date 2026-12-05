import type { HangarUiApi } from '@hangar/sdk';
import type { EngineStatus } from '../main/engine';
import type { ProxyState } from '../main/index';
import type { FlowDetail, FlowSummary } from '../main/store';

export type FlowRow = FlowSummary & { session: string };
export type MarkerRow = { id: string; state: 'paused'; time: string; until: string };
export type Row = FlowRow | MarkerRow;
export const isMarker = (r: Row): r is MarkerRow => r.state === 'paused';

/** Typed wrapper around `window.hangar` for the proxy bay's channels (roadmap step 4). */
export function proxyApi(hangar: HangarUiApi) {
  return {
    state: () => hangar.invoke<ProxyState>('state'),
    // Oldest first, as the table shows them; `limit` is the store's own limit.
    flows: (limit: number) =>
      hangar.invoke<{ flows: Row[] }>('flows', { limit }).then((r) => r.flows.reverse()),
    get: (id: string) => hangar.invoke<FlowDetail>('flow.get', id),
    clear: (scope: { project?: string; session?: string }) => hangar.invoke<void>('clear', scope),
    pause: (on: boolean) => hangar.invoke<void>('pause', on),
    export: (ids: string[]) => hangar.invoke<unknown>('export', { ids }),
    passThrough: (args: { host: string; port: number; remove?: boolean }) =>
      hangar.invoke<void>('passThrough', args),
    renewCa: () => hangar.invoke<void>('renewCa'),
    onState: (l: (s: ProxyState) => void) => hangar.on('state', (p) => l(p as ProxyState)),
    onStatus: (l: (s: EngineStatus) => void) => hangar.on('status', (p) => l(p as EngineStatus)),
    onFlows: (l: (rows: FlowRow[]) => void) => hangar.on('flow', (p) => l(p as FlowRow[])),
  };
}

export type ProxyApi = ReturnType<typeof proxyApi>;
