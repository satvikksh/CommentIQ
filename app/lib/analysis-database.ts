import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const validationPauseMessage = "A database validation error paused this analysis. Your saved progress is available to resume after the server is repaired.";

export function isPrismaValidationError(error: unknown): error is Prisma.PrismaClientValidationError {
  return error instanceof Error && error.name === "PrismaClientValidationError";
}

type QueryDetails = { model: string | undefined; operation: string; arguments: Record<string, string | Record<string, string>> };
const validationQueries = new WeakMap<Error, QueryDetails>();

function argumentType(value: unknown) {
  return value === null ? "null" : Array.isArray(value) ? "array" : value instanceof Date ? "date" : typeof value;
}

// The ORM error quotes values from the query. Keep its argument names and types only.
export const analysisPrisma = prisma.$extends({
  query: {
    async $allOperations({ model, operation, args, query }) {
      try {
        return await query(args);
      } catch (error) {
        if (isPrismaValidationError(error) && !validationQueries.has(error)) {
          const shape: QueryDetails["arguments"] = {};
          for (const [key, value] of Object.entries(args ?? {})) {
            if (["where", "data", "create", "update", "select", "include"].includes(key) &&
                value && typeof value === "object" && !Array.isArray(value)) {
              shape[key] = Object.fromEntries(Object.entries(value).map(([field, input]) => [field, argumentType(input)]));
            } else {
              shape[key] = argumentType(value);
            }
          }
          validationQueries.set(error, { model, operation, arguments: shape });
        }
        throw error;
      }
    },
  },
});

export function prismaValidationDetails(error: Prisma.PrismaClientValidationError) {
  const reason = error.message.split("\n").findLast((line) => line.trim());
  const unknown = reason?.match(/^\s*Unknown (argument|field) `([A-Za-z_][A-Za-z0-9_]*)`/);
  const argument = reason?.match(/^\s*Argument `([A-Za-z_][A-Za-z0-9_]*)`( is missing\.|: Invalid value)/);
  const field = unknown?.[2] ?? argument?.[1];
  const message = unknown ? `Unknown ${unknown[1]} \`${field}\`.` :
    argument ? `Argument \`${field}\`${argument[2] === " is missing." ? " is missing." : " has an invalid value."}` :
      "Prisma rejected the query arguments.";
  const originalHeader = error.name + ": " + error.message;
  const frames = error.stack?.startsWith(originalHeader) ?
    error.stack.slice(originalHeader.length).split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 12) : [];
  return {
    name: error.name, message, field, clientVersion: error.clientVersion ?? Prisma.prismaVersion.client,
    stack: [error.name + ": " + message, ...frames.map((frame) => frame.replaceAll(process.cwd(), "[app]"))].join("\n"),
    query: validationQueries.get(error),
  };
}

export function analysisTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  const timeout = Number(process.env.ANALYSIS_TRANSACTION_TIMEOUT_MS);
  return analysisPrisma.$transaction(
    // Query extensions keep the standard transaction operations and arguments.
    (tx) => work(tx as unknown as Prisma.TransactionClient),
    { maxWait: 2_000, timeout: Number.isInteger(timeout) && timeout >= 6_000 && timeout <= 15_000 ? timeout : 12_000 },
  );
}

export function databaseFailure(error: unknown) {
  const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code :
    error instanceof Prisma.PrismaClientInitializationError ? error.errorCode : undefined;
  if (code === "P2028") return {
    code: "DATABASE_TRANSACTION_TIMEOUT", message: "The database could not save this step in time.", httpStatus: 503, prismaCode: code,
  };
  if (code && ["P1001", "P1002", "P1008", "P1017", "P2024", "P2034", "P2037"].includes(code)) return {
    code: "DATABASE_TEMPORARILY_UNAVAILABLE", message: "The database is temporarily unavailable.", httpStatus: 503, prismaCode: code,
  };
  if (code === "P2010" && error instanceof Prisma.PrismaClientKnownRequestError &&
      ["6", "7", "50", "89", "91", "112", "189", "251", "10107", "11600", "11602", "13435"].includes(String(error.meta?.code))) {
    return { code: "DATABASE_TEMPORARILY_UNAVAILABLE", message: "The database is temporarily unavailable.", httpStatus: 503, prismaCode: code };
  }
  return null;
}
