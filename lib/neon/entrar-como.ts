import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

/**
 * Server-only sign-in for a person the server already verified (the Payo code
 * on the shop tablet, app/login/actions.ts → `entrarConCodigo`). It is never
 * on the HTTP router (`serverOnly`), so nobody can call it from a browser:
 * the caller must check the code, the device and the roster first.
 */
export function entrarComo() {
  return {
    id: "entrar-como",
    endpoints: {
      entrarComoMiembro: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ userId: z.string().uuid() }) },
        async (c) => {
          const user = await c.context.internalAdapter.findUserById(c.body.userId);
          if (!user) throw c.error("BAD_REQUEST", { message: "Usuario no encontrado" });
          const session = await c.context.internalAdapter.createSession(user.id);
          if (!session) throw c.error("INTERNAL_SERVER_ERROR", { message: "No se pudo crear la sesión" });
          await setSessionCookie(c, { session, user });
          return c.json({ ok: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
