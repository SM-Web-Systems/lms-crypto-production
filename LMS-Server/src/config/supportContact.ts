/** Contact is publicly discoverable only when the operator supplies an approved HTTPS URL. */
export function signedOutSupportContact() {
  const value = process.env.SUPPORT_SIGNED_OUT_CONTACT_URL?.trim();
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) {
    return { signedOutUrl: null, accessLoginEnabled: false };
  }
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) {
      return { signedOutUrl: url.href, accessLoginEnabled: true };
    }
  } catch { /* Invalid configuration leaves the optional contact disabled. */ }
  return { signedOutUrl: null, accessLoginEnabled: false };
}
