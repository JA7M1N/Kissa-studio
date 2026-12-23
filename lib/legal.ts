/** Contact details shown on the legal pages. Set in env before launch. */
export function legalContacts() {
  return {
    company: process.env.BUSINESS_LEGAL_NAME ?? "[Company legal name]",
    address: process.env.BUSINESS_ADDRESS ?? "[Registered address]",
    grievanceName: process.env.GRIEVANCE_OFFICER_NAME ?? "[Grievance Officer name]",
    grievanceEmail: process.env.GRIEVANCE_OFFICER_EMAIL ?? "grievance@[your-domain]",
    privacyEmail: process.env.PRIVACY_EMAIL ?? process.env.GRIEVANCE_OFFICER_EMAIL ?? "privacy@[your-domain]",
    updated: "23 December 2026",
  };
}
