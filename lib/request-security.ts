// Fresh-session binding and bounded JSON parsing; no request-controlled values are logged.
export class RequestValidationError extends Error {
  readonly status: number;
  readonly code: "invalidInput" | "forbidden" | "signInRequired";
  constructor(status: number, code: "invalidInput" | "forbidden" | "signInRequired") {
    super(code);
    this.name = "RequestValidationError";
    this.status = status;
    this.code = code;
  }
}

export function verifyMutationHeaders(headers: Headers, expectedOrigin: string) {
  if (headers.get("origin") !== expectedOrigin || headers.get("sec-fetch-site") === "cross-site") {
    throw new RequestValidationError(403, "forbidden");
  }
  const mediaType = headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") throw new RequestValidationError(415, "invalidInput");
}

export function verifyExpectedUser(headers: Headers, sessionUserId: string, required: boolean) {
  const expectedUser = headers.get("x-budget-user");
  if (required && !expectedUser) throw new RequestValidationError(400, "invalidInput");
  if (expectedUser !== null && expectedUser !== sessionUserId) throw new RequestValidationError(401, "signInRequired");
  return expectedUser;
}

export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw new RequestValidationError(400, "invalidInput");
    if (Number(length) > maxBytes) throw new RequestValidationError(413, "invalidInput");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestValidationError(400, "invalidInput");
  const buffer = new Uint8Array(maxBytes);
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > maxBytes - total) {
        // Do not buffer or wait for the remainder of an oversized request.
        void reader.cancel().catch(() => {});
        throw new RequestValidationError(413, "invalidInput");
      }
      buffer.set(value, total);
      total += value.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total))) as unknown;
  } catch (error) {
    if (error instanceof RequestValidationError) throw error;
    throw new RequestValidationError(400, "invalidInput");
  } finally {
    reader.releaseLock();
  }
}

export function requiresOperationId(method: string, path: string[]) {
  return method !== "GET" && path[0] === "families" && ["expenses","plans","budget","settings"].includes(path[2]);
}
