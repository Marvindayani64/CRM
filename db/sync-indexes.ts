import { connectMongo, disconnectMongo } from "../api/queries/connection";
import {
  ActivityLogs,
  Comments,
  ManifestItems,
  Manifests,
  OrderItems,
  Orders,
  Shipments,
  ShiprocketIntegrations,
  Stores,
  Users,
} from "./models";

/**
 * Create every collection and bring its indexes in line with `db/schema.ts`.
 *
 * This is the MongoDB counterpart of the old `drizzle-kit push`: run it after
 * changing a schema, and on first deploy to a fresh database. `syncIndexes()`
 * creates missing indexes and drops ones no longer declared.
 */

const MODELS = [
  Users,
  Stores,
  Orders,
  OrderItems,
  Shipments,
  ShiprocketIntegrations,
  Manifests,
  ManifestItems,
  Comments,
  ActivityLogs,
];

async function main() {
  await connectMongo();
  for (const model of MODELS) {
    await model.createCollection().catch((e: unknown) => {
      // NamespaceExists — already there, nothing to do.
      if ((e as { codeName?: string })?.codeName !== "NamespaceExists") throw e;
    });
    const dropped = await model.syncIndexes();
    const indexes = await model.collection.indexes();
    console.log(
      `${model.collection.collectionName}: ${indexes.length} index(es)` +
        (dropped.length ? ` · dropped ${dropped.join(", ")}` : ""),
    );
  }
  await disconnectMongo();
  console.log("Indexes in sync.");
  process.exit(0);
}

main().catch(async (e) => {
  console.error(e);
  await disconnectMongo().catch(() => {});
  process.exit(1);
});
