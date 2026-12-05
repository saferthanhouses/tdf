// Square settings from the environment. Locally: .env.dev at the repo root, loaded by the root npm
// scripts (farm:menu:pull, farm:square:setup). On the Droplet: the platform env file.
import { z } from "astro/zod";

const connection = {
  SQUARE_ACCESS_TOKEN: z.string().min(1),
  SQUARE_ENV: z.enum(["production", "sandbox"]).default("production"),
};

const menu = {
  ...connection,
  SQUARE_LOCATION_ID: z.string().min(1),
  // Printed by scripts/square-setup-attributes.ts
  SQUARE_ATTR_ORDERABLE_ID: z.string().min(1),
  SQUARE_ATTR_MAXQTY_ID: z.string().min(1),
};

function load<T extends z.ZodRawShape>(shape: T): z.infer<z.ZodObject<T>> {
  const result = z.object(shape).safeParse(process.env);
  if (!result.success) {
    // Names only: values may be secrets
    const names = result.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Missing or invalid Square settings:\n${names.join("\n")}`);
  }
  return result.data;
}

export const connectionEnv = () => load(connection);
export const menuEnv = () => load(menu);
