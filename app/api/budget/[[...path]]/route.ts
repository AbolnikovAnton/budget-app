import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { budgetService, HttpError, safeError } from "@/lib/service";
import { readBoundedJson, RequestValidationError, verifyExpectedUser, verifyMutationHeaders, requiresOperationId } from "@/lib/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
type Context = { params: Promise<{ path?: string[] }> };

async function handle(request: NextRequest, context: Context) {
  try {
    if (request.method !== "GET") {
      const expected = process.env.AUTH_URL ? new URL(process.env.AUTH_URL).origin : request.nextUrl.origin;
      verifyMutationHeaders(request.headers, expected);
    }
    const session = await auth();
    if (!session?.user.id || !session.user.email) throw new HttpError(401, "signInRequired");
    const { path = [] } = await context.params;
    const maxBody = request.method === "PATCH" && path.length === 1 && path[0] === "profile" ? 20_000 : 16_384;
    const operationId = request.headers.get("x-budget-operation");
    // Bind writes (and receipt lookup) to the account displayed by the client, not a
    // possibly different session cookie after another tab has signed in.
    const expectedUser = verifyExpectedUser(request.headers, session.user.id, request.method !== "GET" || path[0] === "operations" || operationId !== null);
    if (requiresOperationId(request.method,path) && !operationId) throw new HttpError(409,"refreshRequired");
    const body = request.method !== "GET" ? await readBoundedJson(request, maxBody) : undefined;
    const sync = operationId !== null && expectedUser ? { id: operationId, userId: expectedUser } : undefined;
    const data = await budgetService({ id: session.user.id, name: session.user.name || session.user.email, email: session.user.email }, request.method, path, request.nextUrl, body, sync);
    // A sync acknowledgement is emitted only after the service's transaction has committed
    // (or an already committed receipt with the identical signature was found).
    return NextResponse.json(sync ? { ...data, acknowledgedOperation: sync.id } : data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const safe = error instanceof RequestValidationError ? error : safeError(error);
    return NextResponse.json({ error: safe.code }, { status: safe.status, headers: { "Cache-Control": "private, no-store", ...(safe.status === 429 ? { "Retry-After": "60" } : {}) } });
  }
}
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
