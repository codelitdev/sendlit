import { cookies } from "next/headers";
import { API_URL } from "./config";

export async function hasServerSession(): Promise<boolean> {
  const cookieHeader = (await cookies()).toString();
  if (!cookieHeader) return false;

  try {
    const response = await fetch(`${API_URL}/api/auth/get-session`, {
      headers: { Cookie: cookieHeader },
      cache: "no-store",
    });
    if (!response.ok) return false;
    const session = (await response.json()) as { user?: unknown } | null;
    return Boolean(session?.user);
  } catch {
    // Auth is an availability boundary. A temporarily unreachable API
    // must not surface a Next.js error page or grant dashboard access.
    return false;
  }
}
