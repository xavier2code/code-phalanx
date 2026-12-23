import type { FastifyInstance } from "fastify";
import { adminRoutes } from "./admin";
import { artifactRoutes } from "./artifacts";
import { credentialRoutes } from "./credentials";
import { materialRoutes } from "./materials";
import { memberRoutes } from "./members";
import { projectMemoryRoutes } from "./memories";
import { platformSkillRoutes } from "./platform-skills";
import { profileRoutes } from "./profile";
import { projectRoutes } from "./projects";
import { promptTemplateRoutes } from "./prompt-templates";
import { shareRoutes } from "./shares";
import { sessionRoutes } from "./session";
import { signupRoutes } from "./register";
import { runRoutes } from "./runs";
import { skillRoutes } from "./skills";
import { skillImportRoutes } from "./skill-imports";
import { versionRoutes } from "./versions";

export async function registerRoutes(app: FastifyInstance) {
  await app.register(signupRoutes);
  await app.register(projectRoutes);
  await app.register(memberRoutes);
  await app.register(projectMemoryRoutes);
  await app.register(credentialRoutes);
  await app.register(profileRoutes);
  await app.register(materialRoutes);
  await app.register(runRoutes);
  await app.register(versionRoutes);
  await app.register(shareRoutes);
  await app.register(promptTemplateRoutes);
  await app.register(skillRoutes);
  await app.register(skillImportRoutes);
  await app.register(platformSkillRoutes);
  await app.register(sessionRoutes);
  await app.register(artifactRoutes);
  await app.register(adminRoutes);
}
