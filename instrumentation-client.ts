import posthog from "posthog-js";
import { limpiar, limpiarTexto, seGraba, taparAtributo } from "@/lib/analitica-rules";

/**
 * PostHog: page views, the events of lib/analitica.ts, and session replay of
 * the public Home and menu only (seGraba). Automatic click capture stays off
 * and nothing else is recorded, because the register and the panel show
 * customers' names, phones and payments. In a recording, what people type,
 * the names on the cups and the WhatsApp order are hidden. The key is set in
 * Production only; without it nothing is loaded or sent.
 */
const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST;
const graba = typeof window !== "undefined" && seGraba(window.location.hostname, window.location.pathname);

if (token && host) {
  try {
    posthog.init(token, {
      api_host: host,
      defaults: "2026-08-30",
      person_profiles: "identified_only",
      autocapture: false,
      rageclick: false,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      disable_session_recording: !graba,
      enable_recording_console_log: false,
      session_recording: {
        maskAllInputs: true,
        maskAttributeFn: (nombre, valor, el) => taparAtributo(nombre, valor, el?.tagName),
        maskCapturedNetworkRequestFn: (r) => ({ ...r, name: limpiarTexto(r.name ?? "") }),
      },
      disable_surveys: true,
      // The /flags request sends the entry URL as is, without before_send. To
      // use feature flags, first keep that URL (it can hold a token) out of it.
      advanced_disable_feature_flags: true,
      advanced_disable_feature_flags_on_first_load: true,
      // Replay needs the project's settings; the other pages ask for nothing.
      advanced_disable_flags: !graba,
      before_send: (e) => (e ? limpiar(e) : e),
    });
  } catch (e) {
    console.error("[posthog]", e);
  }
} else if (process.env.NODE_ENV === "development") {
  const falta = token ? "NEXT_PUBLIC_POSTHOG_HOST" : "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN";
  console.warn(`${falta} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${falta} is configured`);
}

/** Leaving the Home or the menu without a page load ends the recording. */
export function onRouterTransitionStart(url: string) {
  if (!graba) return;
  const destino = new URL(url, window.location.href);
  if (!seGraba(destino.hostname, destino.pathname)) posthog.stopSessionRecording();
}
