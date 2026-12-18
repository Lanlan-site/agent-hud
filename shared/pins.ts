import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const pinsSettings = defineSettings({
  id: "pins",
  scope: "device",
  version: 1,
  schema: z.object({
    pinned: z.record(z.string(), z.boolean()).default({}),
  }),
});
