// Validation shared by the browser and the service worker. No network or storage side effects.
export const isId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const obj = value => value !== null && typeof value === "object" && !Array.isArray(value);
const str = (value, max = 1000) => typeof value === "string" && value.length <= max;
const nonempty = (value, max) => str(value, max) && value.trim().length > 0;
const int = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const money = value => int(value, 0, 10_000_000_000);
const date = value => typeof value === "string" && /^20\d{2}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value + "T00:00:00.000Z")) && new Date(value + "T00:00:00.000Z").toISOString().slice(0,10) === value;
const instant = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const month = value => typeof value === "string" && /^(1999-12|20\d{2}-(0[1-9]|1[0-2]))$/.test(value);
const categories = ["food","home","transport","bills","health","leisure","shopping","other"];
const roles = ["owner","admin","contributor","viewer"];
const avatar = value => value === undefined || value === null || isId(value);
const unique = (array, key) => new Set(array.map(item => item[key])).size === array.length;
const arrayOf = (value, check) => Array.isArray(value) && value.every(check);
export function isPerson(value) {
  return obj(value) && isId(value.id) && nonempty(value.name, 300) && nonempty(value.email, 254) && avatar(value.avatarVersion);
}
const member = value => obj(value) && isId(value.userId) && nonempty(value.name,300) && nonempty(value.email,254) && roles.includes(value.role) && avatar(value.avatarVersion);
export function isFamily(value) {
  return obj(value) && isId(value._id) && nonempty(value.name,60) && ["ILS","RUB","USD","EUR"].includes(value.currency) && isId(value.ownerId) &&
    arrayOf(value.members, member) && unique(value.members,"userId") &&
    value.members.filter(m => m.role === "owner").length === 1 && value.members.some(m => m.userId === value.ownerId && m.role === "owner") &&
    instant(value.createdAt) && (value.accessRevision === undefined || int(value.accessRevision)) && (value.settingsRevision === undefined || int(value.settingsRevision)) &&
    (value.budgetStartDay === undefined || int(value.budgetStartDay,1,31));
}
const expenseInput = v => obj(v) && nonempty(v.title,100) && money(v.amountMinor) && v.amountMinor > 0 && date(v.date) && categories.includes(v.category) && isId(v.payerId) && str(v.note,500) && str(v.account,50);
const planInput = v => obj(v) && nonempty(v.title,100) && money(v.totalMinor) && int(v.paymentCount,1,600) && v.totalMinor >= v.paymentCount && date(v.firstDate) && categories.includes(v.category) && isId(v.payerId) && str(v.note,500) && str(v.account,50) &&
  Number(v.firstDate.slice(0,4)) + Math.floor((Number(v.firstDate.slice(5,7))-1 + v.paymentCount-1)/12) <= 2099;
const budgetInput = v => obj(v) && month(v.month) && money(v.totalMinor) && obj(v.categoryLimits) && Object.entries(v.categoryLimits).every(([k,a])=>categories.includes(k)&&money(a)) && Object.values(v.categoryLimits).reduce((a,b)=>a+b,0)<=v.totalMinor;
const datedRow = v => isId(v._id) && isId(v.familyId) && isId(v.authorId) && int(v.revision,1) && instant(v.createdAt) && instant(v.updatedAt);
const expense = v => expenseInput(v) && datedRow(v) && v.deletedAt === null;
const plan = v => planInput(v) && datedRow(v) && (v.cancelledFrom === null || date(v.cancelledFrom));
const budget = v => budgetInput(v) && isId(v._id) && isId(v.familyId) && int(v.revision,1);
const activity = v => obj(v) && isId(v._id) && isId(v.familyId) && isId(v.actorId) && nonempty(v.actorName,300) && nonempty(v.action,100) && str(v.title,500) && (v.amountMinor === undefined || money(v.amountMinor)) && instant(v.at);
const invitation = v => obj(v) && isId(v._id) && nonempty(v.email,254) && ["admin","contributor","viewer"].includes(v.role) && instant(v.expiresAt);
const cursor = value => value === null || (typeof value === "string" && value.split("~").length === 3 && date(value.split("~")[0]) && instant(value.split("~")[1]) && isId(value.split("~")[2]));
export const isExpensePage = (value, familyId) => obj(value) && int(value.dataRevision) && cursor(value.nextCursor) && arrayOf(value.expenses, e => expense(e) && e.familyId === familyId) && unique(value.expenses,"_id");
export function isSnapshot(value, familyId, userId) {
  return obj(value) && isFamily(value.family) && value.family._id === familyId && value.family.members.some(m => m.userId === userId) &&
    isExpensePage(value,familyId) && arrayOf(value.budgets,b => budget(b)&&b.familyId===familyId) && unique(value.budgets,"month") &&
    arrayOf(value.plans,p=>plan(p)&&p.familyId===familyId) && unique(value.plans,"_id") && arrayOf(value.activity,a => activity(a)&&a.familyId===familyId) && unique(value.activity,"_id") &&
    arrayOf(value.invitations,invitation) && unique(value.invitations,"_id");
}
export function isFamiliesResponse(value, expectedUser) {
  return obj(value) && isPerson(value.user) && (expectedUser === undefined || value.user.id === expectedUser) &&
    arrayOf(value.families, f=>isFamily(f)&&f.members.some(m=>m.userId===value.user.id)) && unique(value.families,"_id");
}
export function isAcknowledgement(value, operationId) {
  return isId(operationId) && obj(value) && value.acknowledgedOperation === operationId && !("error" in value);
}
export function isReceiptStatus(value, operationId) {
  return isId(operationId) && obj(value) && !("error" in value) && (value.acknowledgedOperation === null || value.acknowledgedOperation === operationId);
}
export function isApiResponse(path, method, value, userId, operationId) {
  if (!obj(value) || "error" in value) return false;
  if (operationId) return isAcknowledgement(value,operationId);
  if (path === "families") return method === "GET" ? isFamiliesResponse(value,userId) : isFamily(value.family) && value.family.ownerId===userId;
  if (path === "profile") return method === "PATCH" && isPerson(value.user) && value.user.id===userId;
  if (path === "join") return method === "POST" && isId(value.familyId);
  const [root,familyId,resource,target] = path.split("?")[0].split("/");
  if (root === "operations" && method === "GET") return isReceiptStatus(value,familyId);
  if (root !== "families" || !isId(familyId)) return false;
  if (method === "GET" && resource === "snapshot") return isSnapshot(value,familyId,userId);
  if (method === "GET" && resource === "expenses") return isExpensePage(value,familyId);
  if (method === "POST" && resource === "invitations" && !target) return typeof value.token==="string" && /^[a-f0-9]{64}$/.test(value.token) && invitation(value.invitation);
  if (method !== "GET" && (resource === "invitations" || resource === "members")) return value.ok===true;
  return false;
}
const exact = (value, keys) => obj(value) && Object.keys(value).every(key => keys.includes(key));
const expenseKeys = ["title","amountMinor","date","category","payerId","note","account"];
const planKeys = ["title","totalMinor","paymentCount","firstDate","category","payerId","note","account"];
export function isQueuedOperation(value, userId) {
  if (!obj(value) || !isId(value.id) || value.userId !== userId || !isId(value.familyId) || !str(value.path,200) || !instant(value.createdAt) || !str(value.label,500) || !["pending","sent","blocked"].includes(value.status) || (value.error !== undefined && !str(value.error,100))) return false;
  const [root,familyId,resource,target,...more] = value.path.split("/");
  if (root!=="families" || familyId!==value.familyId || more.length || (target!==undefined&&!isId(target))) return false;
  const b=value.body, method=value.method;
  if(resource==="expenses") {
    if(method==="POST"&&!target) return expenseInput(b)&&exact(b,expenseKeys);
    if(method==="POST"&&target) return planInput(b)&&b.paymentCount>=2&&int(b.revision,1)&&exact(b,[...planKeys,"revision"]);
    if(method==="PATCH"&&target) return expenseInput(b)&&int(b.revision,1)&&exact(b,[...expenseKeys,"revision"]);
    if(method==="DELETE"&&target) return exact(b,["revision"])&&int(b.revision,1);
  }
  if(resource==="plans") {
    if(method==="POST"&&!target) return planInput(b)&&exact(b,planKeys);
    if(method==="PATCH"&&target) return planInput(b)&&int(b.revision,1)&&exact(b,[...planKeys,"revision"]);
    if(method==="DELETE"&&target) return exact(b,["revision","cancelledFrom"])&&int(b.revision,1)&&date(b.cancelledFrom);
  }
  if(resource==="budget"&&method==="PUT"&&!target) return budgetInput(b)&&int(b.revision)&&exact(b,["month","totalMinor","categoryLimits","revision"]);
  if(resource==="settings"&&method==="PUT"&&!target) return exact(b,["budgetStartDay","revision"])&&int(b.budgetStartDay,1,31)&&int(b.revision);
  return false;
}
export function isAccount(value, userId) {
  return obj(value) && isPerson(value.user) && value.user.id===userId && isFamiliesResponse({user:value.user,families:value.families},userId) &&
    int(value.verifiedAt) && obj(value.snapshots) && Object.entries(value.snapshots).every(([id,s]) => value.families.some(f=>f._id===id) && isSnapshot(s,id,userId) && s.nextCursor===null) &&
    arrayOf(value.queue,op=>isQueuedOperation(op,userId)) && unique(value.queue,"id");
}
