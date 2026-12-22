import type { FastifyInstance } from "fastify";
import { adminRoutes } from "./admin";
import { credentialRoutes } from "./credentials";
import { materialRoutes } from "./materials";
import { memberRoutes } from "./members";
import { projectRoutes } from "./projects";
import { shareRoutes } from "./shares";
import { signupRoutes } from "./register";
import { runRoutes } from "./runs";
import { versionRoutes } from "./versions";

export async function registerRoutes(app: FastifyInstance) {
  await app.register(signupRoutes);
  await app.register(projectRoutes);
  await app.register(memberRoutes);
  await app.register(credentialRoutes);
  await app.register(materialRoutes);
  await app.register(runRoutes);
  await app.register(versionRoutes);
  await app.register(shareRoutes);
  await app.register(adminRoutes);
}
