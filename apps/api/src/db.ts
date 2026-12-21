import { createDb } from "@phalanx/db";
import { env } from "./env";

export const { db, pool, schema } = createDb(env.DATABASE_URL);
