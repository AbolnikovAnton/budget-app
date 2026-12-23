export function classifySyncResponse(status: number): "sent" | "auth" | "retry" | "blocked";
export function runSync(expectedId?: string): Promise<"ok" | "auth" | "retry" | "busy">;
