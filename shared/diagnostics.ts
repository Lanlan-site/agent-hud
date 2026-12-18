import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Client-side failures reported into the host plugin logs for diagnosis. */
export const clientLogRpc = defineRpc({
  name: "client.log",
  input: z.object({
    level: z.enum(["warn", "error"]).default("error"),
    message: z.string().trim().min(1).max(500),
    detail: z.string().max(4000).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});
