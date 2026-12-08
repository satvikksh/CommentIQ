import { createAuthClient } from "better-auth/react";

// Use the current browser origin for the co-located /api/auth route.
export const authClient = createAuthClient();
