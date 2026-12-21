import { runMigrations } from "./migrate";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const applied = await runMigrations(databaseUrl);
if (applied.length === 0) {
  console.log("migrations: up to date");
} else {
  console.log(`migrations applied: ${applied.join(", ")}`);
}
