import posthog from "posthog-js";
import { limpiar } from "@/lib/analitica-rules";

/**
 * PostHog: page views and the events of lib/analitica.ts. Automatic click
 * capture and session recording stay off on purpose, because the register and
 * the panel show customers' names, phones and payments. The key is set in
 * Production only; without it nothing is loaded or sent.
 */
const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST;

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
      disable_session_recording: true,
      disable_surveys: true,
      // The /flags request sends the entry URL as is, without before_send. To
      // use feature flags, first keep that URL (it can hold a token) out of it.
      advanced_disable_flags: true,
      before_send: (e) => (e ? limpiar(e) : e),
    });
  } catch (e) {
    console.error("[posthog]", e);
  }
} else if (process.env.NODE_ENV === "development") {
  const falta = token ? "NEXT_PUBLIC_POSTHOG_HOST" : "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN";
  console.warn(`${falta} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${falta} is configured`);
}
