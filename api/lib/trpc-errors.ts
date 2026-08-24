import { ZodError } from "zod";

/**
 * Readable validation errors.
 *
 * By default tRPC puts `JSON.stringify(zodError.issues)` into `error.message`,
 * so a failed input check reaches the browser as a raw array of issue objects.
 * This formatter turns those issues into a sentence the user can act on, and
 * also exposes them per-field under `data.fieldErrors` for any form that wants
 * to highlight inputs rather than show a toast.
 */

/** `accessToken` → `Access token`, `orderIds` → `Order ids`. */
function humaniseField(path: readonly PropertyKey[]): string {
  const last = [...path].reverse().find((p) => typeof p === "string");
  if (typeof last !== "string" || !last) return "";
  return last
    .replace(/([A-Z])/g, " $1")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

/**
 * Zod's built-in messages ("Too small: expected string to have >=2 characters")
 * are written for developers. Those get rewritten by `friendlyIssue`; messages
 * we authored ourselves are already user-facing and are shown as-is.
 */
function isGenericZodMessage(message: string): boolean {
  return /^(Too small|Too big|Invalid|Required|Expected|Unrecognized|Not a)/i.test(message);
}

/** Rewrite a developer-facing Zod issue into something a user can act on. */
function friendlyIssue(issue: { code: string; path: readonly PropertyKey[] }): string {
  const field = humaniseField(issue.path) || "This field";
  const p = issue as { minimum?: unknown; maximum?: unknown; origin?: string; format?: string };
  const min = Number(p.minimum);
  const max = Number(p.maximum);

  switch (issue.code) {
    case "too_small":
      if (p.origin === "string") {
        return min <= 1 ? `${field} is required` : `${field} must be at least ${min} characters`;
      }
      if (p.origin === "array") {
        return min <= 1
          ? `Select at least one item for ${field.toLowerCase()}`
          : `${field} needs at least ${min} items`;
      }
      return `${field} must be at least ${min}`;
    case "too_big":
      if (p.origin === "string") return `${field} must be ${max} characters or fewer`;
      return `${field} must be at most ${max}`;
    case "invalid_type":
      return `${field} is required`;
    case "invalid_format":
      if (p.format === "email") return "Enter a valid email address";
      return `${field} is not in the expected format`;
    case "invalid_value":
      return `${field} is not one of the allowed values`;
    default:
      return `${field} is not valid`;
  }
}

export function zodIssuesToMessage(error: ZodError): string {
  const parts = error.issues.map((issue) =>
    isGenericZodMessage(issue.message) ? friendlyIssue(issue) : issue.message,
  );
  // De-duplicate, then separate clearly so several problems stay readable on
  // one line in a toast.
  return [...new Set(parts)].join(" · ");
}

/** Per-field messages, for forms that want inline errors instead of a toast. */
export function zodFieldErrors(error: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".") || "_";
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/**
 * Shared `errorFormatter` for every tRPC instance in the app. Non-Zod errors
 * pass through untouched, so `TRPCError` messages thrown by routers are still
 * shown exactly as written.
 *
 * Generic over the shape so it satisfies tRPC's `ErrorFormatter` without
 * depending on its internal `DefaultErrorShape` type.
 */
export function formatTrpcError<TShape extends { message: string; data: object }>({
  shape,
  error,
}: {
  shape: TShape;
  error: { cause?: unknown };
}): TShape {
  const cause = error.cause;
  if (!(cause instanceof ZodError)) return shape;
  return {
    ...shape,
    message: zodIssuesToMessage(cause),
    data: { ...shape.data, fieldErrors: zodFieldErrors(cause) },
  } as TShape;
}
