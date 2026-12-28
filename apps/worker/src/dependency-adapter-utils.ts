import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptSecret } from "@phalanx/shared/crypto";
import { env } from "./env";
import { pool } from "./db";
import type { DependencyNetworkTarget } from "./dependency-egress";
import type { DependencyRepositoryRow, RepositoryCredential } from "./dependency-repositories";

export function repositoryNetworkTargets(repositories: DependencyRepositoryRow[], extraHosts: string[] = []): DependencyNetworkTarget[] {
  const targets = new Map<string, DependencyNetworkTarget>();
  for (const repository of repositories) {
    const url = new URL(repository.base_url);
    targets.set(url.hostname, {
      host: url.hostname,
      port: url.port ? Number(url.port) : 443,
      privateCidrs: repository.network_cidrs,
    });
    for (const host of repository.artifact_hosts) {
      const parsed = host.includes("://") ? new URL(host) : new URL(`https://${host}`);
      if (!targets.has(parsed.hostname)) targets.set(parsed.hostname, { host: parsed.hostname, port: parsed.port ? Number(parsed.port) : 443, privateCidrs: repository.network_cidrs });
    }
    for (const host of extraHosts) {
      const parsed = host.includes("://") ? new URL(host) : new URL(`https://${host}`);
      if (!targets.has(parsed.hostname)) targets.set(parsed.hostname, { host: parsed.hostname, port: parsed.port ? Number(parsed.port) : 443, privateCidrs: [] });
    }
  }
  return [...targets.values()];
}

export async function loadRepositoryCredentials(repositories: DependencyRepositoryRow[]): Promise<Map<string, RepositoryCredential>> {
  const result = new Map<string, RepositoryCredential>();
  for (const repository of repositories) {
    const { rows } = await pool.query<{ auth_type: "basic" | "bearer"; username: string | null; secret_enc: Buffer; ca_bundle_enc: Buffer | null }>(
      "SELECT auth_type, username, secret_enc, ca_bundle_enc FROM dependency_repository_credentials WHERE repository_id = $1",
      [repository.id],
    );
    const row = rows[0];
    if (!row) continue;
    result.set(repository.id, {
      repositoryId: repository.id,
      authType: row.auth_type,
      username: row.username,
      secret: decryptSecret(row.secret_enc, env.CREDENTIALS_ENC_KEY),
      caBundle: row.ca_bundle_enc ? decryptSecret(row.ca_bundle_enc, env.CREDENTIALS_ENC_KEY) : null,
    });
  }
  return result;
}

export async function writeCaBundles(root: string, credentials: Map<string, RepositoryCredential>): Promise<{ dir?: string; env: Record<string, string> }> {
  const ca = [...credentials.values()].find((credential) => credential.caBundle)?.caBundle;
  if (!ca) return { env: {} };
  const dir = path.join(root, "secrets");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "ca.pem"), ca, { mode: 0o600 });
  return { dir, env: { SSL_CERT_FILE: "/phalanx-secrets/ca.pem", NODE_EXTRA_CA_CERTS: "/phalanx-secrets/ca.pem" } };
}

export function artifactUrlAllowed(value: string, repositories: DependencyRepositoryRow[]): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    return repositories.some((repository) => {
      const base = new URL(repository.base_url);
      if (url.hostname === base.hostname && url.port === base.port && url.pathname.startsWith(base.pathname.replace(/\/$/, ""))) return true;
      return repository.artifact_hosts.some((entry) => {
        const host = entry.includes("://") ? new URL(entry) : new URL(`https://${entry}`);
        return url.hostname === host.hostname && url.port === host.port && url.pathname.startsWith(host.pathname.replace(/\/$/, ""));
      });
    });
  } catch {
    return false;
  }
}
