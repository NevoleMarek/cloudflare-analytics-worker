import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export function errorFields(error: Error) {
  return {
    error: error.constructor.name,
    cause:
      error.cause instanceof Error ? error.cause.constructor.name : undefined,
  };
}

export function logError(error: Error) {
  console.error(JSON.stringify(errorFields(error)));
}

export function handleError(error: Error, c: Context) {
  if (error instanceof HTTPException) {
    return error.getResponse();
  }
  logError(error);
  return c.json({ detail: "Internal Server Error" }, 500);
}

export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

export { bodyLimit } from "hono/body-limit";
