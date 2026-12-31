import { secureUuid } from "./web-compat.mjs";
import { canAdd, canEdit, canManage, canManagePlans, budgetSchema, cancelPlanSchema, convertExpenseSchema, expenseSchema, planSchema, revisionSchema, settingsSchema, updateExpenseSchema, updatePlanSchema, type Expense, type Family, type InstallmentPlan, type MonthBudget, type Person, type RawSnapshot } from "./domain.ts";

export type Operation = { id: string; userId: string; familyId: string; path: string; method: "POST" | "PATCH" | "PUT" | "DELETE"; body: Record<string, unknown>; createdAt: string; label: string; status: "pending" | "sent" | "blocked"; error?: string };
export type Account = { user: Person; families: Family[]; snapshots: Record<string, RawSnapshot>; queue: Operation[]; verifiedAt: number };
export const MAX_OFFLINE_AGE = 7 * 24 * 60 * 60 * 1000;
export function canRestore(account: Account | undefined, now = Date.now()) {
  return Boolean(account && account.verifiedAt <= now && now - account.verifiedAt < MAX_OFFLINE_AGE);
}
export function operationFor(userId: string, path: string, method: string, body: unknown, label: string, id = secureUuid(), createdAt = new Date().toISOString()): Operation | null {
  const parts = path.split("/");
  const [root, familyId, resource, target] = parts;
  if (root !== "families" || !familyId || parts.length > 4) return null;
  let input: Record<string, unknown>;
  if (resource === "expenses") {
    if (method === "POST" && !target) input = expenseSchema.parse(body);
    else if (method === "POST" && target) input = convertExpenseSchema.parse(body);
    else if (method === "PATCH" && target) input = updateExpenseSchema.parse(body);
    else if (method === "DELETE" && target) input = revisionSchema.parse(body);
    else return null;
  } else if (resource === "plans") {
    if (method === "POST" && !target) input = planSchema.parse(body);
    else if (method === "PATCH" && target) input = updatePlanSchema.parse(body);
    else if (method === "DELETE" && target) input = cancelPlanSchema.parse(body);
    else return null;
  } else if (resource === "budget" && method === "PUT" && !target) input = budgetSchema.parse(body);
  else if (resource === "settings" && method === "PUT" && !target) input = settingsSchema.parse(body);
  else return null;
  return { id, userId, familyId, path, method: method as Operation["method"], body: input, createdAt, label, status: "pending" };
}
// Check the same matrix as the server. Existing author IDs are taken from projected records, never from the queued payload.
function canProjectOperation(family: Family, expenses: Expense[], op: Operation, userId: string) {
  const role = family.members.find(member => member.userId === userId)?.role;
  if (!role || op.userId !== userId || op.familyId !== family._id) return false;
  const [, , resource, target] = op.path.split("/");
  if (resource === "plans") return canManagePlans(role);
  if (resource === "budget" || resource === "settings") return canManage(role);
  if (resource !== "expenses") return false;
  if (op.method === "POST" && !target) return canAdd(role);
  const previous = expenses.find(item => item._id === target);
  if (op.method === "POST" && target) return Boolean(previous && previous.revision === op.body.revision && canManagePlans(role));
  return Boolean(previous && canEdit(role, userId, previous.authorId));
}
export function canQueueOperation(account: Account, op: Operation) {
  const family = account.families.find(f => f._id === op.familyId);
  if (!family || account.user.id !== op.userId) return false;
  const base = account.snapshots[family._id];
  const previous = base ? projectSnapshot({ ...base, family: { ...base.family, members: family.members } }, account.queue, op.userId).expenses : [];
  return canProjectOperation(family, previous, op, op.userId);
}
export function projectSnapshot(base: RawSnapshot, queue: Operation[], userId: string): RawSnapshot {
  let family = { ...base.family }, expenses = [...base.expenses], plans = [...base.plans], budgets = [...base.budgets];
  for (const op of queue) {
    if (op.familyId !== family._id || op.userId !== userId) continue;
    // Blocked changes remain visible in the queue, not in the official totals.
    if (op.status === "blocked") break;
    const [, , resource, target] = op.path.split("/");
    // A conversion may already be reflected in a refreshed snapshot before
    // its acknowledgement is received. Do not block subsequent projections.
    if (resource === "expenses" && op.method === "POST" && target &&
      !expenses.some(item => item._id === target) && plans.some(item => item._id === op.id)) continue;
    if (op.status === "pending" && !canProjectOperation(family, expenses, op, userId)) break;
    const { revision, ...fields } = op.body;
    if (resource === "expenses") {
      if (op.method === "POST" && target) {
        const previous = expenses.find(item => item._id === target && item.revision === revision);
        // A refreshed snapshot may already contain the committed plan. Never
        // project a second plan or remove a newer version of the expense.
        if (previous && !plans.some(item => item._id === op.id)) {
          expenses = expenses.filter(item => item._id !== target);
          plans.unshift({ _id: op.id, familyId: family._id, ...fields, authorId: previous.authorId,
            revision: 1, createdAt: op.createdAt, updatedAt: op.createdAt, cancelledFrom: null } as InstallmentPlan);
        }
      } else if (op.method === "POST") {
        if (!expenses.some(item => item._id === op.id)) expenses.unshift({ _id: op.id, familyId: family._id, ...fields, authorId: userId, revision: 1, createdAt: op.createdAt, updatedAt: op.createdAt, deletedAt: null } as Expense);
      } else {
        const previous = expenses.find(item => item._id === target && item.revision === revision);
        if (previous) expenses = op.method === "DELETE" ? expenses.filter(item => item._id !== target) : expenses.map(item => item._id === target ? { ...item, ...fields, revision: item.revision + 1, updatedAt: op.createdAt } : item);
      }
    } else if (resource === "plans") {
      if (op.method === "POST") {
        if (!plans.some(item => item._id === op.id)) plans.unshift({ _id: op.id, familyId: family._id, ...fields, authorId: userId, revision: 1, createdAt: op.createdAt, updatedAt: op.createdAt, cancelledFrom: null } as InstallmentPlan);
      } else plans = plans.map(item => item._id === target && item.revision === revision ? { ...item, ...fields, revision: item.revision + 1, updatedAt: op.createdAt } : item);
    } else if (resource === "budget") {
      const previous = budgets.find(item => item.month === fields.month);
      if ((previous?.revision ?? 0) === revision) {
        const budget = { ...fields, _id: previous?._id ?? op.id, familyId: family._id, revision: Number(revision) + 1 } as MonthBudget;
        budgets = [budget, ...budgets.filter(item => item.month !== budget.month)];
      }
    } else if (resource === "settings" && (family.settingsRevision ?? 0) === revision) {
      family = { ...family, budgetStartDay: Number(fields.budgetStartDay), settingsRevision: Number(revision) + 1 };
    }
  }
  return { ...base, family, expenses, plans, budgets };
}
export function reconcileAccount(current: Account, user: Person, families: Family[], now = Date.now()): Account {
  const allowed = new Set(families.map(f => f._id));
  return { ...current, user, families, verifiedAt: now, snapshots: Object.fromEntries(Object.entries(current.snapshots).filter(([id]) => allowed.has(id)).map(([id,snapshot]) => [id, { ...snapshot, family: { ...snapshot.family, members: families.find(f => f._id === id)!.members } }])),
    queue: current.queue.map(op => !allowed.has(op.familyId) && op.status !== "sent" ? { ...op, status: "blocked" as const, error: "familyNotFound" } : op).filter(op => op.status !== "sent" || allowed.has(op.familyId)) };
}
export function nextOperation(account: Account) {
  const blockedFamilies = new Set(account.queue.filter(op => op.status === "blocked").map(op => op.familyId));
  return account.queue.find(op => op.status === "pending" && !blockedFamilies.has(op.familyId));
}
export function commitSnapshot(account: Account, snapshot: RawSnapshot, acknowledged: string[]): Account {
  const ids = new Set(acknowledged);
  if (!account.families.some(f => f._id === snapshot.family._id)) return account;
  // A response which started before a concurrent refresh must not replace newer data.
  const latest = account.snapshots[snapshot.family._id];
  if (latest && snapshot.dataRevision < latest.dataRevision) return account;
  return { ...account, snapshots: { ...account.snapshots, [snapshot.family._id]: { ...snapshot, invitations: [] } },
    families: account.families.map(f => f._id === snapshot.family._id ? snapshot.family : f),
    queue: account.queue.filter(op => op.familyId !== snapshot.family._id || op.status !== "sent" || !ids.has(op.id)) };
}
