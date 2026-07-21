import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";

const RUNS_DIR = path.join(process.cwd(), "runs");

export async function GET(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!/^[A-Za-z0-9_.-]+$/.test(runId)) {
    return NextResponse.json({ error: "Invalid runId." }, { status: 400 });
  }
  const manifestPath = path.join(RUNS_DIR, runId, "manifest.json");
  try {
    const raw = await fs.readFile(manifestPath, "utf8");
    return new Response(raw, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  } catch {
    return NextResponse.json({ error: "Run not found." }, { status: 404 });
  }
}
