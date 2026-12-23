import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedJson, RequestValidationError, verifyExpectedUser, verifyMutationHeaders } from "../lib/request-security.ts";
import { canAdd, canChangeMember, canEdit, canManage, canManagePlans, type Role } from "../lib/domain.ts";

const origin = "https://example.test";
const invalidStatus = (status: number) => (error: unknown) =>
  error instanceof RequestValidationError && error.status === status;

test("all writes and receipt reads require an account-bound header; discovery GET does not", () => {
  const missing = new Headers();
  assert.equal(verifyExpectedUser(missing, "account-A", false), null);
  assert.throws(() => verifyExpectedUser(missing, "account-A", true), invalidStatus(400));
  assert.throws(() => verifyExpectedUser(new Headers({ "X-Budget-User": "account-B" }), "account-A", true), invalidStatus(401));
  assert.equal(verifyExpectedUser(new Headers({ "X-Budget-User": "account-A" }), "account-A", true), "account-A");
  assert.throws(() => verifyExpectedUser(new Headers({ "X-Budget-User": "" }), "account-A", false), invalidStatus(401));
});

test("mutations accept only same-origin JSON, not misleading content types or cross-site contexts", () => {
  assert.doesNotThrow(() => verifyMutationHeaders(new Headers({ Origin: origin, "Content-Type": "application/json; charset=utf-8" }), origin));
  assert.throws(() => verifyMutationHeaders(new Headers({ Origin: "https://foreign.test", "Content-Type": "application/json" }), origin), invalidStatus(403));
  assert.throws(() => verifyMutationHeaders(new Headers({ "Content-Type": "application/json" }), origin), invalidStatus(403));
  assert.throws(() => verifyMutationHeaders(new Headers({ Origin: origin, "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" }), origin), invalidStatus(403));
  assert.throws(() => verifyMutationHeaders(new Headers({ Origin: origin, "Content-Type": "application/jsonp" }), origin), invalidStatus(415));
});

function streamed(chunks: Uint8Array[], onCancel: () => void = () => {}) {
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel: onCancel
  });
  return new Request(origin, { method: "POST", body: stream, duplex: "half" } as RequestInit);
}

test("streamed JSON is accepted at the exact byte limit, including UTF-8 characters split across chunks", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ name: "ёж" }));
  assert.deepEqual(await readBoundedJson(streamed([bytes.subarray(0, 10), bytes.subarray(10)]), bytes.length), { name: "ёж" });
});

test("oversized streamed bodies without Content-Length are refused and canceled", async () => {
  let canceled = false;
  const request = streamed([new Uint8Array(9), new Uint8Array(9), new Uint8Array(9)], () => { canceled = true; });
  assert.equal(request.headers.get("Content-Length"), null);
  await assert.rejects(readBoundedJson(request, 16), invalidStatus(413));
  assert.equal(canceled, true);
});

test("byte limit is not a character limit; oversized declared lengths and malformed input are refused", async () => {
  const value = JSON.stringify({ name: "שלום" });
  await assert.rejects(readBoundedJson(new Request(origin, { method: "POST", body: value }), value.length), invalidStatus(413));
  await assert.rejects(readBoundedJson(new Request(origin, { method: "POST", body: "{}", headers: { "Content-Length": "999999" } }), 16), invalidStatus(413));
  await assert.rejects(readBoundedJson(new Request(origin, { method: "POST", body: "{invalid" }), 16), invalidStatus(400));
  await assert.rejects(readBoundedJson(streamed([new Uint8Array([0xff])]), 16), invalidStatus(400));
});

test("unrecognized stored roles cannot grant read/write powers or manage other roles", () => {
  const invalid = "unknown" as Role; // Model malformed database values bypassing compile-time types.
  assert.equal(canAdd(invalid), false);
  assert.equal(canManage(invalid), false);
  assert.equal(canManagePlans(invalid), false);
  assert.equal(canEdit(invalid, "self", "self"), false);
  assert.equal(canChangeMember(invalid, "viewer", "contributor"), false);
  assert.equal(canChangeMember("owner", invalid, "contributor"), false);
  assert.equal(canChangeMember("owner", "contributor", invalid), false);
});

test("all financial writes must carry an operation ID, including stale installed clients", async () => {
  const {requiresOperationId}=await import("../lib/request-security.ts");
  for (const resource of ["expenses","plans","budget","settings"]) {
    assert.equal(requiresOperationId("POST",["families","example",resource]),true);
    assert.equal(requiresOperationId("GET",["families","example",resource]),false);
  }
  assert.equal(requiresOperationId("PATCH",["profile"]),false);
  assert.equal(requiresOperationId("POST",["families"]),false);
});
