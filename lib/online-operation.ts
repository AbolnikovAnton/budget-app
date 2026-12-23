import type { Operation } from "./offline.ts";
import { isId } from "./validation.mjs";

// Durable opaque operation markers: no family ID, path, title, amount, payload, or snapshot.
const DB_NAME="vmeste-online-operations", STORE="markers";
export type OnlineMarker={id:string;lastAttemptAt:number};
function openMarkers():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,1);
    request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);};
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(new Error("operationStorage"));
  });
}
async function transactMarker<T>(userId:string, action:(current:OnlineMarker|undefined,store:IDBObjectStore)=>T):Promise<T>{
  if(!isId(userId))throw new Error("operationStorage");
  const db=await openMarkers();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);
    let result:T;
    const request=store.get(userId);
    request.onsuccess=()=>{
      try{
        const value:unknown=request.result;
        if(value!==undefined && (!value||typeof value!=="object"||!("id" in value)||!isId(value.id)||!("lastAttemptAt" in value)||typeof value.lastAttemptAt!=="number"||!Number.isSafeInteger(value.lastAttemptAt)||value.lastAttemptAt<0))throw new Error("operationStorage");
        result=action(value as OnlineMarker|undefined,store);
      }catch(e){tx.abort();reject(e);}
    };
    tx.oncomplete=()=>{db.close();resolve(result);};
    tx.onabort=()=>{db.close();reject(tx.error||new Error("operationStorage"));};
    tx.onerror=()=>reject(tx.error);
  });
}
export const readOnlineMarker=(userId:string)=>transactMarker(userId,current=>current);
// A transaction serializes concurrent tabs. A different pending ID cannot be overwritten.
export function rememberOnlineMarker(userId:string,id:string,now=Date.now(),requireExisting=false){
  if(!isId(id))throw new Error("operationStorage");
  return transactMarker(userId,(current,store)=>{
    if(current&&current.id!==id || !current&&requireExisting) return current;
    const next={id,lastAttemptAt:now};
    store.put(next,userId);return next;
  });
}
export function clearOnlineMarker(userId:string,id:string,lastAttemptAt?:number){
  return transactMarker(userId,(current,store)=>{
    if(current?.id===id&&(lastAttemptAt===undefined||current.lastAttemptAt===lastAttemptAt)){
      store.delete(userId);return true;
    }
    return !current;
  });
}
// Allow an explicit abandonment only after a settling window longer than server maxDuration.
export const canReviewUnconfirmed=(marker:OnlineMarker,now=Date.now())=>now-marker.lastAttemptAt>=90_000;
export type OnlineAttempt = { operation: Operation; attempts: number };
export function sameOperation(left: Operation, right: Operation) {
  // operationFor produces canonical fields; compare recursively so object key order cannot change retry identity.
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,val])=>[k,canonical(val)])) : v;
  return left.userId===right.userId && left.path===right.path && left.method===right.method && JSON.stringify(canonical(left.body))===JSON.stringify(canonical(right.body));
}
export function chooseOnlineAttempt(marker: string | undefined, current: OnlineAttempt | undefined, candidate: Operation): OnlineAttempt | undefined {
  if (!marker) return { operation: candidate, attempts: 0 };
  return current && current.operation.id===marker && sameOperation(current.operation,candidate) ? current : undefined;
}
export function definitiveRejection(status: number) {
  return [400,401,403,404,405,409,413,415,422].includes(status);
}
