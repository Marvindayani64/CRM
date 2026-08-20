import mongoose from "mongoose";
import { env } from "../lib/env";

/**
 * MongoDB connection.
 *
 * A single cached connection promise is shared by the API and the CLI scripts.
 * Mongoose buffers model commands until the connection is live, so callers
 * don't have to await this before querying — but `boot.ts`, `db:seed` and
 * `db:indexes` do, so failures surface immediately with a useful message
 * instead of a buffering timeout.
 */

let connection: Promise<typeof mongoose> | null = null;

export function connectMongo(): Promise<typeof mongoose> {
  if (!connection) {
    const uri = env.mongoUri;
    if (!uri) {
      return Promise.reject(
        new Error(
          "MONGODB_URI is not set. Copy .env.example to .env and point it at your MongoDB server.",
        ),
      );
    }
    mongoose.set("strictQuery", true);
    connection = mongoose
      .connect(uri, {
        serverSelectionTimeoutMS: 8000,
        maxPoolSize: 10,
      })
      .catch((err) => {
        // Let the next call retry rather than caching a permanent failure.
        connection = null;
        throw err;
      });
  }
  return connection;
}

/** Close the connection — used by the one-shot CLI scripts. */
export async function disconnectMongo(): Promise<void> {
  if (connection) {
    await mongoose.disconnect();
    connection = null;
  }
}

// Start connecting as soon as the data layer is imported; Mongoose queues any
// queries issued before this settles.
void connectMongo().catch((err) => {
  // Without this the failure is invisible and every query just buffers for 10s.
  console.error("[mongo] connection failed:", err?.message ?? err);
});
