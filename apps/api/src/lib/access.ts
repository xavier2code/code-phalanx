import { eq } from "drizzle-orm";
import type { SessionUser } from "../auth";
import { db } from "../db";
import { projects, runs } from "@phalanx/db/schema";
import { HttpError } from "./errors";

export async function loadVisibleProject(user: SessionUser, projectId: string) {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!project || (project.ownerId !== user.id && user.role !== "admin")) {
    throw new HttpError(404, "project_not_found", "项目不存在");
  }
  return project;
}

export async function loadVisibleRun(user: SessionUser, runId: string) {
  const [row] = await db
    .select({ run: runs, ownerId: projects.ownerId })
    .from(runs)
    .innerJoin(projects, eq(runs.projectId, projects.id))
    .where(eq(runs.id, runId));
  if (!row || (row.ownerId !== user.id && user.role !== "admin")) {
    throw new HttpError(404, "run_not_found", "运行不存在");
  }
  return row.run;
}
