import test from "node:test";
import assert from "node:assert/strict";
import {timeoutSignal, secureUuid} from "../lib/web-compat.mjs";

test("native timeout and UUID are available on supported engines", () => {
 assert.equal(timeoutSignal(100).aborted,false);
 assert.match(secureUuid(),/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
});
test("timeout fallback aborts on older engines", async () => {
 const native=AbortSignal.timeout;
 try {
  Object.defineProperty(AbortSignal,"timeout",{value:undefined,configurable:true,writable:true});
  const signal=timeoutSignal(5);
  await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
  assert(signal.aborted);
 } finally { Object.defineProperty(AbortSignal,"timeout",{value:native,configurable:true,writable:true}); }
});
