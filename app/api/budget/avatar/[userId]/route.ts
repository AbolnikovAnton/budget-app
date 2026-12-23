import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { database } from "@/lib/db";
import { idSchema, roles } from "@/lib/domain";
import { takeRateLimit, type RateLimit } from "@/lib/rate-limit";
import { AVATAR_MAX_BYTES } from "@/lib/avatar";
import { Binary } from "mongodb";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
export async function GET(request: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  try {
    const session = await auth();
    if (!session?.user.id) return new NextResponse(null, { status: 401, headers });
    const { userId } = await params;
    if (!idSchema.safeParse(userId).success) return new NextResponse(null, { status: 404, headers });
    const db = await database();
    if (!(await takeRateLimit(db.collection<RateLimit>("rateLimits"), session.user.id, "avatar"))) {
      return new NextResponse(null, { status: 429, headers: { ...headers, "Retry-After": "60" } });
    }
    if (userId !== session.user.id) {
      const member = await db.collection("families").findOne({ $and: [{ members: { $elemMatch: { userId: session.user.id, role: { $in: [...roles] } } } }, { members: { $elemMatch: { userId, role: { $in: [...roles] } } } }] }, { projection: { _id: 1 } });
      if (!member) return new NextResponse(null, { status: 404, headers });
    }
    const doc = await db.collection<{ _id: string; avatar?: Binary | Buffer; avatarVersion?: string | null }>("users").findOne({ _id: userId }, { projection: { avatar: 1, avatarVersion: 1 } });
    if (!doc?.avatar || !doc.avatarVersion || request.nextUrl.searchParams.get("v") !== doc.avatarVersion) return new NextResponse(null, { status: 404, headers });
    const bytes = Buffer.isBuffer(doc.avatar) ? doc.avatar : Buffer.from(doc.avatar.value());
    if (bytes.length > AVATAR_MAX_BYTES) return new NextResponse(null, { status: 404, headers });
    return new NextResponse(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "image/webp" } });
  } catch {
    return new NextResponse(null, { status: 503, headers });
  }
}
