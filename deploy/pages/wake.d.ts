export declare const GATEWAY_HEALTH: string;
export declare const WAKE_EVERY_SECONDS: number;
export declare function opensThePage(request: Request): boolean;
export declare function onRequest(context: { request: Request; next: () => Promise<Response>; waitUntil: (work: Promise<unknown>) => void }): Promise<Response>;
