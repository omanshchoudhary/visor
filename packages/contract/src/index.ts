export const EVENT_CONTRACT_VERSION = 1;

export type RequestEvent = {
    id: string; // generated in the sdk, so a retried batch cannot double count
    route: string; // from routeTemplate
    method: string; // GET, POST
    statusCode: number;
    durationUs: number; // microseconds, same unit the server stores
    startedAt: number; // epoch ms
};

export type IngestBatch = {
    version: typeof EVENT_CONTRACT_VERSION;
    sentAt: number; // epoch ms on the host clock, stamped per attempt so the server can measure skew
    events: RequestEvent[];
};
