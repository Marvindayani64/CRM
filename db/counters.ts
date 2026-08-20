import mongoose, { Schema } from "mongoose";

/**
 * Auto-increment id allocation.
 *
 * MySQL gave us `serial` primary keys and the whole app — tRPC inputs, React
 * props, URL params — is built on numeric ids. Rather than churn every contract
 * over to ObjectId strings, we keep integer ids and allocate them here with an
 * atomic `$inc` on a single `counters` document per collection.
 *
 * `findOneAndUpdate` with `$inc` is atomic at the document level, so this is
 * safe under concurrency without needing a replica set / transactions.
 */

const counterSchema = new Schema(
  {
    _id: { type: String },
    seq: { type: Number, required: true, default: 0 },
  },
  { versionKey: false, id: false, collection: "counters" },
);

export const Counter =
  (mongoose.models.Counter as mongoose.Model<{ _id: string; seq: number }>) ??
  mongoose.model<{ _id: string; seq: number }>("Counter", counterSchema);

/** Reserve `count` consecutive ids for `name`, returning the first one. */
export async function reserveIds(name: string, count: number): Promise<number> {
  const doc = await Counter.findByIdAndUpdate(
    name,
    { $inc: { seq: count } },
    { upsert: true, returnDocument: "after" },
  ).lean();
  // `seq` is the value *after* incrementing, so the block starts count-1 back.
  return doc!.seq - count + 1;
}

/** Reserve `n` ids and return them as an array. */
export async function nextIds(name: string, n: number): Promise<number[]> {
  if (n <= 0) return [];
  const start = await reserveIds(name, n);
  return Array.from({ length: n }, (_, i) => start + i);
}

