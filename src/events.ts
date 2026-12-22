import { jwtVerify } from "jose";

export async function verify(
  value: string,
  { key, now }: { key: Uint8Array; now: number },
  audience: string,
) {
  try {
    const { payload } = await jwtVerify(value, key, {
      algorithms: ["HS256"],
      audience,
      currentDate: new Date(now),
    });
    return payload;
  } catch {
    return null;
  }
}
