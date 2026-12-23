// Browser error reporting. Only loads Sentry when NEXT_PUBLIC_SENTRY_DSN is set.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  void import("@sentry/nextjs").then((Sentry) =>
    Sentry.init({
      dsn,
      environment: process.env.NODE_ENV,
      tracesSampleRate: 0,
      // Script text must not leave the browser in error reports.
      beforeBreadcrumb: (b) => (b.category === "ui.input" ? null : b),
    }),
  );
}
