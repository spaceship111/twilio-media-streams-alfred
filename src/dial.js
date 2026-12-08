import twilio from "twilio";

/**
 * Place a real outbound PSTN call. Invoked only by POST /calls when ALLOW_LIVE_DIAL=true.
 * This spends Twilio credit. Nothing in tests or the dry-run calls it.
 */
export function createLiveDialer(config) {
  return async function dial({ to, from, url }) {
    if (!config.accountSid || !config.authToken) {
      throw new Error("TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are required");
    }
    const client = twilio(config.accountSid, config.authToken);
    const call = await client.calls.create({
      to,
      from,
      url,
      method: "POST",
    });
    return { sid: call.sid };
  };
}
