import type { FastifyInstance } from "fastify";
import { adminRoutes } from "./admin";
import { artifactRoutes } from "./artifacts";
import { credentialRoutes } from "./credentials";
import { materialRoutes } from "./materials";
import { projectRoutes } from "./projects";
import { signupRoutes } from "./register";
import { runRoutes } from "./runs";
import { versionRoutes } from "./versions";

export async function registerRoutes(app: FastifyInstance) {
  await app.register(signupRoutes);
  await app.register(projectRoutes);
  await app.register(credentialRoutes);
  await app.register(materialRoutes);
  await app.register(runRoutes);
  await app.register(versionRoutes);
  await app.register(artifactRoutes);
  await app.register(adminRoutes);
}
