import { PrismaClient } from "@prisma/client";

const faults = new Map(Object.entries(JSON.parse(process.env.COMMENTIQ_TEST_VALIDATION_JOBS ?? "{}")));
if (faults.size) {
  const failed = new Set();
  globalThis.prisma = new PrismaClient().$extends({
    query: {
      analysisJob: {
        updateMany({ args, query }) {
          const id = args.where?.id;
          const fault = faults.get(id);
          if (fault && !failed.has(id) && args.data.stage === fault.stage) {
            failed.add(id);
            return query({ ...args, data: { ...args.data, qaCheckpointArgument: "private-qa-query-value" } });
          }
          if (fault?.failPause && typeof args.data.error === "string" && args.data.error.startsWith("PRISMA_VALIDATION_ERROR:")) {
            return query({ ...args, data: { ...args.data, qaPauseArgument: "private-qa-query-value" } });
          }
          return query(args);
        },
      },
    },
  });
}
